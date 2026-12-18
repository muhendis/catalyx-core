mod auth;
mod config;
mod credentials;
mod gateway;
mod hosting;
mod jwks;
mod keycloak;
mod kube;
mod logging;
mod quantity;
mod systems;
mod workspaces;

use std::{sync::Arc, time::SystemTime};

use anyhow::Result;
use axum::{
    Json, Router,
    extract::{Path, State, rejection::JsonRejection},
    http::StatusCode,
    response::IntoResponse,
    routing::{get, post},
};
use serde_json::{Value, json};
use tokio::{net::TcpListener, sync::OnceCell};

use crate::{
    auth::{ApiError, AuthUser, ROLE_ADMIN, ROLE_DEVELOPER, ROLE_MODEL_HOST},
    config::Config,
    credentials::CreateRequest,
    gateway::{Gateway, PublishRequest},
    jwks::JwksCache,
    keycloak::Keycloak,
    workspaces::Workspaces,
};

/// Baked in at build time by the Dockerfile (`--build-arg APP_VERSION/GIT_COMMIT`).
const APP_VERSION: &str = match option_env!("APP_VERSION") {
    Some(v) => v,
    None => env!("CARGO_PKG_VERSION"),
};
const GIT_COMMIT: &str = match option_env!("GIT_COMMIT") {
    Some(v) => v,
    None => "unknown",
};

#[derive(Clone)]
pub struct AppState {
    config: Arc<Config>,
    jwks: Arc<JwksCache>,
    gateway: Arc<Gateway>,
    /// Workspaces (D57), when `CATALYX_WORKSPACES=true`; filled once the database answers.
    workspaces_cell: Option<Arc<OnceCell<Arc<Workspaces>>>>,
    /// The checks behind `GET /api/systems` (D71), with their cache.
    systems: Arc<systems::Systems>,
}

impl AppState {
    /// The workspaces, if turned on and connected.
    pub fn workspaces(&self) -> Result<Arc<Workspaces>, &'static str> {
        match &self.workspaces_cell {
            None => Err("off"),
            Some(cell) => cell.get().cloned().ok_or("starting"),
        }
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    logging::init();

    // `catalyx-api workspaces`: the reconciler (Deployment catalyx-workspaces), not the API.
    if std::env::args().nth(1).as_deref() == Some("workspaces") {
        return run_reconciler().await;
    }

    let config = Arc::new(Config::from_env()?);
    tracing::info!(version = APP_VERSION, commit = GIT_COMMIT, env = %config.environment, "starting catalyx-api");

    let jwks = JwksCache::new(config.jwks_url.clone());
    jwks.spawn_refresher();

    let keycloak = match &config.client_secret {
        Some(secret) => Some(Keycloak::new(
            config.keycloak_url.clone(),
            config.realm.clone(),
            config.role_client.clone(),
            secret.clone(),
        )),
        None => {
            tracing::warn!("CATALYX_API_CLIENT_SECRET is not set: services cannot be published from the app");
            None
        }
    };
    let token_url = format!("{}/protocol/openid-connect/token", config.issuer.trim_end_matches('/'));
    let gateway = Gateway::new(
        &config.gateway_static,
        keycloak,
        config.role_client.clone(),
        token_url,
        config.app_url.iter().cloned().collect(),
    )?;
    gateway.spawn_refresher();

    let workspaces_cell = if workspaces_enabled() {
        let cell = Arc::new(OnceCell::new());
        let c = cell.clone();
        let cfg = config.clone();
        // The rest of the API serves while the database is not there yet.
        tokio::spawn(async move {
            let mut wait = 2;
            loop {
                match connect_workspaces(&cfg).await {
                    Ok(w) => {
                        let _ = c.set(w);
                        tracing::info!("workspaces: database and Kubernetes ready");
                        return;
                    }
                    Err(e) => {
                        tracing::warn!(error = format!("{e:#}"), retry_in = wait, "workspaces not ready");
                        tokio::time::sleep(std::time::Duration::from_secs(wait)).await;
                        wait = (wait * 2).min(60);
                    }
                }
            }
        });
        Some(cell)
    } else {
        None
    };
    let systems = systems::Systems::new(workspaces_enabled());
    let state = AppState { config: config.clone(), jwks, gateway, workspaces_cell, systems };

