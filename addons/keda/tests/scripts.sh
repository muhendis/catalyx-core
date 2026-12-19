#!/usr/bin/env bash
# Tests addons/keda/install.sh and uninstall.sh (D89) against a stand-in kubectl that plays a cluster with
# OperatorHub: what each run checks, what it refuses, and the order of what it changes. No cluster, no
# containers. OLM is not something a throwaway K3s has, so the operator itself is not run here; the owner
# runs install.sh plan on the cluster first.
#
#   bash addons/keda/tests/scripts.sh
set -uo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
T="$(mktemp -d)"; trap 'rm -rf -- "${T:?}"' EXIT
CSV=custom-metrics-autoscaler.v2.17.2-1

# The stand-in: answers from files in $S (the cluster's state) and writes every call that changes
# something to $S/changes.
cat > "$T/kubectl" <<'FAKE'
#!/usr/bin/env bash
S="$FAKE_STATE"; a="$*"; CSV=custom-metrics-autoscaler.v2.17.2-1
change() { echo "$a" >> "$S/changes"; }
case "$a" in
  "get --raw /readyz") exit 0 ;;
  "auth can-i "*) [ -e "$S/noadmin" ] && echo no || echo yes ;;
  "get crd subscriptions.operators.coreos.com") exit 0 ;;
  *"get packagemanifest"*catalogSource*) [ -e "$S/nopackage" ] || echo redhat-operators ;;
  *"get packagemanifest"*currentCSV*) [ -e "$S/nopackage" ] || echo "$CSV" ;;
  *"get subscription"*installedCSV*) [ -e "$S/approved" ] || [ -e "$S/installed" ] && echo "$CSV" || exit 1 ;;
  *"get apiservice v1beta1.external.metrics.k8s.io"*spec.service*) [ -e "$S/ext" ] && cat "$S/ext" || exit 1 ;;
  *"get apiservice v1beta1.external.metrics.k8s.io"*Available*) [ -e "$S/controller" ] && echo True ;;
  "get crd scaledobjects.keda.sh"|"get crd scaledjobs.keda.sh"|"get crd kedacontrollers.keda.sh") [ -e "$S/crds" ] ;;
  "get crd scaledobjects.keda.sh -o jsonpath="*) cat "$S/crds" 2>/dev/null ;;
  "get scaledobjects.keda.sh -A"*) cat "$S/scaledobjects" 2>/dev/null ;;
  "get scaledjobs.keda.sh -A"*) : ;;
  "get crd -l "*) [ -e "$S/crds" ] && printf 'customresourcedefinition.apiextensions.k8s.io/scaledobjects.keda.sh\ncustomresourcedefinition.apiextensions.k8s.io/kedacontrollers.keda.sh\n' ;;
  *"get service catalyx-prometheus"*) [ ! -e "$S/noprometheus" ] ;;
  *"get networkpolicy catalyx-prometheus-keda"*) [ ! -e "$S/noprometheus" ] ;;
  "apply -f -") cat >> "$S/applied"; change; grep -q 'kind: Subscription' "$S/applied" && touch "$S/subscribed" ;;
  "apply -f "*) change; touch "$S/controller" ;;
  *"get installplan -o jsonpath="*)
    [ -e "$S/subscribed" ] || exit 0
    echo "install-old false custom-metrics-autoscaler.v2.14.1-1"
    [ -e "$S/approved" ] && echo "install-abc true $CSV" || echo "install-abc false $CSV" ;;
  *"patch installplan install-abc"*) change; touch "$S/approved" ;;
  *"patch installplan"*) change ;;
  *"get csv $CSV -o jsonpath="*) [ -e "$S/approved" ] && echo Succeeded ;;
  *"get deployment"*) [ -e "$S/controller" ] ;;
  *"rollout status"*) exit 0 ;;
  *"get pods -l app=keda-operator"*) echo pod/keda-operator-1 ;;
  *delete*) change ;;
  *) echo "stand-in kubectl: unexpected: $a" >&2; exit 9 ;;
esac
FAKE
chmod +x "$T/kubectl"

pass=0; fail=0
check() { # check <description> <command...>: passes when the command succeeds
  local d="$1"; shift
  if "$@"; then pass=$((pass + 1)); echo "  ok    $d"; else fail=$((fail + 1)); echo "  FAIL  $d"; fi
}
# run <state dir> <answer> <script> <mode>: the output goes to $S/out, the exit code to $S/rc
run() {
  local S="$1" answer="$2" script="$3" mode="$4"
  echo "$answer" | FAKE_STATE="$S" KUBECTL="$T/kubectl" CATALYX_NAMESPACE=ai-platform-poc KEDA_WAIT_SECONDS=20 \
    bash "$ROOT/addons/keda/$script" "$mode" > "$S/out" 2>&1
  echo $? > "$S/rc"
}
state() { local S="$T/$1"; mkdir -p "$S"; for f in "${@:2}"; do echo "${f#*=}" > "$S/${f%%=*}"; done; echo "$S"; }
rc() { [ "$(cat "$1/rc")" = "$2" ]; }
has() { grep -q -- "$2" "$1/out"; }
changed() { [ -s "$1/changes" ]; }
nth_change() { sed -n "${2}p" "$1/changes" | grep -q -- "$3"; }

