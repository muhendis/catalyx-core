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
   user's role: `catalyx-developer` for the Developer panel, `catalyx-admin` for the Admin panel,
   `catalyx-model-host` for hosting models.
   A missing or invalid token gets `401`, a missing role gets `403`.

Keycloak keeps all its data in PostgreSQL. A backup job copies the database every night.

## The components

Each component below has one job. For each: the problem it solves, the Kubernetes objects it runs as, why it
is built this way, and what is different on OpenShift.

### Ingress: the way in

| | |
| --- | --- |
| Solves | Brings HTTPS traffic from outside the cluster to the right service, by address and path |
| Runs as | Ingress `catalyx-app` (`/api` → API, `/` → web) and Ingress `catalyx-keycloak` (→ Keycloak) |
| Why this way | Ingress is the one exposure object that every cluster serves with only namespace rights. Gateway API needs a GatewayClass that a cluster-admin installs on OpenShift; a Route exists only on OpenShift. TLS ends at the ingress controller: `tls: [{}]` means "use the controller's default certificate", so the chart holds no certificates. `ingress.tlsSecret` names one when a cluster has no default |
| On OpenShift | The router turns each Ingress into edge Routes (one per path) on the router's wildcard certificate, with `http` redirected to `https`. The annotation `route.openshift.io/termination: edge` asks for that; other controllers ignore it. `oc get routes` shows them |

### Web UI: `catalyx-web`

| | |
| --- | --- |
| Solves | The Developer and Admin panels in the browser |
| Runs as | Deployment + Service (port 8080); ConfigMap `catalyx-web-config` mounted as `/config.json` |
| Why this way | A static React build served by `nginx-unprivileged`: no root, any user ID. The page reads its settings (Keycloak address, client id) from `/config.json` at runtime, so the same image runs on every cluster without a rebuild. Sign-in uses the standard browser flow with PKCE; tokens stay in memory only, never in `localStorage`. The API is on the same address under `/api`, so the browser needs no CORS |
| On OpenShift | Nothing different: the image works with the random user ID OpenShift assigns |

### API: `catalyx-api`

| | |
| --- | --- |
| Solves | Decides who may call what: the only place that enforces roles |
| Runs as | Deployment + Service (port 8080); ConfigMap `catalyx-api-config`. Health checks on port 8081, which is not in the Service and never exposed |
| Why this way | Every request is checked here: the token's signature against Keycloak's keys, issuer = the identity address, audience = `catalyx-api`, expiry (5 s tolerance), then the role from `resource_access.catalyx-api.roles`. It trusts nothing in front of it, so security is the same whatever ingress a cluster has. Keycloak's keys come from the in-cluster Service, not the public address (no hairpin traffic, no certificate trust needed inside the cluster); they are cached, refreshed every 5 minutes and refetched when a token names a new key. The pod reports ready only once it has the keys. Error responses carry `"source":"catalyx-api"`, so a test can tell an API refusal from a proxy's. Small distroless image, read-only root filesystem |
| On OpenShift | Nothing different |

### Keycloak: `catalyx-keycloak`

| | |
| --- | --- |
| Solves | Sign-in, users, roles and tokens (OpenID Connect) |
| Runs as | Deployment + Service (8080); Service `catalyx-keycloak-management` (9000: health, `/metrics`); ConfigMaps `catalyx-keycloak-config` and `catalyx-keycloak-realm`; Job `catalyx-keycloak-admin` |
| Why this way | The official image (`quay.io/keycloak/keycloak`). Keycloak publishes no Helm chart (only an operator, which needs cluster-admin), and the community chart fixes user IDs that OpenShift rejects. Its hostname is fixed to the identity address, so the token issuer never changes. It speaks plain HTTP inside the cluster and trusts the ingress's `X-Forwarded-*` headers. The realm comes from Git and is imported on the first start: client `catalyx-web` (public, PKCE), client `catalyx-api` (holds the roles `catalyx-developer`, `catalyx-admin`, `catalyx-model-host`; an audience mapper puts `catalyx-api` into every token), group `catalyx-admins` (Catalyx admins: the admin role plus user management in this realm), admin events on (every permission change is recorded), and the test users and clients only with `testUsers`. Keycloak starts with a temporary admin; after every install or upgrade the Job creates the permanent admin `catalyx-kc-admin` and deletes the temporary one, as Keycloak recommends. Upgrades replace pods all at once (`Recreate`) so that only one Keycloak version changes the database schema; with two or more replicas the pods form a cluster through the database |
| On OpenShift | Nothing different: no fixed user ID, the router provides TLS |

