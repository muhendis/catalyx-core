# K3s on this laptop. The chart's values are in charts/catalyx/values.yaml; only this
# cluster's hostnames and image registry (and testUsers for the tests) are passed at install.
NAMESPACE := ai-platform-poc
# The laptop's IP as an sslip.io domain; change it when the IP changes.
DOMAIN    ?= 192.168.1.107.sslip.io
# The dev registry; scripts/build.sh pushes here and the install pulls from here.
REGISTRY  ?= localhost:5000/catalyx-core
export KUBECONFIG ?= $(HOME)/.kube/config
export DOMAIN REGISTRY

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
	  --set hosts.app=catalyx.$(DOMAIN) --set hosts.identity=id.$(DOMAIN) \
	  --set hosts.kubeflow=kubeflow.$(DOMAIN) --set hosts.litellm=litellm.$(DOMAIN) \
	  --set imageRegistry=$(REGISTRY) --set testUsers=true \
	  --wait --timeout 15m
test:
	tests/acceptance/api.sh
	tests/acceptance/gateway.sh
test-quick: ## without the waits: expired tokens (18 s), the owner check of access tokens (up to 5 min)
	tests/acceptance/api.sh --skip-expiry
	tests/acceptance/gateway.sh --skip-expiry --skip-owner
e2e:
	tests/e2e/run.sh
