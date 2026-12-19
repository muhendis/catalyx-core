//! App hosting (D75 to D78, docs/hosting.md): a team's apps as standard Kubernetes objects in the team's
//! apps namespace `<ns>-apps-<team>`, published through the Envoy gateway.
//!
//! - The API (`api`) answers people: it keeps every version of an app's spec (a revision) in the database
//!   `catalyx` (`store`) and writes the app's objects (`objects`) with its rights in apps namespaces only.
//! - The workspaces' reconciler makes each team's apps namespace (`reconcile`).
//! - Admission policies (`addons/kubeflow/overlay/catalyx-hosting.yaml`) hold what may run there, whatever
//!   made the request; the API checks the same rules first, to answer with a clear message.

pub mod api;
pub mod insight;
pub mod objects;
pub mod reconcile;
pub mod store;

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::{quantity, workspaces::Limits};

/// The field manager of every app object the API writes.
pub const MANAGER: &str = "catalyx-hosting";
/// Namespace label of an apps namespace (value: the team); the admission policies select it.
pub const APPS_LABEL: &str = "catalyx.io/apps";
/// Label on an app's objects and pods: the app's name.
pub const APP_LABEL: &str = "catalyx.io/app";
/// Pod template annotation: the revision the pods run.
pub const REVISION: &str = "catalyx.io/revision";
/// Namespace annotation: the image registries apps may use (comma-separated prefixes).
pub const REGISTRIES: &str = "catalyx.io/registries";
pub const PART_OF: &str = "catalyx-apps";

pub const MAX_REPLICAS: u32 = 20;
const MAX_ENV: usize = 50;

/// What hosting needs at run time (chart value `hosting`), read from the environment.
#[derive(Debug, Clone)]
pub struct HostingConfig {
    /// Image name prefixes apps may use; `{namespace}` stands for the apps namespace, e.g.
    /// `image-registry.openshift-image-registry.svc:5000/{namespace}/` (each team only its own images).
    pub registries: Vec<String>,
    /// KEDA (Red Hat's Custom Metrics Autoscaler, addons/keda) is on the cluster: apps may scale on
    /// requests (chart value `hosting.keda`, D89).
    pub keda: bool,
}

impl HostingConfig {
    /// None when hosting is off (CATALYX_HOSTING_ENABLED is not `true`).
    pub fn from_env() -> anyhow::Result<Option<Self>> {
        if std::env::var("CATALYX_HOSTING_ENABLED").ok().as_deref() != Some("true") {
            return Ok(None);
        }
        let registries = parse_registries(&std::env::var("CATALYX_HOSTING_REGISTRIES").unwrap_or_default())?;
        let keda = std::env::var("CATALYX_HOSTING_KEDA").ok().as_deref() == Some("true");
        Ok(Some(Self { registries, keda }))
    }

    /// The registry prefixes of one apps namespace.
    pub fn registries_for(&self, namespace: &str) -> Vec<String> {
        self.registries.iter().map(|r| r.replace("{namespace}", namespace)).collect()
    }
}

/// Comma-separated registry prefixes; each must end with `/`, so `quay.io/team` cannot match `quay.io/team-evil`.
pub fn parse_registries(s: &str) -> anyhow::Result<Vec<String>> {
    let list: Vec<String> = s.split(',').map(str::trim).filter(|r| !r.is_empty()).map(String::from).collect();
    if list.is_empty() {
        anyhow::bail!("CATALYX_HOSTING_REGISTRIES: at least one image registry is needed for hosting");
    }
    let bad_char = |c: char| c.is_whitespace() || c == ',' || c.is_control();
    if let Some(bad) = list.iter().find(|r| !r.ends_with('/') || r.len() < 3 || r.chars().any(bad_char) || r.starts_with("{namespace}")) {
        anyhow::bail!("CATALYX_HOSTING_REGISTRIES: {bad:?} must be a registry path ending with /");
    }
    Ok(list)
}

/// How an app is called through the gateway; fixed when the app is made.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Protocol {
    /// REST or any HTTP/1.1 API.
    Http,
    /// gRPC: HTTP/2 to the app (D79).
    Grpc,
    /// An MCP server (Streamable HTTP).
    Mcp,
    /// An A2A agent.
    A2a,
}

