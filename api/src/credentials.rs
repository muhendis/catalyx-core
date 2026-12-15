//! Credentials (D43): machine callers of the services behind the gateway, made in the app.
//!
//! A credential is a Keycloak client `cred-<name>` with a service account and nothing else. Its
//! service account holds the role `invoke` of each service it may call, so Keycloak puts those
//! services into its tokens' audience. Attributes `catalyx.credential.*` hold the owner, the
//! services, when it expires and whether it was revoked; Keycloak's own `access.token.lifespan`
//! sets how long its tokens live. Tokens come from Keycloak (client credentials grant), either from
//! the caller itself or through the app; Keycloak's events (`CLIENT_LOGIN`) list every token issued.
//!
//! Revoking works at once: the gateway refuses every token of a revoked or expired credential
//! (claim `azp`), and a single revoked token (claim `jti`) until it would have expired anyway.

use std::{
    collections::HashMap,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    auth::{ApiError, AuthUser, ROLE_ADMIN},
    gateway::{Gateway, Status, check_name, now, unavailable},
    keycloak::{Created, KcClient, Keycloak},
};

/// Keycloak client ids of credentials.
pub const CRED_PREFIX: &str = "cred-";
const ATTR: &str = "catalyx.credential.";
/// Keycloak's per-client access token lifespan, in seconds.
const LIFESPAN: &str = "access.token.lifespan";
pub const DEFAULT_TOKEN_MINUTES: u32 = 5;
pub const MAX_TOKEN_MINUTES: u32 = 60;
pub const DEFAULT_VALID_DAYS: u32 = 90;
pub const MAX_VALID_DAYS: u32 = 365;
const MAX_SERVICES: usize = 20;
const EVENTS_MAX: u32 = 200;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CredStatus {
    Active,
    Expired,
    Revoked,
}

/// A token revoked on its own, kept until it would have expired.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RevokedToken {
    pub jti: String,
    pub exp: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Credential {
    pub name: String,
    /// The client id the caller uses for the client credentials grant.
    pub client_id: String,
    pub description: Option<String>,
    pub services: Vec<String>,
    pub token_minutes: u32,
    pub owner: Option<String>,
    #[serde(skip)]
    pub owner_id: Option<String>,
    pub created_at: Option<String>,
    pub expires_at: Option<String>,
    pub revoked_at: Option<String>,
    pub revoked_by: Option<String>,
    pub status: CredStatus,
    #[serde(skip)]
    expires_epoch: Option<u64>,
    #[serde(skip)]
    revoked_epoch: Option<u64>,
    #[serde(skip)]
    revoked_tokens: Vec<RevokedToken>,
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
    #[serde(default)]
    pub token_minutes: Option<u32>,
    #[serde(default)]
    pub valid_days: Option<u32>,
}

/// What the gateway refuses: credentials (`azp`) and single tokens (`jti`).
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Denied {
    pub clients: Vec<String>,
    pub tokens: Vec<String>,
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

/// A Keycloak client `cred-*` as a credential; None if it lacks the credential attributes.
pub fn from_client(c: &KcClient) -> Option<Credential> {
    let name = c.client_id.strip_prefix(CRED_PREFIX)?.to_string();
    let created_at = attr(c, "createdAt")?;
    let expires_at = attr(c, "expiresAt");
    let revoked_at = attr(c, "revokedAt");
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
        token_minutes: c
            .attributes
            .get(LIFESPAN)
            .and_then(|v| v.parse::<u32>().ok())
            .map(|s| (s / 60).max(1))
            .unwrap_or(DEFAULT_TOKEN_MINUTES),
        owner: attr(c, "owner"),
        owner_id: attr(c, "ownerId"),
        created_at: Some(created_at),
        expires_at,
        revoked_by: attr(c, "revokedBy"),
        revoked_at,
        status,
        expires_epoch,
        revoked_epoch,
        revoked_tokens: attr(c, "revokedTokens").and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default(),
        keycloak_id: c.id.clone(),
        enabled: c.enabled,
        name,
    })
}

