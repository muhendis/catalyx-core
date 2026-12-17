# Diagrams

The Catalyx AI platform in pictures: the parts and how they connect, then each flow on its own. The words
behind each picture are in [architecture.md](architecture.md), [gateway.md](gateway.md),
[litellm.md](litellm.md) and [kubeflow.md](kubeflow.md); the reasons in [decisions.md](decisions.md).

| Pictures | About |
| --- | --- |
| 1-8 | Catalyx Core: parts, sign-in, calls through the API gateway, access tokens, publishing, builds |
| 9-10 | The AI platform: the three parts, one sign-in, the Keycloak clients the Catalyx chart keeps |
| 11-12 | LiteLLM: admin sign-in, a program calling a model |
| 13-15 | Kubeflow: sign-in, where a request is refused, starting a notebook |
| 16-18 | Installing on OpenShift, Kubeflow's install script, a model from KServe through LiteLLM |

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
| With `networkPolicy.enabled` (D65) | Nothing comes in unless listed: the public port 8080 and health ports from anywhere; only Keycloak, the backup (and with workspaces the API and the reconciler) reach PostgreSQL; only gateway pods reach the API's port 8082 and hello |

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
  commit["A commit in Git"] --> laptop["Laptop: core/scripts/build.sh<br/>Docker → localhost:5000"]
  commit --> ocp["OpenShift: core/scripts/build-openshift.sh<br/>BuildConfig → internal registry"]
  laptop --> tag["values.yaml: catalyx-api and catalyx-web<br/>tagged with the commit"]
  ocp --> tag
  tag --> helm["helm upgrade --install<br/>the same chart and values.yaml<br/>+ addresses and imageRegistry"]
  helm --> test["helm test, then the acceptance<br/>and browser tests"]
```

Envoy, Keycloak and PostgreSQL use their official public images; hello runs in the API image.

---

**The AI platform.** LiteLLM and Kubeflow run next to Catalyx Core and sign in with the same Keycloak. The words behind these
pictures are in [architecture.md](architecture.md#the-ai-platform), [litellm.md](litellm.md) and
[kubeflow.md](kubeflow.md).

## 9. Three parts, one sign-in

```mermaid
flowchart TB
  person([Person in a browser])
  program([Program])

  subgraph ocp["OpenShift cluster · router *.apps-domain, edge TLS"]
    subgraph core["ai-platform-poc · Catalyx Core"]
      cat["Catalyx app and API<br/>catalyx-…"]
      gw["API gateway (Envoy)<br/>/gateway/…"]
      kc["Keycloak · realm catalyx<br/>id-…"]
    end
    subgraph llm["ai-platform-poc-litellm"]
      litellm["LiteLLM<br/>litellm-… /v1, /ui"]
    end
    subgraph kfns["oauth2-proxy + kubeflow"]
      kf["oauth2-proxy → kubeflow-ingressgateway<br/>kubeflow-… dashboard, notebooks, Pipelines"]
    end
    subgraph prof["Workspaces ai-platform-poc-u-*, -ws-*"]
      ws["Notebooks and pipeline runs"]
    end
    subgraph models["ai-platform-poc-models"]
      mdl["Models (KServe), called by LiteLLM only"]
    end
    subgraph plat["The cluster's own: not changed"]
      istio["Istio 1.19 · cert-manager · router"]
    end
  end

  person --> cat
  person --> kf
  person -- "Catalyx admins only" --> litellm
  program -- "access token (client credentials)" --> gw
  program -- "LiteLLM key" --> litellm
  kf --> ws
  cat -. "client catalyx-web" .-> kc
  litellm -. "client litellm" .-> kc
  kf -. "client kubeflow" .-> kc
  istio -. "proxies, certificates" .-> kfns
