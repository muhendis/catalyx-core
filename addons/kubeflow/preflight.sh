#!/usr/bin/env bash
# Read-only checks before installing Kubeflow next to Catalyx (D50). Changes nothing: only get, list
# and "auth can-i". Run it as the user who will install (a cluster admin) and send the output to the
# Catalyx team.
#
#   export KUBECONFIG=~/.kube/config     # the file your oc login wrote
#   export CATALYX_NAMESPACE=ai-platform-poc   # the namespace Catalyx is installed in
#   addons/kubeflow/preflight.sh
#
# Verdicts: OK, WARN (works, but look), BLOCK (fix before installing).
set -uo pipefail
CATALYX_NAMESPACE="${CATALYX_NAMESPACE:?set CATALYX_NAMESPACE to the namespace Catalyx is installed in, e.g. export CATALYX_NAMESPACE=ai-platform-poc}"
K="${KUBECTL:-kubectl}"
blocks=0; warns=0
ok()    { printf '  \033[32mOK\033[0m     %s\n' "$*"; }
warn()  { printf '  \033[33mWARN\033[0m   %s\n' "$*"; warns=$((warns + 1)); }
block() { printf '  \033[31mBLOCK\033[0m  %s\n' "$*"; blocks=$((blocks + 1)); }
has_crd() { $K get crd "$1" >/dev/null 2>&1; }
can() { [ "$($K auth can-i "$@" 2>/dev/null)" = yes ]; }
# ours <kind> <name> [-n ns]: made by an earlier addons/kubeflow/install.sh apply (its label); apply continues it
ours() { [ "$($K get "$@" -o jsonpath="{.metadata.labels['app\.kubernetes\.io/part-of']}" 2>/dev/null)" = catalyx-kubeflow ]; }

echo "== cluster"
server="$($K config view --minify -o jsonpath='{.clusters[0].cluster.server}' 2>/dev/null)"
$K get --raw /version >/dev/null 2>&1 || { echo "cannot reach the cluster (KUBECONFIG=${KUBECONFIG:-~/.kube/config})"; exit 2; }
kver="$($K version -o json 2>/dev/null | sed -n 's/.*"gitVersion": *"v\([0-9]*\.[0-9]*\).*/\1/p' | tail -1)"
ocp="$($K get clusterversion version -o jsonpath='{.status.desired.version}' 2>/dev/null)"
user="$($K auth whoami -o jsonpath='{.status.userInfo.username}' 2>/dev/null || echo '?')"
echo "  $server, user $user, OpenShift ${ocp:-?}, Kubernetes ${kver:-?}"
case "$kver" in
  1.31|1.32|1.33) ok "Kubernetes $kver is in Kubeflow 1.10.2's supported range (1.31-1.33)" ;;
  *) block "Kubernetes ${kver:-?} is outside Kubeflow 1.10.2's supported range (1.31-1.33)" ;;
esac

echo "== rights (installing Kubeflow needs a cluster admin)"
for r in customresourcedefinitions clusterroles clusterrolebindings mutatingwebhookconfigurations validatingwebhookconfigurations namespaces; do
  if can create "$r"; then ok "may create $r"; else block "may not create $r: a cluster admin must run the install"; fi
done

echo "== what the platform must provide (the cluster's own Istio and cert-manager; Kubeflow brings neither)"
# Kubeflow uses the cluster's Istio through its own gateway (D54): the shared gateway and the mesh
# configuration are not changed, so whichever Istio runs here is used as it is.
istiod="$($K get deploy -A -l app=istiod -o jsonpath='{range .items[*]}{.metadata.namespace}/{.metadata.name} {.spec.template.spec.containers[0].image}{"\n"}{end}' 2>/dev/null)"
if [ -n "$istiod" ]; then
  ok "Istio control plane: $(printf '%s' "$istiod" | tr '\n' ' ')(used as it is; Kubeflow adds its own gateway)"
  if has_crd servicemeshcontrolplanes.maistra.io; then warn "OpenShift Service Mesh 2 is installed: tell us whether Kubeflow's namespace may join that mesh"; fi
else
  block "no Istio control plane (istiod) found: Kubeflow needs Istio for its gateway and per-user access"
fi
if has_crd certificates.cert-manager.io; then ok "cert-manager is installed"
else block "no cert-manager: install the cert-manager Operator for Red Hat OpenShift from OperatorHub"; fi
has_crd services.serving.knative.dev && warn "Knative Serving (OpenShift Serverless) is installed: we do not use it (KServe Standard mode); nothing to change"

echo "== objects Kubeflow would create that already exist (a conflict could change someone else's setup)"
# KServe (D56): a second KServe controller would act on the same models; the CRD clusterstoragecontainers
# and its object "default" are shared between KServe installs and used as they are.
other="$($K get deploy -A -l 'control-plane=kserve-controller-manager,app.kubernetes.io/part-of!=catalyx-kubeflow' -o jsonpath='{range .items[*]}{.metadata.namespace}/{.metadata.name} {end}' 2>/dev/null)"
if [ -n "$other" ]; then block "a KServe controller runs already: $other(two would act on the same models)"; else ok "no other KServe controller runs"; fi
if has_crd clusterstoragecontainers.serving.kserve.io; then
  served="$($K get crd clusterstoragecontainers.serving.kserve.io -o jsonpath='{range .spec.versions[?(@.served==true)]}{.name} {end}' 2>/dev/null)"
  if grep -qw v1alpha1 <<< "$served"; then ok "clusterstoragecontainers.serving.kserve.io exists (another install): shared, used as it is"
  else block "clusterstoragecontainers.serving.kserve.io exists without v1alpha1 (serves: $served), which KServe 0.15 needs"; fi