### PostgreSQL: `catalyx-postgres`

| | |
| --- | --- |
| Solves | Keeps Keycloak's data: realm, users, sessions |
| Runs as | StatefulSet (1 pod) + Service; its disk comes from a PVC template (`data-catalyx-postgres-0`); ConfigMap `catalyx-database`; NetworkPolicy `catalyx-postgres` |
| Why this way | A StatefulSet gives the database a stable name and its own disk that survives restarts. The PVC is kept when the StatefulSet is deleted, scaled down or uninstalled. The official `postgres` image: Bitnami's images became paid in 2025, and CloudNativePG needs an operator (cluster-admin). The pod sets no user ID: on Kubernetes the image starts as root and switches to its own `postgres` user; on OpenShift it runs as the assigned one. Only Keycloak and the backup job may connect (NetworkPolicy). A company PostgreSQL can replace it: `postgres.enabled: false` + `externalDatabase` |
| On OpenShift | Runs under the restricted SCC with the assigned user ID; the disk comes from the cluster's default StorageClass |

### Backup: `catalyx-postgres-backup`

| | |
| --- | --- |
| Solves | Recovering from lost data or a bad change |
| Runs as | CronJob (02:00 every night) + PVC `catalyx-postgres-backup` |
| Why this way | `pg_dump` in custom format: portable across clusters and PostgreSQL versions, and restorable in part. Dumps older than 7 days are deleted. The PostgreSQL pod mounts the backup disk too: that makes the disk bind at install time (many StorageClasses wait for the first pod, which would leave `helm --wait` hanging) and lets a restore run right there. The job runs on the database's node, so a ReadWriteOnce disk works on any storage. It waits until the database is reachable, because new pods can start before their network policy is in place. Copying the dumps off the cluster is the platform backup tool's job |
| On OpenShift | Nothing different |

### Settings and passwords

| | |
| --- | --- |
| Solves | Keeping configuration out of the images, and passwords out of configuration |
| Runs as | ConfigMaps (`catalyx-database`, `catalyx-keycloak-config`, `catalyx-api-config`, `catalyx-web-config`, `catalyx-keycloak-realm`, `catalyx-info`) and Secret `catalyx-secrets` |
| Why this way | The same images run everywhere; each pod reads its settings from its own ConfigMap (`envFrom`) and its passwords from the Secret only. Each pod carries a checksum of its settings, so changing them restarts exactly the pods that use them. In production the passwords come from a Secret you manage (`passwords.existingSecret`, filled by Vault or External Secrets); the install stops if that Secret lacks a key |
| On OpenShift | Nothing different |

## Built for Kubernetes and OpenShift

Rules that hold for the whole chart, and why:

| Rule | Why |
| --- | --- |
| Only namespace-scoped objects; no CRDs, no cluster roles | Namespace-admin rights are enough to install, as on the OpenShift project |
| Only standard Kubernetes objects (Ingress, Deployment, StatefulSet, CronJob, Service, ConfigMap, Secret, PVC, NetworkPolicy, PodDisruptionBudget) | No vendor lock-in; every cluster understands them |
| No pod sets a fixed user ID. The web, API, Keycloak and job pods also run non-root, without privilege escalation, with all Linux capabilities dropped and the default seccomp profile. PostgreSQL and its backup job use the official image unchanged and set no user: on Kubernetes they start as root; PostgreSQL then switches to its own `postgres` user, and the backup job has all capabilities dropped | OpenShift's default `restricted-v2` SCC accepts the same spec it runs on Kubernetes (there every pod gets an assigned non-root user ID); a fixed UID would be rejected |
| No pod mounts a service account token | No pod talks to the Kubernetes API, so none gets credentials for it |
| Fixed names `catalyx-*`, one install per namespace | Scripts, tests and the realm can rely on them |
| Data only on PVCs from the cluster's default StorageClass; no hostPath, no node directories | Runs the same on a laptop and in a data center; the PVCs survive uninstall |
| Settings in ConfigMaps, passwords in Secrets, checksums on pods | Same images everywhere; changes roll out by themselves |
| Readiness and liveness checks on every long-running pod; Keycloak also has a startup check | Traffic goes only to pods that are ready; stuck pods restart; a slow Keycloak start is not mistaken for a hang |
| With `replicas` > 1: a PodDisruptionBudget and spreading over nodes | Node maintenance never takes a component fully down |
| `values.schema.json` checks every setting; `helm test` checks the running install | Mistakes stop before anything changes; a finished install proves itself |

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

