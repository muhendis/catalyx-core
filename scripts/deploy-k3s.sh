#!/usr/bin/env bash
# Installs or upgrades the catalyx chart on K3s. Run after infra-k3s.sh and build.sh.
. "$(dirname "$0")/lib.sh"
k3s_hosts

[ -f "$BUILD_DIR/images-k3s.yaml" ] || die "run scripts/build.sh first"

"$ROOT/scripts/secrets.sh"
"$ROOT/scripts/tls-k3s.sh"

log "helm upgrade --install $RELEASE ($APP_HOST, $ID_HOST)"
helm upgrade --install "$RELEASE" "$ROOT/charts/catalyx" -n "$NAMESPACE" \
  -f "$ROOT/charts/catalyx/values-k3s.yaml" \
  -f "$BUILD_DIR/images-k3s.yaml" \
  --set "hosts.app=$APP_HOST" --set "hosts.identity=$ID_HOST" \
  --wait --timeout 10m

# Settings the acceptance tests read.
cat >"$BUILD_DIR/env-k3s" <<EOF
ENVIRONMENT=k3s
APP_URL=https://$APP_HOST
ID_URL=https://$ID_HOST
CA_CERT=$BUILD_DIR/tls/ca.crt
EXPECT_401_FROM=gateway
EOF
log "Ready: https://$APP_HOST  (Keycloak: https://$ID_HOST)"
