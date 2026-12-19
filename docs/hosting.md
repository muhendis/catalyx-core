# App and model hosting

The plan: developers deploy apps (REST, gRPC, MCP servers, A2A agents), classical ML models and LLMs from
Catalyx, and reach them through the platform's existing entry points. It runs in 11 steps, each tested and
documented before the next. This page holds the analysis of step 1, the dependency list, the blockers and
the decisions they need, and the progress of every step.

Status 2026-12-19: **step 1 done, decisions accepted (D74 to D92); step 3, the deployment core, built; step 4,
the Apps screen, built. Apps run as plain Kubernetes objects and models on KServe (D90, D91);
[how we go from here](#how-we-go-from-here-2026-12-19), [what that gives on this cluster](#what-app-and-model-hosting-offer-on-this-cluster).**
The cluster part of step 1 waits for the output of `core/scripts/hosting-preflight.sh`.

## Progress

| Step | What | State |
| --- | --- | --- |
| 1 | Existing platform analysis | Done; the cluster's answers wait for `core/scripts/hosting-preflight.sh` |
| 2 | Serving infrastructure | Apps as Deployments (D90); KServe 0.15 for models only (D91), Standard mode, no Knative; the apps' rights and policies: `catalyx-hosting.yaml`. Scaling on requests: KEDA (Red Hat's Custom Metrics Autoscaler) by `addons/keda/install.sh` (D89). From the platform team: OpenShift Serverless (scale to zero), model storage, GPU nodes |
| 3 | Deployment management core (API) | Built and unit-tested (`core/api/src/hosting/`, chart value `hosting`); waits for its first run on the cluster ([turn it on](#turn-it-on)) |
| 4 | App hosting: REST, gRPC, MCP, A2A | 4.1 the **Deployments** screen built ([below](#step-41-the-deployments-screen)), with models and LLMs as a preview form; safe defaults (D84) in progress: version tags, read-only file system, secret names and outgoing connections done; the form in sections with scaling modes, memory targets, a scale-down wait, health and metrics paths and a request limit (D85) done; who may call and digests next; the move to `InferenceService` (D86); Knative as a second runtime (D83) once the platform installs it; 4.2 gRPC, 4.3 MCP and 4.4 A2A after that |
| 5 | App hosting lifecycle | After step 4 |
| 6 | Classical ML hosting (KServe `InferenceService`) | After step 5; published through the gateway (D80) |
| 7 | LLM infrastructure | vLLM on KServe (D81); `LLMInferenceService` and llm-d blocked on this cluster |
| 8 | LLM hosting | vLLM `InferenceService`, registered in LiteLLM (D81) |
| 9 | Model hosting lifecycle | After steps 6 and 8 |
| 10 | Monitoring and security | Partly in place (observability add-on, audit log); extended per step |
| 11 | OpenShift validation | At the end of every step on the test cluster, in full at the end |

## How we go from here (2026-12-19)

A review of what was built, agreed with the owner: go carefully, prove each part on the cluster before the
next, and use what the cluster already has before adding anything.

**The logic.**

- *Prove before adding.* Nothing of hosting has run on the cluster yet. The next step is running the app path
  end to end there, not another feature.
- *Each tool where it earns its place.* Apps are plain Kubernetes objects (D90): KServe gives them nothing and
  would tie them to Kubeflow. Models are KServe `InferenceService`s, because KServe picks the runtime, loads
  the files and speaks the inference protocols (D88, D91).
- *Owned by the team, or shared by all.* An app and an ML model belong to one team: its namespace, its plan,
  its callers through the gateway. An LLM is shared: `<ns>-models`, GPUs from a platform pool, model hosts
  deploy it, every team calls it through LiteLLM (D91).
- *Nothing from the internet at run time.* Model files come from the platform's store (SeaweedFS now, the
  company's S3 later); Hugging Face models come in only through an admin-approved download in a sandbox pod, and
  every image from OpenShift's internal registry (D92).
- *Use what is installed.* SeaweedFS (model files), OpenShift's internal registry (every image), Loki (logs on screen), Grafana and
  Prometheus (per-app dashboards, scaling data), KEDA (requests, queues, D89), the Envoy gateway (canary by
  weight), the cluster's GitLab (CI builds images), the `catalyx-model-host` role.

**What the review found, and the answer.**

| Finding | Answer |
| --- | --- |
| Nothing ran on the cluster | Step 11 first, for apps: KEDA `plan`/`apply`, `hosting.enabled`, hello as an app, a load test that scales it |
| Apps on KServe add a dependency and no feature | D90: apps stay Deployments |
| The docs disagreed on where models run | D91: ML models in the team's apps namespace, LLMs in `<ns>-models` |
| No answer for where model files come from | D92: SeaweedFS (S3) now; Hugging Face through an approved download in a sandbox pod; images, the model runtimes too, from OpenShift's internal registry |
| Scaling on requests reacts in 1 to 2 minutes (30 s scrape, 2 min window) | A 15 s scrape job for the gateway and a 1 min window; CPU stays on beside requests, so scaling goes on if Prometheus is down |
| An LLM's queue metric | vLLM's `/metrics` through Istio's merged metrics on 15020, which Prometheus already reads in `<ns>-models`; KEDA on `vllm:num_requests_waiting` |
| Scaling targets are guesses | A Grafana dashboard per app (requests, latency, CPU, replicas), linked from its page; later a suggested target from it |
| Logs from `pods/log` vanish with the pod | Logs on screen from Loki |
| How teams get images in | GitLab CI pushes to the team's registry project with a push-only account Catalyx gives (todo) |
| Canary, scale to zero | Canary: weighted routes in our gateway. Scale to zero: none until OpenShift Serverless; KEDA's cron trigger if nights must be off |

**Order.**

1. Prove the app path on the cluster (step 11 for apps).
2. Scaling speed and visibility: the gateway's scrape job, CPU beside requests, a per-app dashboard, logs from Loki.
   *Done in code (2026-12-19):* the 15 s gateway job and the 1 min window; the form warns when requests are the only
   target; the app's page shows its traffic and logs (D93). Waits for the cluster.
3. ML backend: `InferenceService` in the team's apps namespace, files from SeaweedFS, published through the gateway.
4. Gen AI: the form for model hosts only, `<ns>-models`, the sandbox download, runtime images in the internal registry, LiteLLM registration, queue scaling.
5. Images by GitLab CI.

## What app and model hosting offer on this cluster

![KServe, the model inference platform: runtimes, GenAI integrations, autoscaling and networking on Kubernetes](images/kserve-platform.png)

*KServe as its project draws it ([kserve.github.io/kserve](https://kserve.github.io/kserve/)). On this
cluster (KServe 0.15, Standard mode) the runtimes and Kubernetes' own autoscaling are there; KEDA and Knative
come when the platform installs them, and llm-d, the Envoy AI Gateway, LMCache and the Gateway API
integration with a newer Kubernetes (D86). The tables below say which.*

What each will do once built on the cluster as it is (Kubernetes 1.31, KServe 0.15, D86). *Built*: written
and tested here, not yet run on the cluster. *To build*: our code only. *Platform*: waits for a product a
cluster admin installs. *New Kubernetes*: waits for the cluster's upgrade.

**App hosting (REST, gRPC, MCP, A2A):**

| Capability | How | State |
| --- | --- | --- |
| Deploy an app from the team's own image | Apps screen → an `InferenceService` in the team's apps namespace | Built (as a Deployment today); the move to KServe to build |
| One address, with a token | `/gateway/<app>/`, access tokens, requests a minute set in the form and kept with each version | Built |
| The admin approves the first publication | The gateway service stays pending until approved | Built |
| Versions and rollback | Every change is a version; an earlier one rolls out again | Built |
| Secret values | Set once, never read back | Built |
| Stop, start, delete | One click; the versions stay in the audit trail | Built |
| Pods, events, state | On the app's page | Built |
| Scale on CPU | HPA, minimum to maximum replicas | Built |
| Scale on memory, a scale-down wait | HPA settings in the form | Built |
| Modes: fixed, automatic, stopped | The form, in sections with a summary beside it (D85) | Built |
| Safe images | A version tag (no `latest`), read-only root file system, non-root | Built |
| Outgoing connections closed | DNS, LiteLLM and Keycloak only; nothing to choose | Built |
| Company networks | Address range and port, approved by an admin | To build |
| Who may call | A team adds its own apps to its access tokens; another team needs an admin | To build |
| The exact image | The digest recorded per version; a rollback runs that digest | To build |
| Canary (10% to the new version) | A weighted route in our gateway | To build |
| gRPC | An HTTP/2 route (step 4.2) | To build |
| MCP servers, A2A agents | Long connections and streaming; registered in LiteLLM (4.3, 4.4) | To build |
| Logs on the screen | The pods' logs | To build |
| Team archived, restored, deleted | Apps stop, come back, are removed | Partly built (step 5) |
| Health and metrics paths | Readiness and liveness on the health path; metrics on a port of their own, read by Prometheus (never public) | Built |
| Scale on requests | KEDA on the gateway's request counts: a `ScaledObject` instead of the HPA (D89) | Built; on the cluster after `addons/keda/install.sh` and `hosting.keda` |
| Scale to zero when idle | Knative (KServe's Serverless mode) | Platform: OpenShift Serverless |
| Build the image | CI builds and pushes to the team's registry project | To build ([todo](todo.md)) |

**Model hosting (classical ML and LLMs):**

| Capability | How | State |
| --- | --- | --- |
| Serving infrastructure | KServe 0.15 with 11 runtimes (scikit-learn, XGBoost, LightGBM, ONNX/Triton, TorchServe, Hugging Face, vLLM, …) | Built (with Kubeflow) |
| Only LiteLLM reaches the models' namespace | NetworkPolicy and quota of `<ns>-models` | Built |
| Deploy a classical model from Catalyx | Models screen → a runtime and the model's files (S3, a volume or an image) | To build (step 6) |
| Publish a classical model | A gateway service: token, limit, the admin's approval (D80) | To build |
| Deploy an LLM from Catalyx | The vLLM runtime, GPUs, a model from Hugging Face or an internal store | To build (steps 7, 8) |
| Offer an LLM | Registered in LiteLLM by itself: keys, budgets, limits (D81) | To build |
| OpenAI-compatible API | vLLM behind LiteLLM | To build (comes with the LLM) |
| Versions and rollback | The apps' mechanism | To build (step 9) |
| Stop, start, delete | The same | To build |
| A test call | From the screen or the Playground | To build |
| Scale on CPU and memory | KServe's `scaleMetric` (HPA) | To build |
| GPU quota | From the team's plan | To build (the plan has a GPU field) |
| Canary | The gateway (classical) or LiteLLM's weights (LLMs) | To build |
| Model metrics | GPU use, vLLM's queue, tokens per second, in Grafana | To build |
| Scale an LLM on its queue | KEDA on `vllm:num_requests_waiting` (D89) | In the form; with the LLM backend (step 8) |
| A model that scales to zero | Knative (KServe's Serverless mode) | Platform: OpenShift Serverless |
| Where model files live | SeaweedFS or the company's S3 | A decision with the platform team |
| LLMs across nodes, llm-d, KV cache offload (LMCache), Envoy AI Gateway | Newer KServe releases | New Kubernetes |

App hosting has most of its core; what is left is security, scaling and protocols. Model hosting has its
infrastructure but nothing usable from Catalyx yet, so most of the work is there. Scaling on requests comes
with KEDA, which `addons/keda/install.sh` installs (D89); scaling to zero waits for the platform (OpenShift
Serverless).

## Step 1: what exists, verified in the code

| Part | What it does today | What hosting reuses |
| --- | --- | --- |
| Rust API (`core/api`) | Token and role checks (`auth.rs`), published services in Keycloak and Envoy's routes over REST xDS (`gateway.rs`), access tokens (`credentials.rs`), workspaces with a reconciler and the database `catalyx` (`workspaces/`), a generic Kubernetes client (`kube.rs`: get, list, create, server-side apply, merge patch, delete), the systems check (`systems.rs`), JSON logs and the audit log (`logging.rs`) | All of it. The deployment core is a new module beside `workspaces/`, with the same pattern: plans and history in the database, the runtime truth read from Kubernetes, a reconciler that holds a Lease |
| Envoy gateway (D41, D42) | The one public entry for programs: `https://<app>/gateway/<name>/`, JWT check, the service's audience (`svc-<name>` role `invoke`), limits per service and per access token, routes from the API over xDS. Upstreams are plain HTTP/1.1 to `http://<service>.<namespace>.svc.cluster.local[:port]`, one route timeout per service (1 to 300 s) | Every hosted app and predictive model is published as such a service, so sign-in, access tokens, limits and the Playground work unchanged. Needed: an HTTP/2 upstream option (gRPC), longer stream timeouts (MCP, A2A, streaming), automatic publish and removal by the deployment core |
| Keycloak (D34, D42, D48) | Roles `catalyx-developer`, `catalyx-admin`; teams as groups `/teams/<team>/{lead,member,viewer}` (D57); one client per published service and per access token | Ownership: an app belongs to a team; who may deploy, change or delete it follows the team roles |
| Web app (`core/web`) | *Deploys* was a preview with sample data (D38): models, apps, agents, MCP servers, their endpoints and MCP tools; *Approvals* is a preview of prod approval | **Deployments** replaced *Deploys* (2026-12-19): apps live, models and LLMs as a preview form until their steps |
| Kubeflow add-on (D50, D52 to D57) | Kubeflow 1.10.2 on the cluster's Istio 1.19.4, KServe 0.15 in Standard mode (no Knative), 11 model servers (scikit-learn, XGBoost, LightGBM, TensorFlow, TorchServe, Triton, MLServer, Hugging Face with vLLM, …), namespace `<ns>-models` that only LiteLLM may reach | Classical models (step 6) need no new infrastructure. LLMs on one node run today as an `InferenceService` with the vLLM runtime ([kubeflow.md](kubeflow.md), step 12) |
| LiteLLM add-on (D51) | The OpenAI-compatible gateway for models, with keys, budgets and limits | LLMs, MCP servers and A2A agents are registered there (steps 4.3, 4.4, 8) |
| Observability add-on (D59) | Prometheus, Loki, Fluent Bit, Grafana, Alertmanager for the watched namespaces | Logs and metrics of hosted apps and models: their namespaces are added to what is watched |
| Workspaces' rights (D57) | `addons/kubeflow/overlay/catalyx-workspaces.yaml`: the only cluster rights Catalyx holds, with admission policies that bound them | The hosting rights go in the same way: a cluster file outside the chart, bounded by admission policies |

What the chart must not get: cluster objects, CRDs or vendor objects (D30, D32). Hosting's cluster rights,
like the workspaces', come from an add-on file a cluster admin applies.

## Dependency and compatibility list

The test cluster: OpenShift 4.18, Kubernetes 1.31, **never upgraded**; Istio 1.19.4 (upstream, 2024); 3 NVIDIA
GPUs on one node; KServe 0.15 from Kubeflow 1.10.2; a Helm release `llmisvc-crd` (namespace `kserve`,
2026-12-13) that owns only KServe's `clusterstoragecontainers` CRD.

| Dependency | Needs | On this cluster | Verdict |
| --- | --- | --- | --- |
| Knative Serving, upstream | Current releases need Kubernetes 1.32 to 1.35 or newer; the community supports only the latest two releases | 1.31 | Only an old, unsupported release would run. Not recommended |
| Knative Serving, OpenShift Serverless operator | Red Hat's supported Knative for the cluster's OpenShift, with Kourier (Envoy) as its network layer; installed by a cluster admin from OperatorHub | Not installed; the preflight shows whether the catalog offers it and which version | Possible. Cluster-wide: CRDs, webhooks, its own gateway. D56 left Knative out for that reason. Decision H1 |
| KServe `InferenceService` (Standard mode) | KServe 0.15 | Installed | Ready for step 6 |
| KServe `LLMInferenceService` | KServe 0.16 or newer, Kubernetes 1.32+, Gateway API 1.3+, Inference Extension (GIE) 1.2+, a GIE gateway (Istio 1.29, agentgateway or Envoy AI Gateway), cert-manager 1.18+, LeaderWorkerSet for multi-node | Kubernetes 1.31, KServe 0.15, Istio 1.19.4, no GIE | **Blocked.** Decision H7 |
| llm-d | The same as `LLMInferenceService`; Red Hat's supported llm-d (OpenShift AI 3.x) needs OpenShift 4.19.9 or 4.20 and newer | 4.18 | **Blocked** |
| vLLM | A GPU node, the KServe Hugging Face runtime (vLLM inside), the model's files (Hugging Face or S3) | 3 GPUs on one node, the runtime is installed | Ready for LLMs on one node |
| gRPC from outside the cluster | HTTP/2 from client to app. The OpenShift router speaks HTTP/1.1 to the backends of edge routes (our Ingress, D32); HTTP/2 to a backend needs HTTP/2 on the router (cluster admin) and a re-encrypt route with a certificate on Envoy | HTTP/2 state in the preflight | Inside the cluster: possible. From outside: a router and exposure change. Decision H5 |
| MCP (Streamable HTTP), A2A, streaming | Long-lived HTTP responses (SSE): no short timeouts at the router (`haproxy.router.openshift.io/timeout`) and in Envoy (stream idle timeout instead of a total timeout) | Route timeout today up to 300 s | Small changes in the chart and `gateway.rs` |
| LiteLLM MCP and A2A registry | The LiteLLM release in use (v1.113.5) must offer MCP servers and A2A agents in its API | To verify against v1.113.5 | Checked in steps 4.3 and 4.4 |
| GPU metrics | NVIDIA's DCGM exporter (GPU Operator) | In the preflight | Step 10; never a second exporter (todo.md) |

## Decisions

Proposed as H1 to H8 and accepted by the owner on 2026-12-18; each is a row in [decisions.md](decisions.md):
H1 = D75, H2 = D76, H3 = D77, H4 = D78, H5 = D79, H6 = D80, H7 = D81, H8 = D74.

- **H1. Apps run as standard Kubernetes objects first, Knative later and optional.** A hosted app is a
  Deployment, a Service and a HorizontalPodAutoscaler, the way KServe runs models in Standard mode (D56).
  Revisions and rollback: Catalyx keeps every version of an app's spec in the database `catalyx` and rolls
  out the chosen one (a Deployment rollout replaces pods without downtime). What is given up: scale to zero
  and traffic split between revisions. Knative comes as an add-on when the cluster has a supported one
  (OpenShift Serverless), behind the same API, without changing the screens.
- **H2. No new public entry.** Apps and predictive models never get an Ingress, a Route or a Knative domain
  of their own. Each is published through the existing Envoy gateway (`/gateway/<name>/`), so the JWT check,
  access tokens and limits stay the one way in (D41). LLMs stay behind LiteLLM (D56).
- **H3. Apps run in a namespace per team, `<ns>-apps-<team>`, apart from the team's notebooks.** Notebooks
  run code anyone in the team writes; a running service's secrets and identity should not sit beside them
  (the reason models have their own namespace, D64). The namespace is made by the reconciler, with the team's
  plan as its ResourceQuota, default-deny NetworkPolicies and only the gateway (and Prometheus) let in.
  Personal workspaces do not host apps: a service has a team that owns it.
- **H4. The API's new rights are bounded by admission policies.** In `<ns>-apps-*`: Deployments, Services,
  HPAs and Secrets made by `catalyx-api` only; images only from the internal registry and an approved list;
  no privileged pods, host paths or host network; requests and limits always set and within the plan;
  restricted-v2 everywhere. In `<ns>-models`: `InferenceService` objects. A cluster file in an add-on folder,
  applied by a cluster admin, like `catalyx-workspaces.yaml`.
- **H5. gRPC inside the cluster first.** Envoy gets an HTTP/2 upstream for gRPC services, tested from inside
  the cluster (unary and streaming). gRPC from outside needs HTTP/2 on the OpenShift router and a re-encrypt
  route for the gateway: a cluster admin's change, decided separately.
- **H6. Predictive models are published through the gateway; LLMs only through LiteLLM.** A scikit-learn or
  XGBoost model speaks KServe's prediction protocol, which LiteLLM does not proxy, so the gateway publishes
  it like an app. This adds one contract: gateway → `<ns>-models`, predictor port only (NetworkPolicy and
  Istio AuthorizationPolicy, like LiteLLM's).
- **H7. LLMs on this cluster: KServe `InferenceService` with vLLM, not `LLMInferenceService` and llm-d.** The
  form offers model ID and URI, GPUs (1 or 2 on one node; tensor parallelism must divide the model's attention
  heads, so 3 rarely works), quantization, context length, vLLM arguments and replicas; the model is
  registered in LiteLLM, which balances between replicas and gives keys and budgets. `LLMInferenceService`,
  llm-d and distributed inference need Kubernetes 1.32+ (Red Hat: OpenShift 4.19.9+), a newer KServe and a
  GIE gateway that the cluster's Istio 1.19.4 is not; they move to the first cluster that has them.
- **H8. The plan's environment lines follow the repository's decisions.** There is no K3s development cluster
  (D68): the OpenShift test cluster is the only one, and K3s runs only in throwaway containers for the
  automated checks. The namespace is `ai-platform-poc` (from `CATALYX_NAMESPACE`, D69), not `ai-platfom-poc`.

## Runtimes, autoscalers and versions: the options weighed

What was compared on 2026-12-18 before D83 to D85, so the reasons stay with the choice. The fixed point
is the cluster: Kubernetes 1.31, never upgraded.

**Kubeflow releases.** No newer Kubeflow fits the cluster, and none brings a newer Knative or KServe that
would run on it, so Kubeflow stays on 1.10.2:

| Kubeflow | Kubernetes | KServe | Knative Serving | Istio | On this cluster |
| --- | --- | --- | --- | --- | --- |
| 1.10.2 (installed) | 1.31 runs (installed 2026-12-16) | 0.15 | 1.16.2 (left out, D56) | the cluster's 1.19.4 | Yes |
| 1.11 (2025-12-15) | 1.32 validated, 1.33+ in the release notes | 0.15.2 | 1.16.2 | 1.28 | No, and nothing newer to gain |
| 26.03.1 (calendar versions from 2026) | 1.35+ | 0.18 | 1.22 | | No |

**Where Knative would come from** (for the *on demand* runtime, D83):

| | Kubeflow's Knative | OpenShift Serverless (Red Hat) |
| --- | --- | --- |
| Release | Knative Serving 1.16.2 (end of 2024) | The one Red Hat ships for OpenShift 4.18 |
| Security fixes | No: the community patches only its latest two releases | Yes, from Red Hat |
| Support | None | Red Hat |
| Network layer | net-istio on the cluster's Istio 1.19.4, not verified together | Its own Kourier, independent of Istio |
| Tied to Kubeflow | Yes: upgrading or removing Kubeflow touches the apps | No |
| Installed by | Our Kubeflow script | A cluster admin, from OperatorHub |
| API Catalyx writes | `serving.knative.dev/v1` | The same |

Chosen: OpenShift Serverless on OpenShift, upstream Knative of a supported release elsewhere. Catalyx writes
the same objects on both, so app hosting stays Kubernetes-native.

**How apps scale.** A HorizontalPodAutoscaler on CPU and memory works on any cluster with metrics-server
(OpenShift has it). Scaling on requests needs more:

| Option | CPU and memory | Requests | On a schedule | Queues | Scale to zero (HTTP) | Canary | What it adds to the cluster |
| --- | --- | --- | --- | --- | --- | --- | --- |
| HorizontalPodAutoscaler (today) | Yes | No | No | No | No | No | Nothing |
| HPA + Prometheus Adapter | Yes | Yes (the gateway counts every request) | No | No | No | No | An aggregated API (`external.metrics.k8s.io`) |
| KEDA (Red Hat's Custom Metrics Autoscaler) | Yes | Yes | Yes | Yes | Not in practice: first requests fail without a buffer | No | Operator, CRDs, the same aggregated API |
| Knative (OpenShift Serverless) | | Yes, on concurrent requests | Set by the API | No | Yes, requests wait for the pod | Yes | Operator, CRDs, webhooks, Kourier |

Chosen: HPA now; Knative as the second runtime (D83). Requests scale through KEDA (Red Hat's operator, D89);
apps keep their own Deployment and autoscaler (D90), models get theirs from KServe. The Prometheus Adapter and KEDA both claim
`external.metrics.k8s.io`, so only one of them could ever be installed. Upstream KEDA by Helm is out: the newest
release for Kubernetes 1.31 is 2.18 (1.31 to 1.33), which upstream no longer supports. If models need KEDA
later (vLLM queue length), it is Red Hat's operator.

**Scaling on requests, as built (D89).** `addons/keda/install.sh plan|apply` installs Red Hat's Custom
Metrics Autoscaler from OperatorHub into `openshift-keda`, pinned to the catalog's version with manual
approval, and a `KedaController`; `uninstall.sh` removes it and stops while any `ScaledObject` exists. With
`hosting.keda: true` an app's spec may carry `targetRequests` (requests a second per replica). The API then
writes, instead of the HPA:

```yaml
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata: { name: <app>, namespace: <ns>-apps-<team> }
spec:
  scaleTargetRef: { apiVersion: apps/v1, kind: Deployment, name: <app> }
  minReplicaCount: 2            # never 0
  maxReplicaCount: 8
  pollingInterval: 15
  advanced: { horizontalPodAutoscalerConfig: { behavior: { scaleDown: { stabilizationWindowSeconds: 300 } } } }
  triggers:
    - { type: cpu, metricType: Utilization, metadata: { value: "70" } }       # when chosen
    - type: prometheus
      name: requests
      metricType: AverageValue                                               # per replica
      metadata:
        serverAddress: http://catalyx-prometheus.<ns>-observability.svc:9090
        query: sum(rate(envoy_cluster_upstream_rq_total{namespace="<ns>",envoy_cluster_name="service-<app>"}[1m])) or vector(0)
        threshold: "50"
```

KEDA makes the HPA (`keda-hpa-<app>`); switching an app between the two removes the old autoscaler first.
The requests are the gateway's, so they are what callers sent through it after the rate limit. Policy
`catalyx-apps-scaling` (`catalyx-hosting.yaml`) refuses any other trigger type, another Prometheus,
`authenticationRef`, a target other than a Deployment, and anything outside 1 to 20 replicas;
NetworkPolicy `catalyx-prometheus-keda` (observability chart, `prometheus.kedaNamespace`) lets only KEDA's
operator pods reach Prometheus.

**KServe stays 0.15** (D56, D81). Its Standard mode already scales models on CPU and memory and can hand
scaling to KEDA. The current KServe (0.21) needs Kubernetes 1.32+. Its new parts, `LLMInferenceService`
and llm-d, are blocked here anyway. A newer vLLM does not need a newer KServe: it is a `ServingRuntime` of our
own.

## Step 3: the deployment core

One module of the API, `core/api/src/hosting/`, beside the workspaces it builds on (teams, their members and
plans, the database `catalyx`, the reconciler). On with chart value `hosting.enabled`, which needs
`workspaces.enabled`.

**An app** belongs to a team workspace and runs in `<ns>-apps-<team>`. Its name is unique on the platform
(2 to 30 characters, lowercase letters, digits and `-`), because it is also its gateway path
`/gateway/<name>/`. Its protocol (`http`, `grpc`, `mcp`, `a2a`) is fixed when it is made.

**A revision** is one version of its spec, kept in the database: image, container port, CPU and memory
(requests and limits), GPUs, the replicas (minimum and maximum; above the minimum an autoscaler on CPU),
plain environment variables and the names of secret ones. A change makes a new revision; a rollback makes a
new revision from an earlier one's spec. Secret values never enter the database: they are written into the
app's Secret `<app>-env` and never read back.

**The objects** (in `<ns>-apps-<team>`, written by `catalyx-api` with server-side apply): Deployment `<app>`
(non-root, no privilege escalation, every capability dropped, the default seccomp profile, no service
account token), Service `<app>` (port 80 to the container port; HTTP/2 for gRPC), HorizontalPodAutoscaler
`<app>` when the maximum is above the minimum, Secret `<app>-env`. The Deployment carries the revision
number, so a rollout follows each change.

**The state** is read from Kubernetes, never stored: deploying, running, degraded (fewer ready replicas than
wanted), failed (with the reason: the image cannot be pulled, the container keeps crashing, the quota is
full, the rollout timed out) or stopped.

**The gateway**: making an app publishes it (D76), pending until an admin approves it; deleting the app
removes the service with it.

**Who may do what**: from the team's members, as the reconciler keeps them from Keycloak: leads and members
make and change apps and their secrets, leads delete them, viewers read; Catalyx admins everything.
Each change is in the audit log (`catalyx::audit` and the database's audit table).

| Endpoint | What |
| --- | --- |
| `GET /api/v1/apps` | The apps of the caller's teams (an admin: all), with their state and current image, and those teams (role, apps namespace, allowed registries, plan) |
| `POST /api/v1/apps` | Make an app: its team, name, protocol and the first spec |
| `GET /api/v1/apps/{name}` | One app: its spec, revisions, state, pods and recent events |
| `GET /api/v1/apps/{name}/metrics` | The last hour, a point a minute: requests and 5xx a second, 95% latency, CPU, memory, ready replicas, from Prometheus (D93); `state: off` with the reason when Prometheus does not answer |
| `GET /api/v1/apps/{name}/logs?minutes=&limit=` | The newest log lines from Loki, newest first (5 to 1440 minutes, default 60; at most 1000 lines, default 200); leads, members and admins only (D93) |
| `PUT /api/v1/apps/{name}` | A new spec: a new revision, rolled out |
| `POST /api/v1/apps/{name}/rollback` | Roll out an earlier revision's spec as a new revision |
| `PUT`, `DELETE /api/v1/apps/{name}/secrets/{key}` | Set or remove a secret value (write-only) |
| `DELETE /api/v1/apps/{name}` | Delete the app: its objects and its gateway service |

A new app's body: `{"team", "name", "protocol", "description", "spec"}`; a change's: `{"spec", "note"}`; a
rollback's: `{"revision", "note"}`. The spec, with its defaults:

```json
{ "image": "image-registry.openshift-image-registry.svc:5000/ai-platform-poc-apps-data/churn-api:v3",
  "port": 8080, "cpu": "250m", "cpuLimit": "250m", "memory": "256Mi", "gpu": 0,
  "minReplicas": 1, "maxReplicas": 1, "targetCpu": 70,
  "env": { "MODE": "prod" }, "secretEnv": ["DB_PASSWORD"] }
```

Unknown fields are refused. The API checks a spec before anything is written: the image comes from an
allowed registry, sizes are in range (CPU 10m to 64, memory 64Mi to 512Gi, at most 8 GPUs, 0 to 20
replicas), one replica fits the team's plan, variable names are valid. `minReplicas: 0` stops an app and
keeps it. Saving the same spec again makes no revision, but writes the objects again (a Deployment deleted
by hand comes back).

**The apps namespace** `<ns>-apps-<team>` is made by the reconciler for every team workspace, beside it, and
repaired every run (`core/api/src/hosting/objects.rs`, `namespace_objects`):

| Object | What |
| --- | --- |
| Namespace | Label `catalyx.io/apps: <team>` (the admission policies select it), Pod Security `restricted`, annotation `catalyx.io/registries` (the allowed image prefixes) |
| ResourceQuota `catalyx-apps` | The plan's totals (CPU and memory requests, GPUs), at most 20 apps and 20 Services, no volumes, no LoadBalancer or NodePort Services. Notebooks and apps each have the plan's size, in their own namespace |
| RoleBinding `catalyx-api-apps` | ClusterRole `catalyx-apps` for the API, here only |
| NetworkPolicies | `catalyx-default-deny` (nothing comes in, nothing goes out), `catalyx-dns` (out to the cluster's DNS, 53 and 5353), `catalyx-from-gateway` (the gateway's pods), `catalyx-metrics-from-prometheus` |
| NetworkPolicy `<app>-egress`, per app (the API) | The platform's services every app reaches (D84): LiteLLM (`catalyx-litellm`, 4000) and Keycloak (`catalyx-keycloak`, 8080), by namespace and pod label; company networks will be added here, with an admin's approval. Written with each revision, deleted with the app. The admission policy `catalyx-apps-egress` lets the API write only these: outgoing rules only, no address ranges, only the Catalyx and LiteLLM namespaces |

**Archive and delete.** Archiving a team stops its apps (no replicas, no autoscaler; their specs stay) and its
apps quota then allows no pods; restoring it rolls out each app's current revision again. When an admin
approves deleting a team, the reconciler deletes its apps' gateway services and its apps namespace before
the workspace.

**Not yet:** gRPC apps are refused until their gateway route is built (step 4.2: a gRPC client cannot add the
`/gateway/<app>/` prefix); apps keep no data (no volumes); a team cannot size apps apart from notebooks
(the plan's totals apply to each).

### What an image needs

Every rule below is checked by the API before anything is written and again by the admission policy
`catalyx-apps` in Kubernetes (D78, D84):

- It comes from the team's own registry project (D82) and names one version: a tag other than `latest`
  (`churn-api:v3`) or a digest (`churn-api@sha256:…`).
- It runs as a non-root user with any UID (OpenShift gives each namespace its own range) and group 0.
- Its root file system is read-only: it writes only under `/tmp`, 64 MiB in memory, counted in its memory
  limit and gone with the pod. Data belongs in a database.
- It listens on the port given in the form, on `0.0.0.0`; it is ready once that port accepts connections, or,
  with a health path, once that path answers 200 (the same path keeps it alive).
- Its metrics, if any, are on a port of their own (Prometheus reads them by annotations); the gateway offers
  only the app's port, so metrics are never public.
- It reads its settings from environment variables; passwords and keys only as secret values (a plain
  variable named like `DB_PASSWORD`, `CLIENT_SECRET`, `API_KEY` or `GITHUB_TOKEN` is refused).
- It logs to stdout.
- It reaches DNS, LiteLLM at `http://catalyx-litellm.<ns>-litellm.svc:4000` and Keycloak at
  `http://catalyx-keycloak.<ns>.svc:8080`, nothing else. No internet and no company networks yet (those will need an admin's approval, D84). `tests/network-policies.sh` proves it
  in K3s.

### Step 4.1: the Deployments screen

**Deployments** under My work (`core/web/src/apps.tsx`, first called Apps; it replaced the *Deploys* preview on
2026-12-19) is what a developer sees of step 3; every action is one of its endpoints, and the API checks the
role again. **New deployment** asks first what to deploy: an **App** (live), **ML** or **Gen AI** (a
preview form, marked so, until steps 6 to 8; Deploy changes nothing). ML (D88) asks for the
framework (scikit-learn, XGBoost, LightGBM, ONNX, PyTorch, TensorFlow, MLflow; each card says its files, CPU or
GPU and the APIs it offers) and the model files; **Advanced: serving settings** holds the API (Open Inference
Protocol v2, recommended, or KServe v1 where the format has it), request batching (KServe's batcher: up to N
requests, waiting at most M ms) and the predictor KServe would get. The summary shows the call
(`POST /gateway/<name>/v2/models/<name>/infer`). Each kind starts from its own size: an app 0.25 CPU and
256 MiB, a model 1 CPU and 2 GiB without a GPU (a CPU-only format refuses one), an LLM 4 CPU, 16 GiB and a GPU. Gen AI (D87) asks for the engine (vLLM; llm-d is shown but waits for a cluster with
Kubernetes 1.32+, D81), the model (a Hugging Face ID or a storage URI) and a ready **profile**: *Chat* (8k
context, 256 requests at once), *Agents and tools* (16k, 128, tool calling), *Long context* (32k, 64) or *High
throughput* (4k, 512). **Advanced: vLLM settings** opens the profile's values, prefilled: context length
(`--max-model-len`), requests at once (`--max-num-seqs`), GPU memory (`--gpu-memory-utilization`, 50 to 95%),
tokens a step (`--max-num-batched-tokens`), precision (`--dtype`), quantization (AWQ, GPTQ, FP8), cache
precision (`--kv-cache-dtype`), prefix caching and tool calling with its format; it says when the values differ
from the profile, goes back to it in one click and shows the arguments vLLM would get. GPUs a replica are 1,
2, 4 or 8 (tensor parallelism splits the attention heads evenly). There is no free-form argument field. The form is in numbered steps
(what to deploy, name and team, the container or the model, size and scaling) with a summary beside it:
address, replicas, the most it uses against the team's plan, callers, what needs an admin. The steps ask only
what every deployment needs; the rest has a safe default and waits under **Advanced**, whose closed line says
what is set: an app's requests a minute, health and metrics paths, variables and secret names; a model's API,
batching and requests a minute; an LLM's vLLM settings. Automatic scaling shows the range, and its rules (CPU
and memory targets, with KEDA requests a second per replica, the wait before scaling down) wait under *Scaling
rules*. With KEDA an LLM scales automatically too, on vLLM's queue (requests waiting per replica); without it
requests are shown off with the reason, and an LLM offers Fixed and Stopped only (D89). An error in a closed part
opens it.

- **The list** (`GET /api/v1/apps`, which also gives the caller's teams with their role, apps namespace,
  allowed registries and plan): each app's kind (REST/HTTP, MCP server, A2A agent), state from Kubernetes
  with its reason, version and image tag, and whether the gateway serves it yet (*Waiting for approval* until
  an admin approves it). Filters for what needs a look; it looks again every 5 s while an app deploys.
- **New app** (team leads and members of a ready team): team, name (the address `/gateway/<name>/`), kind,
  image (only from the team's registries), port, CPU, memory and GPUs within the plan, replicas (a maximum
  above the minimum scales on CPU), environment variables and the names of secret values. Each field says
  what is wrong before anything is sent, and the API's own refusals land at their field.
- **One app** at `#/apps/<name>`: its address (copy it once approved), image, size and replicas; its pods
  *Traffic*, six small charts of the last hour (requests, 5xx, 95% latency, CPU, memory, ready replicas; hover for a
  minute's value); its pods with restarts and why one does not run; recent events; *Logs*, the newest lines of
  every replica from Loki, for its team's leads and members (D93); versions with *Roll back*; secret values (*Set
  value* writes the Secret, nothing is shown again); *Change* (a new version), *Stop* (no replicas, the
  settings stay) and *Start*, and *Delete* for leads and admins. Viewers see the same without the actions.

**Not yet:** the sample app hello cannot be deployed this way until an app can be given a start command (its
binary is in the API image) and the apps namespaces can reach Keycloak's keys, which hello checks tokens
with (a new NetworkPolicy contract); both are open in `docs/todo.md`.

### Turn it on

Hosting is off by default. On the test cluster, as a cluster admin, after this commit's images are built:

1. Apply `catalyx-hosting.yaml` with the rest of the Kubeflow overlay: `addons/kubeflow/install.sh apply`.
2. Set `hosting.enabled: true` in `core/chart/values.yaml` (the registries default to each team's own
   project in OpenShift's internal registry) and upgrade the core chart as usual.
3. Within one reconcile run each team has `<ns>-apps-<team>`:
   `oc get ns -l catalyx.io/apps`.

## Run the cluster check

Read-only; a cluster admin runs it and sends the output:

```bash
export KUBECONFIG=~/.kube/config
export CATALYX_NAMESPACE=ai-platform-poc
core/scripts/hosting-preflight.sh
```

It reports, per step: Knative (installed, or whether OperatorHub offers OpenShift Serverless), what
`catalyx-api` may do today, KServe and its mode and runtimes, `LLMInferenceService`, Gateway API and
Inference Extension CRDs, LeaderWorkerSet, Istio, the GPUs (per node, product, in use, the GPU Operator and
DCGM exporter), HTTP/2 on the router and LiteLLM.

## Sources for the version requirements

- Knative releases and their minimum Kubernetes: [knative.dev v1.23](https://knative.dev/blog/releases/announcing-knative-v1-23-release/),
  [v1.24](https://knative.dev/blog/releases/announcing-knative-v1-24-release/), [endoflife.date](https://endoflife.date/knative)
- `LLMInferenceService` requirements: [KServe docs](https://kserve.github.io/website/docs/admin-guide/kubernetes-deployment-llmisvc),
  [dependencies](https://kserve.github.io/website/docs/model-serving/generative-inference/llmisvc/llmisvc-dependencies)
- llm-d gateways and pinned versions: [llm-d gateway](https://github.com/llm-d/llm-d/blob/main/docs/infrastructure/gateway/README.md),
  [artifacts](https://llm-d.ai/docs/api-reference/artifacts)
- Kubeflow releases: [1.11 announcement](https://blog.kubeflow.org/kubeflow-1.11-release/),
  [1.11 distribution](https://www.kubeflow.org/docs/kubeflow-distribution/releases/kubeflow-1.11/),
  [manifests v1.11.0](https://github.com/kubeflow/manifests/releases/tag/v1.11.0),
  [26.03](https://www.kubeflow.org/docs/kubeflow-platform/releases/kubeflow-26.03)
- KServe autoscaling in Standard mode: [0.15 raw deployment](https://kserve.github.io/website/0.15/modelserving/autoscaling/raw_deployment_autoscaling),
  [KEDA](https://kserve.github.io/website/docs/model-serving/predictive-inference/autoscaling/keda-autoscaler);
  current requirements: [installation](https://kserve.github.io/website/docs/admin-guide/kubernetes-deployment)
- KEDA and Kubernetes releases: [keda.sh cluster](https://keda.sh/docs/operate/cluster/), [endoflife.date](https://endoflife.date/keda)
- Red Hat's llm-d on OpenShift: [OpenShift AI 3.5 installation](https://docs.redhat.com/en/documentation/red_hat_openshift_ai_self-managed/3.5/html/installing_and_uninstalling_openshift_ai_self-managed/installing-and-deploying-openshift-ai_install),
  [supported configurations](https://docs.redhat.com/en/documentation/red_hat_ai/3/html-single/supported_product_and_hardware_configurations/index)