```

| Point | Why |
| --- | --- |
| One account, one place to grant access | Every app is a client of realm `catalyx`; Catalyx admins manage users and groups in its console (D34, D53) |
| Each part in its own namespace | Each part's permissions stay apart; Catalyx and LiteLLM need only namespace-admin rights (D50) |
| Programs never use a person's password | REST services: a Catalyx access token. Models: a LiteLLM key |
| Kubeflow changes nothing shared | Its own Istio gateway and policies in `kubeflow`; nothing in `istio-system` (D54) |

## 10. The Catalyx chart keeps the clients of LiteLLM and Kubeflow

```mermaid
sequenceDiagram
  autonumber
  participant O as Operator
  participant H as Helm (core/chart)
  participant J as Job catalyx-keycloak-admin
  participant K as Keycloak (realm catalyx)

  O->>H: helm upgrade --install catalyx ... --set hosts.kubeflow=kubeflow-… --set hosts.litellm=litellm-…
  H->>J: After install or upgrade: run the admin Job
  J->>K: Permanent admin catalyx-kc-admin, temporary admin removed
  alt hosts.kubeflow set
    J->>K: Create or update client kubeflow: confidential, redirect https://kubeflow-…/oauth2/callback, groups claim, secret kubeflow-client-secret
  else empty
    J->>K: Delete client kubeflow if it exists
  end
  alt hosts.litellm set
    J->>K: Create or update client litellm: redirect https://litellm-…/sso/callback, groups claim, secret litellm-client-secret
  else empty
    J->>K: Delete client litellm if it exists
  end
  Note over J,K: Every change is a Keycloak admin event, kept 90 days
```

The realm file is imported only into a new Keycloak, and these clients' addresses differ per cluster: that
is why the Job keeps them, on every upgrade (D53).

## 11. A Catalyx admin signs in to LiteLLM's admin UI

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant L as LiteLLM (litellm-… /ui)
  participant K as Keycloak (public id-… address)
  participant KS as Keycloak Service (in the cluster)

  B->>L: /ui, Login with SSO
  L-->>B: Redirect to Keycloak, client litellm
  B->>K: Sign in with the Catalyx account
  K-->>B: Redirect to /sso/callback with a code
  B->>L: /sso/callback?code=…
  L->>KS: Exchange the code (client secret), read the user info
  KS-->>L: sub, email, groups
  alt groups has catalyx-admins
    L-->>B: Signed in as proxy_admin
  else not in the group
    L-->>B: 403 not in the restricted SSO group, no user created
  end
```

`admin` with the `ui-password` of `catalyx-litellm-secrets` is the break-glass sign-in.

## 12. A program calls a model through LiteLLM

```mermaid
sequenceDiagram
  autonumber
  participant A as LiteLLM admin
  participant P as Program
  participant L as LiteLLM (/v1)
  participant D as LiteLLM PostgreSQL
  participant M as Model endpoint

  A->>L: /model/new (name, api_base, provider key), once per model
  L->>D: Model kept, no redeploy
  A->>L: /key/generate (models, rpm_limit, budget, alias)
  L-->>A: sk-… key, shown once
  A-->>P: The key, kept as the program's secret
  P->>L: POST /v1/chat/completions, Bearer sk-…, model llama-3-8b
  L->>D: Key valid, model allowed, within limits and budget?
  alt refused
    L-->>P: 401 unknown key, or 429 over a limit
  else allowed
    L->>M: OpenAI-compatible call
    M-->>L: Answer (streamed)
    L-->>P: Answer
    L->>D: Tokens and spend logged against the key
  end
```

Models served by KServe in Kubeflow are added the same way (picture 18).

