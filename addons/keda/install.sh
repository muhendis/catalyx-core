#!/usr/bin/env bash
# Install KEDA on OpenShift as Red Hat's Custom Metrics Autoscaler (D89): the operator from OperatorHub
# (catalog redhat-operators, built for this OpenShift), in its own namespace openshift-keda, and one
# KedaController (kedacontroller.yaml). With it, apps that scale automatically may also grow on their
# requests a second (core/chart hosting.keda). Run it as a cluster admin. Nothing of Catalyx is changed.
#
#   export KUBECONFIG=~/.kube/config
#   export CATALYX_NAMESPACE=ai-platform-poc       # the namespace Catalyx is installed in
#   addons/keda/install.sh plan     # read-only (default)
#   addons/keda/install.sh apply    # asks "yes" first
#
# plan:  checks the cluster and shows the operator version (CSV) it would install. Stops (BLOCK) when the
#        catalog does not offer the operator, when something else already serves external.metrics.k8s.io
#        (a Prometheus Adapter or another KEDA: only one can), or when you may not install operators.
#        Warns when the observability add-on's Prometheus (where the requests are counted) or its policy
#        catalyx-prometheus-keda is missing. Changes nothing.
# apply: the same checks, then namespace openshift-keda, its OperatorGroup, a Subscription pinned to that
#        version with manual approval (so no upgrade ever happens by itself, like the cluster), approves
#        that one install plan, waits for the operator, applies the KedaController, waits for KEDA's
#        operator, metrics server and admission webhook, and checks external.metrics.k8s.io answers.
#        Running it again changes nothing that is in place.
#
# Settings (environment): CATALYX_NAMESPACE (required), KUBECTL (kubectl or oc), KEDA_CHANNEL (stable).
# Afterwards: core/chart values.yaml hosting.keda: true, helm upgrade, and addons/kubeflow/install.sh apply
# once for the apps' rights (catalyx-hosting.yaml). Remove it with addons/keda/uninstall.sh.
set -euo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
export KUBECONFIG="${KUBECONFIG:-$HOME/.kube/config}"
K="${KUBECTL:-kubectl}"
CATALYX_NAMESPACE="${CATALYX_NAMESPACE:?set CATALYX_NAMESPACE to the namespace Catalyx is installed in, e.g. export CATALYX_NAMESPACE=ai-platform-poc}"
[[ "$CATALYX_NAMESPACE" =~ ^[a-z0-9]([-a-z0-9]*[a-z0-9])?$ ]] || { echo "ERROR: CATALYX_NAMESPACE is not a namespace name" >&2; exit 1; }
NS=openshift-keda                                   # Red Hat's fixed namespace for the KedaController
PACKAGE=openshift-custom-metrics-autoscaler-operator
CATALOG=redhat-operators
CHANNEL="${KEDA_CHANNEL:-stable}"
OBS="$CATALYX_NAMESPACE-observability"
WAIT="${KEDA_WAIT_SECONDS:-600}"
log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
usage() { sed -n '7,10p' "$0" >&2; exit 2; }
MODE="${1:-plan}"
case "$MODE" in plan|apply) ;; *) usage ;; esac
command -v "$K" >/dev/null || die "$K not found"
"$K" get --raw /readyz >/dev/null 2>&1 || die "no cluster: check KUBECONFIG ($KUBECONFIG)"

blocks=0
block() { printf '  BLOCK %s\n' "$*"; blocks=$((blocks + 1)); }
okay() { printf '  ok    %s\n' "$*"; }
warn() { printf '  WARN  %s\n' "$*"; }

# ---------------------------------------------------------------- checks (read-only)
log "checks"
for r in namespaces operatorgroups.operators.coreos.com subscriptions.operators.coreos.com installplans.operators.coreos.com; do
  if [ "$("$K" auth can-i create "$r" -n "$NS" 2>/dev/null)" = yes ]; then :; else block "you may not create $r in $NS: a cluster admin runs this"; fi
done
"$K" get crd subscriptions.operators.coreos.com >/dev/null 2>&1 || block "no Operator Lifecycle Manager (OperatorHub) on this cluster"
source="$("$K" -n openshift-marketplace get packagemanifest "$PACKAGE" -o jsonpath='{.status.catalogSource}' 2>/dev/null || true)"
csv="$("$K" -n openshift-marketplace get packagemanifest "$PACKAGE" -o jsonpath="{.status.channels[?(@.name==\"$CHANNEL\")].currentCSV}" 2>/dev/null || true)"
if [ "$source" != "$CATALOG" ]; then block "catalog $CATALOG does not offer $PACKAGE${source:+ (it comes from $source)}: is the cluster's OperatorHub reachable?"
elif [ -z "$csv" ]; then block "$PACKAGE has no channel $CHANNEL (KEDA_CHANNEL)"
else okay "$PACKAGE in $CATALOG, channel $CHANNEL: $csv"; fi
# Ours already? Then apply only completes what is missing.
sub_csv="$("$K" -n "$NS" get subscription "$PACKAGE" -o jsonpath='{.status.installedCSV}' 2>/dev/null || true)"
[ -z "$sub_csv" ] || { okay "already subscribed: $sub_csv is installed"; csv="$sub_csv"; }
# Only one component can serve external metrics; KEDA's own (from an earlier run) is fine.
ext="$("$K" get apiservice v1beta1.external.metrics.k8s.io -o jsonpath='{.spec.service.namespace}/{.spec.service.name}' 2>/dev/null || true)"
case "$ext" in
  "") okay "external.metrics.k8s.io is free" ;;
  "$NS/"*) okay "external.metrics.k8s.io is KEDA's ($ext)" ;;
  *) block "external.metrics.k8s.io is served by $ext already (a Prometheus Adapter or another KEDA): only one can be" ;;