impl Protocol {
    pub fn as_str(self) -> &'static str {
        match self {
            Protocol::Http => "http",
            Protocol::Grpc => "grpc",
            Protocol::Mcp => "mcp",
            Protocol::A2a => "a2a",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "http" => Some(Protocol::Http),
            "grpc" => Some(Protocol::Grpc),
            "mcp" => Some(Protocol::Mcp),
            "a2a" => Some(Protocol::A2a),
            _ => None,
        }
    }
    /// The gateway's route timeout: streams (MCP, A2A, gRPC) stay open longer than a request.
    pub fn timeout_seconds(self) -> u32 {
        match self {
            Protocol::Http => 30,
            _ => 300,
        }
    }
}

fn default_port() -> u16 {
    8080
}
fn default_cpu() -> String {
    "250m".into()
}
fn default_memory() -> String {
    "256Mi".into()
}
fn one() -> u32 {
    1
}
fn default_target() -> Option<u32> {
    Some(70)
}
fn default_scale_down() -> u32 {
    300
}
fn default_rpm() -> u32 {
    600
}
/// The longest an autoscaler waits before it removes replicas.
pub const MAX_SCALE_DOWN: u32 = 3600;
/// The highest requests-a-second target per replica.
pub const MAX_TARGET_REQUESTS: u32 = 10_000;
/// The gateway's ceiling for one service's requests a minute.
pub const MAX_RPM: u32 = 100_000;

/// One version of an app: what its pods run. Kept whole in each revision.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Spec {
    pub image: String,
    /// The port the container listens on; the Service offers it on port 80.
    #[serde(default = "default_port")]
    pub port: u16,
    /// CPU request per replica.
    #[serde(default = "default_cpu")]
    pub cpu: String,
    /// CPU limit per replica; the request when not given.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cpu_limit: Option<String>,
    /// Memory per replica, request and limit.
    #[serde(default = "default_memory")]
    pub memory: String,
    /// NVIDIA GPUs per replica.
    #[serde(default)]
    pub gpu: u32,
    /// 0 stops the app (its objects stay).
    #[serde(default = "one")]
    pub min_replicas: u32,
    /// Above the minimum, an autoscaler adds replicas when CPU or memory use passes its target.
    #[serde(default = "one")]
    pub max_replicas: u32,
    /// The autoscaler's CPU target, percent of the request; null: not on CPU. Always written, since a
    /// missing value means 70 (the specs stored before memory targets).
    #[serde(default = "default_target")]
    pub target_cpu: Option<u32>,
    /// The autoscaler's memory target, percent of the request; none: not on memory.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_memory: Option<u32>,
    /// Requests a second per replica through the gateway, the autoscaler's third target (D89); none:
    /// not on requests. Needs KEDA (`HostingConfig::keda`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_requests: Option<u32>,
    /// Seconds the autoscaler waits, after the load drops, before it removes replicas.
    #[serde(default = "default_scale_down")]
    pub scale_down_seconds: u32,
    /// A path that answers 200 once the app is ready; without it, ready is the port accepting connections.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub health_path: Option<String>,
    /// The path of the app's Prometheus metrics, on `metrics_port`: a port of its own, never the public one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metrics_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metrics_port: Option<u16>,
    /// Requests a minute through the gateway, all callers together.
    #[serde(default = "default_rpm")]
    pub requests_per_minute: u32,
    /// Plain environment variables.
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    /// Names of secret values (set through the secrets endpoint), offered as environment variables.
    #[serde(default)]
    pub secret_env: Vec<String>,
}

impl Spec {
    pub fn cpu_limit(&self) -> &str {
        self.cpu_limit.as_deref().unwrap_or(&self.cpu)
    }

    /// An autoscaler runs: it may add replicas above a running minimum.
    pub fn autoscales(&self) -> bool {
        self.min_replicas >= 1 && self.max_replicas > self.min_replicas
    }

    /// KEDA scales it (a ScaledObject, D89): it autoscales and one target is requests.
    pub fn scales_on_requests(&self) -> bool {
        self.autoscales() && self.target_requests.is_some()
    }

