#!/usr/bin/env bash
# Tests addons/kubeflow/overlay/catalyx-workspaces.yaml (D57) and catalyx-hosting.yaml (D78) in a throwaway Kubernetes 1.31 API server (etcd and
# kube-apiserver in local containers, no cluster touched): the reconciler's and the API's rights, the scope
# policy that keeps the reconciler inside workspace and apps namespaces, the notebook limits policy and what
# may run in an apps namespace.
#   bash addons/kubeflow/tests/policies.sh        (needs docker, kubectl, openssl and addons/kubeflow/upstream)
set -uo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
U="$ROOT/addons/kubeflow/upstream"
K8S=v1.31.4   # OpenShift 4.18's Kubernetes
[ -d "$U/.git" ] || { echo "no addons/kubeflow/upstream (addons/kubeflow/install.sh plan fetches it)"; exit 2; }
W="$(mktemp -d)"; NET=catalyx-policy-test-$$; PORT=$((20000 + $$ % 10000))
cleanup() { docker stop "$NET-api" "$NET-etcd" >/dev/null 2>&1; docker network rm "$NET" >/dev/null 2>&1; }
trap cleanup EXIT
openssl genrsa -out "$W/sa.key" 2048 2>/dev/null && openssl rsa -in "$W/sa.key" -pubout -out "$W/sa.pub" 2>/dev/null
TOKEN="$(openssl rand -hex 16)"; echo "$TOKEN,admin,admin,system:masters" > "$W/tokens.csv"; chmod a+r "$W"/*
docker network create "$NET" >/dev/null
docker run -d --rm --name "$NET-etcd" --network "$NET" registry.k8s.io/etcd:3.5.15-0 etcd --data-dir=/tmp/etcd \
  --listen-client-urls=http://0.0.0.0:2379 --advertise-client-urls=http://$NET-etcd:2379 >/dev/null
docker run -d --rm --name "$NET-api" --network "$NET" -p "127.0.0.1:$PORT:6443" -v "$W:/pki:ro" "registry.k8s.io/kube-apiserver:$K8S" \
  kube-apiserver --etcd-servers="http://$NET-etcd:2379" --service-account-key-file=/pki/sa.pub \
  --service-account-signing-key-file=/pki/sa.key --service-account-issuer=https://kubernetes.default.svc \
  --token-auth-file=/pki/tokens.csv --authorization-mode=RBAC --cert-dir=/tmp/certs --secure-port=6443 \
  --service-cluster-ip-range=10.96.0.0/16 --allow-privileged=true >/dev/null
cat > "$W/kubeconfig" <<Y
apiVersion: v1
kind: Config
clusters: [{name: t, cluster: {server: "https://127.0.0.1:$PORT", insecure-skip-tls-verify: true}}]
users: [{name: a, user: {token: "$TOKEN"}}]
contexts: [{name: t, context: {cluster: t, user: a}}]
current-context: t
Y
export KUBECONFIG="$W/kubeconfig"
for _ in $(seq 1 60); do kubectl get --raw /readyz >/dev/null 2>&1 && break; sleep 1; done
kubectl get --raw /readyz >/dev/null 2>&1 || { echo "the test API server did not start"; exit 2; }

# What the cluster has: Kubeflow's Notebook and Profile CRDs, Istio's and Multus's (schemaless here), the
# Kubeflow roles and OpenShift's nonroot-v2 role (stand-ins), the two Catalyx accounts.
kubectl apply --server-side -f "$U/applications/jupyter/notebook-controller/upstream/crd/bases/kubeflow.org_notebooks.yaml" \
  -f "$U/applications/profiles/upstream/crd/bases/kubeflow.org_profiles.yaml" >/dev/null
kubectl apply -f - >/dev/null <<'Y'
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata: {name: authorizationpolicies.security.istio.io}
spec:
  group: security.istio.io
  names: {kind: AuthorizationPolicy, plural: authorizationpolicies}
  scope: Namespaced
  versions: [{name: v1beta1, served: true, storage: true, schema: {openAPIV3Schema: {type: object, x-kubernetes-preserve-unknown-fields: true}}}]
---
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata: {name: network-attachment-definitions.k8s.cni.cncf.io}
spec:
  group: k8s.cni.cncf.io
  names: {kind: NetworkAttachmentDefinition, plural: network-attachment-definitions}
  scope: Namespaced
  versions: [{name: v1, served: true, storage: true, schema: {openAPIV3Schema: {type: object, x-kubernetes-preserve-unknown-fields: true}}}]
---
# KEDA's ScaledObject (addons/keda, D89), schemaless here.
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata: {name: scaledobjects.keda.sh}
spec:
  group: keda.sh
  names: {kind: ScaledObject, plural: scaledobjects}
  scope: Namespaced
  versions: [{name: v1alpha1, served: true, storage: true, schema: {openAPIV3Schema: {type: object, x-kubernetes-preserve-unknown-fields: true}}}]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata: {name: kubeflow-admin}
rules: [{apiGroups: ["*"], resources: ["*"], verbs: ["*"]}]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata: {name: kubeflow-edit}
rules: [{apiGroups: [kubeflow.org], resources: ["*"], verbs: ["*"]}]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata: {name: kubeflow-view}
rules: [{apiGroups: [kubeflow.org], resources: ["*"], verbs: [get, list]}]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata: {name: "system:openshift:scc:nonroot-v2"}
rules: [{apiGroups: [security.openshift.io], resources: [securitycontextconstraints], resourceNames: [nonroot-v2], verbs: [use]}]
---
apiVersion: v1
kind: Namespace
metadata: {name: ai-platform-poc}
---
apiVersion: v1
kind: ServiceAccount
metadata: {name: catalyx-workspaces, namespace: ai-platform-poc}
---
apiVersion: v1
kind: ServiceAccount
metadata: {name: catalyx-api, namespace: ai-platform-poc}
Y
kubectl wait --for=condition=Established crd --all --timeout=60s >/dev/null
for f in catalyx-workspaces.yaml catalyx-hosting.yaml; do
  sed s/__CATALYX_NAMESPACE__/ai-platform-poc/g "$ROOT/addons/kubeflow/overlay/$f" | kubectl apply -f - >/dev/null
done
sleep 2   # the policies take a moment to load

REC=(--as=system:serviceaccount:ai-platform-poc:catalyx-workspaces)
API=(--as=system:serviceaccount:ai-platform-poc:catalyx-api)
pass=0; fail=0
expect() { # expect <allow|deny> <name> <pattern-in-error-or-empty> -- cmd...
  local want="$1" name="$2" pat="$3"; shift 4
  local out; out="$("$@" 2>&1)"; local rc=$?
  if [ "$want" = allow ] && [ $rc -eq 0 ]; then pass=$((pass+1)); echo "  ok    $name"
  elif [ "$want" = deny ] && [ $rc -ne 0 ] && grep -q -- "$pat" <<<"$out"; then pass=$((pass+1)); echo "  ok    $name"
  else fail=$((fail+1)); echo "  FAIL  $name: $out"; fi
}
nb() { # nb <ns> <name> <image> <req cpu> <req mem> <lim cpu> <lim mem> [gpu]
  local gpu=""; [ -n "${8:-}" ] && gpu="nvidia.com/gpu: ${8}"
  cat <<Y
apiVersion: kubeflow.org/v1
kind: Notebook
metadata: {name: $2, namespace: $1}
spec:
  template:
    spec:
      containers:
        - name: $2
          image: $3
          resources:
            requests: {cpu: $4, memory: $5}
            limits:
              cpu: $6
              memory: $7
              $gpu
Y
}
WS=ai-platform-poc-u-ali
kubectl create ns other >/dev/null 2>&1
echo "== reconciler scope"
expect allow "Profile for a personal workspace" "" -- kubectl "${REC[@]}" apply -f - <<<"{apiVersion: kubeflow.org/v1, kind: Profile, metadata: {name: $WS}, spec: {owner: {kind: User, name: ali@x.io}}}"
expect deny  "Profile outside the workspace names" "changes only workspace namespaces" -- kubectl "${REC[@]}" apply -f - <<<"{apiVersion: kubeflow.org/v1, kind: Profile, metadata: {name: team-x}, spec: {}}"
TEAM=ai-platform-poc-ws-data; MODELS=ai-platform-poc-models
kubectl create ns $WS >/dev/null; kubectl create ns $TEAM >/dev/null; kubectl create ns $MODELS >/dev/null
expect deny  "creating a namespace (RBAC: the profile controller makes them)" "forbidden" -- kubectl "${REC[@]}" create ns ai-platform-poc-ws-new
expect allow "label and limits on its namespace (server-side apply)" "" -- kubectl "${REC[@]}" apply --server-side --field-manager=catalyx-workspaces -f - <<<"{apiVersion: v1, kind: Namespace, metadata: {name: $WS, labels: {catalyx.io/workspace: personal}, annotations: {catalyx.io/max-cpu: '2', catalyx.io/max-memory: 8Gi, catalyx.io/max-gpu: '0', 'catalyx.io/images': 'img/jupyter:v1,img/code:v1'}}}"
expect allow "label a team workspace" "" -- kubectl "${REC[@]}" label ns $TEAM catalyx.io/workspace=team
expect deny  "labelling the model-serving namespace (D64)" "changes only workspace namespaces" -- kubectl "${REC[@]}" label ns $MODELS x=y
expect deny  "a Profile for the model-serving namespace" "changes only workspace namespaces" -- kubectl "${REC[@]}" apply -f - <<<"{apiVersion: kubeflow.org/v1, kind: Profile, metadata: {name: $MODELS}, spec: {}}"
expect deny  "labelling another namespace" "changes only workspace namespaces" -- kubectl "${REC[@]}" label ns other x=y
expect deny  "labelling its own namespace ai-platform-poc" "changes only workspace namespaces" -- kubectl "${REC[@]}" label ns ai-platform-poc x=y
expect allow "a member binding (bind kubeflow-edit)" "" -- kubectl "${REC[@]}" -n $WS create rolebinding user-ali-x-io-clusterrole-edit --clusterrole=kubeflow-edit --user=ali@x.io
expect allow "the API's binding (bind catalyx-notebooks)" "" -- kubectl "${REC[@]}" -n $WS create rolebinding catalyx-api-notebooks --clusterrole=catalyx-notebooks --serviceaccount=ai-platform-poc:catalyx-api
expect allow "nonroot-v2 for notebook pods" "" -- kubectl "${REC[@]}" -n $WS create rolebinding catalyx-scc-nonroot-v2 --clusterrole=system:openshift:scc:nonroot-v2 --serviceaccount=$WS:default-editor
expect deny  "a binding to cluster-admin (RBAC escalation check)" "forbidden" -- kubectl "${REC[@]}" -n $WS create rolebinding evil --clusterrole=cluster-admin --user=ali@x.io
expect deny  "a binding in another namespace" "changes only workspace namespaces" -- kubectl "${REC[@]}" -n other create rolebinding x --clusterrole=kubeflow-view --user=ali@x.io
expect allow "a home volume" "" -- kubectl "${REC[@]}" -n $WS apply -f - <<<"{apiVersion: v1, kind: PersistentVolumeClaim, metadata: {name: home-ali}, spec: {accessModes: [ReadWriteOnce], resources: {requests: {storage: 20Gi}}}}"
expect deny  "a volume in another namespace" "changes only workspace namespaces" -- kubectl "${REC[@]}" -n other apply -f - <<<"{apiVersion: v1, kind: PersistentVolumeClaim, metadata: {name: x}, spec: {accessModes: [ReadWriteOnce], resources: {requests: {storage: 1Gi}}}}"
kubectl -n other apply -f - >/dev/null <<<"{apiVersion: v1, kind: PersistentVolumeClaim, metadata: {name: keep}, spec: {accessModes: [ReadWriteOnce], resources: {requests: {storage: 1Gi}}}}"
expect deny  "deleting a volume in another namespace" "changes only workspace namespaces" -- kubectl "${REC[@]}" -n other delete pvc keep
expect allow "NetworkPolicy, AuthorizationPolicy, NAD, LimitRange in its namespace" "" -- kubectl "${REC[@]}" -n $WS apply -f - <<<"{apiVersion: v1, kind: List, items: [{apiVersion: networking.k8s.io/v1, kind: NetworkPolicy, metadata: {name: a}, spec: {podSelector: {}}}, {apiVersion: security.istio.io/v1beta1, kind: AuthorizationPolicy, metadata: {name: a}, spec: {}}, {apiVersion: k8s.cni.cncf.io/v1, kind: NetworkAttachmentDefinition, metadata: {name: istio-cni}}, {apiVersion: v1, kind: LimitRange, metadata: {name: a}, spec: {limits: [{type: Container, defaultRequest: {cpu: 100m}}]}}]}"
expect deny  "a Secret (no right)" "forbidden" -- kubectl "${REC[@]}" -n $WS create secret generic s --from-literal=a=b
expect deny  "deleting a namespace (no right)" "forbidden" -- kubectl "${REC[@]}" delete ns other
echo "== the API's rights"
expect allow "list notebooks in every namespace" "" -- kubectl "${API[@]}" get notebooks -A
expect allow "create a notebook in a workspace (catalyx-api-notebooks)" "" -- kubectl "${API[@]}" apply -f - <<<"$(nb $WS a img/jupyter:v1 500m 1Gi 600m 1288490188)"
expect deny  "create a notebook in a team workspace before its binding" "forbidden" -- kubectl "${API[@]}" apply -f - <<<"$(nb $TEAM a img/jupyter:v1 500m 1Gi 600m 1Gi)"
expect deny  "create a notebook in the model-serving namespace" "forbidden" -- kubectl "${API[@]}" apply -f - <<<"$(nb $MODELS a img/jupyter:v1 500m 1Gi 600m 1Gi)"
expect deny  "create a notebook elsewhere" "forbidden" -- kubectl "${API[@]}" apply -f - <<<"$(nb other a img/jupyter:v1 500m 1Gi 600m 1Gi)"
expect deny  "change a volume (read only)" "forbidden" -- kubectl "${API[@]}" -n $WS delete pvc home-ali
expect allow "read the quota" "" -- kubectl "${API[@]}" -n $WS get resourcequotas
echo "== notebook limits (as cluster admin: the policy holds for everyone)"
expect allow "VS Code at the ceiling, limits 1.2x" "" -- kubectl apply -f - <<<"$(nb $WS b img/code:v1 '"2"' 8Gi 2400m 9.6Gi)"
expect allow "a plain number for CPU" "" -- kubectl apply -f - <<<"$(nb $WS c img/code:v1 1 1Gi 1 1Gi)"
expect deny  "an image not in the list" "image not allowed in this workspace: docker.io/evil:latest" -- kubectl apply -f - <<<"$(nb $WS d docker.io/evil:latest 1 1Gi 1 1Gi)"
expect deny  "CPU request above the ceiling" "CPU above the ceiling of this workspace: 2" -- kubectl apply -f - <<<"$(nb $WS e img/code:v1 2100m 1Gi 2100m 1Gi)"
expect deny  "CPU limit above 1.2x the ceiling" "CPU above the ceiling" -- kubectl apply -f - <<<"$(nb $WS f img/code:v1 1 1Gi 2500m 1Gi)"
expect deny  "memory limit just above 1.2x" "Memory above the ceiling" -- kubectl apply -f - <<<"$(nb $WS m img/code:v1 1 8Gi 1 9.61Gi)"
expect deny  "memory above the ceiling" "Memory above the ceiling of this workspace: 8Gi" -- kubectl apply -f - <<<"$(nb $WS g img/code:v1 1 9Gi 1 9Gi)"
expect deny  "a GPU where the ceiling is 0" "GPUs above the ceiling of this workspace: 0" -- kubectl apply -f - <<<"$(nb $WS h img/code:v1 1 1Gi 1 1Gi 1)"
expect deny  "no limits" "needs CPU and memory requests and limits" -- kubectl apply -f - <<<"{apiVersion: kubeflow.org/v1, kind: Notebook, metadata: {name: i, namespace: $WS}, spec: {template: {spec: {containers: [{name: i, image: img/code:v1, resources: {requests: {cpu: 1, memory: 1Gi}}}]}}}}"
expect deny  "an init container with another image" "image not allowed in this workspace: busybox" -- kubectl apply -f - <<<"{apiVersion: kubeflow.org/v1, kind: Notebook, metadata: {name: j, namespace: $WS}, spec: {template: {spec: {initContainers: [{name: x, image: busybox, resources: {requests: {cpu: 1, memory: 1Gi}, limits: {cpu: 1, memory: 1Gi}}}], containers: [{name: j, image: img/code:v1, resources: {requests: {cpu: 1, memory: 1Gi}, limits: {cpu: 1, memory: 1Gi}}}]}}}}"
expect deny  "a workspace whose limits are not written yet" "not ready yet" -- kubectl apply -f - <<<"$(nb $TEAM k img/code:v1 1 1Gi 1 1Gi)"
expect allow "a namespace outside the workspaces is not checked" "" -- kubectl apply -f - <<<"$(nb other l anything:latest 64 1Ti 64 1Ti)"
kubectl annotate ns $WS --overwrite catalyx.io/max-cpu=100m >/dev/null
expect allow "stopping a notebook above a lowered ceiling (annotation only)" "" -- kubectl -n $WS annotate notebook b kubeflow-resource-stopped=2026-12-17T00:00:00Z
expect allow "starting it again" "" -- kubectl -n $WS annotate notebook b kubeflow-resource-stopped-
expect deny  "changing its spec above the lowered ceiling" "CPU above the ceiling" -- kubectl -n $WS patch notebook b --type=json -p '[{"op":"replace","path":"/spec/template/spec/containers/0/image","value":"img/jupyter:v1"}]'
expect allow "deleting it" "" -- kubectl -n $WS delete notebook b
kubectl annotate ns $WS --overwrite catalyx.io/max-cpu=2 catalyx.io/max-gpu=1 >/dev/null
expect allow "one GPU where the ceiling is 1" "" -- kubectl apply -f - <<<"$(nb $WS gpu1 img/jupyter:v1 1 1Gi 1 1Gi 1)"
expect deny  "two GPUs where the ceiling is 1" "GPUs above the ceiling of this workspace: 1" -- kubectl apply -f - <<<"$(nb $WS gpu2 img/jupyter:v1 1 1Gi 1 1Gi 2)"
echo "== the model-serving namespace (addons/kubeflow/models-namespace.yaml, D64)"
sed s/__CATALYX_NAMESPACE__/ai-platform-poc/g "$ROOT/addons/kubeflow/models-namespace.yaml" | kubectl apply -f - >/dev/null
# No controller manager here: write the quota's status as it would (used 0 of 0), so admission applies it.
kubectl -n $MODELS patch resourcequota catalyx-serving-only --subresource=status --type=merge \
  -p '{"status":{"hard":{"count/notebooks.kubeflow.org":"0","count/workflows.argoproj.io":"0"},"used":{"count/notebooks.kubeflow.org":"0","count/workflows.argoproj.io":"0"}}}' >/dev/null
expect deny  "a notebook, even as cluster admin (serving only)" "exceeded quota: catalyx-serving-only" -- kubectl apply -f - <<<"$(nb $MODELS z img/code:v1 1 1Gi 1 1Gi)"
expect allow "a model's Deployment and Service" "" -- kubectl -n $MODELS apply -f - <<<"{apiVersion: v1, kind: List, items: [{apiVersion: apps/v1, kind: Deployment, metadata: {name: m-predictor}, spec: {selector: {matchLabels: {app: m}}, template: {metadata: {labels: {app: m}}, spec: {containers: [{name: m, image: img/model:v1}]}}}}, {apiVersion: v1, kind: Service, metadata: {name: m-predictor}, spec: {selector: {app: m}, ports: [{port: 80}]}}]}"
echo "== approved deletions by the reconciler"
# --wait=false: volumes keep their protection finalizer here (no controller manager removes it).
expect allow "a member binding" "" -- kubectl "${REC[@]}" -n $WS delete rolebinding user-ali-x-io-clusterrole-edit --wait=false
expect allow "stopping a notebook" "" -- kubectl "${REC[@]}" -n $WS annotate notebook gpu1 kubeflow-resource-stopped=2026-12-17T00:00:00Z
expect deny  "deleting a notebook (only the API and people do)" "forbidden" -- kubectl "${REC[@]}" -n $WS delete notebook gpu1 --wait=false
expect allow "a home volume" "" -- kubectl "${REC[@]}" -n $WS delete pvc home-ali --wait=false
expect allow "the Profile" "" -- kubectl "${REC[@]}" delete profile $WS --wait=false
echo "== app hosting (catalyx-hosting.yaml, D77, D78)"
APPS=ai-platform-poc-apps-data; REG=image-registry.openshift-image-registry.svc:5000/ai-platform-poc/
dep() { # dep <ns> <name> <image> [pod securityContext] [container securityContext] [extra pod spec]
  cat <<Y
{apiVersion: apps/v1, kind: Deployment, metadata: {name: $2, namespace: $1}, spec: {selector: {matchLabels: {app: $2}}, template: {metadata: {labels: {app: $2}}, spec: {securityContext: ${4:-{runAsNonRoot: true\}}, ${6:-}containers: [{name: app, image: $3, securityContext: ${5:-{allowPrivilegeEscalation: false, readOnlyRootFilesystem: true\}}, resources: {requests: {cpu: 100m, memory: 128Mi}, limits: {cpu: 500m, memory: 256Mi}}}]}}}}
Y
}
expect allow "an apps namespace with its label and registries" "" -- kubectl "${REC[@]}" apply -f - <<<"{apiVersion: v1, kind: Namespace, metadata: {name: $APPS, labels: {catalyx.io/apps: data}, annotations: {catalyx.io/registries: '$REG,quay.io/catalyx/'}}}"
expect deny  "an apps namespace without its label" "keeps its label catalyx.io/apps" -- kubectl "${REC[@]}" create ns ai-platform-poc-apps-nolabel
expect deny  "creating a workspace namespace (the profile controller's)" "creates and deletes only apps namespaces" -- kubectl "${REC[@]}" create ns ai-platform-poc-ws-new2
expect deny  "creating any other namespace" "only" -- kubectl "${REC[@]}" create ns somewhere
expect deny  "removing the label of an apps namespace" "keeps its label catalyx.io/apps" -- kubectl "${REC[@]}" label ns $APPS catalyx.io/apps-
expect allow "the team's quota there" "" -- kubectl "${REC[@]}" -n $APPS create quota catalyx-apps --hard=cpu=8,memory=32Gi
expect deny  "a quota in another namespace" "changes only workspace namespaces" -- kubectl "${REC[@]}" -n other create quota x --hard=cpu=1
expect allow "default-deny and gateway NetworkPolicies there" "" -- kubectl "${REC[@]}" -n $APPS apply -f - <<<"{apiVersion: networking.k8s.io/v1, kind: NetworkPolicy, metadata: {name: catalyx-default-deny}, spec: {podSelector: {}, policyTypes: [Ingress]}}"
expect allow "the API's binding (bind catalyx-apps)" "" -- kubectl "${REC[@]}" -n $APPS create rolebinding catalyx-api-apps --clusterrole=catalyx-apps --serviceaccount=ai-platform-poc:catalyx-api
expect deny  "binding catalyx-apps in a workspace namespace" "bound only in apps namespaces" -- kubectl "${REC[@]}" -n $WS create rolebinding x --clusterrole=catalyx-apps --serviceaccount=ai-platform-poc:catalyx-api
expect deny  "binding catalyx-apps in another namespace" "forbidden" -- kubectl "${REC[@]}" -n other create rolebinding x --clusterrole=catalyx-apps --serviceaccount=ai-platform-poc:catalyx-api
echo "  (the API)"
expect allow "an app's Deployment" "" -- kubectl "${API[@]}" apply -f - <<<"$(dep $APPS hello ${REG}catalyx-hello:v1)"
expect allow "an app from the second allowed registry" "" -- kubectl "${API[@]}" apply -f - <<<"$(dep $APPS second quay.io/catalyx/x:v1)"
expect deny  "an image from another registry" "image not from an allowed registry" -- kubectl "${API[@]}" apply -f - <<<"$(dep $APPS evil docker.io/evil:latest)"
expect deny  "a registry name used as a prefix trick" "image not from an allowed registry" -- kubectl "${API[@]}" apply -f - <<<"$(dep $APPS trick quay.io/catalyx-evil/x:v1)"
expect deny  "no runAsNonRoot" "runAsNonRoot to true" -- kubectl "${API[@]}" apply -f - <<<"$(dep $APPS root ${REG}x:v1 '{}')"
expect deny  "privilege escalation not turned off" "allowPrivilegeEscalation to false" -- kubectl "${API[@]}" apply -f - <<<"$(dep $APPS esc ${REG}x:v1 '' '{}')"
expect deny  "a privileged container" "must not be privileged" -- kubectl "${API[@]}" apply -f - <<<"$(dep $APPS priv ${REG}x:v1 '' '{privileged: true}')"
expect deny  "host network" "host network, PID and IPC" -- kubectl "${API[@]}" apply -f - <<<"$(dep $APPS hostnet ${REG}x:v1 '' '' 'hostNetwork: true, ')"
expect deny  "a host path volume" "host path volumes" -- kubectl "${API[@]}" apply -f - <<<"$(dep $APPS hostpath ${REG}x:v1 '' '' 'volumes: [{name: h, hostPath: {path: /}}], ')"
expect deny  "an image without a version" "version tag other than latest" -- kubectl "${API[@]}" apply -f - <<<"$(dep $APPS untagged ${REG}x)"
expect deny  "an image at :latest" "version tag other than latest" -- kubectl "${API[@]}" apply -f - <<<"$(dep $APPS latest ${REG}x:latest)"
expect allow "an image by digest" "" -- kubectl "${API[@]}" apply -f - <<<"$(dep $APPS digest ${REG}x@sha256:$(printf 'a%.0s' $(seq 64)))"
expect deny  "a writable root file system" "readOnlyRootFilesystem to true" -- kubectl "${API[@]}" apply -f - <<<"$(dep $APPS writable ${REG}x:v1 '' '{allowPrivilegeEscalation: false}')"
expect deny  "no resource limits" "requests and limits" -- kubectl "${API[@]}" apply -f - <<<"{apiVersion: apps/v1, kind: Deployment, metadata: {name: nolimits, namespace: $APPS}, spec: {selector: {matchLabels: {app: nolimits}}, template: {metadata: {labels: {app: nolimits}}, spec: {securityContext: {runAsNonRoot: true}, containers: [{name: app, image: ${REG}x:v1, securityContext: {allowPrivilegeEscalation: false}}]}}}}"
expect allow "a ClusterIP Service" "" -- kubectl "${API[@]}" -n $APPS create service clusterip hello --tcp=80:8080
expect deny  "a NodePort Service (the gateway is the one way in)" "only ClusterIP Services" -- kubectl "${API[@]}" -n $APPS create service nodeport np --tcp=80:8080
expect allow "a Secret and an autoscaler" "" -- kubectl "${API[@]}" -n $APPS apply -f - <<<"{apiVersion: v1, kind: List, items: [{apiVersion: v1, kind: Secret, metadata: {name: hello-env}, stringData: {TOKEN: x}}, {apiVersion: autoscaling/v2, kind: HorizontalPodAutoscaler, metadata: {name: hello}, spec: {scaleTargetRef: {apiVersion: apps/v1, kind: Deployment, name: hello}, minReplicas: 1, maxReplicas: 3, metrics: [{type: Resource, resource: {name: cpu, target: {type: Utilization, averageUtilization: 70}}}]}}]}"
so() { # so <name> <triggers> [min] [max] [extra spec]
  echo "{apiVersion: keda.sh/v1alpha1, kind: ScaledObject, metadata: {name: $1, namespace: $APPS}, spec: {scaleTargetRef: {apiVersion: apps/v1, kind: Deployment, name: hello}, minReplicaCount: ${3:-1}, maxReplicaCount: ${4:-5}, ${5:-}triggers: $2}}"
}
PROM=http://catalyx-prometheus.ai-platform-poc-observability.svc:9090
REQ="{type: prometheus, metricType: AverageValue, metadata: {serverAddress: '$PROM', query: 'sum(rate(envoy_cluster_upstream_rq_total[2m]))', threshold: '50'}}"
CPU="{type: cpu, metricType: Utilization, metadata: {value: '70'}}"
expect allow "an app scaling on CPU and requests (KEDA)" "" -- kubectl "${API[@]}" apply -f - <<<"$(so hello "[$CPU, $REQ]")"
expect deny  "requests from another Prometheus" "only from the platform's Prometheus" -- kubectl "${API[@]}" apply -f - <<<"$(so other "[{type: prometheus, metadata: {serverAddress: 'http://evil:9090', query: up, threshold: '1'}}]")"
expect deny  "a trigger with credentials" "names no credentials" -- kubectl "${API[@]}" apply -f - <<<"$(so creds "[{type: prometheus, authenticationRef: {name: x, kind: ClusterTriggerAuthentication}, metadata: {serverAddress: '$PROM', query: up, threshold: '1'}}]")"
expect deny  "another kind of trigger (a queue)" "only on CPU, memory or its requests" -- kubectl "${API[@]}" apply -f - <<<"$(so kafka "[{type: kafka, metadata: {topic: x}}]")"
expect deny  "scaling to zero" "1 to 20 replicas" -- kubectl "${API[@]}" apply -f - <<<"$(so zero "[$REQ]" 0)"
expect deny  "an idle count (to zero when quiet)" "1 to 20 replicas" -- kubectl "${API[@]}" apply -f - <<<"$(so idle "[$REQ]" 1 5 'idleReplicaCount: 0, ')"
expect deny  "more than 20 replicas" "1 to 20 replicas" -- kubectl "${API[@]}" apply -f - <<<"$(so big "[$REQ]" 1 50)"
expect deny  "a ScaledObject for something other than a Deployment" "scales its Deployment" -- kubectl "${API[@]}" apply -f - <<<"{apiVersion: keda.sh/v1alpha1, kind: ScaledObject, metadata: {name: sts, namespace: $APPS}, spec: {scaleTargetRef: {apiVersion: apps/v1, kind: StatefulSet, name: db}, minReplicaCount: 1, maxReplicaCount: 3, triggers: [$CPU]}}"
expect deny  "a ScaledObject in another namespace (RBAC)" "forbidden" -- kubectl "${API[@]}" apply -f - <<<"$(so hello "[$CPU]" | sed "s/namespace: $APPS/namespace: $WS/")"
expect allow "removing an app's ScaledObject" "" -- kubectl "${API[@]}" -n $APPS delete scaledobject hello
np() { # np <name> <policyTypes> <egress rules> [ingress]
  echo "{apiVersion: networking.k8s.io/v1, kind: NetworkPolicy, metadata: {name: $1, namespace: $APPS}, spec: {podSelector: {matchLabels: {catalyx.io/app: hello}}, policyTypes: $2, egress: $3${4:+, ingress: $4}}}"
}
LITELLM="{to: [{namespaceSelector: {matchLabels: {kubernetes.io/metadata.name: ai-platform-poc-litellm}}, podSelector: {matchLabels: {app.kubernetes.io/name: catalyx-litellm}}}], ports: [{protocol: TCP, port: 4000}]}"
expect allow "an app's connections to LiteLLM" "" -- kubectl "${API[@]}" apply -f - <<<"$(np hello-egress '[Egress]' "[$LITELLM]")"
expect allow "an app's connections closed again" "" -- kubectl "${API[@]}" apply -f - <<<"$(np hello-egress '[Egress]' '[]')"
expect deny  "connections to an address range" "only to the platform's services" -- kubectl "${API[@]}" apply -f - <<<"$(np hello-egress '[Egress]' '[{to: [{ipBlock: {cidr: 0.0.0.0/0}}]}]')"
expect deny  "connections to another namespace" "only to the platform's services" -- kubectl "${API[@]}" apply -f - <<<"$(np hello-egress '[Egress]' '[{to: [{namespaceSelector: {matchLabels: {kubernetes.io/metadata.name: kube-system}}, podSelector: {}}]}]')"
expect deny  "connections to any pod anywhere" "only to the platform's services" -- kubectl "${API[@]}" apply -f - <<<"$(np hello-egress '[Egress]' '[{to: [{namespaceSelector: {}}]}]')"
expect deny  "an incoming rule from the API" "no incoming rules" -- kubectl "${API[@]}" apply -f - <<<"$(np hello-egress '[Ingress, Egress]' '[]' '[{}]')"
expect deny  "the API changing the namespace's default deny" "only the outgoing connections of apps" -- kubectl "${API[@]}" apply -f - <<<"{apiVersion: networking.k8s.io/v1, kind: NetworkPolicy, metadata: {name: catalyx-default-deny, namespace: $APPS}, spec: {podSelector: {}, policyTypes: [Ingress, Egress], egress: [{}]}}"
expect deny  "the API deleting the namespace's default deny" "only the outgoing connections of apps" -- kubectl "${API[@]}" -n $APPS delete networkpolicy catalyx-default-deny
expect allow "deleting an app's connections" "" -- kubectl "${API[@]}" -n $APPS delete networkpolicy hello-egress
expect allow "reading pods and events" "" -- kubectl "${API[@]}" -n $APPS get pods,events
expect deny  "creating a pod itself (RBAC)" "forbidden" -- kubectl "${API[@]}" -n $APPS run x --image=${REG}x:v1
expect deny  "a Deployment in a workspace namespace" "forbidden" -- kubectl "${API[@]}" apply -f - <<<"$(dep $WS hello ${REG}x:v1)"
expect deny  "a Deployment in the Catalyx namespace" "forbidden" -- kubectl "${API[@]}" apply -f - <<<"$(dep ai-platform-poc hello ${REG}x:v1)"
echo "  (everyone)"
kubectl -n $APPS create serviceaccount default >/dev/null   # no controller manager here to make it
expect deny  "a pod with another image, as cluster admin" "image not from an allowed registry" -- kubectl -n $APPS run x --image=docker.io/evil:latest --overrides='{"spec":{"securityContext":{"runAsNonRoot":true},"containers":[{"name":"x","image":"docker.io/evil:latest","securityContext":{"allowPrivilegeEscalation":false},"resources":{"requests":{"cpu":"1","memory":"1Gi"},"limits":{"cpu":"1","memory":"1Gi"}}}]}}'
expect deny  "an apps namespace without its label, even as cluster admin" "keeps its label catalyx.io/apps" -- kubectl create ns ai-platform-poc-apps-new
kubectl apply -f - >/dev/null <<<"{apiVersion: v1, kind: Namespace, metadata: {name: ai-platform-poc-apps-new, labels: {catalyx.io/apps: new}}}"
expect deny  "an apps namespace whose registries are not written yet" "not ready yet" -- kubectl apply -f - <<<"$(dep ai-platform-poc-apps-new a ${REG}x:v1)"
expect allow "deleting an apps namespace" "" -- kubectl "${REC[@]}" delete ns ai-platform-poc-apps-new --wait=false
expect deny  "deleting another namespace" "forbidden" -- kubectl "${REC[@]}" delete ns other --wait=false
echo "passed $pass, failed $fail"
[ "$fail" -eq 0 ]
