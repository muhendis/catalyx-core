#!/usr/bin/env bash
# K3s only: self-signed CA (kept in .build/tls, reused across runs) and a
# server certificate for both hostnames, stored as Secret catalyx-tls.
# Trust .build/tls/ca.crt in your browser to avoid warnings.
. "$(dirname "$0")/lib.sh"
k3s_hosts

TLS="$BUILD_DIR/tls"
mkdir -p "$TLS"

if [ ! -f "$TLS/ca.key" ]; then
  log "Creating local CA"
  openssl req -x509 -newkey rsa:3072 -nodes -days 3650 \
    -keyout "$TLS/ca.key" -out "$TLS/ca.crt" -subj "/CN=Catalyx K3s Local CA" 2>/dev/null
fi

log "Issuing certificate for $APP_HOST, $ID_HOST"
openssl req -newkey rsa:2048 -nodes -keyout "$TLS/tls.key" -out "$TLS/tls.csr" \
  -subj "/CN=$APP_HOST" 2>/dev/null
openssl x509 -req -in "$TLS/tls.csr" -CA "$TLS/ca.crt" -CAkey "$TLS/ca.key" -CAcreateserial \
  -days 397 -out "$TLS/tls.crt" \
  -extfile <(printf 'subjectAltName=DNS:%s,DNS:%s\nextendedKeyUsage=serverAuth\n' "$APP_HOST" "$ID_HOST") 2>/dev/null

kubectl -n "$NAMESPACE" create secret tls catalyx-tls --cert="$TLS/tls.crt" --key="$TLS/tls.key" \
  --dry-run=client -o yaml | kubectl apply -f - >/dev/null
log "secret/catalyx-tls (CA: $TLS/ca.crt)"
