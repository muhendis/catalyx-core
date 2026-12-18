//! App hosting (D75 to D78, docs/hosting.md): a team's apps as standard Kubernetes objects in the team's
//! apps namespace `<ns>-apps-<team>`, published through the Envoy gateway.
//!
//! - The API (`api`) answers people: it keeps every version of an app's spec (a revision) in the database
//!   `catalyx` (`store`) and writes the app's objects (`objects`) with its rights in apps namespaces only.
//! - The workspaces' reconciler makes each team's apps namespace (`reconcile`).
//! - Admission policies (`addons/kubeflow/overlay/catalyx-hosting.yaml`) hold what may run there, whatever
//!   made the request; the API checks the same rules first, to answer with a clear message.

pub mod api;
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
}

impl HostingConfig {
    /// None when hosting is off (CATALYX_HOSTING_ENABLED is not `true`).
    pub fn from_env() -> anyhow::Result<Option<Self>> {
        if std::env::var("CATALYX_HOSTING_ENABLED").ok().as_deref() != Some("true") {
            return Ok(None);
        }
        let registries = parse_registries(&std::env::var("CATALYX_HOSTING_REGISTRIES").unwrap_or_default())?;
        Ok(Some(Self { registries }))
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
fn default_target() -> u32 {
    70
}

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
    /// Above the minimum, an autoscaler adds replicas when CPU use passes the target.
    #[serde(default = "one")]
    pub max_replicas: u32,
    /// The autoscaler's CPU target, percent of the request.
    #[serde(default = "default_target")]
    pub target_cpu: u32,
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
        if !(10..=95).contains(&self.target_cpu) {
            return Err("targetCpu: 10 to 95 percent".into());
        }
        if self.env.len() > MAX_ENV || self.secret_env.len() > MAX_ENV {
            return Err(format!("env, secretEnv: at most {MAX_ENV} each"));
        }
        for (k, v) in &self.env {
            if !is_env_name(k) {
                return Err(format!("env: {k:?} is not a variable name (letters, digits, _; not starting with a digit)"));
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
        assert!(with(&|s| s.target_cpu = 99).is_err());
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
        let c = HostingConfig { registries: parse_registries("r.svc:5000/{namespace}/,quay.io/x/").unwrap() };
        assert_eq!(c.registries_for("ai-apps-data"), ["r.svc:5000/ai-apps-data/", "quay.io/x/"]);
    }
}
