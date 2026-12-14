#!/usr/bin/env bash
# Identity-only checks, for environments where api/web are not deployed yet
# (OpenShift phase 1). Verifies Keycloak is reachable on its public host and
# issues tokens with the issuer, audience and roles the API expects.
#   tests/acceptance/identity.sh --env openshift
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ENV_NAME=openshift
[ "${1:-}" = --env ] && ENV_NAME="$2"

set -a
. "$ROOT/.build/env-$ENV_NAME" || { echo "missing .build/env-$ENV_NAME" >&2; exit 2; }
. "$ROOT/.env"
set +a

CURL=(curl -sS --max-time 15)
[ -n "${CA_CERT:-}" ] && CURL+=(--cacert "$CA_CERT")
REALM="$ID_URL/realms/catalyx"

pass=0; fail=0
result() {
  if [ "$2" = 1 ]; then printf '  \033[32mPASS\033[0m  %-52s %s\n' "$1" "$3"; pass=$((pass + 1))
  else printf '  \033[31mFAIL\033[0m  %-52s %s\n' "$1" "$3"; fail=$((fail + 1)); fi
}
claims() { # decode the JWT payload (base64url, unpadded)
  local p; p="$(cut -d. -f2 <<<"$1" | tr '_-' '/+')"
  while [ $(( ${#p} % 4 )) -ne 0 ]; do p="$p="; done
  base64 -d <<<"$p" 2>/dev/null
}
token() {
  "${CURL[@]}" -X POST "$REALM/protocol/openid-connect/token" \
    --data-urlencode grant_type=password --data-urlencode client_id=catalyx-acceptance \
    --data-urlencode "username=$1" --data-urlencode "password=$CATALYX_TEST_PASSWORD" | jq -r '.access_token // empty'
}

echo "Catalyx identity checks — $ENV_NAME ($ID_URL)"

disc="$("${CURL[@]}" "$REALM/.well-known/openid-configuration")"
iss="$(jq -r .issuer <<<"$disc" 2>/dev/null)"
result "OIDC discovery over HTTPS" "$([ -n "$iss" ] && echo 1 || echo 0)" "issuer=$iss"
result "issuer is the public identity URL" "$([ "$iss" = "$REALM" ] && echo 1 || echo 0)" "want $REALM"

for case in "dev1:catalyx-developer" "admin1:catalyx-admin" "both1:catalyx-developer,catalyx-admin" "norole1:"; do
  user="${case%%:*}"; want="${case#*:}"
  t="$(token "$user")"
  if [ -z "$t" ]; then result "$user gets a token" 0 "no token"; continue; fi
  c="$(claims "$t")"
  aud_ok="$(jq -r '[.aud] | flatten | index("catalyx-api") != null' <<<"$c" 2>/dev/null)"
  roles="$(jq -r '(.resource_access["catalyx-api"].roles // []) | sort | join(",")' <<<"$c" 2>/dev/null)"
  want_sorted="$(tr ',' '\n' <<<"$want" | sort | paste -sd, -)"
  ok=0; [ "$aud_ok" = true ] && [ "$roles" = "$want_sorted" ] && ok=1
  result "$user token: aud catalyx-api, roles [$want]" "$ok" "aud=$aud_ok roles=[$roles]"
done

code="$("${CURL[@]}" -o /dev/null -w '%{http_code}' "$ID_URL/admin/master/console/")"
result "Keycloak admin console reachable" "$([ "$code" = 200 ] && echo 1 || echo 0)" "HTTP $code"

echo; echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
