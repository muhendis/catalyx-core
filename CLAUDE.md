# Catalyx Core

A chat-first web app and an admin console behind Keycloak sign-in, a Rust/axum API, an Envoy API
gateway for published services, and PostgreSQL, shipped as **one Helm chart** plus one small static values file per
environment. Target namespace `ai-platform-poc` (D49).

Read `docs/decisions.md` before changing architecture: every choice there was
agreed with the owner, including the ones that look odd.

## Layout

One folder per layer, and per add-on one folder that holds everything it needs (D66): an add-on is
installed, upgraded and removed from its folder alone, in its own namespace (D64).

| Path | What |
|---|---|
| `core/` | Catalyx Core, namespace `ai-platform-poc`: `api/`, `web/`, `chart/`, `scripts/`, `tests/` below |
| `core/api/` | Rust/axum API. `src/auth.rs` token + role checks, `src/jwks.rs` key cache, `src/main.rs` routes, `src/gateway.rs` published services + Envoy xDS, `src/keycloak.rs` admin API client (D42), `src/credentials.rs` access tokens (client credentials, D48), `src/bin/catalyx-hello.rs` the sample app hello (D44), `src/hosting/` app hosting (D75 to D78: `api.rs` `/api/v1/apps` endpoints, `objects.rs` an app's and an apps namespace's objects and state, `store.rs` apps and revisions, `reconcile.rs` the apps namespaces, `insight.rs` an app's traffic and logs from Prometheus and Loki, D93), `src/workspaces/` workspaces (D57: `api.rs` endpoints, `reconcile.rs` the reconciler `catalyx-api workspaces`, `store.rs` database `catalyx` via sqlx, `objects.rs` the Kubernetes objects), `src/kube.rs` in-cluster Kubernetes client, `src/systems.rs` the systems' state (`GET /api/systems`, D71), `src/logging.rs` JSON logs, request ids and the per-request line (D58), `migrations/` the `catalyx` schema |
| `core/web/` | React + Vite + TS SPA. `src/auth.ts` OIDC (oidc-client-ts, PKCE, tokens in memory), `src/App.tsx` landing page + app shell + panels, `src/ui.tsx` shared UI parts, `src/account.tsx` user menu (D40), `src/palette.tsx` the command palette (⌘K / Ctrl K), `src/systems.tsx` Systems: what the platform runs on, for developers and admins (D71), `src/admin.tsx` Console → Platform overview, `src/credentials.tsx` Access tokens, `src/playground.tsx` Playground with curl (D44), `src/workspaces.tsx` Workspaces, `src/apps.tsx` Deployments (apps live; ML and Gen AI a preview form, ML by framework, Gen AI from vLLM profiles; D75, D86 to D88), `src/console-workspaces.tsx` Console → Workspaces (D57), `src/preview/` preview screens with sample data (D38), `src/theme.ts` day/night, `src/icons.tsx` icons (Lucide, bundled, D72), `src/logos.tsx` product logos, `src/styles.css` + `src/styles/` Vodafone palette (`tokens.css` the variables, one file per group of screens, `README.md` the design guide) |
| `core/chart/` | The chart: `values.yaml` (the one values file for every cluster), `values.schema.json`, one template per component, `files/realm-catalyx.json` (Keycloak realm), `templates/_gateway.tpl` (Envoy config from `gateway.services`, D41) |
| `core/scripts/` | `hosting-preflight.sh`: read-only cluster check for app and model hosting (`docs/hosting.md`); `build.sh`: build + push api/web as `<REGISTRY>/catalyx-<app>:<commit>`, write `catalyx-<app>:<commit>` into `values.yaml`; `build-openshift.sh`: the same on OpenShift (ImageStream + BuildConfig per image, source = `git archive` of the commit, D35, D36) |
| `core/tests/` | `lib.sh` reads settings from the installed release; `acceptance/api.sh`, `gateway.sh`, `identity.sh`, `workspaces.sh` (needs `workspaces.enabled` + Kubeflow); `e2e/` (Playwright in a container) |
| `addons/` | One folder per add-on, each with its own namespace and install |
| `addons/litellm/` | LiteLLM, the model gateway (D50, D51): `chart/` with its own values file, own PostgreSQL with a nightly backup, namespace `ai-platform-poc-litellm`; `install.sh <host> <identity host>` installs it (`docs/litellm.md`); admin UI sign-in with Keycloak, group `catalyx-admins` only (D53) |
| `addons/observability/` | The platform's monitoring (D59): Prometheus, Alertmanager (e-mail, Teams, D63), Loki, Fluent Bit (logs; to the SIEM as syslog RFC 5424 over TLS, `fluentBit.siem`, D60), Grafana (Keycloak client `grafana`, `catalyx-admins` only), kube-state-metrics, node-exporter (port 9110); `chart/` with its own values file, namespace `ai-platform-poc-observability`, installed by a cluster admin; dashboards in `files/dashboards`, alert rules in `files/prometheus-rules.yaml`; `tests/pipeline.sh` (its objects and rights, Fluent Bit → Loki → Grafana, Alertmanager in containers, no cluster), `tests/rules-test.yaml` (alert rule unit tests) (`docs/observability.md`) |
| `addons/keda/` | KEDA as Red Hat's Custom Metrics Autoscaler (D89), namespace `openshift-keda` (Red Hat's fixed one): `install.sh plan\|apply` (OperatorHub, version pinned, manual approval, then `kedacontroller.yaml`), `uninstall.sh plan\|apply` (blocks while ScaledObjects exist), `tests/scripts.sh` (both against a stand-in kubectl). Apps scale on requests with `hosting.keda` |
| `addons/kubeflow/` | Kubeflow 1.10.2 (`kubeflow`, `oauth2-proxy`, `<ns>-models`): `overlay/`, the overlay on the upstream manifests (D50, D52): the parts we use, OpenShift SCC (`nonroot-v2` for every account with fixed-UID pods or Istio's proxy, UID 1337 on the cluster's Istio; `static-checks.sh` checks it), no role aggregation, workers only, default requests, one label, SeaweedFS instead of MinIO (D55), oauth2-proxy in front of its own Istio gateway on the cluster's Istio, Keycloak sign-in (D53, D54; hosts from the untracked `cluster.env`), KServe 0.15 in Standard mode, models only through LiteLLM (D56); `catalyx-workspaces.yaml` the workspaces' cluster rights and admission policies (D57) (in `overlay/`); `models-namespace.yaml` the model-serving namespace's objects (D64); `examples/sklearn-iris.yaml` a first model without a GPU; `preflight.sh` checks a cluster read-only, `install.sh plan|apply` installs it, `uninstall.sh plan|apply` removes it by label (blocks while workspaces or others' objects would go; shared KServe objects kept) (`docs/kubeflow.md`); `tests/policies.sh` the workspaces' rights, admission policies and the serving-only quota in a throwaway API server; `tests/uninstall.sh` the removal against a stand-in install in a throwaway K3s; `upstream/` and `rendered.yaml` are written by `install.sh`, not in Git |
| `tests/` | Tests across namespaces: `network-policies.sh` (every NetworkPolicy contract, enforced by K3s in a container, D65) |
| `.claude/skills/frontend-design/` | Anthropic's design skill (Apache 2.0): the method for UI work (plan, build, screenshots, critique); the brand rules (D37) are its brief |
| `.claude/skills/react-ui-design/`, `.claude/skills/ux-design/` | React UI craft (tokens, states, accessibility, review checklist) and UX (flows, forms, errors, latency, WCAG 2.2 AA, heuristic review); each ends with an *In Catalyx Core* section that overrides its generic advice |
| `.claude/skills/catalyx-way/` | The way of working: decide like prod, no surprises, prove it (static checks → test-cluster loop → UI walk → image commit). `scripts/static-checks.sh` (read-only chart/web/API checks), `scripts/ui-walk.sh` (every screen transition and preview action, screenshots), `scripts/ui-local.sh` (every screen on this machine, sign-in and the API faked, no cluster) |
| `docs/` | `README.md` (index), `overview.md` (what it does today), `architecture.md` (design, objects), `install.md`, `openshift.md`, `access.md` (roles: grant, add a new one), `gateway.md` (publish a service, give access), `operations.md` (passwords, backup/restore, external DB, logs, metrics), `observability.md` (monitoring, D59), `hosting.md` (app and model hosting: plan, analysis, progress), `development.md` (build, tests), `decisions.md` (why), `versions.md` (pins), `todo.md` (open work: cluster steps, decisions waiting; keep it current) |

