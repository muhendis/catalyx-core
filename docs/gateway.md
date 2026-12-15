# API gateway

Catalyx publishes services through one gateway: **Envoy**, running in the Catalyx namespace as part of the
chart. A published service is reached at

```
https://<app address>/gateway/<service>/...
```

and every request is checked there before it reaches the service. Developers ask to publish a service through
the Catalyx API and a Catalyx admin approves it there (screens come with app deployment, under *Deploys*); a few always-on
services are listed in `values.yaml`, among them the sample app **hello** that comes with every install.
People call services with their sign-in token; programs use an **access token** made in the app
(*My work* → *APIs* → *Access tokens*) and can try every call first in the *Playground*. The gateway is only namespaced objects
(a Deployment, a Service and a ConfigMap), so it installs with the same namespace rights as the rest of
Catalyx and works the same on K3s, Kubernetes and OpenShift. Why Envoy and not Istio or kgateway:
[decisions.md](decisions.md) (D41).

## What the gateway checks

```mermaid
sequenceDiagram
  autonumber
  participant C as Caller (app, script, user)
  participant K as Keycloak
  participant G as Gateway (Envoy)
  participant S as Service

  C->>K: Get a token (sign-in), or use an access token cxt_… made in the app
  K-->>C: JWT: issuer, audiences, 5 min lifetime
  C->>G: GET /gateway/billing/invoices with Authorization: Bearer <token>
  Note over G: 0. an access token is swapped for its Keycloak JWT (see Access tokens)<br/>1. signature (Keycloak's keys) and issuer<br/>2. expiry (5 s tolerance)<br/>3. the service's audience (svc-billing) in the token<br/>4. the service's rate limit
  G->>S: GET /invoices, same Authorization header
  S-->>C: The service's answer, unchanged
```

| The gateway answers | When | Body |
| --- | --- | --- |
| `200` | `GET /gateway/`: an up check for browsers and monitors, no token needed | `{"status":"ok","source":"catalyx-gateway"}` |
| `404` | No service of that name, or one still waiting for approval | `{"error":"no such service","source":"catalyx-gateway",...}` |
| `401` | No token, a malformed or forged token, a wrong issuer, or an expired token | `{"error":"Jwt is missing",...,"source":"catalyx-gateway"}` and similar |
| `429` | An access token over its own requests a minute | `{"error":"access token rate limit exceeded",...,"source":"catalyx-gateway"}`, header `Retry-After` |
| `401` | An access token that is unknown, revoked or past its end date | `{"error":"access token revoked",...,"source":"catalyx-gateway"}` (or `unknown access token`, `access token expired`) |
| `403` | A valid token without the service's audience: the caller lacks the service's role | `{"error":"RBAC: access denied",...,"source":"catalyx-gateway"}` |
| `429` | The service's rate limit is used up | `{"error":"local_rate_limited",...,"source":"catalyx-gateway"}` |
| `503`, `504` | The service is down or too slow (`timeoutSeconds`); `503` also when an access token cannot be swapped because Keycloak is unreachable | `{"error":"...","source":"catalyx-gateway"}` |

Everything else comes from the service itself and passes through unchanged. `"source":"catalyx-gateway"`
tells the gateway's own answers apart from the service's (the Catalyx API marks its own with
`"source":"catalyx-api"`).

The gateway forwards the caller's token. A service should still check it (signature, issuer, its own
audience, expiry) and its own finer permissions: the gateway decides *who may call the service*, the service
decides *what the caller may do in it*. Rust services use the same checks as the Catalyx API (`api/src/auth.rs`).

## Publish a service

First **deploy the service** in any namespace, with a Kubernetes Service that speaks plain HTTP inside the
cluster, for example `billing` in namespace `team-a` on port 8080. Then publish it in one of two ways.

### Through the Catalyx API (the usual way)

The app has no screens for this yet: they come with app deployment, where a deployed app shows under
*Deploys* (D44 and D46 removed the first ones). The requests go to the API, as in the table below.

1. A developer asks to publish: a name (`billing`), the URL inside the cluster
   (`http://billing.team-a.svc.cluster.local:8080/`), a description, requests per minute and a timeout. The
   request waits for approval and the gateway does not route it yet (`404`).
