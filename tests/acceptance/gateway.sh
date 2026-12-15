#!/usr/bin/env bash
# API gateway acceptance tests: through the cluster's ingress to the Envoy gateway, to a
# published service. Same suite on every cluster; settings come from the installed release
# (tests/lib.sh). Needs testUsers=true: the chart then publishes two test services that
# forward to catalyx-api and need the role invoke of Keycloak client catalyx-acceptance-service
# (both1 has it, dev1 does not).
#   NAMESPACE=ai-platfom-poc tests/acceptance/gateway.sh [--skip-expiry]
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
[ "${1:-}" = --skip-expiry ] && SKIP_EXPIRY=1
. "$ROOT/tests/lib.sh"

CURL=(curl -sS --max-time 15)
[ -n "${CA_CERT:-}" ] && CURL+=(--cacert "$CA_CERT")
TOKEN_URL="$ID_URL/realms/catalyx/protocol/openid-connect/token"
GW="$APP_URL/gateway"

pass=0; fail=0
result() { # name ok detail
  if [ "$2" = 1 ]; then printf '  \033[32mPASS\033[0m  %-62s %s\n' "$1" "$3"; pass=$((pass + 1))
  else printf '  \033[31mFAIL\033[0m  %-62s %s\n' "$1" "$3"; fail=$((fail + 1)); fi
}

token() { # user [client]
  "${CURL[@]}" -X POST "$TOKEN_URL" \
    --data-urlencode grant_type=password --data-urlencode "client_id=${2:-catalyx-acceptance}" \
    --data-urlencode "username=$1" --data-urlencode "password=$CATALYX_TEST_PASSWORD" \
    --data-urlencode scope=openid | jq -r '.access_token // empty'
}

# call <path under /gateway> [token] [curl args...] -> STATUS, BODY, SOURCE (who answered)
call() {
  local path="$1" tok="${2:-}"; shift 2 2>/dev/null || shift $#
  local args=("${CURL[@]}" -o "$TMP/body" -w '%{http_code}' "$@" "$GW$path")
  [ -n "$tok" ] && args+=(-H "Authorization: Bearer $tok")
  STATUS="$("${args[@]}")"; BODY="$(cat "$TMP/body")"
  SOURCE="$(jq -r '.source? // empty' <<<"$BODY" 2>/dev/null)"; SOURCE="${SOURCE:-other}"
}

expect() { # name path token status source [curl args...]
  local name="$1" path="$2" tok="$3" want="$4" from="$5"; shift 5
  call "$path" "$tok" "$@"
  local ok=0; [ "$STATUS" = "$want" ] && [ "$SOURCE" = "$from" ] && ok=1
  result "$name" "$ok" "HTTP $STATUS from $SOURCE (want $want from $from)"
}

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

echo "Catalyx gateway — $ENVIRONMENT ($GW)"
[ "$(info testUsers)" = true ] || { echo "needs testUsers=true (the test services and users)" >&2; exit 2; }

DEV="$(token dev1)"; BOTH="$(token both1)"
for u in DEV BOTH; do
  [ -n "${!u}" ] || { echo "could not get a token for $u — is Keycloak up and the password right?" >&2; exit 1; }
done
# Does both1's token carry the test service's audience? (Keycloak adds it for the role.)
claims() { local p; p="$(cut -d. -f2 <<<"$1" | tr '_-' '/+')"; while [ $(( ${#p} % 4 )) -ne 0 ]; do p="$p="; done; base64 -d <<<"$p" 2>/dev/null; }
aud="$(claims "$BOTH" | jq -c '.aud' 2>/dev/null)"

echo "Routing"
expect "gateway root answers (up check, no token)"              /                         ""     200 catalyx-gateway
expect "unknown service -> 404"                                 /no-such-service/x        ""     404 catalyx-gateway
expect "path traversal stays in the gateway (../)"              /catalyx-test/../nope/x   "$BOTH" 404 catalyx-gateway --path-as-is

echo "Tokens (checked by the gateway, before the service)"
expect "missing token -> 401"                                   /catalyx-test/core/status ""          401 catalyx-gateway
expect "garbage token -> 401"                                   /catalyx-test/core/status "not.a.jwt" 401 catalyx-gateway
TAMPERED="${BOTH%.*}.$(printf '%s' "${BOTH##*.}" | rev)"
expect "bad signature -> 401"                                   /catalyx-test/core/status "$TAMPERED" 401 catalyx-gateway

echo "Per-service permission (role invoke of the service's Keycloak client)"
expect "user without the service's role -> 403"                 /catalyx-test/core/status "$DEV"  403 catalyx-gateway
expect "user with the role -> 200 from the service"             /catalyx-test/core/status "$BOTH" 200 other
ok=0; [ "$(jq -r '.username // empty' <<<"$BODY" 2>/dev/null)" = both1 ] && ok=1
result "the service got the caller's token and checked it too" "$ok" "username=$(jq -r '.username // "?"' <<<"$BODY" 2>/dev/null) aud=$aud"
expect "the service's own role check still applies (Rust 403)"  /catalyx-test/models/status "$BOTH" 403 catalyx-api

echo "Rate limit (catalyx-test-limit: 3 requests a minute per gateway pod)"
codes=""; for _ in 1 2 3 4 5 6 7 8; do call /catalyx-test-limit/core/status "$BOTH"; codes="$codes $STATUS"; [ "$STATUS" = 429 ] && LIMITED="$SOURCE"; done
ok=0; [[ "$codes" == *429* ]] && [ "${LIMITED:-}" = catalyx-gateway ] && ok=1
result "over the limit -> 429 from the gateway" "$ok" "codes:$codes"
expect "other services keep their own limit"                    /catalyx-test/core/status "$BOTH" 200 other

if [ -z "${SKIP_EXPIRY:-}" ]; then
  SHORT="$(token both1 catalyx-acceptance-expiry)"
  echo "  ...  waiting 18s for a 10s token to expire (the gateway allows 5s skew)"
  sleep 18
  expect "expired token -> 401" /catalyx-test/core/status "$SHORT" 401 catalyx-gateway
fi

echo
echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