echo "== install.sh plan"
S="$(state plan)"; run "$S" "" install.sh plan
check "a clean cluster: shows the version it would pin" rc "$S" 0
check "the CSV from the catalog's stable channel" has "$S" "startingCSV $CSV, installPlanApproval Manual"
check "changes nothing" eval "! changed $S"
S="$(state adapter ext=openshift-monitoring/prometheus-adapter)"; run "$S" "" install.sh plan
check "a Prometheus Adapter serves external metrics: BLOCK" rc "$S" 1
check "  and says what holds it" has "$S" "served by openshift-monitoring/prometheus-adapter"
S="$(state upstream crds='{"app.kubernetes.io/name":"keda"}')"; run "$S" "" install.sh plan
check "another KEDA (upstream Helm): BLOCK" has "$S" "another KEDA is installed"
S="$(state nopkg nopackage=1)"; run "$S" "" install.sh plan
check "the catalog does not offer it: BLOCK" has "$S" "does not offer $( echo openshift-custom-metrics-autoscaler-operator)"
S="$(state notadmin noadmin=1)"; run "$S" "" install.sh plan
check "not a cluster admin: BLOCK" has "$S" "a cluster admin runs this"
S="$(state noprom noprometheus=1)"; run "$S" "" install.sh plan
check "no observability add-on: a warning, not a block" rc "$S" 0
check "  that says what to install" has "$S" "install addons/observability first"
S="$(state bad)"; run "$S" "" install.sh destroy
check "an unknown mode: usage" rc "$S" 2

echo "== install.sh apply"
S="$(state no)"; run "$S" "no" install.sh apply
check "without yes: stops" has "$S" "stopped, nothing was changed"
check "  and changes nothing" eval "! changed $S"
S="$(state apply)"; run "$S" "yes" install.sh apply
check "with yes: done" rc "$S" 0
check "  namespace, OperatorGroup and Subscription first" nth_change "$S" 1 "apply -f -"
check "  the Subscription is pinned, with manual approval" grep -q "startingCSV: $CSV" "$S/applied"
check "  from redhat-operators, channel stable" grep -q "source: redhat-operators" "$S/applied"
check "  manual approval" grep -q "installPlanApproval: Manual" "$S/applied"
check "  approves only the install plan of that version" nth_change "$S" 2 "patch installplan install-abc"
check "  never another one" eval "! grep -q install-old $S/changes"
check "  then the KedaController" nth_change "$S" 3 "apply -f $ROOT/addons/keda/kedacontroller.yaml"
check "  and says what comes next" has "$S" "hosting.keda: true"
S2="$S"; : > "$S2/changes"; run "$S2" "yes" install.sh apply
check "a second run: done" rc "$S2" 0
check "  re-approves nothing" eval "! grep -q 'patch installplan' $S2/changes"
check "  reports it installed" has "$S2" "already subscribed: $CSV"

echo "== uninstall.sh"
S="$(state inuse crds=1 scaledobjects='ScaledObject ai-platform-poc-apps-data/hello')"; run "$S" "yes" uninstall.sh apply
check "a ScaledObject anywhere: BLOCK" rc "$S" 1
check "  names it" has "$S" "ScaledObject ai-platform-poc-apps-data/hello"
check "  and changes nothing" eval "! changed $S"
S="$(state unplan crds=1 installed=1)"; run "$S" "" uninstall.sh plan
check "plan: lists what would go" has "$S" "apply would delete:"
check "  changes nothing" eval "! changed $S"
S="$(state un crds=1 installed=1)"; run "$S" "yes" uninstall.sh apply
check "apply: done" rc "$S" 0
check "  the KedaController first" nth_change "$S" 1 "delete kedacontroller keda"
check "  then the Subscription" nth_change "$S" 2 "delete subscription"
check "  the CSV it installed" nth_change "$S" 3 "delete clusterserviceversion $CSV"
check "  the OperatorGroup" nth_change "$S" 4 "delete operatorgroup"
check "  the operator's CRDs" nth_change "$S" 5 "scaledobjects.keda.sh"
check "  the namespace last" eval "tail -1 $S/changes | grep -q 'delete namespace openshift-keda'"
echo "passed $pass, failed $fail"
[ "$fail" -eq 0 ]