## Install

```bash
helm upgrade --install catalyx core/chart -n ai-platform-poc \
  --set hosts.app=catalyx.<domain> --set hosts.identity=id.<domain> --set imageRegistry=<registry>
```

That is the install command on every cluster (OpenShift, any Kubernetes): **one `values.yaml`, no environment
files.** Only the cluster's hostnames and image registry come from the command (plus `--set testUsers=true` on
test clusters);
everything else is in `values.yaml`. On the OpenShift test cluster the owner runs it (`docs/openshift.md`).
`values.schema.json` rejects typos, placeholder hosts and malformed
image refs at install time; `catalyx.validate` fails without hostnames, or without `imageRegistry` when api/web are on. `docs/install.md` documents install; `docs/architecture.md` the objects.
After install: `helm test catalyx -n ai-platform-poc` (in-cluster smoke: issuer, API 401, web config).

Compile without a local Rust toolchain (there is none here):
`docker run --rm -u $(id -u):$(id -g) -e CARGO_HOME=/cargo -v <cache>:/cargo -v $PWD/core/api:/src -w /src rust:1-slim-trixie cargo build`.
Web: `cd core/web && npm run build`. Chart: `helm lint core/chart --set hosts.app=a.example.com --set hosts.identity=b.example.com --set imageRegistry=registry.example.com/catalyx-core`.

