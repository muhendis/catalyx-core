#!/usr/bin/env bash
# API gateway acceptance tests: through the cluster's ingress to the Envoy gateway, to a
# published service. Same suite on every cluster; settings come from the installed release
# (tests/lib.sh). Needs testUsers=true: the chart then publishes two test services that
# forward to catalyx-api and need the role invoke of Keycloak client catalyx-acceptance-service
# (both1 has it, dev1 does not). It also publishes a service the way the app does (D42) and removes it,
# and makes, uses and revokes a credential (D43; a revoked one is deleted by the next run).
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

echo "Published from the app (D42): a developer asks, an admin approves, the gateway serves it"
API="$APP_URL/api/gateway/services"
SVC="acc-$(date +%s)"
TARGET="http://catalyx-api.$NAMESPACE.svc.cluster.local:8080/api/"
ADMIN="$(token admin1)"; NOROLE="$(token norole1)"
# api <method> <path under /api/gateway/services> <token> [json] -> STATUS, BODY
api() {
  local args=("${CURL[@]}" -o "$TMP/body" -w '%{http_code}' -X "$1" -H "Authorization: Bearer $3" "$API$2")
  [ -n "${4:-}" ] && args+=(-H 'Content-Type: application/json' --data "$4")
  STATUS="$("${args[@]}")"; BODY="$(cat "$TMP/body")"
}
cleanup() { [ -n "${ADMIN:-}" ] && api DELETE "/$SVC" "$ADMIN" >/dev/null 2>&1; rm -rf "$TMP"; }
trap cleanup EXIT
# wait_for <path> <token-fn> <status>: the gateway polls the API every 3 s
wait_for() {
  local i; for i in $(seq 1 15); do call "$1" "$($2)"; [ "$STATUS" = "$3" ] && return 0; sleep 2; done; return 1
}
dev_token() { token dev1; }
both_token() { token both1; }
REQ="{\"name\":\"$SVC\",\"url\":\"$TARGET\",\"description\":\"acceptance test\",\"requestsPerMinute\":600}"

api POST "" "$NOROLE" "$REQ"
ok=0; [ "$STATUS" = 403 ] && ok=1; result "user without a Catalyx role cannot publish" "$ok" "HTTP $STATUS"
api POST "" "$DEV" '{"name":"x","url":"http://example.com/"}'
ok=0; [ "$STATUS" = 400 ] && ok=1; result "bad name or a URL outside the cluster -> 400" "$ok" "HTTP $STATUS $(jq -r '.message // empty' <<<"$BODY")"
api POST "" "$DEV" "$REQ"
ok=0; [ "$STATUS" = 201 ] && [ "$(jq -r .status <<<"$BODY")" = pending ] && ok=1
result "developer asks to publish $SVC -> 201 pending" "$ok" "HTTP $STATUS status=$(jq -r '.status // "?"' <<<"$BODY")"
api POST "" "$DEV" "$REQ"
ok=0; [ "$STATUS" = 409 ] && ok=1; result "the same name again -> 409" "$ok" "HTTP $STATUS"
api GET "" "$DEV"
ok=0; [ "$(jq -r --arg n "$SVC" '.services[] | select(.name==$n) | .owner' <<<"$BODY")" = dev1 ] && ok=1
result "the list shows it with its owner" "$ok" "HTTP $STATUS"
sleep 4
expect "pending service has no route -> 404"                     "/$SVC/core/status" "$(dev_token)" 404 catalyx-gateway
api POST "/$SVC/approve" "$DEV"
ok=0; [ "$STATUS" = 403 ] && ok=1; result "developer cannot approve" "$ok" "HTTP $STATUS"
api POST "/$SVC/approve" "$ADMIN"
ok=0; [ "$STATUS" = 200 ] && [ "$(jq -r .status <<<"$BODY")" = approved ] && ok=1
result "admin approves -> 200 approved" "$ok" "HTTP $STATUS approvedBy=$(jq -r '.approvedBy // "?"' <<<"$BODY")"
wait_for "/$SVC/core/status" dev_token 200; ok=0; [ "$STATUS" = 200 ] && [ "$SOURCE" = other ] && ok=1
result "owner (new token) calls it through the gateway -> 200" "$ok" "HTTP $STATUS from $SOURCE"
expect "user without its role -> 403"                            "/$SVC/core/status" "$(both_token)" 403 catalyx-gateway
api DELETE "/$SVC" "$BOTH"
ok=0; [ "$STATUS" = 204 ] && ok=1; result "an admin may remove it -> 204" "$ok" "HTTP $STATUS"
wait_for "/$SVC/core/status" dev_token 404; ok=0; [ "$STATUS" = 404 ] && [ "$SOURCE" = catalyx-gateway ] && ok=1
result "removed service is gone from the gateway -> 404" "$ok" "HTTP $STATUS from $SOURCE"
api DELETE "/catalyx-test" "$BOTH"
ok=0; [ "$STATUS" = 409 ] && ok=1; result "a service from values.yaml cannot be removed in the app -> 409" "$ok" "HTTP $STATUS"

