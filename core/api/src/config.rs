use std::{env, net::SocketAddr, time::Duration};

use anyhow::{Context, Result};

/// Runtime configuration, read once from the environment at startup.
#[derive(Clone, Debug)]
pub struct Config {
    /// Public issuer URL that Keycloak writes into `iss`, e.g. `https://id.example/realms/catalyx`.
    pub issuer: String,
    /// Required `aud` value.
    pub audience: String,
    /// JWKS URL. Normally the in-cluster Keycloak Service, not the public hostname.
    pub jwks_url: String,
    /// Keycloak client whose client roles carry the Catalyx roles (`resource_access.<client>.roles`).
    pub role_client: String,
    /// Environment name shown by the admin status endpoint (chart value `environment`, default the app address).
    pub environment: String,
    /// Allowed clock skew when checking `exp`.
    pub leeway: Duration,
    pub listen: SocketAddr,
    pub health_listen: SocketAddr,
    /// Internal port where the gateway (Envoy) polls its routes and clusters; not routed.
    pub xds_listen: SocketAddr,
    /// In-cluster Keycloak base URL, e.g. `http://catalyx-keycloak.<ns>.svc.cluster.local:8080`.
    pub keycloak_url: String,
    pub realm: String,
    /// Secret of the API's Keycloak client (its service account); None disables publishing.
    pub client_secret: Option<String>,
    /// Services from values `gateway.services`, as a JSON list.
    pub gateway_static: String,
    /// The app's public address, e.g. `https://catalyx.example`: the browser origin allowed to get
    /// access tokens' JWTs from Keycloak (Playground).
    pub app_url: Option<String>,
    /// The namespace the API runs in (`POD_NAMESPACE`): the add-ons' namespaces follow it (D69).
    pub namespace: Option<String>,
    /// Whether this install has the gateway: the chart sets `CATALYX_GATEWAY_STATIC` only then.
    pub gateway_enabled: bool,
    /// Public addresses of the add-ons, from the chart's `hosts.*`; None = not part of this install.
    /// Shown to admins by `GET /api/systems` (D71), never called.
    pub kubeflow_url: Option<String>,
    pub litellm_url: Option<String>,
    pub grafana_url: Option<String>,
}

impl Config {
    pub fn from_env() -> Result<Self> {
        Ok(Self {
            issuer: required("OIDC_ISSUER")?,
            audience: optional("OIDC_AUDIENCE", "catalyx-api"),
            jwks_url: required("OIDC_JWKS_URL")?,
            role_client: optional("OIDC_ROLE_CLIENT", "catalyx-api"),
            environment: optional("CATALYX_ENV", "unknown"),
            leeway: Duration::from_secs(
                optional("OIDC_LEEWAY_SECONDS", "5")
                    .parse()
                    .context("OIDC_LEEWAY_SECONDS must be an integer")?,
            ),
            listen: optional("LISTEN_ADDR", "0.0.0.0:8080")
                .parse()
                .context("LISTEN_ADDR")?,
            health_listen: optional("HEALTH_LISTEN_ADDR", "0.0.0.0:8081")
                .parse()
                .context("HEALTH_LISTEN_ADDR")?,
            xds_listen: optional("XDS_LISTEN_ADDR", "0.0.0.0:8082")
                .parse()
                .context("XDS_LISTEN_ADDR")?,
            keycloak_url: optional("KEYCLOAK_URL", "http://catalyx-keycloak:8080"),
            realm: optional("KEYCLOAK_REALM", "catalyx"),
            client_secret: env::var("CATALYX_API_CLIENT_SECRET").ok().filter(|s| !s.is_empty()),
            gateway_static: optional("CATALYX_GATEWAY_STATIC", "[]"),
            app_url: env::var("CATALYX_APP_URL").ok().filter(|s| !s.is_empty()),
            namespace: env::var("POD_NAMESPACE").ok().filter(|s| !s.is_empty()),
            gateway_enabled: env::var("CATALYX_GATEWAY_STATIC").is_ok(),
            kubeflow_url: address("CATALYX_KUBEFLOW_URL"),
            litellm_url: address("CATALYX_LITELLM_URL"),
            grafana_url: address("CATALYX_GRAFANA_URL"),
        })
    }
}

fn required(name: &str) -> Result<String> {
    env::var(name).with_context(|| format!("environment variable {name} is required"))
}

/// A public address without its trailing slash; unset, empty or without a host = None.
fn address(name: &str) -> Option<String> {
    let url = env::var(name).ok()?.trim_end_matches('/').to_string();
    (!url.is_empty() && !url.ends_with("//")).then_some(url)
}

fn optional(name: &str, default: &str) -> String {
    env::var(name).unwrap_or_else(|_| default.to_string())
}
