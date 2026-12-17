//! Bearer-token authentication and role checks.
//!
//! The API trusts nothing in front of it (ingress, router): every request is
//! validated here (signature, `iss`, `aud`, `exp`), on every cluster.

use std::collections::HashMap;

use axum::{
    Json,
    extract::FromRequestParts,
    http::{StatusCode, header, request::Parts},
    response::{IntoResponse, Response},
};
use jsonwebtoken::{Algorithm, Validation, decode, decode_header};
use serde::Deserialize;
use serde_json::json;

use crate::AppState;

pub const ROLE_DEVELOPER: &str = "catalyx-developer";
pub const ROLE_ADMIN: &str = "catalyx-admin";
/// Permission to host models. Granted per user in Keycloak by a Catalyx admin.
pub const ROLE_MODEL_HOST: &str = "catalyx-model-host";

#[derive(Debug, Deserialize)]
struct Claims {
    sub: String,
    #[serde(default)]
    preferred_username: Option<String>,
    /// The client the token was issued to (the web app, an access token's `cred-*` client).
    #[serde(default)]
    azp: Option<String>,
    /// Kubeflow knows people by their email (kubeflow-userid), so the workspaces need it.
    #[serde(default)]
    email: Option<String>,
    #[serde(default)]
    resource_access: HashMap<String, ClientAccess>,
}

#[derive(Debug, Default, Deserialize)]
struct ClientAccess {
    #[serde(default)]
    roles: Vec<String>,
}

/// An authenticated caller. Extracting it from a request performs token validation.
#[derive(Debug)]
pub struct AuthUser {
    pub subject: String,
    pub username: Option<String>,
    pub email: Option<String>,
    pub roles: Vec<String>,
}

impl AuthUser {
    pub fn require(&self, role: &'static str) -> Result<(), ApiError> {
        if self.roles.iter().any(|r| r == role) {
            Ok(())
        } else {
            Err(ApiError::Forbidden(role))
        }
    }
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let token = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .ok_or(ApiError::Unauthorized("missing bearer token"))?;

        let kid = decode_header(token)
            .map_err(|_| ApiError::Unauthorized("malformed token"))?
            .kid
            .ok_or(ApiError::Unauthorized("token has no kid"))?;

        let key = state
            .jwks
            .key(&kid)
            .await
            .ok_or(ApiError::Unauthorized("unknown signing key"))?;

        let cfg = &state.config;
        let mut validation = Validation::new(Algorithm::RS256);
        validation.set_issuer(&[&cfg.issuer]);
        validation.set_audience(&[&cfg.audience]);
        validation.set_required_spec_claims(&["exp", "iss", "aud", "sub"]);
        validation.leeway = cfg.leeway.as_secs();

        let claims = decode::<Claims>(token, &key, &validation)
            .map_err(|e| {
                tracing::debug!(error = %e, "token rejected");
                ApiError::Unauthorized("invalid token")
            })?
            .claims;

        let mut resource_access = claims.resource_access;
        let roles = resource_access
            .remove(&cfg.role_client)
            .unwrap_or_default()
            .roles;

        crate::logging::caller(claims.preferred_username.as_deref().unwrap_or(&claims.sub), claims.azp.as_deref());
        Ok(AuthUser {
            subject: claims.sub,
            username: claims.preferred_username,
            email: claims.email,
            roles,
        })
    }
}

#[derive(Debug)]
pub enum ApiError {
    Unauthorized(&'static str),
    Forbidden(&'static str),
    BadRequest(String),
    /// 403 for a reason other than a missing Catalyx role.
    Denied(String),
    NotFound(String),
    Conflict(String),
    /// A dependency (Keycloak's admin API) failed or is not configured.
    Unavailable(String),
    /// 409 with a machine code: a workspace limit (`notebooks_per_person`, `quota`, ...).
    Limit(&'static str, String),
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        crate::logging::refused(&match &self {
            ApiError::Unauthorized(reason) => (*reason).to_owned(),
            ApiError::Forbidden(role) => format!("needs {role}"),
            ApiError::Limit(code, _) => format!("limit {code}"),
            ApiError::BadRequest(_) => "bad request".into(),
            ApiError::Denied(_) => "denied".into(),
            ApiError::NotFound(_) => "not found".into(),
            ApiError::Conflict(_) => "conflict".into(),
            ApiError::Unavailable(_) => "unavailable".into(),
        });
        // `source` lets the acceptance tests tell an API 401 from an ingress or router 401.
        match self {
            ApiError::Unauthorized(reason) => (
                StatusCode::UNAUTHORIZED,
                [(header::WWW_AUTHENTICATE, r#"Bearer error="invalid_token""#)],
                Json(json!({ "error": "unauthorized", "reason": reason, "source": "catalyx-api" })),
            )
                .into_response(),
            ApiError::Forbidden(role) => (
                StatusCode::FORBIDDEN,
                Json(json!({ "error": "forbidden", "required_role": role, "source": "catalyx-api" })),
            )
                .into_response(),
            ApiError::BadRequest(m) => message(StatusCode::BAD_REQUEST, "bad_request", m),
            ApiError::Denied(m) => message(StatusCode::FORBIDDEN, "forbidden", m),
            ApiError::NotFound(m) => message(StatusCode::NOT_FOUND, "not_found", m),
            ApiError::Conflict(m) => message(StatusCode::CONFLICT, "conflict", m),
            ApiError::Limit(code, m) => (
                StatusCode::CONFLICT,
                Json(json!({ "error": "limit", "code": code, "message": m, "source": "catalyx-api" })),
            )
                .into_response(),
            ApiError::Unavailable(m) => {
                tracing::warn!(reason = %m, "dependency unavailable");
                message(StatusCode::SERVICE_UNAVAILABLE, "unavailable", m)
            }
        }
    }
}

fn message(status: StatusCode, error: &str, message: String) -> Response {
    (status, Json(json!({ "error": error, "message": message, "source": "catalyx-api" }))).into_response()
}
