//! Workspaces (D57, docs/workspaces.md): personal and team workspaces in Kubeflow, notebooks opened
//! from Catalyx, plans and exceptions set by admins.
//!
//! - The API (`api`) answers people and admins. It has few Kubernetes rights: Notebooks in workspace
//!   namespaces only. Policy (plans, exceptions, images, workspaces, deletions, audit) is in Catalyx's
//!   own database (`store`); Kubernetes holds the notebooks themselves.
//! - The reconciler (`reconcile`, run as `catalyx-api workspaces`, Deployment catalyx-workspaces) holds
//!   the powerful rights and makes every workspace's objects (`objects`) from the database and Keycloak.
//! - Hard limits are enforced by Kubernetes (ResourceQuota, ValidatingAdmissionPolicy); the API checks
//!   the same rules first, and the per-person ones that Kubernetes cannot.

pub mod api;
pub mod objects;
pub mod reconcile;
pub mod store;

use std::sync::Arc;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

use crate::{keycloak::Keycloak, kube::Kube, quantity};

/// The field manager of every object the reconciler and the API write.
pub const MANAGER: &str = "catalyx-workspaces";
/// Label on every object the reconciler makes; it prunes only what carries it.
pub const MANAGED_LABEL: &str = "catalyx.io/managed-by";
/// Namespace label: personal or team. The admission policies find workspaces by it.
pub const WORKSPACE_LABEL: &str = "catalyx.io/workspace";
/// Notebook label: the Keycloak user id of the person who made it.
pub const OWNER_LABEL: &str = "catalyx.io/owner";
/// Kubeflow's annotation that stops a notebook (its pod goes, its volumes stay).
pub const STOPPED: &str = "kubeflow-resource-stopped";
/// The root Keycloak group of the teams.
pub const TEAMS_GROUP: &str = "teams";
pub const TEAM_ROLES: [&str; 3] = ["lead", "member", "viewer"];

/// The limits of a plan, and of a workspace or person once exceptions are applied.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    pub notebooks_per_person: u32,
    pub running_per_person: u32,
    pub cpu_per_notebook: String,
    pub memory_per_notebook: String,
    pub gpu_per_notebook: u32,
    /// Each person's home volume in the workspace.
    pub home_size: String,
    /// The team's shared volume; "0" = none (personal workspaces).
    pub shared_size: String,
    pub total_cpu: String,
    pub total_memory: String,
    pub total_gpu: u32,
    pub total_notebooks: u32,
    /// Keys of the images people may choose.
    pub images: Vec<String>,
}

/// An exception: only the limits that differ from the plan.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LimitsPatch {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notebooks_per_person: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub running_per_person: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_per_notebook: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub memory_per_notebook: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu_per_notebook: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub home_size: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shared_size: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_cpu: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_memory: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_gpu: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_notebooks: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub images: Option<Vec<String>>,
}

impl Limits {
    /// This plan with an exception applied.
    pub fn with(&self, p: &LimitsPatch) -> Limits {
        Limits {
            notebooks_per_person: p.notebooks_per_person.unwrap_or(self.notebooks_per_person),
            running_per_person: p.running_per_person.unwrap_or(self.running_per_person),
            cpu_per_notebook: p.cpu_per_notebook.clone().unwrap_or_else(|| self.cpu_per_notebook.clone()),
            memory_per_notebook: p.memory_per_notebook.clone().unwrap_or_else(|| self.memory_per_notebook.clone()),
            gpu_per_notebook: p.gpu_per_notebook.unwrap_or(self.gpu_per_notebook),
            home_size: p.home_size.clone().unwrap_or_else(|| self.home_size.clone()),
            shared_size: p.shared_size.clone().unwrap_or_else(|| self.shared_size.clone()),
            total_cpu: p.total_cpu.clone().unwrap_or_else(|| self.total_cpu.clone()),
            total_memory: p.total_memory.clone().unwrap_or_else(|| self.total_memory.clone()),
            total_gpu: p.total_gpu.unwrap_or(self.total_gpu),
            total_notebooks: p.total_notebooks.unwrap_or(self.total_notebooks),
            images: p.images.clone().unwrap_or_else(|| self.images.clone()),
        }
    }

