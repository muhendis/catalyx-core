# Architecture

The high-level design of the Catalyx AI platform: Catalyx Core, LiteLLM and Kubeflow. For each part it
covers the job, the Kubernetes objects it runs as, how a request flows through it, who may do what, and why
it is built this way. The reasons behind each choice are recorded in [decisions.md](decisions.md); every flow
as a picture is in [diagrams.md](diagrams.md).

Contents:

1. [The AI platform](#the-ai-platform): the three parts, their namespaces, addresses and the one sign-in
2. [Catalyx Core](#catalyx-core-the-big-picture): the app, the API, the API gateway, Keycloak, PostgreSQL
3. [LiteLLM: the model gateway](#litellm-the-model-gateway)
4. [Kubeflow: workspaces and pipelines](#kubeflow-workspaces-and-pipelines)
5. [Built for Kubernetes and OpenShift](#built-for-kubernetes-and-openshift), [all objects](#all-objects-at-a-glance)
   and [platform pieces outside the charts](#platform-pieces-outside-the-charts)

## The AI platform

Catalyx Core is the front door. Two open-source platforms run next to it, each in its own namespace, and all
three sign in with the same Keycloak (D50, D53):

```mermaid
flowchart LR
  user([Browser])
  program([Program])
  router["OpenShift router :443<br/>edge TLS, wildcard certificate"]

  subgraph core["ai-platform-poc · Catalyx Core (core/chart)"]
    app["Web UI · API · API gateway<br/>catalyx-web, -api, -gateway"]
    kc["Keycloak · realm catalyx<br/>catalyx-keycloak"]
    pg[("PostgreSQL")]
  end

  subgraph llm["ai-platform-poc-litellm (addons/litellm/chart)"]
    litellm["LiteLLM · catalyx-litellm :4000<br/>/v1 API, /ui admin UI"]
    lpg[("PostgreSQL")]
  end

  subgraph kfall["Kubeflow (addons/kubeflow/overlay)"]
    proxy["oauth2-proxy<br/>ns oauth2-proxy"]
    kgw["kubeflow-ingressgateway<br/>ns kubeflow"]
    kfapps["Dashboard, Notebooks UI,<br/>Pipelines, controllers<br/>ns kubeflow"]
    nb["Notebooks, pipeline runs<br/>workspaces ai-platform-poc-u-*, -ws-*"]
    mdl["Models (KServe)<br/>ns ai-platform-poc-models"]
  end

  subgraph obs["ai-platform-poc-observability (addons/observability/chart)"]
    grafana["Grafana · catalyx-grafana"]
    store[("Prometheus · Alertmanager · Loki")]
    collect["Fluent Bit, node-exporter<br/>on every node"]
  end

  plat["The cluster's own Istio 1.19<br/>and cert-manager: used, not changed"]

  user --> router
  program --> router
  router -- "catalyx-…" --> app
  router -- "id-…" --> kc
  router -- "litellm-…" --> litellm
  router -- "kubeflow-…" --> proxy
  app --> kc
  kc --> pg
  litellm --> lpg
  proxy --> kgw
  kgw --> kfapps
  kgw --> nb
  kfapps -- "creates" --> nb
  litellm -. "admin UI sign-in" .-> kc
  proxy -. "sign-in" .-> kc
  plat -. "gateway proxy,<br/>webhook certificates" .-> kfall
  litellm -. "models" .-> mdl
  kfapps -- "creates" --> mdl
  router -- "grafana-…" --> grafana
  grafana --> store
  collect --> store
  grafana -. "sign-in" .-> kc
```

### Namespaces and what runs in them

The rule (D64): **one namespace for the core, one per add-on, one for serving models, one per workspace**,
and nothing else. An add-on in its own namespace is installed, upgraded, rolled back and removed with its
own chart or script without touching Catalyx or another add-on, and its rights and network rules stop at
its namespace. Fewer namespaces never come from merging an add-on into the core.

| Layer | Namespace | What runs there | Installed and upgraded by | Rights needed |
| --- | --- | --- | --- | --- |
| Core | `ai-platform-poc` | Web UI `catalyx-web`, API `catalyx-api`, API gateway `catalyx-gateway` (Envoy 1.40.2), sample app `catalyx-hello`, workspaces reconciler `catalyx-workspaces` (with `workspaces.enabled`), Keycloak 26.8.2 `catalyx-keycloak`, PostgreSQL 17.12 `catalyx-postgres` (Keycloak's database and `catalyx`), backup CronJob, Keycloak admin Job | `helm upgrade --install catalyx core/chart` ([install.md](install.md)) | Namespace admin |
| Add-on | `ai-platform-poc-litellm` | LiteLLM v1.113.5 `catalyx-litellm` (model API `/v1`, admin UI `/ui`) and its own PostgreSQL 17.12 | `addons/litellm/install.sh` (`addons/litellm/chart`, [litellm.md](litellm.md)) | Namespace admin |
| Add-on | `ai-platform-poc-observability` | Prometheus v3.17.0, Alertmanager v0.35.1, Loki 3.7.11, Grafana 13.4.0, kube-state-metrics v2.21.0; Fluent Bit 5.2.2 and node-exporter v1.13.1 on every node | `helm upgrade --install observability addons/observability/chart` ([observability.md](observability.md)) | Cluster admin: cluster roles to read pods and nodes; on OpenShift the `privileged` SCC for the two node readers |
| Add-on | `kubeflow` | Kubeflow 1.10.2's core, 24 workloads: dashboard, notebook controller and page, profile controller and KFAM, pod defaults webhook, Pipelines 2.5.0 (API, UI, persistence agent, scheduler, cache, metadata, Argo's workflow controller, Metacontroller, MySQL, SeaweedFS 3.85), KServe 0.15.0 (controller, local model controller, models page), Kubeflow's own Istio gateway | `addons/kubeflow/install.sh` (upstream manifests + `addons/kubeflow/overlay`, [kubeflow.md](kubeflow.md)) | Cluster admin: CRDs, cluster roles, webhooks |
| Add-on | `oauth2-proxy` | Kubeflow's sign-in: oauth2-proxy v7.7.1 (2 replicas) and the Ingress `catalyx-kubeflow` | the same script | the same |
| Model serving | `ai-platform-poc-models` | Shared LLMs (vLLM `InferenceService`s, deployed by model hosts, D91) and nothing else: a quota refuses notebooks and pipeline runs, and only LiteLLM may connect to a model | the same script (the Profile and `addons/kubeflow/models-namespace.yaml`); the profile's contributors add models | the same; then contributor of the profile |
| Workspaces | `ai-platform-poc-u-<person>`, `ai-platform-poc-ws-<team>` | Notebooks (JupyterLab, VS Code), pipeline runs, a team's own models; volumes `home-<user>` and `team-shared` | The Catalyx reconciler, from its database and Keycloak (D57, `workspaces.enabled`) | Its cluster role, held to these names by `catalyx-workspaces-scope` |
| Apps | `ai-platform-poc-apps-<team>`, one per team workspace | A team's hosted apps (REST, MCP, A2A): Deployment, Service, autoscaler and Secret per app (D90), and the team's ML models as `InferenceService`s (D91, to build); no volumes; reached only through the gateway (D75 to D77, [hosting.md](hosting.md)) | The namespace: the reconciler (`hosting.enabled`); the apps: the API, as people ask | The reconciler's and the API's rights in `catalyx-hosting.yaml`, held to apps namespaces by its admission policies (D78) |
| Platform operator | `openshift-keda` | KEDA as Red Hat's Custom Metrics Autoscaler: its operator, metrics server (`external.metrics.k8s.io`) and admission webhook; it scales the apps that scale on requests (D89) | `addons/keda/install.sh` (OperatorHub, pinned version, manual approval) | Cluster admin |
| The cluster's own | `istio-system`, `cert-manager`, `openshift-*` | Istio 1.19, cert-manager, the router | Already there; nothing of ours is added or changed (D54) | — |

Two choices that look like they could save a namespace, and why they do not:

- **oauth2-proxy stays in `oauth2-proxy`**, not in `kubeflow`. It is the one Kubeflow pod that answers
  before sign-in. Its namespace runs Pod Security `restricted` without Istio's proxy; `kubeflow` runs
  `baseline` with the proxy injected. It is also where Kubeflow's manifests put it, so upgrades take them
  as they are.
- **Models have their own namespace**, apart from the workspaces. Every LiteLLM key may reach these
  models, so nothing else runs next to them: no notebook can sit beside a model, and the people who serve
  models are not the people who run notebooks.

### Contracts between namespaces

Each connection that crosses a namespace, and the rule that lets it through. Our namespaces refuse every
other incoming connection (D65): each chart denies by default and opens only what is listed here.
NetworkPolicies hold incoming traffic only; outgoing stays open, because the Kubernetes API, the SIEM, the
mail relay and Teams have addresses that differ per cluster. The one exception is the apps namespaces: hosted
apps run code the platform did not write, so their outgoing connections are closed too (D84), and only DNS,
LiteLLM and Keycloak are open.

| From | To | Port | What for | Let through by |
| --- | --- | --- | --- | --- |
| The router | `catalyx-web`, `catalyx-api`, `catalyx-gateway`, `catalyx-keycloak` (`ai-platform-poc`) | 8080 | The public addresses | NetworkPolicies `catalyx-web`, `-api`, `-gateway`, `-keycloak`: this port from anywhere, because the router's namespace and labels differ per cluster (host network on some) |
| The router | `catalyx-litellm` (`ai-platform-poc-litellm`) | 4000 | Model API, admin UI | `catalyx-litellm` |
| The router | `catalyx-grafana` (`ai-platform-poc-observability`) | 3000 | Dashboards | `catalyx-grafana` |
| The router | `oauth2-proxy` | 4180 | Kubeflow | Kubeflow's own |
| The API (`catalyx-api`) | `catalyx-litellm` (`ai-platform-poc-litellm`) | 4000 | Is LiteLLM up: `/health/liveliness`, for `GET /api/systems` (D71) | `catalyx-litellm`: its public port, open from anywhere |
| The API (`catalyx-api`) | `catalyx-grafana` (`ai-platform-poc-observability`) | 3000 | Is Grafana up: `/api/health`, for `GET /api/systems` (D71) | `catalyx-grafana`: its public port, open from anywhere |
| LiteLLM, Grafana, oauth2-proxy | `catalyx-keycloak` | 8080 | Sign-in: redeem the code, read the keys and the user, inside the cluster | `catalyx-keycloak` |
| Istio's control plane (`istio-system`) | `catalyx-keycloak` | 8080 | Keys for Kubeflow's token check (`jwksUri` in `istio-auth.yaml`) | `catalyx-keycloak` |
| LiteLLM | Models in `ai-platform-poc-models` and in team workspaces | the model's port | Model calls | NetworkPolicy and AuthorizationPolicy `catalyx-models-from-litellm` (only from `ai-platform-poc-litellm`) |
| Kubeflow's gateway (`kubeflow`) | Notebooks in workspaces | the notebook's port | A person opens a notebook | Kubeflow's per-profile AuthorizationPolicy (owner and contributors) |
| Prometheus (`ai-platform-poc-observability`) | Pods with `prometheus.io/scrape`, in the watched namespaces (D69); in `ai-platform-poc` only ours (`app.kubernetes.io/part-of: catalyx`, D70) | the metrics port: 8081 (API, gateway, hello, reconciler), 9000 (Keycloak) | Metrics | Health and metrics ports are open from anywhere: the kubelet's probes use the same ports, and they carry no secrets |
| Prometheus (`catalyx-prometheus`) | Istio's proxies in `kubeflow`, `ai-platform-poc-models` and team workspaces | 15020 | The proxies' and the apps' metrics | NetworkPolicy `catalyx-metrics-from-prometheus`: `addons/kubeflow/overlay/monitoring.yaml`, `models-namespace.yaml`, and the reconciler in team workspaces |
| The API, the reconciler (`ai-platform-poc`) | The Kubernetes API | 443 | Notebooks, profiles, volumes, bindings in workspaces (D57) | RBAC and the admission policies in `catalyx-workspaces.yaml` |
| The gateway (`catalyx-gateway`) | Apps in `ai-platform-poc-apps-<team>` | 80 (the app's Service) | Calls to an approved app, `/gateway/<app>/` (D76) | NetworkPolicy `catalyx-from-gateway`, written by the reconciler; `catalyx-default-deny` refuses the rest |
| Prometheus (`catalyx-prometheus`) | Apps in `ai-platform-poc-apps-<team>` | any | The apps' own metrics | NetworkPolicy `catalyx-metrics-from-prometheus`, written by the reconciler |
| KEDA's operator (`openshift-keda`, `app=keda-operator`) | `catalyx-prometheus` (`ai-platform-poc-observability`) | 9090 | Apps' requests a second, for their `ScaledObject`s (D89) | NetworkPolicy `catalyx-prometheus-keda` (observability chart, `prometheus.kedaNamespace`) |
| The API (`catalyx-api`) | `catalyx-prometheus`, `catalyx-loki` (`ai-platform-poc-observability`) | 9090, 3100 | An app's traffic and logs on its page, fixed queries for that app only (D93) | NetworkPolicy `catalyx-from-api` (observability chart) |
| Apps in `ai-platform-poc-apps-<team>` | The cluster's DNS (any namespace) | 53, 5353 | Names | NetworkPolicy `catalyx-dns` (reconciler); `catalyx-default-deny` closes every other outgoing connection |
| Apps | `catalyx-litellm` (`ai-platform-poc-litellm`) | 4000 | Model calls, with a LiteLLM key (D84) | Out: the app's `<app>-egress` (the API); in: `catalyx-litellm`, its public port |
| Apps | `catalyx-keycloak` (`ai-platform-poc`) | 8080 | Keys to check callers' tokens (D84) | Out: the app's `<app>-egress` (the API); in: `catalyx-keycloak` |
| The API, the reconciler (`ai-platform-poc`) | The Kubernetes API | 443 | Apps namespaces (the reconciler) and the apps' objects (the API) (D78) | RBAC and the admission policies in `catalyx-hosting.yaml` |
| Fluent Bit (every node) | No pod: it reads `/var/log/containers` on the node; sends to Loki and, if set, the SIEM | 3100, 6514 | Logs | Same namespace (Loki); outgoing (SIEM) |
| Alertmanager | The mail relay, Teams | the relay's port, 443 | Alerts | Outgoing |

Inside a namespace the charts are just as strict: only Keycloak, the backup job and (with workspaces) the
API and the reconciler reach `catalyx-postgres`; only the gateway reaches the API's 8082 (xDS) and hello's
8080; only Keycloak pods reach each other on 7800 (cluster); only LiteLLM reaches its PostgreSQL; only pods
of the observability namespace reach Prometheus, Alertmanager, Loki, kube-state-metrics and Fluent Bit
(Prometheus also KEDA's operator, on 9090).

### Every name follows the Catalyx namespace (D69)

The one input is the namespace Catalyx is installed in (here `ai-platform-poc`); every other name of the
platform is made from it, and nothing in Git holds it:

| Name | Made from | Where it comes from |
| --- | --- | --- |
| Catalyx `<ns>` | the input | `helm -n` of `core/chart`; `CATALYX_NAMESPACE` for every script and test |
| LiteLLM `<ns>-litellm` | `<ns>` | `helm -n` of `addons/litellm/chart`, which refuses any other namespace and reads `<ns>` from it; the API (models reachable only from there) |
| Observability `<ns>-observability` | `<ns>` | `helm -n` of `addons/observability/chart`, the same way: what it watches (`<ns>`, `<ns>-*`, `kubeflow`, `oauth2-proxy`), its log files, the `cluster` label, the dashboards' queries |
| Models `<ns>-models` | `<ns>` | `addons/kubeflow/install.sh` (the profile, `models-namespace.yaml`) |
| Workspaces `<ns>-u-<user>`, `<ns>-ws-<team>` | `<ns>` | the API and the reconciler (their own namespace); the admission policies in `addons/kubeflow/overlay/catalyx-workspaces.yaml` |
| Apps `<ns>-apps-<team>` | `<ns>` and the team | the reconciler (its own namespace); the admission policies in `addons/kubeflow/overlay/catalyx-hosting.yaml` |
| Keycloak inside the cluster `catalyx-keycloak.<ns>.svc` | `<ns>` | LiteLLM's and Grafana's sign-in; oauth2-proxy and Istio's token check in the Kubeflow overlay |
| `kubeflow`, `oauth2-proxy` | fixed by Kubeflow's manifests | |

The Kubeflow overlay, `models-namespace.yaml` and the dashboards say `__CATALYX_NAMESPACE__` where the
namespace goes; the install script and the chart put it in (an object that still has it is refused by
Kubernetes, never applied with a wrong name). The static checks render everything for another namespace
and find no `ai-platform-poc` and no token left. LiteLLM's model addresses (`api_base`) are typed in
LiteLLM and name `<ns>-models`.

### Install order

Each step needs only the ones before it; each is upgraded later on its own.

1. **The cluster's own:** the router with its wildcard certificate and a default StorageClass; for Kubeflow
   also Istio and cert-manager (they are there on the test cluster).
2. **Core:** `core/chart`, with `hosts.litellm`, `hosts.kubeflow` and `hosts.grafana`, so that the
   admin Job makes the Keycloak clients the add-ons sign in with.
3. **Add-ons, in any order:** LiteLLM, observability, Kubeflow (which also makes `ai-platform-poc-models`).
4. **Workspaces:** `workspaces.enabled=true` on the core, once Kubeflow and `catalyx-workspaces.yaml` are in.
   **App hosting:** `hosting.enabled=true` with it, once `catalyx-hosting.yaml` is in too.
5. **Models:** an `InferenceService` in `ai-platform-poc-models`, then registered in LiteLLM.

Removal goes the other way round. Removing an add-on leaves the core and the other add-ons running; only
what used it stops (for example Kubeflow's sign-in without the core's Keycloak).

Five addresses lead into the cluster, all on the router's wildcard domain (`<apps-domain>`, for example
`apps.test-genai.vodafone.local`):

| Address | Leads to | Who uses it |
| --- | --- | --- |
| `catalyx-ai-platform-poc.<apps-domain>` | Catalyx: web UI `/`, API `/api`, published services `/gateway/<service>/` | Everyone; programs with access tokens |
| `id-ai-platform-poc.<apps-domain>` | Keycloak: sign-in pages, account page, admin consoles, the token URL | Every browser sign-in; programs getting JWTs |
| `litellm-ai-platform-poc.<apps-domain>` | LiteLLM: model API `/v1`, admin UI `/ui` | Programs with a LiteLLM key; Catalyx admins in the UI |
| `kubeflow-ai-platform-poc.<apps-domain>` | Kubeflow: dashboard, notebooks `/notebook/…`, Pipelines `/pipeline` | Data scientists and developers |
| `notebooks-ai-platform-poc.<apps-domain>` | The notebooks only (`/notebook/…`, sign-in `/oauth2/…`), Kubeflow's oauth2-proxy on an origin of its own (D73); Catalyx's *Open* goes here | Workspace members |
| `grafana-ai-platform-poc.<apps-domain>` | Grafana: dashboards, logs, alerts | Catalyx admins |

### One sign-in for the whole platform

Every person has one account, in the Keycloak realm `catalyx`, and permissions are granted in one place:
its admin console (D34). Each app is a Keycloak client:

| App | Keycloak client | Who may sign in | Who checks |
| --- | --- | --- | --- |
| Catalyx web UI | `catalyx-web` (public, Authorization Code + PKCE) | Anyone; the screens follow the roles `catalyx-developer`, `catalyx-admin`, `catalyx-model-host` | The API, on every request (token and role) |
| Catalyx API gateway | `svc-<name>` per published service, `cred-<name>` per access token | Whoever holds the service's role `invoke` | Envoy, on every call |
| LiteLLM admin UI | `litellm` (confidential, a `groups` claim) | Members of group `catalyx-admins` only, as LiteLLM `proxy_admin` | LiteLLM, before it creates a user (`restricted_sso_group`) |
| Kubeflow | `kubeflow` (confidential, a `groups` claim) | Any Catalyx account; each sees only the profiles they own or were added to | oauth2-proxy (session), Istio (token), Kubeflow (profile access by email) |

The clients `kubeflow` and `litellm` are kept by the Catalyx chart's admin Job, not by the realm file: their
addresses differ per cluster and the realm file is imported only once (D53). With `hosts.kubeflow` /
`hosts.litellm` set, the Job creates or updates them after every install and upgrade (redirect
`https://<host>/oauth2/callback` and `https://<host>/sso/callback`, the secrets `kubeflow-client-secret`
and `litellm-client-secret` of the Catalyx Secret); with the value empty, it deletes them. Inside the
cluster LiteLLM and oauth2-proxy talk to Keycloak over its Service `catalyx-keycloak.ai-platform-poc.svc:8080`,
so they never need to trust the router's certificate; the browser uses the public identity address.

Programs never sign in to Keycloak for LiteLLM or Kubeflow: they use a LiteLLM key for models, and a Catalyx
access token (OAuth2 client credentials) for services behind the Catalyx API gateway.

### Which way a call goes

| Call | Path | Checked by |
| --- | --- | --- |
| A person uses Catalyx | router → `catalyx-web` / `catalyx-api` | The API: Keycloak token and role |
| A program calls a REST service | router → `catalyx-gateway` (Envoy) → the service | Envoy: JWT, the service's audience, rate limits ([gateway.md](gateway.md)) |
| A program calls a model | router → `catalyx-litellm` → the model's endpoint (a KServe model: its Service in `ai-platform-poc-models`, inside the cluster) | LiteLLM: its key, the key's models, budget and limits ([litellm.md](litellm.md)) |
| A person opens a notebook | router → `oauth2-proxy` → `kubeflow-ingressgateway` → the notebook pod | oauth2-proxy (sign-in), Istio (token), Kubeflow's per-profile policy ([below](#kubeflow-workspaces-and-pipelines)) |

Models do not go through the Catalyx API gateway, and REST services do not go through LiteLLM (D50).

## Catalyx Core: the big picture

```mermaid
flowchart LR
  user([Browser]) -- HTTPS --> ing

  subgraph cluster["Namespace ai-platform-poc"]
    ing["Ingress<br/>catalyx-app · catalyx-keycloak"]
    web["Web UI<br/>catalyx-web"]
    api["API<br/>catalyx-api"]
    gw["API gateway<br/>catalyx-gateway"]
    svc["Published services<br/>(any namespace)"]
    hello["Sample app<br/>catalyx-hello"]
    kc["Keycloak<br/>catalyx-keycloak"]
    pg[("PostgreSQL<br/>catalyx-postgres")]
    bk["Nightly backup<br/>catalyx-postgres-backup"]
    bpvc[("Backup disk")]

    ing -- "app address /" --> web
    ing -- "app address /api" --> api
    ing -- "app address /gateway" --> gw
    gw --> svc
    gw --> hello
    gw -. "routes, limits" .-> api
    api -. "services, access tokens" .-> kc
    gw -. "signing keys" .-> kc
    ing -- "identity address" --> kc
    api -. "signing keys" .-> kc
    kc --> pg
    bk --> pg
    bk --> bpvc
  end
```

Seven parts, each with one job:

| Part | Job |
| --- | --- |
| Web UI (React) | The chat-first app in the browser, the admin console (D40), and preview screens with sample data (D38) |
| API (Rust) | Decides who may do what in Catalyx itself |
| API gateway (Envoy) | Checks every call to a published service: token, the service's permission, rate limit ([gateway.md](gateway.md)) |
| Sample app hello (Rust) | A hello world REST API behind the gateway that every developer may call: the first thing to try ([gateway.md](gateway.md#the-sample-app-hello)) |
| Keycloak | Sign-in, users, roles and tokens (OpenID Connect) |
| PostgreSQL | Keycloak's data |
| Backup job | A nightly copy of the database |

Two web addresses lead into the cluster:

- **App address** (for example `catalyx.example.com`): the web UI, the API under `/api`, and the published
  services under `/gateway/<service>/`.
- **Identity address** (for example `id.example.com`): Keycloak's sign-in pages and admin consoles.

## How a request flows

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser (web UI)
  participant K as Keycloak (identity address)
  participant A as API (app address /api)

  B->>K: Sign in (Authorization Code + PKCE)
  K-->>B: Access token: issuer, audience catalyx-api, roles, 5 min lifetime
  B->>A: GET /api/... with Authorization: Bearer token
  Note over A: Check signature (Keycloak's keys, cached),<br/>issuer, audience, expiry, then the role
  A-->>B: 200, or 401 (bad token) / 403 (missing role)
  B->>K: Refresh before the token expires (new token, current roles)
```

1. The browser opens the app address and the web UI loads. It reads its settings (Keycloak address, client
   id) from `/config.json`, which comes from a ConfigMap.
2. The user clicks *Sign in*, is sent to Keycloak, signs in, and comes back with a code that the web UI
   exchanges for tokens (Authorization Code flow with PKCE, client `catalyx-web`). Tokens stay in memory,
   never in `localStorage`.
3. The web UI calls the API on the same address under `/api`, with the access token. No CORS is needed.
4. The API checks the token: signature against Keycloak's keys, issuer = the identity address, audience =
   `catalyx-api`, expiry (5 s tolerance). Then it checks the role the endpoint needs. A missing or invalid
   token gets `401`, a missing role gets `403`. Both carry `"source":"catalyx-api"` in the body.
5. Access tokens live 5 minutes. The web UI refreshes them by itself, and each new token carries the user's
   current roles. That is why a granted or revoked permission takes effect within 5 minutes.

The web UI also reads the roles from the token, but only to decide which panels to show. The API checks
every role again on every request; hiding a button is never the security.

### A call through the API gateway

```mermaid
sequenceDiagram
  autonumber
  participant P as Program reports (access token: client ID + secret)
  participant K as Keycloak (identity address)
  participant G as API gateway (app address /gateway)
  participant S as Service (for example hello)

  P->>K: POST token URL, grant_type=client_credentials, cred-reports + secret
  K-->>P: JWT of cred-reports: audiences of its apps, 5 minutes
  P->>G: GET /gateway/hello/ with Authorization: Bearer JWT
  Note over G: JWT signature and issuer, expiry,<br/>the service's audience, not a revoked or ended token (azp),<br/>the token's own rate limit, the service's rate limit
  G->>S: GET / with the JWT
  S-->>P: The service's answer
```

This is the standard OAuth2 client credentials grant (D48): the program renews its JWT every few minutes,
as OAuth2 libraries do. A person's sign-in token takes the same path from step 3. The API is not on the
request path: Envoy gets its routes, the access tokens' limits and the list of revoked ones from the API
(REST xDS every 3 s, on port 8082 that only gateway pods may reach), built from `values.yaml` and what is in
Keycloak, and keeps the last ones while the API is unreachable. Details: [gateway.md](gateway.md).

## Security model

| Question | Answer |
| --- | --- |
| Who signs users in? | Keycloak, realm `catalyx` |
| Where are roles stored? | In Keycloak, as client roles of `catalyx-api` ([access.md](access.md)) |
| Who enforces roles? | The API, on every request. Nothing in front of it (ingress, router) is trusted. For a published service, the gateway checks who may call it and the service checks the rest |
| How does the API trust a token? | RS256 signature checked against Keycloak's public keys, fetched from the in-cluster Service `catalyx-keycloak:8080` (cached, refreshed every 5 minutes and when a token names an unknown key) |
| Who can grant permissions? | Members of group `catalyx-admins`, in the `catalyx` realm's admin console |
| Who can change Keycloak itself? | The super admin `catalyx-kc-admin` (master realm) |
| Is every change recorded? | Yes: Keycloak admin events, kept 90 days; changes made in Catalyx (published services, access tokens, workspaces) are also log lines with `target` `catalyx::audit`, and the workspaces' in their audit table |
| What do the logs show of a request? | The API's line: request id, method, route, path without the query string, status, duration, the caller's username and client, why it was refused. Never tokens, secrets, passwords or bodies. The request id comes back in the header `x-request-id`; the web app shows it with server errors ([operations.md](operations.md#logs)) |
| Where are passwords? | Only in a Secret: `catalyx-secrets`, or your own Secret named in `passwords.existingSecret` |
| Who can reach the database? | Only Keycloak and the backup job, and with workspaces the API and the reconciler (NetworkPolicy `catalyx-postgres`) |
| What else can reach the pods? | Only what is written down: in each of our namespaces our pods refuse incoming connections by default and opens the public ports, the health and metrics ports and the [contracts](#contracts-between-namespaces) (D65, `networkPolicy.enabled`, on by default) |
| Who may call a published service? | Whoever holds the service's Keycloak role `invoke`; the gateway checks the token for the service's audience ([gateway.md](gateway.md)) |
| How do programs call one? | With an access token made in the app: a Keycloak client `cred-<name>` whose service account holds `invoke` of the chosen apps. The program gets 5-minute JWTs with its client ID and secret (OAuth2 client credentials; the secret is shown once and kept by Keycloak) and calls the gateway with them. Revoked by its owner or an admin (no new JWT, and the gateway refuses the ones it has within seconds), and by the API within 5 minutes when the owner loses access |
| What may the API change in Keycloak? | Through its service account (client `catalyx-api`, secret `api-client-secret`): clients and users of realm `catalyx` (realm-management `manage-clients`, `manage-users` and their view/query rights), for published services (`svc-*`) and access tokens (`cred-*`); it reads the login events (`view-events`) for when each access token was last used. Every change is an admin event |
| Who can reach the API's gateway port and hello? | Only gateway pods (NetworkPolicies `catalyx-api` and `catalyx-hello`, with `networkPolicy.enabled`) |
| Who may use LiteLLM's admin UI? | Members of `catalyx-admins`, through Keycloak (client `litellm`), and the break-glass user `admin` ([LiteLLM](#litellm-the-model-gateway)) |
| Who may call a model? | A program with a LiteLLM key, made by a LiteLLM admin, limited to the models, budget and requests a minute on that key |
| Who may reach a KServe model? | Only LiteLLM's namespace (NetworkPolicy `catalyx-models-from-litellm`); programs go through LiteLLM with a key |
| Who may open Kubeflow? | Any Catalyx account (client `kubeflow`); inside, only the profiles the person owns or was added to ([Kubeflow](#kubeflow-workspaces-and-pipelines)) |

## The components

Each component below: the problem it solves, the Kubernetes objects it runs as, why it is built this way,
and what is different on OpenShift.

### Ingress: the way in

| | |
| --- | --- |
| Solves | Brings HTTPS traffic from outside the cluster to the right service, by address and path |
| Runs as | Ingress `catalyx-app` (`/api` → API, `/gateway` → API gateway, `/` → web) and Ingress `catalyx-keycloak` (→ Keycloak) |
| Why this way | Ingress is the one exposure object that every cluster serves with only namespace rights. Gateway API needs a GatewayClass that a cluster-admin installs on OpenShift; a Route exists only on OpenShift. TLS ends at the ingress controller: `tls: [{}]` means "use the controller's default certificate", so the chart holds no certificates. `ingress.tlsSecret` names one when a cluster has no default |
| On OpenShift | The router turns each Ingress into edge Routes (one per path) on the router's wildcard certificate, with `http` redirected to `https`. The annotation `route.openshift.io/termination: edge` asks for that; other controllers ignore it. `oc get routes` shows them |

### Web UI: `catalyx-web`

| | |
| --- | --- |
| Solves | The landing (sign-in) page, the app, the admin console, and the preview screens of deploying by chat |
| Runs as | Deployment + Service (port 8080); ConfigMap `catalyx-web-config` mounted as `/config.json`; image `<imageRegistry>/catalyx-web:<commit>`. With `ingress.caSecret`, only the key `ca.crt` of that Secret (optional: it may not exist) is mounted and served at `/ca.crt` |
| Why this way | A static React build served by `nginx-unprivileged`: no root, any user ID. nginx serves the files, sends every unknown path to `index.html` (single-page app) and sets the caching and security headers. The page reads its settings from `/config.json` at runtime, so the same image runs on every cluster without a rebuild. Sign-in uses the standard browser flow with PKCE; tokens stay in memory only. The API is on the same address under `/api`, so the browser needs no CORS. The look follows the Vodafone palette with a light and a dark theme (a day/night toggle in the app, while the landing page is always dark; the choice is kept in `localStorage`, tokens never are). Icons are inline SVG and the font (Inter) is bundled into the build, so the page loads nothing from the internet |
| On OpenShift | Nothing different: the image works with the random user ID OpenShift assigns |

### API: `catalyx-api`

| | |
| --- | --- |
| Solves | Decides who may call what: the only place that enforces roles |
| Runs as | Deployment + Service (port 8080, and 8082 for the gateway's routes and limits); ConfigMap `catalyx-api-config`; Secret key `api-client-secret`; image `<imageRegistry>/catalyx-api:<commit>`. Health checks and metrics (`/metrics`, D62) on port 8081, which is not in the Service and never exposed. With `networkPolicy.enabled`, NetworkPolicy `catalyx-api` lets only gateway pods reach 8082 |
| Why this way | Every request is checked here: signature, issuer, audience, expiry, then the role from `resource_access.catalyx-api.roles`. It trusts nothing in front of it, so security is the same whatever ingress a cluster has. Keycloak's keys come from the in-cluster Service, not the public address (no hairpin traffic, no certificate trust needed inside the cluster). The pod reports ready only once it has the keys. Error responses carry `"source":"catalyx-api"`, so a test can tell an API refusal from a proxy's. Small distroless image, read-only root filesystem. The API also keeps the services published from the app, in Keycloak, through its own service account (client `catalyx-api`, client credentials, the realm-management roles to manage clients and users): Keycloak stays the one store for who may call what (D42). The same way it keeps access tokens, as hashes on clients `cred-<name>`, and swaps them for Keycloak JWTs when the gateway asks (D44) |
| On OpenShift | Nothing different |

Endpoints today:

| Endpoint | Needs role | Returns |
| --- | --- | --- |
| `GET /api/core/status` | `catalyx-developer` | The caller's identity and roles: proves the token works end to end |
| `GET /api/admin/status` | `catalyx-admin` | Environment name, version, commit, and whether the API has Keycloak's keys |
| `GET /api/systems` | `catalyx-developer` or `catalyx-admin` | The systems the platform runs on and whether each works (below) |
| `GET /api/models/status` | `catalyx-model-host` | Confirms the caller may host models; the model endpoints will need the same role |
| `GET /api/gateway/services` | `catalyx-developer` | Every service behind the gateway, with status and owner ([gateway.md](gateway.md)) |
| `POST /api/gateway/services` | `catalyx-developer` | Asks to publish a service: Keycloak client `svc-<name>` with role `invoke`, granted to the caller; status `pending` |
| `POST /api/gateway/services/<name>/approve` | `catalyx-admin` | Approves it; the gateway routes it within seconds |
| `DELETE /api/gateway/services/<name>` | `catalyx-developer` (its owner) or `catalyx-admin` | Removes it and its Keycloak client |
| `GET /api/credentials` | `catalyx-developer` | The caller's access tokens (an admin: all), never a secret |
| `POST /api/credentials` | `catalyx-developer` | Makes an access token for apps the caller may call (an admin: any): client ID, token URL and the client secret, which is in this answer only |
| `POST /api/credentials/<name>/secret` | `catalyx-developer` (its owner) or `catalyx-admin` | A new client secret, in this answer only; the old one stops at once |
| `POST /api/credentials/<name>/revoke` | `catalyx-developer` (its owner) or `catalyx-admin` | Revokes it: no new JWT, and the gateway refuses the ones it has within seconds |
| `DELETE /api/credentials/<name>` | `catalyx-developer` (its owner) or `catalyx-admin` | Deletes a revoked or expired one, 5 minutes after its last JWT expired |
| `POST /v3/discovery:routes`, `/v3/discovery:clusters` (port 8082) | none, gateway pods only | Envoy's routes and service clusters (REST xDS): `gateway.services` plus the approved app services, the access tokens' limits and the revoked or ended ones |
| `GET /healthz`, `GET /readyz` (port 8081) | none | Liveness; readiness (ready once the keys are loaded) |
| `GET /metrics` (port 8081) | none | Prometheus: requests by route, method and status, durations, version (D62) |
| `/api/v1/workspaces…`, `/api/v1/images` | `catalyx-developer` | With `workspaces.enabled` (D57): the caller's workspaces, notebooks, limits, members, deletion requests ([workspaces.md](workspaces.md#api-v1)) |
| `/api/v1/admin/…` | `catalyx-admin` | Plans, images, exceptions, settings, teams, every notebook, the Awaiting deletion list, the audit trail |
| `/api/v1/apps…` | `catalyx-developer`; in the team: lead or member to change, lead to delete | With `hosting.enabled` (D75): a team's apps, their revisions, rollbacks and secret values ([hosting.md](hosting.md#step-3-the-deployment-core)) |

`GET /api/systems` (D71) answers `{checked_at, systems: [{id, name, group, purpose, state, summary,
latency_ms, url, details}]}`: always the nine systems below, in this order. `state` is `ok`, `down` (part of
this install and the check failed) or `off` (not part of this install, or the API cannot check it here; the
summary says which). A developer gets the state and the summary; an admin also `url` (the public address)
and `details` (label and value pairs: version, the address asked, counts, the error text). The checks run
together with 2 s each, the answer is kept for 15 s, and the endpoint answers 200 whatever the states. A
check claims only what it asked:

| `id` | What the API asks | `off` when |
| --- | --- | --- |
| `api` | Nothing: it answers | never |
| `keycloak` | Whether it holds Keycloak's signing keys (read from the in-cluster Service every 5 minutes) | never |
| `gateway` | Envoy's up route (`catalyx-gateway:8080/gateway/`, which Envoy has once it took its routes from the API) and whether the list of services is loaded from Keycloak | `gateway.enabled` is off |
| `database` | `SELECT 1` on the API's own connection (database `catalyx`) | `workspaces.enabled` is off: the API then has no database connection and PostgreSQL does not admit it |
| `kubernetes` | One list of notebooks (`limit=1`) as ServiceAccount `catalyx-api`, the right it has | `workspaces.enabled` is off: the pod then has no token |
| `kubeflow` | The same answer: Kubernetes serves Kubeflow's Notebook kind. Kubeflow's own pods admit only their namespace and are not asked | `hosts.kubeflow` is unset, or `workspaces.enabled` is off |
| `models` | Nothing yet: the API's account has no right on KServe's objects, and the models admit LiteLLM only | always |
| `litellm` | `http://catalyx-litellm.<ns>-litellm.svc:4000/health/liveliness` | `hosts.litellm` is unset |
| `observability` | `http://catalyx-grafana.<ns>-observability.svc:3000/api/health`: Grafana stands for the stack, because Prometheus, Loki and Alertmanager admit only their own namespace | `hosts.grafana` is unset |

### Workspaces: `catalyx-workspaces`

| | |
| --- | --- |
| Solves | Notebooks for people and teams on Kubeflow, within limits the admin console sets (D57, [workspaces.md](workspaces.md)) |
| Runs as | With `workspaces.enabled`: Deployment `catalyx-workspaces` (the API image, `catalyx-api workspaces`; no Service, no Ingress; health and metrics on port 8081), ServiceAccounts `catalyx-workspaces` and `catalyx-api` (the API pods then mount a token), Role and RoleBinding `catalyx-workspaces-lease` (its Lease), Job `catalyx-workspaces-database-<revision>` (one per Helm revision, not a hook: makes the database `catalyx` and its user, not a superuser, in the in-chart PostgreSQL); Secret key `catalyx-database-password` |
| Why this way | The API keeps few rights: it may manage Notebooks only in workspace namespaces, through a RoleBinding the reconciler makes in each. The reconciler holds the rest (Profiles, member bindings, Istio and network policies, volumes), and an admission policy keeps it inside workspace namespaces. Every loop (30 s) it makes each workspace's objects from the database and Keycloak with server-side apply, and repairs drift. One replica works, the others stand by (Lease). Notebooks are listed from Kubernetes, never copied into the database. Its cluster rights and the admission policies are not in this chart, which stays namespace-scoped: they come with Kubeflow (`addons/kubeflow/overlay/catalyx-workspaces.yaml`) |
| On OpenShift | Nothing different; notebooks run under `nonroot-v2` in their workspace (the image's user 1000, `fsGroup: 100` from Kubeflow's notebook controller) |

### API gateway: `catalyx-gateway`

| | |
| --- | --- |
| Solves | One checked way in for the services Catalyx publishes: who may call which service, and how often |
| Runs as | Deployment + Service (port 8080); ConfigMap `catalyx-gateway-config` (Envoy's fixed part: listener, token check, error bodies; routes and service clusters come from the API every 3 s over REST xDS, D42); image `docker.io/envoyproxy/envoy:distroless-v1.40.2`. Health (`/ready`) and metrics (`/stats/prometheus`) on port 8081, which is not in the Service; Envoy's admin interface listens on 127.0.0.1 only |
| Why this way | Envoy checks the token (signature with Keycloak's keys from the in-cluster Service, issuer, expiry), the service's audience, that it is not a revoked access token's, the access token's own rate limit and the service's, then forwards the request with the token. It asks nothing on the request path (D48). It is a plain Deployment, so it needs no CRDs, cluster roles or node agents, unlike Istio or kgateway (D41). Its own answers are JSON with `"source":"catalyx-gateway"`; the services' answers pass unchanged. One JSON log line per request names the calling client and user |
| On OpenShift | Nothing different: runs as the assigned user ID, read-only root filesystem |

### Sample app: `catalyx-hello`

| | |
| --- | --- |
| Solves | Something real to call through the gateway from the first install: try tokens, access tokens and the Playground |
| Runs as | Deployment + Service `catalyx-hello` (port 8080), the `catalyx-api` image with command `/usr/local/bin/catalyx-hello`; health and metrics on port 8081, not in the Service. Published as `hello` in `gateway.services`; `gateway.hello.enabled: false` removes it. With `networkPolicy.enabled`, NetworkPolicy `catalyx-hello` lets only gateway pods reach 8080 |
| Why this way | It checks the token itself (issuer, audience `svc-hello`, expiry) as every published service should, with the API's key cache. No image of its own to build, scan and pin |
| On OpenShift | Nothing different |

### Keycloak: `catalyx-keycloak`

| | |
| --- | --- |
| Solves | Sign-in, users, roles and tokens (OpenID Connect) |
| Runs as | Deployment + Service (8080); Service `catalyx-keycloak-management` (9000: health, `/metrics`); ConfigMaps `catalyx-keycloak-config` and `catalyx-keycloak-realm`; Job `catalyx-keycloak-admin` (after every install and upgrade: the permanent admin, and the clients `kubeflow` and `litellm`) |
| Why this way | The official image (`quay.io/keycloak/keycloak`). Keycloak publishes no Helm chart (only an operator, which needs cluster-admin), and the community chart fixes user IDs that OpenShift rejects. Its hostname is fixed to the identity address, so the token issuer never changes. It speaks plain HTTP inside the cluster and trusts the ingress's `X-Forwarded-*` headers. The realm comes from Git ([`files/realm-catalyx.json`](../core/chart/files/realm-catalyx.json)) and is imported on the first start only. Keycloak starts with a temporary admin; after every install or upgrade the Job creates the permanent admin `catalyx-kc-admin` and deletes the temporary one, as Keycloak recommends. Upgrades replace pods all at once (`Recreate`) so that only one Keycloak version changes the database schema; with two or more replicas the pods form a cluster through the database |
| On OpenShift | Nothing different: no fixed user ID, the router provides TLS |

What the realm `catalyx` contains:

| Item | What it is |
| --- | --- |
| Client `catalyx-web` | Public client of the web UI: Authorization Code + PKCE, redirects only to the app address |
| Client `catalyx-api` | Holds the roles. An audience mapper on `catalyx-web` puts `catalyx-api` into every token. Confidential, with a service account the API uses to keep published services and access tokens (D42, D48) |
| Client `svc-hello` | The sample app's permission: role `invoke` |
| Clients `kubeflow`, `litellm` | Sign-in of Kubeflow (oauth2-proxy; it also signs in on `hosts.notebooks`, a second redirect, D73) and of LiteLLM's admin UI: confidential, Authorization Code, one redirect each, a `groups` claim. Not in the realm file: the admin Job keeps them from `hosts.kubeflow` / `hosts.litellm` (D53) |
| Clients `svc-<name>`, `cred-<name>` | Made by the API: a service published from the app (role `invoke`, attributes `catalyx.gateway.*`); an access token (confidential, service account, JWTs of 5 minutes, the app's address as web origin, attributes `catalyx.credential.*`) |
| Roles | `catalyx-developer` (includes `svc-hello` `invoke`), `catalyx-admin` (includes `catalyx-developer`), `catalyx-model-host` ([access.md](access.md)) |
| Group `catalyx-admins` | Catalyx admins: the `catalyx-admin` role plus user management in this realm |
| Admin events | On, with details, kept 90 days: every permission change is recorded |
| Login events | `CLIENT_LOGIN` and `CLIENT_LOGIN_ERROR`, kept 90 days: every JWT issued to a client. The API reads them to show when each access token was last used |
| Test users and clients | `dev1`, `admin1`, `both1`, `norole1` and the `catalyx-acceptance*` clients, only with `testUsers=true`. The tests publish the services they need through the API and remove them |

### PostgreSQL: `catalyx-postgres`

| | |
| --- | --- |
| Solves | Keeps Keycloak's data: realm, users, sessions; with workspaces, also Catalyx's own database `catalyx` (plans, workspaces, exceptions, deletions, audit) |
| Runs as | StatefulSet (1 pod) + Service; its disk comes from a PVC template (`data-catalyx-postgres-0`); ConfigMap `catalyx-database`; NetworkPolicy `catalyx-postgres` |
| Why this way | A StatefulSet gives the database a stable name and its own disk that survives restarts. The PVC is kept when the StatefulSet is deleted, scaled down or uninstalled. The official `postgres` image: Bitnami's images became paid in 2025, and CloudNativePG needs an operator (cluster-admin). The pod sets no user ID: on Kubernetes the image starts as root and switches to its own `postgres` user; on OpenShift it runs as the assigned one. Only Keycloak and the backup job may connect (NetworkPolicy). A company PostgreSQL can replace it: `postgres.enabled: false` + `externalDatabase` |
| On OpenShift | Runs under the restricted SCC with the assigned user ID; the disk comes from the cluster's default StorageClass |

### Backup: `catalyx-postgres-backup`

| | |
| --- | --- |
| Solves | Recovering from lost data or a bad change |
| Runs as | CronJob (02:00 every night) + PVC `catalyx-postgres-backup` |
| Why this way | `pg_dump` in custom format, one file per database (`keycloak`, and `catalyx` with workspaces): portable across clusters and PostgreSQL versions, and restorable in part. Dumps older than 7 days are deleted. The PostgreSQL pod mounts the backup disk too: that makes the disk bind at install time (many StorageClasses wait for the first pod, which would leave `helm --wait` hanging) and lets a restore run right there. The job runs on the database's node, so a ReadWriteOnce disk works on any storage. It waits until the database is reachable, because new pods can start before their network policy is in place. Copying the dumps off the cluster is the platform backup tool's job |
| On OpenShift | Nothing different |

### Settings and passwords

| | |
| --- | --- |
| Solves | Keeping configuration out of the images, and passwords out of configuration |
| Runs as | ConfigMaps (`catalyx-database`, `catalyx-keycloak-config`, `catalyx-api-config`, `catalyx-web-config`, `catalyx-gateway-config`, `catalyx-keycloak-realm`, `catalyx-info`) and Secret `catalyx-secrets` |
| Why this way | The same images run everywhere; each pod reads its settings from its own ConfigMap (`envFrom`) and its passwords from the Secret only. Each pod carries a checksum of its settings, so changing them restarts exactly the pods that use them. In production the passwords come from a Secret you manage (`passwords.existingSecret`, filled by Vault or External Secrets); the install stops if that Secret lacks a key. `catalyx-info` holds the addresses for the tests and scripts |
| On OpenShift | Nothing different |

## LiteLLM: the model gateway

LiteLLM gives every model one address and one API, OpenAI's (`/v1/chat/completions`, `/v1/embeddings`,
`/v1/models`), whatever serves the model behind it. A program gets a LiteLLM key, and the key carries what
the program may use: which models, how many requests and tokens a minute, what budget. LiteLLM logs each
call's spend against the key (D50).

```mermaid
flowchart LR
  program([Program]) -- "Bearer sk-… key<br/>/v1/chat/completions" --> ing
  admin([Catalyx admin]) -- "/ui, Login with SSO" --> ing

  subgraph ns["Namespace ai-platform-poc-litellm (addons/litellm/chart)"]
    ing["Ingress catalyx-litellm<br/>edge Route"]
    proxy["LiteLLM proxy · catalyx-litellm :4000<br/>/v1 API · management routes · /ui"]
    cfg["ConfigMap catalyx-litellm-config<br/>config.yaml"]
    sec["Secret catalyx-litellm-secrets"]
    db[("PostgreSQL · catalyx-litellm-postgres :5432<br/>keys, teams, budgets, models, spend")]
    bk["CronJob catalyx-litellm-postgres-backup<br/>nightly pg_dump → PVC"]
    ing --> proxy
    bk --> db
    proxy --> db
    cfg -.-> proxy
    sec -.-> proxy
  end

  proxy -- "OpenAI-compatible call" --> models["Model endpoints<br/>(KServe models in ai-platform-poc-models,<br/>or any OpenAI-compatible endpoint)"]
  proxy -. "SSO: token and user info<br/>over the Keycloak Service" .-> kc["Keycloak · ai-platform-poc"]
```

| | |
| --- | --- |
| Solves | One OpenAI-compatible API for every model; a key per program with its models, budget and limits; spend per key, team and model; an admin UI for all of it |
| Runs as | Namespace `ai-platform-poc-litellm`. Deployment + Service `catalyx-litellm` (port 4000, image `ghcr.io/berriai/litellm`, one replica); StatefulSet + Service `catalyx-litellm-postgres` with PVC `data-catalyx-litellm-postgres-0`; CronJob `catalyx-litellm-postgres-backup` (nightly `pg_dump`) with PVC `catalyx-litellm-postgres-backup`, mounted by PostgreSQL at `/backup` and kept on uninstall; ConfigMap `catalyx-litellm-config` (LiteLLM's `config.yaml`); Secret `catalyx-litellm-secrets`; Ingress `catalyx-litellm`; NetworkPolicies `catalyx-default-deny`, `catalyx-litellm`, `catalyx-litellm-postgres` (D65); Pod `catalyx-litellm-test` for `helm test` |
| Why this way | Our own small chart with the Catalyx conventions (D51): one static values file and a schema, standard objects only, no fixed UID, an Ingress, `helm test`. LiteLLM's upstream chart runs its database migrations as a pre-install hook, before its database exists, and is built for scaling out. One replica because the proxy migrates its database when it starts. Models are kept in its database (`store_model_in_db`), so adding one (`/model/new` or the UI) needs no redeploy. Health: `/health/liveliness` (liveness, and a startup check that waits for the first migration) and `/health/readiness` |
| On OpenShift | Nothing different: the image runs as the assigned user ID, the router makes the Ingress an edge Route |

### A program calls a model

1. A LiteLLM admin makes a key for the program (`/key/generate` or the admin UI): its models, requests a
   minute, budget, an alias. The key starts with `sk-` and is shown once.
2. The program calls `https://<litellm address>/v1/chat/completions` with `Authorization: Bearer <key>` and
   a model name.
3. LiteLLM looks the key up in its database: valid, not expired, the model allowed, within its limits and
   budget. Otherwise it refuses the call (401 for an unknown key, 429 over a limit).
4. It forwards the call to the model's endpoint (from the model list: `api_base`, the provider's own key),
   streams the answer back and logs the tokens and spend against the key.

The master key (`master-key`) can do everything, so it stays with the platform team and is never given to
a program.

### A Catalyx admin signs in to the admin UI

1. `https://<litellm address>/ui`, *Login with SSO*: LiteLLM sends the browser to Keycloak's public
   address (realm `catalyx`, client `litellm`).
2. After the password, Keycloak sends the browser back to `/sso/callback` with a code.
3. LiteLLM exchanges the code and reads the user info over Keycloak's in-cluster Service, with the client
   secret `sso-client-secret`.
4. The `groups` claim must hold `catalyx-admins` (`ui_access_mode: restricted_sso_group`). That is checked
   before LiteLLM creates a user, so anyone else gets 403 and takes no seat (LiteLLM's free SSO allows
   5 users). Members get the LiteLLM role `proxy_admin`.

`admin` with `ui-password` keeps working as the break-glass sign-in. Checking Keycloak JWTs on API calls is a
LiteLLM Enterprise feature, so programs use LiteLLM keys.

### What LiteLLM keeps

| Secret key | What it is |
| --- | --- |
| `master-key` | LiteLLM's admin key (starts with `sk-`) |
| `ui-password` | The admin UI's break-glass password, user `admin` |
| `database-password` | The PostgreSQL user `litellm`; set before the first install |
| `sso-client-secret` | The secret of Keycloak client `litellm`; the same value as the Catalyx Secret's `litellm-client-secret` |

Production names its own Secret in `passwords.existingSecret`. Limits today: no backup job for its
PostgreSQL yet, and one replica (scaling out needs LiteLLM's migration Job and Redis for shared limits).
Details: [litellm.md](litellm.md).

## Kubeflow: workspaces and pipelines

Kubeflow gives the platform its workspaces: JupyterLab and VS Code notebooks with the cluster's GPUs, and
Pipelines for repeatable training and data jobs, and serves models with KServe (D50, D56).
It is installed from Kubeflow's own manifests, version 1.10.2 (the release for Kubernetes 1.31-1.33), with
our overlay `addons/kubeflow/overlay/` on top, by `addons/kubeflow/install.sh` (D52). Unlike the two charts it
needs a cluster admin: Kubeflow brings CRDs, cluster roles and webhooks.

| | |
| --- | --- |
| Solves | Notebooks (JupyterLab, VS Code) a person starts from a web page, with CPU, memory, GPU and a disk of their choice; Pipelines; a dashboard; sharing a workspace with colleagues (profiles) |
| Runs as | Namespaces `kubeflow` (20 Deployments and the Metacontroller StatefulSet), `oauth2-proxy` (sign-in, 2 replicas) and the model-serving profile `ai-platform-poc-models` (D64); notebooks and runs live in workspaces (`ai-platform-poc-u-*`, `-ws-*`, D57). 304 objects from the manifests and 9 for the Catalyx workspaces, plus 3 Secrets, the profile and its 5 objects that the install script writes, every one labelled `app.kubernetes.io/part-of: catalyx-kubeflow` ([objects](#kubeflows-objects)) |
| Why this way | Kubeflow is the most capable open platform for notebooks, pipelines and serving, so we use it rather than write our own controllers (D50). Only the parts we use are installed. It runs on the cluster's own Istio and cert-manager, has its own entry so the shared Istio gateway and mesh configuration stay untouched, and runs KServe in Standard mode without Knative, sharing the one KServe object another install already owns (D54, D56). Sign-in is the Catalyx Keycloak instead of Dex (D53) |
| On OpenShift | Red Hat's `nonroot-v2` SCC (any non-root UID) only for the 21 service accounts in `kubeflow` whose pods run as fixed UIDs or get Istio's proxy, which the cluster's Istio runs as UID 1337 (in `ai-platform-poc-models` for `default`, the model pods' account), never `anyuid` or privileged; a NetworkAttachmentDefinition `istio-cni` in each namespace with Istio-injected pods, because the cluster's Istio CNI runs through Multus; every Deployment and StatefulSet on worker nodes; the router makes the Ingress an edge Route with a 300 s timeout |

### The parts

| Part | Deployment(s) | Job |
| --- | --- | --- |
| Entry | `oauth2-proxy` (ns `oauth2-proxy`), `kubeflow-ingressgateway` | Sign-in, then Kubeflow's own Istio gateway |
| Dashboard | `centraldashboard` | The home page, the profile switcher, links to every app |
| Notebooks | `jupyter-web-app-deployment`, `notebook-controller-deployment` | The page where people make notebooks, and the controller that turns a `Notebook` into a StatefulSet, Service and route |
| Pod defaults | `admission-webhook-deployment` | Adds chosen settings (`PodDefault`s) to pods in profile namespaces, for example a mounted secret |
| Profiles | `profiles-deployment` (profile controller and KFAM) | Makes each profile's namespace with its owner, roles, Istio policies and contributors |
| Pipelines | `ml-pipeline` (API), `ml-pipeline-ui`, `ml-pipeline-persistenceagent`, `ml-pipeline-scheduledworkflow`, `ml-pipeline-viewer-crd`, `ml-pipeline-visualizationserver`, `cache-server`, `kubeflow-pipelines-profile-controller` | Upload, run and schedule pipelines; reuse cached steps; set up each profile for runs |
| Runs | `workflow-controller` (Argo Workflows), `metacontroller` (StatefulSet) | Run each pipeline step as a pod in the profile namespace |
| Metadata | `metadata-grpc-deployment`, `metadata-envoy-deployment`, `metadata-writer` | What each run read and produced (ML Metadata) |
| Models | `kserve-controller-manager`, `kserve-localmodel-controller-manager`, `kserve-models-web-app` | Turns an `InferenceService` into a Deployment, a Service and an autoscaler in the profile namespace (Standard mode, no Knative, no Ingress per model); the *KServe Endpoints* page at `/kserve-endpoints/`. 11 ready-made model servers (`ClusterServingRuntime`s): Hugging Face (vLLM for LLMs), scikit-learn, XGBoost, LightGBM, TensorFlow Serving, TorchServe, Triton, MLServer and others |
| Storage | `mysql` (PVC `mysql-pv-claim`), `seaweedfs` (PVC `seaweedfs-pvc`, S3 behind Service `minio-service:9000`) | Pipelines' database and artifact store, on the default StorageClass. SeaweedFS replaces MinIO, whose image no longer exists (D55); every profile gets its own S3 user that reaches only its own artifacts |

### How a request reaches Kubeflow

Six checks, each in its own place:

```mermaid
flowchart LR
  b([Browser]) --> r["Router<br/>Ingress catalyx-kubeflow<br/>edge TLS"]
  r --> o["oauth2-proxy<br/>session cookie?"]
  o -- "no: sign-in page,<br/>or 401 for /api/" --> kc["Keycloak<br/>realm catalyx"]
  o -- "yes: + Authorization:<br/>Bearer ID token" --> g["kubeflow-ingressgateway<br/>Istio: valid Keycloak token<br/>with aud kubeflow?"]
  g -- "no token: 403" --> x1["refused"]
  g -- "kubeflow-userid = email" --> vs{"Route by path<br/>(VirtualServices)"}
  vs -- "/" --> cd["Dashboard"]
  vs -- "/jupyter/" --> jw["Notebooks page"]
  vs -- "/pipeline" --> pu["Pipelines UI"]
  vs -- "/kserve-endpoints/" --> ke["Models page"]
  vs -- "/notebook/ns/name/" --> nb["A notebook<br/>in its profile"]
  nb -. "owner or contributor?<br/>profile policy" .-> x2["else 403"]
```

| # | Where | What it checks | Objects |
| --- | --- | --- | --- |
| 1 | Router | TLS (the router's certificate) and the host | Ingress `catalyx-kubeflow` in `oauth2-proxy` |
| 2 | oauth2-proxy | A valid session. Without one: a page with *Sign in with Catalyx* for the browser, 401 for background calls (`/api/`, `/apis/`, `/ml_metadata`). Sign-in is Authorization Code with PKCE (S256), client `kubeflow`; the code is redeemed and the keys read over Keycloak's Service. The session cookie `oauth2_proxy_kubeflow` lives 10 hours and its token is refreshed every 4 minutes, because Keycloak tokens live 5 | Deployment `oauth2-proxy` (2 replicas), ConfigMap `oauth2-proxy` (from `oauth2_proxy.cfg`), Secret `catalyx-kubeflow-oidc` (client secret, cookie secret) |
| 3 | Network | Only oauth2-proxy pods reach the gateway's port 8080 | NetworkPolicy `kubeflow-ingressgateway` |
| 4 | Kubeflow's gateway | A Keycloak ID token: signature (keys from Keycloak's Service), issuer = the public identity address, audience `kubeflow`, not expired. No token: 403. It writes the token's `email` into `kubeflow-userid` and `groups` into `kubeflow-groups`, overwriting any such header the client sent | Deployment `kubeflow-ingressgateway` (injected by the cluster's Istio), RequestAuthentication `kubeflow-keycloak-jwt`, AuthorizationPolicy `kubeflow-ingressgateway-require-jwt` |
| 5 | Each app | The request came through Kubeflow's gateway (its identity `cluster.local/ns/kubeflow/sa/kubeflow-ingressgateway`), not straight from another pod or the shared gateway | AuthorizationPolicies `central-dashboard`, `jupyter-web-app`, `ml-pipeline-ui`, `kserve-models-web-app` |
| 6 | The profile | The person (`kubeflow-userid`) is the profile's owner or a contributor. The notebooks page also asks Kubernetes (SubjectAccessReview) whether that person may create the notebook | AuthorizationPolicy and RoleBindings the profile controller makes in each profile namespace |

Nothing here is shared with the cluster's other apps: the token checks select only Kubeflow's gateway and
live in `kubeflow`, and Kubeflow's per-profile policies admit only that gateway's identity (D54).

### A person starts a notebook

1. In the dashboard, *Notebooks* → *New notebook*: a name, an image (JupyterLab or VS Code), CPU, memory,
   GPUs, a disk.
2. The notebooks page checks, as that person, that they may create notebooks in the profile, then creates a
   `Notebook` object in it: a workspace such as `ai-platform-poc-ws-<team>` (with Catalyx workspaces on,
   Catalyx makes it instead, D57).
3. The notebook controller turns it into a StatefulSet, a Service and a VirtualService on
   `kubeflow/kubeflow-gateway` at `/notebook/<namespace>/<name>/`. The disk is a PVC on the
   default StorageClass and is kept when the notebook stops.
4. The pod starts in the profile namespace with Istio's proxy, under `nonroot-v2` (the images run as user
   1000) and with the `istio-cni` network.
5. *Connect* opens it through the same path: oauth2-proxy, Kubeflow's gateway, the profile's policy.

A pipeline run works the same way: the Pipelines API makes an Argo workflow, `workflow-controller` runs each
step as a pod in the profile namespace, artifacts go to SeaweedFS under `private-artifacts/<profile>/` with the
profile's own S3 keys, and what each step read and wrote goes to ML
Metadata.

### A model is served and called

1. A contributor of the model-serving profile creates an `InferenceService` in `ai-platform-poc-models` (or a
   team in its workspace): in the
   *KServe Endpoints* page or with `oc apply`. It names a model format (for an LLM `huggingface`, which
   runs vLLM), where the model comes from (`hf://…`, `s3://…`, a PVC) and CPU, memory and GPUs.
2. KServe's webhook checks and completes it; KServe's controller makes a Deployment, a Service
   `<name>-predictor` (port 80) and an autoscaler, in Standard mode: no Knative, no Ingress, no route on any
   gateway. The pod downloads the model with the storage initializer of the shared ClusterStorageContainer
   `default`, then serves it.
3. A LiteLLM admin registers it once (`/model/new`): `api_base`
   `http://<name>-predictor.ai-platform-poc-models.svc.cluster.local/openai/v1` for a Hugging Face model
   (KServe's OpenAI-compatible routes).
4. Programs call LiteLLM with their LiteLLM key; LiteLLM calls the model inside the cluster.

A model can also be a container of one's own (`spec.predictor.containers`): the example
`addons/kubeflow/examples/sklearn-iris.yaml` trains a small scikit-learn model when its pod starts and
serves it with KServe's scikit-learn server, so it needs neither a GPU nor the internet.

Only LiteLLM reaches a model's pods: NetworkPolicy `catalyx-models-from-litellm` admits connections from
`ai-platform-poc-litellm` only, and AuthorizationPolicy `catalyx-models-from-litellm` lets them past
Kubeflow's Istio policies (LiteLLM has no Istio proxy, so Istio cannot tell callers apart; the
NetworkPolicy does). Notebooks, other namespaces and the outside cannot call a model directly.

### Who may do what in Kubeflow

| Who | May |
| --- | --- |
| A Catalyx account | Sign in. Without a profile they see none: profiles are not made at sign-in (registration flow off). With Catalyx workspaces, everyone with `catalyx-developer` gets their own on their first visit to Workspaces, and teams come from Keycloak groups `/teams/<team>/{lead,member,viewer}` (D57) |
| The profile's owner (`admin1@catalyx.test` on the test cluster) | Everything in the profile; add and remove contributors in *Manage Contributors* by Catalyx email |
| A contributor | In a workspace: make, open and stop notebooks, run pipelines. In `ai-platform-poc-models`: serve models (notebooks and runs are refused there) |
| A cluster admin | Install and remove Kubeflow; make more profiles (one per team when that matters) |

Members of one profile can open each other's notebooks: Kubeflow separates by namespace, not by person.

### Kubeflow's objects

Counted from the rendered install (`addons/kubeflow/install.sh render`):

| Where | Objects |
| --- | --- |
| Cluster | 25 CRDs (notebooks, profiles, pod defaults, Pipelines' scheduled workflows and viewers, Argo Workflows, Metacontroller, KServe; none exists before, except KServe's `clusterstoragecontainers`, see below), 46 ClusterRoles and 19 ClusterRoleBindings (none aggregated into the built-in admin, edit and view roles), 3 MutatingWebhookConfigurations and 6 ValidatingWebhookConfigurations (pod defaults, the Pipelines cache, KServe: only Kubeflow's own namespaces, KServe's own objects and pods labelled `serving.kserve.io/inferenceservice`), 11 ClusterServingRuntimes, ClusterStorageContainer `default`, PriorityClass `workflow-controller`, Namespaces `kubeflow` and `oauth2-proxy` |
| `kubeflow` | 23 Deployments, 1 StatefulSet, 20 Services, 26 ServiceAccounts, 14 Roles, 15 RoleBindings (one of them `catalyx-scc-nonroot-v2`), 18 ConfigMaps, 1 Secret (KServe's webhook certificate, filled by cert-manager), 2 PVCs, 25 NetworkPolicies (one of them `catalyx-metrics-from-prometheus`), Istio: 1 Gateway, 6 VirtualServices, 8 DestinationRules, 13 AuthorizationPolicies, 1 RequestAuthentication; cert-manager: 3 Issuers, 3 Certificates (the webhooks' TLS); 1 DecoratorController, 1 LimitRange (default requests), NetworkAttachmentDefinition `istio-cni` |
| `oauth2-proxy` | Deployment, Service, ServiceAccount, 3 ConfigMaps, Ingress `catalyx-kubeflow`, LimitRange; Secret `catalyx-kubeflow-oidc` (written by the install script, not in the manifests) |
| Secrets the install script writes | `catalyx-kubeflow-oidc` in `oauth2-proxy` (Keycloak client secret, cookie secret); `mysql-secret` (Pipelines' MySQL, user `root`) and `mlpipeline-minio-artifact` (Pipelines' artifact store) in `kubeflow`. Random on the first install, kept on every rerun, never in Git: Kubeflow's own ones hold public defaults (MySQL `root` without a password, `minio`/`minio123`) and are left out of the manifests |
| `ai-platform-poc-models` | Profile `ai-platform-poc-models` (the profile controller makes the namespace, its roles and Istio policies); the install script adds [`models-namespace.yaml`](../addons/kubeflow/models-namespace.yaml): NetworkAttachmentDefinition `istio-cni`, RoleBinding `catalyx-scc-nonroot-v2` for `default` (model pods), ResourceQuota `catalyx-serving-only` (no notebooks, no Argo workflows), AuthorizationPolicy and NetworkPolicy `catalyx-models-from-litellm` |
| Shared, not changed | CRD `clusterstoragecontainers.serving.kserve.io` and ClusterStorageContainer `default`: when another KServe install already has them (on the test cluster the Helm release `llmisvc-crd` in `kserve`), the install script uses them as they are and leaves them out of its apply (D56) |

### Limits today

- **The artifact store is one SeaweedFS pod on a 5 GiB disk.** Each profile reaches only its own artifacts
  (its own S3 user), but the store has no second replica and no backup yet; grow the PVC before large
  runs. Kubeflow's NetworkPolicies let profile namespaces reach only its S3 port, and only pods in
  `kubeflow` reach MySQL.
- **Notebooks run until someone stops them** (idle culling is off: Kubeflow's culler would stop VS Code
  notebooks in use, D57), GPUs included. With Catalyx workspaces, the running limit per person caps it.
- **Sign-out** ends the Kubeflow session only; the Keycloak session stays.
- **Models are reached only through LiteLLM**, inside the cluster; there is no public address per model, and Catalyx has no screens for them yet.
- **No removal script yet.** Install, check and removal by hand: [kubeflow.md](kubeflow.md).

## Observability: metrics and logs

The platform brings its own monitoring, in one chart, `addons/observability/chart`, in namespace
`ai-platform-poc-observability` (D59). It uses nothing the cluster ships (no operators, no CRDs, not
OpenShift's monitoring or logging) and changes none of it.

```mermaid
flowchart LR
  subgraph nodes["Every node"]
    files["/var/log/containers<br/>(the pods' stdout)"]
    fb["Fluent Bit"]
    ne["node-exporter :9110"]
    kubelet["kubelet :10250<br/>cAdvisor, volumes"]
  end
  subgraph obsns["ai-platform-poc-observability"]
    loki[("Loki · 30 days")]
    prom[("Prometheus · 15 days")]
    am["Alertmanager"]
    ksm["kube-state-metrics"]
    graf["Grafana"]
  end
  pods["Annotated pods<br/>Keycloak, gateway, reconciler, ..."]
  siem["Company SIEM<br/>(optional)"]
  files --> fb --> loki
  fb -.-> siem
  prom --> ne
  prom --> kubelet
  prom --> ksm
  prom --> pods
  graf --> prom
  graf --> loki
  prom --> am
  am -. "e-mail, Teams<br/>(when set)" .-> ops([Operations])
  admin([Catalyx admin]) -- "grafana-… · Keycloak sign-in" --> graf
```

- **What is watched:** the namespaces matching one regular expression (Catalyx, LiteLLM, the workspaces,
  Kubeflow, oauth2-proxy). Logs come from the containers' log files on each node, read by Fluent Bit, with
  the pod's namespace, app and container as Loki labels; the JSON lines of D58 become fields. Metrics come
  from the kubelets (containers' CPU and memory, volumes' fill), kube-state-metrics, node-exporter and every
  pod with the `prometheus.io/scrape` annotations (core/chart sets them on Keycloak, the gateway and the
  reconciler).
- **Who sees it:** only Grafana has an address; Keycloak client `grafana` (kept by the Catalyx admin Job when
  `hosts.grafana` is set) lets `catalyx-admins` in. Loki and Prometheus answer their own namespace only.
- **Rights:** cluster roles to read pods, nodes and the kubelets' metrics; Fluent Bit (root, privileged,
  read-only `/var/log`) and node-exporter (host network and processes) use the node, and on OpenShift the
  `privileged` SCC. No secrets are read.
- **Alerts:** rules in Prometheus, shown in Grafana; Alertmanager e-mails them and posts them to a Teams
  channel when those are set (D63).

Details, install and the SIEM output: [observability.md](observability.md).

## Built for Kubernetes and OpenShift

Rules that hold for the Catalyx chart, and why. LiteLLM's chart follows the same rules: namespace-scoped
standard objects, one values file with a schema, no fixed user ID, fixed `catalyx-litellm-*` names, health
checks and `helm test`. Kubeflow cannot (it brings CRDs, cluster roles and webhooks); its own rules are in
[its section](#kubeflow-workspaces-and-pipelines) and D52. The observability chart keeps them too, except
two it cannot: it reads pods and nodes cluster-wide (cluster roles) and its two node readers use the node's
files (hostPath), so a cluster admin installs it (D59).

| Rule | Why |
| --- | --- |
| Only namespace-scoped objects; no CRDs, no cluster roles | Namespace-admin rights are enough to install, as on the OpenShift project. The workspaces' cluster rights come with Kubeflow, which a cluster admin installs |
| Only standard Kubernetes objects (Ingress, Deployment, StatefulSet, CronJob, Service, ConfigMap, Secret, PVC, NetworkPolicy, PodDisruptionBudget) | No vendor lock-in; every cluster understands them |
| One `values.yaml` for every cluster; only the addresses and the image registry come from the install command; no auto-detection | The same tested settings everywhere; nothing differs by accident |
| No pod sets a fixed user ID. The web, API, Keycloak and job pods also run non-root, without privilege escalation, with all Linux capabilities dropped and the default seccomp profile. PostgreSQL and its backup job use the official image unchanged and set no user: on Kubernetes they start as root; PostgreSQL then switches to its own `postgres` user, and the backup job has all capabilities dropped | OpenShift's default `restricted-v2` SCC accepts the same spec it runs on Kubernetes (there every pod gets an assigned non-root user ID); a fixed UID would be rejected |
| No pod mounts a service account token, except the API and the reconciler with `workspaces.enabled` | Only they talk to the Kubernetes API (D57), each with its own ServiceAccount and only the rights it uses |
| Fixed names `catalyx-*`, one install per namespace | Scripts, tests and the realm can rely on them |
| Data only on PVCs from the cluster's default StorageClass; no hostPath, no node directories | Runs the same on any cluster; the PVCs survive uninstall |
| Settings in ConfigMaps, passwords in Secrets, checksums on pods | Same images everywhere; changes roll out by themselves |
| Readiness and liveness checks on every long-running pod; Keycloak also has a startup check | Traffic goes only to pods that are ready; stuck pods restart; a slow Keycloak start is not mistaken for a hang |
| With `replicas` > 1: a PodDisruptionBudget and spreading over nodes | Node maintenance never takes a component fully down |
| `values.schema.json` checks every setting; `helm test` checks the running install | Mistakes stop before anything changes; a finished install proves itself |
| Logs are JSON lines on stdout, one object per line, from every component (API, reconciler, hello, Envoy, nginx, Keycloak, LiteLLM); the app's charts write no files and run no log shipper or sidecar ([operations.md](operations.md#logs), D58) | Any collector reads them as it reads any pod, with fields instead of text to parse: ours (`addons/observability/chart`, D59) or a company one |
| Metrics on annotated pod ports (`prometheus.io/scrape`, `port`, `path`), never in a Service or a route | Any Prometheus finds them without CRDs (no ServiceMonitor); health and metrics ports stay inside |

## All objects at a glance

Everything the Catalyx chart creates, all named `catalyx-…` (one Catalyx per namespace). LiteLLM's objects
are [in its section](#litellm-the-model-gateway), Kubeflow's [in its own](#kubeflows-objects).

| Kind | Name | Component |
| --- | --- | --- |
| Ingress | `catalyx-app`, `catalyx-keycloak` | The way in |
| Deployment, Service | `catalyx-web` | Web UI |
| Deployment, Service | `catalyx-api` | API |
| Deployment, Service, ConfigMap | `catalyx-gateway`, `catalyx-gateway-config` | API gateway |
| Deployment, Service | `catalyx-hello` | Sample app hello (with `gateway.hello.enabled`) |
| Deployment, Service | `catalyx-keycloak`, `catalyx-keycloak-management` | Keycloak |
| Job (after install/upgrade) | `catalyx-keycloak-admin` | Keycloak: permanent admin; clients `kubeflow`, `litellm` and `grafana` |
| Deployment, ServiceAccount, Role, RoleBinding | `catalyx-workspaces`, `catalyx-workspaces-lease` | Workspaces reconciler (with `workspaces.enabled`) |
| ServiceAccount | `catalyx-api` | The API's identity for Notebooks (with `workspaces.enabled`) |
| Job (every install/upgrade) | `catalyx-workspaces-database-<revision>` | The database `catalyx` and its user (with `workspaces.enabled` and the in-chart PostgreSQL) |
| StatefulSet, Service, PVC | `catalyx-postgres`, `data-catalyx-postgres-0` | PostgreSQL (PVC kept on uninstall) |
| NetworkPolicy | `catalyx-default-deny`, `catalyx-web`, `-api`, `-gateway`, `-hello`, `-keycloak`, `-workspaces`, `-postgres` | With `networkPolicy.enabled` (D65): nothing comes in unless listed, for the chart's pods only (label `app.kubernetes.io/part-of: catalyx`, D70; other pods in the namespace keep their own rules); 8080 of web, API, gateway and Keycloak and the health and metrics ports from anywhere; only Keycloak, the backup job and (with workspaces) the API, the reconciler and its database Job reach PostgreSQL; only gateway pods reach the API's port 8082 and hello's 8080; only Keycloak pods reach each other on 7800 |
| CronJob, PVC | `catalyx-postgres-backup` | Backup (PVC kept on uninstall) |
| Secret | `catalyx-secrets` | Passwords (not with `passwords.existingSecret`) |
| ConfigMap | `catalyx-database`, `catalyx-keycloak-config`, `catalyx-keycloak-realm`, `catalyx-api-config`, `catalyx-web-config`, `catalyx-info` | Settings |
| PodDisruptionBudget | `catalyx-api`, `catalyx-web`, `catalyx-gateway`, `catalyx-keycloak`, `catalyx-workspaces` | Only for components with more than one replica |
| Pod (`helm test` only) | `catalyx-smoke-test` | Install check |

## Platform pieces outside the charts

Some things belong to the cluster, not the application, and are deliberately not in the charts:

| Piece | OpenShift |
| --- | --- |
| Ingress controller | The OpenShift router (any other Kubernetes: its default IngressClass) |
| TLS certificate | The router's wildcard certificate. With a private CA, a Secret with its `ca.crt` named in `ingress.caSecret` lets the app offer it at `/ca.crt` |
| Image registry and builds | The internal registry; `core/scripts/build-openshift.sh` builds with OpenShift Builds (ImageStream + BuildConfig per image). Elsewhere: `core/scripts/build.sh` with Docker and a registry |
| Off-cluster backup copies | The platform's backup tool |
| Istio (Kubeflow only) | The cluster's own upstream Istio 1.19.4 (IstioOperator, `istio-system`, CNI through Multus). Kubeflow adds its own gateway in `kubeflow` and changes nothing in `istio-system` or the mesh configuration (D54) |
| cert-manager (Kubeflow only) | The cluster's own, in `cert-manager`: it issues the certificates of Kubeflow's two webhooks |
| GPUs (Kubeflow only) | The node's NVIDIA GPUs (3 on the test cluster), offered as `nvidia.com/gpu`: a notebook asks for them in its form |
