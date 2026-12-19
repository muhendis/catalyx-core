//! API gateway: the published services, and the Envoy configuration the gateway polls (D41, D42).
//!
//! Services come from two places:
//! - `gateway.services` in values.yaml (CATALYX_GATEWAY_STATIC): published from Git, always on;
//! - the app: a developer asks, an admin approves. These live in Keycloak as clients `svc-<name>`
//!   whose attributes hold the URL, limits and state, and whose role `invoke` is the permission to
//!   call the service. Keycloak's *roles* scope puts `svc-<name>` into the token's audience.
//!
//! Envoy polls routes and clusters from [`Gateway::discovery`] (REST xDS on the internal port);
//! only approved services get a route. Every route refuses the JWTs of revoked or expired access
//! tokens, and each access token's own requests a minute are counted over all routes
//! (`crate::credentials`, D48).

use std::{
    collections::HashMap,
    hash::{DefaultHasher, Hash, Hasher},
    sync::Arc,
    time::{Duration, SystemTime},
};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::{Mutex, RwLock};

use crate::{
    auth::{ApiError, AuthUser, ROLE_ADMIN},
    credentials::{self, CRED_PREFIX, Credential},
    keycloak::{Created, KcClient, Keycloak},
};

/// Keycloak client ids of services published from the app.
pub const CLIENT_PREFIX: &str = "svc-";
const ATTR: &str = "catalyx.gateway.";
const REFRESH_EVERY: Duration = Duration::from_secs(10);
/// How often access tokens' last use is read from Keycloak's events.
const LOGINS_EVERY: Duration = Duration::from_secs(30);
/// Envoy's filter for each access token's own requests a minute (`_gateway.tpl`).
const CLIENT_LIMIT_FILTER: &str = "catalyx.client_ratelimit";
const DEFAULT_LIMIT: u32 = 600;
const MAX_LIMIT: u32 = 100_000;
const MAX_TIMEOUT: u32 = 300;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Pending,
    Approved,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
    /// values.yaml `gateway.services`
    Values,
    /// published in the app
    App,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Service {
    pub name: String,
    /// Path under the app address: `/gateway/<name>/`.
    pub path: String,
    pub audience: String,
    pub url: String,
    pub requests_per_minute: u32,
    pub timeout_seconds: u32,
    pub status: Status,
    pub origin: Origin,
    pub description: Option<String>,
    pub owner: Option<String>,
    #[serde(skip)]
    pub owner_id: Option<String>,
    pub requested_at: Option<String>,
    pub approved_by: Option<String>,
    pub approved_at: Option<String>,
    #[serde(skip)]
    pub(crate) keycloak_id: Option<String>,
}

/// A service from values (CATALYX_GATEWAY_STATIC), as the chart writes it.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StaticService {
    name: String,
    url: String,
    audience: String,
    #[serde(default)]
    requests_per_minute: u32,
    #[serde(default = "default_timeout")]
    timeout_seconds: u32,
}

fn default_timeout() -> u32 {
    30
}

/// Body of POST /api/gateway/services.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PublishRequest {
    pub name: String,
    pub url: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub requests_per_minute: Option<u32>,
    #[serde(default)]
    pub timeout_seconds: Option<u32>,
}

/// Where Envoy sends a service's requests.
#[derive(Debug, PartialEq, Eq)]
pub struct Target {
    pub host: String,
    pub port: u16,
    /// Always ends with `/`.
    pub base: String,
}

/// Parses `http://host[:port][/path]`. Only plain in-cluster HTTP: lowercase host, safe path chars.
pub fn parse_url(url: &str) -> Option<Target> {
    let rest = url.strip_prefix("http://")?;
    let (authority, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, "/"),
    };
    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) => (h, p.parse::<u16>().ok().filter(|p| *p > 0)?),
        None => (authority, 80),
    };
    let host_ok = !host.is_empty()
        && host.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && label.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
                && !label.starts_with('-')
                && !label.ends_with('-')
        });
    let path_ok = path.chars().all(|c| c.is_ascii_alphanumeric() || "-._~/".contains(c)) && !path.contains("..");
    if !host_ok || !path_ok {
        return None;
    }
    let base = if path.ends_with('/') { path.to_string() } else { format!("{path}/") };
    Some(Target { host: host.to_string(), port, base })
}

