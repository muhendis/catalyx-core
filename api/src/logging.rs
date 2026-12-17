//! Logs (D58): one JSON object per line on stdout, for the platform to collect (OpenShift Logging,
//! Loki, Splunk, ...). Nothing here ships, stores or rotates logs.
//!
//! - Every request to the API gets one line (`target` `catalyx::http`): method, route, path (never the
//!   query string), status, duration, the caller and why it was refused. Lines written while a request
//!   runs carry its `span` (`request_id`, `method`, `route`, `user`, `client`).
//! - The request id is the caller's `x-request-id` when it is a plain token, otherwise a new one; it
//!   goes back in the answer's `x-request-id`, so a person can quote it and an operator can find it.
//! - Changes people make (`target` `catalyx::audit`) are logged as well as stored, for a SIEM.
//! - Never logged: tokens, secrets, passwords, request and answer bodies.

use std::time::Instant;

use axum::{
    extract::{MatchedPath, Request},
    http::{HeaderMap, HeaderValue, header::HeaderName},
    middleware::Next,
    response::Response,
};
use tracing::{Instrument, field::Empty};

pub const REQUEST_ID: HeaderName = HeaderName::from_static("x-request-id");

/// JSON lines on stdout; the level from `RUST_LOG` (the chart's `<component>.logLevel`), else info.
pub fn init() {
    tracing_subscriber::fmt()
        .json()
        .flatten_event(true)
        .with_current_span(true)
        .with_span_list(false)
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();
}

/// Middleware: the request's span and its one line.
pub async fn requests(req: Request, next: Next) -> Response {
    let started = Instant::now();
    let id = request_id(req.headers().get(&REQUEST_ID));
    let route = req.extensions().get::<MatchedPath>().map(|p| p.as_str().to_owned());
    let span = tracing::info_span!(
        "request",
        request_id = %id,
        method = %req.method(),
        route = route.as_deref().unwrap_or("-"),
        user = Empty,
        client = Empty,
        refused = Empty,
    );
    let path = req.uri().path().to_owned();
    let remote = forwarded_for(req.headers());
    let mut res = next.run(req).instrument(span.clone()).await;
    let status = res.status().as_u16();
    let duration_ms = started.elapsed().as_millis() as u64;
    span.in_scope(|| {
        if status >= 500 {
            tracing::warn!(target: "catalyx::http", status, duration_ms, path, remote, "request");
        } else {
            tracing::info!(target: "catalyx::http", status, duration_ms, path, remote, "request");
        }
    });
    if let Ok(v) = HeaderValue::from_str(&id) {
        res.headers_mut().insert(REQUEST_ID, v);
    }
    res
}

/// The caller's request id when it is a plain token (letters, digits, `-_.:`, at most 64), else a new one.
fn request_id(given: Option<&HeaderValue>) -> String {
    given
        .and_then(|v| v.to_str().ok())
        .filter(|s| (1..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.:".contains(&b)))
        .map(str::to_owned)
        .unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string())
}

/// The client's address as the ingress controller saw it (the first `X-Forwarded-For` entry).
fn forwarded_for(h: &HeaderMap) -> Option<String> {
    let first = h.get("x-forwarded-for")?.to_str().ok()?.split(',').next()?.trim();
    (!first.is_empty() && first.len() <= 64 && first.bytes().all(|b| b.is_ascii_hexdigit() || b".:[]".contains(&b)))
        .then(|| first.to_owned())
}

/// Puts the caller on the current request's line (called once the token is valid).
pub fn caller(user: &str, client: Option<&str>) {
    let span = tracing::Span::current();
    span.record("user", user);
    if let Some(c) = client {
        span.record("client", c);
    }
}

/// Puts why the request was refused on its line (401, 403, 409 limits, ...).
pub fn refused(why: &str) {
    tracing::Span::current().record("refused", why);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_ids_are_kept_when_plain_and_made_otherwise() {
        assert_eq!(request_id(Some(&HeaderValue::from_static("abc-123_x.y:z"))), "abc-123_x.y:z");
        let made = request_id(None);
        assert_eq!(made.len(), 32);
        assert!(made.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_ne!(made, request_id(None));
        for bad in ["", "has space", "quote\"", "{\"json\":1}", &"x".repeat(65)] {
            let v = HeaderValue::from_str(bad).unwrap();
            assert_eq!(request_id(Some(&v)).len(), 32, "{bad:?} must be replaced");
        }
    }

    #[test]
    fn the_client_address_is_the_first_forwarded_one() {
        let mut h = HeaderMap::new();
        assert_eq!(forwarded_for(&h), None);
        h.insert("x-forwarded-for", HeaderValue::from_static("10.1.2.3, 10.0.0.1"));
        assert_eq!(forwarded_for(&h).as_deref(), Some("10.1.2.3"));
        h.insert("x-forwarded-for", HeaderValue::from_static("2001:db8::1"));
        assert_eq!(forwarded_for(&h).as_deref(), Some("2001:db8::1"));
        h.insert("x-forwarded-for", HeaderValue::from_static("evil\"} injected"));
        assert_eq!(forwarded_for(&h), None);
    }
}
