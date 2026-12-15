mod auth;
mod config;
mod credentials;
mod gateway;
mod jwks;
mod keycloak;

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
use tokio::net::TcpListener;
use tower_http::trace::TraceLayer;

use crate::{
    auth::{ApiError, AuthUser, ROLE_ADMIN, ROLE_DEVELOPER, ROLE_MODEL_HOST},
    config::Config,
    credentials::CreateRequest,
    gateway::{Gateway, PublishRequest},
    jwks::JwksCache,
    keycloak::Keycloak,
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
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,tower_http=info".into()),
        )
        .init();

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
    let gateway = Gateway::new(&config.gateway_static, keycloak)?;
    gateway.spawn_refresher();

    let state = AppState { config: config.clone(), jwks, gateway };

    let api = Router::new()
        .route("/api/core/status", get(core_status))
        .route("/api/admin/status", get(admin_status))
        .route("/api/models/status", get(models_status))
        .route("/api/gateway/services", get(list_services).post(publish_service))
        .route("/api/gateway/services/{name}", axum::routing::delete(remove_service))
        .route("/api/gateway/services/{name}/approve", post(approve_service))
        .route("/api/credentials", get(list_credentials).post(create_credential))
        .route("/api/credentials/{name}", axum::routing::delete(delete_credential))
        .route("/api/credentials/{name}/token", post(issue_token))
        .route("/api/credentials/{name}/tokens", get(list_tokens))
        .route("/api/credentials/{name}/tokens/{token}/revoke", post(revoke_token))
        .route("/api/credentials/{name}/secret", post(rotate_secret))
        .route("/api/credentials/{name}/revoke", post(revoke_credential))
        .fallback(not_found)
        .layer(TraceLayer::new_for_http())
        .with_state(state.clone());

    // Probes live on their own port, which is not in the Service and never routed.
    let health = Router::new()
        .route("/healthz", get(|| async { "ok" }))
        .route("/readyz", get(readyz))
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

// Credentials (D43): machine callers of gateway services. Developers manage their own; admins any.

/// Where a credential's caller asks Keycloak for tokens (the public address).
fn token_url(state: &AppState) -> String {
    format!("{}/protocol/openid-connect/token", state.config.issuer.trim_end_matches('/'))
}

async fn list_credentials(State(state): State<AppState>, user: AuthUser) -> Result<Json<Value>, ApiError> {
    user.require(ROLE_DEVELOPER)?;
    let credentials = state.gateway.credentials_for(&user).await?;
    Ok(Json(json!({ "credentials": credentials, "tokenUrl": token_url(&state) })))
}

/// Answers the secret once; Keycloak keeps it, the app never shows it again (rotate for a new one).
async fn create_credential(
    State(state): State<AppState>,
    user: AuthUser,
    body: Result<Json<CreateRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    user.require(ROLE_DEVELOPER)?;
    let Json(req) = body.map_err(|e| ApiError::BadRequest(e.body_text()))?;
    let (credential, secret) = state.gateway.create_credential(req, &user).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "credential": credential, "clientSecret": secret, "tokenUrl": token_url(&state) })),
    ))
}

async fn issue_token(State(state): State<AppState>, user: AuthUser, Path(name): Path<String>) -> Result<Json<Value>, ApiError> {
    user.require(ROLE_DEVELOPER)?;
    Ok(Json(state.gateway.issue_token(&name, &user).await?))
}

async fn list_tokens(State(state): State<AppState>, user: AuthUser, Path(name): Path<String>) -> Result<Json<Value>, ApiError> {
    user.require(ROLE_DEVELOPER)?;
    Ok(Json(state.gateway.tokens(&name, &user).await?))
}

async fn revoke_token(
    State(state): State<AppState>,
    user: AuthUser,
    Path((name, token)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    user.require(ROLE_DEVELOPER)?;
    state.gateway.revoke_token(&name, &token, &user).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn rotate_secret(State(state): State<AppState>, user: AuthUser, Path(name): Path<String>) -> Result<Json<Value>, ApiError> {
    user.require(ROLE_DEVELOPER)?;
    let secret = state.gateway.rotate_secret(&name, &user).await?;
    Ok(Json(json!({ "clientSecret": secret })))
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

