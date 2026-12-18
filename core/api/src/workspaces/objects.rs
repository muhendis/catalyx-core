//! The Kubernetes objects of a workspace and of a notebook, as plain JSON. Pure functions: the
//! reconciler and the API decide when to send them, and the tests check them without a cluster.

use serde::Serialize;
use serde_json::{Map, Value, json};

use super::{MANAGED_LABEL, MANAGER, OWNER_LABEL, STOPPED, Limits, Settings, WORKSPACE_LABEL, WsConfig, store::Image};
use crate::quantity;

/// A home volume to keep in a workspace: one per person who is or was a member.
#[derive(Debug, Clone)]
pub struct Home {
    pub pvc: String,
    pub size: String,
    pub person_sub: String,
    pub person_name: String,
}

/// A member Kubeflow must admit: their email (Kubeflow's user id) and Kubeflow role.
#[derive(Debug, Clone)]
pub struct Binding {
    pub email: String,
    /// admin, edit or view (Kubeflow's ClusterRoles kubeflow-admin, -edit, -view).
    pub role: &'static str,
}

/// Everything the reconciler applies for one workspace.
pub struct WorkspaceObjects {
    pub profile: Value,
    /// Labels and annotations of the namespace the profile controller makes.
    pub namespace: Value,
    /// Applied with server-side apply; RoleBindings and AuthorizationPolicies carrying our label and
    /// missing here are removed.
    pub namespaced: Vec<Value>,
    /// Created when missing, grown when smaller, never shrunk or deleted here.
    pub volumes: Vec<Value>,
}

/// The Catalyx role in a workspace → Kubeflow's.
pub fn kubeflow_role(role: &str) -> Option<&'static str> {
    match role {
        "lead" => Some("admin"),
        "member" => Some("edit"),
        "viewer" => Some("view"),
        _ => None,
    }
}

/// The name Kubeflow's KFAM gives a contributor's RoleBinding and AuthorizationPolicy, so the
/// dashboard lists Catalyx-made members like its own (kubeflow/kubeflow components/access-management,
/// getBindingName): "user-<email with every run of non-alphanumerics as ->-clusterrole-<role>".
pub fn kfam_name(email: &str, role: &str) -> String {
    let raw = format!("User-{}-ClusterRole-{role}", email).to_lowercase();
    let mut out = String::new();
    for c in raw.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    out
}

fn labels(kind: &str) -> Value {
    json!({ MANAGED_LABEL: MANAGER, WORKSPACE_LABEL: kind })
}

fn add_cpu(a: &str, b: &str) -> String {
    quantity::cpu_string(quantity::cpu_milli(a).unwrap_or(0) + quantity::cpu_milli(b).unwrap_or(0))
}

fn add_bytes(items: &[&str]) -> String {
    quantity::bytes_string(items.iter().map(|q| quantity::bytes(q).unwrap_or(0)).sum())
}

