# Catalyx Core

Developer and Admin panels behind Keycloak sign-in, a Rust API that checks every token and role, and
PostgreSQL. Everything ships as **one Helm chart with one `values.yaml`** that installs the same way on
K3s, Kubernetes and OpenShift. Only the cluster's own hostnames are given at install time.

## Architecture

```mermaid
flowchart LR
  user([Browser]) -- HTTPS --> ing

  subgraph cluster["Namespace ai-platfom-poc"]
    ing["Ingress catalyx-app / catalyx-keycloak<br/>(cluster's ingress controller;<br/>OpenShift: router → edge Route)"]
    web["catalyx-web<br/>Deployment · nginx + React"]
    api["catalyx-api<br/>Deployment · Rust/axum"]
    kc["catalyx-keycloak<br/>Deployment · Keycloak 26"]
    pg[("catalyx-postgres<br/>StatefulSet · PostgreSQL 17<br/>PVC data-catalyx-postgres-0")]
    bk["catalyx-postgres-backup<br/>CronJob · nightly pg_dump"]
    bpvc[("PVC catalyx-postgres-backup")]

    ing -- "app host /" --> web
    ing -- "app host /api" --> api
    ing -- "identity host" --> kc
    api -. "JWKS (in-cluster)" .-> kc
    kc --> pg
    bk --> pg
    bk --> bpvc
    pg -. "mounts /backup" .-> bpvc
  end
```

- **Sign-in:** the browser signs in at Keycloak (OIDC, PKCE) and calls the API with the access token.
- **Tokens and roles:** the API checks signature, issuer, audience and expiry against Keycloak's keys,
  then the role (`catalyx-developer`, `catalyx-admin`).
- **Data:** Keycloak keeps everything in PostgreSQL; API and web are stateless.
- **Network:** a NetworkPolicy lets only Keycloak and the backup job reach PostgreSQL.

## Before you install

The chart needs these from the cluster (they belong to the platform, not to the chart):

| Requirement | K3s (this laptop) | OpenShift | Other Kubernetes |
| --- | --- | --- | --- |
| Namespace `ai-platfom-poc` and rights in it | `make platform` creates it | Existing project, namespace-admin is enough | Create it |
| Ingress controller as the **default IngressClass**, with a default TLS certificate for the hostnames | `make platform`: Traefik + wildcard cert from a local CA | Built in: the router and its wildcard certificate | Yours; or name a TLS Secret in `ingress.tlsSecret` |
| DNS for the two hostnames, pointing at the ingress | `sslip.io` (no setup) | `*.apps.<cluster>` already resolves | Yours |
| A default StorageClass | `local-path` (built in) | Cluster default | Cluster default, or `postgres.storage.className` |
| Images the cluster can pull | Dev registry `localhost:5000` | A registry it can reach (Docker Hub) + pull secret | Same |

## Install

One command, the same everywhere; only the hostnames change:

```bash
helm upgrade --install catalyx charts/catalyx -n ai-platfom-poc \
  --set hosts.app=catalyx.<domain> \
  --set hosts.identity=id.<domain> \
  --wait --timeout 15m
```

| Cluster | Hostnames |
| --- | --- |
| K3s on this laptop | `catalyx.192.168.1.107.sslip.io`, `id.192.168.1.107.sslip.io` (`make deploy` does it) |
| OpenShift | `catalyx-ai-platfom-poc.<apps-domain>`, `id-ai-platfom-poc.<apps-domain>`; apps domain: `oc get ingresses.config cluster -o jsonpath='{.spec.domain}'` |
| Other Kubernetes | Any two names that resolve to your ingress controller |

Add flags only when the cluster needs them:

