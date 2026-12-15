//! Access tokens (D43, D44): how programs call the services behind the gateway.
//!
//! A developer makes an access token in the app for the services they may call (an admin: any).
//! The app shows it once: `cxt_` and 43 random characters (256 bits). It works until its end date,
//! or until revoked when made without one.
//!
//! Behind it is a Keycloak client `cred-<name>` with a service account that holds the role `invoke`
//! of each chosen service. Its attributes `catalyx.credential.*` hold the owner, the services, the
//! end date, the SHA-256 of the token (never the token) and whether it was revoked. Nobody sees
//! that client's secret: only the API uses it.
//!
//! On each call the gateway asks the API (Envoy ext_authz, [`Gateway::authorize`]). The API looks
//! the token up by its hash and swaps it for a short Keycloak JWT of the client (cached until shortly
//! before it expires). From there the gateway checks that JWT like any other (signature, the
//! service's audience, rate limit), and the service gets a real Keycloak token and never the access
//! token.
//!
//! Revoking works at once: the API stops swapping the token, and the gateway refuses the JWTs already
//! made for it (claim `azp`). A token also stops when its owner loses access: the owner's account is
//! disabled or deleted, or they no longer hold a chosen service's role (or `catalyx-admin`, for
//! tokens an admin made); the API checks every few minutes.

