# Catalyx Core

Developer and Admin panels behind Keycloak sign-in, a Rust/axum API and
PostgreSQL, shipped as **one Helm chart** plus one small static values file per
environment. Target namespace `ai-platfom-poc` (spelled this
way on purpose; do not "fix" it).

Read `docs/decisions.md` before changing architecture: every choice there was
agreed with the owner, including the ones that look odd.

## Layout

| Path | What |
|---|---|
| `api/` | Rust/axum API. `src/auth.rs` token + role checks, `src/jwks.rs` key cache, `src/main.rs` routes |
| `web/` | React + Vite + TS SPA. `src/auth.ts` OIDC (oidc-client-ts, PKCE, tokens in memory), `src/App.tsx` panels |
| `charts/catalyx/` | The chart: `values.yaml` (defaults), `values-k3s.yaml`, `values-openshift.yaml`, one template per component, `files/realm-catalyx.json` (Keycloak realm) |
| `scripts/infra-k3s.sh` | K3s platform only: Traefik (default IngressClass, HTTP→HTTPS) + wildcard TLS as its default certificate |
| `scripts/build.sh` | Build + push api/web, write the digests into `values-k3s.yaml` (or `VALUES=...`) |
| `scripts/registry-local.sh` | Dev registry on 127.0.0.1:5000 |
| `tests/` | `lib.sh` reads settings from the installed release; `acceptance/api.sh`, `acceptance/identity.sh`, `e2e/` (Playwright in a container) |
| `docs/` | `decisions.md` (why), `versions.md` (pins), `openshift.md` (OpenShift steps), `operations.md` (passwords, backup/restore, external DB, metrics) |

## Install

```bash
helm upgrade --install catalyx charts/catalyx -n ai-platfom-poc -f charts/catalyx/values-<env>.yaml
```

That is the only install command; there are no `--set` flags. K3s on this laptop: `make up`
(platform, registry, build, deploy, test). **One `values.yaml` for every cluster** (K3s, Kubernetes,
OpenShift); `values-<env>.yaml` holds only the hostnames and what that environment is for (`testUsers`).
A new environment = a new `values-<env>.yaml` with its hosts. `values.schema.json` rejects typos,
placeholder hosts and malformed image refs at install time.
After install: `helm test catalyx -n ai-platfom-poc` (in-cluster smoke: issuer, API 401, web config).

Compile without a local Rust toolchain (there is none here):
`docker run --rm -u $(id -u):$(id -g) -e CARGO_HOME=/cargo -v <cache>:/cargo -v $PWD/api:/src -w /src rust:1-slim-trixie cargo build`.
Web: `cd web && npm run build`. Chart: `helm lint charts/catalyx -f charts/catalyx/values-k3s.yaml`.

## Invariants — keep these true

- **Static, enterprise-ready values.** No auto-detection, no computed values, no `--set`. `values.yaml` holds
  every install-time choice with safe defaults (hosts, exposure, images, replicas, resources, storage,
  scheduling, pull secrets, labels, `podSecurityContext`, `testUsers`, `networkPolicy`); `values.schema.json`
  checks every key. An environment file overrides only what differs. Ports stay fixed in the templates.
  A new value needs: `values.yaml` (with a comment), the schema, the template, a render check.
- **`testUsers` is off by default.** The realm ConfigMap drops the test users and acceptance clients unless it
  is on; the acceptance/e2e tests need it on (`values-k3s.yaml`, `values-openshift.yaml` for the POC).
- **Runs the same everywhere** (laptop and servers). Persistent data only in PVCs (Postgres data and backups; Postgres
  is the only stateful component) on the cluster's default StorageClass; never hostPath, local directories or a
  StorageClass in the chart. The PVCs are retained on uninstall/scale-down.
- **Postgres volumeClaimTemplates never change** (Kubernetes forbids it): storage size/class are set once.
- **No fixed UID/fsGroup by default.** Images run as non-root numeric UID with group 0 and work with any UID,
  so OpenShift restricted-v2 and plain Kubernetes accept the same spec. Postgres has no securityContext on
  purpose (official image adapts). `podSecurityContext` (e.g. `fsGroup`) is only for Kubernetes storage that
  needs it; never set it in `values-openshift.yaml`. Do not add a subchart that pins UIDs (why keycloakx was dropped: D15).
- **Fixed resource names `catalyx-*`**, one install per namespace. Scripts, tests and the realm rely on them.
- **Passwords only in a Secret.** Production names its own Secret in `passwords.existingSecret`; otherwise the
  chart writes the static defaults from `values.yaml` to `catalyx-secrets` (owner's choice 2026-12-14, laptop/POC).
  Every consumer uses `include "catalyx.secretName"`. Changing a password on a live install: `docs/operations.md`.
- **Config in ConfigMaps, read with `envFrom`** (`templates/config.yaml`); pods carry checksum annotations.
  Database connection comes from `include "catalyx.db"` (in-chart Postgres or `externalDatabase`).
- **Backup PVC is bound by the Postgres pod** (it mounts `/backup`); the backup CronJob has pod affinity to it.
  A standalone PVC on a `WaitForFirstConsumer` StorageClass would hang `helm --wait` and Argo CD health.
- **Exposure = standard Kubernetes Ingress, the same everywhere** (`templates/ingress.yaml`): the cluster's default
  IngressClass serves it; on OpenShift the router turns it into an edge Route (`tls: [{}]` + annotation
  `route.openshift.io/termination: edge`, ignored elsewhere). No HTTPRoute/Route/vendor CRDs (D32).
- **The ingress controller and its default TLS certificate are platform, not app** (K3s: `scripts/infra-k3s.sh`;
  OpenShift: the router). `ingress.tlsSecret` only when a cluster has no default certificate.
- **Token and role checks live in Rust, everywhere.** The API validates signature/iss/aud/exp and enforces roles.
  The chart uses only standard Kubernetes objects; no vendor CRDs (D30, D32).
- **Roles are client roles of `catalyx-api`** (`catalyx-developer`, `catalyx-admin`), read from
  `resource_access.catalyx-api.roles`; clients add `aud=catalyx-api` via an audience mapper.
- **Issuer = public identity URL; JWKS from the in-cluster Service** `catalyx-keycloak:8080`.
- **API health on port 8081**, not in the Service, never routed.
- **Rust error bodies carry `"source":"catalyx-api"`**; tests use it to tell a Rust 401/403 from the ingress controller's.

## Environment facts (dev laptop)

- K3s single-node, Traefik disabled, not started at boot: `sudo systemctl start k3s`. Use `~/.kube/config`
  (K3s's own kubeconfig is root-only). OpenShift uses a separate `~/.kube/openshift`.
- K3s pulls `localhost:5000/...` directly from the dev registry container `catalyx-registry`.
- Hosts on K3s: `catalyx.<laptop-ip>.sslip.io`, `id.<laptop-ip>.sslip.io`. If the IP changes, edit
  `values-k3s.yaml` and rerun `make platform deploy`. CA for browsers/tests: Secret `catalyx-ingress-tls` key `ca.crt`.
- An older project's namespaces, webhooks, CRDs and RBAC were removed on 2026-12-14. The RuntimeClasses
  (crun, nvidia, wasm*) are created by K3s itself.

## Conventions

- Owner communicates in Turkish; code, comments and docs are in English.
- Changing the realm JSON does not update an existing realm (`--import-realm` skips it). Change it in Keycloak
  too, or delete the realm and restart Keycloak.
- Commit messages end with the Co-Authored-By line the harness provides.
