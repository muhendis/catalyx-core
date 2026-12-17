//! Access tokens (D48): how programs call the services behind the gateway, with the standard OAuth2
//! client credentials grant.
//!
//! A developer makes an access token in the app for the services they may call (an admin: any).
//! Behind it is a Keycloak client `cred-<name>`: confidential, with a service account that holds the
//! role `invoke` of each chosen service. The app shows its client id, its secret (once) and the
//! realm's token URL. The program gets a 5-minute JWT from Keycloak with them and calls the gateway
//! with it; the gateway checks it like any other token (signature, the service's audience, rate
//! limits). The API is not on the request path.
//!
//! The client's attributes `catalyx.credential.*` hold the owner, the services, the end date, its
//! requests a minute and whether it was revoked. Keycloak keeps the secret; a new one can be made at
//! any time (the old one stops at once).
//!
//! Revoking works at once: the client is disabled, so Keycloak gives it no new JWT, and the gateway
//! refuses the JWTs already made for it (claim `azp`) within seconds. A token also stops when its time
//! is up, or when its owner loses access: the owner's account is disabled or deleted, or they no
//! longer hold a chosen service's role (or `catalyx-admin`, for tokens an admin made); the API checks
//! every few minutes. Each token's requests a minute are counted by the gateway ([`client_limits`]).

use std::{
    collections::HashMap,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};

use crate::{
    auth::{ApiError, AuthUser, ROLE_ADMIN},
    gateway::{Gateway, Status, check_name, now, unavailable},
    keycloak::{Created, KcClient, Keycloak},
};

/// Keycloak client ids of access tokens.
pub const CRED_PREFIX: &str = "cred-";
const ATTR: &str = "catalyx.credential.";
pub const DEFAULT_VALID_DAYS: u32 = 90;
pub const MAX_VALID_DAYS: u32 = 365;
const MAX_SERVICES: usize = 20;
/// Requests a minute an access token may make when its maker picks none; 0 = no limit of its own.
pub const DEFAULT_REQUESTS_PER_MINUTE: u32 = 600;
/// The most a token may be given, the same as a service's.
pub const MAX_REQUESTS_PER_MINUTE: u32 = 100_000;

/// How long the JWTs of an access token's client live (Keycloak client attribute).
pub const JWT_SECONDS: u64 = 300;
/// How often owners' access is checked.
pub const OWNER_CHECK_EVERY: Duration = Duration::from_secs(300);
/// Last use is written to Keycloak at most this often per token.
const LAST_USED_EVERY: u64 = 600;
/// How many of the latest client sign-in events are read for last use.
const LOGIN_EVENTS: u32 = 500;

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
    /// The program's client id, `cred-<name>`.
    pub client_id: String,
    pub description: Option<String>,
    pub services: Vec<String>,
    pub owner: Option<String>,
    #[serde(skip)]
    pub owner_id: Option<String>,
    pub created_at: Option<String>,
    /// None: no end date (works until revoked).
    pub expires_at: Option<String>,
    /// When the program last got a JWT with it.
    pub last_used_at: Option<String>,
    pub revoked_at: Option<String>,
    pub revoked_by: Option<String>,
    pub revoked_reason: Option<String>,
    /// Its own limit, over every app it calls; 0 = none (the apps' limits still apply).
    pub requests_per_minute: u32,
    pub status: CredStatus,
    #[serde(skip)]
    created_epoch: u64,
    #[serde(skip)]
    expires_epoch: Option<u64>,
    #[serde(skip)]
    revoked_epoch: Option<u64>,
    #[serde(skip)]
    last_used_epoch: Option<u64>,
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

/// What a program needs, shown once when a token is made or gets a new secret.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Issued {
    pub credential: Credential,
    pub client_id: String,
    pub client_secret: String,
    pub token_url: String,
}

/// What the gateway refuses: the JWTs of revoked or expired access tokens (`azp`).
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Denied {
    pub clients: Vec<String>,
}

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
        owner: attr(c, "owner"),
        owner_id: attr(c, "ownerId"),
        owner_admin: attr(c, "ownerAdmin").as_deref() == Some("true"),
        created_epoch: epoch_of(&created_at).unwrap_or(0),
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

