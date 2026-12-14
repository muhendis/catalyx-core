# Catalyx Core

Catalyx Core is a small web platform with two panels, **Developer** and **Admin**. Users sign in with
**Keycloak**; a **Rust API** decides who may see what; **PostgreSQL** stores Keycloak's data.

It ships as **one Helm chart with one settings file** (`values.yaml`). The same chart and the same file
install on a laptop (K3s), on any Kubernetes cluster and on OpenShift. The only thing you type per cluster
is its two web addresses.

| | |
| --- | --- |
| Install command | `helm upgrade --install catalyx charts/catalyx -n ai-platfom-poc --set hosts.app=… --set hosts.identity=…` |
| Settings | [`charts/catalyx/values.yaml`](charts/catalyx/values.yaml), the same on every cluster |
| Namespace | `ai-platfom-poc` (spelled this way on purpose) |
| Check an install | `helm test catalyx -n ai-platfom-poc` |

## How it works

```mermaid
flowchart LR
  user([Browser]) -- HTTPS --> ing

  subgraph cluster["Namespace ai-platfom-poc"]
    ing["Ingress<br/>catalyx-app · catalyx-keycloak"]
    web["Web UI<br/>catalyx-web"]
    api["API<br/>catalyx-api"]
    kc["Keycloak<br/>catalyx-keycloak"]
    pg[("PostgreSQL<br/>catalyx-postgres")]
    bk["Nightly backup<br/>catalyx-postgres-backup"]
    bpvc[("Backup disk")]

    ing -- "app address /" --> web
    ing -- "app address /api" --> api
    ing -- "identity address" --> kc
    api -. "signing keys" .-> kc
    kc --> pg
    bk --> pg
    bk --> bpvc
  end
```

Two web addresses lead into the cluster:

- **App address** (for example `catalyx.example.com`): the web UI, and the API under `/api`.
- **Identity address** (for example `id.example.com`): Keycloak's sign-in pages and admin console.

What happens when someone uses the app:

1. The browser opens the app address and the web UI loads.
2. The user clicks *Sign in* and is sent to Keycloak, signs in, and comes back with a token.
3. The web UI calls the API with that token.
4. The API checks the token (signature, issuer, audience, expiry) against Keycloak's keys, then checks the
   user's role: `catalyx-developer` for the Developer panel, `catalyx-admin` for the Admin panel.
   A missing or invalid token gets `401`, a missing role gets `403`.

Keycloak keeps all its data in PostgreSQL. A backup job copies the database every night.

## Install

### 1. Prepare the cluster

The chart installs the application. The cluster has to provide the basics around it. They are set up once
per cluster:

| The cluster needs | K3s on this laptop | OpenShift | Any other Kubernetes |
| --- | --- | --- | --- |
| The namespace `ai-platfom-poc` | `make platform` creates it | An existing project; namespace-admin rights are enough | Create it |
| An ingress controller (the default IngressClass) with a TLS certificate for your addresses | `make platform` installs Traefik with a wildcard certificate | Already there: the OpenShift router and its certificate | Yours. No default certificate? Put a TLS Secret's name in `ingress.tlsSecret` |
| DNS for the two addresses | Nothing to do: `sslip.io` | Nothing to do: `*.apps.<cluster>` | Point both names at the ingress controller |
| Disk space (a default StorageClass) | Built in (`local-path`) | Built in | Built in, or set `postgres.storage.className` |
| Images it can pull | The dev registry `localhost:5000` | A registry it can reach (Docker Hub) and a pull secret | Same as OpenShift |

### 2. Choose the two addresses

| Cluster | App address | Identity address |
| --- | --- | --- |
| K3s on this laptop | `catalyx.192.168.1.107.sslip.io` | `id.192.168.1.107.sslip.io` |
| OpenShift | `catalyx-ai-platfom-poc.<apps-domain>` | `id-ai-platfom-poc.<apps-domain>` |
| Any other Kubernetes | Any name that reaches your ingress | Any name that reaches your ingress |

On OpenShift the apps domain comes from `oc get ingresses.config cluster -o jsonpath='{.spec.domain}'`.

### 3. Install

