#!/usr/bin/env bash
# Remove what addons/kubeflow/install.sh installed (D66: an add-on is installed and removed from its folder
# alone). Run it as a cluster admin. Nothing in it needs the hosts or the upstream manifests: it finds our
# objects on the cluster by the label app.kubernetes.io/part-of=catalyx-kubeflow.
#
#   export KUBECONFIG=~/.kube/config
#   export CATALYX_NAMESPACE=ai-platform-poc   # the namespace Catalyx is installed in
#   addons/kubeflow/uninstall.sh plan     # read-only: what would be removed, what is kept, what blocks it
#   addons/kubeflow/uninstall.sh apply    # the same, then asks; type "delete kubeflow" to go on
#
# apply removes, in this order, so that Kubeflow's own controllers still run while their objects go (they
# clear the finalizers; a namespace whose controller went first stays Terminating):
#   1. our Profiles (<Catalyx namespace>-models, an older one of ours) and their namespaces: every model,
#      notebook, pipeline run and volume in them;
#   2. the objects of our CRDs left in kubeflow and oauth2-proxy (pipeline runs, schedules, ...);
#   3. the webhook configurations that call into those namespaces (ours, and any other: a webhook whose
#      service is gone can refuse pods anywhere in the cluster);
#   4. the namespaces kubeflow and oauth2-proxy, with Pipelines' MySQL and SeaweedFS volumes;
#   5. the rest of ours cluster-wide (ClusterRoles and their bindings, admission policies, PriorityClass,
#      ClusterServingRuntimes, ...);
#   6. our CRDs, last.
# Kept: the shared KServe objects (ClusterStorageContainer default and its CRD, D56), the cluster's Istio and
# cert-manager, and everything in every other namespace. Nothing is removed while something blocks: a
# Profile that is not ours (workspaces: turn them off in Catalyx first), the workspaces reconciler still
# running, or an object of our CRDs in a namespace that stays (deleting the CRD would delete it).
# A rerun goes on where a stopped one left off.
#
# Settings (environment): CATALYX_NAMESPACE (required: the namespace Catalyx is installed in), KUBECTL (kubectl or oc), WAIT (seconds to
# wait for each step, 900).
set -euo pipefail
export KUBECONFIG="${KUBECONFIG:-$HOME/.kube/config}"
K="${KUBECTL:-kubectl}"
CATALYX_NAMESPACE="${CATALYX_NAMESPACE:?set CATALYX_NAMESPACE to the namespace Catalyx is installed in, e.g. export CATALYX_NAMESPACE=ai-platform-poc}"
WAIT="${WAIT:-900}"
LABEL="app.kubernetes.io/part-of=catalyx-kubeflow"
NAMESPACES="kubeflow oauth2-proxy"
# Shared with any other KServe install on the cluster (D56): never removed here.
SHARED_CRD="clusterstoragecontainers.serving.kserve.io"
log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
MODE="${1:-}"
case "$MODE" in plan|apply) ;; *) sed -n '6,9p' "$0" >&2; exit 2 ;; esac
command -v "$K" >/dev/null || die "$K not found"

"$K" get --raw /version >/dev/null 2>&1 || die "cannot reach the cluster (KUBECONFIG=$KUBECONFIG): log in first"
log "cluster $("$K" config view --minify -o jsonpath='{.clusters[0].cluster.server}'), user $("$K" auth whoami -o jsonpath='{.status.userInfo.username}' 2>/dev/null || echo '?')"
for r in customresourcedefinitions clusterroles mutatingwebhookconfigurations namespaces; do
  [ "$("$K" auth can-i delete "$r" 2>/dev/null)" = yes ] || die "you may not delete $r: a cluster admin runs this"
done

# ---------------------------------------------------------------- what is there (read-only)
label_of() { "$K" get "$1" -o jsonpath="{.metadata.labels['app\.kubernetes\.io/part-of']}" 2>/dev/null || true; }
names() { tr ' ' '\n' <<< "$1" | grep -v '^$' || true; }
blocks=""
block() { blocks="$blocks    BLOCK  $*"$'\n'; }

profiles="$("$K" get profiles.kubeflow.org -l "$LABEL" -o jsonpath='{range .items[*]}{.metadata.name}{" "}{end}' 2>/dev/null || true)"
namespaces=""   # ours that go: kubeflow, oauth2-proxy (each only with our label)
for ns in $NAMESPACES; do
  "$K" get namespace "$ns" >/dev/null 2>&1 || continue
  if [ "$(label_of "namespace/$ns")" = catalyx-kubeflow ]; then namespaces="$namespaces $ns"
  else block "namespace $ns exists without our label: not ours, so not removed; find out whose it is"; fi