use std::{
    collections::HashMap,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{
    auth::{ApiError, AuthUser, ROLE_ADMIN},
    gateway::{Gateway, Status, check_name, now, unavailable},
    keycloak::{Created, KcClient, Keycloak},
};

/// Keycloak client ids of access tokens.
pub const CRED_PREFIX: &str = "cred-";
/// The visible start of every access token, so secret scanners can find leaked ones.
pub const TOKEN_PREFIX: &str = "cxt_";
const ATTR: &str = "catalyx.credential.";
pub const DEFAULT_VALID_DAYS: u32 = 90;
pub const MAX_VALID_DAYS: u32 = 365;
const MAX_SERVICES: usize = 20;
/// Requests a minute an access token may make when its maker picks none; 0 = no limit of its own.
pub const DEFAULT_REQUESTS_PER_MINUTE: u32 = 600;
/// The most a token may be given, the same as a service's.
pub const MAX_REQUESTS_PER_MINUTE: u32 = 100_000;

/// The realm's access token lifespan: how long a JWT swapped for an access token lives.
const JWT_MINUTES: u64 = 5;
/// How often owners' access is checked.
pub const OWNER_CHECK_EVERY: Duration = Duration::from_secs(300);
/// Last use is written to Keycloak at most this often per token.
const LAST_USED_EVERY: u64 = 600;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CredStatus {
    Active,
    Expired,
    Revoked,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Credential {
    pub name: String,
    pub description: Option<String>,
    pub services: Vec<String>,
    /// `cxt_` and the next 6 characters: enough to recognise a token, useless to call with.
    pub token_start: Option<String>,
    pub owner: Option<String>,
    #[serde(skip)]
    pub owner_id: Option<String>,
    pub created_at: Option<String>,
    /// None: no end date (works until revoked).
    pub expires_at: Option<String>,
    pub last_used_at: Option<String>,
    pub revoked_at: Option<String>,
    pub revoked_by: Option<String>,
    pub revoked_reason: Option<String>,
    /// Its own limit, in every gateway call it makes; 0 = none (the apps' limits still apply).
    pub requests_per_minute: u32,
    pub status: CredStatus,
    #[serde(skip)]
    pub client_id: String,
    #[serde(skip)]
    expires_epoch: Option<u64>,
    #[serde(skip)]
    revoked_epoch: Option<u64>,
    #[serde(skip)]
    last_used_epoch: Option<u64>,
    #[serde(skip)]
    token_hash: Option<String>,
    #[serde(skip)]
    owner_admin: bool,
    #[serde(skip)]
    keycloak_id: String,
    #[serde(skip)]
    enabled: bool,
}

/// Body of POST /api/credentials.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateRequest {
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    pub services: Vec<String>,
    /// Days until the token stops; 0 = no end date. Default 90.
    #[serde(default)]
    pub valid_days: Option<u32>,
    /// Its own requests a minute; 0 = no limit of its own. Default 600.
    #[serde(default)]
    pub requests_per_minute: Option<u32>,
}

/// What the gateway refuses: the JWTs of revoked or expired access tokens (`azp`).
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Denied {
    pub clients: Vec<String>,
}

/// The API's answer to the gateway's question about a request.
#[derive(Debug, PartialEq, Eq)]
pub enum Authz {
    /// Not an access token: the gateway checks the request as it is.
    Pass,
    /// An access token, swapped for this Keycloak JWT.
    Swap(String),
    /// Refused, with the status and the reason for the caller.
    Deny(u16, &'static str),
    /// Over the token's own limit: 429, try again in this many seconds.
    Limited(u64),
}

/// A token bucket per access token: holds up to a minute's requests, refilled evenly.
#[derive(Debug, Clone, Copy)]
pub struct Bucket {
    tokens: f64,
    at: Instant,
}

impl Bucket {
    pub fn full(rpm: u32) -> Self {
        Bucket { tokens: f64::from(rpm), at: Instant::now() }
    }

    /// Takes one request, or says in how many whole seconds the next one is allowed.
    pub fn take(&mut self, rpm: u32, now: Instant) -> Result<(), u64> {
        let per_second = f64::from(rpm) / 60.0;
        let elapsed = now.saturating_duration_since(self.at).as_secs_f64();
        self.tokens = (self.tokens + elapsed * per_second).min(f64::from(rpm));
        self.at = now;
        if self.tokens >= 1.0 {
            self.tokens -= 1.0;
            Ok(())
        } else {
            Err(((1.0 - self.tokens) / per_second).ceil().max(1.0) as u64)
        }
    }
}

/// JWTs swapped for access tokens, by client id: (token, when to get a new one).
pub type Minted = HashMap<String, (String, Instant)>;

pub fn epoch_now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn rfc3339(epoch: u64) -> String {
    humantime::format_rfc3339_seconds(UNIX_EPOCH + Duration::from_secs(epoch)).to_string()
}

fn epoch_of(rfc: &str) -> Option<u64> {
    humantime::parse_rfc3339(rfc).ok()?.duration_since(UNIX_EPOCH).ok().map(|d| d.as_secs())
}

fn attr(c: &KcClient, key: &str) -> Option<String> {
    c.attributes.get(&format!("{ATTR}{key}")).filter(|v| !v.is_empty()).cloned()
}

fn attrs<const N: usize>(pairs: [(&str, String); N]) -> HashMap<String, String> {
    pairs.into_iter().map(|(k, v)| (format!("{ATTR}{k}"), v)).collect()
}

/// SHA-256 of a token, hex. Tokens are 256 random bits, so a plain hash cannot be reversed or guessed.
pub fn hash(token: &str) -> String {
    Sha256::digest(token.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

fn base64url(bytes: &[u8]) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(bytes.len() * 4 / 3 + 1);
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | u32::from(*b) << (16 - 8 * i));
        for i in 0..=chunk.len() {
            out.push(A[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    out
}

/// A new access token: `cxt_` and 256 random bits.
pub fn new_token() -> anyhow::Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| anyhow::anyhow!("no randomness: {e}"))?;
    Ok(format!("{TOKEN_PREFIX}{}", base64url(&bytes)))
}

/// A Keycloak client `cred-*` as an access token; None if it lacks the attributes.
pub fn from_client(c: &KcClient) -> Option<Credential> {
    let name = c.client_id.strip_prefix(CRED_PREFIX)?.to_string();
    let created_at = attr(c, "createdAt")?;
    let expires_at = attr(c, "expiresAt");
    let revoked_at = attr(c, "revokedAt");
    let last_used_at = attr(c, "lastUsedAt");
    let expires_epoch = expires_at.as_deref().and_then(epoch_of);
    let revoked_epoch = revoked_at.as_deref().and_then(epoch_of);
    let status = if revoked_at.is_some() {
        CredStatus::Revoked
    } else if expires_epoch.is_some_and(|e| e <= epoch_now()) {
        CredStatus::Expired
    } else {
        CredStatus::Active
    };
    Some(Credential {
        client_id: c.client_id.clone(),
        description: c.description.clone().filter(|d| !d.is_empty()),
        services: attr(c, "services")
            .map(|s| s.split(',').filter(|x| !x.is_empty()).map(str::to_string).collect())
            .unwrap_or_default(),
        token_start: attr(c, "tokenStart"),
        owner: attr(c, "owner"),
        owner_id: attr(c, "ownerId"),
        owner_admin: attr(c, "ownerAdmin").as_deref() == Some("true"),
        created_at: Some(created_at),
        expires_at,
        last_used_epoch: last_used_at.as_deref().and_then(epoch_of),
        last_used_at,
        revoked_by: attr(c, "revokedBy"),
        revoked_reason: attr(c, "revokedReason"),
        // Tokens made before limits existed have none.
        requests_per_minute: attr(c, "requestsPerMinute").and_then(|v| v.parse().ok()).unwrap_or(0),
        revoked_at,
        status,
        expires_epoch,
        revoked_epoch,
        token_hash: attr(c, "tokenHash"),
        keycloak_id: c.id.clone(),
        enabled: c.enabled,
        name,
    })
}

/// The JWTs the gateway must refuse at `now`: those of revoked or expired access tokens.
pub fn denied(creds: &[Credential], now: u64) -> Denied {
    let mut clients: Vec<String> = creds
        .iter()
        .filter(|c| c.revoked_epoch.is_some() || c.expires_epoch.is_some_and(|e| e <= now))
        .map(|c| c.client_id.clone())
        .collect();
    clients.sort();
    Denied { clients }
}

/// Finds the access token a request carries. `Pass` for anything that is not one.
pub fn lookup<'a>(creds: &'a [Credential], authorization: Option<&str>, now: u64) -> Result<Option<&'a Credential>, &'static str> {
    let Some(token) = authorization.and_then(|v| v.strip_prefix("Bearer ")).map(str::trim) else {
        return Ok(None);
    };
    if !token.starts_with(TOKEN_PREFIX) {
        return Ok(None);
    }
    let h = hash(token);
    match creds.iter().find(|c| c.token_hash.as_deref() == Some(h.as_str())) {
        Some(c) if c.revoked_epoch.is_none() && !c.expires_epoch.is_some_and(|e| e <= now) => Ok(Some(c)),
        Some(c) if c.revoked_epoch.is_some() => Err("access token revoked"),
        Some(_) => Err("access token expired"),
        None => Err("unknown access token"),
    }
}

/// Disables access tokens whose time is up, so Keycloak gives their client no new JWT.
pub async fn disable_expired(kc: &Keycloak, creds: &[Credential]) {
    for c in creds.iter().filter(|c| c.enabled && c.status == CredStatus::Expired) {
        match kc.update_client(&c.keycloak_id, Some(false), &HashMap::new()).await {
            Ok(()) => tracing::info!(token = %c.name, "access token expired: disabled"),
            Err(e) => tracing::warn!(token = %c.name, error = %format!("{e:#}"), "could not disable expired access token"),
        }
    }
}

pub fn validate(req: &CreateRequest) -> Result<(), String> {
    check_name(&req.name)?;
    if req.services.is_empty() || req.services.len() > MAX_SERVICES {
        return Err(format!("services: 1 to {MAX_SERVICES}"));
    }
    let mut seen = req.services.clone();
    seen.sort();
    seen.dedup();
    if seen.len() != req.services.len() {
        return Err("services: each service once".into());
    }
    if req.valid_days.is_some_and(|d| d > MAX_VALID_DAYS) {
        return Err(format!("validDays: 1 to {MAX_VALID_DAYS}, or 0 for no end date"));
    }
    if req.requests_per_minute.is_some_and(|r| r > MAX_REQUESTS_PER_MINUTE) {
        return Err(format!("requestsPerMinute: 1 to {MAX_REQUESTS_PER_MINUTE}, or 0 for no limit of its own"));
    }
    if req.description.as_ref().is_some_and(|d| d.chars().count() > 200) {
        return Err("description: at most 200 characters".into());
    }
    Ok(())
}

fn who(user: &AuthUser) -> String {
    user.username.clone().unwrap_or_else(|| user.subject.clone())
}

impl Gateway {
    /// The caller's access tokens; an admin sees every one.
    pub async fn credentials_for(&self, user: &AuthUser) -> Result<Vec<Credential>, ApiError> {
        self.keycloak()?;
        self.fresh().await?;
        let admin = user.require(ROLE_ADMIN).is_ok();
        let used = self.last_used.lock().await;
        let mut list: Vec<Credential> = self
            .registry
            .read()
            .await
            .credentials
            .iter()
            .filter(|c| admin || c.owner_id.as_deref() == Some(user.subject.as_str()))
            .cloned()
            .collect();
        for c in &mut list {
            if let Some(t) = used.get(&c.name).filter(|t| Some(**t) > c.last_used_epoch) {
                c.last_used_at = Some(rfc3339(*t));
            }
        }
        Ok(list)
    }

    /// One of the caller's access tokens (or any, for an admin). Someone else's answers 404.
    async fn credential(&self, name: &str, user: &AuthUser) -> Result<Credential, ApiError> {
        self.credentials_for(user)
            .await?
            .into_iter()
            .find(|c| c.name == name)
            .ok_or_else(|| ApiError::NotFound(format!("no access token {name}")))
    }

    /// Makes an access token for services the caller may call (an admin: any approved service).
    /// Returns it with the token itself, which is never shown again.
    pub async fn create_credential(&self, req: CreateRequest, user: &AuthUser) -> Result<(Credential, String), ApiError> {
        validate(&req).map_err(ApiError::BadRequest)?;
        let kc = self.keycloak()?;
        let services = self.fresh().await?;
        let admin = user.require(ROLE_ADMIN).is_ok();
        let mut grants = Vec::new();
        for name in &req.services {
            let s = services
                .iter()
                .find(|s| &s.name == name && s.status == Status::Approved)
                .ok_or_else(|| ApiError::BadRequest(format!("services: no published service {name}")))?;
            let client = kc
                .client_by_client_id(&s.audience)
                .await
                .map_err(unavailable)?
                .ok_or_else(|| ApiError::Conflict(format!("{name}: Keycloak has no client {}", s.audience)))?;
            if !admin && !kc.user_has_client_role(&user.subject, &client.id, "invoke").await.map_err(unavailable)? {
                return Err(ApiError::Denied(format!("you may not call {name}, so your access token cannot either")));
            }
            grants.push(client.id);
        }
        if self.registry.read().await.credentials.iter().any(|c| c.name == req.name) {
            return Err(ApiError::Conflict(format!("an access token named {} exists", req.name)));
        }
        let token = new_token().map_err(unavailable)?;
        let days = req.valid_days.unwrap_or(DEFAULT_VALID_DAYS);
        let rpm = req.requests_per_minute.unwrap_or(DEFAULT_REQUESTS_PER_MINUTE);
        let mut attributes = attrs([
            ("owner", who(user)),
            ("ownerId", user.subject.clone()),
            ("ownerAdmin", admin.to_string()),
            ("createdAt", now()),
            ("services", req.services.join(",")),
            ("tokenHash", hash(&token)),
            ("tokenStart", token.chars().take(TOKEN_PREFIX.len() + 6).collect()),
            ("requestsPerMinute", rpm.to_string()),
        ]);
        if days > 0 {
            attributes.insert(format!("{ATTR}expiresAt"), rfc3339(epoch_now() + u64::from(days) * 86_400));
        }
        let client_id = format!("{CRED_PREFIX}{}", req.name);
        let description = req.description.clone().unwrap_or_default();
        let uuid = match kc
            .create_service_account_client(&client_id, &description, &attributes)
            .await
            .map_err(unavailable)?
        {
            Created::Id(id) => id,
            Created::AlreadyExists => return Err(ApiError::Conflict(format!("Keycloak already has a client {client_id}"))),
        };
        // Roles; on failure take the client away again, so nothing half-made stays.
        let finish = async {
            let account = kc.service_account_user(&uuid).await?;
            for service in &grants {
                kc.grant_client_role(&account, service, "invoke").await?;
            }
            anyhow::Ok(())
        };
        if let Err(e) = finish.await {
            let _ = kc.delete_client(&uuid).await;
            return Err(unavailable(e));
        }
        tracing::info!(token = %req.name, owner = ?user.username, services = ?req.services, days, rpm, "access token created");
        Ok((self.credential(&req.name, user).await?, token))
    }

    /// Revokes an access token: the gateway refuses it at once, and its JWTs within seconds.
    pub async fn revoke_credential(&self, name: &str, user: &AuthUser) -> Result<Credential, ApiError> {
        let kc = self.keycloak()?;
        let c = self.credential(name, user).await?;
        if c.status != CredStatus::Revoked {
            self.revoke(kc, &c, &who(user), None).await.map_err(unavailable)?;
        }
        self.credential(name, user).await
    }

    async fn revoke(&self, kc: &Keycloak, c: &Credential, by: &str, reason: Option<&str>) -> anyhow::Result<()> {
        let mut set = attrs([("revokedAt", now()), ("revokedBy", by.to_string())]);
        if let Some(r) = reason {
            set.insert(format!("{ATTR}revokedReason"), r.to_string());
        }
        kc.update_client(&c.keycloak_id, Some(false), &set).await?;
        self.minted.lock().await.remove(&c.client_id);
        self.buckets.lock().await.remove(&c.name);
        tracing::info!(token = %c.name, by, reason, "access token revoked");
        self.refresh().await
    }

    /// Deletes a revoked or expired access token once the last JWT made for it has expired: until
    /// then the gateway must keep refusing those, which it knows only while the token exists.
    pub async fn delete_credential(&self, name: &str, user: &AuthUser) -> Result<(), ApiError> {
        let kc = self.keycloak()?;
        let c = self.credential(name, user).await?;
        let ended = match c.status {
            CredStatus::Active => return Err(ApiError::Conflict(format!("revoke {name} first"))),
            CredStatus::Revoked => c.revoked_epoch,
            CredStatus::Expired => c.expires_epoch,
        }
        .unwrap_or(0);
        let safe = ended + JWT_MINUTES * 60;
        if safe > epoch_now() {
            return Err(ApiError::Conflict(format!("it can be deleted from {}", rfc3339(safe))));
        }
        kc.delete_client(&c.keycloak_id).await.map_err(unavailable)?;
        tracing::info!(token = %name, by = ?user.username, "access token deleted");
        self.refresh().await.map_err(unavailable)
    }

    /// The gateway's question for every request (ext_authz): swap an access token for a JWT.
    pub async fn authorize(&self, authorization: Option<&str>) -> Authz {
        let now = epoch_now();
        let found = {
            let r = self.registry.read().await;
            match lookup(&r.credentials, authorization, now) {
                Ok(None) => return Authz::Pass,
                Ok(Some(c)) => (c.name.clone(), c.client_id.clone(), c.keycloak_id.clone(), c.requests_per_minute),
                Err(reason) => return Authz::Deny(401, reason),
            }
        };
        let (name, client_id, uuid, rpm) = found;
        self.last_used.lock().await.insert(name.clone(), now);
        if rpm > 0
            && let Err(wait) = self.buckets.lock().await.entry(name.clone()).or_insert_with(|| Bucket::full(rpm)).take(rpm, Instant::now())
        {
            return Authz::Limited(wait);
        }
        match self.jwt_for(&client_id, &uuid).await {
            Ok(jwt) => Authz::Swap(jwt),
            Err(e) => {
                tracing::warn!(token = %name, error = %format!("{e:#}"), "could not get a JWT for an access token");
                Authz::Deny(503, "identity service unavailable")
            }
        }
    }

    /// A JWT of the client, from the cache or new from Keycloak.
    async fn jwt_for(&self, client_id: &str, uuid: &str) -> anyhow::Result<String> {
        let kc = self.keycloak.as_ref().ok_or_else(|| anyhow::anyhow!("no Keycloak client"))?;
        let mut minted = self.minted.lock().await;
        if let Some((jwt, renew)) = minted.get(client_id)
            && Instant::now() < *renew
        {
            return Ok(jwt.clone());
        }
        let secret = kc.client_secret(uuid).await?;
        let t = kc.client_token(client_id, &secret).await?;
        // Renew a minute early, so a caller never gets a JWT about to expire.
        let renew = Instant::now() + Duration::from_secs(t.expires_in.saturating_sub(60).max(10));
        minted.insert(client_id.to_string(), (t.access_token.clone(), renew));
        Ok(t.access_token)
    }

    /// Writes last use to Keycloak, at most every LAST_USED_EVERY seconds per token.
    pub(crate) async fn save_last_used(&self, kc: &Keycloak, creds: &[Credential]) {
        let used = self.last_used.lock().await.clone();
        for c in creds {
            let Some(&t) = used.get(&c.name) else { continue };
            if c.last_used_epoch.is_some_and(|s| t < s + LAST_USED_EVERY) {
                continue;
            }
            if let Err(e) = kc.update_attributes(&c.keycloak_id, &attrs([("lastUsedAt", rfc3339(t))])).await {
                tracing::warn!(token = %c.name, error = %format!("{e:#}"), "could not save last use");
            }
        }
    }

    /// Revokes active access tokens whose owner lost access since making them.
    pub(crate) async fn check_owners(&self, kc: &Keycloak) {
        let creds = self.registry.read().await.credentials.clone();
        let services = self.services().await.unwrap_or_default();
        for c in creds.iter().filter(|c| c.status == CredStatus::Active) {
            match self.owner_lost(kc, c, &services).await {
                Ok(Some(reason)) => {
                    if let Err(e) = self.revoke(kc, c, "catalyx", Some(&reason)).await {
                        tracing::warn!(token = %c.name, error = %format!("{e:#}"), "could not revoke");
                    }
                }
                Ok(None) => {}
                Err(e) => tracing::warn!(token = %c.name, error = %format!("{e:#}"), "could not check the owner"),
            }
        }
    }

    /// Why the owner may no longer hold this token, if so.
    async fn owner_lost(&self, kc: &Keycloak, c: &Credential, services: &[crate::gateway::Service]) -> anyhow::Result<Option<String>> {
        let Some(owner) = c.owner_id.as_deref() else { return Ok(Some("no owner recorded".into())) };
        match kc.user_enabled(owner).await? {
            None => return Ok(Some("the owner's account was deleted".into())),
            Some(false) => return Ok(Some("the owner's account is disabled".into())),
            Some(true) => {}
        }
        if c.owner_admin {
            let api = kc.client_by_client_id(&self.role_client).await?.ok_or_else(|| anyhow::anyhow!("no client {}", self.role_client))?;
            return Ok((!kc.user_has_client_role(owner, &api.id, ROLE_ADMIN).await?).then(|| "the owner is no longer a Catalyx admin".into()));
        }
        for name in &c.services {
            let Some(s) = services.iter().find(|s| &s.name == name) else {
                return Ok(Some(format!("{name} is no longer published")));
            };
            let Some(client) = kc.client_by_client_id(&s.audience).await? else {
                return Ok(Some(format!("{name} is no longer published")));
            };
            if !kc.user_has_client_role(owner, &client.id, "invoke").await? {
                return Ok(Some(format!("the owner may no longer call {name}")));
            }
        }
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn client(id: &str, attributes: &[(&str, &str)]) -> KcClient {
        KcClient {
            id: "uuid".into(),
            client_id: id.into(),
            enabled: true,
            description: None,
            attributes: attributes.iter().map(|(k, v)| (format!("{ATTR}{k}"), v.to_string())).collect(),
        }
    }

    #[test]
    fn makes_unguessable_tokens_and_keeps_only_their_hash() {
        let (a, b) = (new_token().unwrap(), new_token().unwrap());
        assert!(a.starts_with("cxt_") && a.len() == 4 + 43, "{a}");
        assert_ne!(a, b);
        assert!(a[4..].chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
        assert_eq!(hash("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert_eq!(base64url(b"hi?"), "aGk_");
        assert_eq!(base64url(b"hi"), "aGk");
    }

    #[test]
    fn reads_access_tokens_from_keycloak_clients() {
        let c = from_client(&client(
            "cred-reports",
            &[("createdAt", "2026-12-15T10:00:00Z"), ("services", "billing,hello"), ("owner", "dev1"), ("tokenHash", "h")],
        ))
        .unwrap();
        assert_eq!((c.name.as_str(), c.status, c.expires_at.as_deref()), ("reports", CredStatus::Active, None));
        assert_eq!(c.services, ["billing", "hello"]);
        let old = from_client(&client("cred-old", &[("createdAt", "2020-01-01T00:00:00Z"), ("expiresAt", "2020-02-01T00:00:00Z")])).unwrap();
        assert_eq!(old.status, CredStatus::Expired);
        assert!(from_client(&client("cred-x", &[])).is_none());
    }

    #[test]
    fn finds_tokens_by_hash_and_refuses_revoked_or_expired_ones() {
        let now = 2_000_000_000;
        let token = "cxt_secret";
        let mut ok = from_client(&client("cred-a", &[("createdAt", "2026-12-15T10:00:00Z")])).unwrap();
        ok.token_hash = Some(hash(token));
        let bearer = format!("Bearer {token}");
        assert_eq!(lookup(std::slice::from_ref(&ok), Some(&bearer), now).unwrap().unwrap().name, "a");
        assert!(lookup(std::slice::from_ref(&ok), Some("Bearer eyJ.a.b"), now).unwrap().is_none());
        assert!(lookup(std::slice::from_ref(&ok), None, now).unwrap().is_none());
        assert_eq!(lookup(std::slice::from_ref(&ok), Some("Bearer cxt_other"), now).unwrap_err(), "unknown access token");

        let mut revoked = ok.clone();
        revoked.revoked_epoch = Some(now - 1);
        assert_eq!(lookup(std::slice::from_ref(&revoked), Some(&bearer), now).unwrap_err(), "access token revoked");
        let mut expired = ok.clone();
        expired.expires_epoch = Some(now);
        assert_eq!(lookup(std::slice::from_ref(&expired), Some(&bearer), now).unwrap_err(), "access token expired");

        revoked.client_id = "cred-r".into();
        expired.client_id = "cred-e".into();
        assert_eq!(denied(&[ok, revoked, expired], now).clients, ["cred-e", "cred-r"]);
    }

    #[test]
    fn validates_requests() {
        let req = |name: &str, services: &[&str], days: Option<u32>| CreateRequest {
            name: name.into(),
            description: None,
            services: services.iter().map(|s| s.to_string()).collect(),
            valid_days: days,
            requests_per_minute: None,
        };
        assert!(validate(&req("reports", &["hello"], Some(30))).is_ok());
        assert!(validate(&req("reports", &["hello"], Some(0))).is_ok(), "0 = no end date");
        assert!(validate(&req("reports", &[], None)).is_err());
        assert!(validate(&req("reports", &["a", "a"], None)).is_err());
        assert!(validate(&req("reports", &["a"], Some(366))).is_err());
        assert!(validate(&req("Reports", &["a"], None)).is_err());
        let mut fast = req("reports", &["a"], None);
        fast.requests_per_minute = Some(MAX_REQUESTS_PER_MINUTE + 1);
        assert!(validate(&fast).is_err());
        fast.requests_per_minute = Some(0);
        assert!(validate(&fast).is_ok(), "0 = no limit of its own");
    }

    #[test]
    fn limits_each_token_to_its_requests_a_minute() {
        let start = Instant::now();
        let mut b = Bucket { tokens: 3.0, at: start };
        for _ in 0..3 {
            assert_eq!(b.take(3, start), Ok(()));
        }
        assert_eq!(b.take(3, start), Err(20), "one request every 20 s at 3 a minute");
        assert_eq!(b.take(3, start + Duration::from_secs(20)), Ok(()), "refilled evenly");
        assert!(b.take(3, start + Duration::from_secs(21)).is_err());
        let mut b = Bucket { tokens: 0.0, at: start };
        assert_eq!(b.take(60, start + Duration::from_secs(3600)), Ok(()));
        assert!(b.tokens <= 59.0, "never more than a minute's worth");
    }
}