2. A Catalyx admin checks the URL and approves it (`POST .../approve`). Within a few seconds the service
   answers at `https://<app address>/gateway/billing/`.
3. The developer who asked holds the service's role and can call it at once (with a new token). Others get
   access as described below.

The owner or an admin removes the service (`DELETE`): its address answers `404` within seconds and its
Keycloak client and role are deleted, so no new token carries its audience.

Where it is kept: each service is a Keycloak client `svc-<name>` in realm `catalyx`, with the role
`invoke` and attributes `catalyx.gateway.*` (URL, limit, timeout, status, who asked and approved, when). The
API changes them with its own service account (client `catalyx-api`, secret `api-client-secret`), so
Keycloak stays the one place for access, its admin events record every change, and there is no second
copy to keep in step. The requests (a token with `catalyx-developer`; approving needs `catalyx-admin`):

| Request | Does |
| --- | --- |
| `GET /api/gateway/services` | Every service, from `values.yaml` and from the app, with status and owner |
| `POST /api/gateway/services` `{"name","url","description","requestsPerMinute","timeoutSeconds"}` | Ask to publish (`201`, status `pending`). `400` for a bad name or URL, `409` if the name is taken |
| `POST /api/gateway/services/<name>/approve` | Approve (admins) |
| `DELETE /api/gateway/services/<name>` | Remove (its owner or an admin; `409` for a service from `values.yaml`) |

Names are 2 to 40 lowercase letters, digits and `-`; `catalyx-*` is reserved. The URL must be plain
`http://<service>.<namespace>.svc.cluster.local[:port][/path]`; its path is the service's base path: with
`.../v1/`, `/gateway/billing/invoices` goes to `/v1/invoices`. Limits: up to 100000 requests a minute
(0 = no limit), timeout 1 to 300 seconds.

### From `values.yaml` (always on)

For services that are part of the platform and should not depend on an approval in the app:

