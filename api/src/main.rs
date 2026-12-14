mod auth;
mod config;
mod jwks;

use std::{sync::Arc, time::SystemTime};

use anyhow::Result;
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    response::IntoResponse,
    routing::get,
};
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tower_http::trace::TraceLayer;

use crate::{
    auth::{ApiError, AuthUser, ROLE_ADMIN, ROLE_DEVELOPER, ROLE_MODEL_HOST},
    config::Config,
    jwks::JwksCache,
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

    let state = AppState { config: config.clone(), jwks };

    let api = Router::new()
        .route("/api/core/status", get(core_status))
        .route("/api/admin/status", get(admin_status))
        .route("/api/models/status", get(models_status))
        .fallback(not_found)
        .layer(TraceLayer::new_for_http())
        .with_state(state.clone());

    // Probes live on their own port, which is not in the Service and never routed.
    let health = Router::new()
        .route("/healthz", get(|| async { "ok" }))
        .route("/readyz", get(readyz))
        .with_state(state);

    let api_listener = TcpListener::bind(config.listen).await?;
    let health_listener = TcpListener::bind(config.health_listen).await?;
    tracing::info!(api = %config.listen, health = %config.health_listen, "listening");

    tokio::try_join!(
        async { axum::serve(api_listener, api).with_graceful_shutdown(shutdown()).await },
        async { axum::serve(health_listener, health).with_graceful_shutdown(shutdown()).await },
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
    })))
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