    /// Checks the spec against the registries and the team's plan; the admission policies and the
    /// namespace quota hold the same lines in Kubernetes.
    pub fn validate(&self, registries: &[String], plan: &Limits) -> Result<(), String> {
        let img = &self.image;
        if img.is_empty() || img.len() > 512 || img.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return Err("image: a container image name, without spaces".into());
        }
        if !registries.iter().any(|r| img.starts_with(r.as_str()) && img.len() > r.len()) {
            return Err(format!("image: only from the allowed registries ({})", registries.join(", ")));
        }
        if let Some(problem) = image_version_problem(img) {
            return Err(format!("image: {problem}"));
        }
        if self.port == 0 {
            return Err("port: 1 to 65535".into());
        }
        let cpu = quantity::cpu_milli(&self.cpu).filter(|c| (10..=64_000).contains(c)).ok_or("cpu: 10m to 64")?;
        let cpu_limit = quantity::cpu_milli(self.cpu_limit()).ok_or("cpuLimit: a CPU quantity such as 500m or 2")?;
        if cpu_limit < cpu || cpu_limit > 64_000 {
            return Err("cpuLimit: at least the CPU request, at most 64".into());
        }
        let memory = quantity::bytes(&self.memory)
            .filter(|m| (64 << 20..=512u64 << 30).contains(m))
            .ok_or("memory: 64Mi to 512Gi")?;
        if self.gpu > 8 {
            return Err("gpu: 0 to 8".into());
        }
        if self.min_replicas > MAX_REPLICAS || self.max_replicas == 0 || self.max_replicas > MAX_REPLICAS {
            return Err(format!("replicas: minimum 0 to {MAX_REPLICAS}, maximum 1 to {MAX_REPLICAS}"));
        }
        if self.max_replicas < self.min_replicas {
            return Err("maxReplicas: at least minReplicas".into());
        }
        if self.target_cpu.is_some_and(|t| !(10..=95).contains(&t)) {
            return Err("targetCpu: 10 to 95 percent".into());
        }
        if self.target_memory.is_some_and(|t| !(10..=95).contains(&t)) {
            return Err("targetMemory: 10 to 95 percent".into());
        }
        if self.target_requests.is_some_and(|t| !(1..=MAX_TARGET_REQUESTS).contains(&t)) {
            return Err(format!("targetRequests: 1 to {MAX_TARGET_REQUESTS} requests a second per replica"));
        }
        if self.autoscales() && self.target_cpu.is_none() && self.target_memory.is_none() && self.target_requests.is_none() {
            return Err("targetCpu: an app that scales needs a CPU, memory or requests target".into());
        }
        if self.scale_down_seconds > MAX_SCALE_DOWN {
            return Err(format!("scaleDownSeconds: 0 to {MAX_SCALE_DOWN}"));
        }
        if self.requests_per_minute == 0 || self.requests_per_minute > MAX_RPM {
            return Err(format!("requestsPerMinute: 1 to {MAX_RPM}"));
        }
        for (field, p) in [("healthPath", &self.health_path), ("metricsPath", &self.metrics_path)] {
            if let Some(p) = p {
                if !is_url_path(p) {
                    return Err(format!("{field}: a path such as /healthz (letters, digits and / . _ - ~, at most 200)"));
                }
            }
        }
        match (&self.metrics_path, self.metrics_port) {
            (Some(_), None) => return Err("metricsPort: the port the metrics are on".into()),
            (None, Some(_)) => return Err("metricsPath: the path the metrics are on".into()),
            (Some(_), Some(p)) if p == 0 || p == self.port => {
                return Err("metricsPort: a port of its own, not the app's port, so the metrics are never public".into());
            }
            _ => {}
        }
        if self.env.len() > MAX_ENV || self.secret_env.len() > MAX_ENV {
            return Err(format!("env, secretEnv: at most {MAX_ENV} each"));
        }
        for (k, v) in &self.env {
            if !is_env_name(k) {
                return Err(format!("env: {k:?} is not a variable name (letters, digits, _; not starting with a digit)"));
            }
            if names_a_secret(k) {
                return Err(format!("env: {k} looks like a password or key; make it a secret value, which is never shown again"));
            }
            if v.len() > 4096 {
                return Err(format!("env: {k} is longer than 4096 characters; put large values in a secret or the image"));
            }
        }
        let mut seen = std::collections::BTreeSet::new();
        for k in &self.secret_env {
            if !is_env_name(k) {
                return Err(format!("secretEnv: {k:?} is not a variable name"));
            }
            if self.env.contains_key(k) || !seen.insert(k) {
                return Err(format!("secretEnv: {k} is set twice"));
            }
        }
        // One replica must fit the team's plan; the namespace quota holds the total.
        let plan_cpu = quantity::cpu_milli(&plan.total_cpu).unwrap_or(0);
        let plan_memory = quantity::bytes(&plan.total_memory).unwrap_or(0);
        if cpu > plan_cpu || memory > plan_memory || self.gpu > plan.total_gpu {
            return Err(format!(
                "one replica is larger than the team's plan ({} CPU, {} memory, {} GPUs)",
                plan.total_cpu, plan.total_memory, plan.total_gpu
            ));
        }
        Ok(())
    }
}

