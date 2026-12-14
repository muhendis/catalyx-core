# Moving to OpenShift (`ai-platfom-poc`)

Namespace-admin is assumed (decision D6): no kgateway, no CRDs. Exposure is
two edge Routes on the router's default certificate; the Rust API is the only
token check.

## Checklist

1. **Images to Docker Hub** (D11), from the same commit that passed on K3s:
   ```bash
   docker login                                    # account chosen at this step
   REGISTRY=docker.io/<account> NAME_PREFIX=catalyx- TARGET=dockerhub scripts/build.sh
   ```
   Copy `repository`/`digest` from `.build/images-dockerhub.yaml` into `values-openshift.yaml`
   (and into `values-k3s.yaml` if K3s should run the Docker Hub images too).
   Private repos: create a pull secret and add it to `imagePullSecrets`:
   ```bash
   oc -n ai-platfom-poc create secret docker-registry dockerhub-pull \
     --docker-server=docker.io --docker-username=<account> --docker-password=<read-only token>
   ```
2. **Check egress first.** OpenShift nodes must reach `docker.io`, `quay.io` (Keycloak) and `gcr.io`
   is not needed at runtime. If pulls fail, fall back to building inside OpenShift (D11).
3. **Hostnames.** `oc get ingresses.config cluster -o jsonpath='{.spec.domain}'` and replace
   `<apps-domain>` in `values-openshift.yaml`.
4. **Secrets.** `oc login`, then `KUBECONFIG=<oc kubeconfig> scripts/secrets.sh` (same `.env` or a new one).
5. **Install.**
   ```bash
   helm upgrade --install catalyx charts/catalyx -n ai-platfom-poc -f charts/catalyx/values-openshift.yaml --wait
   scripts/keycloak-admin.sh
   ```
6. **Verify random UIDs.** `oc -n ai-platfom-poc get pods -o jsonpath='{range .items[*]}{.metadata.name}{" "}{.spec.containers[0].securityContext}{"\n"}{end}'`
   and `oc get pod <pod> -o jsonpath='{.metadata.annotations.openshift\.io/scc}'` → `restricted-v2`.
7. **Acceptance.** Write `.build/env-openshift`:
   ```
   ENVIRONMENT=openshift
   APP_URL=https://catalyx-ai-platfom-poc.<apps-domain>
   ID_URL=https://id-ai-platfom-poc.<apps-domain>
   CA_CERT=            # empty if the router cert is publicly trusted, else the ingress CA
   EXPECT_401_FROM=api
   ```
   then `tests/acceptance/api.sh --env openshift` and `tests/e2e/run.sh --env openshift`.
   Compare the `commit` printed by both runs: it must be the same.