/// Checks a publish request. Returns a message for the developer on the first problem.
pub fn validate(req: &PublishRequest) -> Result<(), String> {
    check_name(&req.name)?;
    let target = parse_url(&req.url)
        .ok_or("url: plain http://<service>.<namespace>.svc.cluster.local[:port][/path] inside the cluster")?;
    let labels: Vec<&str> = target.host.split('.').collect();
    if labels.len() != 5 || labels[2..] != ["svc", "cluster", "local"] {
        return Err("url: the host must be <service>.<namespace>.svc.cluster.local".into());
    }
    if labels[0] == "catalyx-gateway" {
        return Err("url: the gateway cannot publish itself".into());
    }
    if req.requests_per_minute.is_some_and(|r| r > MAX_LIMIT) {
        return Err(format!("requestsPerMinute: at most {MAX_LIMIT} (0 = no limit)"));
    }
    if req.timeout_seconds.is_some_and(|t| t == 0 || t > MAX_TIMEOUT) {
        return Err(format!("timeoutSeconds: 1 to {MAX_TIMEOUT}"));
    }
    if req.description.as_ref().is_some_and(|d| d.chars().count() > 200) {
        return Err("description: at most 200 characters".into());
    }
    Ok(())
}

/// Names of services and credentials: 2 to 40 of `[a-z0-9-]`, not `catalyx-*`.
pub fn check_name(n: &str) -> Result<(), String> {
    let name_ok = (2..=40).contains(&n.len())
        && n.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !n.starts_with('-')
        && !n.ends_with('-');
    if !name_ok {
        return Err("name: 2 to 40 characters, lowercase letters, digits and -, not starting or ending with -".into());
    }
    if n.starts_with("catalyx-") {
        return Err("name: catalyx-* is reserved".into());
    }
    Ok(())
}

pub(crate) fn now() -> String {
    humantime::format_rfc3339_seconds(SystemTime::now()).to_string()
}

fn attr(c: &KcClient, key: &str) -> Option<String> {
    c.attributes.get(&format!("{ATTR}{key}")).filter(|v| !v.is_empty()).cloned()
}

/// A Keycloak client `svc-*` as a service; None if it lacks the gateway attributes.
fn from_client(c: &KcClient) -> Option<Service> {
    let name = c.client_id.strip_prefix(CLIENT_PREFIX)?.to_string();
    let url = attr(c, "url")?;
    Some(Service {
        path: format!("/gateway/{name}/"),
        audience: c.client_id.clone(),
        url,
        requests_per_minute: attr(c, "requestsPerMinute").and_then(|v| v.parse().ok()).unwrap_or(DEFAULT_LIMIT),
        timeout_seconds: attr(c, "timeoutSeconds").and_then(|v| v.parse().ok()).unwrap_or(30),
        status: if attr(c, "status").as_deref() == Some("approved") { Status::Approved } else { Status::Pending },
        origin: Origin::App,
        description: c.description.clone().filter(|d| !d.is_empty()),
        owner: attr(c, "owner"),
        owner_id: attr(c, "ownerId"),
        requested_at: attr(c, "requestedAt"),
        approved_by: attr(c, "approvedBy"),
        approved_at: attr(c, "approvedAt"),
        keycloak_id: Some(c.id.clone()),
        name,
    })
}

#[derive(Default)]
pub(crate) struct Registry {
    /// Services published in the app; None until Keycloak has been read once.
    pub(crate) app: Option<Vec<Service>>,
    /// Credentials (`cred-*`), read with the services.
    pub(crate) credentials: Vec<Credential>,
    pub(crate) last_error: Option<String>,
}

/// Health of the service registry, for the admin status endpoint.
#[derive(Serialize)]
pub struct RegistryHealth {
    pub loaded: bool,
    pub published: usize,
    pub waiting: usize,
    pub error: Option<String>,
}

pub struct Gateway {
    statics: Vec<Service>,
    pub(crate) keycloak: Option<Keycloak>,
    pub(crate) registry: RwLock<Registry>,
    /// The client holding the Catalyx roles (`catalyx-api`).
    pub(crate) role_client: String,
    /// When each access token last got a JWT (epoch seconds), by name; saved to Keycloak now and then.
    pub(crate) last_used: Mutex<HashMap<String, u64>>,
    /// The realm's public token endpoint, where programs get their JWTs.
    pub(crate) token_url: String,
    /// Pages that may ask Keycloak for an access token's JWT from a browser: the app (Playground).
    pub(crate) web_origins: Vec<String>,
    /// One refresh at a time: a refresh that read Keycloak before a change must not overwrite the
    /// registry after the change's own refresh wrote it (a new token's limit or a revocation would
    /// otherwise vanish until the next refresh).
    refreshing: Mutex<()>,
}

