#!/usr/bin/env bash
# Installs or upgrades the catalyx chart on OpenShift (namespace-admin is enough).
# Uses its own kubeconfig so it can never hit K3s by accident:
#   KUBECONFIG=~/.kube/openshift oc login ...      (once)
#   scripts/deploy-openshift.sh
# Phase 1: Postgres + Keycloak (api/web off in values-openshift.yaml until Docker Hub).
export KUBECONFIG="${OPENSHIFT_KUBECONFIG:-$HOME/.kube/openshift}"
. "$(dirname "$0")/lib.sh"

command -v oc >/dev/null || die "oc not installed"
[ -f "$KUBECONFIG" ] || die "no $KUBECONFIG: run 'KUBECONFIG=$KUBECONFIG oc login ...' first"
oc whoami >/dev/null 2>&1 || die "not logged in (token expired?): oc login again"
oc api-resources --api-group=route.openshift.io -o name 2>/dev/null | grep -q '^routes' \
  || die "$(oc whoami --show-server) is not OpenShift (no routes API). Wrong kubeconfig?"

log "Cluster $(oc whoami --show-server) as $(oc whoami)"
oc version 2>/dev/null | grep -i server | sed 's/^/    /' || true
oc get project "$NAMESPACE" >/dev/null || die "no access to project $NAMESPACE"
for r in deployments statefulsets services routes secrets configmaps persistentvolumeclaims; do
  oc auth can-i create "$r" -n "$NAMESPACE" >/dev/null || die "missing permission: create $r in $NAMESPACE"
done
log "Permissions in $NAMESPACE: ok"

# Apps domain: from the cluster ingress config if readable, else from a throwaway Route.
APPS_DOMAIN="${APPS_DOMAIN:-$(oc get ingresses.config cluster -o jsonpath='{.spec.domain}' 2>/dev/null || true)}"
if [ -z "$APPS_DOMAIN" ]; then
  oc -n "$NAMESPACE" create route edge catalyx-domain-probe --service=catalyx-domain-probe --port=8080 >/dev/null
  probe_host="$(oc -n "$NAMESPACE" get route catalyx-domain-probe -o jsonpath='{.spec.host}')"
  oc -n "$NAMESPACE" delete route catalyx-domain-probe >/dev/null
  APPS_DOMAIN="${probe_host#catalyx-domain-probe-$NAMESPACE.}"
fi
[ -n "$APPS_DOMAIN" ] || die "could not determine the apps domain; set APPS_DOMAIN=..."
APP_HOST="catalyx-$NAMESPACE.$APPS_DOMAIN"
ID_HOST="id-$NAMESPACE.$APPS_DOMAIN"
log "Hosts: $APP_HOST, $ID_HOST"

"$ROOT/scripts/secrets.sh"

log "helm upgrade --install $RELEASE"
helm upgrade --install "$RELEASE" "$ROOT/charts/catalyx" -n "$NAMESPACE" \
  -f "$ROOT/charts/catalyx/values-openshift.yaml" \
  ${OPENSHIFT_IMAGES:+-f "$OPENSHIFT_IMAGES"} \
  --set "hosts.app=$APP_HOST" --set "hosts.identity=$ID_HOST" \
  --wait --timeout 15m

"$ROOT/scripts/keycloak-admin.sh"

# Router CA, so tests can verify TLS when the ingress cert is not publicly trusted.
CA_CERT=""
if oc -n openshift-config-managed get configmap default-ingress-cert -o jsonpath='{.data.ca-bundle\.crt}' \
     >"$BUILD_DIR/openshift-ingress-ca.crt" 2>/dev/null && [ -s "$BUILD_DIR/openshift-ingress-ca.crt" ]; then
  CA_CERT="$BUILD_DIR/openshift-ingress-ca.crt"
fi

cat >"$BUILD_DIR/env-openshift" <<EOF
ENVIRONMENT=openshift
APP_URL=https://$APP_HOST
ID_URL=https://$ID_HOST
CA_CERT=$CA_CERT
EXPECT_401_FROM=api
EOF
log "Ready: Keycloak https://$ID_HOST  (app https://$APP_HOST once api/web are enabled)"