/// Each active access token's own requests a minute, by client id, for the gateway: tokens without a
/// limit of their own are left out.
pub fn client_limits(creds: &[Credential], now: u64) -> Vec<(String, u32)> {
    let mut limits: Vec<(String, u32)> = creds
        .iter()
        .filter(|c| c.revoked_epoch.is_none() && !c.expires_epoch.is_some_and(|e| e <= now) && c.requests_per_minute > 0)
        .map(|c| (c.client_id.clone(), c.requests_per_minute))
        .collect();
    limits.sort();
    limits
}

/// Disables access tokens whose time is up, so Keycloak gives their client no new JWT.
pub async fn disable_expired(kc: &Keycloak, creds: &[Credential]) {
    for c in creds.iter().filter(|c| c.enabled && c.status == CredStatus::Expired) {
        match kc.update_client(&c.keycloak_id, Some(false), &HashMap::new()).await {
            Ok(()) => tracing::info!(target: "catalyx::audit", token = %c.name, "access token expired: disabled"),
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
            if let Some(t) = used.get(&c.name).filter(|t| **t >= c.created_epoch && Some(**t) > c.last_used_epoch) {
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
    /// Returns it with its client secret, which is never shown again.
    pub async fn create_credential(&self, req: CreateRequest, user: &AuthUser) -> Result<Issued, ApiError> {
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
        let days = req.valid_days.unwrap_or(DEFAULT_VALID_DAYS);
        let rpm = req.requests_per_minute.unwrap_or(DEFAULT_REQUESTS_PER_MINUTE);
        let mut attributes = attrs([
            ("owner", who(user)),
            ("ownerId", user.subject.clone()),
            ("ownerAdmin", admin.to_string()),
            ("createdAt", now()),
            ("services", req.services.join(",")),
            ("requestsPerMinute", rpm.to_string()),
        ]);
        if days > 0 {
            attributes.insert(format!("{ATTR}expiresAt"), rfc3339(epoch_now() + u64::from(days) * 86_400));
        }
        let client_id = format!("{CRED_PREFIX}{}", req.name);
        let description = req.description.clone().unwrap_or_default();
        let uuid = match kc
            .create_service_account_client(&client_id, &description, &attributes, &self.web_origins, JWT_SECONDS)
            .await
            .map_err(unavailable)?
        {
            Created::Id(id) => id,
            Created::AlreadyExists => return Err(ApiError::Conflict(format!("Keycloak already has a client {client_id}"))),
        };
        // Roles, then the secret Keycloak made; on failure take the client away again, so nothing
        // half-made stays.
        let finish = async {
            let account = kc.service_account_user(&uuid).await?;
            for service in &grants {
                kc.grant_client_role(&account, service, "invoke").await?;
            }
            kc.client_secret(&uuid).await
        };
        let secret = match finish.await {
            Ok(secret) => secret,
            Err(e) => {
                let _ = kc.delete_client(&uuid).await;
                return Err(unavailable(e));
            }
        };
        tracing::info!(target: "catalyx::audit", token = %req.name, owner = ?user.username, services = ?req.services, days, rpm, "access token created");
        Ok(self.issued(self.credential(&req.name, user).await?, secret))
    }

    fn issued(&self, credential: Credential, client_secret: String) -> Issued {
        Issued { client_id: credential.client_id.clone(), credential, client_secret, token_url: self.token_url.clone() }
    }

    /// A new secret for an active access token: the old one stops at once; JWTs already made with it
    /// live out their few minutes.
    pub async fn rotate_credential(&self, name: &str, user: &AuthUser) -> Result<Issued, ApiError> {
        let kc = self.keycloak()?;
        let c = self.credential(name, user).await?;
        if c.status != CredStatus::Active {
            return Err(ApiError::Conflict(format!("{name} is {:?}: only an active access token gets a new secret", c.status).to_lowercase()));
        }
        // Tokens made before D48 get the settings new ones are made with.
        kc.set_machine_settings(&c.keycloak_id, &self.web_origins, JWT_SECONDS).await.map_err(unavailable)?;
        let secret = kc.regenerate_secret(&c.keycloak_id).await.map_err(unavailable)?;
        tracing::info!(target: "catalyx::audit", token = %name, by = ?user.username, "access token secret renewed");
        Ok(self.issued(c, secret))
    }

    /// Revokes an access token: Keycloak gives it no new JWT, and the gateway refuses the ones it has
    /// within seconds.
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
        tracing::info!(target: "catalyx::audit", token = %c.name, by, reason, "access token revoked");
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
        let safe = ended + JWT_SECONDS;
        if safe > epoch_now() {
            return Err(ApiError::Conflict(format!("it can be deleted from {}", rfc3339(safe))));
        }
        kc.delete_client(&c.keycloak_id).await.map_err(unavailable)?;
        tracing::info!(target: "catalyx::audit", token = %name, by = ?user.username, "access token deleted");
        self.refresh().await.map_err(unavailable)
    }

    /// Notes when each access token last got a JWT, from Keycloak's client sign-in events.
    pub(crate) async fn read_logins(&self, kc: &Keycloak) {
        match kc.client_logins(LOGIN_EVENTS).await {
            Ok(events) => {
                let mut used = self.last_used.lock().await;
                for (client, t) in events {
                    if let Some(name) = client.strip_prefix(CRED_PREFIX) {
                        let last = used.entry(name.to_string()).or_insert(t);
                        *last = (*last).max(t);
                    }
                }
            }
            Err(e) => tracing::warn!(error = %format!("{e:#}"), "could not read client sign-in events"),
        }
    }

    /// Writes last use to Keycloak, at most every LAST_USED_EVERY seconds per token.
    pub(crate) async fn save_last_used(&self, kc: &Keycloak, creds: &[Credential]) {
        let used = self.last_used.lock().await.clone();
        for c in creds {
            let Some(&t) = used.get(&c.name) else { continue };
            if t < c.created_epoch || c.last_used_epoch.is_some_and(|s| t < s + LAST_USED_EVERY) {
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
    fn reads_access_tokens_from_keycloak_clients() {
        let c = from_client(&client(
            "cred-reports",
            &[("createdAt", "2026-12-15T10:00:00Z"), ("services", "billing,hello"), ("owner", "dev1"), ("requestsPerMinute", "60")],
        ))
        .unwrap();
        assert_eq!((c.name.as_str(), c.client_id.as_str(), c.status, c.expires_at.as_deref()), ("reports", "cred-reports", CredStatus::Active, None));
        assert_eq!((c.services.as_slice(), c.requests_per_minute), (["billing".to_string(), "hello".to_string()].as_slice(), 60));
        let old = from_client(&client("cred-old", &[("createdAt", "2020-01-01T00:00:00Z"), ("expiresAt", "2020-02-01T00:00:00Z")])).unwrap();
        assert_eq!((old.status, old.requests_per_minute), (CredStatus::Expired, 0));
        assert!(from_client(&client("cred-x", &[])).is_none());
        assert!(from_client(&client("svc-x", &[("createdAt", "2026-12-15T10:00:00Z")])).is_none());
    }

    #[test]
    fn the_gateway_refuses_revoked_or_expired_tokens_and_limits_the_others() {
        let now = 2_000_000_000;
        let make = |id: &str, rpm: &str| from_client(&client(id, &[("createdAt", "2026-12-15T10:00:00Z"), ("requestsPerMinute", rpm)])).unwrap();
        let ok = make("cred-a", "60");
        let open = make("cred-o", "0");
        let mut revoked = make("cred-r", "60");
        revoked.revoked_epoch = Some(now - 1);
        let mut expired = make("cred-e", "60");
        expired.expires_epoch = Some(now);
        let all = [ok, open, revoked, expired];
        assert_eq!(denied(&all, now).clients, ["cred-e", "cred-r"]);
        assert_eq!(client_limits(&all, now), [("cred-a".to_string(), 60)], "no limit of its own: left out");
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
}