/// The objects of one workspace.
///
/// - `limits`: the workspace's limits (plan and its exception): the quota.
/// - `ceiling`: the largest per-notebook limits anyone there has: the admission policy's bounds.
/// - `owner`: the Profile owner; None keeps the owner an adopted profile already has.
#[allow(clippy::too_many_arguments)]
pub fn workspace_objects(
    cfg: &WsConfig,
    kind: &str,
    namespace: &str,
    owner: Option<&str>,
    limits: &Limits,
    ceiling: &Limits,
    images: &[Image],
    settings: &Settings,
    homes: &[Home],
    bindings: &[Binding],
) -> WorkspaceObjects {
    let o = &settings.quota_overhead;
    let shared = limits.has_shared() && kind == "team";
    let mut storage: Vec<&str> = homes.iter().map(|h| h.size.as_str()).collect();
    if shared {
        storage.push(&limits.shared_size);
    }
    storage.push(&o.storage);
    let volumes_count = homes.len() as u32 + u32::from(shared) + o.volumes;
    let hard = json!({
        "requests.cpu": add_cpu(&limits.total_cpu, &o.cpu),
        "requests.memory": add_bytes(&[&limits.total_memory, &o.memory]),
        "requests.nvidia.com/gpu": limits.total_gpu.to_string(),
        "requests.storage": add_bytes(&storage),
        "persistentvolumeclaims": volumes_count.to_string(),
        "count/notebooks.kubeflow.org": limits.total_notebooks.to_string(),
    });
    let mut spec = json!({ "resourceQuotaSpec": { "hard": hard } });
    if let Some(owner) = owner {
        spec["owner"] = json!({ "kind": "User", "name": owner });
    }
    let profile = json!({
        "apiVersion": "kubeflow.org/v1",
        "kind": "Profile",
        "metadata": { "name": namespace, "labels": labels(kind) },
        "spec": spec,
    });

    // The admission policy catalyx-notebooks reads these (addons/kubeflow/overlay/catalyx-workspaces.yaml).
    let allowed: Vec<&str> = images
        .iter()
        .filter(|i| i.enabled && ceiling.images.contains(&i.key))
        .map(|i| i.image.as_str())
        .collect();
    let ns = json!({
        "apiVersion": "v1",
        "kind": "Namespace",
        "metadata": {
            "name": namespace,
            "labels": { WORKSPACE_LABEL: kind },
            "annotations": {
                "catalyx.io/max-cpu": ceiling.cpu_per_notebook,
                "catalyx.io/max-memory": ceiling.memory_per_notebook,
                "catalyx.io/max-gpu": ceiling.gpu_per_notebook.to_string(),
                "catalyx.io/images": allowed.join(","),
            },
        },
    });

    let meta = |name: &str| json!({ "name": name, "namespace": namespace, "labels": labels(kind) });
    let (api_ns, api_sa) = cfg.api_account();
    let mut namespaced = vec![
        // The cluster's Istio CNI runs through Multus (D54): pods with Istio's proxy need this network.
        json!({ "apiVersion": "k8s.cni.cncf.io/v1", "kind": "NetworkAttachmentDefinition", "metadata": meta("istio-cni") }),
        // Notebook images run as user 1000, some model servers as fixed UIDs (D52).
        json!({
            "apiVersion": "rbac.authorization.k8s.io/v1", "kind": "RoleBinding", "metadata": meta("catalyx-scc-nonroot-v2"),
            "roleRef": { "apiGroup": "rbac.authorization.k8s.io", "kind": "ClusterRole", "name": "system:openshift:scc:nonroot-v2" },
            "subjects": [
                { "kind": "ServiceAccount", "name": "default-editor", "namespace": namespace },
                { "kind": "ServiceAccount", "name": "default", "namespace": namespace },
            ],
        }),
        // A quota on CPU and memory refuses pods without requests; these are their defaults.
        json!({
            "apiVersion": "v1", "kind": "LimitRange", "metadata": meta("catalyx-default-requests"),
            "spec": { "limits": [ { "type": "Container", "defaultRequest": { "cpu": "100m", "memory": "256Mi" } } ] },
        }),
        // The API may manage Notebooks here, and only here (ClusterRole catalyx-notebooks).
        json!({
            "apiVersion": "rbac.authorization.k8s.io/v1", "kind": "RoleBinding", "metadata": meta("catalyx-api-notebooks"),
            "roleRef": { "apiGroup": "rbac.authorization.k8s.io", "kind": "ClusterRole", "name": "catalyx-notebooks" },
            "subjects": [ { "kind": "ServiceAccount", "name": api_sa, "namespace": api_ns } ],
        }),
    ];
    if kind == "team" {
        // Only LiteLLM reaches a team's models (D56).
        namespaced.push(json!({
            "apiVersion": "security.istio.io/v1beta1", "kind": "AuthorizationPolicy", "metadata": meta("catalyx-models-from-litellm"),
            "spec": { "action": "ALLOW", "selector": { "matchLabels": { "component": "predictor" } }, "rules": [ {} ] },
        }));
        namespaced.push(json!({
            "apiVersion": "networking.k8s.io/v1", "kind": "NetworkPolicy", "metadata": meta("catalyx-models-from-litellm"),
            "spec": {
                "podSelector": { "matchExpressions": [ { "key": "serving.kserve.io/inferenceservice", "operator": "Exists" } ] },
                "policyTypes": ["Ingress"],
                "ingress": [ { "from": [ { "namespaceSelector": { "matchLabels": { "kubernetes.io/metadata.name": cfg.litellm_namespace } } } ] } ],
            },
        }));
        // Prometheus reads the models' Istio proxies, port 15020 only (as in addons/kubeflow/models-namespace.yaml).
        namespaced.push(json!({
            "apiVersion": "networking.k8s.io/v1", "kind": "NetworkPolicy", "metadata": meta("catalyx-metrics-from-prometheus"),
            "spec": {
                "podSelector": { "matchExpressions": [ { "key": "serving.kserve.io/inferenceservice", "operator": "Exists" } ] },
                "policyTypes": ["Ingress"],
                "ingress": [ {
                    "from": [ {
                        "namespaceSelector": { "matchLabels": { "kubernetes.io/metadata.name": cfg.observability_namespace } },
                        "podSelector": { "matchLabels": { "app.kubernetes.io/name": "catalyx-prometheus" } },
                    } ],
                    "ports": [ { "protocol": "TCP", "port": 15020 } ],
                } ],
            },
        }));
    }
    for b in bindings {
        let name = kfam_name(&b.email, b.role);
        let mut m = meta(&name);
        m["annotations"] = json!({ "user": b.email, "role": b.role });
        namespaced.push(json!({
            "apiVersion": "rbac.authorization.k8s.io/v1", "kind": "RoleBinding", "metadata": m.clone(),
            "roleRef": { "apiGroup": "rbac.authorization.k8s.io", "kind": "ClusterRole", "name": format!("kubeflow-{}", b.role) },
            "subjects": [ { "apiGroup": "rbac.authorization.k8s.io", "kind": "User", "name": b.email } ],
        }));
        namespaced.push(json!({
            "apiVersion": "security.istio.io/v1beta1", "kind": "AuthorizationPolicy", "metadata": m,
            "spec": { "rules": [ {
                "from": [ { "source": { "principals": [ cfg.gateway_principal, "cluster.local/ns/kubeflow/sa/ml-pipeline-ui" ] } } ],
                "when": [ { "key": "request.headers[kubeflow-userid]", "values": [ b.email ] } ],
            } ] },
        }));
    }

    let mut volumes = Vec::new();
    for h in homes {
        volumes.push(volume(namespace, kind, &h.pvc, &h.size, "ReadWriteOnce", &settings.home_storage_class, Some(h)));
    }
    if shared {
        volumes.push(volume(
            namespace,
            kind,
            "team-shared",
            &limits.shared_size,
            &settings.shared_access_mode,
            &settings.shared_storage_class,
            None,
        ));
    }
    WorkspaceObjects { profile, namespace: ns, namespaced, volumes }
}

