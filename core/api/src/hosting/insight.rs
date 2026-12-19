//! What an app's page shows of its traffic and logs (D93): read from the observability add-on's
//! Prometheus and Loki (D59), which already collect them, for one app at a time. The API asks with
//! queries it builds from the app's checked name and namespace; nothing a caller types reaches them.
//! Without the add-on (or while it does not answer) the answer says so; it never fails the page.

use std::{sync::OnceLock, time::Duration};

use serde::Serialize;
use serde_json::{Value, json};

use crate::kube::urlencode;
use crate::workspaces::WsConfig;

/// Each question to Prometheus or Loki gets this long; the page asks several at once.
const TIMEOUT: Duration = Duration::from_secs(3);
/// The traffic chart: the last hour, a point a minute.
pub const RANGE_SECONDS: i64 = 3600;
pub const STEP_SECONDS: i64 = 60;

fn http() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("reqwest client")
    })
}

pub fn loki_url(cfg: &WsConfig) -> String {
    format!("http://catalyx-loki.{}.svc:3100", cfg.observability_namespace)
}

/// The series of an app's traffic chart, by key: what the page draws and the PromQL behind it.
/// Requests, errors and latency are the gateway's (every caller comes through it, D76); CPU, memory and
/// replicas are the app's own pods (container `app`, pods `<app>-<replicaset>-<id>`).
pub fn metric_queries(cfg: &WsConfig, namespace: &str, app: &str) -> Vec<(&'static str, String)> {
    let gw = format!("namespace=\"{}\",envoy_cluster_name=\"service-{app}\"", cfg.release_namespace);
    let pods = format!("namespace=\"{namespace}\",container=\"app\",pod=~\"{app}-[a-z0-9]+-[a-z0-9]+\"");
    vec![
        ("requests", format!("sum(rate(envoy_cluster_upstream_rq_total{{{gw}}}[1m]))")),
        ("errors", format!("sum(rate(envoy_cluster_upstream_rq_xx{{{gw},envoy_response_code_class=\"5\"}}[1m]))")),
        ("latencyP95", format!("histogram_quantile(0.95, sum by (le) (rate(envoy_cluster_upstream_rq_time_bucket{{{gw}}}[5m])))")),
        ("cpu", format!("sum(rate(container_cpu_usage_seconds_total{{{pods}}}[5m]))")),
        ("memory", format!("sum(container_memory_working_set_bytes{{{pods}}})")),
        ("replicas", format!("sum(kube_deployment_status_replicas_available{{namespace=\"{namespace}\",deployment=\"{app}\"}})")),
    ]
}

/// The points of a Prometheus range answer: `[[unix seconds, value]]` of its one series; none when the
/// series does not exist (an app nobody called yet). NaN (a quantile without requests) is left out.
pub fn points(answer: &Value) -> Vec<[f64; 2]> {
    answer["data"]["result"][0]["values"]
        .as_array()
        .map(|vs| {
            vs.iter()
                .filter_map(|p| {
                    let t = p[0].as_f64()?;
                    let v: f64 = p[1].as_str()?.parse().ok()?;
                    v.is_finite().then_some([t, v])
                })
                .collect()
        })
        .unwrap_or_default()
}

/// The last hour of an app's traffic, or why there is none. Always an answer.
pub async fn metrics(cfg: &WsConfig, namespace: &str, app: &str, now: i64) -> Value {
    let base = crate::hosting::objects::prometheus_url(cfg);
    let start = now - RANGE_SECONDS;
    let asks = metric_queries(cfg, namespace, app).into_iter().map(|(key, q)| {
        let url = format!("{base}/api/v1/query_range?query={}&start={start}&end={now}&step={STEP_SECONDS}", urlencode(&q));
        async move { (key, get_json(&url).await) }
    });
    let answers = join_all(asks).await;
    let mut series = serde_json::Map::new();
    let mut failed = None;
    for (key, a) in answers {
        match a {
            Ok(v) if v["status"] == "success" => {
                series.insert(key.into(), json!(points(&v)));
            }
            Ok(v) => failed = Some(format!("Prometheus refused a query: {}", v["error"].as_str().unwrap_or("no reason"))),
            Err(e) => failed = Some(e),
        }
    }
    if series.is_empty() {
        return json!({ "state": "off", "reason": failed.unwrap_or_else(|| "no answer".into()) });
    }
    json!({ "state": "ok", "start": start, "end": now, "step": STEP_SECONDS, "series": series })
}

/// One line of an app's log.
#[derive(Debug, Serialize, PartialEq)]
pub struct LogLine {
    /// Nanoseconds since 1970, as Loki gives it (a string: it does not fit a JSON number).
    pub at: String,
    pub pod: String,
    pub line: String,
}

/// The LogQL of an app's lines: Fluent Bit labels every line with its pod's namespace and its label
/// app.kubernetes.io/name, which is the app's name (objects.rs, app_labels).
pub fn logs_query(namespace: &str, app: &str) -> String {
    format!("{{namespace=\"{namespace}\",app=\"{app}\"}}")
}

/// The lines of a Loki answer, newest first, at most `limit`.
pub fn log_lines(answer: &Value, limit: usize) -> Vec<LogLine> {
    let mut out: Vec<LogLine> = answer["data"]["result"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|s| {
            let pod = s["stream"]["pod"].as_str().unwrap_or("").to_string();
            s["values"].as_array().into_iter().flatten().filter_map(move |v| {
                Some(LogLine { at: v[0].as_str()?.to_string(), pod: pod.clone(), line: v[1].as_str()?.to_string() })
            })
        })
        .collect();
    // Same width (19 digits until 2286), so the text order is the time order.
    out.sort_by(|a, b| b.at.cmp(&a.at));
    out.truncate(limit);
    out
}

