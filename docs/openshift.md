# OpenShift (`ai-platfom-poc`)

Same chart, templates and `values.yaml` as every other cluster; `values-openshift.yaml` holds only the hostnames,
`testUsers` and, for now, `api`/`web` off. The chart's Ingresses become edge Routes on the router certificate
(D32). Namespace-admin is enough (no CRDs, no cluster objects, no fixed UIDs). The Rust API is the token check,
as on every cluster (D30).

## Phase 1 — Keycloak + Postgres (now)

`values-openshift.yaml` has `api` and `web` off until their images are on Docker Hub (D11).

1. `export KUBECONFIG=~/.kube/openshift && oc login --web --server=https://api.<cluster>:6443`
2. Put the apps domain into `values-openshift.yaml` (`oc get ingresses.config cluster -o jsonpath='{.spec.domain}'`).
3. Install and check:
   ```bash
   helm upgrade --install catalyx charts/catalyx -n ai-platfom-poc -f charts/catalyx/values-openshift.yaml --wait --timeout 15m
   tests/acceptance/identity.sh          # CA_CERT=<file> if the router certificate is not publicly trusted
   ```
4. The router made one edge Route per Ingress path: `oc get routes` (termination `edge`, `Redirect`).
5. Pods must show SCC `restricted-v2`:
   `oc get pod -o custom-columns=NAME:.metadata.name,SCC:.metadata.annotations.openshift\.io/scc`

## Phase 2 — API and web (after Docker Hub)

1. `docker login`, then `REGISTRY=docker.io/<account> scripts/build.sh`: writes the digests into `values.yaml`,
   so every cluster runs the same digest.
2. Pull secret `dockerhub-pull` (read-only token) in the namespace of every cluster:
   `kubectl create secret docker-registry dockerhub-pull --docker-server=docker.io --docker-username=<account> --docker-password=<token>`;
   in `values.yaml`: `imagePullSecrets: [{ name: dockerhub-pull }]`. Remove `api`/`web` from `values-openshift.yaml`.
3. Same helm command, then `tests/acceptance/api.sh` (401s must come from `api`) and `tests/e2e/run.sh`.
