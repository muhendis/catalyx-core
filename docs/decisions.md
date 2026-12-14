# Decisions

Agreed with the owner on 2026-12-14 while reviewing the installation plan.
Each line is a decision, the reason, and what would change it.

## Platform

| # | Decision | Why |
|---|---|---|
| D1 | K3s on the dev laptop first, OpenShift `ai-platfom-poc` second | Plan order. Namespace name is spelled `platfom` on purpose. |
| D2 | **Single namespace** `ai-platfom-poc` for everything, the K3s ingress controller included | Mirrors OpenShift, where only one namespace is available. |
| D3 | K3s ingress controller = **Traefik from its official Helm chart** in `ai-platfom-poc` (default IngressClass, HTTP→HTTPS); K3s's bundled Traefik stays disabled | Was kgateway (Gateway API) until D32. The official chart keeps the platform in our namespace and versioned in `scripts/infra-k3s.sh`. |
| D4 | **No cert-manager.** K3s TLS = wildcard cert `*.<ip>.sslip.io` from a local CA, Traefik's default certificate, created by `scripts/infra-k3s.sh` (Secret `catalyx-ingress-tls`, `ca.crt` included) | Fewer moving parts; TLS belongs to the platform, not the app chart. OpenShift uses the router's wildcard cert. |
| D5 | K3s hostnames `catalyx.<ip>.sslip.io`, `id.<ip>.sslip.io` | No DNS setup needed. |
| D6 | **OpenShift**: namespace-admin only → the chart's Ingresses become edge Routes on the default router cert (D32) | Installing CRDs/controllers needs cluster-admin; the router handles standard Ingress in any namespace. |
| D7 | OpenShift Postgres uses the cluster default storage class | No storage-class name known. |

## Delivery

| # | Decision | Why |
|---|---|---|
| D8 | One Git repo: `api/`, `web/`, `charts/`, `scripts/`, `tests/`, `docs/` | Everything versioned together. |
| D9 | **One Helm chart, one `values.yaml` for every cluster, no environment files** (D33). `values.yaml` holds every install-time choice with safe defaults: hosts, `ingress`; per component image, replicas, resources; Postgres storage; `imagePullPolicy`/`imagePullSecrets`; `podSecurityContext`, `nodeSelector`, `tolerations`, `affinity`, `priorityClassName`; `commonLabels`, `podAnnotations`; `testUsers` (off by default); `networkPolicy`; `passwords`, `externalDatabase`, `backup`, `metrics`. With replicas > 1 the chart adds a PodDisruptionBudget and a soft topology spread; Keycloak clusters through the database (jdbc-ping). `values.schema.json` checks every key. Install = `helm upgrade --install catalyx charts/catalyx -n ai-platfom-poc --set hosts.app=… --set hosts.identity=…`, no detection | Owner: simple, static, enterprise-grade, the same everywhere (2026-12-14). Verified on K3s: 2 Keycloak replicas form one cluster; the NetworkPolicy blocks other pods from Postgres. |
| D10 | Images built locally with multi-stage Dockerfiles (`linux/amd64`), pushed to a local registry for K3s | No Rust toolchain needed on the laptop. |
| D11 | **Shared image registry: not needed now (updated 2026-12-14).** Each cluster builds into its own registry: the laptop into `localhost:5000` (`scripts/build.sh`), OpenShift into its internal registry (`scripts/build-openshift.sh`, D35). The same image is identified by its commit, not its digest. A registry every cluster can reach (Docker Hub private repos or the company registry, read-only pull secret, `REGISTRY=… scripts/build.sh`) comes back when there are several production clusters (test → prod must promote the tested digest) or when clusters cannot build | Owner (2026-12-14): OpenShift builds make Docker Hub unnecessary for one OpenShift cluster and the laptop. Harbor was dropped earlier. Builds and the Keycloak/PostgreSQL images still pull public base images (`docker.io`, `gcr.io`, `quay.io`); without internet access, a mirror is needed. |
| D12 | Dockerfiles are OpenShift-safe: non-root numeric UID, group 0, ports > 1024 | Same image everywhere. |
| D13 | **Static default passwords in values** (`passwords` in `values.yaml`, overridden per environment) written to Secret `catalyx-secrets`; no random generation, no `.env`, no Sealed/External Secrets. Changing a password on a live install: `docs/operations.md` | Owner (2026-12-14): known passwords, the same on every install, no secret lookups. Was: generated once with `lookup`. Trade-off accepted: the defaults are in Git, so real environments override them. |
| D14 | Versions pinned to latest stable at start, recorded in `docs/versions.md` | Reproducibility. |