| Flag | When |
| --- | --- |
| `--set testUsers=true` | Test clusters: loads `dev1`, `admin1`, `both1`, `norole1` and the test clients (the acceptance and browser tests need them) |
| `--set passwords.existingSecret=<secret>` | Production: passwords from your own Secret (Vault, External Secrets), see [operations](docs/operations.md#passwords) |
| `--set api.enabled=false --set web.enabled=false` | OpenShift until the api/web images are on Docker Hub (Keycloak and Postgres only) |

Check the install, then open the app:

```bash
helm test catalyx -n ai-platfom-poc          # in-cluster: Keycloak issuer, API answers 401, web config
helm status catalyx -n ai-platfom-poc        # URLs and where the passwords are
```

Remove it with `helm uninstall catalyx -n ai-platfom-poc`. The two PVCs (database and backups) stay; delete
them by hand to drop the data.

## What gets installed

All names are fixed (`catalyx-*`): one Catalyx per namespace.

| Object | Name | What it does |
| --- | --- | --- |
| Ingress | `catalyx-app` | App host: `/api` → API, `/` → web. On OpenShift the router turns it into edge Routes |
| Ingress | `catalyx-keycloak` | Identity host → Keycloak (sign-in pages, admin console `/admin`) |
| Deployment + Service | `catalyx-web` | React UI on nginx (port 8080) |
| Deployment + Service | `catalyx-api` | Rust API (8080); health on 8081, not in the Service |
| Deployment + Service | `catalyx-keycloak` | Keycloak (8080); realm `catalyx` imported on first start |
| Service | `catalyx-keycloak-management` | Keycloak health and `/metrics` (9000), cluster-internal |
| StatefulSet + Service + PVC | `catalyx-postgres`, `data-catalyx-postgres-0` | PostgreSQL 17 for Keycloak (PVC kept on uninstall) |
| CronJob + PVC | `catalyx-postgres-backup` | Nightly `pg_dump` at 02:00, keeps 7 days (PVC kept on uninstall) |
| Job (post-install hook) | `catalyx-keycloak-admin` | Creates the permanent Keycloak admin `catalyx-kc-admin`, removes the bootstrap admin |
| Secret | `catalyx-secrets` | Passwords (not created with `passwords.existingSecret`) |
| ConfigMap | `catalyx-database` | Database connection (`PGHOST`, `PGPORT`, …) |
| ConfigMap | `catalyx-keycloak-config`, `catalyx-api-config`, `catalyx-web-config` | Settings of each component, read with `envFrom` |
| ConfigMap | `catalyx-keycloak-realm` | Realm definition from [`files/realm-catalyx.json`](charts/catalyx/files/realm-catalyx.json) |
| ConfigMap | `catalyx-info` | Install facts the tests read (URLs, Secret name) |
| NetworkPolicy | `catalyx-postgres` | Only Keycloak and the backup job reach PostgreSQL |
| PodDisruptionBudget | `catalyx-<component>` | Only when a component runs more than one replica |
| Pod (helm test) | `catalyx-smoke-test` | Created by `helm test` |

Every pod runs as non-root without a fixed UID (OpenShift `restricted-v2` accepts the same spec), mounts no
service account token, and drops all capabilities.

## Settings

All settings are in [`charts/catalyx/values.yaml`](charts/catalyx/values.yaml), commented, with safe defaults.
[`values.schema.json`](charts/catalyx/values.schema.json) rejects unknown keys and bad values before anything is
applied.

| Area | Keys |
| --- | --- |
| Hostnames, exposure | `hosts` (install command); `ingress.className`, `ingress.tlsSecret`, `ingress.annotations` |
| Components | `api`, `web`, `keycloak`, `postgres`: `image`, `replicas`, `resources`; `postgres.storage` (size and class, set once) |
| Database | `postgres.enabled` (in-chart) or `externalDatabase` (managed PostgreSQL, TLS by default) |
| Passwords | `passwords.existingSecret` (production) or the static defaults in `passwords` |
| Backup | `backup.schedule`, `backup.keepDays`, `backup.storage` |
| Images | `imagePullPolicy`, `imagePullSecrets` |
| Scheduling | `nodeSelector`, `tolerations`, `affinity`, `priorityClassName`; replicas > 1 adds a PDB and topology spread |
| Security | `podSecurityContext` (empty by default; `fsGroup` only where storage needs it), `networkPolicy` |
| Metadata | `commonLabels`, `podAnnotations` |
| Test data | `testUsers` (off by default) |
| Metrics | `metrics.enabled` (Keycloak `/metrics`) |

## Production checklist

- [ ] `passwords.existingSecret` set; the static default passwords are for laptops and POCs only.
- [ ] `testUsers` off (the default).
- [ ] Images from a registry the cluster can pull, pinned by digest (`scripts/build.sh` writes them into `values.yaml`).
- [ ] Hostnames covered by the ingress controller's certificate, or `ingress.tlsSecret`.
- [ ] Backups copied off the cluster, or `externalDatabase` with the managed service's backups.
- [ ] `replicas` and `resources` sized for the load; Keycloak with more than one replica clusters by itself.

## K3s on this laptop

```bash
sudo systemctl start k3s
make up        # platform (Traefik + TLS), registry, build, deploy, API tests
make e2e       # browser tests (Playwright)
```

Open `https://catalyx.192.168.1.107.sslip.io`. Trust the local CA from Secret `catalyx-ingress-tls` (key
`ca.crt`). If the laptop's IP changes, change `DOMAIN` in the [Makefile](Makefile) and run `make platform deploy`.

| Panel | Role | API |
| --- | --- | --- |
| Developer | `catalyx-developer` | `GET /api/core/status` |
| Admin | `catalyx-admin` | `GET /api/admin/status` |
| Models, Workspace | — | Coming soon |

## More

- [docs/operations.md](docs/operations.md): passwords, backup and restore, external database, metrics
- [docs/openshift.md](docs/openshift.md): OpenShift steps
- [docs/decisions.md](docs/decisions.md): why things are the way they are · [docs/versions.md](docs/versions.md): pinned versions
- [CLAUDE.md](CLAUDE.md): working on this repo with Claude Code