echo "Credentials (D43): made in the app, tokens from Keycloak, revoked at the gateway"
CAPI="$APP_URL/api/credentials"
# capi <method> <path under /api/credentials> <token> [json] -> STATUS, BODY
capi() {
  local args=("${CURL[@]}" -o "$TMP/body" -w '%{http_code}' -X "$1" -H "Authorization: Bearer $3" "$CAPI$2")
  [ -n "${4:-}" ] && args+=(-H 'Content-Type: application/json' --data "$4")
  STATUS="$("${args[@]}")"; BODY="$(cat "$TMP/body")"
}
# A revoked credential stays until its last token expired; earlier runs' leftovers (these tests
# and the e2e tests) go now.
capi GET "" "$BOTH"
for old in $(jq -r '.credentials[]? | select(.name | startswith("acc-") or startswith("e2e-")) | "\(.name):\(.status)"' <<<"$BODY"); do
  [ "${old#*:}" = active ] && capi POST "/${old%%:*}/revoke" "$BOTH"
  capi DELETE "/${old%%:*}" "$BOTH"
done
CRED="acc-$(date +%s)"
client_token() { # client_id secret -> token (empty if refused)
  "${CURL[@]}" -X POST "$TOKEN_URL" --data-urlencode grant_type=client_credentials \
    --data-urlencode "client_id=$1" --data-urlencode "client_secret=$2" | jq -r '.access_token // empty'
}
# until_gw <path> <token> <status> <source>: the gateway gets its rules from the API every 3 s
until_gw() {
  local i; for i in $(seq 1 15); do call "$1" "$2"; [ "$STATUS" = "$3" ] && [ "$SOURCE" = "$4" ] && return 0; sleep 1; done; return 1
}
CREQ="{\"name\":\"$CRED\",\"services\":[\"catalyx-test\"],\"tokenMinutes\":2,\"validDays\":1,\"description\":\"acceptance test\"}"

capi POST "" "$NOROLE" "$CREQ"
ok=0; [ "$STATUS" = 403 ] && ok=1; result "user without a Catalyx role cannot make one" "$ok" "HTTP $STATUS"
capi POST "" "$DEV" "$CREQ"
ok=0; [ "$STATUS" = 403 ] && ok=1; result "nor for a service they may not call (dev1, catalyx-test)" "$ok" "HTTP $STATUS $(jq -r '.message // empty' <<<"$BODY")"
capi POST "" "$BOTH" "$CREQ"
CID="$(jq -r '.credential.clientId // empty' <<<"$BODY")"; SECRET="$(jq -r '.clientSecret // empty' <<<"$BODY")"
ok=0; [ "$STATUS" = 201 ] && [ "$CID" = "cred-$CRED" ] && [ -n "$SECRET" ] && ok=1
result "both1 makes $CRED for catalyx-test -> 201, secret shown once" "$ok" "HTTP $STATUS client=$CID"
capi GET "" "$BOTH"
ok=0; [ "$(jq -r --arg n "$CRED" '.credentials[] | select(.name==$n) | has("clientSecret")' <<<"$BODY")" = false ] && ok=1
result "the list never shows the secret" "$ok" ""

