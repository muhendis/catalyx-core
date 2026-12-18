#!/usr/bin/env bash
# shellcheck disable=SC2329  # the wait conditions run through until_ok
# Workspaces acceptance tests (D57, docs/workspaces.md). Needs workspaces.enabled, Kubeflow with
# addons/kubeflow/overlay/catalyx-workspaces.yaml, testUsers=true, and a cluster-admin KUBECONFIG (it reads
# objects in the workspace namespaces and writes a file into a notebook). Settings come from the installed
# release (core/tests/lib.sh).
#   CATALYX_NAMESPACE=ai-platform-poc core/tests/acceptance/workspaces.sh [--no-team]
#
# What it leaves behind on purpose: dev1's personal workspace and its home volume with one small file,
# acc-proof.txt (they are dev1's; only an admin deletes them). The test team, its volumes and its namespace
# are deleted through the admin approval it tests; its notebooks are deleted by the test.
set -uo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
. "$ROOT/core/tests/lib.sh"
K="${KUBECTL:-kubectl}"

CURL=(curl -sS --max-time 30)
[ -n "${CA_CERT:-}" ] && CURL+=(--cacert "$CA_CERT")
TOKEN_URL="$ID_URL/realms/catalyx/protocol/openid-connect/token"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

pass=0; fail=0
result() { # name ok detail
  if [ "$2" = 1 ]; then printf '  \033[32mPASS\033[0m  %-62s %s\n' "$1" "$3"; pass=$((pass + 1))
  else printf '  \033[31mFAIL\033[0m  %-62s %s\n' "$1" "$3"; fail=$((fail + 1)); fi
}
token() {
  "${CURL[@]}" -X POST "$TOKEN_URL" --data-urlencode grant_type=password --data-urlencode client_id=catalyx-acceptance \
    --data-urlencode "username=$1" --data-urlencode "password=$CATALYX_TEST_PASSWORD" --data-urlencode scope=openid \
    | jq -r '.access_token // empty'
}
# Tokens live 5 minutes and the waits are longer: each user's token is fetched again after 4 minutes.
declare -A TOK=() TOK_AT=()
bearer() {
  if [ -z "${TOK[$1]:-}" ] || [ $((SECONDS - ${TOK_AT[$1]})) -gt 240 ]; then TOK[$1]="$(token "$1")"; TOK_AT[$1]=$SECONDS; fi
}
# api <method> <path> <user> [json] -> STATUS, BODY
api() {
  bearer "$3"
  local args=("${CURL[@]}" -o "$TMP/body" -w '%{http_code}' -X "$1" "$APP_URL$2" -H "Authorization: Bearer ${TOK[$3]}")
  [ -n "${4:-}" ] && args+=(-H 'Content-Type: application/json' --data "$4")
  STATUS="$("${args[@]}")"; BODY="$(cat "$TMP/body")"
}
expect() { # name want method path user [json]
  local name="$1" want="$2"; shift 2
  api "$@"
  result "$name" "$([ "$STATUS" = "$want" ] && echo 1 || echo 0)" "HTTP $STATUS (want $want) $(jq -r '.message? // empty' <<<"$BODY" 2>/dev/null | cut -c1-80)"
}
# until_ok <seconds> <what> <command...>: polls every 5 s; RESULT=1 when the command succeeded in time.
until_ok() {
  local secs="$1" what="$2"; shift 2
  local end=$((SECONDS + secs))
  while [ $SECONDS -lt $end ]; do "$@" >/dev/null 2>&1 && { RESULT=1; return 0; }; sleep 5; done
  echo "    (waited ${secs}s for: $what)"; RESULT=0; return 1
}

echo "Catalyx workspaces acceptance — $ENVIRONMENT ($APP_URL)"
for u in dev1 admin1 both1 norole1; do bearer "$u"; [ -n "${TOK[$u]}" ] || { echo "no token for $u: testUsers=true?" >&2; exit 1; }; done

