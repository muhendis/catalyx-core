# Moving to OpenShift (`ai-platfom-poc`)

Namespace-admin is assumed (decision D6): no kgateway, no CRDs. Exposure is
two edge Routes on the router's default certificate; the Rust API is the only
token check.

## Phase 1 — identity only (now)

API and web images are not on a registry OpenShift can reach yet (Docker Hub push
is deferred, D11), so `values-openshift.yaml` has `api.enabled: false` and
`web.enabled: false`. Phase 1 installs Postgres + Keycloak and proves sign-in works.

```bash
KUBECONFIG=~/.kube/openshift oc login --web --server=https://api.<cluster>:6443   # once
scripts/deploy-openshift.sh            # checks access, finds the apps domain, secrets, helm, Keycloak admin
tests/acceptance/identity.sh --env openshift
```

`deploy-openshift.sh` uses `~/.kube/openshift` only (override with `OPENSHIFT_KUBECONFIG`),
refuses to run against a cluster without the Routes API, and writes `.build/env-openshift`.
The apps domain is read from `ingresses.config` or, without that permission, from a
throwaway Route.

## Phase 2 — API and web (after Docker Hub)

1. Push from the commit that passed on K3s:
   ```bash
   docker login
   REGISTRY=docker.io/<account> NAME_PREFIX=catalyx- TARGET=dockerhub scripts/build.sh
   ```
   Put `repository`/`digest` from `.build/images-dockerhub.yaml` into `values-openshift.yaml`
   and `values-k3s.yaml` (both clusters pull the same digest).
2. Pull secret (private repos, read-only token), in both clusters:
   ```bash
   kubectl -n ai-platfom-poc create secret docker-registry dockerhub-pull \
     --docker-server=docker.io --docker-username=<account> --docker-password=<read-only token>
   ```
   and `imagePullSecrets: [{name: dockerhub-pull}]` in both values files.
3. Set `api.enabled: true`, `web.enabled: true` in `values-openshift.yaml`, rerun `scripts/deploy-openshift.sh`.
4. Verify random UIDs: `oc -n ai-platfom-poc get pod -o custom-columns=NAME:.metadata.name,SCC:.metadata.annotations.openshift\.io/scc,UID:.spec.containers[0].securityContext.runAsUser`
   → `restricted-v2` and a UID from the project range.
5. Acceptance: `tests/acceptance/api.sh --env openshift` (401s must come from `api`) and
   `tests/e2e/run.sh --env openshift`. The `commit` printed must equal the K3s run.