## Identity

| # | Decision | Why |
|---|---|---|
| D15 | Keycloak and Postgres templated in our chart with **official images** (`quay.io/keycloak/keycloak`, `docker.io/library/postgres`); realm from Git JSON via `--import-realm` | Neither project ships an official Helm chart (Keycloak: operator only; Bitnami images are paid since 2025; CloudNativePG needs an operator = cluster-admin). The community keycloakx chart was tried and dropped: it pins UID/fsGroup 1000, which OpenShift rejects, and Helm cannot null subchart defaults from the parent chart. |
| D16 | Postgres: one StatefulSet, Keycloak only; the API is stateless | Plan has no API data in v1. |
| D17 | Clients: `catalyx-web` (public, PKCE S256), `catalyx-api` (bearer-only, owns roles), `catalyx-acceptance` (password grant, tests), `catalyx-acceptance-expiry` (10 s tokens, expiry test) | Tests need tokens without a browser; enabled on both clusters for the PoC. |
| D18 | Roles are **client roles of `catalyx-api`**; audience `catalyx-api` added by mapper | Audience follows the resource server; users without roles still get a valid `aud` and a clean 403. |
| D19 | Users `dev1`, `admin1`, `both1`, `norole1`; password from Secret; self-registration off | Covers every acceptance case. |
| D20 | Bootstrap admin is temporary: a Helm post-install/upgrade Job creates the named master-realm admin and deletes it. Admin console stays reachable at `https://id…/admin` | The "separate administration account" in the plan. |
| D21 | Issuer = public identity URL; the API fetches JWKS from the in-cluster Service | No hairpin, no TLS trust issues inside the cluster. |

## Application

| # | Decision | Why |
|---|---|---|
| D22 | `GET /api/core/status` → `{status,time,subject,username,roles}`; `GET /api/admin/status` → `{environment,version,commit,core:{api,keycloak_jwks}}` | `environment` from Helm values, `version`/`commit` baked in at build. |
| D23 | Probes on a separate port 8081, not routed | Health is never public. |
| D24 | Web: React + TS + Vite, oidc-client-ts, tokens in memory, nginx-unprivileged on 8080, runtime `/config.json` | One image for all environments. |
| D25 | Signed-in user without roles sees "No access" | Clear failure mode. |
| D26 | Admin role management = link to Keycloak admin console only (no Admin API calls) | v1 scope. |
| D27 | Models and Workspace are shown disabled with "Coming soon" | Plan. |

## Tests

