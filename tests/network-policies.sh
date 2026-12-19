#!/usr/bin/env bash
# Tests the NetworkPolicies (D65) as a network plugin enforces them: K3s in a throwaway container (its
# kube-router enforces NetworkPolicy; no real cluster is touched). The policies come from the three charts
# as rendered, from addons/kubeflow/models-namespace.yaml and from the API (an apps namespace); stand-in pods carry each component's
# labels and listen on its real ports, and every contract in docs/architecture.md ("Contracts between
# namespaces") is tried, with the connections that must fail.
#   bash tests/network-policies.sh        (needs docker and helm)
set -uo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
K3S=docker.io/rancher/k3s:v1.31.4-k3s1   # OpenShift 4.18's Kubernetes
IMG=docker.io/library/busybox:1.37
NAME=catalyx-netpol-test-$$
W="$(mktemp -d)"
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1; rm -rf "$W"; }
trap cleanup EXIT

docker run -d --rm --privileged --name "$NAME" --tmpfs /run --tmpfs /var/run "$K3S" server \
  --disable=traefik,metrics-server,servicelb,local-storage --write-kubeconfig-mode=644 >/dev/null || exit 2
k() { docker exec -i "$NAME" kubectl "$@"; }
for _ in $(seq 1 90); do k get --raw /readyz >/dev/null 2>&1 && break; sleep 2; done
for _ in $(seq 1 60); do k -n kube-system get sa default >/dev/null 2>&1 && break; sleep 2; done
k get --raw /readyz >/dev/null 2>&1 || { echo "K3s did not start"; exit 2; }

CORE=ai-platform-poc; LLM=ai-platform-poc-litellm; OBS=ai-platform-poc-observability; MOD=ai-platform-poc-models; KF=kubeflow
KEDA=openshift-keda   # Red Hat's Custom Metrics Autoscaler (addons/keda, D89)
for ns in $CORE $LLM $OBS $MOD $KF $KEDA elsewhere; do k create namespace $ns >/dev/null; done

