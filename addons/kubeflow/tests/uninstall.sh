#!/usr/bin/env bash
# Tests addons/kubeflow/uninstall.sh in K3s in a throwaway container (no real cluster is touched): a stand-in
# Kubeflow install (our label on namespaces, CRDs, a profile, cluster-wide objects; a webhook of Pipelines
# without our label), objects that are not ours next to it, and the things that must block the removal.
#   bash addons/kubeflow/tests/uninstall.sh        (needs docker)
set -uo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
K3S=docker.io/rancher/k3s:v1.31.4-k3s1   # OpenShift 4.18's Kubernetes
NAME=catalyx-uninstall-test-$$
W="$(mktemp -d)"
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1; rm -rf "$W"; }
trap cleanup EXIT

docker run -d --rm --privileged --name "$NAME" --tmpfs /run --tmpfs /var/run "$K3S" server \
  --disable=traefik,metrics-server,servicelb --write-kubeconfig-mode=644 >/dev/null || exit 2
k() { docker exec -i "$NAME" kubectl "$@"; }
for _ in $(seq 1 90); do k get --raw /readyz >/dev/null 2>&1 && break; sleep 2; done
for _ in $(seq 1 60); do k -n kube-system get sa default >/dev/null 2>&1 && break; sleep 2; done
k get --raw /readyz >/dev/null 2>&1 || { echo "K3s did not start"; exit 2; }
# The script's kubectl: the one in the container (no stdin, as kubectl reads none here)
printf '#!/bin/sh\nexec docker exec %s kubectl "$@"\n' "$NAME" > "$W/kubectl"; chmod +x "$W/kubectl"
run() { CATALYX_NAMESPACE=ai-platform-poc KUBECTL="$W/kubectl" KUBECONFIG=/dev/null WAIT="${WAIT_S:-120}" bash "$ROOT/addons/kubeflow/uninstall.sh" "$@"; }

pass=0; fail=0
check() {   # check <name> <command...>: the command succeeds
  local name="$1"; shift
  if "$@" >/dev/null 2>&1; then pass=$((pass + 1)); echo "  ok    $name"; else fail=$((fail + 1)); echo "  FAIL  $name"; fi
}
has() { grep -q -- "$2" <<< "$1"; }
exists() { k get "$@" >/dev/null 2>&1; }
gone() { ! k get "$@" >/dev/null 2>&1; }

crd() {   # crd <plural> <group> <Kind> <Namespaced|Cluster> [ours]
  local labels=""; [ "${5:-}" = ours ] && labels='labels: { app.kubernetes.io/part-of: catalyx-kubeflow }'
  cat <<Y
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata: { name: $1.$2, $labels }
spec:
  group: $2
  scope: $4
  names: { plural: $1, singular: $(tr '[:upper:]' '[:lower:]' <<< "$3"), kind: $3 }
  versions: [{ name: v1, served: true, storage: true, schema: { openAPIV3Schema: { type: object, x-kubernetes-preserve-unknown-fields: true } } }]
---
Y
}
OURS='labels: { app.kubernetes.io/part-of: catalyx-kubeflow }'
{
  crd profiles kubeflow.org Profile Cluster ours
  crd notebooks kubeflow.org Notebook Namespaced ours
  crd scheduledworkflows kubeflow.org ScheduledWorkflow Namespaced ours
  crd clusterservingruntimes serving.kserve.io ClusterServingRuntime Cluster ours
  crd clusterstoragecontainers serving.kserve.io ClusterStorageContainer Cluster ours
} | k apply -f - >/dev/null
k wait --for=condition=Established crd --all --timeout=60s >/dev/null
k apply -f - >/dev/null <<Y
apiVersion: v1
kind: Namespace
metadata: { name: kubeflow, $OURS }
---
apiVersion: v1
kind: Namespace
metadata: { name: oauth2-proxy, $OURS }
---
apiVersion: v1
kind: Namespace
metadata: { name: ai-platform-poc }
---
apiVersion: v1
kind: Namespace
metadata: { name: elsewhere }
---
apiVersion: kubeflow.org/v1
kind: Profile
metadata: { name: ai-platform-poc-models, $OURS }
---
apiVersion: v1
kind: Namespace
metadata: { name: ai-platform-poc-models }
---
apiVersion: kubeflow.org/v1
kind: Notebook
metadata: { name: nb, namespace: ai-platform-poc-models }
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata: { name: data, namespace: kubeflow }
spec: { accessModes: [ReadWriteOnce], resources: { requests: { storage: 1Gi } } }
---
apiVersion: kubeflow.org/v1
kind: ScheduledWorkflow
metadata: { name: nightly, namespace: kubeflow, finalizers: [example.com/hold] }   # its controller is gone: it holds
---
apiVersion: v1
kind: ConfigMap
metadata: { name: c, namespace: oauth2-proxy, $OURS }
---
apiVersion: serving.kserve.io/v1
kind: ClusterServingRuntime
metadata: { name: kserve-sklearnserver, $OURS }
---
apiVersion: serving.kserve.io/v1
kind: ClusterStorageContainer
metadata: { name: default, $OURS }
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata: { name: kubeflow-edit, $OURS }
rules: []
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata: { name: kubeflow-edit, $OURS }
roleRef: { apiGroup: rbac.authorization.k8s.io, kind: ClusterRole, name: kubeflow-edit }
subjects: [{ kind: ServiceAccount, name: default, namespace: kubeflow }]
---
apiVersion: scheduling.k8s.io/v1
kind: PriorityClass
metadata: { name: kubeflow-high, $OURS }
value: 1000
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata: { name: catalyx-notebooks, $OURS }
spec:
  matchConstraints: { resourceRules: [{ apiGroups: [kubeflow.org], apiVersions: ["*"], operations: [CREATE], resources: [notebooks] }] }
  validations: [{ expression: "true" }]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata: { name: keep-me }
