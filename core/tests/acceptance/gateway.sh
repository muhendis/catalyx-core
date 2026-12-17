#!/usr/bin/env bash
# API gateway acceptance tests: through the cluster's ingress to the Envoy gateway, to a
# published service. Same suite on every cluster; settings come from the installed release
# (core/tests/lib.sh). Needs testUsers=true (the test users). It publishes the services it needs through
# the API, as people do (D42): both1 asks, admin1 approves, so both1 may call them and dev1 may not;
# they are removed at the end. It also calls the sample app hello and makes, uses, limits, renews and
# revokes access tokens (D48: OAuth2 client credentials; a revoked one is deleted by the next run).
# --skip-owner leaves out the test that waits for the API's owner check (up to 5 minutes).
#   CATALYX_NAMESPACE=ai-platform-poc core/tests/acceptance/gateway.sh [--skip-expiry] [--skip-owner]
set -uo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
for a in "$@"; do case "$a" in --skip-expiry) SKIP_EXPIRY=1 ;; --skip-owner) SKIP_OWNER=1 ;; esac; done
. "$ROOT/core/tests/lib.sh"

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
[ "$(info testUsers)" = true ] || { echo "needs testUsers=true (the test users)" >&2; exit 2; }

DEV="$(token dev1)"; BOTH="$(token both1)"; NOROLE="$(token norole1)"
for u in DEV BOTH; do
  [ -n "${!u}" ] || { echo "could not get a token for $u — is Keycloak up and the password right?" >&2; exit 1; }
done

API="$APP_URL/api/gateway/services"
# api <method> <path under /api/gateway/services> <token> [json] -> STATUS, BODY
api() {
  local args=("${CURL[@]}" -o "$TMP/body" -w '%{http_code}' -X "$1" -H "Authorization: Bearer $3" "$API$2")
  [ -n "${4:-}" ] && args+=(-H 'Content-Type: application/json' --data "$4")
  STATUS="$("${args[@]}")"; BODY="$(cat "$TMP/body")"
}
# wait_for <path> <token-fn> <status>: the gateway polls the API every 3 s
wait_for() {
  local i; for i in $(seq 1 15); do call "$1" "$($2)"; [ "$STATUS" = "$3" ] && return 0; sleep 2; done; return 1
}
dev_token() { token dev1; }
both_token() { token both1; }
STAMP="$(date +%s)"
TA="acc-$STAMP-a"   # forwards to the API: the service gets the caller's token and checks it too
TL="acc-$STAMP-l"   # hello behind a limit of 3 requests a minute
REMOVE=("$TA" "$TL")
cleanup() {
  local a t; t="$(token admin1)"
  for a in "${REMOVE[@]}"; do api DELETE "/$a" "$t" >/dev/null 2>&1; done
  rm -rf "$TMP"
}
trap cleanup EXIT

