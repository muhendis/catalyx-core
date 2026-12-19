//! A small Kubernetes REST client for the workspaces (D57): in-cluster only, with the pod's own
//! service account. Only what the workspaces need: get, list, create, server-side apply, merge
//! patch and delete of JSON objects. The token is read from its file on every request, because
//! Kubernetes rotates projected service account tokens.

use std::time::Duration;

use anyhow::{Context, Result};
use reqwest::{Method, StatusCode};
use serde_json::Value;

const SA_DIR: &str = "/var/run/secrets/kubernetes.io/serviceaccount";

pub struct Kube {
    base: String,
    http: reqwest::Client,
    token_file: String,
}

/// A refusal from the Kubernetes API, with its status and message: a quota, an admission policy,
/// a conflict. The API turns these into clear answers for people.
#[derive(Debug)]
pub struct KubeError {
    pub status: u16,
    pub reason: String,
    pub message: String,
}

impl std::fmt::Display for KubeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Kubernetes {} {}: {}", self.status, self.reason, self.message)
    }
}

impl std::error::Error for KubeError {}

impl Kube {
    /// The API server from the pod's environment and its service account's CA.
    pub fn in_cluster() -> Result<Self> {
        let host = std::env::var("KUBERNETES_SERVICE_HOST").context("not in a cluster: KUBERNETES_SERVICE_HOST is unset")?;
        let port = std::env::var("KUBERNETES_SERVICE_PORT").unwrap_or_else(|_| "443".into());
        let ca = std::fs::read(format!("{SA_DIR}/ca.crt")).context("service account CA")?;
        let host = if host.contains(':') { format!("[{host}]") } else { host };
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .add_root_certificate(reqwest::Certificate::from_pem(&ca).context("service account CA")?)
            .build()
            .context("Kubernetes client")?;
        Ok(Self { base: format!("https://{host}:{port}"), http, token_file: format!("{SA_DIR}/token") })
    }

    async fn send(&self, method: Method, path: &str, body: Option<(&str, Vec<u8>)>) -> Result<reqwest::Response> {
        let token = std::fs::read_to_string(&self.token_file).context("service account token")?;
        let mut req = self
            .http
            .request(method, format!("{}{}", self.base, path))
            .bearer_auth(token.trim())
            .header("Accept", "application/json");
        if let Some((ctype, bytes)) = body {
            req = req.header("Content-Type", ctype).body(bytes);
        }
        req.send().await.with_context(|| format!("Kubernetes {path}"))
    }

    async fn json(res: reqwest::Response) -> Result<Value> {
        let status = res.status();
        let body: Value = res.json().await.unwrap_or(Value::Null);
        if status.is_success() {
            return Ok(body);
        }
        Err(KubeError {
            status: status.as_u16(),
            reason: body["reason"].as_str().unwrap_or("").to_string(),
            message: body["message"].as_str().unwrap_or("").to_string(),
        }
        .into())
    }

    /// The object, or None when it does not exist.
    pub async fn get(&self, path: &str) -> Result<Option<Value>> {
        let res = self.send(Method::GET, path, None).await?;
        if res.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        Self::json(res).await.map(Some)
    }

    /// Every item of a collection, optionally with a label selector. An unknown kind (a CRD that is
    /// not installed) lists nothing.
    pub async fn list(&self, path: &str, selector: Option<&str>) -> Result<Vec<Value>> {
        let mut items = Vec::new();
        let mut cont = String::new();
        loop {
            let mut q = vec!["limit=500".to_string()];
            if let Some(s) = selector {
                q.push(format!("labelSelector={}", urlencode(s)));
            }
            if !cont.is_empty() {
                q.push(format!("continue={}", urlencode(&cont)));
            }
            let res = self.send(Method::GET, &format!("{path}?{}", q.join("&")), None).await?;
            if res.status() == StatusCode::NOT_FOUND {
                return Ok(items);
            }
            let mut page = Self::json(res).await?;
            if let Some(list) = page["items"].as_array_mut() {
                items.append(list);
            }
            cont = page["metadata"]["continue"].as_str().unwrap_or("").to_string();
            if cont.is_empty() {
                return Ok(items);
            }
        }
    }

    pub async fn create(&self, collection: &str, obj: &Value) -> Result<Value> {
        let res = self.send(Method::POST, collection, Some(("application/json", serde_json::to_vec(obj)?))).await?;
        Self::json(res).await
    }

    /// Server-side apply with our field manager, forced: the reconciler is the authority on the fields
    /// it sets, and leaves every other field to its owner.
    pub async fn apply(&self, path: &str, obj: &Value, manager: &str) -> Result<Value> {
        let path = format!("{path}?fieldManager={manager}&force=true");
        let res = self.send(Method::PATCH, &path, Some(("application/apply-patch+yaml", serde_json::to_vec(obj)?))).await?;
        Self::json(res).await
    }

    pub async fn merge_patch(&self, path: &str, patch: &Value) -> Result<Value> {
        let res = self.send(Method::PATCH, path, Some(("application/merge-patch+json", serde_json::to_vec(patch)?))).await?;
        Self::json(res).await
    }

    /// True when it was deleted, false when it did not exist.
    pub async fn delete(&self, path: &str) -> Result<bool> {
        let res = self.send(Method::DELETE, path, None).await?;
        if res.status() == StatusCode::NOT_FOUND {
            return Ok(false);
        }
        Self::json(res).await.map(|_| true)
    }

