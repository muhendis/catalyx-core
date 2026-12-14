# K3s on this laptop. The chart's values are in charts/catalyx/values.yaml; only this
# cluster's hostnames (and testUsers for the tests) are passed at install.
NAMESPACE := ai-platfom-poc
# The laptop's IP as an sslip.io domain; change it when the IP changes.
DOMAIN    ?= 192.168.1.107.sslip.io
export KUBECONFIG ?= $(HOME)/.kube/config
export DOMAIN

.PHONY: up platform registry build deploy test test-quick e2e

up: platform registry build deploy test

platform:   ## Traefik ingress controller + wildcard TLS for *.$(DOMAIN) (once per cluster)
	scripts/infra-k3s.sh
registry:   ## Local registry on 127.0.0.1:5000
	scripts/registry-local.sh
build:      ## Build + push api/web; digests go into charts/catalyx/values.yaml
	scripts/build.sh
deploy:
	helm upgrade --install catalyx charts/catalyx -n $(NAMESPACE) \
	  --set hosts.app=catalyx.$(DOMAIN) --set hosts.identity=id.$(DOMAIN) --set testUsers=true \
	  --wait --timeout 15m
test:
	tests/acceptance/api.sh
test-quick: ## without the 18 s expired-token wait
	tests/acceptance/api.sh --skip-expiry
e2e:
	tests/e2e/run.sh
