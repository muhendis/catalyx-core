# OpenShift (`ai-platfom-poc`)

Same chart, same values as everywhere else; only the hosts and the exposure
switch differ. Namespace-admin is enough (no CRDs, no cluster objects, no
fixed UIDs). The Rust API is the only token check (no kgateway, D6).

## Phase 1 — Keycloak + Postgres (now)

API and web images are not on a registry OpenShift can reach yet (Docker Hub
push is deferred, D11), so they are switched off.

```bash
export KUBECONFIG=~/.kube/openshift
oc login --web --server=https://api.<cluster>:6443          # once
APPS=$(oc get ingresses.config cluster -o jsonpath='{.spec.domain}')
# without permission to read that: create any Route without a host and look at the host it gets

helm upgrade --install catalyx charts/catalyx -n ai-platfom-poc \
  --set global.hosts.app=catalyx-ai-platfom-poc.$APPS \
  --set global.hosts.identity=id-ai-platfom-poc.$APPS \
  --set environment=openshift \
  --set route.enabled=true \
  --set api.enabled=false --set web.enabled=false \
  --wait --timeout 15m

NAMESPACE=ai-platfom-poc tests/acceptance/identity.sh
```

If the router certificate is not publicly trusted, run the tests with
`CA_CERT=<ingress CA file>`.

Check the pods got project UIDs, not fixed ones:
`oc get pod -o custom-columns=NAME:.metadata.name,SCC:.metadata.annotations.openshift\.io/scc` → `restricted-v2`.

## Phase 2 — API and web (after Docker Hub)

1. From the commit that passed on K3s: `docker login`, then `REGISTRY=docker.io/<account> scripts/build.sh`.
2. Pull secret (private repos, read-only token), in each cluster:
   `kubectl -n ai-platfom-poc create secret docker-registry dockerhub-pull --docker-server=docker.io --docker-username=<account> --docker-password=<token>`
3. Rerun the helm command without `api.enabled=false web.enabled=false`, adding
   `-f .build/images.yaml --set 'imagePullSecrets[0].name=dockerhub-pull'`.
4. `NAMESPACE=ai-platfom-poc tests/acceptance/api.sh` (401s must come from `api`) and `tests/e2e/run.sh`.
   The printed `commit` must equal the K3s run.
