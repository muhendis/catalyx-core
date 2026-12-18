#!/usr/bin/env bash
# Read-only checks for app and model hosting (docs/hosting.md): what the cluster offers for each step of the
# hosting plan. Changes nothing: only get, list and "auth can-i". Run it as a cluster admin (some objects are
# cluster-wide) and send the output to the Catalyx team.
#
#   export KUBECONFIG=~/.kube/config            # the file your oc login wrote
#   export CATALYX_NAMESPACE=ai-platform-poc    # the namespace Catalyx is installed in
#   core/scripts/hosting-preflight.sh
#
# Verdicts: OK, INFO (a fact to know), WARN (works, but look), BLOCK (that step cannot run as planned).
set -uo pipefail
CATALYX_NAMESPACE="${CATALYX_NAMESPACE:?set CATALYX_NAMESPACE to the namespace Catalyx is installed in, e.g. export CATALYX_NAMESPACE=ai-platform-poc}"
K="${KUBECTL:-kubectl}"
blocks=0; warns=0
ok()    { printf '  \033[32mOK\033[0m     %s\n' "$*"; }
info()  { printf '  INFO   %s\n' "$*"; }
warn()  { printf '  \033[33mWARN\033[0m   %s\n' "$*"; warns=$((warns + 1)); }
block() { printf '  \033[31mBLOCK\033[0m  %s\n' "$*"; blocks=$((blocks + 1)); }
has_crd() { $K get crd "$1" >/dev/null 2>&1; }
served() { $K get crd "$1" -o jsonpath='{range .spec.versions[?(@.served==true)]}{.name} {end}' 2>/dev/null; }
images() { $K get deploy -A "$@" -o jsonpath='{range .items[*]}{.metadata.namespace}/{.metadata.name} {.spec.template.spec.containers[0].image}{"\n"}{end}' 2>/dev/null; }
# minor <version>: the minor number of "1.31" or "4.18.12"
minor() { printf '%s' "$1" | cut -d. -f2; }

echo "== cluster"
$K get --raw /version >/dev/null 2>&1 || { echo "cannot reach the cluster (KUBECONFIG=${KUBECONFIG:-~/.kube/config})"; exit 2; }
kver="$($K version -o json 2>/dev/null | sed -n 's/.*"gitVersion": *"v\([0-9]*\.[0-9]*\).*/\1/p' | tail -1)"
ocp="$($K get clusterversion version -o jsonpath='{.status.desired.version}' 2>/dev/null)"
user="$($K auth whoami -o jsonpath='{.status.userInfo.username}' 2>/dev/null || echo '?')"
info "user $user, OpenShift ${ocp:-not OpenShift}, Kubernetes ${kver:-?}"
[ "$($K auth can-i list customresourcedefinitions 2>/dev/null)" = yes ] || warn "you may not list CRDs: run this as a cluster admin, or the answers below are incomplete"
kmin="$(minor "${kver:-1.0}")"
default_sc="$($K get storageclass -o jsonpath='{range .items[?(@.metadata.annotations.storageclass\.kubernetes\.io/is-default-class=="true")]}{.metadata.name} {end}' 2>/dev/null)"
if [ -n "$default_sc" ]; then ok "default StorageClass: $default_sc"; else warn "no default StorageClass (model caches and app volumes need one)"; fi

echo "== step 2: Knative Serving (apps that scale to zero, revisions)"
if has_crd services.serving.knative.dev; then
  ok "Knative Serving is installed (serves: $(served services.serving.knative.dev))"
  images -n knative-serving -l app=controller | sed 's/^/         /'
  kourier="$(images -l app=3scale-kourier-gateway)"; netistio="$(images -n knative-serving -l app=net-istio-controller)"
  [ -n "$kourier" ] && info "networking layer: Kourier ($(printf '%s' "$kourier" | head -1))"
  [ -n "$netistio" ] && info "networking layer: net-istio"
  [ -z "$kourier$netistio" ] && warn "no Knative networking layer found (Kourier or net-istio)"