## Invariants — keep these true

- **One values file, static and enterprise-ready.** No auto-detection, no computed values, no environment files.
  `values.yaml` holds every setting with safe defaults (exposure, images, replicas, resources, storage,
  scheduling, pull secrets, labels, `podSecurityContext`, `testUsers`, `networkPolicy`, `passwords`, backup);
  `values.schema.json` checks every key. Only hostnames and `imageRegistry` (and `testUsers` on test clusters)
  come from `--set`. api/web images are `<imageRegistry>/catalyx-<app>:<commit>`; the commit tag in `values.yaml` is
  the same on every cluster (D36).
  A new value needs: `values.yaml` (with a comment), the schema, the template, a render check.
- **`testUsers` is off by default.** The realm ConfigMap drops the test users and acceptance clients unless it
  is on; the acceptance/e2e tests need it on (`--set testUsers=true` on the test cluster).
- **Runs the same everywhere** (OpenShift and any Kubernetes). Persistent data only in PVCs (Postgres data and backups; Postgres
  is the only stateful component) on the cluster's default StorageClass; never hostPath, local directories or a
  StorageClass in the chart. The PVCs are retained on uninstall/scale-down.
- **Postgres volumeClaimTemplates never change** (Kubernetes forbids it): storage size/class are set once.
- **No fixed UID/fsGroup by default.** Images run as non-root numeric UID with group 0 and work with any UID,
  so OpenShift restricted-v2 and plain Kubernetes accept the same spec. Postgres has no securityContext on
  purpose (official image adapts). `podSecurityContext` (e.g. `fsGroup`) is only for Kubernetes storage that
  needs it; never on OpenShift. Do not add a subchart that pins UIDs (why keycloakx was dropped: D15).
- **Namespaces (D64): core, one per add-on, one for model serving, one per workspace.** Catalyx is the core
  (`ai-platform-poc`); each add-on (LiteLLM, observability, Kubeflow in `kubeflow` with its sign-in in
  `oauth2-proxy`) keeps its own namespace and chart/script so it upgrades alone; never merge an add-on into
  the core to save a namespace. Models: `ai-platform-poc-models` (KServe only, a quota refuses notebooks and
  runs, LiteLLM only). What runs where and the contracts: `docs/architecture.md#namespaces-and-what-runs-in-them`.
