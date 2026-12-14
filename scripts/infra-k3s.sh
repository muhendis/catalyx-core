#!/usr/bin/env bash
# K3s platform setup (once per cluster): what the chart expects any cluster to have.
#   - an ingress controller with the default IngressClass: Traefik (official chart),
#     HTTP redirects to HTTPS
#   - its default certificate: wildcard *.<domain> (from values-k3s.yaml) signed by a local CA
#     (Secret catalyx-ingress-tls, ca.crt included for browsers and tests)
# OpenShift does not need this: its router serves Ingresses on the router certificate.
set -euo pipefail
NAMESPACE="${NAMESPACE:-ai-platfom-poc}"
TRAEFIK_CHART_VERSION=43.3.0   # Traefik v3.8.2
export KUBECONFIG="${KUBECONFIG:-$HOME/.kube/config}"
# Wildcard domain = the identity host from values-k3s.yaml without its first label.
ID_HOST="$(awk '/^hosts:/ {h=1} h && /identity:/ {print $2; exit}' "$(dirname "$0")/../charts/catalyx/values-k3s.yaml")"
DOMAIN="${ID_HOST#*.}"
log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }

kubectl get ns "$NAMESPACE" >/dev/null 2>&1 || kubectl create ns "$NAMESPACE"

log "TLS for *.$DOMAIN"
TLS="$(mktemp -d)"; trap 'rm -rf "$TLS"' EXIT
if kubectl -n "$NAMESPACE" get secret catalyx-ingress-ca >/dev/null 2>&1; then
  kubectl -n "$NAMESPACE" get secret catalyx-ingress-ca -o jsonpath='{.data.tls\.crt}' | base64 -d >"$TLS/ca.crt"
  kubectl -n "$NAMESPACE" get secret catalyx-ingress-ca -o jsonpath='{.data.tls\.key}' | base64 -d >"$TLS/ca.key"
else
  openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -subj "/CN=Catalyx Local CA" \
    -keyout "$TLS/ca.key" -out "$TLS/ca.crt" 2>/dev/null
  kubectl -n "$NAMESPACE" create secret tls catalyx-ingress-ca --cert="$TLS/ca.crt" --key="$TLS/ca.key" >/dev/null
fi
openssl req -newkey rsa:2048 -nodes -subj "/CN=*.$DOMAIN" -keyout "$TLS/tls.key" -out "$TLS/tls.csr" 2>/dev/null
openssl x509 -req -in "$TLS/tls.csr" -CA "$TLS/ca.crt" -CAkey "$TLS/ca.key" -CAcreateserial -days 397 \
  -extfile <(printf 'subjectAltName=DNS:*.%s\nextendedKeyUsage=serverAuth\n' "$DOMAIN") -out "$TLS/tls.crt" 2>/dev/null
kubectl -n "$NAMESPACE" create secret generic catalyx-ingress-tls --type=kubernetes.io/tls \
  --from-file=tls.crt="$TLS/tls.crt" --from-file=tls.key="$TLS/tls.key" --from-file=ca.crt="$TLS/ca.crt" \
  --dry-run=client -o yaml | kubectl apply -f - >/dev/null

log "Traefik (chart $TRAEFIK_CHART_VERSION), default IngressClass"
helm upgrade --install traefik oci://ghcr.io/traefik/helm/traefik --version "$TRAEFIK_CHART_VERSION" \
  -n "$NAMESPACE" --wait --timeout 5m -f - >/dev/null <<'EOF'
ingressClass: { enabled: true, isDefaultClass: true }
ports:
  web:
    http:
      redirections:
        entryPoint: { to: websecure, scheme: https, permanent: true }
tlsStore:
  default:
    defaultCertificate: { secretName: catalyx-ingress-tls }
EOF

log "Ready: Traefik on 80/443 (*.$DOMAIN). Trust the CA:"
echo "    kubectl -n $NAMESPACE get secret catalyx-ingress-tls -o jsonpath='{.data.ca\\.crt}' | base64 -d > catalyx-ca.crt"
