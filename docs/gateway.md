# API gateway

Catalyx publishes services through one gateway: **Envoy**, running in the Catalyx namespace as part of the
chart. A published service is reached at

```
https://<app address>/gateway/<service>/...
```

and every request is checked there before it reaches the service. The gateway is only namespaced objects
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

  C->>K: Get a token (sign-in, or client credentials for a machine)
  K-->>C: Access token: issuer, audiences, 5 min lifetime
  C->>G: GET /gateway/billing/invoices with Authorization: Bearer <token>
  Note over G: 1. signature (Keycloak's keys) and issuer<br/>2. expiry (5 s tolerance)<br/>3. audience "billing" in the token<br/>4. the service's rate limit
  G->>S: GET /invoices, same Authorization header
  S-->>C: The service's answer, unchanged
```

| The gateway answers | When | Body |
| --- | --- | --- |
| `200` | `GET /gateway/`: an up check for browsers and monitors, no token needed | `{"status":"ok","source":"catalyx-gateway"}` |
| `404` | No service of that name | `{"error":"no such service","source":"catalyx-gateway",...}` |
| `401` | No token, a malformed or forged token, a wrong issuer, or an expired token | `{"error":"Jwt is missing",...,"source":"catalyx-gateway"}` and similar |
| `403` | A valid token without the service's audience: the caller lacks the service's role | `{"error":"Audiences in Jwt are not allowed",...,"source":"catalyx-gateway"}` |
| `429` | The service's rate limit is used up | `{"error":"local_rate_limited",...,"source":"catalyx-gateway"}` |
| `503`, `504` | The service is down or too slow (`timeoutSeconds`) | `{"error":"...","source":"catalyx-gateway"}` |

Everything else comes from the service itself and passes through unchanged. `"source":"catalyx-gateway"`
tells the gateway's own answers apart from the service's (the Catalyx API marks its own with
`"source":"catalyx-api"`).

The gateway forwards the caller's token. A service should still check it (signature, issuer, its own
audience, expiry) and its own finer permissions: the gateway decides *who may call the service*, the service
decides *what the caller may do in it*. Rust services use the same checks as the Catalyx API (`api/src/auth.rs`).

## Publish a service

Today a service is published in Git, by whoever can change `values.yaml`. Publishing from the developer
panel comes next (see the end of this page).

1. **Deploy the service** in any namespace, with a Kubernetes Service that speaks plain HTTP inside the
   cluster, for example `billing` in namespace `team-a` on port 8080.
2. **Create its permission in Keycloak** (realm `catalyx`, [access.md](access.md)):
   - *Clients* → *Create client*, client ID `billing` (the service's audience). *Client authentication* on,
     every flow off: the client signs nobody in, it only holds the role.
   - In the client, *Roles* → *Create role* `invoke`.
3. **Add it to `values.yaml`:**

   ```yaml
   gateway:
     services:
       - name: billing                  # https://<app address>/gateway/billing/...
         url: http://billing.team-a.svc.cluster.local:8080/   # /gateway/billing/x -> /x
         audience: billing              # "" = the name
         requestsPerMinute: 600         # 0 = no limit
         timeoutSeconds: 30
   ```

   The URL's path is the service's base path: with `url: http://billing.team-a.svc.cluster.local:8080/v1/`,
   `/gateway/billing/invoices` goes to `/v1/invoices`. Names are lowercase letters, digits and `-`;
   `catalyx-*` is reserved. The install refuses a name listed twice or a URL that is not plain in-cluster
   `http://`.
4. **Roll it out** with the usual install command ([install.md](install.md)). The gateway restarts with the new
   configuration (its pod carries a checksum of it).

## Give and take access

Access to a service is its `invoke` role. Whoever holds it gets the service's audience in their tokens:
Keycloak's built-in *roles* client scope adds the audience of every client the caller holds a role of. No
mapper per service is needed.

| To | Do this in Keycloak (realm `catalyx`) |
| --- | --- |
| Let a person call the service | *Users* → the user → *Role mapping* → *Assign role* → filter by clients → `billing invoke`. Or assign it to a group |
| Let a machine call it | *Clients* → *Create client* (for example `reports-app`), *Client authentication* on, *Service accounts roles* on, every other flow off. *Service accounts roles* tab → assign `billing invoke`. The machine gets tokens with the client credentials grant; *Credentials* shows and rotates its secret |
| Limit how long a token lives | The machine's client → *Advanced* → *Access Token Lifespan*. Keep it short (5 minutes is the realm default): a token cannot be taken back once issued |
| Take access away | Remove the role, or disable the machine's client, or regenerate its secret. New tokens no longer carry the audience; a token already issued works until it expires (at most its lifespan) |

Every change is recorded in Keycloak's admin events (90 days). The gateway logs every request as one JSON
line with the caller's client (`azp`) and subject (`sub`), the service, the status and the time taken:
`kubectl logs deploy/catalyx-gateway -n ai-platfom-poc`.

## Rate limits

`requestsPerMinute` is a token bucket for the whole service, refilled every minute, **per gateway pod**: with
`gateway.replicas: 2` a service gets up to twice the number. Limits per caller come with publishing from the
panel.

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
| Objects | Deployment and Service `catalyx-gateway` (port 8080), ConfigMap `catalyx-gateway-config` (the Envoy configuration, rendered from `values.yaml`); with `gateway.replicas` > 1 a PodDisruptionBudget |
| Exposure | Path `/gateway` of Ingress `catalyx-app`, so TLS and the address are the same as the app's |
| Health | `GET /ready` on port 8081 (readiness and liveness). Port 8081 is not in the Service |
| Metrics | `GET /stats/prometheus` on port 8081 of each pod |
| Keycloak's keys | From the in-cluster Service `catalyx-keycloak:8080`, cached 5 minutes. While Keycloak is unreachable (for example while it restarts) the gateway answers `401` and tries again 5 s after each failed fetch |
| Image | `docker.io/envoyproxy/envoy:distroless-v1.40.2` (`gateway.image`): no shell, runs as any non-root user ID, read-only root filesystem |
| Turn it off | `gateway.enabled: false` |
| Tests | `tests/acceptance/gateway.sh` (needs `testUsers=true`, which publishes two test services in front of the API), part of `make test` |

## Next

- **Publish from the developer panel.** The Rust API keeps the services, their callers and limits in
  PostgreSQL and writes the gateway configuration and the Keycloak clients itself; an admin approves.
- **Limits per caller**, and a shared limit across gateway pods (Envoy's rate limit service).
- **Instant revocation.** The API serves the configuration to Envoy live (xDS), so a revoked caller is refused
  within seconds instead of when its token expires.