DIRECT="$(client_token "$CID" "$SECRET")"
ok=0; [ -n "$DIRECT" ] && [ "$(claims "$DIRECT" | jq -r '.azp')" = "$CID" ] && ok=1
result "the program gets a token from Keycloak with its secret" "$ok" "aud=$(claims "$DIRECT" | jq -c .aud 2>/dev/null) exp-iat=$(claims "$DIRECT" | jq '.exp-.iat' 2>/dev/null)s"
expect "its token passes the gateway (the service answers)"     /catalyx-test/core/status "$DIRECT" 401 catalyx-api
capi POST "/$CRED/token" "$BOTH"
APPTOK="$(jq -r '.accessToken // empty' <<<"$BODY")"; APPJTI="$(jq -r '.tokenId // empty' <<<"$BODY")"
ok=0; [ "$STATUS" = 200 ] && [ -n "$APPTOK" ] && [ "$(claims "$APPTOK" | jq -r .jti)" = "$APPJTI" ] && ok=1
result "a token through the app -> 200 with its token id" "$ok" "HTTP $STATUS jti=${APPJTI:0:20}"
expect "that token passes the gateway too"                       /catalyx-test/core/status "$APPTOK" 401 catalyx-api
capi POST "/$CRED/token" "$DEV"
ok=0; [ "$STATUS" = 404 ] && ok=1; result "another developer cannot see or use it -> 404" "$ok" "HTTP $STATUS"
sleep 1
capi GET "/$CRED/tokens" "$BOTH"
n="$(jq -r '[.tokens[] | select(.status=="valid")] | length' <<<"$BODY")"
ok=0; [ "${n:-0}" -ge 2 ] && [ "$(jq -r --arg j "$APPJTI" '.tokens[] | select(.tokenId==$j) | .status' <<<"$BODY")" = valid ] && ok=1
result "the token list shows both tokens as valid" "$ok" "valid=$n"

capi POST "/$CRED/tokens/$APPJTI/revoke" "$BOTH"
ok=0; [ "$STATUS" = 204 ] && ok=1; result "revoke one token -> 204" "$ok" "HTTP $STATUS"
until_gw /catalyx-test/core/status "$APPTOK" 403 catalyx-gateway; ok=$(( $? == 0 ))
result "the gateway refuses that token within seconds -> 403" "$ok" "HTTP $STATUS from $SOURCE"
expect "the credential's other token still passes"              /catalyx-test/core/status "$DIRECT" 401 catalyx-api
capi GET "/$CRED/tokens" "$BOTH"
ok=0; [ "$(jq -r --arg j "$APPJTI" '.tokens[] | select(.tokenId==$j) | .status' <<<"$BODY")" = revoked ] && ok=1
result "the token list marks it revoked" "$ok" ""

capi POST "/$CRED/secret" "$BOTH"
NEWSECRET="$(jq -r '.clientSecret // empty' <<<"$BODY")"
ok=0; [ "$STATUS" = 200 ] && [ -z "$(client_token "$CID" "$SECRET")" ] && [ -n "$(client_token "$CID" "$NEWSECRET")" ] && ok=1
result "new secret: the old one is refused, the new one works" "$ok" "HTTP $STATUS"

capi POST "/$CRED/revoke" "$BOTH"
ok=0; [ "$STATUS" = 200 ] && [ "$(jq -r .status <<<"$BODY")" = revoked ] && ok=1
result "revoke the credential -> revoked" "$ok" "HTTP $STATUS"
until_gw /catalyx-test/core/status "$DIRECT" 403 catalyx-gateway; ok=$(( $? == 0 ))
result "the gateway refuses all its tokens within seconds -> 403" "$ok" "HTTP $STATUS from $SOURCE"
ok=0; [ -z "$(client_token "$CID" "$NEWSECRET")" ] && ok=1
result "Keycloak gives it no new token" "$ok" ""
capi POST "/$CRED/token" "$BOTH"
ok=0; [ "$STATUS" = 409 ] && ok=1; result "nor does the app -> 409" "$ok" "HTTP $STATUS"
capi DELETE "/$CRED" "$BOTH"
ok=0; [ "$STATUS" = 409 ] && ok=1; result "delete waits until its last token expired -> 409" "$ok" "$(jq -r '.message // empty' <<<"$BODY")"

if [ -z "${SKIP_EXPIRY:-}" ]; then
  SHORT="$(token both1 catalyx-acceptance-expiry)"
  echo "  ...  waiting 18s for a 10s token to expire (the gateway allows 5s skew)"
  sleep 18
  expect "expired token -> 401" /catalyx-test/core/status "$SHORT" 401 catalyx-gateway
fi

echo
echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