done
going=" $profiles $namespaces "   # every namespace that goes
crds="$("$K" get crd -l "$LABEL" -o jsonpath='{range .items[*]}{.metadata.name}{"\t"}{.spec.scope}{"\t"}{.spec.names.kind}{"\n"}{end}' 2>/dev/null | grep -v "^$SHARED_CRD	" || true)"

# Objects of our CRDs: in a namespace that goes, or (cluster-wide) with our label, they go; any other one
# blocks, because deleting its CRD deletes it.
inside=""   # "namespace resource" pairs to delete in step 2
while IFS=$'\t' read -r crd scope kind; do
  [ -n "$crd" ] || continue
  # "|" between the fields: a tab is whitespace to read, and a cluster-wide object has no namespace
  while IFS='|' read -r ns name part; do
    [ -n "$name" ] || continue
    if [ "$scope" = Namespaced ]; then
      if [[ "$going" == *" $ns "* ]]; then
        case " $NAMESPACES " in *" $ns "*) inside="$inside$ns $crd"$'\n' ;; esac
      else block "$kind $name in namespace $ns, which stays (workspaces: turn them off in Catalyx first)"; fi
    elif [ "$part" != catalyx-kubeflow ]; then
      block "$kind $name (cluster-wide, not ours: a workspace's profile, or another install's)"
    fi
  done < <("$K" get "$crd" -A -o jsonpath="{range .items[*]}{.metadata.namespace}|{.metadata.name}|{.metadata.labels['app\.kubernetes\.io/part-of']}{\"\n\"}{end}" 2>/dev/null || true)
done <<< "$crds"
inside="$(sort -u <<< "$inside" | grep -v '^$' || true)"
if "$K" -n "$CATALYX_NAMESPACE" get deploy catalyx-workspaces >/dev/null 2>&1; then
  block "the workspaces reconciler runs in $CATALYX_NAMESPACE: it makes Profiles; upgrade Catalyx with workspaces.enabled=false first"
fi

# Webhook configurations that call a service in a namespace that goes, whoever made them.
webhooks="$(
  "$K" get mutatingwebhookconfigurations,validatingwebhookconfigurations \
    -o jsonpath='{range .items[*]}{.kind}{" "}{.metadata.name}{" "}{range .webhooks[*]}{.clientConfig.service.namespace}{" "}{end}{"\n"}{end}' 2>/dev/null |
  while read -r kind name rest; do
    for ns in $rest; do
      if [[ "$going" == *" $ns "* ]]; then echo "$(tr '[:upper:]' '[:lower:]' <<< "$kind").admissionregistration.k8s.io/$name"; break; fi
    done
  done | sort -u || true
)"
# Cluster-wide objects of ours, of every kind the cluster serves; namespaces, Profiles and CRDs are
# handled in their own steps, the shared KServe objects are kept.
cluster="$(
  "$K" api-resources --namespaced=false --verbs=list,delete -o name 2>/dev/null |
  grep -vx -e namespaces -e customresourcedefinitions.apiextensions.k8s.io -e profiles.kubeflow.org \
    -e mutatingwebhookconfigurations.admissionregistration.k8s.io -e validatingwebhookconfigurations.admissionregistration.k8s.io \
    -e "$SHARED_CRD" |
  while read -r r; do "$K" get "$r" -l "$LABEL" -o name 2>/dev/null </dev/null || true; done
)"
ours_webhooks="$("$K" get mutatingwebhookconfigurations,validatingwebhookconfigurations -l "$LABEL" -o name 2>/dev/null || true)"
webhooks="$(printf '%s\n%s\n' "$webhooks" "$ours_webhooks" | grep -v '^$' | sort -u || true)"

# ---------------------------------------------------------------- plan
log "what would be removed"
for p in $profiles; do
  echo "    PROFILE    $p, its namespace and everything in it:"
  for r in inferenceservices.serving.kserve.io notebooks.kubeflow.org persistentvolumeclaims; do
    "$K" -n "$p" get "$r" -o name 2>/dev/null | sed 's/^/                 /' || true
  done
done
for ns in $namespaces; do
  echo "    NAMESPACE  $ns, with its volumes:"
  "$K" -n "$ns" get persistentvolumeclaims --no-headers -o custom-columns=N:.metadata.name,S:.spec.resources.requests.storage 2>/dev/null | sed 's/^/                 /' || true
