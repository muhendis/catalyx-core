#!/usr/bin/env bash
# API acceptance tests. Same suite on every cluster; settings
# come from the installed release (core/tests/lib.sh).
#   CATALYX_NAMESPACE=ai-platform-poc core/tests/acceptance/api.sh [--skip-expiry]
set -uo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
[ "${1:-}" = --skip-expiry ] && SKIP_EXPIRY=1
. "$ROOT/core/tests/lib.sh"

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

# Who produced a 401: the Rust API marks its JSON errors with source=catalyx-api,
# so a 401 from anything in front of it (ingress, router) does not count.
source_of_401() {
  if [ "$(jq -r '.source? // empty' <<<"$BODY" 2>/dev/null)" = catalyx-api ]; then echo api; else echo other; fi
}

expect() { # name path token status
  call "$2" "$3"
  result "$1" "$([ "$STATUS" = "$4" ] && echo 1 || echo 0)" "HTTP $STATUS (want $4)"
}

expect_401() { # name path token
  call "$2" "$3"
  local from; from="$(source_of_401)"
  local ok=0; [ "$STATUS" = 401 ] && [ "$from" = api ] && ok=1
  result "$1" "$ok" "HTTP $STATUS from $from (want 401 from api)"
}

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

echo "Catalyx acceptance — $ENVIRONMENT ($APP_URL)"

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
expect "admin -> /api/core/status (admin includes developer)" /api/core/status "$ADMIN" 200
expect "both roles -> /api/core/status"                 /api/core/status  "$BOTH"   200
expect "both roles -> /api/admin/status"                /api/admin/status "$BOTH"   200
expect "no role -> /api/core/status"                    /api/core/status  "$NOROLE" 403

echo "Systems (D71)"
expect_401 "no token -> /api/systems"                    /api/systems ""
call /api/systems "$NOROLE"
ok=0; [ "$STATUS" = 403 ] && [ "$(jq -r .source <<<"$BODY")" = catalyx-api ] && ok=1
result "no role -> /api/systems (Rust 403)" "$ok" "HTTP $STATUS from $(jq -r '.source // "?"' <<<"$BODY" 2>/dev/null)"
SYSTEM_IDS='["api","keycloak","gateway","database","kubernetes","kubeflow","models","litellm","observability"]'
call /api/systems "$DEV"
ok=0; [ "$STATUS" = 200 ] && jq -e --argjson ids "$SYSTEM_IDS" '[.systems[].id] == $ids' <<<"$BODY" >/dev/null 2>&1 && ok=1
result "developer -> /api/systems: every system, in order" "$ok" "HTTP $STATUS $(jq -c '[.systems[] | "\(.id)=\(.state)"]' <<<"$BODY" 2>/dev/null)"
ok=0; jq -e 'all(.systems[]; .details == [] and .url == null and (.state | IN("ok", "down", "off")) and (.summary | length > 0))' <<<"$BODY" >/dev/null 2>&1 && ok=1
result "developer gets states and summaries, no addresses or details" "$ok" ""
ok=0; jq -e '.systems | map(select(.id == "api" or .id == "keycloak")) | all(.state == "ok")' <<<"$BODY" >/dev/null 2>&1 && ok=1
result "the API and Keycloak are ok" "$ok" ""
call /api/systems "$ADMIN"
ok=0; [ "$STATUS" = 200 ] && jq -e --argjson ids "$SYSTEM_IDS" '[.systems[].id] == $ids
  and (.systems[] | select(.id == "api") | .details | map(.[0]) | index("Commit") != null)
  and (.systems[] | select(.id == "keycloak") | .url | startswith("https://"))' <<<"$BODY" >/dev/null 2>&1 && ok=1
result "admin -> /api/systems: details and addresses too" "$ok" "HTTP $STATUS api: $(jq -c '.systems[0].details' <<<"$BODY" 2>/dev/null)"
down="$(jq -r '[.systems[] | select(.state == "down") | "\(.id): \(.summary)"] | join("; ")' <<<"$BODY" 2>/dev/null)"
result "no system of this install is down" "$([ -z "$down" ] && echo 1 || echo 0)" "$down"

echo "Logs (D58)"
call /api/core/status "$DEV"
rid="$(awk 'tolower($1)=="x-request-id:"{print $2}' "$TMP/headers" | tr -d '\r')"
result "every answer carries a request id" "$([[ "$rid" =~ ^[0-9a-f]{32}$ ]] && echo 1 || echo 0)" "x-request-id: ${rid:-none}"
given="acc-$(date +%s)-$RANDOM"
"${CURL[@]}" -o /dev/null -D "$TMP/headers" -H "x-request-id: $given" -H "Authorization: Bearer $DEV" "$APP_URL/api/core/status?probe=secret-$given"
rid="$(awk 'tolower($1)=="x-request-id:"{print $2}' "$TMP/headers" | tr -d '\r')"
result "a caller's request id is kept" "$([ "$rid" = "$given" ] && echo 1 || echo 0)" "x-request-id: ${rid:-none}"
# The API's line for it: JSON, the caller, the route, the status; never the query string.
line=""
for _ in 1 2 3 4 5; do
  line="$(kubectl -n "$NAMESPACE" logs -l app.kubernetes.io/name=catalyx-api --since=2m --tail=-1 2>/dev/null | grep -F "\"request_id\":\"$given\"" | head -1)"
  [ -n "$line" ] && break; sleep 2