## 13. Signing in to Kubeflow

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant R as Router (kubeflow-…)
  participant O as oauth2-proxy
  participant K as Keycloak (public id-…)
  participant KS as Keycloak Service
  participant G as kubeflow-ingressgateway (Istio)
  participant D as Kubeflow dashboard

  B->>R: GET https://kubeflow-…/
  R->>O: Edge TLS ends, plain HTTP on
  O-->>B: No session: page with Sign in with Catalyx
  B->>K: Authorization Code + PKCE, client kubeflow
  K-->>B: Redirect to /oauth2/callback with a code
  B->>O: /oauth2/callback?code=…
  O->>KS: Redeem the code (client secret), check the ID token with Keycloak's keys
  O-->>B: Cookie oauth2_proxy_kubeflow (10 hours), redirect to /
  B->>O: GET / with the cookie
  O->>G: GET / + Authorization: Bearer ID token
  Note over G: RequestAuthentication: signature (keys from Keycloak's Service),<br/>issuer id-…, audience kubeflow, not expired<br/>email → kubeflow-userid, groups → kubeflow-groups
  G->>D: GET / + kubeflow-userid
  D-->>B: The dashboard with the person's profiles
  Note over O: Every 4 minutes the token is refreshed (Keycloak tokens live 5)
```

## 14. Where Kubeflow refuses a request

```mermaid
flowchart TD
  r["Request to https://kubeflow-…/…"] --> s{"oauth2-proxy:<br/>a valid session?"}
  s -- "no, a page" --> login["Sign-in page → Keycloak"]
  s -- "no, /api/ /apis/ /ml_metadata" --> e401["401"]
  s -- "yes" --> np{"NetworkPolicy:<br/>from oauth2-proxy?"}
  np -- "no (any other pod)" --> drop["Connection refused"]
  np -- "yes" --> jwt{"Istio on kubeflow-ingressgateway:<br/>Keycloak ID token, aud kubeflow?"}
  jwt -- "invalid" --> e401b["401"]
  jwt -- "none" --> e403a["403 RBAC: access denied"]
  jwt -- "valid" --> route{"Path"}
  route -- "/, /jupyter/, /pipeline, /kserve-endpoints/" --> app{"The app: request from<br/>kubeflow-ingressgateway?"}
  app -- "no" --> e403b["403"]
  app -- "yes" --> ok1["Dashboard, notebooks page,<br/>Pipelines UI, models page"]
  route -- "/notebook/ns/name/" --> prof{"Profile policy:<br/>owner or contributor?"}
  prof -- "no" --> e403c["403"]
  prof -- "yes" --> ok2["The notebook"]
```

## 15. A person starts a notebook

```mermaid
sequenceDiagram
  autonumber
  participant U as Person (member of the workspace)
  participant W as Notebooks page (jupyter-web-app)
  participant API as Kubernetes API
  participant C as Notebook controller
  participant P as Workspace ai-platform-poc-ws-team

  U->>W: New notebook: name, image (JupyterLab or VS Code), CPU, memory, GPU, disk
  W->>API: SubjectAccessReview: may this email create notebooks in the profile?
  API-->>W: Yes (RoleBinding made by the profile controller)
  W->>API: Create Notebook and its PVC in ai-platform-poc-ws-team
  C->>API: Watch Notebook
  C->>P: StatefulSet, Service, VirtualService /notebook/ai-platform-poc-ws-team/name/
  Note over P: Pod with Istio's proxy, istio-cni network,<br/>nonroot-v2 (image user 1000), PVC on the default StorageClass
  U->>P: Connect: oauth2-proxy → kubeflow-ingressgateway → the notebook (picture 14)
  Note over P: Runs until stopped (no idle culling), the disk stays after a stop
```

## 16. Installing on OpenShift, in order

```mermaid
flowchart TD
  s0["0. git clone catalyx-core"] --> s1["1. oc login, KUBECONFIG, APPS = apps domain"]
  s1 --> s2["2. Projects ai-platform-poc and ai-platform-poc-litellm"]
  s2 --> s3["3. Images: core/scripts/build-openshift.sh<br/>(BuildConfig → internal registry, tag = commit)"]
  s3 --> s4["4. helm upgrade --install catalyx<br/>hosts app, identity, kubeflow, litellm + imageRegistry<br/>→ helm test"]
  s4 --> s5["5. addons/litellm/install.sh litellm-… id-…<br/>→ helm test"]
  s4 --> s6["6. addons/kubeflow/preflight.sh<br/>read-only, 0 BLOCK"]
  s6 --> s7a["7a. addons/kubeflow/install.sh plan<br/>read-only"]
  s7a --> s7b["7b. addons/kubeflow/install.sh apply<br/>pasted alone, yes typed by hand, 10-30 min"]
  s7b --> s7c["7c. Example model: oc apply -f<br/>addons/kubeflow/examples/sklearn-iris.yaml"]
  s5 --> s8["8. Browser: Catalyx, LiteLLM /ui, Kubeflow<br/>all with the Catalyx account"]
  s7c --> s8
```

| Step | Rights | Changes |
| --- | --- | --- |
| 2-5 | Namespace admin of the two projects | Only those projects (and the Keycloak clients in realm `catalyx`) |
| 6, 7a | Read | Nothing |
| 7b | Cluster admin | Kubeflow's CRDs, cluster roles, 9 webhooks, namespaces `kubeflow`, `oauth2-proxy`, `ai-platform-poc-models` |
| 7c | Contributor of the profile | One model in `ai-platform-poc-models` |

## 17. Kubeflow's install script

```mermaid
flowchart TD
  start["addons/kubeflow/install.sh plan|apply host identity owner"] --> fetch["Upstream manifests v1.10.2<br/>→ addons/kubeflow/upstream (git, exact tag)"]
  fetch --> env["cluster.env: KUBEFLOW_HOST, IDENTITY_HOST"]
  env --> build["kustomize addons/kubeflow/overlay<br/>→ addons/kubeflow/rendered.yaml (304 objects)"]
  build --> checks{"Cluster admin? istiod? cert-manager?<br/>Catalyx Secret has kubeflow-client-secret?<br/>Pipelines Secrets without Kubeflow's public defaults?"}
  checks -- "no" --> stop1["Stop: says what is missing"]
  checks -- "yes" --> list["List objects per kind and namespace<br/>Cluster-wide objects that exist and are not ours<br/>(KServe's shared two: SHARED, used as they are)<br/>Ours that this version no longer has: REMOVE"]
  list --> plan{"plan?"}
  plan -- "yes" --> done1["Stop: nothing changed"]
  plan -- "apply" --> exists{"Any cluster-wide object<br/>that is not ours?"}
  exists -- "yes" --> stop2["Stop: find its owner first"]
  exists -- "no" --> yes{"Typed yes?"}
  yes -- "no" --> stop3["Stop: nothing changed"]
  yes -- "yes" --> a1["Namespaces and CRDs (without the shared ones),<br/>wait until Established"]
  a1 --> a2["Secrets, each value kept if it exists, else random:<br/>catalyx-kubeflow-oidc (client secret from Catalyx, cookie)<br/>mysql-secret, mlpipeline-minio-artifact"]
  a2 --> a3["Everything else, server-side apply<br/>up to 30 tries 20 s apart"]
  a3 -- "a field another owner manages" --> stop4["Stop: names each object and owner<br/>(dry run per object); nothing overwritten"]
  a3 --> a3b["Delete the REMOVE objects;<br/>restart Pipelines pods if credentials are new"]
  a3b --> a4["Wait for the Deployments"]
  a4 --> a5["Profile ai-platform-poc-models (owner email)<br/>+ models-namespace.yaml: istio-cni, nonroot-v2,<br/>serving-only quota, catalyx-models-from-litellm"]
  a5 --> ready["Ready: open https://kubeflow-…"]
```

Running `apply` again after a fix picks up where it stopped: server-side apply changes only what differs.

## 18. A model from KServe through LiteLLM

KServe in Standard mode (D56): a model is a Deployment and a Service in the profile, with no address of its
own; only LiteLLM may reach it.

```mermaid
sequenceDiagram
  autonumber
  participant U as Contributor of the profile
  participant KS as KServe (kubeflow)
  participant M as Model pods (ai-platform-poc-models)
  participant A as LiteLLM admin
  participant L as LiteLLM (ai-platform-poc-litellm)
  participant P as Program

  U->>KS: InferenceService (KServe Endpoints page or oc apply): format, storageUri, GPU
  KS->>M: Deployment, Service name-predictor, autoscaler (no Ingress, no Knative)
  Note over M: storage initializer downloads the model, then the server starts
  A->>L: /model/new, api_base http://name-predictor.ai-platform-poc-models.svc.cluster.local/openai/v1
  P->>L: /v1/chat/completions with its LiteLLM key
  L->>M: OpenAI-compatible call inside the cluster
  Note over M: NetworkPolicy catalyx-models-from-litellm:<br/>only pods of ai-platform-poc-litellm connect
  M-->>L: Answer
  L-->>P: Answer, spend logged against the key
```

Later, Catalyx does the first and fourth steps from its own screens, behind `catalyx-model-host`.