done
[ -z "$inside" ] || awk '{c[$2" in "$1]++} END{for (x in c) printf "    OBJECTS    %s (first, while their controllers run)\n", x}' <<< "$inside" | sort
for w in $webhooks; do echo "    WEBHOOK    $w"; done
[ -z "$cluster" ] || awk -F/ '{c[$1]++} END{for (x in c) printf "    CLUSTER    %-55s %d\n", x, c[x]}' <<< "$cluster" | sort
[ -z "$crds" ] || echo "    CRD        $(grep -c . <<< "$crds") of ours, last: $(cut -f3 <<< "$crds" | tr '\n' ' ')"
[ -n "$profiles$namespaces$inside$webhooks$cluster$crds" ] || echo "    nothing: no object of ours is left"
log "kept"
"$K" get crd "$SHARED_CRD" >/dev/null 2>&1 &&
  echo "    SHARED     CRD $SHARED_CRD and its ClusterStorageContainer default (D56): other KServe installs use them"
echo "    the cluster's Istio and cert-manager, and every other namespace"
log "what blocks the removal"
if [ -n "$blocks" ]; then printf '%s' "$blocks"; else echo "    none"; fi

if [ "$MODE" = plan ]; then
  log "plan only: nothing was changed. To remove the above: $0 apply"
  exit 0
fi
[ -z "$blocks" ] || die "something blocks the removal (above): nothing was changed"
[ -n "$profiles$namespaces$inside$webhooks$cluster$crds" ] || { log "nothing to remove"; exit 0; }

# ---------------------------------------------------------------- apply
printf '\nThis deletes Kubeflow, every model and notebook in the namespaces above and their volumes.\nType "delete kubeflow" to go on: '
read -r answer; [ "$answer" = "delete kubeflow" ] || die "stopped, nothing was changed"

# until_gone <what> <kubectl get arguments...>: waits until the list is empty, or stops the script
until_gone() {
  local what="$1" left="" t=0; shift
  while [ "$t" -lt "$WAIT" ]; do
    left="$("$K" get "$@" -o name 2>/dev/null </dev/null || true)"
    [ -z "$left" ] && return 0
    sleep 5; t=$((t + 5))
  done
  printf '%s\n' "$left" | sed 's/^/    still there: /'
  die "$what not gone after $WAIT s: find what holds it (oc get <it> -o yaml: finalizers), then run apply again"
}

if [ -n "$profiles" ]; then
  log "1. profiles and their namespaces: $(xargs <<< "$profiles")"
  # shellcheck disable=SC2086
  "$K" delete profiles.kubeflow.org $profiles --ignore-not-found --wait=false
  # shellcheck disable=SC2086
  until_gone "profiles" profiles.kubeflow.org $profiles
  # The profile controller's namespace goes with its Profile; one left over is ours too.
  for p in $profiles; do "$K" delete namespace "$p" --ignore-not-found --wait=false; done
  for p in $profiles; do until_gone "namespace $p" namespace "$p"; done
fi
if [ -n "$inside" ]; then
  log "2. objects of our CRDs in $(xargs <<< "$namespaces")"
  while read -r ns crd; do "$K" -n "$ns" delete "$crd" --all --ignore-not-found --wait=false; done <<< "$inside"
  while read -r ns crd; do until_gone "$crd in $ns" -n "$ns" "$crd"; done <<< "$inside"
fi
if [ -n "$webhooks" ]; then
  log "3. webhook configurations"
  # shellcheck disable=SC2086
  "$K" delete $webhooks --ignore-not-found
fi
if [ -n "$namespaces" ]; then
  log "4. namespaces $(xargs <<< "$namespaces")"
  # shellcheck disable=SC2086
  "$K" delete namespace $namespaces --ignore-not-found --wait=false
  for ns in $namespaces; do until_gone "namespace $ns" namespace "$ns"; done
fi
if [ -n "$cluster" ]; then
  log "5. cluster-wide objects of ours ($(grep -c . <<< "$cluster"))"
  xargs "$K" delete --ignore-not-found >/dev/null <<< "$cluster"
fi
if [ -n "$crds" ]; then
  log "6. CRDs ($(grep -c . <<< "$crds"))"
  cut -f1 <<< "$crds" | sed 's|^|customresourcedefinition/|' | xargs "$K" delete --ignore-not-found >/dev/null
fi
log "removed"
echo "    Catalyx: upgrade it without --set hosts.kubeflow=... (removes the Keycloak client kubeflow)."
echo "    LiteLLM: delete the models that pointed at the removed namespace (admin UI, Models)."
echo "    Kept: $SHARED_CRD and its object default, if they exist (shared, D56)."