/// What is wrong with an image's version: it must name one fixed version, a tag other than `latest` or a
/// digest, so that what runs does not change by itself (D84). Only the last path segment is looked at; a
/// registry's port (`host:5000/…`) is not a tag.
pub fn image_version_problem(image: &str) -> Option<&'static str> {
    let last = image.rsplit('/').next().unwrap_or(image);
    if let Some((_, digest)) = last.split_once('@') {
        let ok = digest.strip_prefix("sha256:").is_some_and(|h| h.len() == 64 && h.chars().all(|c| c.is_ascii_hexdigit()));
        return (!ok).then_some("a digest is @sha256: and 64 hex digits");
    }
    match last.split_once(':') {
        None | Some((_, "")) => Some("give a version tag (such as :v3) or a digest; without one Kubernetes runs :latest"),
        Some((_, "latest")) => Some(":latest changes under the app; give a version tag (such as :v3) or a digest"),
        Some(_) => None,
    }
}

/// A plain variable's name that says it holds a password or key (D84): PASSWORD, PASSWD, SECRET or
/// CREDENTIALS anywhere, TOKEN, KEY or APIKEY at the end (`API_KEY`, `GITHUB_TOKEN`, but not `TOKEN_URL`
/// A URL path for a probe or metrics: starts with `/`, at most 200 characters, no query or spaces.
pub fn is_url_path(p: &str) -> bool {
    p.starts_with('/') && p.len() <= 200 && p.chars().all(|c| c.is_ascii_alphanumeric() || "/._-~".contains(c))
}

/// or `KEYCLOAK_URL`).
pub fn names_a_secret(name: &str) -> bool {
    let up = name.to_ascii_uppercase();
    let words: Vec<&str> = up.split('_').filter(|w| !w.is_empty()).collect();
    words.iter().any(|w| matches!(*w, "PASSWORD" | "PASSWD" | "SECRET" | "CREDENTIALS"))
        || words.last().is_some_and(|w| matches!(*w, "TOKEN" | "KEY" | "APIKEY"))
}

/// An environment variable name, as Kubernetes and shells accept it.
pub fn is_env_name(s: &str) -> bool {
    let mut c = s.chars();
    matches!(c.next(), Some(f) if f.is_ascii_alphabetic() || f == '_')
        && c.all(|x| x.is_ascii_alphanumeric() || x == '_')
        && s.len() <= 63
}

/// An app's name: also its Kubernetes names and its gateway path, so a DNS label that starts with a
/// letter, 2 to 30 characters, and not `catalyx-*`.
pub fn check_app_name(n: &str) -> Result<(), String> {
    let ok = (2..=30).contains(&n.len())
        && n.starts_with(|c: char| c.is_ascii_lowercase())
        && n.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !n.ends_with('-')
        && !n.contains("--");
    if !ok {
        return Err("name: 2 to 30 lowercase letters, digits and single dashes, starting with a letter".into());
    }
    if n.starts_with("catalyx") {
        return Err("name: catalyx* is kept for the platform".into());
    }
    Ok(())
}

