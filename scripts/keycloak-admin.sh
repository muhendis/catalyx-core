#!/usr/bin/env bash
# One-time: replace Keycloak's temporary bootstrap admin with a named
# master-realm admin (KEYCLOAK_ADMIN_USERNAME from .env), then delete the
# bootstrap user. Safe to rerun.
. "$(dirname "$0")/lib.sh"
load_env

pod="$(kubectl -n "$NAMESPACE" get pod -l app.kubernetes.io/name=keycloak,app.kubernetes.io/instance="$RELEASE" \
  -o jsonpath='{.items[0].metadata.name}')"
kc() { kubectl -n "$NAMESPACE" exec "$pod" -- /opt/keycloak/bin/kcadm.sh "$@" --config /tmp/kcadm.config; }
login() { kc config credentials --server http://localhost:8080 --realm master --user "$1" --password "$2" >/dev/null 2>&1; }

if login "$KEYCLOAK_ADMIN_USERNAME" "$KEYCLOAK_ADMIN_PASSWORD"; then
  log "Named admin $KEYCLOAK_ADMIN_USERNAME already works"
else
  login "$KC_BOOTSTRAP_ADMIN_USERNAME" "$KC_BOOTSTRAP_ADMIN_PASSWORD" \
    || die "neither the named admin nor the bootstrap admin can sign in"
  log "Creating master-realm admin $KEYCLOAK_ADMIN_USERNAME"
  kc create users -r master -s "username=$KEYCLOAK_ADMIN_USERNAME" -s enabled=true \
    -s firstName=Catalyx -s lastName=Admin -s "email=$KEYCLOAK_ADMIN_USERNAME@catalyx.test" -s emailVerified=true
  kc set-password -r master --username "$KEYCLOAK_ADMIN_USERNAME" --new-password "$KEYCLOAK_ADMIN_PASSWORD"
  kc add-roles -r master --uusername "$KEYCLOAK_ADMIN_USERNAME" --rolename admin
  login "$KEYCLOAK_ADMIN_USERNAME" "$KEYCLOAK_ADMIN_PASSWORD" || die "new admin cannot sign in"
fi

id="$(kc get users -r master -q "username=$KC_BOOTSTRAP_ADMIN_USERNAME" -q exact=true --fields id --format csv --noquotes || true)"
if [ -n "$id" ]; then
  kc delete "users/$id" -r master
  log "Deleted bootstrap admin $KC_BOOTSTRAP_ADMIN_USERNAME"
else
  log "Bootstrap admin already removed"
fi
