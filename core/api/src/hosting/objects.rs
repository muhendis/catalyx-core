//! The Kubernetes objects of a team's apps namespace and of one app, as plain JSON, and an app's state
//! read back from Kubernetes. Pure functions: the reconciler and the API decide when to send them, and
//! the tests check them without a cluster.

use serde::Serialize;
use serde_json::{Value, json};

use super::{APP_LABEL, APPS_LABEL, MANAGER, PART_OF, Protocol, REGISTRIES, REVISION, Spec};
use crate::workspaces::{self, Limits, WsConfig};

/// At most this many apps (Deployments) per team; the namespace quota holds it.
pub const APPS_PER_TEAM: u32 = 20;
/// The rollout of a change must finish within this; then the app is `failed`.
const PROGRESS_DEADLINE: u32 = 600;
/// The app's writable /tmp, in memory (D84).
const TMP_SIZE: &str = "64Mi";
/// Pod template annotation the secrets endpoint changes, so pods restart with the new values.
pub const SECRETS_CHANGED: &str = "catalyx.io/secrets-changed";

/// Everything the reconciler applies for one team's apps namespace.
pub struct NamespaceObjects {
    pub namespace: Value,
    pub namespaced: Vec<Value>,
}

fn ns_labels(team: &str) -> Value {
    json!({
        workspaces::MANAGED_LABEL: workspaces::MANAGER,
        APPS_LABEL: team,
        "app.kubernetes.io/part-of": PART_OF,
    })
}

/// The apps namespace of a team: the label the admission policies select it by, the registries they
/// allow, the Pod Security level, a quota from the team's plan, ingress only from the gateway (and
/// Prometheus), and the API's rights there.
///
/// The quota is the plan's totals, in a namespace of their own: notebooks and apps do not take from
/// each other. An archived team gets a quota of no pods, so nothing starts again there.
pub fn namespace_objects(cfg: &WsConfig, team: &str, namespace: &str, registries: &[String], limits: &Limits, archived: bool) -> NamespaceObjects {
    let ns = json!({
        "apiVersion": "v1",
        "kind": "Namespace",
        "metadata": {
            "name": namespace,
            "labels": {
                workspaces::MANAGED_LABEL: workspaces::MANAGER,
                APPS_LABEL: team,
                "app.kubernetes.io/part-of": PART_OF,
                // The Kubernetes standard for what runs here; the apps' objects meet it.
                "pod-security.kubernetes.io/enforce": "restricted",
                "pod-security.kubernetes.io/audit": "restricted",
                "pod-security.kubernetes.io/warn": "restricted",
            },
            "annotations": { REGISTRIES: registries.join(",") },
        },
    });
    let meta = |name: &str| json!({ "name": name, "namespace": namespace, "labels": ns_labels(team) });
    let pods = if archived { 0 } else { APPS_PER_TEAM * super::MAX_REPLICAS / 4 };
    let (api_ns, api_sa) = cfg.api_account();
    let namespaced = vec![
        json!({
            "apiVersion": "v1", "kind": "ResourceQuota", "metadata": meta("catalyx-apps"),
            "spec": { "hard": {
                "requests.cpu": limits.total_cpu,
                "requests.memory": limits.total_memory,
                "requests.nvidia.com/gpu": limits.total_gpu.to_string(),
                "pods": pods.to_string(),
                "count/deployments.apps": APPS_PER_TEAM.to_string(),
                "services": APPS_PER_TEAM.to_string(),
                // The apps' own Secrets and the ones the cluster makes for service accounts.
                "secrets": (APPS_PER_TEAM + 20).to_string(),
                // Apps keep no data of their own yet; storage comes with its own step.
                "persistentvolumeclaims": "0",
                "services.loadbalancers": "0",
                "services.nodeports": "0",
            } },
        }),
        // The API manages apps here, and only in apps namespaces (ClusterRole catalyx-apps, D78).
        json!({
            "apiVersion": "rbac.authorization.k8s.io/v1", "kind": "RoleBinding", "metadata": meta("catalyx-api-apps"),
            "roleRef": { "apiGroup": "rbac.authorization.k8s.io", "kind": "ClusterRole", "name": "catalyx-apps" },
            "subjects": [ { "kind": "ServiceAccount", "name": api_sa, "namespace": api_ns } ],
        }),
        // The namespace is ours alone, so the default deny may select every pod in it (D65). Outgoing
        // connections are closed too (D84): each app's own policy, <app>-egress, opens the platform's services.
        json!({
            "apiVersion": "networking.k8s.io/v1", "kind": "NetworkPolicy", "metadata": meta("catalyx-default-deny"),
            "spec": { "podSelector": {}, "policyTypes": ["Ingress", "Egress"] },
        }),
        // Names resolve: DNS on the cluster's own pods only (53, and 5353 where OpenShift's DNS pods listen),
        // never a DNS server outside the cluster, which would be a way out.
        json!({
            "apiVersion": "networking.k8s.io/v1", "kind": "NetworkPolicy", "metadata": meta("catalyx-dns"),
            "spec": {
                "podSelector": {},
                "policyTypes": ["Egress"],
                "egress": [ {
                    "to": [ { "namespaceSelector": {} } ],
                    "ports": [
                        { "protocol": "UDP", "port": 53 }, { "protocol": "TCP", "port": 53 },
                        { "protocol": "UDP", "port": 5353 }, { "protocol": "TCP", "port": 5353 },
                    ],
                } ],
            },
        }),
        // The gateway is the one way in (D76).
        json!({
            "apiVersion": "networking.k8s.io/v1", "kind": "NetworkPolicy", "metadata": meta("catalyx-from-gateway"),
            "spec": {
                "podSelector": {},
                "policyTypes": ["Ingress"],
                "ingress": [ { "from": [ {
                    "namespaceSelector": { "matchLabels": { "kubernetes.io/metadata.name": cfg.release_namespace } },
                    "podSelector": { "matchLabels": { "app.kubernetes.io/name": "catalyx-gateway" } },
                } ] } ],
            },
        }),
        json!({
            "apiVersion": "networking.k8s.io/v1", "kind": "NetworkPolicy", "metadata": meta("catalyx-metrics-from-prometheus"),
            "spec": {
                "podSelector": {},
                "policyTypes": ["Ingress"],
                "ingress": [ { "from": [ {
                    "namespaceSelector": { "matchLabels": { "kubernetes.io/metadata.name": cfg.observability_namespace } },
                    "podSelector": { "matchLabels": { "app.kubernetes.io/name": "catalyx-prometheus" } },
                } ] } ],
            },
        }),
    ];
    NamespaceObjects { namespace: ns, namespaced }
}