| # | Decision | Why |
|---|---|---|
| D28 | `tests/acceptance/api.sh` (curl/jq) + Playwright read their settings from the installed release (ConfigMap `catalyx-info`, Secret `catalyx-secrets`) | Same suite on every cluster, no config files. |
| D29 | Every 401 must come from the API (`"source":"catalyx-api"` in Rust error bodies); a 401 from a router or Gateway fails the test | Proves the API's own check on every cluster. |
| D30 | **No vendor-specific CRDs in the chart**: the kgateway edge JWT check (`GatewayExtension`/`TrafficPolicy`, was `httpRoute.jwt`) was removed. Exposure is standard Gateway API `HTTPRoute` or OpenShift `Route`; the Rust API is the single token and role check on every cluster | Owner (2026-12-14): production best practice, generic and Kubernetes-native. Gateway API has no standard JWT policy; a vendor CRD would tie the chart to one implementation, and the API must validate anyway. Edge auth, if wanted, is a platform policy outside the chart. |
| D31 | **Production basics in the chart**: `passwords.existingSecret` (Secret from Vault/External Secrets), nightly `pg_dump` CronJob to a kept PVC (in-chart Postgres only), `externalDatabase` (managed PostgreSQL, `sslmode=require` by default), Keycloak metrics on the management Service (no ServiceMonitor for now); non-secret settings in ConfigMaps via `envFrom` | Owner (2026-12-14): production best practice. Logical dumps are portable across clusters and Postgres minor versions; offsite copies and PITR are the platform's job. The backup PVC is mounted by the Postgres pod so it binds at install (WaitForFirstConsumer) and restores run in place. |
| D32 | **One `values.yaml` for every cluster; exposure = standard Kubernetes Ingress.** HTTPRoute (Gateway API) and OpenShift Route templates were removed. An environment file holds only its hostnames (plus `testUsers` on test clusters); images live in `values.yaml`. Ingress has `tls: [{}]` (the controller's default certificate; OpenShift's documented form for an edge Route on the router certificate) and annotation `route.openshift.io/termination: edge` (ignored by other controllers); `ingress.tlsSecret` for a cluster without a default certificate | Owner (2026-12-14): the same values on K3s, Kubernetes and OpenShift. Ingress is the one exposure object every cluster serves with namespace rights only (OpenShift's router converts it); Gateway API on OpenShift needs a cluster-admin GatewayClass. Hostnames stay per environment: the issuer and redirect URIs must be fixed, and auto-detection was rejected. |
| D33 | **No environment files: hostnames come from the install command** (`--set hosts.app=… --set hosts.identity=…`, plus `testUsers=true` on test clusters). `values-k3s.yaml` and `values-openshift.yaml` were removed; images live in `values.yaml` (`scripts/build.sh`); the laptop's domain is `DOMAIN` in the Makefile | Owner (2026-12-14): one values file for every cluster. Hostnames are the one per-cluster input (issuer and redirect URIs must be fixed; a Keycloak that takes its hostname from requests is not production-safe), and passing them at install is the common Helm practice. |
| D34 | **Access management MVP: Catalyx admins grant permissions in Keycloak.** Permission `catalyx-model-host` = client role of `catalyx-api`, checked by the API (`GET /api/models/status` now, the model features later). Group `catalyx-admins` gives `catalyx-admin` plus `view-users`, `query-users`, `query-groups`, `manage-users`, `view-clients`, `query-clients` of `realm-management`; members use the `catalyx` realm's admin console (the Admin panel links to it). Admin events with details are on, kept 90 days. Applied to the live realm with `kcadm.sh`, since the realm import only runs on the first start | Owner (2026-12-14): fastest MVP, no Catalyx console code. Keycloak stays the single source of truth; the roles stay the same when a Catalyx console (API-mediated, allow-listed permissions, admins without Keycloak rights) replaces this. Accepted limit: `manage-users` can assign any realm role, `catalyx-admin` included; mitigated by a small group and the admin events. |
| D35 | **OpenShift builds its own api/web images** with `scripts/build-openshift.sh`: per image an ImageStream and a BuildConfig (Docker strategy, binary source) in the namespace; the source is `git archive` of the committed `api/`/`web/` (uncommitted changes are refused); same Dockerfiles and build args as `scripts/build.sh`; the image is tagged with the commit in OpenShift's internal registry (`values.yaml`: see D36). The build objects belong to the script, not the chart | Owner (2026-12-14): build on OpenShift the same way as locally, without Docker Hub (D11). Namespace rights are enough; same-namespace pods pull without a pull secret. Accepted limit: `values.yaml` holds the digests of the last build, so build for the cluster you install to; one registry every cluster reaches (D11) removes this. |
| D36 | **Image registry per cluster from the install command; `values.yaml` holds `catalyx-<app>:<commit>`.** New value `imageRegistry` (like `hosts`, given with `--set`; required when api or web is on); the chart pulls `<imageRegistry>/catalyx-api:<commit>`. `scripts/build.sh` and `scripts/build-openshift.sh` write the same line; uncommitted laptop builds get a unique `-dirty-<time>` tag. Replaces the digests in `values.yaml` (D33, D35) | Owner (2026-12-14): one `values.yaml` must work on the laptop and OpenShift at the same time; with digests it pointed at the registry of the last build. A per-cluster registry setting is the common Helm practice (`global.imageRegistry`). Accepted: images are chosen by commit tag, not digest; the scripts only ever write commit tags, and one shared registry (D11) returns digest-level identity across clusters. |
