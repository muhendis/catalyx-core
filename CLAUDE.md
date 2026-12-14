# Catalyx Core

Developer and Admin panels behind Keycloak sign-in, a Rust/axum API, PostgreSQL,
and (on K3s) kgateway with an edge JWT check. Runs first on the local K3s, then
on OpenShift in namespace `ai-platfom-poc` (the name is spelled this way on
purpose; do not "fix" it).

Read `docs/decisions.md` before changing architecture: every choice there was
agreed with the owner, including the ones that look odd.

## Layout

| Path | What |
|---|---|
| `api/` | Rust/axum API. `src/auth.rs` token + role checks, `src/jwks.rs` key cache, `src/main.rs` routes |
| `web/` | React + Vite + TS SPA. `src/auth.ts` OIDC (oidc-client-ts, PKCE, tokens in memory), `src/App.tsx` panels |
| `charts/catalyx/` | The one Helm chart for the app. `values.yaml` defaults, `values-k3s.yaml`, `values-openshift.yaml` |
| `charts/catalyx/files/realm-catalyx.json` | Keycloak realm, imported at startup; `${VAR}` placeholders come from the Keycloak pod env |
| `scripts/` | Everything you run. `lib.sh` shared helpers, `versions.env` pinned versions |
| `tests/acceptance/api.sh` | curl/jq acceptance suite (plan section 4) |
| `tests/e2e/` | Playwright browser tests, run inside the Playwright container |
| `docs/` | `decisions.md` (why), `versions.md` (pins), `openshift.md` (move-to-OpenShift checklist) |

## Commands (K3s)

```bash
export KUBECONFIG=~/.kube/config      # K3s's own kubeconfig is root-only; scripts set this too
make infra        # Gateway API CRDs + kgateway into ai-platfom-poc (once per cluster)
make registry     # local registry on 127.0.0.1:5000 (Docker container)
make build        # build + push api/web, writes digests to .build/images-k3s.yaml
make deploy       # secrets, TLS cert, helm upgrade --install
make kc-admin     # once after first deploy: named Keycloak admin, delete bootstrap admin
make test         # tests/acceptance/api.sh --env k3s
make e2e          # Playwright
```

OpenShift: `scripts/deploy-openshift.sh` (own kubeconfig `~/.kube/openshift`), then
`tests/acceptance/identity.sh --env openshift`. Phase 1 = Postgres + Keycloak only; see `docs/openshift.md`.

`make up` runs infra, registry, build, deploy, kc-admin, test in order.

Compile checks without a local Rust toolchain (there is none on this machine):
`docker run --rm -u $(id -u):$(id -g) -e CARGO_HOME=/cargo -v <cache>:/cargo -v $PWD/api:/src -w /src rust:1-slim-trixie cargo build`.
Web: `cd web && npm run build`.

## Invariants — keep these true

- **Single namespace.** Everything, including the kgateway controller, lives in `ai-platfom-poc`. On OpenShift only namespace-admin is assumed: no CRDs, no cluster-scoped objects in the chart.
- **One image for every environment.** Dockerfiles run as non-root numeric UID with group 0 and work with any UID (OpenShift restricted-v2). Environment differences go in Helm values or `web` `/config.json`, never in the image.
- **Role checks live in Rust.** kgateway (K3s only) checks signature/iss/aud/exp; Rust validates the token again and enforces roles. On OpenShift Rust is the only check.
- **Roles are client roles of `catalyx-api`**: `catalyx-developer`, `catalyx-admin`, read from `resource_access.catalyx-api.roles`. `catalyx-web` and the test clients add `aud=catalyx-api` via an audience mapper.
- **Issuer is the public identity URL; JWKS is fetched from the in-cluster Service** (`http://catalyx-keycloak.<ns>.svc.cluster.local:8080/...`). Never point JWKS at the public hostname.
- **API health is on port 8081** (`/healthz`, `/readyz`), not in the Service and not routed.
- **Error bodies from Rust carry `"source":"catalyx-api"`.** The acceptance tests use it to tell a Rust 401/403 from a kgateway 401. Keep it.
- **No secrets in Git.** `scripts/secrets.sh` creates them from `.env` (gitignored, generated on first run). `.build/` is generated state.

## Environment facts (dev laptop)

- K3s is single-node, Traefik disabled, not started at boot: `sudo systemctl start k3s`.
- K3s pulls `registry.catalyx-registry.svc.cluster.local:5000/*` through a mirror to `http://localhost:5000` (`/etc/rancher/k3s/registries.yaml`). That is why `values-k3s.yaml` uses that registry name while `build.sh` pushes to `localhost:5000`.
- Hostnames are `catalyx.<laptop-ip>.sslip.io` and `id.<laptop-ip>.sslip.io`, computed by `scripts/lib.sh`. If the laptop IP changes, rerun `make deploy` (the issuer changes with it).
- TLS on K3s: self-signed CA in `.build/tls/ca.crt` (no cert-manager). Trust it in the browser.
- An older project's namespaces, dead webhooks and CRDs (CNPG, External Secrets, Tekton, Knative, Argo CD, Sigstore, Prometheus Operator, cert-manager) were removed on 2026-12-14. Its ClusterRoles/ClusterRoleBindings are gone too. The only CRDs left are Gateway API, kgateway and K3s's own; the RuntimeClasses (crun, nvidia, wasm*) are created by K3s itself.

## Conventions

- Owner communicates in Turkish; code, comments and docs are in English.
- Pin infrastructure versions in `scripts/versions.env` and `docs/versions.md` together.
- Changing the realm JSON does not update an existing realm (`--import-realm` skips existing realms). For a running cluster, change it in Keycloak too, or delete the realm and restart Keycloak.
- Commit messages end with the Co-Authored-By line the harness provides.