/// The app's newest log lines of the last `minutes`, or why there are none. Always an answer.
pub async fn logs(cfg: &WsConfig, namespace: &str, app: &str, now: i64, minutes: i64, limit: usize) -> Value {
    let start = (now - minutes * 60) * 1_000_000_000;
    let end = now * 1_000_000_000;
    let url = format!(
        "{}/loki/api/v1/query_range?query={}&start={start}&end={end}&limit={limit}&direction=backward",
        loki_url(cfg),
        urlencode(&logs_query(namespace, app))
    );
    match get_json(&url).await {
        Ok(v) if v["status"] == "success" => json!({ "state": "ok", "minutes": minutes, "lines": log_lines(&v, limit) }),
        Ok(v) => json!({ "state": "off", "reason": format!("Loki refused the query: {}", v["error"].as_str().unwrap_or("no reason")) }),
        Err(e) => json!({ "state": "off", "reason": e }),
    }
}

async fn get_json(url: &str) -> Result<Value, String> {
    let res = http().get(url).send().await.map_err(|e| {
        if e.is_timeout() {
            "the observability add-on did not answer in time".to_string()
        } else if e.is_connect() {
            "the observability add-on cannot be reached (installed? NetworkPolicy catalyx-from-api)".to_string()
        } else {
            "the observability add-on did not answer".to_string()
        }
    })?;
    let status = res.status();
    let v: Value = res.json().await.map_err(|_| format!("the observability add-on answered {status} without JSON"))?;
    Ok(v)
}

/// Runs the futures together and keeps their order.
async fn join_all<F: std::future::Future>(fs: impl IntoIterator<Item = F>) -> Vec<F::Output>
where
    F: Send + 'static,
    F::Output: Send + 'static,
{
    let handles: Vec<_> = fs.into_iter().map(tokio::spawn).collect();
    let mut out = Vec::with_capacity(handles.len());
    for h in handles {
        if let Ok(v) = h.await {
            out.push(v);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg() -> WsConfig {
        WsConfig {
            release_namespace: "ai".into(),
            kubeflow_url: String::new(),
            notebooks_url: String::new(),
            litellm_namespace: "ai-litellm".into(),
            observability_namespace: "ai-observability".into(),
            gateway_principal: String::new(),
            reconcile_seconds: 30,
        }
    }

    #[test]
    fn queries_name_only_this_app() {
        let q: std::collections::HashMap<_, _> = metric_queries(&cfg(), "ai-apps-data", "hello").into_iter().collect();
        assert_eq!(q["requests"], "sum(rate(envoy_cluster_upstream_rq_total{namespace=\"ai\",envoy_cluster_name=\"service-hello\"}[1m]))");
        assert!(q["errors"].contains("envoy_response_code_class=\"5\""));
        assert!(q["latencyP95"].starts_with("histogram_quantile(0.95, sum by (le) (rate(envoy_cluster_upstream_rq_time_bucket{namespace=\"ai\",envoy_cluster_name=\"service-hello\"}"));
        // Pods of this app only: hello-<replicaset>-<id>, not hello-world-<…>.
        assert!(q["cpu"].contains("namespace=\"ai-apps-data\",container=\"app\",pod=~\"hello-[a-z0-9]+-[a-z0-9]+\""));
        assert!(q["memory"].starts_with("sum(container_memory_working_set_bytes{namespace=\"ai-apps-data\""));
        assert_eq!(q["replicas"], "sum(kube_deployment_status_replicas_available{namespace=\"ai-apps-data\",deployment=\"hello\"})");
        assert_eq!(q.len(), 6);
        assert_eq!(logs_query("ai-apps-data", "hello"), "{namespace=\"ai-apps-data\",app=\"hello\"}");
        assert_eq!(loki_url(&cfg()), "http://catalyx-loki.ai-observability.svc:3100");
    }

    #[test]
    fn prometheus_points() {
        let a = json!({ "status": "success", "data": { "resultType": "matrix", "result": [ { "metric": {}, "values": [[1700000000, "1.5"], [1700000060, "NaN"], [1700000120, "2"]] } ] } });
        assert_eq!(points(&a), vec![[1700000000.0, 1.5], [1700000120.0, 2.0]]);
        assert!(points(&json!({ "status": "success", "data": { "result": [] } })).is_empty(), "no series: no points");
    }

    #[test]
    fn loki_lines_newest_first() {
        let a = json!({ "status": "success", "data": { "resultType": "streams", "result": [
            { "stream": { "namespace": "n", "app": "hello", "pod": "hello-a-1" }, "values": [["1700000000000000002", "two"], ["1700000000000000000", "zero"]] },
            { "stream": { "namespace": "n", "app": "hello", "pod": "hello-b-2" }, "values": [["1700000000000000001", "one"]] }
        ] } });
        let l = log_lines(&a, 2);
        assert_eq!(l.len(), 2);
        assert_eq!(l[0], LogLine { at: "1700000000000000002".into(), pod: "hello-a-1".into(), line: "two".into() });
        assert_eq!((l[1].pod.as_str(), l[1].line.as_str()), ("hello-b-2", "one"));
        assert!(log_lines(&json!({}), 10).is_empty());
    }
}
