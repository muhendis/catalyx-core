# OpenShift (`ai-platfom-poc`)

Same chart, same values as everywhere else; only the hosts and the exposure
switch differ. Namespace-admin is enough (no CRDs, no cluster objects, no
fixed UIDs). The Rust API is the only token check (no kgateway, D6).

## Phase 1 — Keycloak + Postgres (now)

`values-openshift.yaml` has `api` and `web` off until their images are on Docker Hub (D11).

1. `export KUBECONFIG=~/.kube/openshift && oc login --web --server=https://api.<cluster>:6443`
2. Put the apps domain into `values-openshift.yaml` (`oc get ingresses.config cluster -o jsonpath='{.spec.domain}'`).
3. Install and check:
   ```bash
   helm upgrade --install catalyx charts/catalyx -n ai-platfom-poc -f charts/catalyx/values-openshift.yaml --wait --timeout 15m
   tests/acceptance/identity.sh          # CA_CERT=<file> if the router certificate is not publicly trusted
   ```
4. Pods must show SCC `restricted-v2`:
   `oc get pod -o custom-columns=NAME:.metadata.name,SCC:.metadata.annotations.openshift\.io/scc`

## Phase 2 — API and web (after Docker Hub)

1. `docker login`, then `REGISTRY=docker.io/<account> VALUES=charts/catalyx/values-openshift.yaml scripts/build.sh`
   (writes the digests into the file; do the same for `values-k3s.yaml` so both run the same digest).
2. Pull secret in the project:
   `oc create secret docker-registry dockerhub-pull --docker-server=docker.io --docker-username=<account> --docker-password=<read-only token>`
   and in `values-openshift.yaml`: `imagePullSecrets: [{ name: dockerhub-pull }]`, `api.enabled: true`, `web.enabled: true`.
3. Same helm command, then `tests/acceptance/api.sh` (401s must come from `api`) and `tests/e2e/run.sh`.