# The policies, as the charts render them (workspaces on: the most rules) and as addons/kubeflow/install.sh applies them.
only_netpol() { python3 -I -c '
import sys, yaml
docs = [d for d in yaml.safe_load_all(sys.stdin) if d and d.get("kind") == "NetworkPolicy"]
print(yaml.safe_dump_all(docs))'; }
helm template catalyx "$ROOT/core/chart" -n $CORE --set hosts.app=a.example.com --set hosts.identity=b.example.com \
  --set imageRegistry=localhost:5000/catalyx-core --set workspaces.enabled=true --set hosts.kubeflow=k.example.com --set hosts.notebooks=nb.example.com \
  | only_netpol > "$W/core.yaml"
helm template litellm "$ROOT/addons/litellm/chart" -n $LLM --set hosts.litellm=litellm.example.com | only_netpol > "$W/litellm.yaml"
helm template observability "$ROOT/addons/observability/chart" -n $OBS --set hosts.grafana=grafana.example.com \
  --set hosts.identity=id.example.com | only_netpol > "$W/obs.yaml"
sed s/__CATALYX_NAMESPACE__/$CORE/g "$ROOT/addons/kubeflow/models-namespace.yaml" | only_netpol > "$W/models.yaml"
# Kubeflow's namespace: Kubeflow's own policies admit only the namespace itself (stand-in below), and ours
# (overlay/monitoring.yaml) adds Prometheus on Istio's metrics port.
{ sed s/__CATALYX_NAMESPACE__/$CORE/g "$ROOT/addons/kubeflow/overlay/monitoring.yaml"; printf -- '---\n%s\n' \
  'apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: default-allow-same-namespace, namespace: kubeflow }
spec: { podSelector: {}, policyTypes: [Ingress], ingress: [ { from: [ { podSelector: {} } ] } ] }'; } | only_netpol > "$W/kubeflow.yaml"
k -n $CORE apply -f - < "$W/core.yaml" >/dev/null && k -n $LLM apply -f - < "$W/litellm.yaml" >/dev/null &&
  k -n $OBS apply -f - < "$W/obs.yaml" >/dev/null && k -n $MOD apply -f - < "$W/models.yaml" >/dev/null &&
  k -n $KF apply -f - < "$W/kubeflow.yaml" >/dev/null || exit 2
# A team's apps namespace (D76, D84). The API writes these policies (core/api/src/hosting/objects.rs:
# namespace_objects and egress_policy); this is the same JSON, for two apps. Every app reaches LiteLLM and
# Keycloak and nothing else (D84). Change both together.
APPS=$CORE-apps-data
k create namespace $APPS >/dev/null
np() { echo "{\"apiVersion\": \"networking.k8s.io/v1\", \"kind\": \"NetworkPolicy\", \"metadata\": {\"name\": \"$1\"}, \"spec\": $2}"; }
to() { echo "{\"to\": [{\"namespaceSelector\": {\"matchLabels\": {\"kubernetes.io/metadata.name\": \"$1\"}}, \"podSelector\": {\"matchLabels\": {\"app.kubernetes.io/name\": \"$2\"}}}], \"ports\": [{\"protocol\": \"TCP\", \"port\": $3}]}"; }
from() { echo "{\"podSelector\": {}, \"policyTypes\": [\"Ingress\"], \"ingress\": [{\"from\": [{\"namespaceSelector\": {\"matchLabels\": {\"kubernetes.io/metadata.name\": \"$1\"}}, \"podSelector\": {\"matchLabels\": {\"app.kubernetes.io/name\": \"$2\"}}}]}]}"; }
egress() { np "$1-egress" "{\"podSelector\": {\"matchLabels\": {\"catalyx.io/app\": \"$1\"}}, \"policyTypes\": [\"Egress\"], \"egress\": [$2]}"; }
{ np catalyx-default-deny '{"podSelector": {}, "policyTypes": ["Ingress", "Egress"]}'
  np catalyx-dns '{"podSelector": {}, "policyTypes": ["Egress"], "egress": [{"to": [{"namespaceSelector": {}}], "ports": [{"protocol": "UDP", "port": 53}, {"protocol": "TCP", "port": 53}, {"protocol": "UDP", "port": 5353}, {"protocol": "TCP", "port": 5353}]}]}'
  np catalyx-from-gateway "$(from $CORE catalyx-gateway)"
  np catalyx-metrics-from-prometheus "$(from $OBS catalyx-prometheus)"
  egress chat "$(to $LLM catalyx-litellm 4000), $(to $CORE catalyx-keycloak 8080)"
  egress plain "$(to $LLM catalyx-litellm 4000), $(to $CORE catalyx-keycloak 8080)"
} | while read -r obj; do k -n $APPS apply -f - <<<"$obj" >/dev/null || exit 2; done || exit 2
echo "policies: $(k get networkpolicy -A --no-headers | wc -l) (core $(grep -c '^kind:' "$W/core.yaml"), litellm $(grep -c '^kind:' "$W/litellm.yaml"), observability $(grep -c '^kind:' "$W/obs.yaml"), models $(grep -c '^kind:' "$W/models.yaml"))"

# pod <namespace> <name> <label key=value> <port>...: a stand-in that answers HTTP on each port.
pod() {
  local ns="$1" name="$2" label="$3"; shift 3
  local serve="mkdir -p /w && echo ok > /w/index.html"
  for p in "$@"; do serve="$serve && httpd -p $p -h /w"; done
  k -n "$ns" run "$name" --image=$IMG --restart=Never --labels="$label" -- sh -c "$serve && sleep 3600" >/dev/null
}
pod $CORE web        app.kubernetes.io/name=catalyx-web,app.kubernetes.io/part-of=catalyx        8080
pod $CORE api        app.kubernetes.io/name=catalyx-api,app.kubernetes.io/part-of=catalyx        8080 8081 8082
pod $CORE gateway    app.kubernetes.io/name=catalyx-gateway,app.kubernetes.io/part-of=catalyx    8080 8081
pod $CORE hello      app.kubernetes.io/name=catalyx-hello,app.kubernetes.io/part-of=catalyx      8080 8081
pod $CORE keycloak   app.kubernetes.io/name=catalyx-keycloak,app.kubernetes.io/part-of=catalyx   8080 9000 7800
pod $CORE keycloak2  app.kubernetes.io/name=catalyx-keycloak,app.kubernetes.io/part-of=catalyx   8080 9000 7800
pod $CORE workspaces app.kubernetes.io/name=catalyx-workspaces,app.kubernetes.io/part-of=catalyx 8081
pod $CORE postgres   app.kubernetes.io/name=catalyx-postgres,app.kubernetes.io/part-of=catalyx   5432
pod $CORE backup     app.kubernetes.io/name=catalyx-postgres-backup,app.kubernetes.io/part-of=catalyx
pod $CORE intruder   app.kubernetes.io/name=catalyx-new,app.kubernetes.io/part-of=catalyx        8080
pod $LLM  litellm    app.kubernetes.io/name=catalyx-litellm,app.kubernetes.io/part-of=catalyx    4000
pod $LLM  litellmdb  app.kubernetes.io/name=catalyx-litellm-postgres,app.kubernetes.io/part-of=catalyx 5432
pod $LLM  litellmbackup app.kubernetes.io/name=catalyx-litellm-postgres-backup,app.kubernetes.io/part-of=catalyx
pod $OBS  grafana    app.kubernetes.io/name=catalyx-grafana,app.kubernetes.io/part-of=catalyx-observability    3000
pod $OBS  prometheus app.kubernetes.io/name=catalyx-prometheus,app.kubernetes.io/part-of=catalyx-observability 9090
pod $OBS  loki       app.kubernetes.io/name=catalyx-loki,app.kubernetes.io/part-of=catalyx-observability       3100
pod $OBS  ksm        app.kubernetes.io/name=catalyx-kube-state-metrics,app.kubernetes.io/part-of=catalyx-observability 8080 8081
pod $OBS  fluentbit  app.kubernetes.io/name=catalyx-fluent-bit,app.kubernetes.io/part-of=catalyx-observability 2020
pod $MOD  model      serving.kserve.io/inferenceservice=m      8080 15020
pod $KF   kfapp      app=centraldashboard 8082 15020
# Another team's pods in the Catalyx namespace (GitLab on the test cluster): our policies leave them alone (D70).
pod $CORE gitlab     app=gitlab 8080
pod $CORE gitlab2    app=gitlab
pod elsewhere outsider app=outsider
pod $KEDA keda       app=keda-operator
pod $KEDA kedametrics app=keda-metrics-apiserver 6443
pod $APPS chat       catalyx.io/app=chat    8080
pod $APPS plain      catalyx.io/app=plain   8080
k wait --for=condition=Ready pod --all -A --timeout=180s >/dev/null || { k get pods -A; exit 2; }
sleep 5   # kube-router writes the rules a moment after the pods start

ip() { k -n "$1" get pod "$2" -o jsonpath='{.status.podIP}'; }
pass=0; fail=0
# expect <allow|deny> <from ns/pod> <to ns/pod> <port>
expect() {
  local want="$1" from="$2" to="$3" port="$4" got
  if k -n "${from%/*}" exec "${from#*/}" -- wget -q -T 3 -O /dev/null "http://$(ip "${to%/*}" "${to#*/}"):$port/" >/dev/null 2>&1
  then got=allow; else got=deny; fi
  if [ "$got" = "$want" ]; then pass=$((pass+1)); echo "  ok    $want  $from -> $to:$port"
  else fail=$((fail+1)); echo "  FAIL  $from -> $to:$port: $got, want $want"; fi
}
OUT=elsewhere/outsider
echo "== the public ports, from anywhere (the router)"
expect allow $OUT $CORE/web 8080
expect allow $OUT $CORE/api 8080
expect allow $OUT $CORE/gateway 8080
expect allow $OUT $CORE/keycloak 8080
expect allow $OUT $LLM/litellm 4000
expect allow $OUT $OBS/grafana 3000
echo "== sign-in inside the cluster: LiteLLM and Grafana to Keycloak"
expect allow $LLM/litellm $CORE/keycloak 8080
expect allow $OBS/grafana $CORE/keycloak 8080
echo "== the systems page: the API asks LiteLLM's and Grafana's health on their public ports (D71)"
expect allow $CORE/api $LLM/litellm 4000
expect allow $CORE/api $OBS/grafana 3000
echo "== metrics: Prometheus to the health and metrics ports"
expect allow $OBS/prometheus $CORE/api 8081
expect allow $OBS/prometheus $CORE/gateway 8081
expect allow $OBS/prometheus $CORE/hello 8081
expect allow $OBS/prometheus $CORE/workspaces 8081
expect allow $OBS/prometheus $CORE/keycloak 9000
expect allow $OBS/prometheus $OBS/ksm 8080
expect allow $OBS/prometheus $OBS/fluentbit 2020
echo "== inside the core: only the pods named"
expect allow $CORE/gateway $CORE/api 8082
expect deny  $CORE/web $CORE/api 8082
expect deny  $OUT $CORE/api 8082
expect allow $CORE/gateway $CORE/hello 8080
expect deny  $OUT $CORE/hello 8080
expect deny  $CORE/api $CORE/hello 8080
expect allow $CORE/keycloak2 $CORE/keycloak 7800
expect deny  $CORE/api $CORE/keycloak 7800
expect allow $CORE/keycloak $CORE/postgres 5432
expect allow $CORE/backup $CORE/postgres 5432
expect allow $CORE/api $CORE/postgres 5432
expect allow $CORE/workspaces $CORE/postgres 5432
expect deny  $CORE/gateway $CORE/postgres 5432
expect deny  $CORE/web $CORE/postgres 5432
expect deny  $OUT $CORE/postgres 5432
expect deny  $LLM/litellm $CORE/postgres 5432
expect deny  $OUT $CORE/intruder 8080
expect deny  $CORE/web $CORE/intruder 8080
echo "== another team's pods in the Catalyx namespace: untouched (D70)"
expect allow $CORE/gitlab2 $CORE/gitlab 8080
expect allow $OUT $CORE/gitlab 8080
expect deny  $CORE/gitlab $CORE/postgres 5432
expect deny  $CORE/gitlab $CORE/api 8082
echo "== LiteLLM"
expect allow $LLM/litellm $LLM/litellmdb 5432
expect allow $LLM/litellmbackup $LLM/litellmdb 5432
expect deny  $OUT $LLM/litellmdb 5432
expect deny  $CORE/api $LLM/litellmdb 5432
echo "== observability: only its own namespace, Grafana open"
expect allow $OBS/grafana $OBS/prometheus 9090
expect allow $OBS/grafana $OBS/loki 3100
expect allow $OBS/fluentbit $OBS/loki 3100
expect deny  $OUT $OBS/prometheus 9090
expect deny  $OUT $OBS/loki 3100
expect allow $CORE/api $OBS/loki 3100          # an app's logs on its page (D93)
expect allow $CORE/api $OBS/prometheus 9090    # an app's traffic on its page (D93)
expect deny  $CORE/web $OBS/prometheus 9090
expect deny  $CORE/gateway $OBS/loki 3100
expect deny  $CORE/api $OBS/ksm 8080
expect deny  $CORE/intruder $OBS/loki 3100
expect deny  $OUT $OBS/ksm 8080
expect deny  $LLM/litellm $OBS/fluentbit 2020
echo "== KEDA's operator reads Prometheus (apps' requests, D89), nothing else there"
expect allow $KEDA/keda $OBS/prometheus 9090
expect deny  $KEDA/kedametrics $OBS/prometheus 9090
expect deny  $KEDA/keda $OBS/loki 3100
expect deny  $KEDA/keda $OBS/ksm 8080
echo "== models: LiteLLM only"
expect allow $LLM/litellm $MOD/model 8080
expect deny  $OUT $MOD/model 8080
expect deny  $CORE/api $MOD/model 8080
expect deny  $OBS/grafana $MOD/model 8080
echo "== Prometheus reads Istio's proxies (15020) in the models' and Kubeflow's namespaces, nothing else there"
expect allow $OBS/prometheus $MOD/model 15020
expect deny  $OBS/prometheus $MOD/model 8080
expect deny  $OBS/grafana $MOD/model 15020
expect allow $OBS/prometheus $KF/kfapp 15020
expect deny  $OBS/prometheus $KF/kfapp 8082
expect deny  $OBS/grafana $KF/kfapp 15020
expect deny  $OUT $KF/kfapp 15020
echo "== apps: in only through the gateway (and Prometheus); out only to LiteLLM, Keycloak and DNS"
expect allow $CORE/gateway $APPS/plain 8080
expect allow $OBS/prometheus $APPS/plain 8080
expect deny  $OUT $APPS/plain 8080
expect deny  $CORE/api $APPS/plain 8080
expect deny  $CORE/web $APPS/plain 8080
expect deny  $APPS/chat $APPS/plain 8080
expect allow $APPS/chat $LLM/litellm 4000
expect allow $APPS/chat $CORE/keycloak 8080
expect allow $APPS/plain $LLM/litellm 4000
expect deny  $APPS/plain $CORE/keycloak 9000   # open to anyone (metrics), so only the egress rule stops it
expect deny  $APPS/chat $CORE/api 8080
expect deny  $APPS/chat $CORE/postgres 5432
expect deny  $APPS/chat $LLM/litellmdb 5432
expect deny  $APPS/chat $MOD/model 8080
expect deny  $APPS/plain $CORE/gitlab 8080   # open to anyone, so only the egress rule stops it
dns() { # dns <allow|deny> <ns/pod>: the cluster's DNS answers
  if k -n "${2%/*}" exec "${2#*/}" -- nslookup -timeout=3 kubernetes.default.svc.cluster.local >/dev/null 2>&1
  then got=allow; else got=deny; fi
  if [ "$got" = "$1" ]; then pass=$((pass+1)); echo "  ok    $1  $2 -> DNS"
  else fail=$((fail+1)); echo "  FAIL  $2 -> DNS: $got, want $1"; fi
}
dns allow $APPS/plain
dns allow $CORE/api
echo "passed $pass, failed $fail"
[ "$fail" -eq 0 ]