api GET /api/v1/workspaces dev1
if [ "$STATUS" = 404 ] || [ "$STATUS" = 503 ]; then
  echo "  workspaces are not on here ($(jq -r .message <<<"$BODY")): nothing to test"; exit 2
fi

echo "== personal workspace"
expect "a user without a role gets 403" 403 GET /api/v1/workspaces norole1
expect "dev1's workspaces (the personal one is made on first visit)" 200 GET /api/v1/workspaces dev1
WS="$(jq -r '.workspaces[] | select(.kind=="personal") | .name' <<<"$BODY")"
NS="$(jq -r '.workspaces[] | select(.kind=="personal") | .namespace' <<<"$BODY")"
result "it is dev1's own, named after the user" "$([ "$NS" = "$NAMESPACE-u-dev1" ] && echo 1 || echo 0)" "$NS"
ready() { api GET "/api/v1/workspaces/$1" "$2"; [ "$(jq -r .state <<<"$BODY")" = ready ]; }
until_ok 300 "$WS ready" ready "$WS" dev1; result "it becomes ready (profile, namespace, quota, volume)" "$RESULT" "$(jq -r '.state + " " + (.stateReason // "")' <<<"$BODY")"
result "its home volume exists" "$($K -n "$NS" get pvc "home-$WS" >/dev/null 2>&1 && echo 1 || echo 0)" "pvc home-$WS"
result "Kubernetes holds the quota" "$($K -n "$NS" get resourcequota kf-resource-quota >/dev/null 2>&1 && echo 1 || echo 0)" "kf-resource-quota"
api GET "/api/v1/workspaces/$WS/limits" dev1
CPU_MAX="$(jq -r .limits.cpuPerNotebook <<<"$BODY")"
NB_MAX="$(jq -r .limits.notebooksPerPerson <<<"$BODY")"
result "dev1 sees the plan's limits" "$([ "$STATUS" = 200 ] && [ -n "$CPU_MAX" ] && echo 1 || echo 0)" "cpu per notebook $CPU_MAX"

echo "== notebooks and limits"
NB="acc-$(date +%H%M%S)"
# Leftovers of an earlier run would count against dev1's limits.
api GET "/api/v1/workspaces/$WS/notebooks" dev1
for old in $(jq -r '.notebooks[].name | select(startswith("acc-"))' <<<"$BODY"); do api DELETE "/api/v1/workspaces/$WS/notebooks/$old" dev1; done
# Only the test's own notebooks (acc-*) are removed. If others already fill dev1's plan, the test cannot
# make one: say which, instead of failing on the 409 below. They are someone's work: never deleted here.
api GET "/api/v1/workspaces/$WS/notebooks" dev1
others="$(jq -r '[.notebooks[] | select(.mine and (.name | startswith("acc-") | not)) | .name] | join(" ")' <<<"$BODY")"
if [ -n "$others" ] && [ "$(wc -w <<<"$others")" -ge "${NB_MAX:-0}" ]; then
  echo "  STOP  dev1 already has $(wc -w <<<"$others") notebook(s), the most dev1's plan allows ($NB_MAX): $others" >&2
  echo "        They are not the test's (acc-*), so it does not delete them. Delete them as dev1 in Workspaces" >&2
  echo "        (the home volume stays), or: $K -n $NS delete notebook $others" >&2
  exit 1
fi
expect "a notebook above the plan's CPU is refused by the API" 409 POST "/api/v1/workspaces/$WS/notebooks" dev1 \
  "{\"name\":\"$NB-big\",\"image\":\"jupyter-scipy\",\"cpu\":\"64\",\"memory\":\"1Gi\"}"