- **Default-deny NetworkPolicies (D65)** in our three charts (`networkPolicy.enabled`): a new pod or port is
  closed until a policy opens it, and a new cross-namespace connection is a new row in the contracts table.
  They select only the chart's own pods (`app.kubernetes.io/part-of`, D70), never `podSelector: {}`: another
  team's pods in the same namespace (GitLab on the test cluster) keep their own rules.
  `tests/network-policies.sh` proves the contracts in a throwaway K3s.
- **Every name follows the Catalyx namespace (D69).** The one input is the namespace of `core/chart` (`helm -n`;
  `CATALYX_NAMESPACE` for every script and test, required, no default). LiteLLM lives in `<ns>-litellm`,
  observability in `<ns>-observability` (each chart refuses any other namespace and reads `<ns>` from its own),
  models in `<ns>-models`, workspaces in `<ns>-u-*`/`<ns>-ws-*`. Nothing that installs names `ai-platform-poc`:
  the Kubeflow overlay, `models-namespace.yaml` and the dashboards say `__CATALYX_NAMESPACE__`, filled in at
  install. `static-checks.sh` renders everything for another namespace and finds neither.
- **Fixed resource names `catalyx-*`**, one install per namespace. Scripts, tests and the realm rely on them.
- **Passwords only in a Secret.** Production names its own Secret in `passwords.existingSecret`; otherwise the
  chart writes the static defaults from `values.yaml` to `catalyx-secrets` (owner's choice 2026-12-14, POC).
  Every consumer uses `include "catalyx.secretName"`. Changing a password on a live install: `docs/operations.md`.
- **Config in ConfigMaps, read with `envFrom`** (`templates/config.yaml`); pods carry checksum annotations.
  Database connection comes from `include "catalyx.db"` (in-chart Postgres or `externalDatabase`).
- **Backup PVC is bound by the Postgres pod** (it mounts `/backup`); the backup CronJob has pod affinity to it.
  A standalone PVC on a `WaitForFirstConsumer` StorageClass would hang `helm --wait` and Argo CD health.
- **Exposure = standard Kubernetes Ingress, the same everywhere** (`templates/ingress.yaml`): the cluster's default
  IngressClass serves it; on OpenShift the router turns it into an edge Route (`tls: [{}]` + annotation
  `route.openshift.io/termination: edge`, ignored elsewhere). No HTTPRoute/Route/vendor CRDs (D32).
- **The ingress controller and its default TLS certificate are platform, not app** (OpenShift: the
  router). `ingress.tlsSecret` only when a cluster has no default certificate.
- **Token and role checks live in Rust, everywhere.** The API validates signature/iss/aud/exp and enforces roles.
  The chart uses only standard Kubernetes objects; no vendor CRDs (D30, D32).
- **Roles are client roles of `catalyx-api`** (`catalyx-developer`, `catalyx-admin` which includes `catalyx-developer`, `catalyx-model-host`), read
  from `resource_access.catalyx-api.roles`; clients add `aud=catalyx-api` via an audience mapper. A new permission
  = a new client role in the realm (Git and the live realm) + `user.require(ROLE_…)` in Rust.
- **Access management is Keycloak (MVP, D34).** Group `catalyx-admins` = `catalyx-admin` + user management in the
  `catalyx` realm; Catalyx admins grant permissions in the realm's own admin console. Admin events are on (90 days).
  Keycloak 26.8's admin API accepts only tokens with the audience of client scope `kc-admin-api` (`admin-cli`, the
  console, and `catalyx-api`, which has that scope), not `catalyx-acceptance`.
- **Keycloak clients of other apps are kept by the admin Job, not the realm file (D53)**: `hosts.kubeflow` →
  client `kubeflow`, `hosts.litellm` → client `litellm`, `hosts.grafana` → client `grafana` (confidential,
  `groups` claim, secrets `kubeflow-client-secret` / `litellm-client-secret` / `grafana-client-secret`);
  unset removes the client. `hosts.notebooks` is a second address of client `kubeflow`.
