# Catalyx Core

Developer and Admin panels behind Keycloak sign-in, a Rust/axum API and
PostgreSQL, shipped as **one generic Helm chart** that installs the same way on
K3s, Kubernetes and OpenShift. Target namespace `ai-platfom-poc` (spelled this
way on purpose; do not "fix" it).

Read `docs/decisions.md` before changing architecture: every choice there was
agreed with the owner, including the ones that look odd.

## Layout

| Path | What |
|---|---|
| `api/` | Rust/axum API. `src/auth.rs` token + role checks, `src/jwks.rs` key cache, `src/main.rs` routes |
| `web/` | React + Vite + TS SPA. `src/auth.ts` OIDC (oidc-client-ts, PKCE, tokens in memory), `src/App.tsx` panels |
| `charts/catalyx/` | The chart. One `values.yaml`; one template per component; `files/realm-catalyx.json` is the Keycloak realm |
| `scripts/infra-k3s.sh` | K3s platform only: Gateway API CRDs, kgateway, Gateway `catalyx-gateway` + wildcard TLS |
| `scripts/build.sh` | Build + push api/web, write digests to `.build/images.yaml` (a Helm values file) |
| `scripts/registry-local.sh` | Dev registry on 127.0.0.1:5000 |
| `tests/` | `lib.sh` reads settings from the installed release; `acceptance/api.sh`, `acceptance/identity.sh`, `e2e/` (Playwright in a container) |
| `docs/` | `decisions.md` (why), `versions.md` (pins), `openshift.md` (OpenShift steps) |

## Install (any cluster)

```bash
helm upgrade --install catalyx charts/catalyx -n <ns> \
  --set global.hosts.app=<app-host> --set global.hosts.identity=<identity-host> \
  --set route.enabled=true            # OpenShift; or httpRoute.enabled=true / ingress.enabled=true
```

K3s on this laptop: `make up` (= platform, registry, build, deploy, test). `make deploy` is that same
helm command with `httpRoute.enabled=true httpRoute.kgatewayJwt=true` and `-f .build/images.yaml`.

Compile without a local Rust toolchain (there is none here):
`docker run --rm -u $(id -u):$(id -g) -e CARGO_HOME=/cargo -v <cache>:/cargo -v $PWD/api:/src -w /src rust:1-slim-trixie cargo build`.
Web: `cd web && npm run build`. Chart: `helm lint charts/catalyx --set global.hosts.app=a --set global.hosts.identity=b`.

## Invariants — keep these true

- **Generic chart.** No platform auto-detection, no per-environment values files. Differences are only the
  two hostnames and which exposure block is enabled (`httpRoute`, `route`, `ingress`, shaped like `helm create`).
- **No fixed UID/fsGroup in any pod.** Images run as non-root numeric UID with group 0 and work with any UID,
  so OpenShift restricted-v2 and plain Kubernetes accept the same spec. Postgres has no securityContext on
  purpose (official image adapts). Do not add a subchart that pins UIDs (why keycloakx was dropped: D15).
- **Fixed resource names `catalyx-*`**, one install per namespace. Scripts, tests and the realm rely on them.
- **The chart owns its secrets** (`catalyx-secrets`, generated once, kept by `lookup` and `resource-policy: keep`).
  Never put credentials in values or Git.
- **The Gateway and its TLS are platform, not app.** The chart only attaches HTTPRoutes to an existing Gateway.
- **Role checks live in Rust.** kgateway (`httpRoute.kgatewayJwt`) checks signature/iss/aud/exp; Rust validates
  again and enforces roles. On Route/Ingress installs Rust is the only check.
- **Roles are client roles of `catalyx-api`** (`catalyx-developer`, `catalyx-admin`), read from
  `resource_access.catalyx-api.roles`; clients add `aud=catalyx-api` via an audience mapper.
- **Issuer = public identity URL; JWKS from the in-cluster Service** `catalyx-keycloak:8080`.
- **API health on port 8081**, not in the Service, never routed.
- **Rust error bodies carry `"source":"catalyx-api"`**; tests use it to tell a Rust 401/403 from kgateway's.

## Environment facts (dev laptop)

- K3s single-node, Traefik disabled, not started at boot: `sudo systemctl start k3s`. Use `~/.kube/config`
  (K3s's own kubeconfig is root-only). OpenShift uses a separate `~/.kube/openshift`.
- K3s pulls `localhost:5000/...` directly from the dev registry container `catalyx-registry`.
- Hosts on K3s: `catalyx.<laptop-ip>.sslip.io`, `id.<laptop-ip>.sslip.io`. If the IP changes, rerun
  `make platform deploy`. CA for browsers/tests: Secret `catalyx-gateway-tls` key `ca.crt`.
- An older project's namespaces, webhooks, CRDs and RBAC were removed on 2026-12-14. The RuntimeClasses
  (crun, nvidia, wasm*) are created by K3s itself.

## Conventions

- Owner communicates in Turkish; code, comments and docs are in English.
- Changing the realm JSON does not update an existing realm (`--import-realm` skips it). Change it in Keycloak
  too, or delete the realm and restart Keycloak.
- Commit messages end with the Co-Authored-By line the harness provides.
