# Architecture

The high-level design of Catalyx Core: the parts, how a request flows through them, and why each part is
built the way it is. The reasons behind each choice are recorded in [decisions.md](decisions.md); every flow
as a picture is in [diagrams.md](diagrams.md).

## The big picture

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
| Is every change recorded? | Yes: Keycloak admin events, kept 90 days |
| Where are passwords? | Only in a Secret: `catalyx-secrets`, or your own Secret named in `passwords.existingSecret` |
| Who can reach the database? | Only Keycloak and the backup job (NetworkPolicy) |
| Who may call a published service? | Whoever holds the service's Keycloak role `invoke`; the gateway checks the token for the service's audience ([gateway.md](gateway.md)) |
| How do programs call one? | With an access token made in the app: a Keycloak client `cred-<name>` whose service account holds `invoke` of the chosen apps. The program gets 5-minute JWTs with its client ID and secret (OAuth2 client credentials; the secret is shown once and kept by Keycloak) and calls the gateway with them. Revoked by its owner or an admin (no new JWT, and the gateway refuses the ones it has within seconds), and by the API within 5 minutes when the owner loses access |
| What may the API change in Keycloak? | Through its service account (client `catalyx-api`, secret `api-client-secret`): clients and users of realm `catalyx` (realm-management `manage-clients`, `manage-users` and their view/query rights), for published services (`svc-*`) and access tokens (`cred-*`); it reads the login events (`view-events`) for when each access token was last used. Every change is an admin event |
| Who can reach the API's gateway port and hello? | Only gateway pods (NetworkPolicies `catalyx-api` and `catalyx-hello`, with `networkPolicy.enabled`) |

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
| Runs as | Deployment + Service (port 8080, and 8082 for the gateway's routes and limits); ConfigMap `catalyx-api-config`; Secret key `api-client-secret`; image `<imageRegistry>/catalyx-api:<commit>`. Health checks on port 8081, which is not in the Service and never exposed. With `networkPolicy.enabled`, NetworkPolicy `catalyx-api` lets only gateway pods reach 8082 |
| Why this way | Every request is checked here: signature, issuer, audience, expiry, then the role from `resource_access.catalyx-api.roles`. It trusts nothing in front of it, so security is the same whatever ingress a cluster has. Keycloak's keys come from the in-cluster Service, not the public address (no hairpin traffic, no certificate trust needed inside the cluster). The pod reports ready only once it has the keys. Error responses carry `"source":"catalyx-api"`, so a test can tell an API refusal from a proxy's. Small distroless image, read-only root filesystem. The API also keeps the services published from the app, in Keycloak, through its own service account (client `catalyx-api`, client credentials, the realm-management roles to manage clients and users): Keycloak stays the one store for who may call what (D42). The same way it keeps access tokens, as hashes on clients `cred-<name>`, and swaps them for Keycloak JWTs when the gateway asks (D44) |
| On OpenShift | Nothing different |

Endpoints today:

| Endpoint | Needs role | Returns |
| --- | --- | --- |
| `GET /api/core/status` | `catalyx-developer` | The caller's identity and roles: proves the token works end to end |
| `GET /api/admin/status` | `catalyx-admin` | Environment name, version, commit, and whether the API has Keycloak's keys |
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
| Runs as | Deployment + Service `catalyx-hello` (port 8080), the `catalyx-api` image with command `/usr/local/bin/catalyx-hello`; health on port 8081, not in the Service. Published as `hello` in `gateway.services`; `gateway.hello.enabled: false` removes it. With `networkPolicy.enabled`, NetworkPolicy `catalyx-hello` lets only gateway pods reach 8080 |
| Why this way | It checks the token itself (issuer, audience `svc-hello`, expiry) as every published service should, with the API's key cache. No image of its own to build, scan and pin |
| On OpenShift | Nothing different |

### Keycloak: `catalyx-keycloak`

| | |
| --- | --- |
| Solves | Sign-in, users, roles and tokens (OpenID Connect) |
| Runs as | Deployment + Service (8080); Service `catalyx-keycloak-management` (9000: health, `/metrics`); ConfigMaps `catalyx-keycloak-config` and `catalyx-keycloak-realm`; Job `catalyx-keycloak-admin` |
| Why this way | The official image (`quay.io/keycloak/keycloak`). Keycloak publishes no Helm chart (only an operator, which needs cluster-admin), and the community chart fixes user IDs that OpenShift rejects. Its hostname is fixed to the identity address, so the token issuer never changes. It speaks plain HTTP inside the cluster and trusts the ingress's `X-Forwarded-*` headers. The realm comes from Git ([`files/realm-catalyx.json`](../charts/catalyx/files/realm-catalyx.json)) and is imported on the first start only. Keycloak starts with a temporary admin; after every install or upgrade the Job creates the permanent admin `catalyx-kc-admin` and deletes the temporary one, as Keycloak recommends. Upgrades replace pods all at once (`Recreate`) so that only one Keycloak version changes the database schema; with two or more replicas the pods form a cluster through the database |
| On OpenShift | Nothing different: no fixed user ID, the router provides TLS |

What the realm `catalyx` contains:

| Item | What it is |
| --- | --- |
| Client `catalyx-web` | Public client of the web UI: Authorization Code + PKCE, redirects only to the app address |
| Client `catalyx-api` | Holds the roles. An audience mapper on `catalyx-web` puts `catalyx-api` into every token. Confidential, with a service account the API uses to keep published services and access tokens (D42, D48) |
| Client `svc-hello` | The sample app's permission: role `invoke` |
| Clients `svc-<name>`, `cred-<name>` | Made by the API: a service published from the app (role `invoke`, attributes `catalyx.gateway.*`); an access token (confidential, service account, JWTs of 5 minutes, the app's address as web origin, attributes `catalyx.credential.*`) |
| Roles | `catalyx-developer` (includes `svc-hello` `invoke`), `catalyx-admin` (includes `catalyx-developer`), `catalyx-model-host` ([access.md](access.md)) |
| Group `catalyx-admins` | Catalyx admins: the `catalyx-admin` role plus user management in this realm |
| Admin events | On, with details, kept 90 days: every permission change is recorded |
| Login events | `CLIENT_LOGIN` and `CLIENT_LOGIN_ERROR`, kept 90 days: every JWT issued to a client. The API reads them to show when each access token was last used |
| Test users and clients | `dev1`, `admin1`, `both1`, `norole1` and the `catalyx-acceptance*` clients, only with `testUsers=true`. The tests publish the services they need through the API and remove them |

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
| Runs as | ConfigMaps (`catalyx-database`, `catalyx-keycloak-config`, `catalyx-api-config`, `catalyx-web-config`, `catalyx-gateway-config`, `catalyx-keycloak-realm`, `catalyx-info`) and Secret `catalyx-secrets` |
| Why this way | The same images run everywhere; each pod reads its settings from its own ConfigMap (`envFrom`) and its passwords from the Secret only. Each pod carries a checksum of its settings, so changing them restarts exactly the pods that use them. In production the passwords come from a Secret you manage (`passwords.existingSecret`, filled by Vault or External Secrets); the install stops if that Secret lacks a key. `catalyx-info` holds the addresses for the tests and scripts |
| On OpenShift | Nothing different |

## Built for Kubernetes and OpenShift

Rules that hold for the whole chart, and why:

| Rule | Why |
| --- | --- |
| Only namespace-scoped objects; no CRDs, no cluster roles | Namespace-admin rights are enough to install, as on the OpenShift project |
| Only standard Kubernetes objects (Ingress, Deployment, StatefulSet, CronJob, Service, ConfigMap, Secret, PVC, NetworkPolicy, PodDisruptionBudget) | No vendor lock-in; every cluster understands them |
| One `values.yaml` for every cluster; only the addresses and the image registry come from the install command; no auto-detection | The same tested settings everywhere; nothing differs by accident |
| No pod sets a fixed user ID. The web, API, Keycloak and job pods also run non-root, without privilege escalation, with all Linux capabilities dropped and the default seccomp profile. PostgreSQL and its backup job use the official image unchanged and set no user: on Kubernetes they start as root; PostgreSQL then switches to its own `postgres` user, and the backup job has all capabilities dropped | OpenShift's default `restricted-v2` SCC accepts the same spec it runs on Kubernetes (there every pod gets an assigned non-root user ID); a fixed UID would be rejected |
| No pod mounts a service account token | No pod talks to the Kubernetes API, so none gets credentials for it |
| Fixed names `catalyx-*`, one install per namespace | Scripts, tests and the realm can rely on them |
| Data only on PVCs from the cluster's default StorageClass; no hostPath, no node directories | Runs the same on a laptop and in a data center; the PVCs survive uninstall |
| Settings in ConfigMaps, passwords in Secrets, checksums on pods | Same images everywhere; changes roll out by themselves |
| Readiness and liveness checks on every long-running pod; Keycloak also has a startup check | Traffic goes only to pods that are ready; stuck pods restart; a slow Keycloak start is not mistaken for a hang |
| With `replicas` > 1: a PodDisruptionBudget and spreading over nodes | Node maintenance never takes a component fully down |
| `values.schema.json` checks every setting; `helm test` checks the running install | Mistakes stop before anything changes; a finished install proves itself |

## All objects at a glance

Everything the chart creates, all named `catalyx-…` (one Catalyx per namespace):

| Kind | Name | Component |
| --- | --- | --- |
| Ingress | `catalyx-app`, `catalyx-keycloak` | The way in |
| Deployment, Service | `catalyx-web` | Web UI |
| Deployment, Service | `catalyx-api` | API |
| Deployment, Service, ConfigMap | `catalyx-gateway`, `catalyx-gateway-config` | API gateway |
| Deployment, Service | `catalyx-hello` | Sample app hello (with `gateway.hello.enabled`) |
| Deployment, Service | `catalyx-keycloak`, `catalyx-keycloak-management` | Keycloak |
| Job (after install/upgrade) | `catalyx-keycloak-admin` | Keycloak: permanent admin |
| StatefulSet, Service, PVC | `catalyx-postgres`, `data-catalyx-postgres-0` | PostgreSQL (PVC kept on uninstall) |
| NetworkPolicy | `catalyx-postgres`, `catalyx-api`, `catalyx-hello` | With `networkPolicy.enabled`: only Keycloak and the backup job reach PostgreSQL; only gateway pods reach the API's port 8082 and hello |
| CronJob, PVC | `catalyx-postgres-backup` | Backup (PVC kept on uninstall) |
| Secret | `catalyx-secrets` | Passwords (not with `passwords.existingSecret`) |
| ConfigMap | `catalyx-database`, `catalyx-keycloak-config`, `catalyx-keycloak-realm`, `catalyx-api-config`, `catalyx-web-config`, `catalyx-info` | Settings |
| PodDisruptionBudget | `catalyx-api`, `catalyx-web`, `catalyx-gateway`, `catalyx-keycloak` | Only for components with more than one replica |
| Pod (`helm test` only) | `catalyx-smoke-test` | Install check |

## Platform pieces outside the chart

Some things belong to the cluster, not the application, and are deliberately not in the chart:

| Piece | K3s on the dev laptop | OpenShift |
| --- | --- | --- |
| Ingress controller | Traefik from its official chart, installed by [`scripts/infra-k3s.sh`](../scripts/infra-k3s.sh) as the default IngressClass, HTTP → HTTPS | The OpenShift router |
| TLS certificate | Wildcard `*.<laptop-ip>.sslip.io` from a local CA (Secret `catalyx-ingress-tls`, with the CA in key `ca.crt`, which the app offers at `/ca.crt`), Traefik's default certificate | The router's wildcard certificate |
| Image registry and builds | Dev registry container `catalyx-registry` on `127.0.0.1:5000`; `scripts/build.sh` builds with Docker | The internal registry; `scripts/build-openshift.sh` builds with OpenShift Builds (ImageStream + BuildConfig per image) |
| Off-cluster backup copies | Not set up | The platform's backup tool |