rules: []
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingWebhookConfiguration
metadata: { name: cache-webhook-kubeflow }
webhooks:
  - name: cache.kubeflow.example.com
    clientConfig: { service: { name: cache-server, namespace: kubeflow, path: /mutate } }
    rules: [{ apiGroups: [example.com], apiVersions: ["*"], operations: [CREATE], resources: [foos] }]
    failurePolicy: Ignore
    sideEffects: None
    admissionReviewVersions: [v1]
---
apiVersion: admissionregistration.k8s.io/v1
kind: MutatingWebhookConfiguration
metadata: { name: kserve-webhook, $OURS }
webhooks:
  - name: kserve.example.com
    clientConfig: { service: { name: kserve-webhook, namespace: kubeflow, path: /m } }
    rules: [{ apiGroups: [example.com], apiVersions: ["*"], operations: [CREATE], resources: [bazs] }]
    failurePolicy: Ignore
    sideEffects: None
    admissionReviewVersions: [v1]
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingWebhookConfiguration
metadata: { name: someone-else }
webhooks:
  - name: else.example.com
    clientConfig: { service: { name: x, namespace: elsewhere, path: /v } }
    rules: [{ apiGroups: [example.com], apiVersions: ["*"], operations: [CREATE], resources: [bars] }]
    failurePolicy: Ignore
    sideEffects: None
    admissionReviewVersions: [v1]
Y
# What must block: a workspace's profile, a notebook in a namespace that stays, the workspaces reconciler.
k apply -f - >/dev/null <<Y
apiVersion: kubeflow.org/v1
kind: Profile
metadata: { name: ai-platform-poc-u-alice }
---
apiVersion: kubeflow.org/v1
kind: Notebook
metadata: { name: stray, namespace: elsewhere }
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: catalyx-workspaces, namespace: ai-platform-poc }
spec:
  replicas: 0
  selector: { matchLabels: { app: w } }
  template: { metadata: { labels: { app: w } }, spec: { containers: [{ name: w, image: busybox }] } }
Y

echo "== blocked"
out="$(run plan 2>&1)"; echo "$out" > "$W/plan-blocked.txt"
check "plan names the workspace's profile"       has "$out" "BLOCK  Profile ai-platform-poc-u-alice"
check "plan names the notebook that stays"        has "$out" "BLOCK  Notebook stray in namespace elsewhere"
check "plan names the workspaces reconciler"      has "$out" "BLOCK  the workspaces reconciler"
out="$(echo "delete kubeflow" | run apply 2>&1)"
check "apply refuses while something blocks"      has "$out" "something blocks the removal"
check "nothing was removed"                       exists namespace kubeflow
check "nothing was removed (profile)"             exists profiles.kubeflow.org ai-platform-poc-models

k delete profiles.kubeflow.org ai-platform-poc-u-alice >/dev/null
k -n elsewhere delete notebooks.kubeflow.org stray >/dev/null
k -n ai-platform-poc delete deploy catalyx-workspaces >/dev/null