- **Notebooks open on an origin of their own (D73)**: `https://<hosts.notebooks>/notebook/<ns>/<name>/`,
  Kubeflow's oauth2-proxy behind Ingress `catalyx-notebooks` (only `/notebook/` and `/oauth2/`), never under
  the Catalyx or Kubeflow host: a notebook runs what people write, and on the app's origin it could read
  the app's tokens. `workspaces.enabled` needs it; `addons/kubeflow/install.sh` takes the same name.
- **Issuer = public identity URL; JWKS from the in-cluster Service** `catalyx-keycloak:8080`.
- **API health and metrics on port 8081** (`/metrics`: requests by route, method, status, D62), not in the Service, never routed. The gateway does the same (`/ready`, metrics on 8081; Envoy admin on 127.0.0.1 only).
- **API gateway = Envoy in our namespace (D41)**, no Istio/kgateway/CRDs. Services at `/gateway/<name>/`; Envoy checks
  token + the service's audience (Keycloak client `<name>` with role `invoke`) + rate limit, forwards the token. Its
  own answers carry `"source":"catalyx-gateway"`. The acceptance tests publish their own services through the API (`acc-*`) and remove them; no test services in the chart.
- **Services published from the app live in Keycloak (D42)**: client `svc-<name>`, role `invoke`, attributes
  `catalyx.gateway.*`; the API changes them as its service account (`catalyx-api`, confidential, Secret key
  `api-client-secret`). Envoy polls routes/clusters from the API over REST xDS on port 8082 (gateway pods only);
  a pending service has no route. The gateway needs `api.enabled`.
- **Access tokens = standard OAuth2 client credentials (D48)**: Keycloak client `cred-<name>` (confidential, service
  account with `invoke` of the chosen apps, `access.token.lifespan` 300, webOrigins = `CATALYX_APP_URL`, attributes
  `catalyx.credential.*`). The app shows client ID, secret (once; Keycloak keeps it) and token URL; *New secret*
  regenerates it. The program gets its JWT from Keycloak; the gateway checks JWTs only (no ext_authz, the API is not
  on the request path). Revoke = disable the client + RBAC denies its `azp` (via xDS). Each token's requests a
  minute: Envoy filter `catalyx.client_ratelimit`, one descriptor per client ID from jwt_authn's `azp` metadata,
  set by the API on the virtual host (per gateway pod); 429s carry `x-catalyx-limit`. The API revokes tokens whose
  owner lost access (every 5 min); last used comes from Keycloak `CLIENT_LOGIN` events (`view-events`).