    /// Replace (PUT) with the object's resourceVersion: optimistic concurrency, used for the Lease.
    pub async fn replace(&self, path: &str, obj: &Value) -> Result<Value> {
        let res = self.send(Method::PUT, path, Some(("application/json", serde_json::to_vec(obj)?))).await?;
        Self::json(res).await
    }
}

/// Collection and object paths of the kinds the workspaces use.
pub mod paths {
    pub fn profile(name: &str) -> String {
        format!("/apis/kubeflow.org/v1/profiles/{name}")
    }
    pub fn namespace(name: &str) -> String {
        format!("/api/v1/namespaces/{name}")
    }
    pub fn notebooks(ns: &str) -> String {
        format!("/apis/kubeflow.org/v1/namespaces/{ns}/notebooks")
    }
    pub fn all_notebooks() -> String {
        "/apis/kubeflow.org/v1/notebooks".into()
    }
    pub fn notebook(ns: &str, name: &str) -> String {
        format!("/apis/kubeflow.org/v1/namespaces/{ns}/notebooks/{name}")
    }
    pub fn pvcs(ns: &str) -> String {
        format!("/api/v1/namespaces/{ns}/persistentvolumeclaims")
    }
    pub fn pvc(ns: &str, name: &str) -> String {
        format!("/api/v1/namespaces/{ns}/persistentvolumeclaims/{name}")
    }
    pub fn resource_quotas(ns: &str) -> String {
        format!("/api/v1/namespaces/{ns}/resourcequotas")
    }
    pub fn lease(ns: &str, name: &str) -> String {
        format!("/apis/coordination.k8s.io/v1/namespaces/{ns}/leases/{name}")
    }
    pub fn leases(ns: &str) -> String {
        format!("/apis/coordination.k8s.io/v1/namespaces/{ns}/leases")
    }

    /// The object path of a namespaced or cluster-scoped object from its apiVersion and kind; only the
    /// kinds the reconciler applies.
    pub fn of(obj: &serde_json::Value) -> Option<String> {
        let api = obj["apiVersion"].as_str()?;
        let name = obj["metadata"]["name"].as_str()?;
        let ns = obj["metadata"]["namespace"].as_str();
        let plural = match obj["kind"].as_str()? {
            "Profile" => "profiles",
            "Namespace" => "namespaces",
            "RoleBinding" => "rolebindings",
            "LimitRange" => "limitranges",
            "NetworkPolicy" => "networkpolicies",
            "NetworkAttachmentDefinition" => "network-attachment-definitions",
            "AuthorizationPolicy" => "authorizationpolicies",
            "PersistentVolumeClaim" => "persistentvolumeclaims",
            "Notebook" => "notebooks",
            "ResourceQuota" => "resourcequotas",
            "Deployment" => "deployments",
            "Service" => "services",
            "Secret" => "secrets",
            "HorizontalPodAutoscaler" => "horizontalpodautoscalers",
            "ScaledObject" => "scaledobjects",
            _ => return None,
        };
        let prefix = if api.contains('/') { format!("/apis/{api}") } else { format!("/api/{api}") };
        Some(match ns {
            Some(ns) => format!("{prefix}/namespaces/{ns}/{plural}/{name}"),
            None => format!("{prefix}/{plural}/{name}"),
        })
    }
}

pub fn urlencode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// The Kubernetes refusal inside an error, if it is one.
pub fn kube_error(e: &anyhow::Error) -> Option<&KubeError> {
    e.downcast_ref::<KubeError>()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn object_paths() {
        let rb = json!({"apiVersion": "rbac.authorization.k8s.io/v1", "kind": "RoleBinding", "metadata": {"name": "x", "namespace": "n"}});
        assert_eq!(paths::of(&rb).unwrap(), "/apis/rbac.authorization.k8s.io/v1/namespaces/n/rolebindings/x");
        let pvc = json!({"apiVersion": "v1", "kind": "PersistentVolumeClaim", "metadata": {"name": "home-a", "namespace": "n"}});
        assert_eq!(paths::of(&pvc).unwrap(), "/api/v1/namespaces/n/persistentvolumeclaims/home-a");
        let p = json!({"apiVersion": "kubeflow.org/v1", "kind": "Profile", "metadata": {"name": "ws"}});
        assert_eq!(paths::of(&p).unwrap(), "/apis/kubeflow.org/v1/profiles/ws");
        let nad = json!({"apiVersion": "k8s.cni.cncf.io/v1", "kind": "NetworkAttachmentDefinition", "metadata": {"name": "istio-cni", "namespace": "n"}});
        assert_eq!(paths::of(&nad).unwrap(), "/apis/k8s.cni.cncf.io/v1/namespaces/n/network-attachment-definitions/istio-cni");
        let hpa = json!({"apiVersion": "autoscaling/v2", "kind": "HorizontalPodAutoscaler", "metadata": {"name": "a", "namespace": "n"}});
        assert_eq!(paths::of(&hpa).unwrap(), "/apis/autoscaling/v2/namespaces/n/horizontalpodautoscalers/a");
        let dep = json!({"apiVersion": "apps/v1", "kind": "Deployment", "metadata": {"name": "a", "namespace": "n"}});
        assert_eq!(paths::of(&dep).unwrap(), "/apis/apps/v1/namespaces/n/deployments/a");
    }

    #[test]
    fn selector_is_encoded() {
        assert_eq!(urlencode("catalyx.io/owner=a b"), "catalyx.io%2Fowner%3Da%20b");
    }
}
