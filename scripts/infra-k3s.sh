#!/usr/bin/env bash
# Cluster-level prerequisites on K3s: Gateway API CRDs and kgateway.
# kgateway runs in the application namespace (single-namespace layout).
# Idempotent. Not used on OpenShift (namespace-admin only there).
. "$(dirname "$0")/lib.sh"

log "Gateway API CRDs $GATEWAY_API_VERSION (standard channel)"
kubectl apply --server-side --force-conflicts \
  -f "https://github.com/kubernetes-sigs/gateway-api/releases/download/$GATEWAY_API_VERSION/standard-install.yaml" >/dev/null

kubectl get ns "$NAMESPACE" >/dev/null 2>&1 || kubectl create ns "$NAMESPACE"

log "kgateway $KGATEWAY_VERSION in $NAMESPACE"
helm upgrade --install kgateway-crds oci://cr.kgateway.dev/kgateway-dev/charts/kgateway-crds \
  --version "$KGATEWAY_VERSION" -n "$NAMESPACE"
helm upgrade --install kgateway oci://cr.kgateway.dev/kgateway-dev/charts/kgateway \
  --version "$KGATEWAY_VERSION" -n "$NAMESPACE" --wait --timeout 5m

kubectl get gatewayclass kgateway