    let api = Router::new()
        .route("/api/core/status", get(core_status))
        .route("/api/admin/status", get(admin_status))
        .route("/api/models/status", get(models_status))
        .route("/api/systems", get(systems_status))
        .route("/api/gateway/services", get(list_services).post(publish_service))
        .route("/api/gateway/services/{name}", axum::routing::delete(remove_service))
        .route("/api/gateway/services/{name}/approve", post(approve_service))
        .route("/api/credentials", get(list_credentials).post(create_credential))
        .route("/api/credentials/{name}", axum::routing::delete(delete_credential))
        .route("/api/credentials/{name}/revoke", post(revoke_credential))
        .route("/api/credentials/{name}/secret", post(rotate_credential))
        .merge(workspaces::api::routes())
        .merge(hosting::api::routes())
        .fallback(not_found)
        .layer(axum::middleware::from_fn(logging::requests))
        .with_state(state.clone());

    // Probes live on their own port, which is not in the Service and never routed.
    let health = Router::new()
        .route("/healthz", get(|| async { "ok" }))
        .route("/readyz", get(readyz))
        .route("/metrics", get(metrics))
        .with_state(state.clone());

    // The gateway's configuration (REST xDS), polled by Envoy; in the Service, never routed,
    // and only the gateway may reach it (NetworkPolicy catalyx-api).
    let xds = Router::new()
        .route("/v3/discovery:routes", post(|s: State<AppState>| discovery(s, "routes")))
        .route("/v3/discovery:clusters", post(|s: State<AppState>| discovery(s, "clusters")))
        .with_state(state);

    let api_listener = TcpListener::bind(config.listen).await?;
    let health_listener = TcpListener::bind(config.health_listen).await?;
    let xds_listener = TcpListener::bind(config.xds_listen).await?;
    tracing::info!(api = %config.listen, health = %config.health_listen, xds = %config.xds_listen, "listening");

    tokio::try_join!(
        async { axum::serve(api_listener, api).with_graceful_shutdown(shutdown()).await },
        async { axum::serve(health_listener, health).with_graceful_shutdown(shutdown()).await },
        async { axum::serve(xds_listener, xds).with_graceful_shutdown(shutdown()).await },
    )?;
    Ok(())
}