result "  with code cpu_per_notebook" "$([ "$(jq -r .code <<<"$BODY")" = cpu_per_notebook ] && echo 1 || echo 0)" "$(jq -r .code <<<"$BODY")"
expect "an image the plan does not offer is refused" 409 POST "/api/v1/workspaces/$WS/notebooks" dev1 \
  "{\"name\":\"$NB-img\",\"image\":\"no-such-image\"}"
# Past the API (as Kubeflow's page or oc would): Kubernetes refuses it too. Dry run: nothing is made.
cat >"$TMP/nb.yaml" <<EOF
apiVersion: kubeflow.org/v1
kind: Notebook
metadata: { name: $NB-past, namespace: $NS }
spec:
  template:
    spec:
      containers:
        - name: $NB-past
          image: docker.io/library/busybox:latest
          resources: { requests: { cpu: 100m, memory: 128Mi }, limits: { cpu: 100m, memory: 128Mi } }
EOF
out="$($K create --dry-run=server -f "$TMP/nb.yaml" 2>&1)"
result "Kubernetes refuses an image off the list, whoever asks" "$(grep -q "catalyx-notebooks" <<<"$out" && echo 1 || echo 0)" "$(grep -o "image not allowed[^\"]*" <<<"$out" | head -1 | cut -c1-70)"
expect "dev1 makes a notebook within the plan" 201 POST "/api/v1/workspaces/$WS/notebooks" dev1 \
  "{\"name\":\"$NB\",\"image\":\"jupyter-scipy\",\"cpu\":\"500m\",\"memory\":\"1Gi\"}"
expect "the same name again is refused" 409 POST "/api/v1/workspaces/$WS/notebooks" dev1 \
  "{\"name\":\"$NB\",\"image\":\"jupyter-scipy\"}"
status() { api GET "/api/v1/workspaces/$WS/notebooks" dev1; [ "$(jq -r --arg n "$NB" '.notebooks[] | select(.name==$n) | .status' <<<"$BODY")" = "$1" ]; }
until_ok 900 "$NB running (the first image pull takes minutes)" status running
result "it runs (image pulled, volume mounted)" "$RESULT" "$(jq -r --arg n "$NB" '.notebooks[] | select(.name==$n) | .status + " " + (.message // "")' <<<"$BODY")"
NB_URL="$(kubectl -n "$NAMESPACE" get configmap catalyx-api-config -o jsonpath='{.data.CATALYX_NOTEBOOKS_URL}')"
URL="$(jq -r --arg n "$NB" '.notebooks[] | select(.name==$n) | .url' <<<"$BODY")"
result "its URL is on the notebooks' own address (D73)" "$([ -n "$NB_URL" ] && [ "$URL" = "$NB_URL/notebook/$NS/$NB/" ] && echo 1 || echo 0)" "$URL"
expect "both1 (not in dev1's workspace) may not stop it" 403 POST "/api/v1/workspaces/$WS/notebooks/$NB/stop" both1
expect "an admin sees it in the console list" 200 GET /api/v1/admin/notebooks admin1
result "  listed with its workspace" "$(jq -e --arg n "$NB" --arg w "$WS" '.notebooks | any(.name==$n and .workspace==$w)' <<<"$BODY" >/dev/null && echo 1 || echo 0)" ""
expect "dev1 may not use the console" 403 GET /api/v1/admin/notebooks dev1