impl Gateway {
    /// `statics`: the JSON list from CATALYX_GATEWAY_STATIC. `keycloak`: None when the API has no
    /// client secret; then only the values services exist. `token_url`: the realm's public token
    /// endpoint; `web_origins`: the app's address, if known.
    pub fn new(
        statics: &str,
        keycloak: Option<Keycloak>,
        role_client: String,
        token_url: String,
        web_origins: Vec<String>,
    ) -> Result<Arc<Self>> {
        let list: Vec<StaticService> = serde_json::from_str(statics).context("CATALYX_GATEWAY_STATIC")?;
        let statics = list
            .into_iter()
            .map(|s| {
                parse_url(&s.url).with_context(|| format!("gateway service {}: bad url {}", s.name, s.url))?;
                Ok(Service {
                    path: format!("/gateway/{}/", s.name),
                    audience: s.audience,
                    url: s.url,
                    requests_per_minute: s.requests_per_minute,
                    timeout_seconds: s.timeout_seconds,
                    status: Status::Approved,
                    origin: Origin::Values,
                    description: None,
                    owner: None,
                    owner_id: None,
                    requested_at: None,
                    approved_by: None,
                    approved_at: None,
                    keycloak_id: None,
                    name: s.name,
                })
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(Arc::new(Self {
            statics,
            keycloak,
            registry: RwLock::new(Registry::default()),
            role_client,
            last_used: Mutex::new(HashMap::new()),
            token_url,
            web_origins,
            refreshing: Mutex::new(()),
        }))
    }

    pub(crate) fn keycloak(&self) -> Result<&Keycloak, ApiError> {
        self.keycloak
            .as_ref()
            .ok_or_else(|| ApiError::Unavailable("publishing needs the API's Keycloak client secret".into()))
    }

    /// Reads the services published in the app from Keycloak.
    pub async fn refresh(&self) -> Result<()> {
        let _one_at_a_time = self.refreshing.lock().await;
        let Some(kc) = &self.keycloak else {
            self.registry.write().await.app = Some(Vec::new());
            return Ok(());
        };
        let read = async { Ok::<_, anyhow::Error>((kc.clients_with_prefix(CLIENT_PREFIX).await?, kc.clients_with_prefix(CRED_PREFIX).await?)) };
        match read.await {
            Ok((services, creds)) => {
                let mut app: Vec<Service> = services.iter().filter_map(from_client).collect();
                app.sort_by(|a, b| a.name.cmp(&b.name));
                let mut credentials: Vec<Credential> = creds.iter().filter_map(credentials::from_client).collect();
                credentials.sort_by(|a, b| a.name.cmp(&b.name));
                credentials::disable_expired(kc, &credentials).await;
                let mut r = self.registry.write().await;
                r.app = Some(app);
                r.credentials = credentials;
                r.last_error = None;
                Ok(())
            }
            Err(e) => {
                self.registry.write().await.last_error = Some(format!("{e:#}"));
                Err(e)
            }
        }
    }

    pub fn spawn_refresher(self: &Arc<Self>) {
        let this = self.clone();
        tokio::spawn(async move {
            let mut owners_checked: Option<std::time::Instant> = None;
            let mut logins_read: Option<std::time::Instant> = None;
            loop {
                match this.refresh().await {
                    Err(e) => tracing::warn!(error = %format!("{e:#}"), "gateway registry refresh failed"),
                    Ok(()) => {
                        if let Some(kc) = &this.keycloak {
                            if logins_read.is_none_or(|t| t.elapsed() >= LOGINS_EVERY) {
                                this.read_logins(kc).await;
                                logins_read = Some(std::time::Instant::now());
                            }
                            let creds = this.registry.read().await.credentials.clone();
                            this.save_last_used(kc, &creds).await;
                            if owners_checked.is_none_or(|t| t.elapsed() >= credentials::OWNER_CHECK_EVERY) {
                                this.check_owners(kc).await;
                                owners_checked = Some(std::time::Instant::now());
                            }
                        }
                    }
                }
                tokio::time::sleep(REFRESH_EVERY).await;
            }
        });
    }

    /// Every service: from values first, then from the app. None until Keycloak was read once.
    pub async fn services(&self) -> Option<Vec<Service>> {
        let r = self.registry.read().await;
        let app = r.app.as_ref()?;
        Some(self.statics.iter().chain(app.iter()).cloned().collect())
    }

    pub async fn health(&self) -> RegistryHealth {
        let r = self.registry.read().await;
        let app = r.app.as_deref().unwrap_or_default();
        RegistryHealth {
            loaded: r.app.is_some(),
            published: self.statics.len() + app.iter().filter(|s| s.status == Status::Approved).count(),
            waiting: app.iter().filter(|s| s.status == Status::Pending).count(),
            error: r.last_error.clone(),
        }
    }

    pub(crate) async fn fresh(&self) -> Result<Vec<Service>, ApiError> {
        self.refresh().await.map_err(|e| ApiError::Unavailable(format!("Keycloak: {e:#}")))?;
        Ok(self.services().await.unwrap_or_default())
    }

    async fn find(&self, name: &str) -> Result<Service, ApiError> {
        self.fresh()
            .await?
            .into_iter()
            .find(|s| s.name == name)
            .ok_or_else(|| ApiError::NotFound(format!("no service {name}")))
    }

    /// A developer asks to publish a service. It waits for an admin; the developer gets its role.
    pub async fn publish(&self, req: PublishRequest, user: &AuthUser) -> Result<Service, ApiError> {
        validate(&req).map_err(ApiError::BadRequest)?;
        let kc = self.keycloak()?;
        if self.fresh().await?.iter().any(|s| s.name == req.name) {
            return Err(ApiError::Conflict(format!("a service named {} exists", req.name)));
        }
        let owner = user.username.clone().unwrap_or_else(|| user.subject.clone());
        let attributes: HashMap<String, String> = [
            ("url", req.url.clone()),
            ("requestsPerMinute", req.requests_per_minute.unwrap_or(DEFAULT_LIMIT).to_string()),
            ("timeoutSeconds", req.timeout_seconds.unwrap_or(30).to_string()),
            ("status", "pending".to_string()),
            ("owner", owner),
            ("ownerId", user.subject.clone()),
            ("requestedAt", now()),
        ]
        .into_iter()
        .map(|(k, v)| (format!("{ATTR}{k}"), v))
        .collect();
        let client_id = format!("{CLIENT_PREFIX}{}", req.name);
        let description = req.description.clone().unwrap_or_default();
        let uuid = match kc.create_client(&client_id, &description, &attributes).await.map_err(unavailable)? {
            Created::Id(id) => id,
            Created::AlreadyExists => {
                return Err(ApiError::Conflict(format!("Keycloak already has a client {client_id}")));
            }
        };
        // Role and grant; on failure take the client away again, so nothing half-made stays.
        let finish = async {
            kc.create_client_role(&uuid, "invoke", &format!("May call {} through the gateway", req.name)).await?;
            kc.grant_client_role(&user.subject, &uuid, "invoke").await
        };
        if let Err(e) = finish.await {
            let _ = kc.delete_client(&uuid).await;
            return Err(unavailable(e));
        }
        tracing::info!(target: "catalyx::audit", service = %req.name, owner = ?user.username, "gateway service requested");
        self.find(&req.name).await
    }

    /// An admin approves a waiting service: it gets a route within seconds.
    pub async fn approve(&self, name: &str, user: &AuthUser) -> Result<Service, ApiError> {
        user.require(ROLE_ADMIN)?;
        let kc = self.keycloak()?;
        let s = self.find(name).await?;
        let (Origin::App, Some(uuid)) = (s.origin, s.keycloak_id.as_deref()) else {
            return Err(ApiError::Conflict(format!("{name} is published from values.yaml")));
        };
        if s.status == Status::Approved {
            return Ok(s);
        }
        let set: HashMap<String, String> = [
            ("status", "approved".to_string()),
            ("approvedBy", user.username.clone().unwrap_or_else(|| user.subject.clone())),
            ("approvedAt", now()),
        ]
        .into_iter()
        .map(|(k, v)| (format!("{ATTR}{k}"), v))
        .collect();
        kc.update_attributes(uuid, &set).await.map_err(unavailable)?;
        tracing::info!(target: "catalyx::audit", service = %name, admin = ?user.username, "gateway service approved");
        self.find(name).await
    }

    /// A hosted app's requests a minute changed with a new version of it (D85): the route picks it up within
    /// seconds. The caller (the hosting API) has checked the app's rights; approval is not touched.
    pub async fn set_limit(&self, name: &str, requests_per_minute: u32) -> Result<(), ApiError> {
        if requests_per_minute == 0 || requests_per_minute > MAX_LIMIT {
            return Err(ApiError::BadRequest(format!("requestsPerMinute: 1 to {MAX_LIMIT}")));
        }
        let kc = self.keycloak()?;
        let s = self.find(name).await?;
        let (Origin::App, Some(uuid)) = (s.origin, s.keycloak_id.as_deref()) else {
            return Err(ApiError::Conflict(format!("{name} is published from values.yaml")));
        };
        if s.requests_per_minute == requests_per_minute {
            return Ok(());
        }
        let set = HashMap::from([(format!("{ATTR}requestsPerMinute"), requests_per_minute.to_string())]);
        kc.update_attributes(uuid, &set).await.map_err(unavailable)?;
        tracing::info!(target: "catalyx::audit", service = %name, from = s.requests_per_minute, to = requests_per_minute, "gateway service limit changed");
        self.fresh().await.map(|_| ())
    }

    /// The owner or an admin removes a service: its route, its Keycloak client and role go.
    pub async fn remove(&self, name: &str, user: &AuthUser) -> Result<(), ApiError> {
        let kc = self.keycloak()?;
        let s = self.find(name).await?;
        let (Origin::App, Some(uuid)) = (s.origin, s.keycloak_id.as_deref()) else {
            return Err(ApiError::Conflict(format!("{name} is published from values.yaml; remove it there")));
        };
        let is_owner = s.owner_id.as_deref() == Some(user.subject.as_str());
        if !is_owner {
            user.require(ROLE_ADMIN)?;
        }
        kc.delete_client(uuid).await.map_err(unavailable)?;
        tracing::info!(target: "catalyx::audit", service = %name, by = ?user.username, "gateway service removed");
        self.refresh().await.map_err(unavailable)?;
        Ok(())
    }

    /// Removes the service of a hosted app that is being deleted; the hosting API checked who may.
    /// Nothing to do when it is gone already (removed in Services, or never made).
    pub(crate) async fn remove_app(&self, name: &str) -> Result<(), ApiError> {
        let kc = self.keycloak()?;
        let Some(s) = self.fresh().await?.into_iter().find(|s| s.name == name) else {
            return Ok(());
        };
        let (Origin::App, Some(uuid)) = (s.origin, s.keycloak_id.as_deref()) else {
            return Err(ApiError::Conflict(format!("{name} is published from values.yaml; remove it there")));
        };
        kc.delete_client(uuid).await.map_err(unavailable)?;
        tracing::info!(target: "catalyx::audit", service = %name, "gateway service of a deleted app removed");
        self.refresh().await.map_err(unavailable)?;
        Ok(())
    }

    /// xDS DiscoveryResponse for Envoy (`routes` or `clusters`); None until the registry is loaded,
    /// so Envoy keeps its last configuration instead of dropping the app's services.
    pub async fn discovery(&self, kind: &str) -> Option<Value> {
        let services = self.services().await?;
        let live: Vec<&Service> = services.iter().filter(|s| s.status == Status::Approved).collect();
        let (deny, limits) = {
            let r = self.registry.read().await;
            let now = credentials::epoch_now();
            (credentials::denied(&r.credentials, now), credentials::client_limits(&r.credentials, now))
        };
        let (type_url, resources) = match kind {
            "routes" => (
                "type.googleapis.com/envoy.config.route.v3.RouteConfiguration",
                vec![route_configuration(&live, &deny, &limits)],
            ),
            "clusters" => (
                "type.googleapis.com/envoy.config.cluster.v3.Cluster",
                live.iter().filter_map(|s| cluster(s)).collect(),
            ),
            _ => return None,
        };
        let mut h = DefaultHasher::new();
        serde_json::to_string(&resources).unwrap_or_default().hash(&mut h);
        Some(json!({
            "version_info": format!("{:016x}", h.finish()),
            "type_url": type_url,
            "resources": resources,
        }))
    }
}

pub(crate) fn unavailable(e: anyhow::Error) -> ApiError {
    ApiError::Unavailable(format!("Keycloak: {e:#}"))
}

/// A token bucket of `n` requests a minute.
fn per_minute(n: u32) -> Value {
    json!({ "max_tokens": n, "tokens_per_fill": n, "fill_interval": "60s" })
}

/// The local rate limit filter's switches: on and enforced for every request it sees.
fn always() -> Value {
    json!({ "default_value": { "numerator": 100, "denominator": "HUNDRED" } })
}

/// The limit a 429 came from, for the caller: `app` (the service's) or `access-token` (its own).
fn limit_header(which: &str) -> Value {
    json!([{ "header": { "key": "x-catalyx-limit", "value": which }, "append_action": "OVERWRITE_IF_EXISTS_OR_ADD" }])
}

/// Each access token's own requests a minute, over every route: one bucket per client id (the
/// verified JWT's `azp`, from jwt_authn's metadata, so no header can fake it). Every other caller
/// falls to the default bucket, which never runs out.
fn client_limit(limits: &[(String, u32)]) -> Value {
    let descriptors: Vec<Value> = limits
        .iter()
        .map(|(client, n)| json!({ "entries": [{ "key": "client", "value": client }], "token_bucket": per_minute(*n) }))
        .collect();
    json!({
        "@type": "type.googleapis.com/envoy.extensions.filters.http.local_ratelimit.v3.LocalRateLimit",
        "stat_prefix": "access_token",
        "token_bucket": { "max_tokens": 1_000_000, "tokens_per_fill": 1_000_000, "fill_interval": "1s" },
        "always_consume_default_token_bucket": false,
        "filter_enabled": always(),
        "filter_enforced": always(),
        "enable_x_ratelimit_headers": "DRAFT_VERSION_03",
        "response_headers_to_add": limit_header("access-token"),
        "rate_limits": [{ "actions": [{ "metadata": {
            "descriptor_key": "client",
            "source": "DYNAMIC",
            "metadata_key": { "key": "envoy.filters.http.jwt_authn", "path": [{ "key": "payload" }, { "key": "azp" }] }
        } }] }],
        "descriptors": descriptors
    })
}

/// One route per approved service, then the up check and a 404 for everything else.
fn route_configuration(services: &[&Service], deny: &credentials::Denied, limits: &[(String, u32)]) -> Value {
    let mut routes: Vec<Value> = services.iter().filter_map(|s| route(s, deny)).collect();
    routes.push(json!({
        "match": { "path": "/gateway/" },
        "direct_response": { "status": 200, "body": { "inline_string": r#"{"status":"ok","source":"catalyx-gateway"}"# } },
        "response_headers_to_add": [{
            "header": { "key": "content-type", "value": "application/json" },
            "append_action": "OVERWRITE_IF_EXISTS_OR_ADD"
        }]
    }));
    routes.push(json!({
        "match": { "prefix": "/" },
        "direct_response": { "status": 404, "body": { "inline_string": "no such service" } }
    }));
    json!({
        "@type": "type.googleapis.com/envoy.config.route.v3.RouteConfiguration",
        "name": "gateway",
        "virtual_hosts": [{
            "name": "gateway",
            "domains": ["*"],
            "routes": routes,
            "typed_per_filter_config": { CLIENT_LIMIT_FILTER: client_limit(limits) }
        }]
    })
}

/// A principal matching a claim of the verified token: jwt_authn's `payload` in the request's
/// dynamic metadata (`sourced_metadata`; the older `metadata` principal is deprecated in Envoy).
fn claim(name: &str, value: Value) -> Value {
    json!({ "sourced_metadata": {
        "metadata_source": "DYNAMIC",
        "metadata_matcher": {
            "filter": "envoy.filters.http.jwt_authn",
            "path": [{ "key": "payload" }, { "key": name }],
            "value": value
        }
    } })
}

/// The token must name the service in `aud` (a string or a list, as Keycloak writes it), and must not
/// be a JWT of a revoked or expired access token (`azp`).
fn audience_rule(audience: &str, deny: &credentials::Denied) -> Value {
    let exact = json!({ "string_match": { "exact": audience } });
    let aud = json!({ "or_ids": { "ids": [
        claim("aud", exact),
        claim("aud", json!({ "list_match": { "one_of": { "string_match": { "exact": audience } } } })),
    ] } });
    let denied: Vec<Value> = deny
        .clients
        .iter()
        .map(|c| claim("azp", json!({ "string_match": { "exact": c } })))
        .collect();
    let principal = if denied.is_empty() {
        aud
    } else {
        json!({ "and_ids": { "ids": [aud, { "not_id": { "or_ids": { "ids": denied } } }] } })
    };
    json!({
        "@type": "type.googleapis.com/envoy.extensions.filters.http.rbac.v3.RBACPerRoute",
        "rbac": { "rules": { "action": "ALLOW", "policies": { "audience": {
            "permissions": [{ "any": true }],
            "principals": [principal]
        } } } }
    })
}

fn route(s: &Service, deny: &credentials::Denied) -> Option<Value> {
    let target = parse_url(&s.url)?;
    let mut per_filter = json!({
        "envoy.filters.http.jwt_authn": {
            "@type": "type.googleapis.com/envoy.extensions.filters.http.jwt_authn.v3.PerRouteConfig",
            "requirement_name": "token"
        },
        "envoy.filters.http.rbac": audience_rule(&s.audience, deny),
    });
    if s.requests_per_minute > 0 {
        let n = s.requests_per_minute;
        per_filter["envoy.filters.http.local_ratelimit"] = json!({
            "@type": "type.googleapis.com/envoy.extensions.filters.http.local_ratelimit.v3.LocalRateLimit",
            "stat_prefix": s.name,
            "token_bucket": per_minute(n),
            "filter_enabled": always(),
            "filter_enforced": always(),
            "enable_x_ratelimit_headers": "DRAFT_VERSION_03",
            "response_headers_to_add": limit_header("app")
        });
    }
    Some(json!({
        "match": { "path_separated_prefix": format!("/gateway/{}", s.name) },
        "route": {
            "cluster": format!("service-{}", s.name),
            "timeout": format!("{}s", s.timeout_seconds),
            "regex_rewrite": {
                "pattern": { "regex": format!("^/gateway/{}/?", s.name) },
                "substitution": target.base
            }
        },
        "typed_per_filter_config": per_filter
    }))
}

fn cluster(s: &Service) -> Option<Value> {
    let target = parse_url(&s.url)?;
    let name = format!("service-{}", s.name);
    Some(json!({
        "@type": "type.googleapis.com/envoy.config.cluster.v3.Cluster",
        "name": name,
        "type": "STRICT_DNS",
        "connect_timeout": "5s",
        "load_assignment": {
            "cluster_name": name,
            "endpoints": [{ "lb_endpoints": [{ "endpoint": { "address": { "socket_address": {
                "address": target.host, "port_value": target.port
            } } } }] }]
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(name: &str, url: &str) -> PublishRequest {
        PublishRequest { name: name.into(), url: url.into(), description: None, requests_per_minute: None, timeout_seconds: None }
    }

    #[test]
    fn parses_urls() {
        assert_eq!(
            parse_url("http://billing.team-a.svc.cluster.local:8080/v1"),
            Some(Target { host: "billing.team-a.svc.cluster.local".into(), port: 8080, base: "/v1/".into() })
        );
        assert_eq!(parse_url("http://a.b.svc.cluster.local").map(|t| (t.port, t.base)), Some((80, "/".into())));
        assert_eq!(parse_url("https://a.b.svc.cluster.local/"), None);
        assert_eq!(parse_url("http://A.b.svc.cluster.local/"), None);
        assert_eq!(parse_url("http://a.b.svc.cluster.local:0/"), None);
        assert_eq!(parse_url("http://a.b.svc.cluster.local/x?y=1"), None);
        assert_eq!(parse_url("http://a.b.svc.cluster.local/../x"), None);
        assert_eq!(parse_url("http://user@a.b.svc.cluster.local/"), None);
    }

    #[test]
    fn validates_requests() {
        assert!(validate(&req("billing", "http://billing.team-a.svc.cluster.local:8080/")).is_ok());
        assert!(validate(&req("b", "http://billing.team-a.svc.cluster.local/")).is_err());
        assert!(validate(&req("Billing", "http://billing.team-a.svc.cluster.local/")).is_err());
        assert!(validate(&req("catalyx-x", "http://billing.team-a.svc.cluster.local/")).is_err());
        assert!(validate(&req("billing", "http://billing:8080/")).is_err());
        assert!(validate(&req("billing", "http://billing.team-a.svc/")).is_err());
        assert!(validate(&req("loop", "http://catalyx-gateway.ai-platform-poc.svc.cluster.local:8080/")).is_err());
        let mut r = req("billing", "http://billing.team-a.svc.cluster.local/");
        r.timeout_seconds = Some(0);
        assert!(validate(&r).is_err());
        r.timeout_seconds = Some(30);
        r.requests_per_minute = Some(MAX_LIMIT + 1);
        assert!(validate(&r).is_err());
    }

    fn client(id: &str, attrs: &[(&str, &str)]) -> KcClient {
        KcClient {
            id: "uuid-1".into(),
            client_id: id.into(),
            enabled: true,
            description: Some("Invoices".into()),
            attributes: attrs.iter().map(|(k, v)| (format!("{ATTR}{k}"), v.to_string())).collect(),
        }
    }

    #[test]
    fn reads_services_from_keycloak_clients() {
        let s = from_client(&client(
            "svc-billing",
            &[("url", "http://billing.team-a.svc.cluster.local/"), ("status", "approved"), ("requestsPerMinute", "60"), ("owner", "dev1")],
        ))
        .unwrap();
        assert_eq!((s.name.as_str(), s.audience.as_str(), s.path.as_str()), ("billing", "svc-billing", "/gateway/billing/"));
        assert_eq!((s.status, s.requests_per_minute, s.owner.as_deref()), (Status::Approved, 60, Some("dev1")));
        assert_eq!(from_client(&client("svc-x", &[("url", "http://x.y.svc.cluster.local/")])).unwrap().status, Status::Pending);
        assert!(from_client(&client("svc-x", &[])).is_none());
        assert!(from_client(&client("other", &[("url", "http://x.y.svc.cluster.local/")])).is_none());
    }

    #[tokio::test]
    async fn serves_routes_for_approved_services_only() {
        let statics = r#"[{"name":"orders","url":"http://orders.shop.svc.cluster.local:9000/api","audience":"orders","requestsPerMinute":5}]"#;
        let gw = Gateway::new(statics, None, "catalyx-api".into(), "https://id/realms/catalyx/protocol/openid-connect/token".into(), vec![]).unwrap();
        assert!(gw.discovery("routes").await.is_none(), "nothing before the first load");
        gw.refresh().await.unwrap();
        gw.registry.write().await.app = Some(vec![
            from_client(&client("svc-billing", &[("url", "http://billing.team-a.svc.cluster.local/"), ("status", "approved")])).unwrap(),
            from_client(&client("svc-draft", &[("url", "http://draft.team-a.svc.cluster.local/")])).unwrap(),
        ]);

        let routes = gw.discovery("routes").await.unwrap();
        let list = &routes["resources"][0]["virtual_hosts"][0]["routes"];
        let prefixes: Vec<&str> = list.as_array().unwrap().iter().filter_map(|r| r["match"]["path_separated_prefix"].as_str()).collect();
        assert_eq!(prefixes, ["/gateway/orders", "/gateway/billing"], "pending services get no route");
        assert_eq!(list[0]["route"]["regex_rewrite"]["substitution"], "/api/");
        assert_eq!(list[0]["typed_per_filter_config"]["envoy.filters.http.local_ratelimit"]["token_bucket"]["max_tokens"], 5);
        let aud = &list[1]["typed_per_filter_config"]["envoy.filters.http.rbac"]["rbac"]["rules"]["policies"]["audience"];
        assert_eq!(aud["principals"][0]["or_ids"]["ids"][0]["sourced_metadata"]["metadata_matcher"]["value"]["string_match"]["exact"], "svc-billing");

        let clusters = gw.discovery("clusters").await.unwrap();
        let names: Vec<&str> = clusters["resources"].as_array().unwrap().iter().map(|c| c["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["service-orders", "service-billing"]);
        assert_eq!(clusters["resources"][0]["load_assignment"]["endpoints"][0]["lb_endpoints"][0]["endpoint"]["address"]["socket_address"]["port_value"], 9000);

        let again = gw.discovery("routes").await.unwrap();
        assert_eq!(routes["version_info"], again["version_info"], "same services, same version");
    }

    #[test]
    fn limits_each_access_token_over_every_route() {
        let routes = route_configuration(&[], &credentials::Denied::default(), &[("cred-a".into(), 3)]);
        let limit = &routes["virtual_hosts"][0]["typed_per_filter_config"][CLIENT_LIMIT_FILTER];
        assert_eq!(limit["descriptors"][0]["entries"][0]["value"], "cred-a");
        assert_eq!(limit["descriptors"][0]["token_bucket"]["max_tokens"], 3);
        let key = &limit["rate_limits"][0]["actions"][0]["metadata"]["metadata_key"];
        assert_eq!((key["key"].as_str(), key["path"][1]["key"].as_str()), (Some("envoy.filters.http.jwt_authn"), Some("azp")));
        assert_eq!(limit["always_consume_default_token_bucket"], false, "callers without a limit pass");
    }

    #[test]
    fn refuses_revoked_credentials_and_tokens_on_every_route() {
        let none = credentials::Denied::default();
        let plain = audience_rule("svc-a", &none);
        let principal = &plain["rbac"]["rules"]["policies"]["audience"]["principals"][0];
        assert!(principal.get("or_ids").is_some(), "only the audience check without a deny list");

        let deny = credentials::Denied { clients: vec!["cred-x".into(), "cred-y".into()] };
        let rule = audience_rule("svc-a", &deny);
        let ids = &rule["rbac"]["rules"]["policies"]["audience"]["principals"][0]["and_ids"]["ids"];
        let denied = &ids[1]["not_id"]["or_ids"]["ids"];
        let matcher = |i: usize| &denied[i]["sourced_metadata"]["metadata_matcher"];
        assert_eq!(denied[0]["sourced_metadata"]["metadata_source"], "DYNAMIC");
        assert_eq!(matcher(0)["path"][1]["key"], "azp");
        assert_eq!(matcher(0)["value"]["string_match"]["exact"], "cred-x");
        assert_eq!(matcher(1)["value"]["string_match"]["exact"], "cred-y");
    }
}