    /// Every quantity must parse, so nothing malformed reaches Kubernetes.
    pub fn validate(&self) -> Result<(), String> {
        for (field, v) in [("cpuPerNotebook", &self.cpu_per_notebook), ("totalCpu", &self.total_cpu)] {
            quantity::cpu_milli(v).ok_or_else(|| format!("{field}: {v:?} is not a CPU amount (e.g. 2 or 500m)"))?;
        }
        for (field, v) in [
            ("memoryPerNotebook", &self.memory_per_notebook),
            ("homeSize", &self.home_size),
            ("sharedSize", &self.shared_size),
            ("totalMemory", &self.total_memory),
        ] {
            quantity::bytes(v).ok_or_else(|| format!("{field}: {v:?} is not a size (e.g. 8Gi)"))?;
        }
        if quantity::bytes(&self.home_size) == Some(0) {
            return Err("homeSize must be more than 0".into());
        }
        if self.images.is_empty() {
            return Err("images: at least one".into());
        }
        Ok(())
    }

    pub fn has_shared(&self) -> bool {
        quantity::bytes(&self.shared_size).unwrap_or(0) > 0
    }
}

impl LimitsPatch {
    pub fn is_empty(&self) -> bool {
        *self == LimitsPatch::default()
    }

    /// The fields a person's exception may set: per person and per notebook. Workspace totals and
    /// the shared volume belong to the workspace.
    pub fn person_fields_only(&self) -> Result<(), String> {
        if self.total_cpu.is_some()
            || self.total_memory.is_some()
            || self.total_gpu.is_some()
            || self.total_notebooks.is_some()
            || self.shared_size.is_some()
        {
            return Err("a person's exception may not set workspace totals or the shared volume".into());
        }
        Ok(())
    }
}

/// Console settings (table `settings`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub four_eyes: bool,
    pub home_storage_class: String,
    pub shared_storage_class: String,
    pub shared_access_mode: String,
    pub quota_overhead: Overhead,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Overhead {
    pub cpu: String,
    pub memory: String,
    pub storage: String,
    pub volumes: u32,
}

impl Settings {
    pub fn validate(&self) -> Result<(), String> {
        if !matches!(self.shared_access_mode.as_str(), "ReadWriteOnce" | "ReadWriteMany") {
            return Err("sharedAccessMode: ReadWriteOnce or ReadWriteMany".into());
        }
        for c in [&self.home_storage_class, &self.shared_storage_class] {
            if !c.is_empty() && !is_dns_name(c, 253) {
                return Err(format!("{c:?} is not a StorageClass name"));
            }
        }
        quantity::cpu_milli(&self.quota_overhead.cpu).ok_or("quotaOverhead.cpu")?;
        quantity::bytes(&self.quota_overhead.memory).ok_or("quotaOverhead.memory")?;
        quantity::bytes(&self.quota_overhead.storage).ok_or("quotaOverhead.storage")?;
        Ok(())
    }
}

/// What the workspaces need at run time, read from the environment (chart value `workspaces`).
#[derive(Debug, Clone)]
pub struct WsConfig {
    /// Namespace of the Catalyx release; workspace namespaces are `<it>-u-<user>` and `<it>-ws-<team>`.
    pub release_namespace: String,
    /// https://<hosts.kubeflow>: Kubeflow's dashboard (the Kubeflow link of Workspaces).
    pub kubeflow_url: String,
    /// https://<hosts.notebooks>: notebooks open at <it>/notebook/<ns>/<name>/ (D73), on an origin of
    /// their own; Kubeflow's address when unset.
    pub notebooks_url: String,
    /// LiteLLM's namespace: the only one that reaches a team's models.
    pub litellm_namespace: String,
    /// The observability namespace: its Prometheus reads the models' Istio proxies (port 15020).
    pub observability_namespace: String,
    /// Kubeflow's gateway identity, as in addons/kubeflow/overlay (ISTIO_INGRESS_GATEWAY_PRINCIPAL).
    pub gateway_principal: String,
    pub reconcile_seconds: u64,
}