echo "== files outlive pods and notebooks"
PROOF="proof-$RANDOM"
has_proof() { [ "$($K -n "$NS" exec "$NB-0" -c "$NB" -- cat /home/jovyan/acc-proof.txt 2>/dev/null)" = "$PROOF" ] && echo 1 || echo 0; }
$K -n "$NS" exec "$NB-0" -c "$NB" -- sh -c "echo $PROOF > /home/jovyan/acc-proof.txt" 2>/dev/null
result "dev1's notebook writes to the home volume (fsGroup 100)" "$(has_proof)" "/home/jovyan/acc-proof.txt"
$K -n "$NS" delete pod "$NB-0" --wait=false >/dev/null
sleep 10; until_ok 600 "$NB running again" status running
result "after its pod is deleted, the file is still there" "$(has_proof)" ""
expect "dev1 stops it" 200 POST "/api/v1/workspaces/$WS/notebooks/$NB/stop" dev1
until_ok 300 "$NB stopped" status stopped; result "  it stops (no pod, no CPU or memory used)" "$RESULT" ""
expect "dev1 starts it" 200 POST "/api/v1/workspaces/$WS/notebooks/$NB/start" dev1
until_ok 600 "$NB running" status running; result "  it runs again" "$RESULT" ""
expect "dev1 deletes the notebook" 204 DELETE "/api/v1/workspaces/$WS/notebooks/$NB" dev1
result "  the home volume stays" "$($K -n "$NS" get pvc "home-$WS" >/dev/null 2>&1 && echo 1 || echo 0)" ""
gone() { ! $K -n "$NS" get notebook "$NB" >/dev/null 2>&1 && ! $K -n "$NS" get pod "$NB-0" >/dev/null 2>&1; }
until_ok 300 "$NB gone" gone
expect "a new notebook with the same name" 201 POST "/api/v1/workspaces/$WS/notebooks" dev1 \
  "{\"name\":\"$NB\",\"image\":\"codeserver-python\",\"cpu\":\"500m\",\"memory\":\"1Gi\"}"
until_ok 900 "$NB (VS Code) running" status running
result "a VS Code notebook finds the same file" "$(has_proof)" ""
expect "dev1 deletes it" 204 DELETE "/api/v1/workspaces/$WS/notebooks/$NB" dev1

if [ "${1:-}" = --no-team ]; then echo; echo "passed $pass, failed $fail (team part skipped)"; exit $((fail > 0)); fi