## All objects at a glance

Everything the chart creates, all named `catalyx-…` (one Catalyx per namespace). The sections under
[The components](#the-components) explain each one.

| Kind | Name | Component |
| --- | --- | --- |
| Ingress | `catalyx-app`, `catalyx-keycloak` | The way in |
| Deployment, Service | `catalyx-web` | Web UI |
| Deployment, Service | `catalyx-api` | API |
| Deployment, Service | `catalyx-keycloak`, `catalyx-keycloak-management` | Keycloak |
| Job (after install/upgrade) | `catalyx-keycloak-admin` | Keycloak: permanent admin |
| StatefulSet, Service, PVC | `catalyx-postgres`, `data-catalyx-postgres-0` | PostgreSQL (PVC kept on uninstall) |
| NetworkPolicy | `catalyx-postgres` | PostgreSQL: only Keycloak and the backup job connect |
| CronJob, PVC | `catalyx-postgres-backup` | Backup (PVC kept on uninstall) |
| Secret | `catalyx-secrets` | Passwords (not with `passwords.existingSecret`) |
| ConfigMap | `catalyx-database`, `catalyx-keycloak-config`, `catalyx-keycloak-realm`, `catalyx-api-config`, `catalyx-web-config`, `catalyx-info` | Settings |
| PodDisruptionBudget | `catalyx-api`, `catalyx-web`, `catalyx-keycloak` | Only for components with more than one replica |
| Pod (`helm test` only) | `catalyx-smoke-test` | Install check |

## Everyday tasks

| Task | How |
| --- | --- |
| Grant or revoke a permission (e.g. `catalyx-model-host`) | As a Catalyx admin, in the `catalyx` realm's admin console: [steps](docs/operations.md#permissions) |
| Make someone a Catalyx admin | As the super admin `catalyx-kc-admin`: add the user to group `catalyx-admins` ([steps](docs/operations.md#permissions)) |
| Open Keycloak's full admin console (super admin) | `https://<identity address>/admin`, user `catalyx-kc-admin` |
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
- [ ] The `catalyx-admins` group holds only the people who should grant permissions (they can assign any realm role in this MVP).
- [ ] Images from a registry the cluster can reach, pinned by digest (`scripts/build.sh` writes them into `values.yaml`).
- [ ] The addresses are covered by the ingress controller's certificate, or by `ingress.tlsSecret`.
- [ ] Backups are copied off the cluster, or a company PostgreSQL with its own backups (`externalDatabase`).
- [ ] `replicas` and `resources` sized for the expected load. Keycloak with two or more replicas forms a cluster by itself.

## Roles and permissions

Access is managed in Keycloak. Every role is a client role of `catalyx-api`, carried in the user's token
and checked by the API on every request.

| Role | Gives | API |
| --- | --- | --- |
| `catalyx-developer` | Developer panel | `GET /api/core/status` |
| `catalyx-admin` | Admin panel | `GET /api/admin/status` |
| `catalyx-model-host` | Permission to host models (the model features will require it) | `GET /api/models/status` |

**Catalyx admins** are the members of the Keycloak group `catalyx-admins`. The group gives them `catalyx-admin`
and lets them manage users in the `catalyx` realm's own admin console, where they grant and revoke
permissions such as `catalyx-model-host`: [how](docs/operations.md#permissions). Keycloak records every change
(who, what, when) as an admin event, kept for 90 days. The *Models* and *Workspace* pages are coming soon.

## More documentation

- [docs/operations.md](docs/operations.md): passwords, backup and restore, company database, metrics
- [docs/openshift.md](docs/openshift.md): installing on OpenShift step by step
- [docs/decisions.md](docs/decisions.md): why things are built this way
- [docs/versions.md](docs/versions.md): exact versions of everything
- [CLAUDE.md](CLAUDE.md): working on this repository with Claude Code