esac
if "$K" get crd scaledobjects.keda.sh >/dev/null 2>&1 && [ -z "$sub_csv" ]; then
  owner="$("$K" get crd scaledobjects.keda.sh -o jsonpath='{.metadata.labels}' 2>/dev/null || true)"
  [[ "$owner" == *"$PACKAGE"* ]] || block "KEDA's CRDs exist without this operator: another KEDA is installed (upstream Helm?)"
fi
if "$K" -n "$OBS" get service catalyx-prometheus >/dev/null 2>&1; then okay "Prometheus in $OBS (it counts the gateway's requests)"
else warn "no Prometheus in $OBS: install addons/observability first, or apps cannot scale on requests"; fi
if "$K" -n "$OBS" get networkpolicy catalyx-prometheus-keda >/dev/null 2>&1; then okay "policy catalyx-prometheus-keda lets KEDA reach Prometheus"
else warn "no policy catalyx-prometheus-keda in $OBS: upgrade the observability add-on (prometheus.kedaNamespace: $NS)"; fi
[ "$blocks" -eq 0 ] || die "$blocks BLOCK above: nothing was changed"

if [ "$MODE" = plan ]; then
  cat <<EOF

apply would:
  namespace $NS, OperatorGroup $NS (all namespaces)
  Subscription $PACKAGE: catalog $CATALOG, channel $CHANNEL, startingCSV $csv, installPlanApproval Manual
  approve the install plan of $csv (only that one), wait for it
  KedaController keda (addons/keda/kedacontroller.yaml), wait for keda-operator, keda-metrics-apiserver, keda-admission
Nothing was changed.
EOF
  exit 0
fi

printf '\nInstall %s (%s) on this cluster? Type yes: ' "$PACKAGE" "$csv"
read -r answer; [ "$answer" = yes ] || die "stopped, nothing was changed"

# ---------------------------------------------------------------- apply
log "namespace, OperatorGroup, Subscription ($csv, manual approval)"
"$K" apply -f - <<EOF
apiVersion: v1
kind: Namespace
metadata:
  name: $NS
  labels: { app.kubernetes.io/part-of: catalyx-keda }
---
apiVersion: operators.coreos.com/v1
kind: OperatorGroup
metadata:
  name: $NS
  namespace: $NS
  labels: { app.kubernetes.io/part-of: catalyx-keda }
spec:
  upgradeStrategy: Default
---
apiVersion: operators.coreos.com/v1alpha1
kind: Subscription
metadata:
  name: $PACKAGE
  namespace: $NS
  labels: { app.kubernetes.io/part-of: catalyx-keda }
spec:
  name: $PACKAGE
  source: $CATALOG
  sourceNamespace: openshift-marketplace
  channel: $CHANNEL
  startingCSV: $csv
  installPlanApproval: Manual
EOF

# wait_for <what> <command...>: runs the command every 5 s until it succeeds, at most WAIT seconds.
wait_for() {
  local what="$1" i; shift
  for ((i = 0; i < WAIT; i += 5)); do "$@" && return 0; sleep 5; done
  die "$what: not ready after ${WAIT}s"
}
csv_ready() { [ "$("$K" -n "$NS" get csv "$csv" -o jsonpath='{.status.phase}' 2>/dev/null)" = Succeeded ]; }
approve() {
  local name approved csvs
  while read -r name approved csvs; do
    [ -n "$name" ] && [[ " $csvs " == *" $csv "* ]] || continue
    [ "$approved" = true ] || { log "approving install plan $name ($csvs)"; "$K" -n "$NS" patch installplan "$name" --type merge -p '{"spec":{"approved":true}}' >/dev/null; }
    return 0
  done < <("$K" -n "$NS" get installplan -o jsonpath='{range .items[*]}{.metadata.name} {.spec.approved} {.spec.clusterServiceVersionNames[*]}{"\n"}{end}' 2>/dev/null)
  return 1
}
if csv_ready; then log "$csv is installed"
else
  log "waiting for the install plan of $csv"
  wait_for "install plan of $csv" approve
  log "waiting for $csv"
  wait_for "$csv" csv_ready
fi

log "KedaController keda"
"$K" apply -f "$ROOT/addons/keda/kedacontroller.yaml"
for d in keda-operator keda-metrics-apiserver keda-admission; do
  wait_for "deployment $d" "$K" -n "$NS" get deployment "$d" -o name >/dev/null 2>&1
  "$K" -n "$NS" rollout status deployment "$d" --timeout="${WAIT}s"
done
# The observability add-on lets in exactly these pods (catalyx-prometheus-keda).
[ -n "$("$K" -n "$NS" get pods -l app=keda-operator -o name 2>/dev/null)" ] \
  || warn "no pod labelled app=keda-operator in $NS: policy catalyx-prometheus-keda will not let KEDA reach Prometheus; tell the Catalyx team"
api_ready() { [ "$("$K" get apiservice v1beta1.external.metrics.k8s.io -o jsonpath='{.status.conditions[?(@.type=="Available")].status}' 2>/dev/null)" = True ]; }
wait_for "external.metrics.k8s.io" api_ready
log "done: KEDA ($csv) serves external.metrics.k8s.io"
cat <<EOF

Next:
  1. core/chart/values.yaml: hosting.keda: true, then helm upgrade catalyx (docs/install.md)
  2. addons/kubeflow/install.sh apply (once): the apps' rights and policy for ScaledObjects (catalyx-hosting.yaml)
Upgrades of the operator never happen by themselves: a new install plan waits for an approval
(oc -n $NS get installplan).
EOF