- **Workspaces (D57, `workspaces.enabled`, off by default; `docs/workspaces.md`)**: the only pods that talk to the
  Kubernetes API, each with its own ServiceAccount: the API (manages Notebooks only, only in workspace
  namespaces, via the RoleBinding `catalyx-api-notebooks` the reconciler makes there) and the reconciler
  `catalyx-workspaces` (Profiles, member bindings in KFAM's format, policies, volumes; leader by Lease). Their
  cluster rights and the admission policies live in `addons/kubeflow/overlay/catalyx-workspaces.yaml`, never in the
  chart (it stays namespace-scoped); a pod gets a token only through `catalyx.podSecurityWith` with `token`.
  Kubernetes holds the runtime truth (notebooks are listed, never stored); the database `catalyx` holds plans,
  exceptions, deletions and the audit. Volumes `home-<user>` / `team-shared` are never deleted with a notebook,
  and nothing is deleted without an admin's approval in Console → Workspaces. Culling stays off (VS Code).
- **App hosting (D75 to D78, `hosting.enabled`, off by default; `docs/hosting.md`)**: a team's apps run in
  `<ns>-apps-<team>` (made by the reconciler), as Deployment, Service, autoscaler, Secret and the app's
  outgoing NetworkPolicy written by the API with ClusterRole `catalyx-apps`, bound only there. Apps reach only
  DNS, LiteLLM and Keycloak (D84). No Knative, no new public entry: each app is a
  gateway service (pending until an admin approves). Every spec is a revision in the database `catalyx`;
  secret values are never stored or read back. Apps stay these plain objects; KServe runs only models (D90):
  ML models in the team's apps namespace, LLMs in `<ns>-models` by model hosts, files from the platform's
  store, never downloaded from the internet at run time (D91, D92; plan: `docs/hosting.md#how-we-go-from-here-2026-12-19`). What may run there is held by the admission policies in
  `addons/kubeflow/overlay/catalyx-hosting.yaml`, never in the chart. With `hosting.keda` (KEDA from
  `addons/keda`, D89) an app may also scale on requests: the API writes a KEDA `ScaledObject` (CPU, memory and
  the gateway's requests from our Prometheus) instead of the HPA; policy `catalyx-apps-scaling` holds it.
- **Sample app hello** (`gateway.hello`, D44): binary `catalyx-hello` in the API image, Deployment/Service
  `catalyx-hello`, published as `hello`; `catalyx-developer` is a composite that includes `svc-hello` `invoke`.
- **The app offers its private CA** (D45): `ingress.caSecret` key `ca.crt` (only that key, optional) → `/ca.crt`.
- **Logs = JSON lines on stdout (D58)**, from every component; the app's charts run no shipper or sidecar,
  `addons/observability/chart` collects them (D59). The API logs one line per request (`catalyx::http`) and every change people make
  (`catalyx::audit`), answers with `x-request-id`; never tokens, secrets, passwords, query strings or bodies.
  Keycloak logs sign-ins and admin changes with the changed object (D61). What is recorded where:
  `docs/operations.md#what-is-recorded-and-where`.
  Levels: `api.logLevel`, `workspaces.logLevel`, `gateway.logLevel`, `keycloak.logLevel`.
- **Observability = our own stack, no operators or CRDs (D59)**: `addons/observability/chart` (Prometheus,
  Loki, Fluent Bit, Grafana) relies on nothing the cluster ships and changes none of it. Pods offer metrics
  with the annotations `prometheus.io/scrape|port|path` (`include "catalyx.scrape"`), never a ServiceMonitor.
  Only Fluent Bit and node-exporter touch the node (privileged SCC on OpenShift); static checks hold that.
  `hosts.grafana` in core/chart → Keycloak client `grafana` (Secret key `grafana-client-secret`, equal to
  the observability chart's `sso-client-secret`).
- **`GET /api/systems` claims only what it checked (D71)**: nine systems in a fixed order, `ok`/`down`/`off`;
  developers get state + summary, admins also `url` and `details`. Checks use only what the API already
  reaches (no new rights, credentials or TLS trust), run together with 2 s each, cached 15 s, always 200.
  A system the API cannot check is `off` with the reason, never `ok`. Checks: `core/api/src/systems.rs`.
- **Rust error bodies carry `"source":"catalyx-api"`**; tests use it to tell a Rust 401/403 from the ingress controller's.

## Environment facts

- The only cluster is the OpenShift test cluster: OpenShift 4.18 (Kubernetes 1.31), never to be upgraded
  (so Kubeflow stays on 1.10.x). The owner runs every `oc`, `helm` and test step against it, with
  `KUBECONFIG=~/.kube/config`; never run anything against it yourself (D68).
- Its addresses are `<name>-ai-platform-poc.<apps-domain>`; the router's certificate may need `CA_CERT=<file>`
  for the tests. The hosts of Kubeflow's overlay come from the untracked `addons/kubeflow/overlay/cluster.env`.
- This machine has docker, helm and kubectl for the static checks; the tests that need a cluster run K3s or
  a bare API server in throwaway containers. No local Rust toolchain.

## Conventions

- Owner communicates in Turkish; code, comments and docs are in English.
- Changing the realm JSON does not update an existing realm (`--import-realm` skips it). Change it in Keycloak
  too, or delete the realm and restart Keycloak.
- Commit messages end with the Co-Authored-By line the harness provides.
- Web UI (D37): Vodafone palette via the CSS variables in `styles.css` (light and dark), nothing loaded from the internet (the
  Inter font is bundled), no external images, never redraw the Vodafone logo, keep `data-testid`s (the e2e tests use them). Rules: `docs/development.md`.