impl WsConfig {
    pub fn from_env() -> Result<Self> {
        let get = |k: &str, d: &str| std::env::var(k).ok().filter(|v| !v.is_empty()).unwrap_or_else(|| d.to_string());
        let release_namespace = std::env::var("POD_NAMESPACE").context("POD_NAMESPACE is required for the workspaces")?;
        Ok(Self {
            // The platform's namespaces all follow the one Catalyx is installed in (D69).
            litellm_namespace: format!("{release_namespace}-litellm"),
            observability_namespace: format!("{release_namespace}-observability"),
            release_namespace,
            kubeflow_url: get("CATALYX_KUBEFLOW_URL", "").trim_end_matches('/').to_string(),
            notebooks_url: get("CATALYX_NOTEBOOKS_URL", &get("CATALYX_KUBEFLOW_URL", "")).trim_end_matches('/').to_string(),
            gateway_principal: get("CATALYX_KUBEFLOW_GATEWAY_PRINCIPAL", "cluster.local/ns/kubeflow/sa/kubeflow-ingressgateway"),
            reconcile_seconds: get("CATALYX_RECONCILE_SECONDS", "30").parse().context("CATALYX_RECONCILE_SECONDS")?,
        })
    }

    pub fn personal_namespace(&self, slug: &str) -> String {
        format!("{}-u-{slug}", self.release_namespace)
    }

    pub fn team_namespace(&self, slug: &str) -> String {
        format!("{}-ws-{slug}", self.release_namespace)
    }

    /// The service account of the API, which may manage Notebooks in every workspace.
    pub fn api_account(&self) -> (String, String) {
        (self.release_namespace.clone(), "catalyx-api".into())
    }
}

/// Everything the API and the reconciler share.
pub struct Workspaces {
    pub db: store::Store,
    pub kube: Kube,
    pub keycloak: Arc<Keycloak>,
    pub cfg: WsConfig,
    /// App hosting (D75), when chart value `hosting.enabled` is on.
    pub hosting: Option<crate::hosting::HostingConfig>,
}

/// A slug for names: lowercase letters, digits and single dashes, at most `max` characters. When the
/// text had to be cut, or `taken` says the slug is used, a 5-character hash of `seed` is appended, so
/// two people never share one.
pub fn slug(text: &str, max: usize, seed: &str, taken: impl Fn(&str) -> bool) -> String {
    let mut s = String::new();
    for c in text.to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            s.push(c);
        } else if !s.ends_with('-') && !s.is_empty() {
            s.push('-');
        }
    }
    let mut s = s.trim_matches('-').to_string();
    if s.is_empty() {
        s = "x".into();
    }
    let cut = s.len() > max;
    if !cut && !taken(&s) {
        return s;
    }
    let hash = format!("{:05x}", fnv1a(seed) & 0xfffff);
    let room = max.saturating_sub(6);
    let base: String = s.chars().take(room).collect();
    format!("{}-{hash}", base.trim_end_matches('-'))
}

fn fnv1a(s: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

/// A DNS-1123 label or subdomain of at most `max` characters.
pub fn is_dns_name(s: &str, max: usize) -> bool {
    !s.is_empty()
        && s.len() <= max
        && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'.')
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.as_bytes()[s.len() - 1].is_ascii_alphanumeric()
}