fn volume(namespace: &str, kind: &str, name: &str, size: &str, mode: &str, class: &str, home: Option<&Home>) -> Value {
    let mut labels = labels(kind);
    // Selected by the platform's backups (OADP/Velero) and the nightly snapshots.
    labels["catalyx.io/backup"] = json!("true");
    let mut annotations = Map::new();
    if let Some(h) = home {
        labels["catalyx.io/person"] = json!(h.person_sub);
        annotations.insert("catalyx.io/person-name".into(), json!(h.person_name));
    }
    let mut spec = json!({ "accessModes": [mode], "resources": { "requests": { "storage": size } } });
    if !class.is_empty() {
        spec["storageClassName"] = json!(class);
    }
    json!({
        "apiVersion": "v1", "kind": "PersistentVolumeClaim",
        "metadata": { "name": name, "namespace": namespace, "labels": labels, "annotations": annotations },
        "spec": spec,
    })
}

/// What a person asks for when making a notebook, after the checks.
pub struct NotebookRequest<'a> {
    pub name: &'a str,
    pub image: &'a Image,
    pub cpu_milli: u64,
    pub memory_bytes: u64,
    pub gpu: u32,
}

/// A Notebook the way Kubeflow's own notebooks page makes one: limits 1.2 times the requests, a
/// shared-memory volume, the profile's default-editor account. Its disks are the person's home and,
/// in a team, the shared volume; it has none of its own, so deleting it deletes no data.
pub fn notebook(namespace: &str, req: &NotebookRequest, owner_sub: &str, owner_email: &str, home_pvc: &str, shared: bool) -> Value {
    let limit_cpu = req.cpu_milli * 12 / 10;
    let limit_mem = req.memory_bytes / 10 * 12;
    let mut resources = json!({
        "requests": { "cpu": quantity::cpu_string(req.cpu_milli), "memory": quantity::bytes_string(req.memory_bytes) },
        "limits": { "cpu": quantity::cpu_string(limit_cpu), "memory": limit_mem.to_string() },
    });
    if req.gpu > 0 {
        resources["limits"]["nvidia.com/gpu"] = json!(req.gpu.to_string());
    }
    let mut mounts = vec![
        json!({ "name": "home", "mountPath": "/home/jovyan" }),
        json!({ "name": "dshm", "mountPath": "/dev/shm" }),
    ];
    let mut volumes = vec![
        json!({ "name": "home", "persistentVolumeClaim": { "claimName": home_pvc } }),
        json!({ "name": "dshm", "emptyDir": { "medium": "Memory" } }),
    ];
    if shared {
        mounts.push(json!({ "name": "shared", "mountPath": "/home/jovyan/shared" }));
        volumes.push(json!({ "name": "shared", "persistentVolumeClaim": { "claimName": "team-shared" } }));
    }
    let mut annotations = json!({
        "notebooks.kubeflow.org/creator": owner_email,
        "catalyx.io/image": req.image.key,
    });
    if req.image.kind == "vscode" {
        annotations["notebooks.kubeflow.org/server-type"] = json!("group-one");
        annotations["notebooks.kubeflow.org/http-rewrite-uri"] = json!("/");
    } else {
        annotations["notebooks.kubeflow.org/server-type"] = json!("jupyter");
    }
    json!({
        "apiVersion": "kubeflow.org/v1",
        "kind": "Notebook",
        "metadata": {
            "name": req.name,
            "namespace": namespace,
            "labels": { "app": req.name, OWNER_LABEL: owner_sub },
            "annotations": annotations,
        },
        "spec": { "template": { "spec": {
            "serviceAccountName": "default-editor",
            "containers": [ {
                "name": req.name,
                "image": req.image.image,
                "imagePullPolicy": "IfNotPresent",
                "resources": resources,
                "volumeMounts": mounts,
            } ],
            "volumes": volumes,
        } } },
    })
}