echo "== a team, a leaver, and deletion only with an admin"
TEAM="acc$(date +%H%M%S)"; TNS="$NAMESPACE-ws-$TEAM"
api GET /api/v1/admin/plans admin1
PLAN="$(jq -r '[.plans[] | select(.kind=="team")] | (map(select(.limits.gpuPerNotebook==0)) + .)[0].id' <<<"$BODY")"
expect "dev1 may not make a team" 403 POST /api/v1/admin/workspaces dev1 "{\"name\":\"$TEAM\",\"plan\":$PLAN,\"lead\":\"both1\"}"
expect "an admin makes team $TEAM with both1 as lead" 201 POST /api/v1/admin/workspaces admin1 "{\"name\":\"$TEAM\",\"plan\":$PLAN,\"lead\":\"both1\"}"
until_ok 300 "$TEAM ready" ready "$TEAM" both1; result "it becomes ready" "$RESULT" "$(jq -r .state <<<"$BODY")"
result "the team volume exists (if its plan has one)" "$($K -n "$TNS" get pvc team-shared >/dev/null 2>&1 && echo 1 || echo 0)" "pvc team-shared"
expect "the lead adds dev1 as a member" 200 PUT "/api/v1/workspaces/$TEAM/members/dev1" both1 '{"role":"member"}'
member() { api GET /api/v1/workspaces dev1; jq -e --arg t "$TEAM" '.workspaces | any(.name==$t and .role=="member")' <<<"$BODY"; }
until_ok 120 "dev1 in $TEAM" member; result "within one reconcile run dev1 is a member" "$RESULT" ""
result "  Kubeflow knows dev1 (KFAM's binding)" "$($K -n "$TNS" get rolebinding user-dev1-catalyx-test-clusterrole-edit >/dev/null 2>&1 && echo 1 || echo 0)" "user-dev1-catalyx-test-clusterrole-edit"
until_ok 120 "home-dev1 in $TNS" "$K" -n "$TNS" get pvc home-dev1; result "  dev1 has a home volume in the team" "$RESULT" ""
expect "a member may not ask to delete the team" 403 POST "/api/v1/workspaces/$TEAM/deletion-requests" dev1 '{"kind":"workspace","note":"x"}'
expect "the lead removes dev1" 204 DELETE "/api/v1/workspaces/$TEAM/members/dev1" both1
pending_home() { api GET /api/v1/admin/deletions admin1; jq -e --arg t "$TEAM" '.deletions | any(.workspace==$t and .kind=="home" and .personName=="dev1" and .state=="pending")' <<<"$BODY"; }
until_ok 120 "dev1's home awaiting deletion" pending_home; result "dev1's home waits on Awaiting deletion (left the team)" "$RESULT" ""
HOME_ID="$(jq -r --arg t "$TEAM" '.deletions[] | select(.workspace==$t and .kind=="home") | .id' <<<"$BODY")"
result "  nothing deleted: the volume is still there" "$($K -n "$TNS" get pvc home-dev1 >/dev/null 2>&1 && echo 1 || echo 0)" ""
expect "an admin keeps it, with a reason" 200 POST "/api/v1/admin/deletions/$HOME_ID/keep" admin1 '{"reason":"acceptance test: keep path"}'
expect "an admin archives the team" 200 POST "/api/v1/admin/workspaces/$TEAM/archive" admin1 '{"reason":"acceptance test"}'
api GET /api/v1/admin/deletions admin1
WS_ID="$(jq -r --arg t "$TEAM" '.deletions[] | select(.workspace==$t and .kind=="workspace") | .id' <<<"$BODY")"
FOUR="$(jq -r .fourEyes <<<"$BODY")"
result "the team waits on Awaiting deletion, its volumes listed" "$([ -n "$WS_ID" ] && echo 1 || echo 0)" "$(jq -r --arg t "$TEAM" '.deletions[] | select(.workspace==$t and .kind=="workspace") | [.volumes[]?.name] | join(",")' <<<"$BODY")"
expect "approval without the typed name is refused" 400 POST "/api/v1/admin/deletions/$WS_ID/delete" admin1 '{"confirm":"wrong","reason":"acceptance test"}'
expect "dev1 may not approve" 403 POST "/api/v1/admin/deletions/$WS_ID/delete" dev1 "{\"confirm\":\"$TEAM\",\"reason\":\"x\"}"
expect "an admin approves, typing the name" 200 POST "/api/v1/admin/deletions/$WS_ID/delete" admin1 "{\"confirm\":\"$TEAM\",\"reason\":\"acceptance test\"}"
if [ "$FOUR" = true ]; then
  result "four eyes is on: the same admin cannot be the second" "$([ "$(jq -r .state <<<"$BODY")" = pending ] && echo 1 || echo 0)" "state $(jq -r .state <<<"$BODY")"
  expect "a second admin (both1) approves" 200 POST "/api/v1/admin/deletions/$WS_ID/delete" both1 "{\"confirm\":\"$TEAM\",\"reason\":\"acceptance test, second\"}"
fi
nsgone() { ! $K get namespace "$TNS" >/dev/null 2>&1; }
until_ok 600 "$TNS deleted" nsgone; result "the reconciler deletes it: profile, namespace, volumes" "$RESULT" "$TNS"
deleted() { api GET "/api/v1/admin/deletions?all=true" admin1; jq -e --argjson i "$WS_ID" '.deletions | any(.id==$i and .state=="deleted")' <<<"$BODY"; }
until_ok 120 "deletion recorded" deleted; result "  the deletion is recorded as done" "$RESULT" ""
api GET "/api/v1/admin/audit?limit=200" admin1
result "the audit trail has the approval and the keep" "$(jq -e --arg t "$TEAM" '[.entries[] | select(.target==$t) | .action] | (index("deletion.approve") != null) and (index("deletion.keep") != null)' <<<"$BODY" >/dev/null && echo 1 || echo 0)" ""

echo
echo "passed $pass, failed $fail"
exit $((fail > 0))
