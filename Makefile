# K3s on this laptop. Everything environment-specific is in charts/catalyx/values-k3s.yaml.
NAMESPACE := ai-platfom-poc
VALUES    := charts/catalyx/values-k3s.yaml
export KUBECONFIG ?= $(HOME)/.kube/config

.PHONY: up platform registry build deploy test test-quick e2e

up: platform registry build deploy test

platform:   ## Gateway API CRDs, kgateway, Gateway + TLS (once per cluster)
	scripts/infra-k3s.sh
registry:   ## Local registry on 127.0.0.1:5000
	scripts/registry-local.sh
build:      ## Build + push api/web; digests go into values-k3s.yaml
	scripts/build.sh
deploy:
	helm upgrade --install catalyx charts/catalyx -n $(NAMESPACE) -f $(VALUES) --wait --timeout 15m
test:
	tests/acceptance/api.sh
test-quick: ## without the 18 s expired-token wait
	tests/acceptance/api.sh --skip-expiry
e2e:
	tests/e2e/run.sh
