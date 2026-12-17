# K3s on this laptop. The chart's values are in core/chart/values.yaml; only this
# cluster's hostnames and image registry (and testUsers for the tests) are passed at install.
NAMESPACE := ai-platform-poc
# The laptop's IP as an sslip.io domain; change it when the IP changes.
DOMAIN    ?= 192.168.1.107.sslip.io
# The dev registry; core/scripts/build.sh pushes here and the install pulls from here.
REGISTRY  ?= localhost:5000/catalyx-core
export KUBECONFIG ?= $(HOME)/.kube/config
export DOMAIN REGISTRY

.PHONY: up platform registry build deploy test test-quick e2e

up: platform registry build deploy test

platform:   ## Traefik ingress controller + wildcard TLS for *.$(DOMAIN) (once per cluster)
	dev/infra-k3s.sh
registry:   ## Local registry on 127.0.0.1:5000
	dev/registry-local.sh
build:      ## Build + push api/web; digests go into core/chart/values.yaml
	core/scripts/build.sh
deploy:
	helm upgrade --install catalyx core/chart -n $(NAMESPACE) \
	  --set hosts.app=catalyx.$(DOMAIN) --set hosts.identity=id.$(DOMAIN) \
	  --set hosts.kubeflow=kubeflow.$(DOMAIN) --set hosts.litellm=litellm.$(DOMAIN) \
	  --set imageRegistry=$(REGISTRY) --set testUsers=true \
	  --wait --timeout 15m
test:
	core/tests/acceptance/api.sh
	core/tests/acceptance/gateway.sh
test-quick: ## without the waits: expired tokens (18 s), the owner check of access tokens (up to 5 min)
	core/tests/acceptance/api.sh --skip-expiry
	core/tests/acceptance/gateway.sh --skip-expiry --skip-owner
e2e:
	core/tests/e2e/run.sh
