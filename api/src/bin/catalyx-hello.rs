//! catalyx-hello: the sample service behind the API gateway (D44). Installed with Catalyx and
//! published at `/gateway/hello/`, so a new install can be tried end to end: get an access token,
//! call a service through the gateway, revoke it.
//!
//! Like any service behind the gateway it checks the token itself too (signature, issuer, its own
//! audience `svc-hello`, expiry): the gateway decides who may call it, the service trusts nobody.
//!
//! - `GET /`             hello world, and who called
//! - `GET /hello/{name}` a greeting
//! - `POST /echo`        answers the JSON it was sent
//!
//! Health on port 8081 (`/healthz`, `/readyz`), which is not in the Service.

#[path = "../jwks.rs"]
#[allow(dead_code)]
mod jwks;
#[path = "../logging.rs"]
#[allow(dead_code)]
mod logging;

use std::{env, net::SocketAddr, sync::Arc, time::SystemTime};

use anyhow::{Context, Result};
use axum::{
    Json, Router,
    extract::{FromRequestParts, Path, State, rejection::JsonRejection},
    http::{StatusCode, header, request::Parts},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use jsonwebtoken::{Algorithm, Validation, decode, decode_header};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::net::TcpListener;

use jwks::JwksCache;

#[derive(Clone)]
struct AppState {
    issuer: String,
    audience: String,
    jwks: Arc<JwksCache>,
}

#[derive(Deserialize)]
struct Claims {
    sub: String,
    #[serde(default)]
    azp: Option<String>,
    #[serde(default)]
    preferred_username: Option<String>,
}

/// The verified caller.
struct Caller(Claims);

fn refuse(reason: &str) -> Response {
    logging::refused(reason);
    (
        StatusCode::UNAUTHORIZED,
        Json(json!({ "error": "unauthorized", "reason": reason, "source": "catalyx-hello" })),
    )
        .into_response()
}

impl FromRequestParts<AppState> for Caller {
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Response> {
        let token = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .ok_or_else(|| refuse("missing bearer token"))?;
        let kid = decode_header(token)
            .ok()
            .and_then(|h| h.kid)
            .ok_or_else(|| refuse("malformed token"))?;
        let key = state.jwks.key(&kid).await.ok_or_else(|| refuse("unknown signing key"))?;
        let mut v = Validation::new(Algorithm::RS256);
        v.set_issuer(&[&state.issuer]);
        v.set_audience(&[&state.audience]);
        v.set_required_spec_claims(&["exp", "iss", "aud", "sub"]);
        v.leeway = 5;
        let claims = decode::<Claims>(token, &key, &v).map_err(|_| refuse("invalid token"))?.claims;
        logging::caller(claims.preferred_username.as_deref().unwrap_or(&claims.sub), claims.azp.as_deref());
        Ok(Caller(claims))
    }
}

fn caller(c: &Claims) -> Value {
    json!({ "client": c.azp, "user": c.preferred_username, "subject": c.sub })
}

fn now() -> String {
    humantime::format_rfc3339_seconds(SystemTime::now()).to_string()
}

async fn hello(Caller(c): Caller) -> Json<Value> {
    Json(json!({ "message": "hello world", "service": "hello", "caller": caller(&c), "time": now() }))
}

async fn greet(Caller(c): Caller, Path(name): Path<String>) -> Json<Value> {
    let name: String = name.chars().take(64).collect();
    Json(json!({ "message": format!("hello, {name}"), "service": "hello", "caller": caller(&c) }))
}

async fn echo(Caller(c): Caller, body: Result<Json<Value>, JsonRejection>) -> Response {
    match body {
        Ok(Json(v)) => Json(json!({ "youSent": v, "service": "hello", "caller": caller(&c) })).into_response(),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "bad_request", "message": e.body_text(), "source": "catalyx-hello" })),
        )
            .into_response(),
    }
}

async fn not_found() -> Response {
    (
        StatusCode::NOT_FOUND,
        Json(json!({ "error": "not_found", "message": "try GET /, GET /hello/{name} or POST /echo", "source": "catalyx-hello" })),
    )
        .into_response()
}

async fn readyz(State(s): State<AppState>) -> impl IntoResponse {
    if s.jwks.health().await.ok() { (StatusCode::OK, "ready") } else { (StatusCode::SERVICE_UNAVAILABLE, "jwks not loaded") }
}

fn var(name: &str) -> Result<String> {
    env::var(name).with_context(|| format!("environment variable {name} is required"))
}

#[tokio::main]
async fn main() -> Result<()> {
    logging::init();
    let jwks = JwksCache::new(var("OIDC_JWKS_URL")?);
    jwks.spawn_refresher();
    let state = AppState {
        issuer: var("OIDC_ISSUER")?,
        audience: env::var("HELLO_AUDIENCE").unwrap_or_else(|_| "svc-hello".into()),
        jwks,
    };
    let listen: SocketAddr = env::var("LISTEN_ADDR").unwrap_or_else(|_| "0.0.0.0:8080".into()).parse()?;
    let health_listen: SocketAddr = env::var("HEALTH_LISTEN_ADDR").unwrap_or_else(|_| "0.0.0.0:8081".into()).parse()?;

    let app = Router::new()
        .route("/", get(hello))
        .route("/hello/{name}", get(greet))
        .route("/echo", post(echo))
        .fallback(not_found)
        .layer(axum::middleware::from_fn(logging::requests))
        .with_state(state.clone());
    let health = Router::new()
        .route("/healthz", get(|| async { "ok" }))
        .route("/readyz", get(readyz))
        .route("/metrics", get(|| async { logging::render_metrics() }))   // requests by route and status (D62)
        .with_state(state);

    tracing::info!(%listen, %health_listen, "catalyx-hello listening");
    let (a, h) = (TcpListener::bind(listen).await?, TcpListener::bind(health_listen).await?);
    tokio::try_join!(async { axum::serve(a, app).await }, async { axum::serve(h, health).await })?;
    Ok(())
}