```bash
helm upgrade --install catalyx charts/catalyx -n ai-platfom-poc \
  --set hosts.app=<app address> \
  --set hosts.identity=<identity address> \
  --wait --timeout 15m
```

The same command also upgrades an existing install. Add a flag only when it applies:

| Add | When |
| --- | --- |
| `--set testUsers=true` | Test clusters. Creates the users `dev1`, `admin1`, `both1`, `norole1`, which the automated tests use. Never in production |
| `--set passwords.existingSecret=<name>` | Production. Passwords come from your own Secret instead of the built-in defaults ([details](docs/operations.md#passwords)) |
| `--set api.enabled=false --set web.enabled=false` | OpenShift, until the API and web images are on Docker Hub. Installs only Keycloak and PostgreSQL |

If something is wrong, the chart stops before changing anything and says what to fix: a missing address,
a placeholder like `<apps-domain>`, a misspelled setting, a malformed image name.

### 4. Check it

```bash
helm test catalyx -n ai-platfom-poc      # from inside the cluster: Keycloak, API and web answer correctly
helm status catalyx -n ai-platfom-poc    # the addresses and where the passwords are
```

Then open `https://<app address>` in a browser.

### Examples

**K3s on this laptop.** One command does everything:

```bash
sudo systemctl start k3s
make up      # prepare the cluster, start the registry, build the images, install, run the API tests
make e2e     # browser tests
```

The browser needs to trust the laptop's own certificate authority, stored in Secret `catalyx-ingress-tls`
(key `ca.crt`). If the laptop's IP address changes, change `DOMAIN` in the [Makefile](Makefile) and run
`make platform deploy`.

**OpenShift.** After `oc login` (step-by-step guide: [docs/openshift.md](docs/openshift.md)):

```bash
APPS=$(oc get ingresses.config cluster -o jsonpath='{.spec.domain}')
helm upgrade --install catalyx charts/catalyx -n ai-platfom-poc \
  --set hosts.app=catalyx-ai-platfom-poc.$APPS \
  --set hosts.identity=id-ai-platfom-poc.$APPS \
  --wait --timeout 15m
```

## What gets installed

Every object is called `catalyx-…`, so one namespace holds one Catalyx.

### The way in

| Object | What it does |
| --- | --- |
| Ingress `catalyx-app` | Sends the app address to the web UI, and `/api` to the API |
| Ingress `catalyx-keycloak` | Sends the identity address to Keycloak |

These are plain Kubernetes Ingresses, so every cluster handles them with what it already has. On OpenShift the
router turns each one into a secure Route with its own certificate and redirects `http` to `https`.

### The applications

| Object | What it does |
| --- | --- |
| Deployment + Service `catalyx-web` | The web UI (React, served by nginx) |
| Deployment + Service `catalyx-api` | The Rust API that checks tokens and roles |
| Deployment + Service `catalyx-keycloak` | Keycloak: sign-in, users, roles. Loads the `catalyx` realm on first start |
| Service `catalyx-keycloak-management` | Keycloak's health checks and metrics (`/metrics`), inside the cluster only |
| Job `catalyx-keycloak-admin` | Runs after each install or upgrade: creates the permanent admin `catalyx-kc-admin` and removes Keycloak's temporary first admin |

### The data

| Object | What it does |
| --- | --- |
| StatefulSet + Service `catalyx-postgres` | PostgreSQL, Keycloak's database |
| PVC `data-catalyx-postgres-0` | The database's disk |
| CronJob `catalyx-postgres-backup` | Copies the database (`pg_dump`) every night at 02:00 and keeps 7 days |
| PVC `catalyx-postgres-backup` | The backups' disk |

Both disks stay when Catalyx is uninstalled, so no data is lost by accident.

### Settings and passwords

| Object | What it holds |
| --- | --- |
| Secret `catalyx-secrets` | The passwords (not created when you bring your own Secret) |
| ConfigMap `catalyx-database` | How to reach the database |
| ConfigMaps `catalyx-keycloak-config`, `catalyx-api-config`, `catalyx-web-config` | Each component's settings. A pod restarts by itself when its settings change |
| ConfigMap `catalyx-keycloak-realm` | The Keycloak realm: clients, roles and, with `testUsers`, the test users |
| ConfigMap `catalyx-info` | Facts about the install that the tests read |

### Protection

| Object | What it does |
| --- | --- |
| NetworkPolicy `catalyx-postgres` | Only Keycloak and the backup job may connect to PostgreSQL |
| PodDisruptionBudget `catalyx-…` | Keeps one pod running during node maintenance; created only for components with more than one replica |

All pods run as an ordinary (non-root) user without a fixed user ID, so OpenShift's strictest default
security rules accept them unchanged. They get no Kubernetes API access and no extra Linux privileges.

## Everyday tasks

| Task | How |
| --- | --- |
| Open the Keycloak admin console | `https://<identity address>/admin`, user `catalyx-kc-admin` |
| See the passwords | They are in Secret `catalyx-secrets`; the built-in defaults are listed in `values.yaml` under `passwords` |
| Change a password | [docs/operations.md](docs/operations.md#passwords) |
| Back up now, or restore | [docs/operations.md](docs/operations.md#backups-in-chart-postgres) |
| Run the tests | `make test` (API), `tests/acceptance/identity.sh` (Keycloak), `make e2e` (browser); they need `testUsers=true` |
| Upgrade | Run the install command again |
| Uninstall | `helm uninstall catalyx -n ai-platfom-poc`; delete the two PVCs by hand to remove the data |

## Settings

Everything is in [`charts/catalyx/values.yaml`](charts/catalyx/values.yaml), with a comment on every setting and a
safe default. Change it there, or with `--set` for one install. A checker
([`values.schema.json`](charts/catalyx/values.schema.json)) rejects unknown or invalid values before the install
starts.

| What | Settings |
| --- | --- |
| Addresses | `hosts.app`, `hosts.identity` (given in the install command) |
| Ingress | `ingress.className` (empty: the cluster's default), `ingress.tlsSecret` (empty: the controller's certificate), `ingress.annotations` |
| Each component | `api`, `web`, `keycloak`, `postgres`: `image`, `replicas`, `resources` |
| Database | `postgres.enabled` (our own PostgreSQL), or `externalDatabase` (a company PostgreSQL) |
| Disk sizes | `postgres.storage`, `backup.storage` (fixed after the first install) |
| Passwords | `passwords.existingSecret`, or the defaults under `passwords` |
| Backup | `backup.enabled`, `backup.schedule`, `backup.keepDays` |
| Where pods run | `nodeSelector`, `tolerations`, `affinity`, `priorityClassName` |
| Security | `networkPolicy`, `podSecurityContext` (leave empty unless your storage needs an `fsGroup`) |
| Images | `imagePullPolicy`, `imagePullSecrets` |
| Labels | `commonLabels`, `podAnnotations` |
| Test users | `testUsers` (off by default) |
| Metrics | `metrics.enabled` |

## Before production

- [ ] Passwords from your own Secret (`passwords.existingSecret`). The built-in defaults are in Git and only meant
      for laptops and trials.
- [ ] Test users off (the default; just don't add `testUsers=true`).
- [ ] Images from a registry the cluster can reach, pinned by digest (`scripts/build.sh` writes them into `values.yaml`).
- [ ] The addresses are covered by the ingress controller's certificate, or by `ingress.tlsSecret`.
- [ ] Backups are copied off the cluster, or a company PostgreSQL with its own backups (`externalDatabase`).
- [ ] `replicas` and `resources` sized for the expected load. Keycloak with two or more replicas forms a cluster by itself.

## Panels

| Panel | Who sees it | API |
| --- | --- | --- |
| Developer | Users with role `catalyx-developer` | `GET /api/core/status` |
| Admin | Users with role `catalyx-admin` | `GET /api/admin/status` |
| Models, Workspace | Everyone | Coming soon |

## More documentation

- [docs/operations.md](docs/operations.md): passwords, backup and restore, company database, metrics
- [docs/openshift.md](docs/openshift.md): installing on OpenShift step by step
- [docs/decisions.md](docs/decisions.md): why things are built this way
- [docs/versions.md](docs/versions.md): exact versions of everything
- [CLAUDE.md](CLAUDE.md): working on this repository with Claude Code