fn app_labels(app: &str) -> Value {
    json!({
        APP_LABEL: app,
        "app.kubernetes.io/name": app,
        "app.kubernetes.io/part-of": PART_OF,
        "app.kubernetes.io/managed-by": MANAGER,
    })
}

/// The name of an app's Secret, where its secret values live.
pub fn secret_name(app: &str) -> String {
    format!("{app}-env")
}

/// True when the app scales: a maximum above a minimum of at least one.
pub fn autoscaled(spec: &Spec) -> bool {
    spec.autoscales()
}

/// The Prometheus of the observability add-on (D59): it scrapes the gateway, so it knows every app's
/// requests. KEDA's operator reads it there (D89; NetworkPolicy catalyx-prometheus-keda).
pub fn prometheus_url(cfg: &WsConfig) -> String {
    format!("http://catalyx-prometheus.{}.svc:9090", cfg.observability_namespace)
}

/// Requests a second to an app through the gateway, all gateway pods together (Envoy names an app's
/// upstream `service-<app>`, gateway.rs), over the last minute: Prometheus reads the gateway every 15 s
/// (job gateway), so four samples. `or vector(0)`: an app nobody called yet has no series, and KEDA
/// reads that as 0, not as an error.
pub fn requests_query(cfg: &WsConfig, app: &str) -> String {
    format!(
        "sum(rate(envoy_cluster_upstream_rq_total{{namespace=\"{}\",envoy_cluster_name=\"service-{app}\"}}[1m])) or vector(0)",
        cfg.release_namespace
    )
}