/// A name people choose (team, notebook): a DNS label of 2 to `max` characters.
pub fn is_simple_name(s: &str, max: usize) -> bool {
    s.len() >= 2
        && s.len() <= max
        && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && s.as_bytes()[0].is_ascii_lowercase()
        && s.as_bytes()[s.len() - 1].is_ascii_alphanumeric()
        && !s.contains("--")
}

#[cfg(test)]
pub mod tests_support {
    use super::*;

    pub fn personal() -> Limits {
        Limits {
            notebooks_per_person: 2,
            running_per_person: 1,
            cpu_per_notebook: "2".into(),
            memory_per_notebook: "8Gi".into(),
            gpu_per_notebook: 0,
            home_size: "20Gi".into(),
            shared_size: "0".into(),
            total_cpu: "2".into(),
            total_memory: "8Gi".into(),
            total_gpu: 0,
            total_notebooks: 2,
            images: vec!["jupyter-scipy".into()],
        }
    }

    pub fn team() -> Limits {
        Limits {
            notebooks_per_person: 2,
            running_per_person: 1,
            cpu_per_notebook: "4".into(),
            memory_per_notebook: "16Gi".into(),
            gpu_per_notebook: 0,
            home_size: "20Gi".into(),
            shared_size: "100Gi".into(),
            total_cpu: "8".into(),
            total_memory: "32Gi".into(),
            total_gpu: 0,
            total_notebooks: 10,
            images: vec!["jupyter-scipy".into(), "codeserver-python".into()],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tests_support::personal;

    #[test]
    fn exception_overrides_only_what_it_sets() {
        let p = LimitsPatch { gpu_per_notebook: Some(1), total_gpu: Some(1), ..Default::default() };
        let l = personal().with(&p);
        assert_eq!(l.gpu_per_notebook, 1);
        assert_eq!(l.total_gpu, 1);
        assert_eq!(l.cpu_per_notebook, "2");
        assert!(!l.has_shared());
    }

    #[test]
    fn person_exception_may_not_set_totals() {
        assert!(LimitsPatch { total_cpu: Some("9".into()), ..Default::default() }.person_fields_only().is_err());
        assert!(LimitsPatch { running_per_person: Some(2), ..Default::default() }.person_fields_only().is_ok());
    }

    #[test]
    fn limits_validate() {
        assert!(personal().validate().is_ok());
        assert!(personal().with(&LimitsPatch { total_memory: Some("8 GB".into()), ..Default::default() }).validate().is_err());
        assert!(personal().with(&LimitsPatch { home_size: Some("0".into()), ..Default::default() }).validate().is_err());
    }

    #[test]
    fn patch_rejects_unknown_fields() {
        assert!(serde_json::from_str::<LimitsPatch>(r#"{"totalCpus": "4"}"#).is_err());
    }

    #[test]
    fn slugs() {
        let none = |_: &str| false;
        assert_eq!(slug("Ayse.Yilmaz@Example.com", 40, "id1", none), "ayse-yilmaz-example-com");
        assert_eq!(slug("--a__b--", 40, "id1", none), "a-b");
        assert_eq!(slug("ğüş", 40, "id1", none), "x");
        let long = slug(&"a".repeat(60), 40, "id1", none);
        assert_eq!(long.len(), 40);
        assert!(long.starts_with("aaaa") && long.as_bytes()[34] == b'-');
        let taken = slug("ali", 40, "id2", |s| s == "ali");
        assert_ne!(taken, "ali");
        assert!(taken.starts_with("ali-") && taken.len() == 9);
        assert_ne!(slug("ali", 40, "id3", |s| s == "ali"), taken);
    }

    #[test]
    fn names() {
        assert!(is_simple_name("my-notebook", 40));
        assert!(!is_simple_name("My", 40));
        assert!(!is_simple_name("-a", 40));
        assert!(!is_simple_name("a--b", 40));
        assert!(!is_simple_name("a", 40));
        assert!(is_dns_name("lvms-vg1", 253));
        assert!(!is_dns_name("LVMS", 253));
    }
}