else
  info "Knative Serving is not installed"
  if $K get packagemanifest serverless-operator -n openshift-marketplace >/dev/null 2>&1; then
    chan="$($K get packagemanifest serverless-operator -n openshift-marketplace -o jsonpath='{.status.defaultChannel}' 2>/dev/null)"
    csv="$($K get packagemanifest serverless-operator -n openshift-marketplace -o jsonpath="{.status.channels[?(@.name==\"$chan\")].currentCSV}" 2>/dev/null)"
    info "OpenShift Serverless is offered by OperatorHub: channel $chan, $csv (Red Hat's supported Knative for this OpenShift)"
  else
    info "OpenShift Serverless is not in this cluster's OperatorHub catalog"
  fi
  if [ "${kmin:-0}" -lt 32 ]; then
    warn "Kubernetes ${kver:-?}: the Knative releases the community still supports need a newer Kubernetes; upstream Knative here means an unsupported old release"
  fi
fi

echo "== step 3: what Catalyx may do today (the API's own account)"
for r in "create deployments.apps" "create services" "create horizontalpodautoscalers.autoscaling" "create inferenceservices.serving.kserve.io"; do
  # shellcheck disable=SC2086
  if [ "$($K auth can-i $r -n "$CATALYX_NAMESPACE-models" --as "system:serviceaccount:$CATALYX_NAMESPACE:catalyx-api" 2>/dev/null)" = yes ]; then
    info "catalyx-api may $r in $CATALYX_NAMESPACE-models"
  else
    info "catalyx-api may not $r in $CATALYX_NAMESPACE-models (expected today: hosting brings its own rights)"
  fi
done

echo "== step 6: KServe (classical models)"
kserve="$(images -l control-plane=kserve-controller-manager)"
if [ -n "$kserve" ]; then
  ok "KServe controller: $(printf '%s' "$kserve" | tr '\n' ' ')"
  mode="$($K -n kubeflow get configmap inferenceservice-config -o jsonpath='{.data.deploy}' 2>/dev/null | tr -d '\n ')"
  info "default deployment mode: ${mode:-?} (Catalyx uses Standard / RawDeployment, D56)"
  runtimes="$($K get clusterservingruntimes -o jsonpath='{range .items[*]}{.metadata.name} {end}' 2>/dev/null)"
  info "ready-made model servers: ${runtimes:-none}"
else
  block "no KServe controller: install Kubeflow with KServe first (docs/kubeflow.md)"
fi
if $K get namespace "$CATALYX_NAMESPACE-models" >/dev/null 2>&1; then ok "model namespace $CATALYX_NAMESPACE-models exists"
else warn "no namespace $CATALYX_NAMESPACE-models (addons/kubeflow/install.sh makes it)"; fi

echo "== step 7: LLMInferenceService, llm-d and the Gateway API Inference Extension"
if has_crd llminferenceservices.serving.kserve.io; then
  info "LLMInferenceService CRD exists (serves: $(served llminferenceservices.serving.kserve.io)); owner: $($K get crd llminferenceservices.serving.kserve.io -o jsonpath='{.metadata.annotations.meta\.helm\.sh/release-namespace}/{.metadata.annotations.meta\.helm\.sh/release-name}' 2>/dev/null)"
else
  info "no LLMInferenceService CRD (KServe 0.15, installed with Kubeflow 1.10.2, has none; it came with KServe 0.16)"
fi
helm_rel="$($K get secret -A -l owner=helm,name=llmisvc-crd -o jsonpath='{range .items[*]}{.metadata.namespace}/{.metadata.name} {end}' 2>/dev/null)"
[ -n "$helm_rel" ] && info "Helm release llmisvc-crd: $helm_rel"
if has_crd gateways.gateway.networking.k8s.io; then
  info "Gateway API CRDs: bundle $($K get crd gateways.gateway.networking.k8s.io -o jsonpath='{.metadata.annotations.gateway\.networking\.k8s\.io/bundle-version}' 2>/dev/null), serves $(served gateways.gateway.networking.k8s.io)"
  info "GatewayClasses: $($K get gatewayclass -o jsonpath='{range .items[*]}{.metadata.name}={.spec.controllerName} {end}' 2>/dev/null)"
else
  info "no Gateway API CRDs"
fi
gie=""
for c in inferencepools.inference.networking.k8s.io inferencepools.inference.networking.x-k8s.io; do has_crd "$c" && gie="$gie $c($(served "$c"))"; done
if [ -n "$gie" ]; then info "Inference Extension CRDs:$gie"; else info "no Gateway API Inference Extension CRDs (InferencePool)"; fi
if has_crd leaderworkersets.leaderworkerset.x-k8s.io; then info "LeaderWorkerSet is installed (multi-node models)"; else info "no LeaderWorkerSet (needed only for models across nodes)"; fi
istiod="$(images -l app=istiod)"
[ -n "$istiod" ] && info "Istio: $(printf '%s' "$istiod" | tr '\n' ' ')"
if [ "${kmin:-0}" -lt 32 ]; then
  block "Kubernetes ${kver:-?}: LLMInferenceService and llm-d need Kubernetes 1.32 or newer; Red Hat's llm-d needs OpenShift 4.19.9 or newer"
fi
if has_crd datascienceclusters.datasciencecluster.opendatahub.io; then info "OpenShift AI / Open Data Hub is installed: tell the Catalyx team (it has its own KServe)"; fi

echo "== step 7: GPUs"
gpus="$($K get nodes -o jsonpath='{range .items[?(@.status.allocatable.nvidia\.com/gpu)]}{.metadata.name} {.status.allocatable.nvidia\.com/gpu} {.metadata.labels.nvidia\.com/gpu\.product} {.metadata.labels.nvidia\.com/gpu\.memory}{"\n"}{end}' 2>/dev/null)"
if [ -n "$gpus" ]; then
  printf '%s\n' "$gpus" | while read -r n c p m; do ok "node $n: $c x ${p:-GPU} ${m:+(${m} MiB)}"; done
else
  warn "no node offers nvidia.com/gpu: LLMs cannot run"
fi
if has_crd clusterpolicies.nvidia.com; then
  info "NVIDIA GPU Operator: ClusterPolicy $($K get clusterpolicies -o jsonpath='{range .items[*]}{.metadata.name}={.status.state} {end}' 2>/dev/null)"
else
  info "no NVIDIA GPU Operator ClusterPolicy (the GPUs come from another driver setup)"
fi
dcgm="$($K get pods -A -l app=nvidia-dcgm-exporter -o jsonpath='{range .items[*]}{.metadata.namespace}/{.metadata.name} {end}' 2>/dev/null)"
if [ -n "$dcgm" ]; then info "DCGM exporter (GPU metrics): $dcgm"; else info "no DCGM exporter pods (GPU metrics, step 10)"; fi
used="$($K get pods -A --field-selector=status.phase=Running -o jsonpath='{range .items[*]}{range .spec.containers[*]}{.resources.limits.nvidia\.com/gpu}{" "}{end}{end}' 2>/dev/null | tr ' ' '\n' | awk 'NF{s+=$1} END{print s+0}')"
info "GPUs in use by running pods: $used"

echo "== step 4: gRPC and streaming through the OpenShift router"
h2="$($K -n openshift-ingress-operator get ingresscontroller default -o jsonpath='{.metadata.annotations.ingress\.operator\.openshift\.io/default-enable-http2}' 2>/dev/null)"
h2c="$($K get ingresses.config cluster -o jsonpath='{.metadata.annotations.ingress\.operator\.openshift\.io/default-enable-http2}' 2>/dev/null)"
if [ "$h2" = true ] || [ "$h2c" = true ]; then info "the router speaks HTTP/2 to clients"
else info "the router speaks HTTP/1.1 only (HTTP/2 is off): gRPC from outside the cluster cannot pass it"; fi

echo "== LiteLLM (MCP servers, A2A agents and models are registered there)"
litellm="$(images -n "$CATALYX_NAMESPACE-litellm" -l app.kubernetes.io/name=catalyx-litellm)"
if [ -n "$litellm" ]; then ok "LiteLLM: $(printf '%s' "$litellm" | tr '\n' ' ')"; else warn "LiteLLM not found in $CATALYX_NAMESPACE-litellm"; fi

echo
echo "$blocks BLOCK, $warns WARN. Send this output to the Catalyx team."