/// The objects of one revision of an app: Deployment, Service and, when it scales, its autoscaler:
/// a HorizontalPodAutoscaler on CPU and memory, or, when one target is requests, a KEDA ScaledObject
/// (D89), which makes and owns an HPA of its own (`keda-hpa-<app>`). The Secret is made once, apart
/// (`secret`), and never overwritten.
pub fn app_objects(cfg: &WsConfig, namespace: &str, app: &str, protocol: Protocol, revision: i32, spec: &Spec) -> Vec<Value> {
    let meta = || json!({ "name": app, "namespace": namespace, "labels": app_labels(app) });
    let mut env: Vec<Value> = spec.env.iter().map(|(k, v)| json!({ "name": k, "value": v })).collect();
    for k in &spec.secret_env {
        env.push(json!({ "name": k, "valueFrom": { "secretKeyRef": { "name": secret_name(app), "key": k } } }));
    }
    let mut resources = json!({
        "requests": { "cpu": spec.cpu, "memory": spec.memory },
        "limits": { "cpu": spec.cpu_limit(), "memory": spec.memory },
    });
    if spec.gpu > 0 {
        resources["requests"]["nvidia.com/gpu"] = json!(spec.gpu.to_string());
        resources["limits"]["nvidia.com/gpu"] = json!(spec.gpu.to_string());
    }
    let port_name = if protocol == Protocol::Grpc { "grpc" } else { "http" };
    // Ready and alive: the app's health path when it has one, else its port accepting connections.
    let probe = |delay: u32, period: u32, failures: u32| {
        let mut p = json!({ "initialDelaySeconds": delay, "periodSeconds": period, "failureThreshold": failures });
        match &spec.health_path {
            Some(path) => p["httpGet"] = json!({ "path": path, "port": port_name }),
            None => p["tcpSocket"] = json!({ "port": port_name }),
        }
        p
    };
    let mut ports = vec![json!({ "name": port_name, "containerPort": spec.port, "protocol": "TCP" })];
    let mut pod_annotations = json!({ REVISION: revision.to_string() });
    // Metrics on a port of their own, which the Service never offers (D84); Prometheus finds them by the
    // annotations (include "catalyx.scrape" in the charts).
    if let (Some(path), Some(port)) = (&spec.metrics_path, spec.metrics_port) {
        ports.push(json!({ "name": "metrics", "containerPort": port, "protocol": "TCP" }));
        pod_annotations["prometheus.io/scrape"] = json!("true");
        pod_annotations["prometheus.io/port"] = json!(port.to_string());
        pod_annotations["prometheus.io/path"] = json!(path);
    }
    let container = json!({
        "name": "app",
        "image": spec.image,
        "imagePullPolicy": "IfNotPresent",
        "ports": ports,
        "env": env,
        "resources": resources,
        "readinessProbe": probe(2, 5, 3),
        "livenessProbe": probe(30, 20, 6),
        "securityContext": {
            "allowPrivilegeEscalation": false,
            "capabilities": { "drop": ["ALL"] },
            "runAsNonRoot": true,
            // Nothing in the image can be changed by a taken-over app (D84); /tmp is the one place to write.
            "readOnlyRootFilesystem": true,
        },
        "volumeMounts": [ { "name": "tmp", "mountPath": "/tmp" } ],
    });
    // A GPU replica cannot start beside the one it replaces when the GPUs are all in use: replace in place.
    let strategy = if spec.gpu > 0 {
        json!({ "type": "RollingUpdate", "rollingUpdate": { "maxSurge": 0, "maxUnavailable": 1 } })
    } else {
        json!({ "type": "RollingUpdate", "rollingUpdate": { "maxSurge": 1, "maxUnavailable": 0 } })
    };
    let mut dep_meta = meta();
    dep_meta["annotations"] = json!({ REVISION: revision.to_string() });
    let mut deployment = json!({
        "apiVersion": "apps/v1",
        "kind": "Deployment",
        "metadata": dep_meta,
        "spec": {
            "revisionHistoryLimit": 3,
            "progressDeadlineSeconds": PROGRESS_DEADLINE,
            "selector": { "matchLabels": { APP_LABEL: app } },
            "strategy": strategy,
            "template": {
                "metadata": { "labels": app_labels(app), "annotations": pod_annotations },
                "spec": {
                    "automountServiceAccountToken": false,
                    "enableServiceLinks": false,
                    "securityContext": { "runAsNonRoot": true, "seccompProfile": { "type": "RuntimeDefault" } },
                    "terminationGracePeriodSeconds": 30,
                    "containers": [container],
                    // In memory, counted in the container's memory limit; gone with the pod.
                    "volumes": [ { "name": "tmp", "emptyDir": { "medium": "Memory", "sizeLimit": TMP_SIZE } } ],
                },
            },
        },
    });
    // With an autoscaler, it owns the replica count; without, the spec does.
    if !autoscaled(spec) {
        deployment["spec"]["replicas"] = json!(spec.min_replicas);
    }
    let mut port = json!({ "name": port_name, "port": 80, "targetPort": port_name, "protocol": "TCP" });
    if protocol == Protocol::Grpc {
        port["appProtocol"] = json!("kubernetes.io/h2c");
    }
    let service = json!({
        "apiVersion": "v1",
        "kind": "Service",
        "metadata": meta(),
        "spec": { "type": "ClusterIP", "selector": { APP_LABEL: app }, "ports": [port] },
    });
    let mut out = vec![deployment, service];
    if spec.scales_on_requests() {
        // KEDA's own triggers for CPU and memory are the HPA's resource metrics, so one autoscaler holds
        // all three targets and the HPA takes the highest count any of them asks for.
        let mut triggers: Vec<Value> = [("cpu", spec.target_cpu), ("memory", spec.target_memory)]
            .into_iter()
            .filter_map(|(n, t)| t.map(|t| json!({ "type": n, "metricType": "Utilization", "metadata": { "value": t.to_string() } })))
            .collect();
        triggers.push(json!({
            "type": "prometheus",
            "name": "requests",
            "metricType": "AverageValue",
            "metadata": {
                "serverAddress": prometheus_url(cfg),
                "query": requests_query(cfg, app),
                "threshold": spec.target_requests.unwrap_or(1).to_string(),
            },
        }));
        out.push(json!({
            "apiVersion": "keda.sh/v1alpha1",
            "kind": "ScaledObject",
            "metadata": meta(),
            "spec": {
                "scaleTargetRef": { "apiVersion": "apps/v1", "kind": "Deployment", "name": app },
                "minReplicaCount": spec.min_replicas,
                "maxReplicaCount": spec.max_replicas,
                "pollingInterval": 15,
                // Up at once; down only after the load stayed low for the chosen wait (D85). No fallback:
                // when Prometheus cannot answer, the HPA keeps the replicas it has.
                "advanced": { "horizontalPodAutoscalerConfig": { "behavior": { "scaleDown": { "stabilizationWindowSeconds": spec.scale_down_seconds } } } },
                "triggers": triggers,
            },
        }));
    } else if autoscaled(spec) {
        let utilization = |name: &str, target: u32| {
            json!({ "type": "Resource", "resource": { "name": name, "target": { "type": "Utilization", "averageUtilization": target } } })
        };
        let metrics: Vec<Value> = [("cpu", spec.target_cpu), ("memory", spec.target_memory)]
            .into_iter()
            .filter_map(|(n, t)| t.map(|t| utilization(n, t)))
            .collect();
        out.push(json!({
            "apiVersion": "autoscaling/v2",
            "kind": "HorizontalPodAutoscaler",
            "metadata": meta(),
            "spec": {
                "scaleTargetRef": { "apiVersion": "apps/v1", "kind": "Deployment", "name": app },
                "minReplicas": spec.min_replicas,
                "maxReplicas": spec.max_replicas,
                "metrics": metrics,
                // Up at once; down only after the load stayed low for the chosen wait (D85).
                "behavior": { "scaleDown": { "stabilizationWindowSeconds": spec.scale_down_seconds } },
            },
        }));
    }
    out
}

