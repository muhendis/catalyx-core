# Diagrams

Catalyx Core in pictures: the parts and how they connect, then each flow on its own. The words behind each
picture are in [architecture.md](architecture.md) and [gateway.md](gateway.md); the reasons in
[decisions.md](decisions.md).

## 1. The parts

```mermaid
flowchart LR
  browser([Browser])
  program([Program: a script, a job, another service])

  subgraph ns["Namespace ai-platform-poc (one Helm chart)"]
    ing["Ingress :443<br/>TLS ends here"]
    web["Web UI · catalyx-web :8080<br/>app, admin console, /config.json, /ca.crt"]
    api["API (Rust) · catalyx-api :8080<br/>:8082 for the gateway only"]
    gw["API gateway (Envoy) · catalyx-gateway :8080"]
    hello["Sample app hello · catalyx-hello :8080"]
    kc["Keycloak · catalyx-keycloak :8080<br/>users, roles, clients svc-* and cred-*"]
    pg[("PostgreSQL · catalyx-postgres :5432")]
    bk["Nightly backup · catalyx-postgres-backup"]
  end

  svc["Published services<br/>in any namespace"]

  browser --> ing
  program --> ing
  ing -- "app address /" --> web
  ing -- "app address /api" --> api
  ing -- "app address /gateway" --> gw
  ing -- "identity address" --> kc
  gw -- "routes, limits and revoked tokens<br/>every 3 s (xDS)" --> api
  gw --> hello
  gw --> svc
  api -- "admin API as its service account<br/>reads svc-* and cred-* every 10 s" --> kc
  api -. "signing keys" .-> kc
  gw -. "signing keys" .-> kc
  hello -. "signing keys" .-> kc
  kc --> pg
  bk --> pg
```

| Point | Why |
| --- | --- |
| Only namespaced, standard objects; no fixed user IDs | Namespace-admin rights install it; OpenShift's `restricted-v2` accepts the same pods as Kubernetes |
| Keycloak is the one store | Users, roles, published services and access tokens live there; Catalyx keeps no second copy |
| Every check that matters is in Rust | The API and the services check tokens themselves and trust nothing in front of them; the gateway decides only who may call a service |
| Health on port 8081, never in a Service | Probes reach it; the outside never does |
| With `networkPolicy.enabled` | Only Keycloak and the backup reach PostgreSQL; only gateway pods reach the API's port 8082 and hello |