/// What the gateway must refuse at `now`: every token of a revoked or expired credential, and single
/// revoked tokens that have not expired yet.
pub fn denied(creds: &[Credential], now: u64) -> Denied {
    let mut d = Denied::default();
    for c in creds {
        if c.revoked_epoch.is_some() || c.expires_epoch.is_some_and(|e| e <= now) {
            d.clients.push(c.client_id.clone());
        } else {
            d.tokens.extend(c.revoked_tokens.iter().filter(|t| t.exp > now).map(|t| t.jti.clone()));
        }
    }
    d.clients.sort();
    d.tokens.sort();
    d
}

/// Disables credentials whose time is up, so Keycloak issues them no new tokens.
pub async fn disable_expired(kc: &Keycloak, creds: &[Credential]) {
    for c in creds.iter().filter(|c| c.enabled && c.status == CredStatus::Expired) {
        match kc.update_client(&c.keycloak_id, Some(false), &HashMap::new()).await {
            Ok(()) => tracing::info!(credential = %c.name, "credential expired: disabled"),
            Err(e) => tracing::warn!(credential = %c.name, error = %format!("{e:#}"), "could not disable expired credential"),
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
    if req.token_minutes.is_some_and(|m| m == 0 || m > MAX_TOKEN_MINUTES) {
        return Err(format!("tokenMinutes: 1 to {MAX_TOKEN_MINUTES}"));
    }
    if req.valid_days.is_some_and(|d| d == 0 || d > MAX_VALID_DAYS) {
        return Err(format!("validDays: 1 to {MAX_VALID_DAYS}"));
    }
    if req.description.as_ref().is_some_and(|d| d.chars().count() > 200) {
        return Err("description: at most 200 characters".into());
    }
    Ok(())
}

/// The `jti` and `exp` of a token Keycloak just issued (read, not verified: it came straight from it).
fn token_id(token: &str) -> Option<(String, u64)> {
    let payload = token.split('.').nth(1)?;
    let claims: Value = serde_json::from_slice(&base64url(payload)?).ok()?;
    Some((claims["jti"].as_str()?.to_string(), claims["exp"].as_u64()?))
}

fn base64url(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let (mut buf, mut bits) = (0u32, 0u32);
    for c in s.bytes().filter(|c| *c != b'=') {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'-' => 62,
            b'_' => 63,
            _ => return None,
        };
        buf = (buf << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }
    Some(out)
}

fn who(user: &AuthUser) -> String {
    user.username.clone().unwrap_or_else(|| user.subject.clone())
}

impl Gateway {
    async fn fresh_credentials(&self) -> Result<Vec<Credential>, ApiError> {
        self.fresh().await?;
        Ok(self.registry.read().await.credentials.clone())
    }

    /// The caller's credentials; an admin sees every one.
    pub async fn credentials_for(&self, user: &AuthUser) -> Result<Vec<Credential>, ApiError> {
        self.keycloak()?;
        let all = self.fresh_credentials().await?;
        let admin = user.require(ROLE_ADMIN).is_ok();
        Ok(all.into_iter().filter(|c| admin || c.owner_id.as_deref() == Some(user.subject.as_str())).collect())
    }

    /// One credential of the caller (or any, for an admin). Someone else's answers 404, like a missing one.
    async fn credential(&self, name: &str, user: &AuthUser) -> Result<Credential, ApiError> {
        self.credentials_for(user)
            .await?
            .into_iter()
            .find(|c| c.name == name)
            .ok_or_else(|| ApiError::NotFound(format!("no credential {name}")))
    }

    fn active(c: &Credential) -> Result<(), ApiError> {
        match c.status {
            CredStatus::Active => Ok(()),
            CredStatus::Expired => Err(ApiError::Conflict(format!("{} has expired", c.name))),
            CredStatus::Revoked => Err(ApiError::Conflict(format!("{} is revoked", c.name))),
        }
    }

    /// Makes a credential for services the caller may call (an admin: any approved service).
    /// Returns it with its secret, which is shown once.
    pub async fn create_credential(&self, req: CreateRequest, user: &AuthUser) -> Result<(Credential, String), ApiError> {
        validate(&req).map_err(ApiError::BadRequest)?;
        let kc = self.keycloak()?;
        let services = self.fresh().await?;
        let admin = user.require(ROLE_ADMIN).is_ok();
        // Each service: approved, its Keycloak client found, and callable by the requester.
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
                return Err(ApiError::Denied(format!(
                    "you may not call {name}, so you cannot give a credential access to it"
                )));
            }
            grants.push(client.id);
        }
        if self.registry.read().await.credentials.iter().any(|c| c.name == req.name) {
            return Err(ApiError::Conflict(format!("a credential named {} exists", req.name)));
        }
        let minutes = req.token_minutes.unwrap_or(DEFAULT_TOKEN_MINUTES);
        let days = req.valid_days.unwrap_or(DEFAULT_VALID_DAYS);
        let mut attributes = attrs([
            ("owner", who(user)),
            ("ownerId", user.subject.clone()),
            ("createdAt", now()),
            ("expiresAt", rfc3339(epoch_now() + u64::from(days) * 86_400)),
            ("services", req.services.join(",")),
        ]);
        attributes.insert(LIFESPAN.into(), (minutes * 60).to_string());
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
        // Roles and secret; on failure take the client away again, so nothing half-made stays.
        let finish = async {
            let account = kc.service_account_user(&uuid).await?;
            for service in &grants {
                kc.grant_client_role(&account, service, "invoke").await?;
            }
            kc.client_secret(&uuid).await
        };
        let secret = match finish.await {
            Ok(s) => s,
            Err(e) => {
                let _ = kc.delete_client(&uuid).await;
                return Err(unavailable(e));
            }
        };
        tracing::info!(credential = %req.name, owner = ?user.username, services = ?req.services, "credential created");
        Ok((self.credential(&req.name, user).await?, secret))
    }

    /// A token for the credential, issued by Keycloak through the app.
    pub async fn issue_token(&self, name: &str, user: &AuthUser) -> Result<Value, ApiError> {
        let kc = self.keycloak()?;
        let c = self.credential(name, user).await?;
        Self::active(&c)?;
        let secret = kc.client_secret(&c.keycloak_id).await.map_err(unavailable)?;
        let t = kc.client_token(&c.client_id, &secret).await.map_err(unavailable)?;
        let (jti, exp) = token_id(&t.access_token).unzip();
        tracing::info!(credential = %name, by = ?user.username, token = ?jti, "token issued in the app");
        Ok(json!({
            "accessToken": t.access_token,
            "tokenType": "Bearer",
            "expiresIn": t.expires_in,
            "tokenId": jti,
            "expiresAt": exp.map(rfc3339),
        }))
    }

    /// Every token Keycloak issued to the credential (newest first), and refused token requests.
    pub async fn tokens(&self, name: &str, user: &AuthUser) -> Result<Value, ApiError> {
        let kc = self.keycloak()?;
        let c = self.credential(name, user).await?;
        let events = kc.token_events(&c.client_id, EVENTS_MAX).await.map_err(unavailable)?;
        let now = epoch_now();
        let deny = denied(std::slice::from_ref(&c), now);
        let mut tokens = Vec::new();
        let mut refused = Vec::new();
        for e in events {
            let at = e.time / 1000;
            if e.kind == "CLIENT_LOGIN" {
                let Some(jti) = e.details.get("token_id").cloned() else { continue };
                let exp = at + u64::from(c.token_minutes) * 60;
                let status = if exp <= now {
                    "expired"
                } else if !deny.clients.is_empty() || deny.tokens.contains(&jti) {
                    "revoked"
                } else {
                    "valid"
                };
                tokens.push(json!({
                    "tokenId": jti,
                    "issuedAt": rfc3339(at),
                    "expiresAt": rfc3339(exp),
                    "ipAddress": e.ip_address,
                    "status": status,
                }));
            } else {
                refused.push(json!({ "at": rfc3339(at), "error": e.error, "ipAddress": e.ip_address }));
            }
        }
        Ok(json!({ "credential": c, "tokens": tokens, "refused": refused }))
    }

    /// Revokes one token: the gateway refuses it within seconds, until it would have expired.
    pub async fn revoke_token(&self, name: &str, jti: &str, user: &AuthUser) -> Result<(), ApiError> {
        let kc = self.keycloak()?;
        let c = self.credential(name, user).await?;
        let events = kc.token_events(&c.client_id, EVENTS_MAX).await.map_err(unavailable)?;
        let issued = events
            .iter()
            .find(|e| e.kind == "CLIENT_LOGIN" && e.details.get("token_id").map(String::as_str) == Some(jti))
            .ok_or_else(|| ApiError::NotFound(format!("{name} has no token {jti}")))?;
        let now = epoch_now();
        let exp = issued.time / 1000 + u64::from(c.token_minutes) * 60;
        if exp <= now || c.revoked_tokens.iter().any(|t| t.jti == jti) {
            return Ok(()); // expired or already refused
        }
        let mut list: Vec<RevokedToken> = c.revoked_tokens.iter().filter(|t| t.exp > now).cloned().collect();
        list.push(RevokedToken { jti: jti.to_string(), exp });
        let value = serde_json::to_string(&list).unwrap_or_default();
        kc.update_attributes(&c.keycloak_id, &attrs([("revokedTokens", value)]))
            .await
            .map_err(unavailable)?;
        tracing::info!(credential = %name, token = %jti, by = ?user.username, "token revoked");
        self.refresh().await.map_err(unavailable)
    }

    /// A new secret; the old one stops working at once. Tokens already issued stay valid until they
    /// expire (revoke them one by one, or the whole credential, to stop them sooner).
    pub async fn rotate_secret(&self, name: &str, user: &AuthUser) -> Result<String, ApiError> {
        let kc = self.keycloak()?;
        let c = self.credential(name, user).await?;
        Self::active(&c)?;
        let secret = kc.regenerate_secret(&c.keycloak_id).await.map_err(unavailable)?;
        tracing::info!(credential = %name, by = ?user.username, "credential secret rotated");
        Ok(secret)
    }

    /// Revokes the credential: no new tokens, and the gateway refuses its tokens within seconds.
    pub async fn revoke_credential(&self, name: &str, user: &AuthUser) -> Result<Credential, ApiError> {
        let kc = self.keycloak()?;
        let c = self.credential(name, user).await?;
        if c.status != CredStatus::Revoked {
            let set = attrs([("revokedAt", now()), ("revokedBy", who(user))]);
            kc.update_client(&c.keycloak_id, Some(false), &set).await.map_err(unavailable)?;
            tracing::info!(credential = %name, by = ?user.username, "credential revoked");
        }
        self.credential(name, user).await
    }

    /// Deletes a revoked or expired credential once its last token has expired: until then the
    /// gateway must keep refusing its tokens, which it knows only while the credential exists.
    pub async fn delete_credential(&self, name: &str, user: &AuthUser) -> Result<(), ApiError> {
        let kc = self.keycloak()?;
        let c = self.credential(name, user).await?;
        let ended = match c.status {
            CredStatus::Active => return Err(ApiError::Conflict(format!("revoke {name} first"))),
            CredStatus::Revoked => c.revoked_epoch,
            CredStatus::Expired => c.expires_epoch,
        }
        .unwrap_or(0);
        let safe = ended + u64::from(c.token_minutes) * 60;
        if safe > epoch_now() {
            return Err(ApiError::Conflict(format!(
                "its last tokens are valid until {}; delete it after that",
                rfc3339(safe)
            )));
        }
        kc.delete_client(&c.keycloak_id).await.map_err(unavailable)?;
        tracing::info!(credential = %name, by = ?user.username, "credential deleted");
        self.refresh().await.map_err(unavailable)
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
            attributes: attributes.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
        }
    }

    #[test]
    fn reads_credentials_from_keycloak_clients() {
        let c = from_client(&client(
            "cred-reports",
            &[
                ("catalyx.credential.createdAt", "2026-12-15T10:00:00Z"),
                ("catalyx.credential.expiresAt", "2999-01-01T00:00:00Z"),
                ("catalyx.credential.services", "billing,hello"),
                ("catalyx.credential.owner", "dev1"),
                ("access.token.lifespan", "900"),
            ],
        ))
        .unwrap();
        assert_eq!((c.name.as_str(), c.token_minutes, c.status), ("reports", 15, CredStatus::Active));
        assert_eq!(c.services, ["billing", "hello"]);
        let old = from_client(&client(
            "cred-old",
            &[("catalyx.credential.createdAt", "2020-01-01T00:00:00Z"), ("catalyx.credential.expiresAt", "2020-02-01T00:00:00Z")],
        ))
        .unwrap();
        assert_eq!((old.status, old.token_minutes), (CredStatus::Expired, DEFAULT_TOKEN_MINUTES));
        assert!(from_client(&client("cred-x", &[])).is_none());
        assert!(from_client(&client("svc-x", &[("catalyx.credential.createdAt", "2026-12-15T10:00:00Z")])).is_none());
    }

    #[test]
    fn denies_revoked_and_expired_credentials_and_revoked_tokens() {
        let now = 2_000_000_000;
        let mut active = from_client(&client("cred-a", &[("catalyx.credential.createdAt", "2026-12-15T10:00:00Z")])).unwrap();
        active.revoked_tokens = vec![
            RevokedToken { jti: "live".into(), exp: now + 60 },
            RevokedToken { jti: "gone".into(), exp: now - 1 },
        ];
        let mut revoked = active.clone();
        revoked.client_id = "cred-r".into();
        revoked.revoked_epoch = Some(now - 10);
        let mut expired = active.clone();
        expired.client_id = "cred-e".into();
        expired.expires_epoch = Some(now - 1);
        let d = denied(&[active, revoked, expired], now);
        assert_eq!(d.clients, ["cred-e", "cred-r"]);
        assert_eq!(d.tokens, ["live"]);
    }

    #[test]
    fn validates_requests() {
        let req = |name: &str, services: &[&str], minutes: Option<u32>, days: Option<u32>| CreateRequest {
            name: name.into(),
            description: None,
            services: services.iter().map(|s| s.to_string()).collect(),
            token_minutes: minutes,
            valid_days: days,
        };
        assert!(validate(&req("reports", &["billing"], Some(15), Some(30))).is_ok());
        assert!(validate(&req("reports", &[], None, None)).is_err());
        assert!(validate(&req("reports", &["a", "a"], None, None)).is_err());
        assert!(validate(&req("reports", &["a"], Some(61), None)).is_err());
        assert!(validate(&req("reports", &["a"], None, Some(366))).is_err());
        assert!(validate(&req("Reports", &["a"], None, None)).is_err());
    }

    #[test]
    fn reads_the_token_id() {
        // {"jti":"abc","exp":5}
        let token = "eyJhbGciOiJSUzI1NiJ9.eyJqdGkiOiJhYmMiLCJleHAiOjV9.sig";
        assert_eq!(token_id(token), Some(("abc".into(), 5)));
        assert_eq!(base64url("aGk"), Some(b"hi".to_vec()));
    }
}
