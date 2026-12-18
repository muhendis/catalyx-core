//! `GET /api/systems` (D71): the systems the platform runs on, and whether each one works.
//!
//! Developers get the state and one plain sentence per system; admins also get the public address and
//! the details (version, the address checked, counts, the error text). A check claims only what it
//! looked at: a system the API cannot reach in this install is `off` and says why, never `ok`.
//!
//! The checks run together, each within `CHECK_TIMEOUT`, and the whole answer is kept for `CACHE_FOR`:
//! a page that polls costs the systems one round of checks every 15 s, whoever asks. A failed check is
//! a state in the answer, never a failed request.

use std::{
    collections::HashMap,
    future::Future,
    sync::Arc,
    time::{Duration, Instant, SystemTime},
};

use serde::Serialize;
use serde_json::Value;
use tokio::sync::Mutex;

use crate::{
    APP_VERSION, AppState, GIT_COMMIT,
    config::Config,
    gateway::RegistryHealth,
    kube::{self, Kube},
};

const CHECK_TIMEOUT: Duration = Duration::from_secs(2);
const CACHE_FOR: Duration = Duration::from_secs(15);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SystemState {
    Ok,
    /// Part of this install, and the check failed.
    Down,
    /// Not part of this install, or the API cannot check it here; the summary says which.
    Off,
}

/// Every system, in the order of the answer: id, name, group, what it is for.
const CATALOG: [(&str, &str, &str, &str); 9] = [
    ("api", "Catalyx API", "core", "Checks every request's token and role"),
    ("keycloak", "Keycloak", "core", "Sign-in, users and roles"),
    ("gateway", "API gateway", "core", "One address for the published services"),
    ("database", "PostgreSQL", "core", "Keeps users, roles and the workspaces' plans"),
    ("kubernetes", "Kubernetes", "addon", "Runs the workspaces and their notebooks"),
    ("kubeflow", "Kubeflow", "addon", "Notebooks in personal and team workspaces"),
    ("models", "Model serving", "addon", "Models served with KServe"),
    ("litellm", "LiteLLM", "addon", "One address and one key for every model"),
    ("observability", "Observability", "addon", "Metrics, logs, dashboards and alerts"),
];

