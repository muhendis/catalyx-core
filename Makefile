.PHONY: up infra registry build deploy kc-admin test test-quick e2e status down

up: infra registry build deploy kc-admin test

infra:      ## Gateway API CRDs + kgateway (K3s, once per cluster)
	scripts/infra-k3s.sh
registry:   ## Local registry on 127.0.0.1:5000
	scripts/registry-local.sh
build:      ## Build and push api/web, record digests
	scripts/build.sh
deploy:     ## Secrets, TLS, helm upgrade --install (K3s)
	scripts/deploy-k3s.sh
kc-admin:   ## Replace Keycloak bootstrap admin with the named admin
	scripts/keycloak-admin.sh
test:       ## API acceptance tests
	tests/acceptance/api.sh --env k3s
test-quick: ## API acceptance tests without the 18 s expiry wait
	tests/acceptance/api.sh --env k3s --skip-expiry
e2e:        ## Browser tests (Playwright container)
	tests/e2e/run.sh --env k3s
status:
	KUBECONFIG=$${KUBECONFIG:-$$HOME/.kube/config} kubectl -n ai-platfom-poc get pods,gateway,httproute
down:       ## Remove the app (keeps kgateway, secrets and the Postgres PVC)
	KUBECONFIG=$${KUBECONFIG:-$$HOME/.kube/config} helm uninstall catalyx -n ai-platfom-poc
