# OpenShift (`ai-platform-poc`)

Installing Catalyx Core on OpenShift, step by step. Same chart, templates and `values.yaml` as every other
cluster; only the addresses and the image registry come from the install command. The chart's Ingresses become edge Routes on the
router certificate (D32). Namespace-admin is enough: no CRDs, no cluster objects, no fixed UIDs. The general
install guide is [install.md](install.md).

The API and web images are built **inside OpenShift** from the same Dockerfiles as on the laptop
(`scripts/build-openshift.sh`, D35). Keycloak and PostgreSQL use their official public images.

## 1. Log in

```bash
export KUBECONFIG=~/.kube/openshift
oc login --web --server=https://api.<cluster>:6443
oc project ai-platform-poc
APPS=$(oc get ingresses.config cluster -o jsonpath='{.spec.domain}')   # the apps domain
```

A separate kubeconfig keeps OpenShift and the laptop's K3s apart.

## 2. Build the API and web images on OpenShift

```bash
scripts/build-openshift.sh
```

It does on OpenShift what `scripts/build.sh` does on the laptop:

| Step | How |
| --- | --- |
| Checks | Stops if `KUBECONFIG` is not an OpenShift cluster, if you may not create builds in the namespace, or if `api/` or `web/` has uncommitted changes |
| Build objects | Creates or updates, per image, an ImageStream and a BuildConfig `catalyx-api` / `catalyx-web` (Docker strategy, binary source) |
| Source | `git archive` of the committed `api/` and `web/` folders is uploaded, so each image matches a commit exactly |
| Build | OpenShift builds the image with the repository's Dockerfile and the same build args (`APP_VERSION`, `GIT_COMMIT`); the log streams to your terminal |
| Result | The image goes to OpenShift's internal registry, tagged `latest` and with the commit: `image-registry.openshift-image-registry.svc:5000/ai-platform-poc/catalyx-api:<commit>`. `values.yaml` gets `catalyx-api:<commit>`, the same line the laptop's build writes |

Then commit `values.yaml`. Pods in the same namespace pull from the internal registry without a pull secret.
The script prints the registry to give the install command.

Settings, as environment variables: `NAMESPACE` (default `ai-platform-poc`), `BUILD_MEMORY` (memory limit of a
build pod, default `4Gi`, the Rust build needs it), `BUILD_TIMEOUT` (seconds per build, default 3600).

What the cluster must allow (usual defaults; ask the cluster admins if a check fails):

- Docker-strategy builds for project users (the `system:build-strategy-docker` cluster role).
- Builds that pull the base images from `docker.io` and `gcr.io` (`rust`, `node`, `nginx-unprivileged`,
  `distroless`). Without internet access, point the `FROM` lines at a mirror.
- Pods that pull the public images of Keycloak (`quay.io`), PostgreSQL and Envoy (`docker.io`), or their
  mirror in `keycloak.image`, `postgres.image`, `gateway.image`. The sample app hello runs the API image.
- A build pod with 4 GiB of memory within the namespace quota, or a smaller `BUILD_MEMORY`.

See the builds: `oc get builds`, `oc logs -f build/<name>`, `oc get istag`.

## 3. Install

```bash
helm upgrade --install catalyx charts/catalyx -n ai-platform-poc \
  --set hosts.app=catalyx-ai-platform-poc.$APPS \
  --set hosts.identity=id-ai-platform-poc.$APPS \
  --set hosts.kubeflow=kubeflow-ai-platform-poc.$APPS \
  --set hosts.litellm=litellm-ai-platform-poc.$APPS \
  --set hosts.grafana=grafana-ai-platform-poc.$APPS \
  --set imageRegistry=image-registry.openshift-image-registry.svc:5000/ai-platform-poc \
  --set testUsers=true \
  --wait --timeout 15m
```

`hosts.kubeflow`, `hosts.litellm` and `hosts.grafana` make Keycloak clients for Kubeflow, LiteLLM and
Grafana (sign-in with the Catalyx accounts); leave out those not installed. LiteLLM:
[litellm.md](litellm.md). Metrics, logs and Grafana (cluster admin): [observability.md](observability.md).

**Workspaces** (notebooks from Catalyx, D57): after Kubeflow is installed ([kubeflow.md](kubeflow.md); its
apply also installs the rights and admission policies the workspaces need), add
`--set workspaces.enabled=true` to the command above for a first trial. The chart then adds the
reconciler `catalyx-workspaces`, the ServiceAccounts `catalyx-api` and `catalyx-workspaces`, and a hook Job
that makes the database `catalyx`. Once it is accepted on the cluster, the switch moves into
`values.yaml`, like every other setting. Check it with `tests/acceptance/workspaces.sh`.

`imageRegistry` is OpenShift's internal registry and this project. `testUsers=true` only on a test project (the
automated tests need it). Without built images, replace the `imageRegistry` line with
`--set api.enabled=false --set web.enabled=false` to install only Keycloak and PostgreSQL.

## 4. Check

```bash
helm test catalyx -n ai-platform-poc
tests/acceptance/identity.sh        # CA_CERT=<file> if the router certificate is not publicly trusted
tests/acceptance/api.sh             # every 401 must come from the API
tests/acceptance/gateway.sh         # the gateway, hello, access tokens (waits up to 5 min for the owner check)
tests/e2e/run.sh                    # browser tests
oc get routes                       # one edge Route per Ingress path, http redirected
oc get pod -o custom-columns=NAME:.metadata.name,SCC:.metadata.annotations.openshift\.io/scc   # restricted-v2
```

The router's certificate: if it comes from a company CA that machines do not trust by default, create Secret
`catalyx-ingress-tls` with that CA in key `ca.crt` (nothing else is needed in it); the app then offers it at
`/ca.crt` beside the Playground's curl (`ingress.caSecret`, D45).

## Laptop and OpenShift share one values.yaml

`values.yaml` holds only the image names and the commit (`catalyx-api:<commit>`), never a registry. Both build
scripts write the same line for the same commit, so one `values.yaml` serves both clusters. Each install names
its own registry: `localhost:5000/catalyx-core` on the laptop (the Makefile does it), the internal registry on
OpenShift (D36). Build the commit on each cluster you install it on.

The two builds come from the same commit and Dockerfiles but are separate builds. When there are several
production clusters (test, then prod), use one registry that every cluster can reach (Docker Hub or the company
registry, D11), so prod runs exactly the image that was tested: build once with
`REGISTRY=<registry>/<account> scripts/build.sh`, add a pull secret to `imagePullSecrets`, and install every
cluster with `--set imageRegistry=<registry>/<account>`.