echo "== plan"
out="$(run plan 2>&1)"; echo "$out" > "$W/plan.txt"
check "no blocks"                                 has "$out" "what blocks the removal"$'\n'"    none"
check "the profile and its notebook"              has "$out" "PROFILE    ai-platform-poc-models"
check "namespace kubeflow with its volume"        has "$out" "NAMESPACE  kubeflow"
check "namespace oauth2-proxy"                    has "$out" "NAMESPACE  oauth2-proxy"
check "objects of our CRDs in kubeflow first"     has "$out" "OBJECTS    scheduledworkflows.kubeflow.org in kubeflow"
check "Pipelines' webhook, not ours by label"     has "$out" "WEBHOOK    validatingwebhookconfiguration.admissionregistration.k8s.io/cache-webhook-kubeflow"
check "our webhook once (by label and by service)" test "$(grep -c 'WEBHOOK .*/kserve-webhook$' <<< "$out")" = 1
check "not someone else's webhook"                bash -c "! grep -q someone-else <<< \"\$1\"" _ "$out"
check "cluster-wide: ClusterRoles"                has "$out" "CLUSTER    clusterrole.rbac.authorization.k8s.io"
check "cluster-wide: not keep-me"                 bash -c "! grep -q keep-me <<< \"\$1\"" _ "$out"
check "4 CRDs, the shared one kept"               has "$out" "CRD        4 of ours"
check "the shared KServe CRD is listed as kept"   has "$out" "SHARED     CRD clusterstoragecontainers.serving.kserve.io"
check "plan changes nothing"                      exists namespace oauth2-proxy
out="$(echo "no" | run apply 2>&1)"
check "a wrong answer stops"                      has "$out" "stopped, nothing was changed"
check "a wrong answer changes nothing"            exists crd notebooks.kubeflow.org

echo "== apply stops at an object that does not go, and goes on when run again"
out="$(echo "delete kubeflow" | WAIT_S=10 run apply 2>&1)"; echo "$out" > "$W/apply-stuck.txt"
check "stops at the object that holds"            has "$out" "still there: scheduledworkflow.kubeflow.org/nightly"
check "says to run it again"                      has "$out" "then run apply again"
check "the profile went first"                    gone profiles.kubeflow.org ai-platform-poc-models
check "kubeflow not deleted under it"             bash -c "docker exec $NAME kubectl get namespace kubeflow -o jsonpath='{.status.phase}' | grep -qx Active"
check "CRDs not deleted yet"                      exists crd scheduledworkflows.kubeflow.org
k -n kubeflow patch scheduledworkflows.kubeflow.org nightly --type=merge -p '{"metadata":{"finalizers":null}}' >/dev/null
out="$(echo "delete kubeflow" | run apply 2>&1)"; echo "$out" > "$W/apply.txt"
check "apply finishes"                            has "$out" "m removed$"
check "profile namespace gone"                    gone namespace ai-platform-poc-models
check "kubeflow gone"                             gone namespace kubeflow
check "oauth2-proxy gone"                         gone namespace oauth2-proxy
check "Pipelines' webhook gone"                   gone validatingwebhookconfiguration cache-webhook-kubeflow
check "our webhook gone"                          gone mutatingwebhookconfiguration kserve-webhook
check "our ClusterRole and binding gone"          bash -c "! docker exec $NAME kubectl get clusterrole kubeflow-edit && ! docker exec $NAME kubectl get clusterrolebinding kubeflow-edit"
check "our PriorityClass and policy gone"         bash -c "! docker exec $NAME kubectl get priorityclass kubeflow-high && ! docker exec $NAME kubectl get validatingadmissionpolicy catalyx-notebooks"
check "our CRDs gone"                             bash -c "! docker exec $NAME kubectl get crd -l app.kubernetes.io/part-of=catalyx-kubeflow -o name | grep -v clusterstoragecontainers | grep -q ."
check "the shared CRD and its default kept"       exists clusterstoragecontainers.serving.kserve.io default
check "someone else's webhook kept"               exists validatingwebhookconfiguration someone-else
check "keep-me kept"                              exists clusterrole keep-me
check "other namespaces kept"                     exists namespace elsewhere
check "core namespace kept"                       exists namespace ai-platform-poc

echo "== again"
out="$(run plan 2>&1)"
check "plan: nothing of ours left"                has "$out" "nothing: no object of ours is left"
out="$(echo | run apply 2>&1)"
check "apply: nothing to remove, asks nothing"    has "$out" "nothing to remove"

echo "passed $pass, failed $fail"
if [ "$fail" -ne 0 ]; then for f in plan-blocked plan apply-stuck apply; do echo "--- $f"; cat "$W/$f.txt" 2>/dev/null; done; fi
[ "$fail" -eq 0 ]