## 2. Sign-in and a call to the API

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser (web UI)
  participant K as Keycloak (identity address)
  participant A as API (app address /api)

  B->>K: Sign in (Authorization Code + PKCE, client catalyx-web)
  K-->>B: Access token: audience catalyx-api, roles, 5 minutes (kept in memory only)
  B->>A: GET /api/... with the token
  Note over A: Signature (Keycloak's keys, cached),<br/>issuer, audience, expiry, then the role
  A-->>B: 200, or 401 (token) / 403 (role), marked "source":"catalyx-api"
  B->>K: Refresh before it expires: a new token with the current roles
```

## 3. A person calls an app through the gateway

```mermaid
sequenceDiagram
  autonumber
  participant C as Caller (Playground or curl, own sign-in token)
  participant G as API gateway (Envoy)
  participant S as App (hello)

  C->>G: GET /gateway/hello/ with a JWT
  Note over G: Signature and issuer, expiry,<br/>audience svc-hello in the token,<br/>the app's requests a minute
  G->>S: GET / with the same token
  Note over S: hello checks the token itself:<br/>issuer, audience svc-hello, expiry
  S-->>C: hello world, and who called
```

## 4. A program calls an app with an access token

Standard OAuth2 client credentials (D48): the access token is a Keycloak client; the program holds its client
ID and secret and gets short JWTs itself.

```mermaid
sequenceDiagram
  autonumber
  participant P as Program (client ID cred-reports + secret)
  participant K as Keycloak token URL
  participant G as API gateway (Envoy)
  participant S as App (hello)

  P->>K: grant_type=client_credentials, client ID, secret
  alt wrong secret, revoked or ended (client disabled)
    K-->>P: 401, no JWT
  else valid
    K-->>P: JWT of cred-reports, 5 minutes
  end
  P->>G: GET /gateway/hello/ with Bearer JWT
  Note over G: Signature, issuer, expiry,<br/>audience svc-hello, azp not revoked
  alt over the token's own requests a minute
    G-->>P: 429, x-catalyx-limit: access-token
  else within it
    G->>S: GET / with the JWT
    S-->>P: The app's answer
  end
  Note over P: Before the JWT expires, the program gets a new one (step 1)
```

The API is not on this path: the gateway gets the tokens' limits and the revoked ones with its routes, and a
call works while the API is down.

## 5. Where the gateway refuses a request

```mermaid
flowchart TD
  r["Request to /gateway/app/..."] --> route{"A published, approved app?"}
  route -- "no" --> e404["404 no such service"]
  route -- "yes" --> jwt{"Valid JWT: signature,<br/>issuer, not expired?"}
  jwt -- "no" --> e401b["401"]
  jwt -- "yes" --> aud{"The app's audience in it,<br/>not a revoked token's client?"}
  aud -- "no" --> e403["403 RBAC: access denied"]
  aud -- "yes" --> lim{"An access token's JWT:<br/>within its own requests a minute?"}
  lim -- "no" --> e429a["429 access-token"]
  lim -- "yes, or not one" --> rpm{"Within the app's<br/>requests a minute?"}
  rpm -- "no" --> e429b["429 app"]
  rpm -- "yes" --> app["The app, with the JWT"]
  app --> up{"The app answers in time?"}
  up -- "no" --> e503["503 / 504"]
  up -- "yes" --> ok["The app's answer, unchanged"]
```

Every refusal above is JSON with `"source":"catalyx-gateway"`; the app's own answers pass unchanged.

## 6. Publishing a service

```mermaid
sequenceDiagram
  autonumber
  participant D as Developer
  participant A as API
  participant K as Keycloak
  participant M as Catalyx admin
  participant G as API gateway

  D->>A: POST /api/gateway/services (name, in-cluster URL, limit, timeout)
  A->>K: Client svc-billing with role invoke, status pending, the developer gets invoke
  A-->>D: 201 pending (the gateway answers 404 for it)
  M->>A: POST /api/gateway/services/billing/approve
  A->>K: Status approved
  G->>A: Routes and clusters (every 3 s)
  A-->>G: Route for /gateway/billing/ to the service's URL, with its audience and limit
  Note over G: Live within seconds, no restart
  D->>G: Calls /gateway/billing/ (a new token carries svc-billing)
```

Removing it deletes the client and its role; the address answers 404 within seconds. Screens for this come
with app deployment, under *Deploys*.

## 7. An access token's life

```mermaid
stateDiagram-v2
  [*] --> Active: made in the app, secret shown once
  Active --> Active: new secret, the old one stops
  Active --> Revoked: its owner or an admin revokes it
  Active --> Revoked: owner check every 5 minutes
  Active --> Expired: its end date passed
  Revoked --> [*]: deleted, 5 minutes after
  Expired --> [*]: deleted, 5 minutes after
```

| Step | What happens |
| --- | --- |
| Made | The API makes Keycloak client `cred-<name>` whose service account holds `invoke` of the chosen apps, with owner, end date and requests a minute; the app shows its client ID, secret (once) and token URL |
| Used | The program gets 5-minute JWTs from Keycloak and calls the gateway with them (picture 4); the last JWT fetch is shown, from Keycloak's events |
| New secret | Keycloak makes another, shown once; the old one stops at once, JWTs already made live out their minutes |
| Revoked | The client is disabled: Keycloak gives it no new JWT, and the gateway refuses its JWTs still in flight within seconds (`403`) |
| Owner check | Every 5 minutes the API revokes, with the reason, tokens whose owner was disabled or deleted, lost `invoke` of an app or `catalyx-admin`, or whose app was removed |
| Deleted | Only revoked or expired tokens, once the last JWT made for them has expired |

## 8. From commit to running pods

```mermaid
flowchart LR
  commit["A commit in Git"] --> laptop["Laptop: scripts/build.sh<br/>Docker → localhost:5000"]
  commit --> ocp["OpenShift: scripts/build-openshift.sh<br/>BuildConfig → internal registry"]
  laptop --> tag["values.yaml: catalyx-api and catalyx-web<br/>tagged with the commit"]
  ocp --> tag
  tag --> helm["helm upgrade --install<br/>the same chart and values.yaml<br/>+ addresses and imageRegistry"]
  helm --> test["helm test, then the acceptance<br/>and browser tests"]
```

Envoy, Keycloak and PostgreSQL use their official public images; hello runs in the API image.