fi
crds="notebooks.kubeflow.org poddefaults.kubeflow.org profiles.kubeflow.org scheduledworkflows.kubeflow.org viewers.kubeflow.org
clusterworkflowtemplates.argoproj.io cronworkflows.argoproj.io workflows.argoproj.io workflowtemplates.argoproj.io
workflowartifactgctasks.argoproj.io workfloweventbindings.argoproj.io workflowtaskresults.argoproj.io workflowtasksets.argoproj.io
compositecontrollers.metacontroller.k8s.io controllerrevisions.metacontroller.k8s.io decoratorcontrollers.metacontroller.k8s.io
clusterservingruntimes.serving.kserve.io inferencegraphs.serving.kserve.io inferenceservices.serving.kserve.io
localmodelcaches.serving.kserve.io localmodelnodegroups.serving.kserve.io localmodelnodes.serving.kserve.io
servingruntimes.serving.kserve.io trainedmodels.serving.kserve.io"
found=""; mine=0; total=0
for c in $crds; do
  total=$((total + 1)); has_crd "$c" || continue
  if ours crd "$c"; then mine=$((mine + 1)); else found="$found $c"; fi
done
if [ -n "$found" ]; then block "these CRDs exist already (another Kubeflow, KServe, OpenShift AI or Argo Workflows?):$found"
elif [ "$mine" -gt 0 ]; then ok "$mine of the $total CRDs Kubeflow brings exist from an earlier apply (ours: apply continues), none of anyone else"
else ok "none of the $total CRDs Kubeflow brings exists yet (besides the shared one above)"; fi
for ns in kubeflow oauth2-proxy "$CATALYX_NAMESPACE-models"; do
  if ! $K get namespace "$ns" >/dev/null 2>&1; then ok "namespace $ns is free"
  elif ours namespace "$ns"; then ok "namespace $ns exists from an earlier apply (ours: apply continues)"
  else warn "namespace $ns exists already: what runs there?"; fi
done
if ! $K get priorityclass workflow-controller >/dev/null 2>&1; then ok "PriorityClass workflow-controller is free"
elif ours priorityclass workflow-controller; then ok "PriorityClass workflow-controller exists from an earlier apply (ours)"
else block "PriorityClass workflow-controller exists already"; fi

echo "== capacity (the first install uses about 6 GiB memory and 2 CPU (Kubeflow's measured use) and 40 GiB of volumes, plus Service Mesh and cert-manager)"
if $K get nodes >/dev/null 2>&1; then
  $K get nodes -o custom-columns='NODE:.metadata.name,ROLES:.metadata.labels.node-role\.kubernetes\.io/worker,CPU:.status.allocatable.cpu,MEMORY:.status.allocatable.memory,GPU:.status.allocatable.nvidia\.com/gpu,TAINTS:.spec.taints[*].key' 2>/dev/null | sed 's/^/  /'
  workers="$($K get nodes -l node-role.kubernetes.io/worker -o name 2>/dev/null | wc -l)"
  if [ "$workers" -gt 0 ]; then ok "$workers node(s) with the worker role"; else warn "no node has the worker role: Kubeflow would share the control plane node"; fi
  gpus="$($K get nodes -o jsonpath='{range .items[*]}{.status.allocatable.nvidia\.com/gpu}{"\n"}{end}' 2>/dev/null | awk '{s+=$1} END {print s+0}')"
  if [ "$gpus" -gt 0 ]; then ok "$gpus NVIDIA GPU(s) allocatable"; else warn "no NVIDIA GPU allocatable (NVIDIA GPU Operator?): models run on CPU only"; fi
else
  warn "may not list nodes: a cluster admin can run this part"
fi
sc="$($K get storageclass -o jsonpath='{range .items[?(@.metadata.annotations.storageclass\.kubernetes\.io/is-default-class=="true")]}{.metadata.name}{end}' 2>/dev/null)"
if [ -n "$sc" ]; then ok "default StorageClass: $sc"; else block "no default StorageClass: Pipelines and notebooks need volumes"; fi

echo "== pod security"
if $K get clusterrole system:openshift:scc:nonroot-v2 >/dev/null 2>&1; then
  ok "ClusterRole system:openshift:scc:nonroot-v2 exists (addons/kubeflow/overlay grants it to the Pipelines service accounts that run as fixed non-root UIDs, nothing more)"
else
  warn "ClusterRole system:openshift:scc:nonroot-v2 not found (or not visible to you): addons/kubeflow/overlay/openshift-scc.yaml needs it"
fi

echo
echo "Result: $blocks blocking, $warns to look at. Nothing was changed."
[ "$blocks" -eq 0 ]