/// A notebook as people see it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotebookView {
    pub name: String,
    pub namespace: String,
    pub owner_sub: Option<String>,
    pub owner: Option<String>,
    pub kind: String,
    pub image: String,
    pub image_key: Option<String>,
    pub cpu: Option<String>,
    pub memory: Option<String>,
    pub gpu: u32,
    /// running, starting, stopped, stopping or error.
    pub status: String,
    pub message: Option<String>,
    pub url: String,
    pub created_at: Option<String>,
    pub volumes: Vec<String>,
}

pub fn view(nb: &Value, notebooks_url: &str) -> NotebookView {
    let md = &nb["metadata"];
    let ns = md["namespace"].as_str().unwrap_or_default().to_string();
    let name = md["name"].as_str().unwrap_or_default().to_string();
    let c = &nb["spec"]["template"]["spec"]["containers"][0];
    let ann = &md["annotations"];
    let stopped = ann.get(STOPPED).is_some();
    let ready = nb["status"]["readyReplicas"].as_i64().unwrap_or(0) > 0;
    let waiting = &nb["status"]["containerState"]["waiting"];
    let (status, message) = match (stopped, ready) {
        (true, true) => ("stopping", None),
        (true, false) => ("stopped", None),
        (false, true) => ("running", None),
        (false, false) => match waiting["reason"].as_str() {
            Some(r @ ("ErrImagePull" | "ImagePullBackOff" | "CrashLoopBackOff" | "CreateContainerConfigError" | "InvalidImageName")) => {
                ("error", Some(format!("{r}: {}", waiting["message"].as_str().unwrap_or(""))))
            }
            _ => ("starting", nb["status"]["conditions"].as_array().and_then(|c| c.last()).and_then(|c| c["message"].as_str()).map(str::to_string)),
        },
    };
    let kind = if ann["notebooks.kubeflow.org/server-type"].as_str() == Some("group-one") { "vscode" } else { "jupyter" };
    let volumes = nb["spec"]["template"]["spec"]["volumes"]
        .as_array()
        .map(|v| v.iter().filter_map(|v| v["persistentVolumeClaim"]["claimName"].as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    NotebookView {
        url: format!("{notebooks_url}/notebook/{ns}/{name}/"),
        name,
        namespace: ns,
        owner_sub: md["labels"][OWNER_LABEL].as_str().map(str::to_string),
        owner: ann["notebooks.kubeflow.org/creator"].as_str().map(str::to_string),
        kind: kind.into(),
        image: c["image"].as_str().unwrap_or_default().to_string(),
        image_key: ann["catalyx.io/image"].as_str().map(str::to_string),
        cpu: c["resources"]["requests"]["cpu"].as_str().map(str::to_string),
        memory: c["resources"]["requests"]["memory"].as_str().map(str::to_string),
        gpu: c["resources"]["limits"]["nvidia.com/gpu"].as_str().and_then(|g| g.parse().ok()).unwrap_or(0),
        status: status.into(),
        message,
        created_at: md["creationTimestamp"].as_str().map(str::to_string),
        volumes,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspaces::{Overhead, tests_support};

    fn cfg() -> WsConfig {
        WsConfig {
            release_namespace: "ai-platform-poc".into(),
            kubeflow_url: "https://kf.example.com".into(),
            notebooks_url: "https://nb.example.com".into(),
            litellm_namespace: "ai-platform-poc-litellm".into(),
            observability_namespace: "ai-platform-poc-observability".into(),
            gateway_principal: "cluster.local/ns/kubeflow/sa/kubeflow-ingressgateway".into(),
            reconcile_seconds: 30,
        }
    }

    fn settings() -> Settings {
        Settings {
            four_eyes: false,
            home_storage_class: String::new(),
            shared_storage_class: "cephfs".into(),
            shared_access_mode: "ReadWriteMany".into(),
            quota_overhead: Overhead { cpu: "1".into(), memory: "2Gi".into(), storage: "10Gi".into(), volumes: 5 },
        }
    }

    fn images() -> Vec<Image> {
        vec![
            Image { key: "jupyter-scipy".into(), name: "JupyterLab".into(), kind: "jupyter".into(), image: "j:1".into(), enabled: true, sort: 1 },
            Image { key: "codeserver-python".into(), name: "VS Code".into(), kind: "vscode".into(), image: "c:1".into(), enabled: true, sort: 2 },
            Image { key: "off".into(), name: "Off".into(), kind: "jupyter".into(), image: "o:1".into(), enabled: false, sort: 3 },
        ]
    }

    #[test]
    fn kfam_names_match_kubeflow() {
        assert_eq!(kfam_name("Ayse.Yilmaz@example.com", "edit"), "user-ayse-yilmaz-example-com-clusterrole-edit");
        assert_eq!(kfam_name("a+b@x.io", "view"), "user-a-b-x-io-clusterrole-view");
    }

    #[test]
    fn team_workspace() {
        let mut team = tests_support::team();
        team.images.push("off".into());
        let homes = vec![
            Home { pvc: "home-ali".into(), size: "20Gi".into(), person_sub: "s1".into(), person_name: "ali".into() },
            Home { pvc: "home-ayse".into(), size: "50Gi".into(), person_sub: "s2".into(), person_name: "ayse".into() },
        ];
        let b = vec![Binding { email: "ali@x.io".into(), role: "admin" }, Binding { email: "ayse@x.io".into(), role: "edit" }];
        let o = workspace_objects(&cfg(), "team", "ai-platform-poc-ws-ml", None, &team, &team, &images(), &settings(), &homes, &b);
        let hard = &o.profile["spec"]["resourceQuotaSpec"]["hard"];
        assert_eq!(hard["requests.cpu"], "9");
        assert_eq!(hard["requests.memory"], "34Gi");
        assert_eq!(hard["requests.storage"], "180Gi"); // 20 + 50 + 100 shared + 10 overhead
        assert_eq!(hard["persistentvolumeclaims"], "8");
        assert_eq!(hard["count/notebooks.kubeflow.org"], "10");
        assert!(o.profile["spec"].get("owner").is_none(), "an adopted profile keeps its owner");
        assert_eq!(o.namespace["metadata"]["annotations"]["catalyx.io/images"], "j:1,c:1", "disabled images are not allowed");
        let names: Vec<&str> = o.namespaced.iter().map(|v| v["metadata"]["name"].as_str().unwrap()).collect();
        assert!(names.contains(&"catalyx-models-from-litellm"));
        let metrics = o.namespaced.iter().find(|v| v["metadata"]["name"] == "catalyx-metrics-from-prometheus").unwrap();
        assert_eq!(metrics["spec"]["ingress"][0]["from"][0]["namespaceSelector"]["matchLabels"]["kubernetes.io/metadata.name"], "ai-platform-poc-observability");
        assert_eq!(metrics["spec"]["ingress"][0]["ports"][0]["port"], 15020);
        assert!(names.contains(&"user-ayse-x-io-clusterrole-edit"));
        let ap = o.namespaced.iter().find(|v| v["kind"] == "AuthorizationPolicy" && v["metadata"]["name"] == "user-ali-x-io-clusterrole-admin").unwrap();
        assert_eq!(ap["spec"]["rules"][0]["when"][0]["values"][0], "ali@x.io");
        assert_eq!(ap["spec"]["rules"][0]["from"][0]["source"]["principals"][0], "cluster.local/ns/kubeflow/sa/kubeflow-ingressgateway");
        let rb = o.namespaced.iter().find(|v| v["kind"] == "RoleBinding" && v["metadata"]["name"] == "user-ali-x-io-clusterrole-admin").unwrap();
        assert_eq!(rb["roleRef"]["name"], "kubeflow-admin");
        assert_eq!(o.volumes.len(), 3);
        let shared = o.volumes.iter().find(|v| v["metadata"]["name"] == "team-shared").unwrap();
        assert_eq!(shared["spec"]["accessModes"][0], "ReadWriteMany");
        assert_eq!(shared["spec"]["storageClassName"], "cephfs");
        let home = o.volumes.iter().find(|v| v["metadata"]["name"] == "home-ali").unwrap();
        assert!(home["spec"].get("storageClassName").is_none(), "empty class = the cluster default");
        assert_eq!(home["metadata"]["labels"]["catalyx.io/backup"], "true");
    }

    #[test]
    fn personal_workspace_has_no_shared_volume_and_no_model_access() {
        let p = tests_support::personal();
        let homes = vec![Home { pvc: "home-ali".into(), size: "20Gi".into(), person_sub: "s1".into(), person_name: "ali".into() }];
        let o = workspace_objects(&cfg(), "personal", "ai-platform-poc-u-ali", Some("ali@x.io"), &p, &p, &images(), &settings(), &homes, &[]);
        assert_eq!(o.profile["spec"]["owner"]["name"], "ali@x.io");
        assert_eq!(o.volumes.len(), 1);
        assert!(o.namespaced.iter().all(|v| v["metadata"]["name"] != "catalyx-models-from-litellm"));
        assert_eq!(o.namespace["metadata"]["labels"][WORKSPACE_LABEL], "personal");
    }

    #[test]
    fn notebook_like_kubeflow_makes_it() {
        let img = &images()[1];
        let req = NotebookRequest { name: "code", image: img, cpu_milli: 500, memory_bytes: 1 << 30, gpu: 1 };
        let nb = notebook("ns", &req, "sub-1", "ali@x.io", "home-ali", true);
        let c = &nb["spec"]["template"]["spec"]["containers"][0];
        assert_eq!(c["resources"]["requests"]["cpu"], "500m");
        assert_eq!(c["resources"]["limits"]["cpu"], "600m");
        assert_eq!(c["resources"]["requests"]["memory"], "1Gi");
        assert_eq!(c["resources"]["limits"]["nvidia.com/gpu"], "1");
        assert_eq!(nb["metadata"]["annotations"]["notebooks.kubeflow.org/http-rewrite-uri"], "/");
        assert_eq!(nb["metadata"]["labels"][OWNER_LABEL], "sub-1");
        let v = view(&nb, "https://kf");
        assert_eq!(v.status, "starting");
        assert_eq!(v.kind, "vscode");
        assert_eq!(v.volumes, vec!["home-ali", "team-shared"]);
        assert_eq!(v.url, "https://kf/notebook/ns/code/");
        assert_eq!(v.gpu, 1);
    }

    #[test]
    fn notebook_status() {
        let img = &images()[0];
        let req = NotebookRequest { name: "n", image: img, cpu_milli: 500, memory_bytes: 1 << 30, gpu: 0 };
        let mut nb = notebook("ns", &req, "s", "e", "home", false);
        nb["status"] = json!({ "readyReplicas": 1 });
        assert_eq!(view(&nb, "").status, "running");
        nb["metadata"]["annotations"][STOPPED] = json!("2026-12-17T00:00:00Z");
        assert_eq!(view(&nb, "").status, "stopping");
        nb["status"] = json!({});
        assert_eq!(view(&nb, "").status, "stopped");
        nb["metadata"]["annotations"].as_object_mut().unwrap().remove(STOPPED);
        nb["status"] = json!({ "containerState": { "waiting": { "reason": "ImagePullBackOff", "message": "no such image" } } });
        let v = view(&nb, "");
        assert_eq!(v.status, "error");
        assert!(v.message.unwrap().contains("no such image"));
    }
}