/// The name of an app's outgoing-connections policy.
pub fn egress_name(app: &str) -> String {
    format!("{app}-egress")
}

/// What an app may connect to (D84): the platform's own services, LiteLLM and Keycloak, by namespace and
/// pod label, on their port; with DNS (catalyx-dns) nothing else. Both are public through the router
/// already (LiteLLM wants a key), so every app gets both; company networks will be added here per app,
/// with an admin's approval.
pub fn egress_policy(cfg: &WsConfig, namespace: &str, app: &str) -> Value {
    let to = |ns: &str, pod: &str, port: u16| {
        json!({
            "to": [ {
                "namespaceSelector": { "matchLabels": { "kubernetes.io/metadata.name": ns } },
                "podSelector": { "matchLabels": { "app.kubernetes.io/name": pod } },
            } ],
            "ports": [ { "protocol": "TCP", "port": port } ],
        })
    };
    let rules = vec![to(&cfg.litellm_namespace, "catalyx-litellm", 4000), to(&cfg.release_namespace, "catalyx-keycloak", 8080)];
    json!({
        "apiVersion": "networking.k8s.io/v1",
        "kind": "NetworkPolicy",
        "metadata": { "name": egress_name(app), "namespace": namespace, "labels": app_labels(app) },
        "spec": { "podSelector": { "matchLabels": { APP_LABEL: app } }, "policyTypes": ["Egress"], "egress": rules },
    })
}

/// The app's Secret, empty: values are set one by one and never read back.
pub fn secret(namespace: &str, app: &str) -> Value {
    json!({
        "apiVersion": "v1",
        "kind": "Secret",
        "type": "Opaque",
        "metadata": { "name": secret_name(app), "namespace": namespace, "labels": app_labels(app) },
    })
}

/// An app's state, read from its Deployment and pods; never stored.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppStatus {
    /// missing, stopped, deploying, running, degraded or failed.
    pub state: &'static str,
    pub reason: Option<String>,
    /// The revision the Deployment asks for.
    pub revision: Option<i32>,
    pub ready: u32,
    pub wanted: u32,
}

/// One pod of an app, as people see it.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PodView {
    pub name: String,
    pub revision: Option<i32>,
    pub phase: String,
    pub ready: bool,
    pub restarts: u32,
    pub reason: Option<String>,
    pub started_at: Option<String>,
}

pub fn pod_view(p: &Value) -> PodView {
    let cs = &p["status"]["containerStatuses"][0];
    let waiting = cs["state"]["waiting"]["reason"].as_str();
    let terminated = cs["state"]["terminated"]["reason"].as_str();
    let unschedulable = p["status"]["conditions"]
        .as_array()
        .and_then(|c| c.iter().find(|c| c["type"] == "PodScheduled" && c["status"] == "False"))
        .and_then(|c| c["reason"].as_str());
    PodView {
        name: p["metadata"]["name"].as_str().unwrap_or_default().to_string(),
        revision: p["metadata"]["annotations"][REVISION].as_str().and_then(|r| r.parse().ok()),
        phase: p["status"]["phase"].as_str().unwrap_or("Pending").to_string(),
        ready: cs["ready"].as_bool().unwrap_or(false),
        restarts: cs["restartCount"].as_u64().unwrap_or(0) as u32,
        reason: waiting.or(terminated).or(unschedulable).map(String::from),
        started_at: p["status"]["startTime"].as_str().map(String::from),
    }
}

