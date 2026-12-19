#!/usr/bin/env bash
# Remove KEDA (Red Hat's Custom Metrics Autoscaler, D89) that addons/keda/install.sh installed. Run it as a
# cluster admin.
#
#   export KUBECONFIG=~/.kube/config
#   addons/keda/uninstall.sh plan     # read-only (default)
#   addons/keda/uninstall.sh apply    # asks "yes" first
#
# It stops (BLOCK) while any ScaledObject or ScaledJob exists anywhere: their autoscalers would go with
# KEDA and the apps would stay at whatever count they had. Move those apps to CPU or memory first (or set
# core/chart hosting.keda: false and save each app again). Then, in Red Hat's order: the KedaController
# (KEDA's pods and external.metrics.k8s.io go with it), the Subscription and the operator's CSV, the
# OperatorGroup, KEDA's CRDs (those the operator installed) and the namespace openshift-keda.
#
# Settings (environment): KUBECTL (kubectl or oc).
set -euo pipefail
export KUBECONFIG="${KUBECONFIG:-$HOME/.kube/config}"
K="${KUBECTL:-kubectl}"
NS=openshift-keda
PACKAGE=openshift-custom-metrics-autoscaler-operator
OLM_LABEL="operators.coreos.com/$PACKAGE.$NS"
log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
MODE="${1:-plan}"
case "$MODE" in plan|apply) ;; *) sed -n '5,7p' "$0" >&2; exit 2 ;; esac
command -v "$K" >/dev/null || die "$K not found"
"$K" get --raw /readyz >/dev/null 2>&1 || die "no cluster: check KUBECONFIG ($KUBECONFIG)"
for r in namespaces customresourcedefinitions subscriptions.operators.coreos.com; do
  [ "$("$K" auth can-i delete "$r" -n "$NS" 2>/dev/null)" = yes ] || die "you may not delete $r: a cluster admin runs this"
done

log "what uses KEDA"
users="$(for kind in scaledobjects.keda.sh scaledjobs.keda.sh; do
  "$K" get crd "$kind" >/dev/null 2>&1 || continue
  "$K" get "$kind" -A -o jsonpath='{range .items[*]}{.kind} {.metadata.namespace}/{.metadata.name}{"\n"}{end}' 2>/dev/null
done)"
if [ -n "$users" ]; then
  printf '  BLOCK in use:\n'; printf '%s\n' "$users" | sed 's/^/    /'
  die "move these to CPU or memory scaling first; nothing was changed"
fi
echo "  nothing scales through KEDA"
crds="$("$K" get crd -l "$OLM_LABEL" -o name 2>/dev/null || true)"
# The operator's CSV is the one its Subscription installed (its name says custom-metrics-autoscaler).
csv="$("$K" -n "$NS" get subscription "$PACKAGE" -o jsonpath='{.status.installedCSV}' 2>/dev/null || true)"
cat <<EOF

$( [ "$MODE" = plan ] && echo "apply would delete:" || echo "deleting:")
  KedaController $NS/keda
  Subscription $NS/$PACKAGE, CSV ${csv:-none}
  OperatorGroup $NS/$NS
  CRDs: ${crds:+$(echo $crds)}${crds:-none}
  namespace $NS
EOF
[ "$MODE" = apply ] || { echo "Nothing was changed."; exit 0; }
printf '\nRemove KEDA from this cluster? Type yes: '
read -r answer; [ "$answer" = yes ] || die "stopped, nothing was changed"

if "$K" get crd kedacontrollers.keda.sh >/dev/null 2>&1; then
  log "KedaController (KEDA's pods and external.metrics.k8s.io)"
  "$K" -n "$NS" delete kedacontroller keda --ignore-not-found --timeout=300s
fi
log "the operator"
"$K" -n "$NS" delete subscription "$PACKAGE" --ignore-not-found
[ -z "$csv" ] || "$K" -n "$NS" delete clusterserviceversion "$csv" --ignore-not-found
"$K" -n "$NS" delete operatorgroup "$NS" --ignore-not-found
for c in $crds; do log "$c"; "$K" delete "$c" --ignore-not-found; done
log "namespace $NS"
"$K" delete namespace "$NS" --ignore-not-found --timeout=300s
log "done"
