# OpenShift (`ai-platform-poc`)

## The whole platform, in order

Each part has its own namespace and its own install command, and is upgraded alone (D64). Install them in
this order; each needs only the ones above it. What runs where, and which namespace may talk to which:
[architecture.md](architecture.md#namespaces-and-what-runs-in-them).

| # | Part | Namespace | How | Rights |
| --- | --- | --- | --- | --- |
| 1 | Catalyx Core | `ai-platform-poc` | This page: build the images, then `helm upgrade --install catalyx` with `hosts.kubeflow`, `hosts.litellm`, `hosts.grafana` (the add-ons' Keycloak clients) | Namespace admin |
| 2 | LiteLLM | `ai-platform-poc-litellm` | `addons/litellm/install.sh` ([litellm.md](litellm.md)) | Namespace admin |
| 3 | Observability | `ai-platform-poc-observability` | `helm upgrade --install observability` ([observability.md](observability.md)) | Cluster admin |
| 4 | Kubeflow, and the model-serving namespace | `kubeflow`, `oauth2-proxy`, `ai-platform-poc-models` | `addons/kubeflow/install.sh plan`, then `apply` ([kubeflow.md](kubeflow.md)) | Cluster admin |
| 5 | Workspaces | `ai-platform-poc-u-*`, `ai-platform-poc-ws-*` (made by Catalyx) | Step 1 again with `--set workspaces.enabled=true` ([below](#4-install), [workspaces.md](workspaces.md)) | Namespace admin (the cluster rights came with step 4) |
| 5b | KEDA (apps scale on requests, D89) | `openshift-keda` | `addons/keda/install.sh plan`, then `apply`; then `hosting.keda: true` in `values.yaml` and step 1 again ([hosting.md](hosting.md#runtimes-autoscalers-and-versions-the-options-weighed)) | Cluster admin |
| 6 | Models | `ai-platform-poc-models` | An `InferenceService`, then registered in LiteLLM ([kubeflow.md](kubeflow.md#12-serve-a-first-model-and-give-it-to-litellm)) | Contributor of the profile |

2, 3 and 4 can go in any order after 1. Each of our namespaces refuses incoming connections that are not
written down (D65): after each step, sign in once to what it installed, so a missing rule shows at once.

**What you need on your machine:** `git`, `oc` (with its built-in kustomize), `helm` 3.x or 4.x, `curl` and
`jq` (the acceptance tests), and `docker` only for the browser tests. Steps 3 and 4 need a cluster admin;
the others a namespace admin of their project.

**The repository**, once, then `git pull` before every install or upgrade:

```bash
git clone https://github.com/muhendis/catalyx-core.git ~/kurulum/catalyx-core
```
```bash
cd ~/kurulum/catalyx-core && git pull && git log --oneline -1
```

**Upgrade** = the same command as the install, for each part on its own; nothing else moves.
**Remove** goes the other way round (6 → 1): [litellm.md](litellm.md#remove),
[observability.md](observability.md#operations), [kubeflow.md](kubeflow.md#remove),
[install.md](install.md#uninstall). Every chart keeps its PVCs on uninstall.

## Catalyx Core on OpenShift

Installing Catalyx Core on OpenShift, step by step. Same chart, templates and `values.yaml` as every other
cluster; only the addresses and the image registry come from the install command. The chart's Ingresses become edge Routes on the
router certificate (D32). Namespace-admin is enough: no CRDs, no cluster objects, no fixed UIDs. The general
install guide is [install.md](install.md).

The API and web images are built **inside OpenShift** from the repository's Dockerfiles
(`core/scripts/build-openshift.sh`, D35). Keycloak and PostgreSQL use their official public images.

### 1. Log in

```bash
export KUBECONFIG=~/.kube/config                 # the file oc login writes
oc login --web --server=https://api.<cluster>:6443
export CATALYX_NAMESPACE=ai-platform-poc       # the platform's namespace: every other name follows it (D69)
oc project $CATALYX_NAMESPACE                  # or, if it does not exist yet: oc new-project $CATALYX_NAMESPACE
APPS=$(oc get ingresses.config cluster -o jsonpath='{.spec.domain}')   # the apps domain
```

`CATALYX_NAMESPACE` is the one name you choose; every script and test reads it and none has a default. The
add-ons go into `$CATALYX_NAMESPACE-litellm`, `$CATALYX_NAMESPACE-observability` and
`$CATALYX_NAMESPACE-models`, and their charts refuse any other namespace.

### 2. Build the API and web images on OpenShift

```bash
core/scripts/build-openshift.sh
```

It does inside OpenShift what `core/scripts/build.sh` does with Docker and a registry:

| Step | How |
| --- | --- |
| Checks | Stops if `KUBECONFIG` is not an OpenShift cluster, if you may not create builds in the namespace, or if `core/api/` or `core/web/` has uncommitted changes |
| Build objects | Creates or updates, per image, an ImageStream and a BuildConfig `catalyx-api` / `catalyx-web` (Docker strategy, binary source) |
| Source | `git archive` of the committed `core/api/` and `core/web/` folders is uploaded, so each image matches a commit exactly |
| Build | OpenShift builds the image with the repository's Dockerfile and the same build args (`APP_VERSION`, `GIT_COMMIT`); the log streams to your terminal |
| Result | The image goes to OpenShift's internal registry, tagged `latest` and with the commit: `image-registry.openshift-image-registry.svc:5000/ai-platform-poc/catalyx-api:<commit>`. `values.yaml` gets `catalyx-api:<commit>`, the same line `core/scripts/build.sh` writes |

Then commit `values.yaml`. Pods in the same namespace pull from the internal registry without a pull secret.
The script prints the registry to give the install command.

Settings, as environment variables: `CATALYX_NAMESPACE` (required, step 1), `BUILD_MEMORY` (memory limit of a
build pod, default `4Gi`, the Rust build needs it), `BUILD_TIMEOUT` (seconds per build, default 3600).

What the cluster must allow (usual defaults; ask the cluster admins if a check fails):

- Docker-strategy builds for project users (the `system:build-strategy-docker` cluster role).
- Builds that pull the base images from `docker.io` and `gcr.io` (`rust`, `node`, `nginx-unprivileged`,
  `distroless`). Without internet access, point the `FROM` lines at a mirror.
- Pods that pull the public images of Keycloak (`quay.io`), PostgreSQL and Envoy (`docker.io`), or their
  mirror in `keycloak.image`, `postgres.image`, `gateway.image`. The sample app hello runs the API image.
- A build pod with 4 GiB of memory within the namespace quota, or a smaller `BUILD_MEMORY`.

See the builds: `oc get builds`, `oc logs -f build/<name>`, `oc get istag`.

### 3. The router's CA (once per namespace)

The router's certificate is signed by a CA that machines do not trust by default (the ingress operator's own
CA, or a company CA). Put that CA in Secret `catalyx-ingress-tls`, key `ca.crt`: the app then offers it at
`/ca.crt` beside the Playground's curl (`ingress.caSecret`, D45), and the tests use it to reach the addresses.

```bash
oc -n openshift-config-managed get configmap default-ingress-cert -o jsonpath='{.data.ca-bundle\.crt}' > ~/router-ca.crt
curl --cacert ~/router-ca.crt -s https://id-ai-platform-poc.$APPS/ -o /dev/null -w '%{http_code}\n'   # a code, not curl: (60)
oc -n $CATALYX_NAMESPACE create secret generic catalyx-ingress-tls --from-file=ca.crt=$HOME/router-ca.crt
```

`default-ingress-cert` holds the CA of the router's default certificate; every signed-in user may read it.
If the curl still fails with `(60)`, the certificate comes from a company chain the bundle lacks: ask the
cluster admins for the company root CA and put that file in the Secret instead
(`openssl s_client -connect id-ai-platform-poc.$APPS:443 -showcerts </dev/null | grep -E "s:|i:"` shows who
signed it). The Secret holds only a public CA certificate. When the CA changes, replace the Secret and run
`oc -n $CATALYX_NAMESPACE rollout restart deploy/catalyx-web`.

### 4. Install

```bash
helm upgrade --install catalyx core/chart -n $CATALYX_NAMESPACE \
  --set hosts.app=catalyx-ai-platform-poc.$APPS \
  --set hosts.identity=id-ai-platform-poc.$APPS \
  --set hosts.kubeflow=kubeflow-ai-platform-poc.$APPS \
  --set hosts.notebooks=notebooks-ai-platform-poc.$APPS \
  --set hosts.litellm=litellm-ai-platform-poc.$APPS \
  --set hosts.grafana=grafana-ai-platform-poc.$APPS \
  --set imageRegistry=image-registry.openshift-image-registry.svc:5000/$CATALYX_NAMESPACE \
  --set testUsers=true \
  --wait --timeout 15m
```

`hosts.kubeflow`, `hosts.litellm` and `hosts.grafana` make Keycloak clients for Kubeflow, LiteLLM and
Grafana (sign-in with the Catalyx accounts); leave out those not installed. `hosts.notebooks` is where
notebooks open (D73), signed in by Kubeflow's client; it goes with `hosts.kubeflow`. LiteLLM:
[litellm.md](litellm.md). Metrics, logs and Grafana (cluster admin): [observability.md](observability.md).

**Workspaces** (notebooks from Catalyx, D57): after Kubeflow is installed ([kubeflow.md](kubeflow.md); its
apply also installs the rights and admission policies the workspaces need), add
`--set workspaces.enabled=true` to the command above for a first trial. The chart then adds the
reconciler `catalyx-workspaces`, the ServiceAccounts `catalyx-api` and `catalyx-workspaces`, and a hook Job
that makes the database `catalyx`. Once it is accepted on the cluster, the switch moves into
`values.yaml`, like every other setting. Check it with `core/tests/acceptance/workspaces.sh`.

`imageRegistry` is OpenShift's internal registry and this project. `testUsers=true` only on a test project (the
automated tests need it). Without built images, replace the `imageRegistry` line with
`--set api.enabled=false --set web.enabled=false` to install only Keycloak and PostgreSQL.

### 5. Check

```bash
helm test catalyx -n $CATALYX_NAMESPACE
core/tests/acceptance/identity.sh        # trusts the CA of step 3 (or CA_CERT=<file>)
core/tests/acceptance/api.sh             # every 401 must come from the API
core/tests/acceptance/gateway.sh         # the gateway, hello, access tokens (waits up to 5 min for the owner check)
core/tests/e2e/run.sh                    # browser tests
oc get routes                       # one edge Route per Ingress path, http redirected
oc get pod -o custom-columns=NAME:.metadata.name,SCC:.metadata.annotations.openshift\.io/scc   # restricted-v2
```

The NetworkPolicies (D65): `oc get networkpolicy` lists `catalyx-default-deny` and one per component.
Sign in once to Catalyx, and, if installed, to LiteLLM's `/ui`, Kubeflow and Grafana: each signs in through
Keycloak's port 8080, which is open to every namespace. A pod that stays not ready after an upgrade, or a
sign-in that hangs, points at a missing rule: `oc describe networkpolicy` and the contracts table in
[architecture.md](architecture.md#contracts-between-namespaces).

## Upgrading an install from before 2026-12-17

What changes for a platform installed before 2026-12-17. Nothing is deleted without being asked.

1. **NetworkPolicies (D65).** The next `helm upgrade` of Catalyx, `addons/litellm/install.sh` and the
   observability chart adds `catalyx-default-deny` and the rules beside it in their namespaces. Then the
   checks of step 5 above, and a model call through LiteLLM.
2. **Models move to `ai-platform-poc-models` (D64).** `addons/kubeflow/install.sh plan`, then `apply`: it
   makes the new namespace, lists the old profile `ai-platform-poc-kubeflow` with what is still in it,
   and deletes it only when you type its name. Move the models first:
   [kubeflow.md](kubeflow.md#move-from-ai-platform-poc-kubeflow-installs-before-d64).
3. `workspaces.adopt` no longer exists: an install command or values file that sets it is refused by the
   schema; leave it out.
4. **The repository's folders changed (D66).** After `git pull` the commands use the new paths:
   `core/chart`, `core/scripts/build-openshift.sh`, `addons/litellm/install.sh`,
   `addons/observability/chart`, `addons/kubeflow/install.sh`. A clone that ran Kubeflow's install keeps
   the old untracked `platform/` folder (the fetched manifests and `cluster.env`); move the manifests so
   they are not fetched again, then remove what is left:

   ```bash
   mv platform/upstream addons/kubeflow/upstream
   ```
   ```bash
   rm -r platform
   ```

## One values.yaml for every cluster

`values.yaml` holds only the image names and the commit (`catalyx-api:<commit>`), never a registry, so the same
file serves every cluster; each install names its own registry with `--set imageRegistry` (D36). Today each
cluster builds the commit into its own internal registry.

When there are several clusters (test, then prod), use one registry that every cluster can reach (the company
registry, D11), so prod runs exactly the image that was tested: build once with
`REGISTRY=<registry>/<path> core/scripts/build.sh`, add a pull secret to `imagePullSecrets`, and install every
cluster with `--set imageRegistry=<registry>/<path>`.
