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
//!
//! The same middleware counts requests for Prometheus (D62): `catalyx_http_requests_total` by route
//! template, method and status, and `catalyx_http_request_duration_seconds` by route and method, served
//! at `/metrics` on the health port. Labels stay bounded: an unknown path is `unmatched`, an unusual
//! method `other`.

use std::{
    collections::BTreeMap,
    fmt::Write,
    sync::{LazyLock, Mutex},
    time::Instant,
};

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
    let method = metric_method(req.method().as_str());
    let mut res = next.run(req).instrument(span.clone()).await;
    let status = res.status().as_u16();
    let elapsed = started.elapsed();
    let duration_ms = elapsed.as_millis() as u64;
    observe(route.as_deref().unwrap_or("unmatched"), method, status, elapsed.as_secs_f64());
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

/// Upper bounds of the duration histogram, in seconds.
const BUCKETS: [f64; 11] = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0];

#[derive(Default)]
struct Series {
    count: u64,
    sum: f64,
    buckets: [u64; BUCKETS.len()],
}

/// Per (route, method, status); the histogram is summed over status when rendered.
static REQUESTS: LazyLock<Mutex<BTreeMap<(String, &'static str, u16), Series>>> = LazyLock::new(Default::default);

fn metric_method(m: &str) -> &'static str {
    match m {
        "GET" => "GET",
        "POST" => "POST",
        "PUT" => "PUT",
        "PATCH" => "PATCH",
        "DELETE" => "DELETE",
        "HEAD" => "HEAD",
        "OPTIONS" => "OPTIONS",
        _ => "other",
    }
}

fn observe(route: &str, method: &'static str, status: u16, seconds: f64) {
    let mut map = REQUESTS.lock().unwrap_or_else(|e| e.into_inner());
    let s = map.entry((route.to_owned(), method, status)).or_default();
    s.count += 1;
    s.sum += seconds;
    for (i, le) in BUCKETS.iter().enumerate() {
        if seconds <= *le {
            s.buckets[i] += 1;
        }
    }
}

/// A label value in Prometheus's text format.
fn label(v: &str) -> String {
    v.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', "\\n")
}

/// The request metrics in Prometheus's text format.
pub fn render_metrics() -> String {
    let map = REQUESTS.lock().unwrap_or_else(|e| e.into_inner());
    let mut out = String::from(
        "# HELP catalyx_http_requests_total Requests answered, by route template, method and status.\n\
         # TYPE catalyx_http_requests_total counter\n",
    );
    let mut hist: BTreeMap<(&str, &str), Series> = BTreeMap::new();
    for ((route, method, status), s) in map.iter() {
        let _ = writeln!(out, "catalyx_http_requests_total{{route=\"{}\",method=\"{method}\",status=\"{status}\"}} {}", label(route), s.count);
        let h = hist.entry((route.as_str(), method)).or_default();
        h.count += s.count;
        h.sum += s.sum;
        for (i, b) in s.buckets.iter().enumerate() {
            h.buckets[i] += b;
        }
    }
    out.push_str(
        "# HELP catalyx_http_request_duration_seconds Time to answer, by route template and method.\n\
         # TYPE catalyx_http_request_duration_seconds histogram\n",
    );
    for ((route, method), h) in &hist {
        let l = format!("route=\"{}\",method=\"{method}\"", label(route));
        for (i, le) in BUCKETS.iter().enumerate() {
            let _ = writeln!(out, "catalyx_http_request_duration_seconds_bucket{{{l},le=\"{le}\"}} {}", h.buckets[i]);
        }
        let _ = writeln!(out, "catalyx_http_request_duration_seconds_bucket{{{l},le=\"+Inf\"}} {}", h.count);
        let _ = writeln!(out, "catalyx_http_request_duration_seconds_sum{{{l}}} {}", h.sum);
        let _ = writeln!(out, "catalyx_http_request_duration_seconds_count{{{l}}} {}", h.count);
    }
    out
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
    fn requests_are_counted_with_bounded_labels() {
        observe("/api/v1/workspaces/{ws}/notebooks", metric_method("POST"), 409, 0.03);
        observe("/api/v1/workspaces/{ws}/notebooks", metric_method("POST"), 201, 0.2);
        observe("unmatched", metric_method("BREW"), 404, 0.001);
        let m = render_metrics();
        assert!(m.contains(r#"catalyx_http_requests_total{route="/api/v1/workspaces/{ws}/notebooks",method="POST",status="409"} 1"#));
        assert!(m.contains(r#"catalyx_http_requests_total{route="unmatched",method="other",status="404"} 1"#));
        // The histogram sums both statuses: 0.03 is within 0.05, 0.2 within 0.25.
        assert!(m.contains(r#"catalyx_http_request_duration_seconds_bucket{route="/api/v1/workspaces/{ws}/notebooks",method="POST",le="0.05"} 1"#));
        assert!(m.contains(r#"catalyx_http_request_duration_seconds_bucket{route="/api/v1/workspaces/{ws}/notebooks",method="POST",le="0.25"} 2"#));
        assert!(m.contains(r#"catalyx_http_request_duration_seconds_count{route="/api/v1/workspaces/{ws}/notebooks",method="POST"} 2"#));
        assert_eq!(label("a\"b\\c\nd"), r#"a\"b\\c\nd"#);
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