/// Why a pod of the current revision cannot run, in words people can act on; None when nothing is wrong.
fn pod_problem(p: &Value) -> Option<String> {
    let cs = &p["status"]["containerStatuses"][0];
    let waiting = &cs["state"]["waiting"];
    let msg = waiting["message"].as_str().unwrap_or("").trim();
    match waiting["reason"].as_str() {
        Some("ImagePullBackOff" | "ErrImagePull" | "InvalidImageName") => {
            return Some(format!("the image cannot be pulled: {}", if msg.is_empty() { "check its name and that the registry is reachable" } else { msg }));
        }
        Some("CrashLoopBackOff") => {
            let code = cs["lastState"]["terminated"]["exitCode"].as_i64();
            let why = cs["lastState"]["terminated"]["reason"].as_str().unwrap_or("");
            return Some(match (why, code) {
                ("OOMKilled", _) => "the container runs out of memory; give it more memory".into(),
                (_, Some(c)) => format!("the container keeps stopping (exit code {c}); see its logs"),
                _ => "the container keeps stopping; see its logs".into(),
            });
        }
        Some("CreateContainerConfigError") => {
            return Some(format!("the container cannot be set up: {}", if msg.is_empty() { "is every secret value set?" } else { msg }));
        }
        _ => {}
    }
    let cond = p["status"]["conditions"].as_array()?.iter().find(|c| c["type"] == "PodScheduled" && c["status"] == "False")?;
    let m = cond["message"].as_str().unwrap_or("");
    Some(format!("no node can run it yet: {m}"))
}