#[derive(Clone, Debug, Serialize)]
pub struct System {
    pub id: &'static str,
    pub name: &'static str,
    pub group: &'static str,
    pub purpose: &'static str,
    pub state: SystemState,
    pub summary: String,
    pub latency_ms: Option<u64>,
    pub url: Option<String>,
    pub details: Vec<(String, String)>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Report {
    pub checked_at: String,
    pub systems: Vec<System>,
}

impl Report {
    /// What this caller may see: only an admin gets the addresses and the details.
    pub fn for_caller(&self, admin: bool) -> Report {
        let mut out = self.clone();
        if !admin {
            for s in &mut out.systems {
                s.url = None;
                s.details.clear();
            }
        }
        out
    }
}

/// The result of one check. `summary` is for everyone (no addresses, no error text); `error` and
/// `details` are for admins.
#[derive(Clone, Debug, PartialEq)]
struct Check {
    state: SystemState,
    summary: String,
    latency_ms: Option<u64>,
    url: Option<String>,
    details: Vec<(String, String)>,
    error: Option<String>,
}

impl Check {
    fn new(state: SystemState, summary: &str) -> Self {
        Self { state, summary: summary.to_string(), latency_ms: None, url: None, details: Vec::new(), error: None }
    }
    fn ok(summary: &str) -> Self {
        Self::new(SystemState::Ok, summary)
    }
    fn off(summary: &str) -> Self {
        Self::new(SystemState::Off, summary)
    }
    fn down(summary: &str, error: impl Into<String>) -> Self {
        Self { error: Some(error.into()), ..Self::new(SystemState::Down, summary) }
    }
    fn detail(mut self, label: &str, value: impl Into<String>) -> Self {
        self.details.push((label.to_string(), value.into()));
        self
    }
    fn url(mut self, url: Option<String>) -> Self {
        self.url = url;
        self
    }
    fn took(mut self, ms: u64) -> Self {
        self.latency_ms = Some(ms);
        self
    }
}

/// The answer's systems from the checks by id: always every system of the catalog, in its order.
fn assemble(mut checks: HashMap<&'static str, Check>) -> Vec<System> {
    CATALOG
        .iter()
        .map(|&(id, name, group, purpose)| {
            let c = checks.remove(id).unwrap_or_else(|| Check::off("Not checked"));
            let mut details = c.details;
            if let Some(e) = c.error {
                details.push(("Error".to_string(), e));
            }
            System { id, name, group, purpose, state: c.state, summary: c.summary, latency_ms: c.latency_ms, url: c.url, details }
        })
        .collect()
}

/// Runs a check within the time limit; answers its result and how long it took.
async fn timed<T>(check: impl Future<Output = Result<T, String>>) -> (Result<T, String>, u64) {
    let started = Instant::now();
    let result = match tokio::time::timeout(CHECK_TIMEOUT, check).await {
        Ok(r) => r,
        Err(_) => Err(format!("no answer within {} s", CHECK_TIMEOUT.as_secs())),
    };
    (result, started.elapsed().as_millis() as u64)
}

/// A request error with its causes and without the URL (the details name the address checked).
fn http_error(e: reqwest::Error) -> String {
    let e = e.without_url();
    let mut text = e.to_string();
    let mut source = std::error::Error::source(&e);
    while let Some(s) = source {
        text.push_str(&format!(": {s}"));
        source = s.source();
    }
    text
}

fn plural(n: usize, one: &str) -> String {
    if n == 1 { format!("1 {one}") } else { format!("{n} {one}s") }
}

// ---------------------------------------------------------------- the checks' answers, as states

fn api_check(config: &Config) -> Check {
    let mut c = Check::ok("Answers")
        .url(config.app_url.clone())
        .detail("Version", APP_VERSION)
        .detail("Commit", GIT_COMMIT)
        .detail("Environment", config.environment.clone());
    if let Some(ns) = &config.namespace {
        c = c.detail("Namespace", ns.clone());
    }
    c
}

/// Keycloak, by the signing keys the API keeps loaded from it (refreshed every 5 minutes, every 5 s
/// while that fails).
fn keycloak_check(config: &Config, health: &crate::jwks::Health) -> Check {
    let c = if health.ok() {
        Check::ok(&format!("{} loaded", plural(health.key_count, "signing key")))
    } else {
        Check::down(
            "Its signing keys could not be loaded",
            health.last_error.clone().unwrap_or_else(|| "no keys loaded yet".into()),
        )
    };
    // https://<identity>/realms/<realm> → https://<identity>/admin/<realm>/console/
    let console = config
        .issuer
        .trim_end_matches('/')
        .strip_suffix(&format!("/realms/{}", config.realm))
        .map(|base| format!("{base}/admin/{}/console/", config.realm));
    c.url(console)
        .detail("Realm", config.realm.clone())
        .detail("Issuer", config.issuer.clone())
        .detail("Keys read from", config.jwks_url.clone())
        .detail("Signing keys", health.key_count.to_string())
}

/// The gateway: the API's list of services (from Keycloak) and Envoy's own answer on its up route,
/// which Envoy has only once it took its routes from the API. `envoy` is None when the address of
/// the gateway is not known (no POD_NAMESPACE).
fn gateway_check(enabled: bool, registry: &RegistryHealth, envoy: Option<(Result<(), String>, u64)>, address: Option<&str>) -> Check {
    if !enabled {
        return Check::off("Not part of this install");
    }
    let mut c = match &envoy {
        Some((Err(e), _)) => Check::down("Does not answer", e.clone()),
        _ if !registry.loaded => Check::down(
            "Its list of services is not loaded from Keycloak yet",
            registry.error.clone().unwrap_or_else(|| "not loaded yet".into()),
        ),
        Some((Ok(()), _)) => Check::ok(&format!("Answers, {} published", plural(registry.published, "service"))),
        None => Check::ok(&format!("{} published; the gateway itself was not asked", plural(registry.published, "service"))),
    };
    if let Some((_, ms)) = envoy {
        c = c.took(ms);
    }
    if let Some(a) = address {
        c = c.detail("Checked", format!("GET {a} (Envoy's up route)"));
    }
    c = c.detail("Published", registry.published.to_string()).detail("Waiting for approval", registry.waiting.to_string());
    match (&c.state, &registry.error) {
        // The list in use is the last good one; say that its last refresh failed.
        (SystemState::Ok, Some(e)) => c.detail("Last refresh from Keycloak", e.clone()),
        _ => c,
    }
}

/// What Kubernetes said when asked for the notebooks (the one thing the API's account may read).
#[derive(Debug, Clone, PartialEq)]
enum KubeAnswer {
    /// It listed them: so many exist.
    Notebooks(u64),
    /// It answered that it has no such kind: Kubeflow's Notebook is not installed.
    NoSuchKind,
    /// It answered and refused the API's account.
    Refused(String),
    /// No answer.
    Unreachable(String),
}

const KUBE_CHECKED: &str = "GET /apis/kubeflow.org/v1/notebooks as ServiceAccount catalyx-api";

fn kubernetes_check(workspaces: bool, answer: Option<&(KubeAnswer, u64)>, version: Option<&str>) -> Check {
    if !workspaces {
        return Check::off("Not checked in this install: the API talks to Kubernetes only with workspaces on");
    }
    let Some((answer, ms)) = answer else { return Check::off("Not checked") };
    let mut c = match answer {
        KubeAnswer::Notebooks(_) | KubeAnswer::NoSuchKind => Check::ok("Answers"),
        KubeAnswer::Refused(e) => Check::down("Answers, but refuses the API's account", e.clone()),
        KubeAnswer::Unreachable(e) => Check::down("Does not answer", e.clone()),
    }
    .took(*ms);
    if let Some(v) = version {
        c = c.detail("Version", v);
    }
    c.detail("Checked", KUBE_CHECKED)
}

/// Kubeflow, as far as the API sees it: Kubernetes serves its Notebook kind. Kubeflow's own pods admit
/// only their namespace, so nothing of ours asks them directly; the summary says what was checked.
fn kubeflow_check(url: Option<&str>, workspaces: bool, answer: Option<&(KubeAnswer, u64)>) -> Check {
    let Some(url) = url else { return Check::off("Not part of this install") };
    let c = match answer {
        _ if !workspaces => Check::off("Not checked in this install: the API sees Kubeflow only with workspaces on"),
        None => Check::off("Not checked"),
        Some((answer, ms)) => match answer {
            KubeAnswer::Notebooks(n) => Check::ok("Kubernetes serves its notebooks").detail("Notebooks", n.to_string()),
            KubeAnswer::NoSuchKind => Check::down("Its notebooks are not installed in Kubernetes", "the kind Notebook (kubeflow.org/v1) does not exist"),
            KubeAnswer::Refused(e) => Check::down("Could not be checked: Kubernetes refuses the API's account", e.clone()),
            KubeAnswer::Unreachable(e) => Check::down("Could not be checked: Kubernetes does not answer", e.clone()),
        }
        .took(*ms)
        .detail("Checked", format!("{KUBE_CHECKED}; Kubeflow's own pods admit only their namespace, so they are not asked")),
    };
    c.url(Some(url.to_string()))
}

/// Models: no check. The API's account has no right on KServe's objects (catalyx-workspaces.yaml), and
/// the models answer LiteLLM only (D56).
fn models_check(namespace: Option<&str>) -> Check {
    let mut c = Check::off("Not checked yet: the API may not read the models");
    if let Some(ns) = namespace {
        c = c.detail("Namespace", format!("{ns}-models"));
    }
    c.detail("Why", "ServiceAccount catalyx-api has no right on KServe's InferenceServices, and the models admit LiteLLM only")
}

/// An add-on with a public address (`hosts.*`), asked on its in-cluster health address.
fn addon_check(public: Option<String>, address: Option<&str>, result: Option<(Result<Vec<(String, String)>, String>, u64)>, ok: &str) -> Check {
    if public.is_none() {
        return Check::off("Not part of this install");
    }
    let mut c = match result {
        None => Check::off("Not checked: the API does not know its own namespace"),
        Some((Ok(details), ms)) => Check { details, ..Check::ok(ok) }.took(ms),
        Some((Err(e), ms)) => Check::down("Does not answer", e).took(ms),
    };
    if let Some(a) = address {
        c = c.detail("Checked", format!("GET {a}"));
    }
    c.url(public)
}

// ---------------------------------------------------------------- the checks themselves

struct Cache {
    fresh: Option<(Instant, Arc<Report>)>,
    /// Each system's state at the last round, to log a change once and not on every poll.
    states: HashMap<&'static str, SystemState>,
}

pub struct Systems {
    http: reqwest::Client,
    /// Kubernetes, as the API's own account; only with workspaces (the pod has a token only then).
    kube: Option<Result<Kube, String>>,
    workspaces: bool,
    cache: Mutex<Cache>,
}

impl Systems {
    pub fn new(workspaces: bool) -> Arc<Self> {
        let http = reqwest::Client::builder()
            .timeout(CHECK_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("reqwest client");
        let kube = workspaces.then(|| Kube::in_cluster().map_err(|e| format!("{e:#}")));
        Arc::new(Self { http, kube, workspaces, cache: Mutex::new(Cache { fresh: None, states: HashMap::new() }) })
    }

    /// The last round of checks, or a new one when it is older than `CACHE_FOR`. Callers that arrive
    /// during a round wait for it instead of starting their own.
    pub async fn report(&self, app: &AppState) -> Arc<Report> {
        let mut cache = self.cache.lock().await;
        if let Some((at, report)) = &cache.fresh {
            if at.elapsed() < CACHE_FOR {
                return report.clone();
            }
        }
        let report = Arc::new(Report {
            checked_at: humantime::format_rfc3339_seconds(SystemTime::now()).to_string(),
            systems: self.check(app).await,
        });
        for s in &report.systems {
            let before = cache.states.insert(s.id, s.state);
            if before == Some(s.state) {
                continue;
            }
            let error = s.details.iter().find(|(k, _)| k == "Error").map(|(_, v)| v.as_str()).unwrap_or("");
            match (s.state, before) {
                (SystemState::Down, _) => tracing::warn!(system = s.id, summary = %s.summary, error, "system check failed"),
                (_, Some(SystemState::Down)) => tracing::info!(system = s.id, summary = %s.summary, "system check passes again"),
                _ => {}
            }
        }
        cache.fresh = Some((Instant::now(), report.clone()));
        report
    }

    async fn check(&self, app: &AppState) -> Vec<System> {
        let config = &app.config;
        let ns = config.namespace.as_deref();
        // In-cluster addresses, plain http; every name follows the Catalyx namespace (D69).
        let gateway_at = ns.filter(|_| config.gateway_enabled).map(|ns| format!("http://catalyx-gateway.{ns}.svc:8080/gateway/"));
        let litellm_at = ns.filter(|_| config.litellm_url.is_some()).map(|ns| format!("http://catalyx-litellm.{ns}-litellm.svc:4000/health/liveliness"));
        let grafana_at = ns.filter(|_| config.grafana_url.is_some()).map(|ns| format!("http://catalyx-grafana.{ns}-observability.svc:3000/api/health"));

        let (jwks, registry, envoy, database, kube, litellm, grafana) = tokio::join!(
            app.jwks.health(),
            app.gateway.health(),
            async {
                match &gateway_at {
                    Some(url) => Some(timed(self.envoy(url)).await),
                    None => None,
                }
            },
            self.database(app),
            self.kubernetes(),
            async {
                match &litellm_at {
                    Some(url) => Some(timed(self.litellm(url)).await),
                    None => None,
                }
            },
            async {
                match &grafana_at {
                    Some(url) => Some(timed(self.grafana(url)).await),
                    None => None,
                }
            },
        );
        let (kube_answer, kube_version) = kube;

        let grafana = addon_check(config.grafana_url.clone(), grafana_at.as_deref(), grafana, "Grafana answers")
            .detail("Stands for", "Grafana answers for the stack: Prometheus, Loki and Alertmanager admit only their own namespace, so they are not asked");
        let mut checks = HashMap::new();
        checks.insert("api", api_check(config));
        checks.insert("keycloak", keycloak_check(config, &jwks));
        checks.insert("gateway", gateway_check(config.gateway_enabled, &registry, envoy, gateway_at.as_deref()));
        checks.insert("database", database);
        checks.insert("kubernetes", kubernetes_check(self.workspaces, kube_answer.as_ref(), kube_version.as_deref()));
        checks.insert("kubeflow", kubeflow_check(config.kubeflow_url.as_deref(), self.workspaces, kube_answer.as_ref()));
        checks.insert("models", models_check(ns));
        checks.insert(
            "litellm",
            addon_check(config.litellm_url.as_ref().map(|u| format!("{u}/ui/")), litellm_at.as_deref(), litellm, "Answers"),
        );
        checks.insert("observability", grafana);
        assemble(checks)
    }

    /// Envoy's up route: `{"status":"ok","source":"catalyx-gateway"}`, a route the API gave it.
    async fn envoy(&self, url: &str) -> Result<(), String> {
        let res = self.http.get(url).send().await.map_err(http_error)?;
        let status = res.status();
        let body = res.text().await.map_err(http_error)?;
        if status.is_success() && body.contains("catalyx-gateway") {
            Ok(())
        } else {
            Err(format!("HTTP {} from the gateway's up route", status.as_u16()))
        }
    }

    /// PostgreSQL, through the workspaces' connection: the only one the API has. Without workspaces
    /// the API has no database settings, no credentials, and PostgreSQL's NetworkPolicy does not
    /// admit it, so there is nothing honest to check.
    async fn database(&self, app: &AppState) -> Check {
        if !self.workspaces {
            return Check::off("Not checked in this install: the API has a database connection only with workspaces on");
        }
        let c = match app.workspaces() {
            Ok(ws) => {
                let (result, ms) = timed(async { if ws.db.ping().await { Ok(()) } else { Err("SELECT 1 failed".to_string()) } }).await;
                match result {
                    Ok(()) => Check::ok("Answers queries"),
                    Err(e) => Check::down("Does not answer queries", e),
                }
                .took(ms)
            }
            Err(_) => Check::down("The API is not connected to it yet", "the workspaces' database connection is not up yet (the API's log says why)"),
        };
        let env = |k: &str| std::env::var(k).unwrap_or_default();
        c.detail("Address", format!("{}:{}", env("CATALYX_DB_HOST"), env("CATALYX_DB_PORT")))
            .detail("Database", env("CATALYX_DB_NAME"))
            .detail("Checked", "SELECT 1 on the API's connection (the workspaces' database)")
    }

    /// One list of at most one notebook (the right the API's account has cluster-wide), and the
    /// version, which every account may read; the version is only a detail and may be missing.
    async fn kubernetes(&self) -> (Option<(KubeAnswer, u64)>, Option<String>) {
        let kube = match &self.kube {
            None => return (None, None),
            Some(Err(e)) => return (Some((KubeAnswer::Unreachable(e.clone()), 0)), None),
            Some(Ok(k)) => k,
        };
        let notebooks = async {
            let started = Instant::now();
            let path = format!("{}?limit=1", kube::paths::all_notebooks());
            let answer = match tokio::time::timeout(CHECK_TIMEOUT, kube.get(&path)).await {
                Err(_) => KubeAnswer::Unreachable(format!("no answer within {} s", CHECK_TIMEOUT.as_secs())),
                Ok(Ok(Some(list))) => KubeAnswer::Notebooks(
                    list["items"].as_array().map_or(0, |a| a.len() as u64) + list["metadata"]["remainingItemCount"].as_u64().unwrap_or(0),
                ),
                Ok(Ok(None)) => KubeAnswer::NoSuchKind,
                Ok(Err(e)) => match kube::kube_error(&e) {
                    Some(refusal) => KubeAnswer::Refused(refusal.to_string()),
                    None => KubeAnswer::Unreachable(format!("{:#}", e.root_cause())),
                },
            };
            (answer, started.elapsed().as_millis() as u64)
        };
        let version = async {
            match tokio::time::timeout(CHECK_TIMEOUT, kube.get("/version")).await {
                Ok(Ok(Some(v))) => v["gitVersion"].as_str().map(str::to_string),
                _ => None,
            }
        };
        let (answer, version) = tokio::join!(notebooks, version);
        (Some(answer), version)
    }

    async fn litellm(&self, url: &str) -> Result<Vec<(String, String)>, String> {
        let res = self.http.get(url).send().await.map_err(http_error)?;
        if res.status().is_success() { Ok(Vec::new()) } else { Err(format!("HTTP {}", res.status().as_u16())) }
    }

    /// Grafana's health: `{"database":"ok","version":"…"}`.
    async fn grafana(&self, url: &str) -> Result<Vec<(String, String)>, String> {
        let res = self.http.get(url).send().await.map_err(http_error)?;
        if !res.status().is_success() {
            return Err(format!("HTTP {}", res.status().as_u16()));
        }
        let body: Value = res.json().await.map_err(http_error)?;
        match body["database"].as_str() {
            Some("ok") => Ok(body["version"].as_str().map(|v| ("Grafana version".to_string(), v.to_string())).into_iter().collect()),
            other => Err(format!("Grafana reports its database as {}", other.unwrap_or("unknown"))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> Config {
        Config {
            issuer: "https://id.example.com/realms/catalyx".into(),
            audience: "catalyx-api".into(),
            jwks_url: "http://catalyx-keycloak.ns.svc.cluster.local:8080/realms/catalyx/protocol/openid-connect/certs".into(),
            role_client: "catalyx-api".into(),
            environment: "test".into(),
            leeway: Duration::from_secs(5),
            listen: "0.0.0.0:8080".parse().unwrap(),
            health_listen: "0.0.0.0:8081".parse().unwrap(),
            xds_listen: "0.0.0.0:8082".parse().unwrap(),
            keycloak_url: "http://catalyx-keycloak:8080".into(),
            realm: "catalyx".into(),
            client_secret: None,
            gateway_static: "[]".into(),
            app_url: Some("https://catalyx.example.com".into()),
            namespace: Some("ns".into()),
            gateway_enabled: true,
            kubeflow_url: None,
            litellm_url: None,
            grafana_url: None,
        }
    }

    fn registry(loaded: bool, error: Option<&str>) -> RegistryHealth {
        RegistryHealth { loaded, published: 2, waiting: 1, error: error.map(str::to_string) }
    }

    #[test]
    fn every_system_in_the_fixed_order() {
        // Whatever the checks gave, and even when one is missing.
        let mut checks = HashMap::new();
        checks.insert("litellm", Check::ok("Answers"));
        checks.insert("api", Check::down("x", "boom"));
        let systems = assemble(checks);
        let ids: Vec<&str> = systems.iter().map(|s| s.id).collect();
        assert_eq!(ids, ["api", "keycloak", "gateway", "database", "kubernetes", "kubeflow", "models", "litellm", "observability"]);
        let groups: Vec<&str> = systems.iter().map(|s| s.group).collect();
        assert_eq!(groups, ["core", "core", "core", "core", "addon", "addon", "addon", "addon", "addon"]);
        assert_eq!(systems[1].state, SystemState::Off);
        // A failed check's error is a detail, never part of the summary.
        assert_eq!(systems[0].details, [("Error".to_string(), "boom".to_string())]);
        assert_eq!(systems[0].summary, "x");
    }

    #[test]
    fn the_answer_has_the_agreed_shape() {
        let mut checks = HashMap::new();
        checks.insert("keycloak", Check::ok("2 signing keys loaded").took(12).url(Some("https://id.example.com/".into())).detail("Realm", "catalyx"));
        let report = Report { checked_at: "2026-12-18T10:00:00Z".into(), systems: assemble(checks) };
        let json = serde_json::to_value(&report).unwrap();
        assert_eq!(
            json["systems"][1],
            serde_json::json!({
                "id": "keycloak", "name": "Keycloak", "group": "core", "purpose": "Sign-in, users and roles",
                "state": "ok", "summary": "2 signing keys loaded", "latency_ms": 12,
                "url": "https://id.example.com/", "details": [["Realm", "catalyx"]],
            })
        );
        assert_eq!(json["checked_at"], "2026-12-18T10:00:00Z");
        assert_eq!(json["systems"][6]["state"], "off");
        assert_eq!(json["systems"][6]["latency_ms"], Value::Null);
        assert_eq!(serde_json::to_value(SystemState::Down).unwrap(), "down");
    }

    #[test]
    fn a_developer_gets_no_address_and_no_details() {
        let mut checks = HashMap::new();
        checks.insert("api", api_check(&config()));
        checks.insert("litellm", Check::down("Does not answer", "connection refused").url(Some("https://l.example.com/ui/".into())));
        let report = Report { checked_at: "t".into(), systems: assemble(checks) };

        let admin = report.for_caller(true);
        assert_eq!(admin.systems[0].url.as_deref(), Some("https://catalyx.example.com"));
        assert!(admin.systems[0].details.iter().any(|(k, _)| k == "Commit"));
        assert!(admin.systems[7].details.iter().any(|(k, v)| k == "Error" && v == "connection refused"));

        let dev = report.for_caller(false);
        assert_eq!(dev.systems.len(), 9);
        for s in &dev.systems {
            assert!(s.url.is_none() && s.details.is_empty(), "{} leaks to a developer", s.id);
        }
        // The state and the sentence stay, and the sentence carries no error text.
        assert_eq!((dev.systems[7].state, dev.systems[7].summary.as_str()), (SystemState::Down, "Does not answer"));
        assert!(!serde_json::to_string(&dev).unwrap().contains("connection refused"));
    }

    #[test]
    fn keycloak_by_its_keys() {
        let ok = keycloak_check(&config(), &crate::jwks::Health { key_count: 2, last_error: None });
        assert_eq!((ok.state, ok.summary.as_str()), (SystemState::Ok, "2 signing keys loaded"));
        assert_eq!(ok.url.as_deref(), Some("https://id.example.com/admin/catalyx/console/"));
        let one = keycloak_check(&config(), &crate::jwks::Health { key_count: 1, last_error: None });
        assert_eq!(one.summary, "1 signing key loaded");
        let none = keycloak_check(&config(), &crate::jwks::Health { key_count: 0, last_error: None });
        assert_eq!(none.state, SystemState::Down);
        let failed = keycloak_check(&config(), &crate::jwks::Health { key_count: 2, last_error: Some("timeout".into()) });
        assert_eq!((failed.state, failed.error.as_deref()), (SystemState::Down, Some("timeout")));
        assert!(!failed.summary.contains("timeout"));
    }

    #[test]
    fn gateway_states() {
        let at = Some("http://catalyx-gateway.ns.svc:8080/gateway/");
        assert_eq!(gateway_check(false, &registry(true, None), None, None).state, SystemState::Off);
        let ok = gateway_check(true, &registry(true, None), Some((Ok(()), 3)), at);
        assert_eq!((ok.state, ok.summary.as_str(), ok.latency_ms), (SystemState::Ok, "Answers, 2 services published", Some(3)));
        // Envoy does not answer: down, whatever the list says.
        let down = gateway_check(true, &registry(true, None), Some((Err("connection refused".into()), 5)), at);
        assert_eq!((down.state, down.summary.as_str()), (SystemState::Down, "Does not answer"));
        // The list was never loaded from Keycloak: no routes to give.
        assert_eq!(gateway_check(true, &registry(false, Some("Keycloak 503")), Some((Ok(()), 3)), at).state, SystemState::Down);
        // A failed refresh keeps the last list: still ok, with the error as a detail.
        let stale = gateway_check(true, &registry(true, Some("Keycloak 503")), Some((Ok(()), 3)), at);
        assert_eq!(stale.state, SystemState::Ok);
        assert!(stale.details.iter().any(|(_, v)| v == "Keycloak 503"));
        // Without the gateway's address only the list is known, and the summary says so.
        let unasked = gateway_check(true, &registry(true, None), None, None);
        assert!(unasked.state == SystemState::Ok && unasked.summary.contains("not asked"));
    }

    #[test]
    fn kubernetes_and_kubeflow_from_one_answer() {
        let url = Some("https://kubeflow.example.com");
        let both = |a: KubeAnswer| {
            let a = Some((a, 7));
            (kubernetes_check(true, a.as_ref(), Some("v1.31.0")).state, kubeflow_check(url, true, a.as_ref()).state)
        };
        assert_eq!(both(KubeAnswer::Notebooks(4)), (SystemState::Ok, SystemState::Ok));
        // Kubernetes answers, Kubeflow's kind is not there.
        assert_eq!(both(KubeAnswer::NoSuchKind), (SystemState::Ok, SystemState::Down));
        assert_eq!(both(KubeAnswer::Refused("Kubernetes 403 Forbidden: no".into())), (SystemState::Down, SystemState::Down));
        assert_eq!(both(KubeAnswer::Unreachable("timeout".into())), (SystemState::Down, SystemState::Down));

        // Without workspaces the API has no account in Kubernetes: nothing is claimed.
        assert_eq!(kubernetes_check(false, None, None).state, SystemState::Off);
        let unchecked = kubeflow_check(url, false, None);
        assert_eq!((unchecked.state, unchecked.url.as_deref()), (SystemState::Off, url));
        // Not installed at all.
        let absent = kubeflow_check(None, true, Some(&(KubeAnswer::Notebooks(4), 7)));
        assert_eq!((absent.state, absent.summary.as_str()), (SystemState::Off, "Not part of this install"));

        // An ok says what was checked.
        let ok = kubeflow_check(url, true, Some(&(KubeAnswer::Notebooks(4), 7)));
        assert_eq!(ok.summary, "Kubernetes serves its notebooks");
        assert!(ok.details.contains(&("Notebooks".to_string(), "4".to_string())));
        assert!(ok.details.iter().any(|(k, v)| k == "Checked" && v.contains("/apis/kubeflow.org/v1/notebooks")));
    }

    #[test]
    fn addons_by_their_address() {
        let public = Some("https://litellm.example.com/ui/".to_string());
        let at = Some("http://catalyx-litellm.ns-litellm.svc:4000/health/liveliness");
        assert_eq!(addon_check(None, None, None, "Answers").state, SystemState::Off);
        let ok = addon_check(public.clone(), at, Some((Ok(vec![]), 9)), "Answers");
        assert_eq!((ok.state, ok.latency_ms, ok.url.clone()), (SystemState::Ok, Some(9), public.clone()));
        let down = addon_check(public.clone(), at, Some((Err("HTTP 503".into()), 2000)), "Answers");
        assert_eq!((down.state, down.summary.as_str(), down.error.as_deref()), (SystemState::Down, "Does not answer", Some("HTTP 503")));
        assert!(down.details.iter().any(|(_, v)| v.contains("catalyx-litellm.ns-litellm.svc:4000")));
        // Configured, but the API cannot name the add-on's namespace: not a failure of the add-on.
        assert_eq!(addon_check(public, None, None, "Answers").state, SystemState::Off);
        assert_eq!(models_check(Some("ns")).state, SystemState::Off);
        assert!(models_check(Some("ns")).details.contains(&("Namespace".to_string(), "ns-models".to_string())));
    }

    #[tokio::test]
    async fn a_slow_check_is_cut_off() {
        let (result, ms) = timed(async {
            tokio::time::sleep(Duration::from_secs(30)).await;
            Ok(())
        })
        .await;
        assert_eq!(result, Err("no answer within 2 s".to_string()));
        assert!((2000..5000).contains(&ms), "{ms} ms");
    }
}