done
ok=0; jq -e '.target=="catalyx::http" and .status==200 and .span.user=="dev1" and .span.route=="/api/core/status"' <<<"$line" >/dev/null 2>&1 && ok=1
result "the API logs it as one JSON line with the caller" "$ok" "$(jq -c '{status, user: .span.user, route: .span.route}' <<<"$line" 2>/dev/null || echo none)"
result "the query string is not logged" "$(grep -q "secret-$given" <<<"$line" && echo 0 || echo 1)" ""

echo "Permissions (a Catalyx admin grants catalyx-model-host in Keycloak)"
KC_ADMIN="$ID_URL/admin/realms/catalyx"
# Keycloak's admin API accepts tokens from its own admin clients (admin-cli here, the admin
# console in a browser), not from application clients such as catalyx-acceptance.
KC_TOKEN_ADMIN="$(token admin1 admin-cli)"; KC_TOKEN_NOROLE="$(token norole1 admin-cli)"
kc() { # method path token [json body] -> sets KC_STATUS, body in $TMP/kc
  local args=("${CURL[@]}" -o "$TMP/kc" -w '%{http_code}' -X "$1" "$KC_ADMIN$2" -H "Authorization: Bearer $3")
  [ -n "${4:-}" ] && args+=(-H 'Content-Type: application/json' --data "$4")
  KC_STATUS="$("${args[@]}")"
}
expect "developer without the permission -> /api/models/status" /api/models/status "$DEV" 403
kc GET '/users?username=dev1&exact=true' "$KC_TOKEN_ADMIN"; DEV_ID="$(jq -r '.[0].id // empty' "$TMP/kc")"
kc GET '/clients?clientId=catalyx-api' "$KC_TOKEN_ADMIN";   API_ID="$(jq -r '.[0].id // empty' "$TMP/kc")"
kc GET "/clients/$API_ID/roles/catalyx-model-host" "$KC_TOKEN_ADMIN"; ROLE="$(jq -c '[{id, name}]' "$TMP/kc" 2>/dev/null)"
ok=0; [ -n "$DEV_ID" ] && [ -n "$API_ID" ] && [ "$KC_STATUS" = 200 ] && ok=1
result "admin finds the user and the permission in Keycloak" "$ok" "HTTP $KC_STATUS"
MAPPING="/users/$DEV_ID/role-mappings/clients/$API_ID"
GRANTED=""; revoke() { [ -n "$GRANTED" ] && kc DELETE "$MAPPING" "$KC_TOKEN_ADMIN" "$ROLE"; GRANTED=""; }
trap 'revoke; rm -rf "$TMP"' EXIT
kc POST "$MAPPING" "$KC_TOKEN_NOROLE" "$ROLE"
result "user outside catalyx-admins cannot grant (Keycloak 403)" "$([ "$KC_STATUS" = 403 ] && echo 1 || echo 0)" "HTTP $KC_STATUS"
kc POST "$MAPPING" "$KC_TOKEN_ADMIN" "$ROLE"; [ "$KC_STATUS" = 204 ] && GRANTED=1
result "admin grants catalyx-model-host to dev1" "$([ "$KC_STATUS" = 204 ] && echo 1 || echo 0)" "HTTP $KC_STATUS"
expect "dev1 with a new token -> /api/models/status" /api/models/status "$(token dev1)" 200
kc DELETE "$MAPPING" "$KC_TOKEN_ADMIN" "$ROLE"; [ "$KC_STATUS" = 204 ] && GRANTED=""
result "admin revokes catalyx-model-host" "$([ "$KC_STATUS" = 204 ] && echo 1 || echo 0)" "HTTP $KC_STATUS"
expect "dev1 with a new token -> /api/models/status (revoked)" /api/models/status "$(token dev1)" 403

echo "Tokens"
expect_401 "missing token -> 401"  /api/core/status ""
expect_401 "garbage token -> 401"  /api/core/status "not.a.jwt"
# Flip the signature: well-formed JWT, wrong signature.
TAMPERED="${DEV%.*}.$(printf '%s' "${DEV##*.}" | rev)"
expect_401 "bad signature -> 401"  /api/core/status "$TAMPERED"
if [ -z "${SKIP_EXPIRY:-}" ]; then
  SHORT="$(token dev1 catalyx-acceptance-expiry)"
  echo "  ...  waiting 18s for a 10s token to expire (the API allows 5s skew)"
  sleep 18
  expect_401 "expired token -> 401" /api/core/status "$SHORT"
fi

echo "Build identity"
echo "  environment=$(jq -r .environment <<<"$ADMIN_BODY")  version=$(jq -r .version <<<"$ADMIN_BODY")  commit=$(jq -r .commit <<<"$ADMIN_BODY")  jwks=$(jq -r .core.keycloak_jwks <<<"$ADMIN_BODY")"

echo
echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