echo "Test services: published through the API as people do, removed at the end"
# Earlier runs' leftovers first (a run that was stopped).
api GET "" "$BOTH"
for old in $(jq -r '.services[]? | select(.name | startswith("acc-")) | .name' <<<"$BODY"); do api DELETE "/$old" "$BOTH"; done
api POST "" "$BOTH" "{\"name\":\"$TA\",\"url\":\"http://catalyx-api.$NAMESPACE.svc.cluster.local:8080/api/\",\"description\":\"acceptance test\",\"requestsPerMinute\":0}"; a=$STATUS
api POST "" "$BOTH" "{\"name\":\"$TL\",\"url\":\"http://catalyx-hello.$NAMESPACE.svc.cluster.local:8080/\",\"description\":\"acceptance test\",\"requestsPerMinute\":3}"; b=$STATUS
ADMIN="$(token admin1)"
api POST "/$TA/approve" "$ADMIN"; c=$STATUS; api POST "/$TL/approve" "$ADMIN"; d=$STATUS
BOTH="$(token both1)"   # a new token carries their audiences
wait_for "/$TA/core/status" both_token 200
ok=0; [ "$a$b$c$d" = 201201200200 ] && [ "$STATUS" = 200 ] && ok=1
result "both1 publishes $TA and $TL, admin1 approves them" "$ok" "$a $b $c $d, then HTTP $STATUS"
claims() { local p; p="$(cut -d. -f2 <<<"$1" | tr '_-' '/+')"; while [ $(( ${#p} % 4 )) -ne 0 ]; do p="$p="; done; base64 -d <<<"$p" 2>/dev/null; }
aud="$(claims "$BOTH" | jq -c '.aud' 2>/dev/null)"

echo "Routing"
expect "gateway root answers (up check, no token)"              /                         ""     200 catalyx-gateway
expect "unknown service -> 404"                                 /no-such-service/x        ""     404 catalyx-gateway
expect "path traversal stays in the gateway (../)"              /$TA/../nope/x  "$BOTH" 404 catalyx-gateway --path-as-is

echo "Tokens (checked by the gateway, before the service)"
expect "missing token -> 401"                                   /$TA/core/status ""          401 catalyx-gateway
expect "garbage token -> 401"                                   /$TA/core/status "not.a.jwt" 401 catalyx-gateway
TAMPERED="${BOTH%.*}.$(printf '%s' "${BOTH##*.}" | rev)"
expect "bad signature -> 401"                                   /$TA/core/status "$TAMPERED" 401 catalyx-gateway

echo "Per-service permission (role invoke of the service's Keycloak client)"
expect "user without the service's role -> 403"                 /$TA/core/status "$DEV"  403 catalyx-gateway
expect "user with the role -> 200 from the service"             /$TA/core/status "$BOTH" 200 other
ok=0; [ "$(jq -r '.username // empty' <<<"$BODY" 2>/dev/null)" = both1 ] && ok=1
result "the service got the caller's token and checked it too" "$ok" "username=$(jq -r '.username // "?"' <<<"$BODY" 2>/dev/null) aud=$aud"
expect "the service's own role check still applies (Rust 403)"  /$TA/models/status "$BOTH" 403 catalyx-api

echo "Rate limit ($TL: 3 requests a minute per gateway pod)"
codes=""; for _ in 1 2 3 4 5 6 7 8; do
  call "/$TL/" "$BOTH" -D "$TMP/headers"; codes="$codes $STATUS"
  [ "$STATUS" = 429 ] && LIMITED="$SOURCE|$(tr -d '\r' <"$TMP/headers" | awk -F': ' 'tolower($1)=="x-catalyx-limit" {print $2}')"
done
ok=0; [[ "$codes" == *429* ]] && [ "${LIMITED:-}" = "catalyx-gateway|app" ] && ok=1
result "over the limit -> 429 from the gateway (x-catalyx-limit: app)" "$ok" "codes:$codes"
expect "other services keep their own limit"                    /$TA/core/status "$BOTH" 200 other

echo "Published from the app (D42): a developer asks, an admin approves, the gateway serves it"
SVC="acc-$STAMP-p"; REMOVE+=("$SVC")
TARGET="http://catalyx-api.$NAMESPACE.svc.cluster.local:8080/api/"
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
api DELETE "/hello" "$BOTH"
ok=0; [ "$STATUS" = 409 ] && ok=1; result "a service from values.yaml (hello) cannot be removed -> 409" "$ok" "HTTP $STATUS"

echo "Sample app hello (D44): installed with Catalyx, every developer may call it"
expect "no token -> 401 from the gateway"                       /hello/                   ""        401 catalyx-gateway
expect "user without a Catalyx role -> 403 from the gateway"    /hello/                   "$NOROLE" 403 catalyx-gateway
call /hello/ "$DEV"
ok=0; [ "$STATUS" = 200 ] && [ "$(jq -r .message <<<"$BODY")" = "hello world" ] && [ "$(jq -r .caller.user <<<"$BODY")" = dev1 ] && ok=1
result "developer -> 200 hello world, and hello saw who called" "$ok" "HTTP $STATUS $(jq -c '{message,caller}' <<<"$BODY" 2>/dev/null)"
call /hello/hello/catalyx "$DEV"
ok=0; [ "$(jq -r .message <<<"$BODY")" = "hello, catalyx" ] && ok=1; result "GET /hello/{name}" "$ok" "$(jq -r .message <<<"$BODY" 2>/dev/null)"
call /hello/echo "$DEV" -X POST -H 'Content-Type: application/json' --data '{"a":1}'
ok=0; [ "$(jq -c .youSent <<<"$BODY")" = '{"a":1}' ] && ok=1; result "POST /echo answers what it got" "$ok" "HTTP $STATUS"

echo "Access tokens (D48): made in the app; the program gets its JWT from Keycloak (client credentials)"
CAPI="$APP_URL/api/credentials"
# capi <method> <path under /api/credentials> <token> [json] -> STATUS, BODY
capi() {
  local args=("${CURL[@]}" -o "$TMP/body" -w '%{http_code}' -X "$1" -H "Authorization: Bearer $3" "$CAPI$2")
  [ -n "${4:-}" ] && args+=(-H 'Content-Type: application/json' --data "$4")
  STATUS="$("${args[@]}")"; BODY="$(cat "$TMP/body")"
}
# cc <client id> <secret> -> CC_STATUS, CC_BODY, JWT: what a program does at the token URL
cc() {
  CC_STATUS="$("${CURL[@]}" -o "$TMP/cc" -w '%{http_code}' -X POST "$TOKEN_URL" --data-urlencode grant_type=client_credentials \
    --data-urlencode "client_id=$1" --data-urlencode "client_secret=$2")"
  CC_BODY="$(cat "$TMP/cc")"; JWT="$(jq -r '.access_token // empty' <<<"$CC_BODY" 2>/dev/null)"
}
# A revoked token stays listed until the last JWT made for it expired; earlier runs' leftovers
# (these tests and the e2e tests) go now.
for who in "$DEV" "$BOTH"; do
  capi GET "" "$who"
  for old in $(jq -r '.credentials[]? | select(.name | startswith("acc-") or startswith("e2e-")) | "\(.name):\(.status)"' <<<"$BODY"); do
    [ "${old#*:}" = active ] && capi POST "/${old%%:*}/revoke" "$who"
    capi DELETE "/${old%%:*}" "$who"
  done
done
TOK="acc-$(date +%s)"
req() { echo "{\"name\":\"$1\",\"services\":[$2],\"validDays\":$3,\"description\":\"acceptance test\"}"; }

capi POST "" "$NOROLE" "$(req "$TOK" '"hello"' 1)"
ok=0; [ "$STATUS" = 403 ] && ok=1; result "user without a Catalyx role cannot make one" "$ok" "HTTP $STATUS"
capi POST "" "$DEV" "$(req "$TOK" "\"$TA\"" 1)"
ok=0; [ "$STATUS" = 403 ] && ok=1; result "nor for an app they may not call (dev1, $TA)" "$ok" "HTTP $STATUS $(jq -r '.message // empty' <<<"$BODY")"
capi POST "" "$DEV" "$(req "$TOK" '"hello"' 1)"
CID="$(jq -r '.clientId // empty' <<<"$BODY")"; SECRET="$(jq -r '.clientSecret // empty' <<<"$BODY")"
ok=0; [ "$STATUS" = 201 ] && [ "$CID" = "cred-$TOK" ] && [ ${#SECRET} -ge 20 ] && [ "$(jq -r .tokenUrl <<<"$BODY")" = "$TOKEN_URL" ] && ok=1
result "dev1 makes $TOK for hello -> client ID, secret (once), token URL" "$ok" "HTTP $STATUS $CID"
capi GET "" "$DEV"
ok=0; ! grep -q "$SECRET" <<<"$BODY" && [ "$(jq -r --arg n "$TOK" '.credentials[] | select(.name==$n) | .status' <<<"$BODY")" = active ] && ok=1
result "the list shows it, never the secret" "$ok" ""

cc "$CID" "$SECRET"; FIRST="$JWT"
life="$(claims "$JWT" | jq -r '(.exp - .iat)' 2>/dev/null)"
ok=0; [ "$CC_STATUS" = 200 ] && [ "$(claims "$JWT" | jq -r .azp)" = "$CID" ] && [ "$life" = 300 ] && ok=1
result "the program gets a 5-minute JWT from Keycloak with them" "$ok" "HTTP $CC_STATUS azp=$(claims "$JWT" | jq -r '.azp // "?"' 2>/dev/null) life=${life:-?}s"
call /hello/ "$JWT"
ok=0; [ "$STATUS" = 200 ] && [ "$(jq -r .caller.client <<<"$BODY")" = "$CID" ] && ok=1
result "the JWT calls hello -> 200; hello sees the token's client" "$ok" "HTTP $STATUS client=$(jq -r '.caller.client // "?"' <<<"$BODY" 2>/dev/null)"
expect "an app it was not made for -> 403"                      /$TA/core/status "$JWT" 403 catalyx-gateway
cc "$CID" "wrong-$SECRET"
ok=0; [ "$CC_STATUS" = 401 ] && [ -z "$JWT" ] && ok=1; result "a wrong secret gets no JWT (Keycloak 401)" "$ok" "HTTP $CC_STATUS $(jq -r '.error // empty' <<<"$CC_BODY" 2>/dev/null)"
used=null; for _ in $(seq 1 12); do
  capi GET "" "$DEV"; used="$(jq -r --arg n "$TOK" '.credentials[] | select(.name==$n) | .lastUsedAt' <<<"$BODY")"
  [ "$used" != null ] && break; sleep 5
done
ok=0; [ "$used" != null ] && ok=1; result "the list shows when it last got a JWT (Keycloak's events)" "$ok" "$used"

capi POST "/$TOK/secret" "$DEV"
NEW="$(jq -r '.clientSecret // empty' <<<"$BODY")"
ok=0; [ "$STATUS" = 200 ] && [ -n "$NEW" ] && [ "$NEW" != "$SECRET" ] && ok=1; result "the owner makes a new secret -> shown once" "$ok" "HTTP $STATUS"
cc "$CID" "$SECRET"; a=$CC_STATUS; cc "$CID" "$NEW"; b=$CC_STATUS; NEWJWT="$JWT"
ok=0; [ "$a" = 401 ] && [ "$b" = 200 ] && ok=1; result "  ...the old secret stops at once, the new one works" "$ok" "old $a, new $b"
call /hello/ "$FIRST"
ok=0; [ "$STATUS" = 200 ] && ok=1; result "  ...a JWT made with the old one lives out its minutes" "$ok" "HTTP $STATUS"

capi POST "/$TOK/revoke" "$DEV"
ok=0; [ "$STATUS" = 200 ] && [ "$(jq -r .status <<<"$BODY")" = revoked ] && ok=1
result "the owner revokes it -> revoked" "$ok" "HTTP $STATUS"
cc "$CID" "$NEW"
ok=0; [[ "$CC_STATUS" == 4* ]] && [ -z "$JWT" ] && ok=1; result "  ...Keycloak gives it no new JWT" "$ok" "HTTP $CC_STATUS $(jq -r '.error_description // .error // empty' <<<"$CC_BODY" 2>/dev/null)"
for _ in $(seq 1 10); do call /hello/ "$NEWJWT"; [ "$STATUS" = 403 ] && break; sleep 1; done
ok=0; [ "$STATUS" = 403 ] && [ "$SOURCE" = catalyx-gateway ] && ok=1
result "  ...and the gateway refuses the JWTs it has, within seconds" "$ok" "HTTP $STATUS from $SOURCE"
capi DELETE "/$TOK" "$DEV"
ok=0; [ "$STATUS" = 409 ] && ok=1; result "delete waits until its last JWT expired -> 409" "$ok" "$(jq -r '.message // empty' <<<"$BODY")"
capi POST "/$TOK/secret" "$DEV"
ok=0; [ "$STATUS" = 409 ] && ok=1; result "a revoked token gets no new secret -> 409" "$ok" "HTTP $STATUS"

capi POST "" "$BOTH" "$(req "$TOK-n" "\"hello\",\"$TA\"" 0)"
cc "$(jq -r '.clientId // empty' <<<"$BODY")" "$(jq -r '.clientSecret // empty' <<<"$BODY")"
ok=0; [ "$STATUS" = 201 ] && [ "$(jq -r .credential.expiresAt <<<"$BODY")" = null ] && ok=1
result "a token with no end date (both1, two apps)" "$ok" "HTTP $STATUS"
call /$TA/core/status "$JWT"; a=$STATUS; call /hello/ "$JWT"
ok=0; [ "$a" = 401 ] && [ "$STATUS" = 200 ] && ok=1
result "  ...passes the gateway to both apps" "$ok" "$TA $a (the API's own check), hello $STATUS"
capi POST "/$TOK-n/revoke" "$BOTH"; capi GET "" "$DEV"
ok=0; ! jq -e --arg n "$TOK-n" '.credentials[] | select(.name==$n)' <<<"$BODY" >/dev/null && ok=1
result "another developer does not see it" "$ok" ""

# Each token's own requests a minute (600 unless its maker picks another; 0 = none of its own),
# counted by the gateway per client ID over every app.
capi GET "" "$DEV"
ok=0; [ "$(jq -r --arg n "$TOK" '.credentials[] | select(.name==$n) | .requestsPerMinute' <<<"$BODY")" = 600 ] && ok=1
result "a token gets 600 requests a minute unless its maker picks another" "$ok" ""
capi POST "" "$DEV" "{\"name\":\"$TOK-r\",\"services\":[\"hello\"],\"validDays\":1,\"requestsPerMinute\":3}"
ok=0; [ "$STATUS" = 201 ] && [ "$(jq -r .credential.requestsPerMinute <<<"$BODY")" = 3 ] && ok=1
result "dev1 makes one with 3 requests a minute" "$ok" "HTTP $STATUS"
cc "$(jq -r '.clientId // empty' <<<"$BODY")" "$(jq -r '.clientSecret // empty' <<<"$BODY")"
sleep 5   # the gateway polls its limits every 3 s
codes=""; for i in 1 2 3 4 5; do call /hello/ "$JWT" -D "$TMP/headers"; codes="$codes $STATUS"; done
ok=0; [ "$codes" = " 200 200 200 429 429" ] && [ "$SOURCE" = catalyx-gateway ] && ok=1
result "over its limit -> 429 from the gateway" "$ok" "codes:$codes"
hdr() { tr -d '\r' <"$TMP/headers" | awk -F': ' -v h="$1" 'tolower($1)==h {print $2}'; }
ok=0; [ "$(hdr x-catalyx-limit)" = access-token ] && [ -n "$(hdr x-ratelimit-reset)" ] && ok=1
result "  ...saying which limit, and when it refills" "$ok" "x-catalyx-limit: $(hdr x-catalyx-limit), x-ratelimit-reset: $(hdr x-ratelimit-reset)"
call /hello/ "$DEV"
ok=0; [ "$STATUS" = 200 ] && ok=1; result "  ...other callers of the same app go on" "$ok" "HTTP $STATUS"
capi POST "" "$DEV" "{\"name\":\"$TOK-x\",\"services\":[\"hello\"],\"requestsPerMinute\":100001}"
ok=0; [ "$STATUS" = 400 ] && ok=1; result "more than 100000 a minute -> 400" "$ok" "HTTP $STATUS"
capi POST "/$TOK-r/revoke" "$DEV"

if [ -z "${SKIP_OWNER:-}" ]; then
echo "Access tokens end with their owner's access (D44, D48): the API checks every 5 minutes"
# Keycloak's admin API takes tokens of its own admin clients; admin1 manages users of realm catalyx.
KCA="$ID_URL/admin/realms/catalyx"
kc() { # method path [json] -> KC_STATUS, KC_BODY (as admin1)
  local args=("${CURL[@]}" -o "$TMP/kc" -w '%{http_code}' -X "$1" "$KCA$2" -H "Authorization: Bearer $(token admin1 admin-cli)")
  [ -n "${3:-}" ] && args+=(-H 'Content-Type: application/json' --data "$3")
  KC_STATUS="$("${args[@]}")"; KC_BODY="$(cat "$TMP/kc")"
}
client_uuid() { kc GET "/clients?clientId=$1"; jq -r '.[0].id // empty' <<<"$KC_BODY"; }
role_json() { kc GET "/clients/$1/roles/$2"; jq -c '[{id, name}]' <<<"$KC_BODY"; }
API_UUID="$(client_uuid catalyx-api)"; TEST_UUID="$(client_uuid "svc-$TA")"
DEV_ROLE="$(role_json "$API_UUID" catalyx-developer)"; ADMIN_ROLE="$(role_json "$API_UUID" catalyx-admin)"
INVOKE_ROLE="$(role_json "$TEST_UUID" invoke)"
kc GET '/users?username=dev1&exact=true'; DEV_ID="$(jq -r '.[0].id' <<<"$KC_BODY")"
O="acc-$(date +%s)"   # one name stem for this run's users, tokens and service
USERS=()
new_user() { # name role-json -> NEW_ID; a throwaway account of this run, deleted at the end
  kc POST /users "{\"username\":\"$1\",\"email\":\"$1@catalyx.test\",\"firstName\":\"Acc\",\"lastName\":\"Test\",\"enabled\":true,\"emailVerified\":true,\"credentials\":[{\"type\":\"password\",\"value\":\"$CATALYX_TEST_PASSWORD\",\"temporary\":false}]}"
  kc GET "/users?username=$1&exact=true"; NEW_ID="$(jq -r '.[0].id // empty' <<<"$KC_BODY")"
  USERS+=("$NEW_ID"); kc POST "/users/$NEW_ID/role-mappings/clients/$API_UUID" "$2"
}
DEV_INVOKE=""
owner_cleanup() {
  local id; for id in "${USERS[@]}"; do [ -n "$id" ] && kc DELETE "/users/$id"; done
  [ -n "$DEV_INVOKE" ] && kc DELETE "/users/$DEV_ID/role-mappings/clients/$TEST_UUID" "$INVOKE_ROLE"
  [ -n "${OSVC:-}" ] && api DELETE "/$OSVC" "$(token admin1)" >/dev/null 2>&1
}
trap 'owner_cleanup >/dev/null 2>&1; cleanup' EXIT

# Five tokens whose owner then loses access, and one whose owner keeps it.
new_user "$O-off" "$DEV_ROLE"; OFF_ID="$NEW_ID"
new_user "$O-del" "$DEV_ROLE"; DEL_ID="$NEW_ID"
new_user "$O-adm" "$ADMIN_ROLE"; ADM_ID="$NEW_ID"
kc POST "/users/$DEV_ID/role-mappings/clients/$TEST_UUID" "$INVOKE_ROLE"; [ "$KC_STATUS" = 204 ] && DEV_INVOKE=1
OSVC="$O-svc"
api POST "" "$DEV" "{\"name\":\"$OSVC\",\"url\":\"http://catalyx-hello.$NAMESPACE.svc.cluster.local:8080/\",\"description\":\"acceptance test\",\"requestsPerMinute\":0,\"timeoutSeconds\":10}"
api POST "/$OSVC/approve" "$(token admin1)"
declare -A MADE   # token name -> "owner token|apps"
MADE=(
  ["$O-off"]="$(token "$O-off")|\"hello\""
  ["$O-del"]="$(token "$O-del")|\"hello\""
  ["$O-adm"]="$(token "$O-adm")|\"$TA\""
  ["$O-inv"]="$(token dev1)|\"$TA\""
  ["$O-svc"]="$(token dev1)|\"$OSVC\""
  ["$O-keep"]="$(token both1)|\"hello\""
)
made=0; for n in "${!MADE[@]}"; do
  capi POST "" "${MADE[$n]%%|*}" "$(req "$n" "${MADE[$n]#*|}" 1)"; [ "$STATUS" = 201 ] && made=$((made + 1))
  [ "$n" = "$O-off" ] && OFF_ID_SECRET="$(jq -r '"\(.clientId) \(.clientSecret)"' <<<"$BODY")"
done
ok=0; [ "$made" = 6 ] && ok=1
result "six access tokens made (two new developers, a new admin, dev1, both1)" "$ok" "$made of 6"
cc $OFF_ID_SECRET; call /hello/ "$JWT"
ok=0; [ "$CC_STATUS$STATUS" = 200200 ] && ok=1; result "  ...one of them works before" "$ok" "token $CC_STATUS, hello $STATUS"

# Their owners lose access in each way the API looks for.
kc GET "/users/$OFF_ID"; kc PUT "/users/$OFF_ID" "$(jq -c '.enabled = false' <<<"$KC_BODY")"; a=$KC_STATUS
kc DELETE "/users/$DEL_ID"; b=$KC_STATUS
kc DELETE "/users/$ADM_ID/role-mappings/clients/$API_UUID" "$ADMIN_ROLE"; c=$KC_STATUS
kc DELETE "/users/$DEV_ID/role-mappings/clients/$TEST_UUID" "$INVOKE_ROLE"; d=$KC_STATUS; DEV_INVOKE=""
api DELETE "/$OSVC" "$(token admin1)"; e=$STATUS; OSVC=""
ok=0; [ "$a$b$c$d$e" = 204204204204204 ] && ok=1
result "owner disabled, owner deleted, admin role, invoke and app taken away" "$ok" "$a $b $c $d $e"

echo "  ...  waiting for the API's owner check (every 5 minutes)"
want() { case "$1" in
  "$O-off") echo "the owner's account is disabled" ;;
  "$O-del") echo "the owner's account was deleted" ;;
  "$O-adm") echo "the owner is no longer a Catalyx admin" ;;
  "$O-inv") echo "the owner may no longer call $TA" ;;
  "$O-svc") echo "$O-svc is no longer published" ;;
esac; }
waited=0
while :; do
  capi GET "" "$(token both1)"   # an admin sees every token
  left="$(jq -r --arg o "$O-" '[.credentials[] | select((.name | startswith($o)) and .status == "active")] | length' <<<"$BODY")"
  [ "$left" = 1 ] || [ "$waited" -ge 330 ] && break
  sleep 10; waited=$((waited + 10))
done
for n in "$O-off" "$O-del" "$O-adm" "$O-inv" "$O-svc"; do
  got="$(jq -r --arg n "$n" '.credentials[] | select(.name==$n) | "\(.status)|\(.revokedBy)|\(.revokedReason)"' <<<"$BODY")"
  ok=0; [ "$got" = "revoked|catalyx|$(want "$n")" ] && ok=1
  result "  ${n#"$O-"}: revoked by Catalyx, saying why" "$ok" "${got:-not listed} (${waited}s)"
done
got="$(jq -r --arg n "$O-keep" '.credentials[] | select(.name==$n) | .status' <<<"$BODY")"
ok=0; [ "$got" = active ] && ok=1; result "  the token whose owner kept access stays active" "$ok" "$got"
cc $OFF_ID_SECRET
ok=0; [[ "$CC_STATUS" == 4* ]] && [ -z "$JWT" ] && ok=1
result "  the disabled owner's token gets no new JWT" "$ok" "HTTP $CC_STATUS $(jq -r '.error_description // .error // empty' <<<"$CC_BODY" 2>/dev/null)"
capi POST "/$O-keep/revoke" "$(token both1)"
fi

if [ -z "${SKIP_EXPIRY:-}" ]; then
  SHORT="$(token both1 catalyx-acceptance-expiry)"
  echo "  ...  waiting 18s for a 10s token to expire (the gateway allows 5s skew)"
  sleep 18
  expect "expired token -> 401" /$TA/core/status "$SHORT" 401 catalyx-gateway
fi

echo
echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
