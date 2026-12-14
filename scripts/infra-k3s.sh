#!/usr/bin/env bash
# K3s platform setup (once per cluster). Everything an app chart expects to
# already exist on a cluster: Gateway API CRDs, kgateway, and an HTTPS Gateway.
#   - Gateway catalyx-gateway, listeners: http (redirects to https) and https
#   - TLS: wildcard certificate for *.<domain> (from values-k3s.yaml) signed by a local CA
#     (Secret catalyx-gateway-tls, ca.crt included for browsers and tests)
# OpenShift does not need this: the chart uses Routes there.
set -euo pipefail
NAMESPACE="${NAMESPACE:-ai-platfom-poc}"
GATEWAY_API_VERSION=v1.7.0
KGATEWAY_VERSION=v2.5.2
export KUBECONFIG="${KUBECONFIG:-$HOME/.kube/config}"
# Wildcard domain = the identity host from values-k3s.yaml without its first label.
ID_HOST="$(awk '/^hosts:/ {h=1} h && /identity:/ {print $2; exit}' "$(dirname "$0")/../charts/catalyx/values-k3s.yaml")"
DOMAIN="${ID_HOST#*.}"
log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }

log "Gateway API CRDs $GATEWAY_API_VERSION"
kubectl apply --server-side --force-conflicts \
  -f "https://github.com/kubernetes-sigs/gateway-api/releases/download/$GATEWAY_API_VERSION/standard-install.yaml" >/dev/null

kubectl get ns "$NAMESPACE" >/dev/null 2>&1 || kubectl create ns "$NAMESPACE"

log "kgateway $KGATEWAY_VERSION"
helm upgrade --install kgateway-crds oci://cr.kgateway.dev/kgateway-dev/charts/kgateway-crds \
  --version "$KGATEWAY_VERSION" -n "$NAMESPACE" >/dev/null
helm upgrade --install kgateway oci://cr.kgateway.dev/kgateway-dev/charts/kgateway \
  --version "$KGATEWAY_VERSION" -n "$NAMESPACE" --wait --timeout 5m >/dev/null

log "TLS for *.$DOMAIN"
TLS="$(mktemp -d)"; trap 'rm -rf "$TLS"' EXIT
if kubectl -n "$NAMESPACE" get secret catalyx-gateway-ca >/dev/null 2>&1; then
  kubectl -n "$NAMESPACE" get secret catalyx-gateway-ca -o jsonpath='{.data.tls\.crt}' | base64 -d >"$TLS/ca.crt"
  kubectl -n "$NAMESPACE" get secret catalyx-gateway-ca -o jsonpath='{.data.tls\.key}' | base64 -d >"$TLS/ca.key"
else
  openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -subj "/CN=Catalyx Local CA" \
    -keyout "$TLS/ca.key" -out "$TLS/ca.crt" 2>/dev/null
  kubectl -n "$NAMESPACE" create secret tls catalyx-gateway-ca --cert="$TLS/ca.crt" --key="$TLS/ca.key" >/dev/null
fi
openssl req -newkey rsa:2048 -nodes -subj "/CN=*.$DOMAIN" -keyout "$TLS/tls.key" -out "$TLS/tls.csr" 2>/dev/null
openssl x509 -req -in "$TLS/tls.csr" -CA "$TLS/ca.crt" -CAkey "$TLS/ca.key" -CAcreateserial -days 397 \
  -extfile <(printf 'subjectAltName=DNS:*.%s\nextendedKeyUsage=serverAuth\n' "$DOMAIN") -out "$TLS/tls.crt" 2>/dev/null
kubectl -n "$NAMESPACE" create secret generic catalyx-gateway-tls --type=kubernetes.io/tls \
  --from-file=tls.crt="$TLS/tls.crt" --from-file=tls.key="$TLS/tls.key" --from-file=ca.crt="$TLS/ca.crt" \
  --dry-run=client -o yaml | kubectl apply -f - >/dev/null

log "Gateway catalyx-gateway"
kubectl -n "$NAMESPACE" apply -f - >/dev/null <<EOF
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: catalyx-gateway
spec:
  gatewayClassName: kgateway
  listeners:
    - name: http
      protocol: HTTP
      port: 80
      allowedRoutes: { namespaces: { from: Same } }
    - name: https
      protocol: HTTPS
      port: 443
      hostname: "*.$DOMAIN"
      tls: { mode: Terminate, certificateRefs: [{ kind: Secret, name: catalyx-gateway-tls }] }
      allowedRoutes: { namespaces: { from: Same } }
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: catalyx-gateway-https-redirect
spec:
  parentRefs: [{ name: catalyx-gateway, sectionName: http }]
  rules:
    - filters: [{ type: RequestRedirect, requestRedirect: { scheme: https, statusCode: 301 } }]
EOF
kubectl -n "$NAMESPACE" wait gateway/catalyx-gateway --for=condition=Programmed --timeout=120s >/dev/null
log "Ready: Gateway catalyx-gateway (*.$DOMAIN). Trust the CA:"
echo "    kubectl -n $NAMESPACE get secret catalyx-gateway-tls -o jsonpath='{.data.ca\\.crt}' | base64 -d > catalyx-ca.crt"