/// Prometheus metrics on the health port (D62): requests by route, method and status, and the version.
async fn metrics() -> ([(axum::http::HeaderName, &'static str); 1], String) {
    let mut out = logging::render_metrics();
    out.push_str(&format!(
        "# HELP catalyx_build_info The version that runs.\n# TYPE catalyx_build_info gauge\ncatalyx_build_info{{component=\"api\",version=\"{APP_VERSION}\",commit=\"{GIT_COMMIT}\"}} 1\n"
    ));
    ([(axum::http::header::CONTENT_TYPE, "text/plain; version=0.0.4")], out)
}

fn workspaces_enabled() -> bool {
    std::env::var("CATALYX_WORKSPACES").is_ok_and(|v| v == "true")
}

/// Database (migrated), Kubernetes and Keycloak for the workspaces.
async fn connect_workspaces(config: &Config) -> Result<Arc<Workspaces>> {
    let secret = config
        .client_secret
        .clone()
        .ok_or_else(|| anyhow::anyhow!("CATALYX_API_CLIENT_SECRET is needed for the team groups in Keycloak"))?;
    let db = workspaces::store::Store::connect(&workspaces::store::DbConfig::from_env()?).await?;
    Ok(Arc::new(Workspaces {
        db,
        kube: kube::Kube::in_cluster()?,
        keycloak: Arc::new(Keycloak::new(config.keycloak_url.clone(), config.realm.clone(), config.role_client.clone(), secret)),
        cfg: workspaces::WsConfig::from_env()?,
        hosting: hosting::HostingConfig::from_env()?,
    }))
}

/// The reconciler: health and metrics on the health port, the work loop under a Lease.
async fn run_reconciler() -> Result<()> {
    let config = Config::from_env()?;
    tracing::info!(version = APP_VERSION, commit = GIT_COMMIT, "starting catalyx-workspaces");
    let ws = loop {
        match connect_workspaces(&config).await {
            Ok(w) => break w,
            Err(e) => {
                tracing::warn!(error = format!("{e:#}"), "not ready, retrying in 5 s");
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            }
        }
    };
    let metrics = Arc::new(workspaces::reconcile::Metrics::default());
    let (w2, m2) = (ws.clone(), metrics.clone());
    let health = Router::new()
        .route("/healthz", get(|| async { "ok" }))
        .route(
            "/readyz",
            get(move || {
                let w = w2.clone();
                async move {
                    if w.db.ping().await { (StatusCode::OK, "ready") } else { (StatusCode::SERVICE_UNAVAILABLE, "database") }
                }
            }),
        )
        .route("/metrics", get(move || {
            let m = m2.clone();
            async move { m.render().await }
        }));
    let listener = TcpListener::bind(config.health_listen).await?;
    tokio::spawn(workspaces::reconcile::run(ws, metrics));
    axum::serve(listener, health).with_graceful_shutdown(shutdown()).await?;
    Ok(())
}

/// Developer Panel: confirms the caller's token works end to end.
async fn core_status(user: AuthUser) -> Result<Json<Value>, ApiError> {
    user.require(ROLE_DEVELOPER)?;
    Ok(Json(json!({
        "status": "ok",
        "time": humantime::format_rfc3339_seconds(SystemTime::now()).to_string(),
        "subject": user.subject,
        "username": user.username,
        "roles": user.roles,
    })))
}

/// Models: confirms the caller may host models (role catalyx-model-host). The model
/// hosting endpoints will require the same role.
async fn models_status(user: AuthUser) -> Result<Json<Value>, ApiError> {
    user.require(ROLE_MODEL_HOST)?;
    Ok(Json(json!({
        "status": "ok",
        "permission": ROLE_MODEL_HOST,
        "username": user.username,
    })))
}

/// Admin Panel: deployment environment, build identity and dependency health.
async fn admin_status(
    State(state): State<AppState>,
    user: AuthUser,
) -> Result<Json<Value>, ApiError> {
    user.require(ROLE_ADMIN)?;
    let jwks = state.jwks.health().await;
    let gateway = state.gateway.health().await;
    Ok(Json(json!({
        "environment": state.config.environment,
        "version": APP_VERSION,
        "commit": GIT_COMMIT,
        "core": {
            "api": "ok",
            "keycloak_jwks": if jwks.ok() { "ok" } else { "error" },
            "keycloak_jwks_keys": jwks.key_count,
            "keycloak_jwks_error": jwks.last_error,
        },
        "gateway": gateway,
    })))
}

/// The systems the platform runs on and whether each works (D71); developers and admins. Always 200:
/// a system that is down is a state in the answer. Only an admin gets the addresses and the details.
async fn systems_status(State(state): State<AppState>, user: AuthUser) -> Result<Json<systems::Report>, ApiError> {
    let admin = user.require(ROLE_ADMIN).is_ok();
    if !admin {
        user.require(ROLE_DEVELOPER)?;
    }
    Ok(Json(state.systems.report(&state).await.for_caller(admin)))
}

/// Every published and waiting service (the catalog); developers and admins.
async fn list_services(State(state): State<AppState>, user: AuthUser) -> Result<Json<Value>, ApiError> {
    user.require(ROLE_DEVELOPER)?;
    let services = state
        .gateway
        .services()
        .await
        .ok_or_else(|| ApiError::Unavailable("the service list is not loaded from Keycloak yet".into()))?;
    Ok(Json(json!({ "services": services })))
}

/// A developer asks to publish a service; an admin approves it.
async fn publish_service(
    State(state): State<AppState>,
    user: AuthUser,
    body: Result<Json<PublishRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    user.require(ROLE_DEVELOPER)?;
    let Json(req) = body.map_err(|e| ApiError::BadRequest(e.body_text()))?;
    let service = state.gateway.publish(req, &user).await?;
    Ok((StatusCode::CREATED, Json(json!(service))))
}

async fn approve_service(
    State(state): State<AppState>,
    user: AuthUser,
    Path(name): Path<String>,
) -> Result<Json<Value>, ApiError> {
    user.require(ROLE_ADMIN)?;
    Ok(Json(json!(state.gateway.approve(&name, &user).await?)))
}

/// The service's owner or an admin.
async fn remove_service(
    State(state): State<AppState>,
    user: AuthUser,
    Path(name): Path<String>,
) -> Result<StatusCode, ApiError> {
    user.require(ROLE_DEVELOPER)?;
    state.gateway.remove(&name, &user).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// REST xDS for Envoy. 503 until the registry is loaded: Envoy then keeps its last configuration.
async fn discovery(State(state): State<AppState>, kind: &'static str) -> impl IntoResponse {
    match state.gateway.discovery(kind).await {
        Some(body) => (StatusCode::OK, Json(body)).into_response(),
        None => (StatusCode::SERVICE_UNAVAILABLE, "service registry not loaded").into_response(),
    }
}

async fn readyz(State(state): State<AppState>) -> impl IntoResponse {
    if state.jwks.health().await.ok() {
        (StatusCode::OK, "ready")
    } else {
        (StatusCode::SERVICE_UNAVAILABLE, "jwks not loaded")
    }
}

async fn not_found() -> impl IntoResponse {
    (StatusCode::NOT_FOUND, Json(json!({ "error": "not_found" })))
}

async fn shutdown() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    let term = async {
        if let Ok(mut s) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            s.recv().await;
        }
    };
    tokio::select! { _ = ctrl_c => {}, _ = term => {} }
}

// Access tokens (D48): how programs call gateway services. Developers manage their own; admins any.

async fn list_credentials(State(state): State<AppState>, user: AuthUser) -> Result<Json<Value>, ApiError> {
    user.require(ROLE_DEVELOPER)?;
    let credentials = state.gateway.credentials_for(&user).await?;
    Ok(Json(json!({ "credentials": credentials })))
}

/// Answers the program's client id, secret and token URL; the secret only this once.
async fn create_credential(
    State(state): State<AppState>,
    user: AuthUser,
    body: Result<Json<CreateRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    user.require(ROLE_DEVELOPER)?;
    let Json(req) = body.map_err(|e| ApiError::BadRequest(e.body_text()))?;
    let issued = state.gateway.create_credential(req, &user).await?;
    Ok((StatusCode::CREATED, Json(json!(issued))))
}

/// A new client secret, shown once; the old one stops at once.
async fn rotate_credential(
    State(state): State<AppState>,
    user: AuthUser,
    Path(name): Path<String>,
) -> Result<Json<Value>, ApiError> {
    user.require(ROLE_DEVELOPER)?;
    Ok(Json(json!(state.gateway.rotate_credential(&name, &user).await?)))
}

async fn revoke_credential(
    State(state): State<AppState>,
    user: AuthUser,
    Path(name): Path<String>,
) -> Result<Json<Value>, ApiError> {
    user.require(ROLE_DEVELOPER)?;
    Ok(Json(json!(state.gateway.revoke_credential(&name, &user).await?)))
}

async fn delete_credential(State(state): State<AppState>, user: AuthUser, Path(name): Path<String>) -> Result<StatusCode, ApiError> {
    user.require(ROLE_DEVELOPER)?;
    state.gateway.delete_credential(&name, &user).await?;
    Ok(StatusCode::NO_CONTENT)
}