/// The team's apps namespace from its workspace namespace: `<ns>-ws-<team>` → `<ns>-apps-<team>`.
pub fn apps_namespace(release_namespace: &str, workspace_namespace: &str) -> Option<String> {
    let team = workspace_namespace.strip_prefix(&format!("{release_namespace}-ws-"))?;
    (!team.is_empty()).then(|| format!("{release_namespace}-apps-{team}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspaces::tests_support as defaults;

    fn spec(image: &str) -> Spec {
        serde_json::from_value(serde_json::json!({ "image": image })).unwrap()
    }
    const REG: &str = "image-registry.openshift-image-registry.svc:5000/ai-platform-poc/";

    #[test]
    fn defaults_fill_a_small_spec() {
        let s = spec(&format!("{REG}hello:v1"));
        assert_eq!((s.port, s.cpu.as_str(), s.memory.as_str(), s.min_replicas, s.max_replicas), (8080, "250m", "256Mi", 1, 1));
        assert_eq!(s.cpu_limit(), "250m");
        assert!(s.validate(&[REG.into()], &defaults::team()).is_ok());
    }

    #[test]
    fn unknown_fields_are_refused() {
        assert!(serde_json::from_value::<Spec>(serde_json::json!({ "image": "x", "privileged": true })).is_err());
    }

    #[test]
    fn images_only_from_the_registries() {
        let plan = defaults::team();
        let regs = vec![REG.to_string(), "quay.io/catalyx/".to_string()];
        assert!(spec("quay.io/catalyx/app:v1").validate(&regs, &plan).is_ok());
        assert!(spec("quay.io/catalyx-evil/app:v1").validate(&regs, &plan).is_err());
        assert!(spec("docker.io/library/nginx").validate(&regs, &plan).is_err());
        assert!(spec("quay.io/catalyx/").validate(&regs, &plan).is_err());
        assert!(spec("quay.io/catalyx/a b").validate(&regs, &plan).is_err());
    }

    #[test]
    fn scaling_access_and_metrics() {
        let regs = [REG.to_string()];
        let plan = defaults::team();
        let ok = |v: serde_json::Value| {
            let mut v = v;
            v["image"] = format!("{REG}a:v1").into();
            serde_json::from_value::<Spec>(v).unwrap().validate(&regs, &plan)
        };
        // An older revision reads as before: CPU at 70%, 5 minutes, 600 requests a minute.
        let old: Spec = serde_json::from_value(serde_json::json!({ "image": format!("{REG}a:v1"), "targetCpu": 70 })).unwrap();
        assert_eq!((old.target_cpu, old.target_memory, old.scale_down_seconds, old.requests_per_minute), (Some(70), None, 300, 600));
        let s: Spec = serde_json::from_value(serde_json::json!({ "image": "x", "targetCpu": null })).unwrap();
        assert_eq!(s.target_cpu, None, "null is not on CPU");
        assert_eq!(serde_json::to_value(&s).unwrap()["targetCpu"], serde_json::Value::Null, "written, so it does not read back as 70");
        assert!(ok(serde_json::json!({ "minReplicas": 1, "maxReplicas": 4, "targetCpu": null, "targetMemory": 80 })).is_ok());
        assert!(ok(serde_json::json!({ "minReplicas": 1, "maxReplicas": 4, "targetCpu": null })).is_err(), "scales on nothing");
        assert!(ok(serde_json::json!({ "minReplicas": 2, "maxReplicas": 2, "targetCpu": null })).is_ok(), "fixed: no target needed");
        // Requests alone are a target (D89); the range is per replica, per second.
        let r: Spec = serde_json::from_value(serde_json::json!({ "image": format!("{REG}a:v1"), "minReplicas": 1, "maxReplicas": 4, "targetCpu": null, "targetRequests": 50 })).unwrap();
        assert!(r.validate(&regs, &plan).is_ok() && r.scales_on_requests());
        assert!(!old.scales_on_requests(), "a spec without it reads as before");
        assert!(serde_json::to_value(&old).unwrap().get("targetRequests").is_none(), "older revisions keep their shape");
        assert!(ok(serde_json::json!({ "minReplicas": 1, "maxReplicas": 4, "targetRequests": 0 })).is_err());
        assert!(ok(serde_json::json!({ "minReplicas": 1, "maxReplicas": 4, "targetRequests": 10001 })).is_err());
        let fixed: Spec = serde_json::from_value(serde_json::json!({ "image": "x", "minReplicas": 2, "maxReplicas": 2, "targetRequests": 50 })).unwrap();
        assert!(!fixed.scales_on_requests(), "a fixed count has no autoscaler");
        assert!(ok(serde_json::json!({ "scaleDownSeconds": 3601 })).is_err());
        assert!(ok(serde_json::json!({ "requestsPerMinute": 0 })).is_err());
        assert!(ok(serde_json::json!({ "requestsPerMinute": 100001 })).is_err());
        assert!(ok(serde_json::json!({ "healthPath": "/healthz" })).is_ok());
        for bad in ["healthz", "/a b", "/a?x=1", "/a#b"] {
            assert!(ok(serde_json::json!({ "healthPath": bad })).is_err(), "{bad}");
        }
        assert!(ok(serde_json::json!({ "metricsPath": "/metrics", "metricsPort": 9090 })).is_ok());
        assert!(ok(serde_json::json!({ "metricsPath": "/metrics", "metricsPort": 8080 })).is_err(), "never on the public port");
        assert!(ok(serde_json::json!({ "metricsPath": "/metrics" })).is_err());
        assert!(ok(serde_json::json!({ "metricsPort": 9090 })).is_err());
    }

    #[test]
    fn images_name_one_version() {
        let plan = defaults::team();
        let regs = [REG.to_string()];
        let d = "a".repeat(64);
        for ok in [format!("{REG}app:v3"), format!("{REG}app:2.1.0"), format!("{REG}app@sha256:{d}"), format!("{REG}app:v3@sha256:{d}")] {
            assert!(spec(&ok).validate(&regs, &plan).is_ok(), "{ok}");
        }
        for bad in [format!("{REG}app"), format!("{REG}app:latest"), format!("{REG}app:"), format!("{REG}app@sha256:abc"), format!("{REG}app@md5:{d}")] {
            assert!(spec(&bad).validate(&regs, &plan).is_err(), "{bad}");
        }
        // The registry's port is not a tag.
        assert!(image_version_problem("r.svc:5000/ns/app").is_some());
    }

    #[test]
    fn secrets_are_not_plain_variables() {
        for s in ["DB_PASSWORD", "password", "CLIENT_SECRET", "API_KEY", "GITHUB_TOKEN", "AWS_CREDENTIALS", "OPENAI_APIKEY", "SECRET_KEY_BASE"] {
            assert!(names_a_secret(s), "{s}");
        }
        for s in ["TOKEN_URL", "KEYCLOAK_URL", "CACHE_KEY_PREFIX", "LOG_LEVEL", "MODEL_URL", "PWD"] {
            assert!(!names_a_secret(s), "{s}");
        }
        let mut sp = spec(&format!("{REG}a:v1"));
        sp.env.insert("DB_PASSWORD".into(), "x".into());
        assert!(sp.validate(&[REG.to_string()], &defaults::team()).is_err());
        sp.env.clear();
        sp.secret_env.push("DB_PASSWORD".into());
        assert!(sp.validate(&[REG.to_string()], &defaults::team()).is_ok());
    }

    #[test]
    fn sizes_replicas_and_env() {
        let plan = defaults::team();
        let regs = [REG.to_string()];
        let ok = spec(&format!("{REG}a:v1"));
        let with = |f: &dyn Fn(&mut Spec)| {
            let mut s = ok.clone();
            f(&mut s);
            s.validate(&regs, &plan)
        };
        assert!(with(&|s| s.cpu = "5m".into()).is_err());
        assert!(with(&|s| s.cpu_limit = Some("100m".into())).is_err());
        assert!(with(&|s| s.memory = "1Ti".into()).is_err());
        assert!(with(&|s| s.memory = "32Mi".into()).is_err());
        assert!(with(&|s| s.min_replicas = 0).is_ok());
        assert!(with(&|s| s.max_replicas = 0).is_err());
        assert!(with(&|s| (s.min_replicas, s.max_replicas) = (3, 2)).is_err());
        assert!(with(&|s| s.max_replicas = 21).is_err());
        assert!(with(&|s| s.target_cpu = Some(99)).is_err());
        assert!(with(&|s| s.target_memory = Some(5)).is_err());
        assert!(with(&|s| {
            s.env.insert("1BAD".into(), "x".into());
        })
        .is_err());
        assert!(with(&|s| {
            s.env.insert("TOKEN".into(), "x".into());
            s.secret_env.push("TOKEN".into());
        })
        .is_err());
        assert!(with(&|s| s.secret_env = vec!["A".into(), "A".into()]).is_err());
        assert!(with(&|s| s.gpu = plan.total_gpu + 1).is_err());
    }

    #[test]
    fn names() {
        assert!(check_app_name("churn-api").is_ok());
        for bad in ["a", "Churn", "1api", "api-", "a--b", "catalyx-x", &"a".repeat(31)] {
            assert!(check_app_name(bad).is_err(), "{bad}");
        }
        assert!(is_env_name("_X1") && !is_env_name("X-1") && !is_env_name(""));
    }

    #[test]
    fn namespaces_follow_the_team() {
        assert_eq!(apps_namespace("ai", "ai-ws-data").as_deref(), Some("ai-apps-data"));
        assert_eq!(apps_namespace("ai", "ai-u-ali"), None);
        assert_eq!(apps_namespace("ai", "ai-ws-"), None);
    }

    #[test]
    fn registries_must_end_with_a_slash() {
        assert!(parse_registries("quay.io/catalyx/, r.io/x/").is_ok());
        assert!(parse_registries("quay.io/catalyx").is_err());
        assert!(parse_registries(" ").is_err());
        assert!(parse_registries("{namespace}/").is_err());
        let c = HostingConfig { registries: parse_registries("r.svc:5000/{namespace}/,quay.io/x/").unwrap(), keda: false };
        assert_eq!(c.registries_for("ai-apps-data"), ["r.svc:5000/ai-apps-data/", "quay.io/x/"]);
    }
}