1. **Create its permission in Keycloak** (realm `catalyx`, [access.md](access.md)): *Clients* → *Create
   client*, client ID `billing` (the service's audience). *Client authentication* on, every flow off: the
   client signs nobody in, it only holds the role. In the client, *Roles* → *Create role* `invoke`.
2. **Add it to `values.yaml`:**

   ```yaml
   gateway:
     services:
       - name: billing                  # https://<app address>/gateway/billing/...
         url: http://billing.team-a.svc.cluster.local:8080/   # /gateway/billing/x -> /x
         audience: billing              # "" = the name
         requestsPerMinute: 600         # 0 = no limit
         timeoutSeconds: 30
   ```

   The install refuses a name listed twice, a `catalyx-*` name or a URL that is not plain in-cluster `http://`.
3. **Roll it out** with the usual install command ([install.md](install.md)). These services are listed in
   the app as *values.yaml* and cannot be removed there.

## Give and take access

Access to a service is its `invoke` role. Whoever holds it gets the service's audience in their tokens:
Keycloak's built-in *roles* client scope adds the audience of every client the caller holds a role of. No
mapper per service is needed.

A service published from the app is the client `svc-billing`; one from `values.yaml` is the client named
in its `audience`. A Catalyx admin grants the role:

| To | Do this in Keycloak (realm `catalyx`) |
| --- | --- |
| Let a person call the service | *Users* → the user → *Role mapping* → *Assign role* → filter by clients → `svc-billing invoke`. Or assign it to a group |
| Let a program call it | Usually an access token (below), made by its owner in the app. Or in Keycloak: *Clients* → *Create client* (for example `reports-app`), *Client authentication* on, *Service accounts roles* on, every other flow off. *Service accounts roles* tab → assign `svc-billing invoke`. The machine gets tokens with the client credentials grant; *Credentials* shows and rotates its secret |
| Limit how long a token lives | The machine's client → *Advanced* → *Access Token Lifespan*. Keep it short (5 minutes is the realm default): a token cannot be taken back once issued |
| Take access away | Remove the role, or disable the machine's client, or regenerate its secret. New tokens no longer carry the audience; a token already issued works until it expires (at most its lifespan) |

Every change is recorded in Keycloak's admin events (90 days). The gateway logs every request as one JSON
line with the caller's client (`azp`) and subject (`sub`), the service, the status and the time taken:
`kubectl logs deploy/catalyx-gateway -n ai-platfom-poc`.

## Access tokens

A program (a script, a job, another team's service) calls published apps with an **access token** that a
developer makes in the app, *My work* → *APIs* → *Access tokens*:

1. Name it, pick the apps it may call, when it ends (in 7 to 365 days, 90 by default, or never: until
   revoked) and how many requests a minute it may make (typed, 600 by default, up to 100000; 0 = no limit of
   its own; 60, 300, 1200 and 6000 are suggested). A developer may pick only apps they may call themselves; a Catalyx admin may pick any.
2. The token is shown **once** (`cxt_` and 43 more characters, 256 random bits). Copy it into the
   program's secret store; *Try it in the Playground* checks it straight away.
3. The program sends it like any token: `Authorization: Bearer cxt_…`.

| | |
| --- | --- |
| How the gateway checks it | Envoy asks the API for every request (ext_authz, `catalyx-api:8082/v3/authz`). The API finds the token by its SHA-256 hash and swaps it for a Keycloak JWT of the token's own client `cred-<name>` (5 minutes, kept by the API and renewed a minute early); the usual checks then run on that JWT and the app receives it. A header that is not an access token passes unchanged, also while the API is down, so sign-in tokens never depend on it |
| What is stored | Only the hash and the first characters (`cxt_s7rit3…`, to recognise it in the list), as attributes `catalyx.credential.*` of the Keycloak client `cred-<name>`, with owner, apps, dates, last use and who revoked it and why. Nobody can show the token again; a lost token is revoked and replaced |
| Who sees it | Its owner; Catalyx admins see every token with its owner |
| Revoke | *Revoke* in the list: the next call with it gets `401 access token revoked`. Its client is disabled and the gateway also refuses the client's JWTs that are still valid |
| Revoked by itself | Past its end date (`401 access token expired`). Within 5 minutes when its owner is disabled or deleted in Keycloak, loses `invoke` of one of its apps, or, for a token an admin made, loses `catalyx-admin`; the list shows the reason |
| Delete | Only revoked or expired tokens, 5 minutes after the last JWT made for them expired (`409` before that), so the gateway refuses that JWT until it is gone |
| Requests a minute | Each token's own limit, on top of each app's: over it the gateway answers `429` `access token rate limit exceeded` with `Retry-After` (seconds). A token bucket holding a minute's requests, refilled evenly, kept by the API **per API pod** (with `api.replicas: 2`, up to twice the number). Tokens made before the limit existed have none of their own |
| Last used | Shown in the list; the API notes each use and writes it to Keycloak at most every 10 minutes |
| Cost | One call inside the cluster per request (the JWT is reused): through the ingress on the laptop, 18 ms with an access token and 18 ms with a JWT |

The same in the API (a token with `catalyx-developer`):

| Request | Does |
| --- | --- |
| `GET /api/credentials` | The caller's access tokens (an admin: all), never the token itself |
| `POST /api/credentials` `{"name","description","services":[...],"validDays","requestsPerMinute"}` | Makes one (`201`, `{"credential", "accessToken"}`). `validDays` 1 to 365, 0 = no end date, default 90. `requestsPerMinute` 1 to 100000, 0 = no limit of its own, default 600. `403` for an app the caller may not call, `409` if the name is taken |
| `POST /api/credentials/<name>/revoke` | Revokes it |
| `DELETE /api/credentials/<name>` | Deletes a revoked or expired one (`409` while it is active or too recent) |

## The sample app hello

Every install with the gateway runs **hello** (`gateway.hello`, Deployment and Service `catalyx-hello`), a small
Rust REST API from the API image, published at `https://<app address>/gateway/hello/`. Every developer may
call it: `catalyx-developer` includes the role `invoke` of its client `svc-hello`. It checks the token itself
(issuer, audience `svc-hello`, expiry), as a real service should, and answers with who called:

| Request | Answer |
| --- | --- |
| `GET /` | `{"message":"hello world","service":"hello","caller":{"client","user","subject"},"time"}` |
| `GET /hello/<name>` | `{"message":"hello, <name>","service":"hello","caller":{...}}` |
| `POST /echo` (JSON) | What it got, as `youSent`, with `caller` |

Its errors carry `"source":"catalyx-hello"`. With `networkPolicy.enabled` only gateway pods may reach it.

## Playground

*My work* → *APIs* → *Playground* calls an app through the gateway from the browser, the way a program
would: pick the app, method, path and body, and your own sign-in token or an access token. It shows the
status, the time, who answered (the gateway or the app) and the body, and the same call as a curl command
(*Copy* gives it with the whole token). When the address's certificate comes from a private CA (the K3s laptop,
or a company CA), a *CA certificate* button beside *Copy* downloads it (`https://<app address>/ca.crt`,
`ingress.caSecret`) and the command ends with `--cacert catalyx-ca.crt`. A public certificate needs
nothing: no button, no `--cacert`.

## Rate limits

`requestsPerMinute` is a token bucket for the whole service, refilled every minute, **per gateway pod**: with
`gateway.replicas: 2` a service gets up to twice the number. An access token also has a limit of its own
(see Access tokens); people's sign-in tokens share the service's.

## Keep the gateway in front

A service that is published should not also be reachable around the gateway:

- Do not give it an Ingress or Route of its own.
- Let it check the token itself (see above).
- Where the cluster enforces NetworkPolicy, allow only the gateway in, in the service's namespace:

  ```yaml
  apiVersion: networking.k8s.io/v1
  kind: NetworkPolicy
  metadata: { name: billing-from-catalyx-gateway, namespace: team-a }
  spec:
    podSelector: { matchLabels: { app: billing } }
    policyTypes: [Ingress]
    ingress:
      - from:
          - namespaceSelector: { matchLabels: { kubernetes.io/metadata.name: ai-platfom-poc } }
            podSelector: { matchLabels: { app.kubernetes.io/name: catalyx-gateway } }
  ```

## Running it

| | |
| --- | --- |
| Objects | Deployment and Service `catalyx-gateway` (port 8080), ConfigMap `catalyx-gateway-config` (Envoy's fixed part: listener, token check, error bodies); with `gateway.replicas` > 1 a PodDisruptionBudget |
| Routes | Envoy asks the API for its routes and service clusters every 3 s (REST xDS, `catalyx-api:8082`, a port only gateway pods may reach when `networkPolicy.enabled`). The API builds them from `values.yaml` and the approved services in Keycloak, which it reads every 10 s and right after each change. While the API is unreachable Envoy keeps the last routes it got |
| Exposure | Path `/gateway` of Ingress `catalyx-app`, so TLS and the address are the same as the app's |
| Health | `GET /ready` on port 8081 (readiness and liveness). Port 8081 is not in the Service |
| Metrics | `GET /stats/prometheus` on port 8081 of each pod |
| Keycloak's keys | From the in-cluster Service `catalyx-keycloak:8080`, cached 5 minutes. While Keycloak is unreachable (for example while it restarts) the gateway answers `401` and tries again 5 s after each failed fetch |
| Image | `docker.io/envoyproxy/envoy:distroless-v1.40.2` (`gateway.image`): no shell, runs as any non-root user ID, read-only root filesystem |
| Turn it off | `gateway.enabled: false`. The gateway needs `api.enabled` (the install refuses it otherwise) |
| Access tokens | Envoy's ext_authz filter runs before the JWT check and asks `catalyx-api:8082/v3/authz` (2 s timeout); if the API cannot answer, the request goes on unchanged, so only access tokens fail (`401`) |
| Tests | `tests/acceptance/gateway.sh` (needs `testUsers=true`, which publishes two test services in front of the API; it also publishes, approves, calls and removes one the way the app does, calls hello, makes, uses, limits, revokes and times an access token, and waits for the owner check to revoke tokens whose owner lost access), part of `make test` (`make test-quick` skips the waits); the e2e tests use the Playground and access tokens in the browser |

## Next

- **Limits per person**, and limits shared across gateway and API pods (Envoy's rate limit service). Access
  tokens have their own limit already (D47).
- **Instant revocation for sign-in tokens too.** Access tokens are refused at once (D44); a person's JWT still
  works until it expires (5 minutes) after their role is taken away.
- **Access requests in the app.** Today a Catalyx admin grants a service's role in Keycloak; asking for it
  and approving it could move into the app the way publishing did.
