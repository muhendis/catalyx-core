#!/usr/bin/env bash
# API acceptance tests (plan section 4), same suite for every environment.
#   tests/acceptance/api.sh --env k3s
# Reads .build/env-<env> (APP_URL, ID_URL, CA_CERT, EXPECT_401_FROM) and
# CATALYX_TEST_PASSWORD from .env.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

ENV_NAME=k3s
while [ $# -gt 0 ]; do
  case "$1" in
    --env) ENV_NAME="$2"; shift 2 ;;
    --skip-expiry) SKIP_EXPIRY=1; shift ;;
    *) echo "unknown argument $1" >&2; exit 2 ;;
  esac
done

set -a
. "$ROOT/.build/env-$ENV_NAME" || { echo "missing .build/env-$ENV_NAME" >&2; exit 2; }
. "$ROOT/.env"
set +a

CURL=(curl -sS --max-time 15)
[ -n "${CA_CERT:-}" ] && CURL+=(--cacert "$CA_CERT")
TOKEN_URL="$ID_URL/realms/catalyx/protocol/openid-connect/token"

pass=0; fail=0
result() { # name ok detail
  if [ "$2" = 1 ]; then printf '  \033[32mPASS\033[0m  %-58s %s\n' "$1" "$3"; pass=$((pass + 1))
  else printf '  \033[31mFAIL\033[0m  %-58s %s\n' "$1" "$3"; fail=$((fail + 1)); fi
}

token() { # user [client]
  "${CURL[@]}" -X POST "$TOKEN_URL" \
    --data-urlencode grant_type=password --data-urlencode "client_id=${2:-catalyx-acceptance}" \
    --data-urlencode "username=$1" --data-urlencode "password=$CATALYX_TEST_PASSWORD" \
    --data-urlencode scope=openid | jq -r '.access_token // empty'
}

# call <path> [token] -> sets STATUS and BODY
call() {
  local args=("${CURL[@]}" -o "$TMP/body" -D "$TMP/headers" -w '%{http_code}' "$APP_URL$1")
  [ -n "${2:-}" ] && args+=(-H "Authorization: Bearer $2")
  STATUS="$("${args[@]}")"; BODY="$(cat "$TMP/body")"
}

# Who produced a 401: the Rust API marks its JSON errors with source=catalyx-api;
# kgateway's own rejections come from Envoy ("Jwt is missing", server: envoy).
source_of_401() {
  if [ "$(jq -r '.source? // empty' <<<"$BODY" 2>/dev/null)" = catalyx-api ]; then echo api
  elif grep -qi '^server: envoy' "$TMP/headers" && grep -qi '^jwt' <<<"$BODY"; then echo gateway
  else echo unknown; fi
}

expect() { # name path token status
  call "$2" "$3"
  result "$1" "$([ "$STATUS" = "$4" ] && echo 1 || echo 0)" "HTTP $STATUS (want $4)"
}

expect_401() { # name path token
  call "$2" "$3"
  local from; from="$(source_of_401)"
  local ok=0; [ "$STATUS" = 401 ] && [ "$from" = "$EXPECT_401_FROM" ] && ok=1
  result "$1" "$ok" "HTTP $STATUS from $from (want 401 from $EXPECT_401_FROM)"
}

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

echo "Catalyx acceptance — $ENV_NAME ($APP_URL)"

DEV="$(token dev1)"; ADMIN="$(token admin1)"; BOTH="$(token both1)"; NOROLE="$(token norole1)"
for u in DEV ADMIN BOTH NOROLE; do
  [ -n "${!u}" ] || { echo "could not get a token for $u — is Keycloak up and the password right?" >&2; exit 1; }
done

echo "Roles"
expect "developer -> /api/core/status"                  /api/core/status  "$DEV"    200
call /api/admin/status "$DEV"
ok=0; [ "$STATUS" = 403 ] && [ "$(jq -r .source <<<"$BODY")" = catalyx-api ] && ok=1
result "developer -> /api/admin/status (Rust 403)" "$ok" "HTTP $STATUS from $(jq -r '.source // "?"' <<<"$BODY" 2>/dev/null)"
expect "admin -> /api/admin/status"                     /api/admin/status "$ADMIN"  200
ADMIN_BODY="$BODY"
expect "admin -> /api/core/status (no developer role)"  /api/core/status  "$ADMIN"  403
expect "both roles -> /api/core/status"                 /api/core/status  "$BOTH"   200
expect "both roles -> /api/admin/status"                /api/admin/status "$BOTH"   200
expect "no role -> /api/core/status"                    /api/core/status  "$NOROLE" 403

echo "Tokens"
expect_401 "missing token -> 401"  /api/core/status ""
expect_401 "garbage token -> 401"  /api/core/status "not.a.jwt"
# Flip the signature: well-formed JWT, wrong signature.
TAMPERED="${DEV%.*}.$(printf '%s' "${DEV##*.}" | rev)"
expect_401 "bad signature -> 401"  /api/core/status "$TAMPERED"
if [ -z "${SKIP_EXPIRY:-}" ]; then
  SHORT="$(token dev1 catalyx-acceptance-expiry)"
  echo "  ...  waiting 18s for a 10s token to expire (gateway and API allow 5s skew)"
  sleep 18
  expect_401 "expired token -> 401" /api/core/status "$SHORT"
fi

echo "Build identity"
echo "  environment=$(jq -r .environment <<<"$ADMIN_BODY")  version=$(jq -r .version <<<"$ADMIN_BODY")  commit=$(jq -r .commit <<<"$ADMIN_BODY")  jwks=$(jq -r .core.keycloak_jwks <<<"$ADMIN_BODY")"

echo
echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
