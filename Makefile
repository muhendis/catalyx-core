# K3s on this laptop. On any other cluster use the helm command directly (README).
NAMESPACE ?= ai-platfom-poc
DOMAIN    ?= $(shell ip -4 route get 1.1.1.1 | awk '{for (i = 1; i < NF; i++) if ($$i == "src") print $$(i + 1)}').sslip.io
IMAGES    := $(wildcard .build/images.yaml)
export KUBECONFIG ?= $(HOME)/.kube/config

.PHONY: up platform registry build deploy test test-quick e2e status

up: platform registry build deploy test

platform:   ## Gateway API CRDs, kgateway, Gateway + TLS (once per cluster)
	NAMESPACE=$(NAMESPACE) DOMAIN=$(DOMAIN) scripts/infra-k3s.sh
registry:   ## Local registry on 127.0.0.1:5000
	scripts/registry-local.sh
build:      ## Build + push api/web, digests -> .build/images.yaml
	scripts/build.sh
deploy:     ## The one helm command
	helm upgrade --install catalyx charts/catalyx -n $(NAMESPACE) \
	  --set global.hosts.app=catalyx.$(DOMAIN) \
	  --set global.hosts.identity=id.$(DOMAIN) \
	  --set environment=k3s \
	  --set httpRoute.enabled=true --set httpRoute.kgatewayJwt=true \
	  $(if $(IMAGES),-f $(IMAGES)) --wait --timeout 15m
test:       ## API acceptance tests
	NAMESPACE=$(NAMESPACE) tests/acceptance/api.sh
test-quick: ## Same, without the 18 s expired-token wait
	NAMESPACE=$(NAMESPACE) tests/acceptance/api.sh --skip-expiry
e2e:        ## Browser tests (Playwright container)
	NAMESPACE=$(NAMESPACE) tests/e2e/run.sh
status:
	kubectl -n $(NAMESPACE) get pods,httproute,route,ingress 2>/dev/null