/// The state of an app from its Deployment (None: not there) and its pods.
pub fn app_status(deployment: Option<&Value>, pods: &[Value]) -> AppStatus {
    let Some(d) = deployment else {
        return AppStatus {
            state: "missing",
            reason: Some("its Deployment is not there; save the app again to make it".into()),
            revision: None,
            ready: 0,
            wanted: 0,
        };
    };
    let revision = d["metadata"]["annotations"][REVISION].as_str().and_then(|r| r.parse().ok());
    let wanted = d["spec"]["replicas"].as_u64().unwrap_or(1) as u32;
    let st = &d["status"];
    let ready = st["readyReplicas"].as_u64().unwrap_or(0) as u32;
    let updated = st["updatedReplicas"].as_u64().unwrap_or(0) as u32;
    let total = st["replicas"].as_u64().unwrap_or(0) as u32;
    let s = |state, reason: Option<String>| AppStatus { state, reason, revision, ready, wanted };
    if wanted == 0 {
        return if total == 0 { s("stopped", None) } else { s("deploying", Some("stopping".into())) };
    }
    let conditions = st["conditions"].as_array().cloned().unwrap_or_default();
    let cond = |t: &str| conditions.iter().find(|c| c["type"] == t);
    if let Some(c) = cond("ReplicaFailure").filter(|c| c["status"] == "True") {
        let m = c["message"].as_str().unwrap_or("");
        let reason = if m.contains("exceeded quota") { format!("the team's quota is used up: {m}") } else { m.to_string() };
        return s("failed", Some(reason));
    }
    let current: Vec<&Value> = pods
        .iter()
        .filter(|p| p["metadata"]["annotations"][REVISION].as_str().and_then(|r| r.parse::<i32>().ok()) == revision)
        .collect();
    if let Some(problem) = current.iter().find_map(|p| pod_problem(p)) {
        return s(if ready > 0 { "degraded" } else { "failed" }, Some(problem));
    }
    if cond("Progressing").is_some_and(|c| c["status"] == "False" && c["reason"] == "ProgressDeadlineExceeded") {
        return s("failed", Some(format!("the rollout did not finish in {} minutes", PROGRESS_DEADLINE / 60)));
    }
    let observed = st["observedGeneration"].as_i64().unwrap_or(0) >= d["metadata"]["generation"].as_i64().unwrap_or(0);
    if !observed || updated < wanted || total > wanted {
        return s("deploying", Some(format!("{updated} of {wanted} replicas on the new revision")));
    }
    if ready >= wanted {
        s("running", None)
    } else if ready > 0 {
        s("degraded", Some(format!("{ready} of {wanted} replicas ready")))
    } else {
        s("deploying", Some("waiting for the first replica to be ready".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspaces::tests_support;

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

    fn spec(v: Value) -> Spec {
        let mut base = json!({ "image": "r/ai-apps-data/hello:v1" });
        for (k, x) in v.as_object().unwrap() {
            base[k] = x.clone();
        }
        serde_json::from_value(base).unwrap()
    }

    #[test]
    fn the_namespace_is_closed_and_bounded() {
        let o = namespace_objects(&cfg(), "data", "ai-apps-data", &["r/ai-apps-data/".into()], &tests_support::team(), false);
        assert_eq!(o.namespace["metadata"]["labels"][APPS_LABEL], "data");
        assert_eq!(o.namespace["metadata"]["labels"]["pod-security.kubernetes.io/enforce"], "restricted");
        assert_eq!(o.namespace["metadata"]["annotations"][REGISTRIES], "r/ai-apps-data/");
        let by = |name: &str| o.namespaced.iter().find(|x| x["metadata"]["name"] == name).unwrap().clone();
        let q = by("catalyx-apps");
        assert_eq!(q["spec"]["hard"]["requests.cpu"], "8");
        assert_eq!(q["spec"]["hard"]["persistentvolumeclaims"], "0");
        assert_eq!(by("catalyx-api-apps")["roleRef"]["name"], "catalyx-apps");
        assert_eq!(by("catalyx-api-apps")["subjects"][0]["namespace"], "ai");
        assert_eq!(by("catalyx-default-deny")["spec"]["policyTypes"], json!(["Ingress", "Egress"]));
        // DNS only to pods of the cluster, never to an address outside it.
        let dns = by("catalyx-dns");
        assert_eq!(dns["spec"]["egress"][0]["to"], json!([{ "namespaceSelector": {} }]));
        assert_eq!(dns["spec"]["egress"][0]["ports"].as_array().unwrap().len(), 4);
        let gw = by("catalyx-from-gateway");
        assert_eq!(gw["spec"]["ingress"][0]["from"][0]["podSelector"]["matchLabels"]["app.kubernetes.io/name"], "catalyx-gateway");
        assert_eq!(gw["spec"]["ingress"][0]["from"][0]["namespaceSelector"]["matchLabels"]["kubernetes.io/metadata.name"], "ai");
        for x in &o.namespaced {
            assert_eq!(x["metadata"]["namespace"], "ai-apps-data");
            assert!(crate::kube::paths::of(x).is_some(), "{}", x["kind"]);
        }
        let archived = namespace_objects(&cfg(), "data", "ai-apps-data", &[], &tests_support::team(), true);
        assert_eq!(archived.namespaced[0]["spec"]["hard"]["pods"], "0");
    }

    #[test]
    fn an_app_connects_to_the_platform_only() {
        let p = egress_policy(&cfg(), "ai-apps-data", "hello");
        assert_eq!(p["metadata"]["name"], "hello-egress");
        assert_eq!(p["spec"]["policyTypes"], json!(["Egress"]));
        assert_eq!(p["spec"]["podSelector"]["matchLabels"][APP_LABEL], "hello");
        let r = &p["spec"]["egress"];
        assert_eq!(r.as_array().unwrap().len(), 2, "LiteLLM and Keycloak, nothing else (DNS apart)");
        assert_eq!(r[0]["to"][0]["namespaceSelector"]["matchLabels"]["kubernetes.io/metadata.name"], "ai-litellm");
        assert_eq!(r[0]["to"][0]["podSelector"]["matchLabels"]["app.kubernetes.io/name"], "catalyx-litellm");
        assert_eq!(r[0]["ports"][0]["port"], 4000);
        assert_eq!(r[1]["to"][0]["namespaceSelector"]["matchLabels"]["kubernetes.io/metadata.name"], "ai");
        assert_eq!(r[1]["to"][0]["podSelector"]["matchLabels"]["app.kubernetes.io/name"], "catalyx-keycloak");
        assert_eq!(r[1]["ports"][0]["port"], 8080);
        assert!(r.as_array().unwrap().iter().all(|x| x["to"][0].get("ipBlock").is_none()));
        assert!(crate::kube::paths::of(&p).is_some());
    }

    #[test]
    fn an_app_meets_the_admission_policies() {
        let s = spec(json!({ "env": { "MODE": "prod" }, "secretEnv": ["TOKEN"] }));
        let o = app_objects(&cfg(), "ai-apps-data", "hello", Protocol::Http, 3, &s);
        assert_eq!(o.len(), 2, "no autoscaler for one replica");
        let d = &o[0];
        assert_eq!(d["spec"]["replicas"], 1);
        assert_eq!(d["metadata"]["annotations"][REVISION], "3");
        let pod = &d["spec"]["template"]["spec"];
        assert_eq!(d["spec"]["template"]["metadata"]["annotations"][REVISION], "3");
        assert_eq!(pod["securityContext"]["runAsNonRoot"], true);
        assert_eq!(pod["automountServiceAccountToken"], false);
        let c = &pod["containers"][0];
        assert_eq!(c["securityContext"]["allowPrivilegeEscalation"], false);
        assert_eq!(c["resources"]["limits"]["cpu"], "250m");
        assert_eq!(c["resources"]["limits"]["memory"], "256Mi");
        assert_eq!(c["env"][1]["valueFrom"]["secretKeyRef"]["name"], "hello-env");
        assert!(pod.get("hostNetwork").is_none());
        // A read-only image; /tmp in memory, never a host path or a claim.
        assert_eq!(c["securityContext"]["readOnlyRootFilesystem"], true);
        assert_eq!(c["volumeMounts"][0]["mountPath"], "/tmp");
        assert_eq!(pod["volumes"], json!([{ "name": "tmp", "emptyDir": { "medium": "Memory", "sizeLimit": "64Mi" } }]));
        assert_eq!(o[1]["spec"]["type"], "ClusterIP");
        assert_eq!(o[1]["spec"]["ports"][0]["port"], 80);
        assert!(o[1]["spec"]["ports"][0].get("appProtocol").is_none());
        // Without a health path, ready is the port; no metrics port, no scrape.
        assert_eq!(c["readinessProbe"]["tcpSocket"]["port"], "http");
        assert_eq!(c["ports"].as_array().unwrap().len(), 1);
        assert!(d["spec"]["template"]["metadata"]["annotations"].get("prometheus.io/scrape").is_none());
    }

    #[test]
    fn health_and_metrics_stay_inside() {
        let s = spec(json!({ "healthPath": "/healthz", "metricsPath": "/metrics", "metricsPort": 9090 }));
        let o = app_objects(&cfg(), "n", "a", Protocol::Http, 1, &s);
        let c = &o[0]["spec"]["template"]["spec"]["containers"][0];
        assert_eq!(c["readinessProbe"]["httpGet"], json!({ "path": "/healthz", "port": "http" }));
        assert_eq!(c["livenessProbe"]["httpGet"]["path"], "/healthz");
        assert_eq!(c["ports"][1], json!({ "name": "metrics", "containerPort": 9090, "protocol": "TCP" }));
        let a = &o[0]["spec"]["template"]["metadata"]["annotations"];
        assert_eq!((&a["prometheus.io/scrape"], &a["prometheus.io/port"], &a["prometheus.io/path"]), (&json!("true"), &json!("9090"), &json!("/metrics")));
        // The Service offers only the app's port: the metrics are never public.
        assert_eq!(o[1]["spec"]["ports"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn scaling_gpus_and_grpc() {
        let s = spec(json!({ "minReplicas": 2, "maxReplicas": 5, "gpu": 1 }));
        let o = app_objects(&cfg(), "n", "a", Protocol::Grpc, 1, &s);
        assert!(o[0]["spec"].get("replicas").is_none(), "the autoscaler owns replicas");
        assert_eq!(o[2]["kind"], "HorizontalPodAutoscaler");
        assert_eq!(o[2]["spec"]["minReplicas"], 2);
        assert_eq!(o[0]["spec"]["strategy"]["rollingUpdate"]["maxSurge"], 0);
        assert_eq!(o[0]["spec"]["template"]["spec"]["containers"][0]["resources"]["limits"]["nvidia.com/gpu"], "1");
        assert_eq!(o[1]["spec"]["ports"][0]["appProtocol"], "kubernetes.io/h2c");
        let h = &o[2]["spec"];
        assert_eq!(h["metrics"], json!([{ "type": "Resource", "resource": { "name": "cpu", "target": { "type": "Utilization", "averageUtilization": 70 } } }]));
        assert_eq!(h["behavior"]["scaleDown"]["stabilizationWindowSeconds"], 300);
        let mem = app_objects(&cfg(), "n", "a", Protocol::Http, 1, &spec(json!({ "minReplicas": 1, "maxReplicas": 3, "targetCpu": null, "targetMemory": 80, "scaleDownSeconds": 60 })));
        let h = &mem[2]["spec"];
        assert_eq!(h["metrics"].as_array().unwrap().len(), 1);
        assert_eq!(h["metrics"][0]["resource"]["name"], "memory");
        assert_eq!(h["metrics"][0]["resource"]["target"]["averageUtilization"], 80);
        assert_eq!(h["behavior"]["scaleDown"]["stabilizationWindowSeconds"], 60);
        let stopped = app_objects(&cfg(), "n", "a", Protocol::Http, 1, &spec(json!({ "minReplicas": 0, "maxReplicas": 3 })));
        assert_eq!(stopped.len(), 2);
        assert_eq!(stopped[0]["spec"]["replicas"], 0);
    }

    #[test]
    fn requests_scale_through_keda() {
        let s = spec(json!({ "minReplicas": 2, "maxReplicas": 8, "targetMemory": 80, "targetRequests": 50, "scaleDownSeconds": 120 }));
        let o = app_objects(&cfg(), "ai-apps-data", "hello", Protocol::Http, 1, &s);
        assert_eq!(o.len(), 3, "one autoscaler: the ScaledObject, no HPA of ours");
        assert!(o[0]["spec"].get("replicas").is_none(), "KEDA's HPA owns replicas");
        let so = &o[2];
        assert_eq!((so["apiVersion"].as_str(), so["kind"].as_str()), (Some("keda.sh/v1alpha1"), Some("ScaledObject")));
        assert_eq!(crate::kube::paths::of(so).unwrap(), "/apis/keda.sh/v1alpha1/namespaces/ai-apps-data/scaledobjects/hello");
        let sp = &so["spec"];
        assert_eq!(sp["scaleTargetRef"]["name"], "hello");
        assert_eq!((sp["minReplicaCount"].as_u64(), sp["maxReplicaCount"].as_u64()), (Some(2), Some(8)));
        assert_eq!(sp["advanced"]["horizontalPodAutoscalerConfig"]["behavior"]["scaleDown"]["stabilizationWindowSeconds"], 120);
        assert!(sp.get("fallback").is_none() && sp.get("idleReplicaCount").is_none(), "never to zero, never a fixed fallback");
        let t = sp["triggers"].as_array().unwrap();
        assert_eq!(t.len(), 3, "CPU (70 by default), memory and requests");
        assert_eq!(t[0], json!({ "type": "cpu", "metricType": "Utilization", "metadata": { "value": "70" } }));
        assert_eq!(t[1]["metadata"]["value"], "80");
        let r = &t[2];
        assert_eq!((r["type"].as_str(), r["metricType"].as_str()), (Some("prometheus"), Some("AverageValue")));
        assert_eq!(r["metadata"]["serverAddress"], "http://catalyx-prometheus.ai-observability.svc:9090");
        assert_eq!(r["metadata"]["threshold"], "50");
        assert_eq!(
            r["metadata"]["query"],
            "sum(rate(envoy_cluster_upstream_rq_total{namespace=\"ai\",envoy_cluster_name=\"service-hello\"}[1m])) or vector(0)"
        );
        assert!(r.get("authenticationRef").is_none(), "no credentials: the policy refuses them");
        // Without the requests target, or with a fixed count, it is the HPA as before.
        let cpu = app_objects(&cfg(), "n", "a", Protocol::Http, 1, &spec(json!({ "minReplicas": 1, "maxReplicas": 3 })));
        assert_eq!(cpu[2]["kind"], "HorizontalPodAutoscaler");
        let fixed = app_objects(&cfg(), "n", "a", Protocol::Http, 1, &spec(json!({ "minReplicas": 2, "maxReplicas": 2, "targetRequests": 50 })));
        assert_eq!(fixed.len(), 2);
    }

    fn dep(replicas: u64, status: Value) -> Value {
        json!({ "metadata": { "generation": 2, "annotations": { REVISION: "2" } }, "spec": { "replicas": replicas }, "status": status })
    }

    fn pod(rev: &str, waiting: Option<(&str, &str)>) -> Value {
        let state = match waiting {
            Some((r, m)) => json!({ "waiting": { "reason": r, "message": m } }),
            None => json!({ "running": {} }),
        };
        json!({ "metadata": { "name": "p", "annotations": { REVISION: rev } }, "status": { "phase": "Pending", "containerStatuses": [ { "ready": false, "restartCount": 4, "state": state, "lastState": { "terminated": { "exitCode": 1 } } } ] } })
    }

    #[test]
    fn states_people_can_act_on() {
        assert_eq!(app_status(None, &[]).state, "missing");
        let ok = json!({ "observedGeneration": 2, "replicas": 2, "updatedReplicas": 2, "readyReplicas": 2 });
        assert_eq!(app_status(Some(&dep(2, ok)), &[]).state, "running");
        assert_eq!(app_status(Some(&dep(0, json!({}))), &[]).state, "stopped");
        let rolling = json!({ "observedGeneration": 2, "replicas": 3, "updatedReplicas": 1, "readyReplicas": 2 });
        assert_eq!(app_status(Some(&dep(2, rolling.clone())), &[]).state, "deploying");
        let pull = app_status(Some(&dep(2, rolling)), &[pod("2", Some(("ImagePullBackOff", "not found")))]);
        assert_eq!((pull.state, pull.reason.as_deref()), ("degraded", Some("the image cannot be pulled: not found")));
        let fresh = json!({ "observedGeneration": 2, "replicas": 1, "updatedReplicas": 1, "readyReplicas": 0 });
        let crash = app_status(Some(&dep(1, fresh.clone())), &[pod("2", Some(("CrashLoopBackOff", "")))]);
        assert_eq!(crash.state, "failed");
        assert!(crash.reason.unwrap().contains("exit code 1"));
        // An old revision's crashing pod is not the new one's problem.
        assert_eq!(app_status(Some(&dep(1, fresh)), &[pod("1", Some(("CrashLoopBackOff", "")))]).state, "deploying");
        let quota = json!({ "observedGeneration": 2, "conditions": [ { "type": "ReplicaFailure", "status": "True", "message": "pods \"a\" is forbidden: exceeded quota: catalyx-apps" } ] });
        let q = app_status(Some(&dep(1, quota)), &[]);
        assert_eq!(q.state, "failed");
        assert!(q.reason.unwrap().starts_with("the team's quota is used up"));
        let late = json!({ "observedGeneration": 2, "replicas": 1, "updatedReplicas": 1, "conditions": [ { "type": "Progressing", "status": "False", "reason": "ProgressDeadlineExceeded" } ] });
        assert_eq!(app_status(Some(&dep(1, late)), &[]).state, "failed");
    }

    #[test]
    fn pods_as_people_see_them() {
        let v = pod_view(&pod("2", Some(("ErrImagePull", "x"))));
        assert_eq!((v.revision, v.restarts, v.reason.as_deref(), v.ready), (Some(2), 4, Some("ErrImagePull"), false));
    }
}
