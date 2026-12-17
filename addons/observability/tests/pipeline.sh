#!/usr/bin/env bash
# Tests addons/observability/chart (D59) without a cluster: a throwaway Kubernetes API server, Loki,
# Fluent Bit and Grafana in local containers, with the chart's rendered objects and configs.
#  - every rendered object is accepted by Kubernetes 1.31 (server-side apply);
#  - Fluent Bit, with only its own ServiceAccount's rights, reads container log files as the kubelet writes
#    them, labels each line with its pod, turns Catalyx's JSON lines into fields and sends them to Loki;
#    namespaces that are not watched and Istio's proxies are left out;
#  - with a SIEM set, Fluent Bit also sends each collected line, as the app wrote it, as syslog (RFC 5424)
#    over TLS with the CA from caSecret, and the header names the node, container, namespace/pod, target
#    and severity;
#  - Alertmanager, as an arbitrary UID, sends an alert by e-mail (with a sign-in to the relay) and to a
#    Teams webhook, the password and the webhook read from its mounted Secret files;
#  - Grafana starts as an arbitrary UID with a read-only root file system, provisions its data sources and
#    the three dashboards, and every Loki query of the dashboards returns data through Grafana.
#   bash addons/observability/tests/pipeline.sh        (needs docker, kubectl, helm, jq, openssl, python3 with yaml)
set -uo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
CHART="$ROOT/addons/observability/chart"
K8S=v1.31.4   # OpenShift 4.18's Kubernetes
NS=ai-platform-poc-observability
W="$(mktemp -d)"; NET=catalyx-obs-test-$$; PORT=$((20000 + $$ % 10000)); GPORT=$((PORT + 1))
cleanup() { docker rm -f "$NET-mail" "$NET-teams" "$NET-alertmanager" "$NET-siem" "$NET-grafana" "$NET-fluent-bit" "$NET-loki" "$NET-api" "$NET-etcd" >/dev/null 2>&1; docker network rm "$NET" >/dev/null 2>&1; }
trap cleanup EXIT
pass=0; fail=0
result() { if [ "$2" = 1 ]; then printf '  ok    %s\n' "$1"; pass=$((pass + 1)); else printf '  FAIL  %s %s\n' "$1" "${3:-}"; fail=$((fail + 1)); fi; }

helm template observability "$CHART" -n "$NS" --set hosts.grafana=grafana.example.com --set hosts.identity=id.example.com \
  --set fluentBit.siem.host=siem.test --set fluentBit.siem.caSecret=catalyx-siem-ca \
  --set alertmanager.email.to=ops@catalyx.test --set alertmanager.email.from=alerts@catalyx.test \
  --set alertmanager.email.smarthost=mail.test:1025 --set alertmanager.email.username=alerts \
  --set alertmanager.email.requireTls=false --set alertmanager.teams.enabled=true \
  --set passwords.teamsWebhookUrl=https://teams.test/hook > "$W/all.yaml" \
  || { echo "the chart does not render"; exit 2; }
img() { python3 -c "import yaml,sys; print(yaml.safe_load(open('$CHART/values.yaml'))['$1']['image'])"; }
# Each ConfigMap key as a file: <configmap>--<key>.
python3 - "$W" <<'Y'
import sys, yaml
w = sys.argv[1]
for d in yaml.safe_load_all(open(f"{w}/all.yaml")):
    if d and d["kind"] == "ConfigMap":
        for k, v in d["data"].items():
            open(f"{w}/{d['metadata']['name']}--{k}", "w").write(v)
Y

# A Kubernetes API server, with the chart's objects.
openssl genrsa -out "$W/sa.key" 2048 2>/dev/null && openssl rsa -in "$W/sa.key" -pubout -out "$W/sa.pub" 2>/dev/null
TOKEN="$(openssl rand -hex 16)"; echo "$TOKEN,admin,admin,system:masters" > "$W/tokens.csv"; chmod a+r "$W"/*
docker network create "$NET" >/dev/null
docker run -d --rm --name "$NET-etcd" --network "$NET" registry.k8s.io/etcd:3.5.15-0 etcd --data-dir=/tmp/etcd \
  --listen-client-urls=http://0.0.0.0:2379 --advertise-client-urls=http://$NET-etcd:2379 >/dev/null
docker run -d --rm --name "$NET-api" --network "$NET" -p "127.0.0.1:$PORT:6443" -v "$W:/pki:ro" "registry.k8s.io/kube-apiserver:$K8S" \
  kube-apiserver --etcd-servers="http://$NET-etcd:2379" --service-account-key-file=/pki/sa.pub \
  --service-account-signing-key-file=/pki/sa.key --service-account-issuer=https://kubernetes.default.svc \
  --token-auth-file=/pki/tokens.csv --authorization-mode=RBAC --cert-dir=/tmp/certs --secure-port=6443 \
  --service-cluster-ip-range=10.96.0.0/16 >/dev/null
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
kubectl create namespace "$NS" >/dev/null
out="$(kubectl apply --server-side -n "$NS" -f "$W/all.yaml" 2>&1)"
result "Kubernetes accepts every object of the chart ($(grep -c '^kind:' "$W/all.yaml"))" "$([ $? = 0 ] && echo 1 || echo 0)" "$(tail -2 <<<"$out")"

# Each account may do what it needs and nothing more.
can() { kubectl auth can-i "$2" "$3" --as="system:serviceaccount:$NS:$1" ${4:+--subresource="$4"} 2>/dev/null; }
rights=""
for r in "catalyx-prometheus list pods" "catalyx-prometheus list nodes" "catalyx-prometheus get nodes metrics" \
  "catalyx-fluent-bit list pods" "catalyx-fluent-bit get namespaces" "catalyx-kube-state-metrics list deployments.apps" \
  "catalyx-kube-state-metrics list persistentvolumeclaims" "catalyx-kube-state-metrics list cronjobs.batch"; do
  set -- $r; [ "$(can "$1" "$2" "$3" "${4:-}")" = yes ] || rights="$rights [$r: no]"
done
for r in "catalyx-prometheus list secrets" "catalyx-prometheus get nodes proxy" "catalyx-fluent-bit list secrets" \
  "catalyx-fluent-bit create pods" "catalyx-kube-state-metrics list secrets" "catalyx-node-exporter list pods" \
  "catalyx-prometheus get pods log"; do
  set -- $r; [ "$(can "$1" "$2" "$3" "${4:-}")" = no ] || rights="$rights [$r: yes]"
done
result "each account has the rights it needs and no more (15 checks)" "$([ -z "$rights" ] && echo 1 || echo 0)" "$rights"

# Pods as the kubelet would know them (they never run here): three Catalyx ones and one of another team.
# (No controller-manager here: the namespaces' default ServiceAccounts are made by hand.)
kubectl apply -f - >/dev/null <<'Y'
apiVersion: v1
kind: Namespace
metadata: {name: ai-platform-poc}
---
apiVersion: v1
kind: Namespace
metadata: {name: other-team}
---
apiVersion: v1
kind: ServiceAccount
metadata: {name: default, namespace: ai-platform-poc}
---
apiVersion: v1
kind: ServiceAccount
metadata: {name: default, namespace: other-team}
---
apiVersion: v1
kind: Pod
metadata: {name: catalyx-api-7d9f-abcde, namespace: ai-platform-poc, labels: {app.kubernetes.io/name: catalyx-api}}
spec: {containers: [{name: api, image: x}]}
---
apiVersion: v1
kind: Pod
metadata: {name: catalyx-keycloak-0, namespace: ai-platform-poc, labels: {app.kubernetes.io/name: catalyx-keycloak}}
spec: {containers: [{name: keycloak, image: x}]}
---
apiVersion: v1
kind: Pod
metadata: {name: catalyx-gateway-5c6d-fghij, namespace: ai-platform-poc, labels: {app.kubernetes.io/name: catalyx-gateway}}
spec: {containers: [{name: envoy, image: x}]}
---
apiVersion: v1
kind: Pod
metadata: {name: secret-app-1, namespace: other-team, labels: {app.kubernetes.io/name: secret-app}}
spec: {containers: [{name: app, image: x}]}
Y
# Fluent Bit reads the API with its own ServiceAccount's token: its ClusterRole must be enough.
kubectl create token catalyx-fluent-bit -n "$NS" > "$W/fb-token"
docker cp "$NET-api:/tmp/certs/apiserver.crt" "$W/api-ca.crt" >/dev/null; chmod a+r "$W/fb-token" "$W/api-ca.crt"

# Container log files as the kubelet writes them (CRI format), in the chart's own layout.
mkdir -p "$W/varlog/containers"; L="$W/varlog/containers"; NOW="$(date -u +%Y-%m-%dT%H:%M:%S.000000000Z)"; ID="$(openssl rand -hex 32)"
{
  echo "$NOW stdout F {\"timestamp\":\"$NOW\",\"level\":\"INFO\",\"message\":\"request\",\"status\":200,\"duration_ms\":12,\"path\":\"/api/core/status\",\"target\":\"catalyx::http\",\"span\":{\"method\":\"GET\",\"request_id\":\"pipeline-test-42\",\"route\":\"/api/core/status\",\"user\":\"dev1\",\"client\":\"catalyx-web\",\"name\":\"request\"}}"
  echo "$NOW stdout F {\"timestamp\":\"$NOW\",\"level\":\"INFO\",\"message\":\"request\",\"status\":409,\"duration_ms\":30,\"path\":\"/api/v1/workspaces/dev1/notebooks\",\"target\":\"catalyx::http\",\"span\":{\"method\":\"POST\",\"request_id\":\"pipeline-test-43\",\"route\":\"/api/v1/workspaces/{ws}/notebooks\",\"user\":\"dev1\",\"refused\":\"limit cpu_per_notebook\",\"name\":\"request\"}}"
  echo "$NOW stdout F {\"timestamp\":\"$NOW\",\"level\":\"WARN\",\"message\":\"request\",\"status\":503,\"duration_ms\":5,\"path\":\"/api/v1/workspaces\",\"target\":\"catalyx::http\",\"span\":{\"method\":\"GET\",\"request_id\":\"pipeline-test-44\",\"route\":\"/api/v1/workspaces\",\"refused\":\"unavailable\",\"name\":\"request\"}}"
  echo "$NOW stdout F {\"timestamp\":\"$NOW\",\"level\":\"INFO\",\"message\":\"workspace change\",\"actor\":\"admin1\",\"action\":\"deletion.approve\",\"object\":\"acc1\",\"detail\":\"{}\",\"target\":\"catalyx::audit\"}"
  echo "$NOW stderr F a plain text line"
} > "$L/catalyx-api-7d9f-abcde_ai-platform-poc_api-$ID.log"
echo "$NOW stdout F {\"timestamp\":\"$NOW\",\"loggerName\":\"org.keycloak.events\",\"level\":\"WARN\",\"message\":\"type=\\\"LOGIN_ERROR\\\", realmName=\\\"catalyx\\\", clientId=\\\"catalyx-web\\\", error=\\\"invalid_user_credentials\\\"\"}" \
  > "$L/catalyx-keycloak-0_ai-platform-poc_keycloak-$ID.log"
echo "$NOW stdout F {\"timestamp\":\"$NOW\",\"method\":\"GET\",\"path\":\"/gateway/hello/\",\"status\":\"403\",\"flags\":\"-\",\"detail\":\"rbac_access_denied_matched_policy[none]\",\"service\":\"hello\",\"client\":\"cred-x\",\"duration_ms\":\"1\",\"request_id\":\"r-1\",\"target\":\"envoy.access\"}" \
  > "$L/catalyx-gateway-5c6d-fghij_ai-platform-poc_envoy-$ID.log"
echo "$NOW stdout F {\"message\":\"istio proxy noise\"}" > "$L/catalyx-api-7d9f-abcde_ai-platform-poc_istio-proxy-$ID.log"
echo "$NOW stdout F {\"message\":\"another team's line\"}" > "$L/secret-app-1_other-team_app-$ID.log"
chmod -R a+rX "$W/varlog"

# The SIEM: a syslog receiver over TLS with a certificate from a company CA (Fluent Bit's TCP input, raw lines).
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$W/ca.key" -out "$W/siem-ca.crt" -days 1 -subj /CN=test-company-ca 2>/dev/null
openssl req -newkey rsa:2048 -nodes -keyout "$W/siem.key" -out "$W/siem.csr" -subj /CN=siem.test 2>/dev/null
printf 'subjectAltName=DNS:siem.test\n' > "$W/siem.ext"
openssl x509 -req -in "$W/siem.csr" -CA "$W/siem-ca.crt" -CAkey "$W/ca.key" -CAcreateserial -out "$W/siem.crt" -days 1 -extfile "$W/siem.ext" 2>/dev/null
cat > "$W/siem.yaml" <<'Y'
service: {flush: 1}
pipeline:
  inputs:
    - name: tcp
      listen: 0.0.0.0
      port: 6514
      format: none
      tls: on
      tls.crt_file: /siem/siem.crt
      tls.key_file: /siem/siem.key
  outputs:
    - name: stdout
      match: "*"
      format: json_lines
Y
chmod a+r "$W"/siem*
docker run -d --name "$NET-siem" --network "$NET" --network-alias siem.test -v "$W:/siem:ro" "$(img fluentBit)" --config=/siem/siem.yaml >/dev/null
# Alertmanager, as the chart configures it, with a test mail relay (Mailpit, sign-in required) and a test
# Teams endpoint (Fluent Bit's HTTP input). The Secret's files are the test's own: the relay's password,
# and the webhook over plain HTTP to the test endpoint.
docker run -d --name "$NET-mail" --network "$NET" --network-alias mail.test -e MP_SMTP_AUTH_ACCEPT_ANY=true \
  -e MP_SMTP_AUTH_ALLOW_INSECURE=true -e MP_SMTP_REQUIRE_STARTTLS=false docker.io/axllent/mailpit:latest >/dev/null
printf 'service: {flush: 1}\npipeline:\n  inputs:\n    - {name: http, listen: 0.0.0.0, port: 9880}\n  outputs:\n    - {name: stdout, match: "*", format: json_lines}\n' > "$W/teams.yaml"
mkdir -p "$W/am-secrets"; printf 'test-smtp-password' > "$W/am-secrets/smtp-password"; printf 'http://teams.test:9880/hook' > "$W/am-secrets/teams-webhook-url"
chmod -R a+rX "$W/teams.yaml" "$W/am-secrets"
docker run -d --name "$NET-teams" --network "$NET" --network-alias teams.test -v "$W/teams.yaml:/t.yaml:ro" "$(img fluentBit)" --config=/t.yaml >/dev/null
docker run -d --name "$NET-alertmanager" --network "$NET" --network-alias "catalyx-alertmanager.$NS.svc" -u 12345:0 --read-only \
  --tmpfs /alertmanager:uid=12345 -v "$W/catalyx-alertmanager--alertmanager.yaml:/etc/alertmanager/alertmanager.yaml:ro" \
  -v "$W/am-secrets:/etc/alertmanager-secrets:ro" "$(img alertmanager)" --config.file=/etc/alertmanager/alertmanager.yaml \
  --storage.path=/alertmanager --cluster.listen-address= --log.format=json >/dev/null
# Loki, as the chart configures it (its Service name as a network alias).
docker run -d --name "$NET-loki" --network "$NET" --network-alias "catalyx-loki.$NS.svc" -u 12345:0 --read-only \
  --tmpfs /var/loki:uid=12345 --tmpfs /tmp:uid=12345 -v "$W/catalyx-loki--loki.yaml:/etc/loki/loki.yaml:ro" \
  "$(img loki)" -config.file=/etc/loki/loki.yaml -target=all >/dev/null
# Fluent Bit, as the chart configures it, pointed at the test API server.
sed -e "s#^      buffer_size: 0#      buffer_size: 0\n      kube_url: https://$NET-api:6443\n      kube_token_file: /sa/token\n      kube_ca_file: /sa/ca.crt\n      tls.verify: off#" \
  "$W/catalyx-fluent-bit--fluent-bit.yaml" > "$W/fb.yaml"
docker run -d --name "$NET-fluent-bit" --network "$NET" -u 0 --read-only --tmpfs /var/lib/catalyx-fluent-bit \
  -e NODE_NAME=worker-1 -v "$W/siem-ca.crt:/etc/catalyx-siem/ca.crt:ro" -v "$W/fb.yaml:/fluent-bit/etc/fluent-bit.yaml:ro" -v "$W/fb-token:/sa/token:ro" -v "$W/api-ca.crt:/sa/ca.crt:ro" -v "$W/varlog:/var/log:ro" \
  "$(img fluentBit)" --config=/fluent-bit/etc/fluent-bit.yaml >/dev/null
# Grafana, as the chart configures it: arbitrary UID, read-only root file system.
envs=(); for f in "$W"/catalyx-grafana--GF_*; do envs+=(-e "${f##*--}=$(cat "$f")"); done
mkdir -p "$W/dash"; for f in "$W"/catalyx-grafana-dashboards--*.json; do cp "$f" "$W/dash/${f##*--}"; done
chmod -R a+rX "$W/dash"
GPW="test-$(openssl rand -hex 8)"
docker run -d --name "$NET-grafana" --network "$NET" -p "127.0.0.1:$GPORT:3000" -u 12345:0 --read-only \
  --tmpfs /var/lib/grafana:uid=12345 --tmpfs /tmp:uid=12345 "${envs[@]}" -e "GF_SECURITY_ADMIN_PASSWORD=$GPW" \
  -e GF_AUTH_GENERIC_OAUTH_CLIENT_SECRET=x -e GF_SECURITY_COOKIE_SECURE=false \
  -v "$W/catalyx-grafana-provisioning--datasources.yaml:/etc/grafana/provisioning/datasources/datasources.yaml:ro" \
  -v "$W/catalyx-grafana-provisioning--dashboards.yaml:/etc/grafana/provisioning/dashboards/dashboards.yaml:ro" \
  -v "$W/dash:/etc/grafana/dashboards:ro" "$(img grafana)" >/dev/null

G="http://127.0.0.1:$GPORT"
for _ in $(seq 1 90); do curl -sf "$G/api/health" >/dev/null && break; sleep 2; done
result "Grafana starts as an arbitrary UID with a read-only root" "$(curl -sf "$G/api/health" >/dev/null && echo 1 || echo 0)"
gq() { curl -s -u "admin:$GPW" "$G$1" "${@:2}"; }
titles="$(gq '/api/search?type=dash-db' | jq -r '[.[] | select(.folderTitle=="Catalyx") | .title] | sort | join(", ")')"
result "Grafana provisions the three dashboards in folder Catalyx" "$([ "$titles" = "Catalyx logs, Catalyx platform, Catalyx resources" ] && echo 1 || echo 0)" "$titles"
result "Grafana provisions Prometheus, Loki and Alertmanager" "$([ "$(gq /api/datasources | jq -r '[.[].uid] | sort | join(",")')" = "alertmanager,loki,prometheus" ] && echo 1 || echo 0)"
result "Grafana loads nothing from the internet (no plugin installs)" "$(grep -qi 'installing plugin\|plugin.*install.*http' <<<"$(docker logs "$NET-grafana" 2>&1)" && echo 0 || echo 1)"

# Loki through Grafana: wait for the lines, then every Loki query of the dashboards.
lq() { # LogQL -> number of results, through Grafana's Loki data source
  local body; body="$(jq -nc --arg e "$1" --arg t "${2:-range}" '{queries:[{refId:"A",datasource:{uid:"loki"},expr:$e,queryType:$t,maxLines:100}],from:"now-1h",to:"now"}')"
  gq /api/ds/query -H 'Content-Type: application/json' -d "$body" | jq '[.results.A.frames[]?.data.values[0]? // [] | length] | add // 0'
}
for _ in $(seq 1 60); do [ "$(lq '{namespace="ai-platform-poc"}' 2>/dev/null)" -ge 7 ] 2>/dev/null && break; sleep 2; done
result "Fluent Bit sends the Catalyx lines to Loki (7 of 7)" "$([ "$(lq '{namespace="ai-platform-poc"}')" = 7 ] && echo 1 || echo 0)" "got $(lq '{namespace="ai-platform-poc"}')"
result "each line is labelled with its app (pod label) and container" "$([ "$(lq '{namespace="ai-platform-poc", app="catalyx-api", container="api"}')" = 5 ] && echo 1 || echo 0)"
result "the pod's name travels as structured metadata" "$([ "$(lq '{app="catalyx-api"} | pod="catalyx-api-7d9f-abcde"')" = 5 ] && echo 1 || echo 0)"
result "JSON lines become fields (status, span_user)" "$([ "$(lq '{app="catalyx-api"} | json | status=409 | span_user="dev1"')" = 1 ] && echo 1 || echo 0)"
result "another team's namespace is not collected" "$([ "$(lq '{namespace="other-team"}')" = 0 ] && echo 1 || echo 0)"
result "Istio's proxies are not collected" "$([ "$(lq '{container="istio-proxy"}')" = 0 ] && echo 1 || echo 0)"
result "a request id is found by text" "$([ "$(lq '{namespace="ai-platform-poc"} |= "pipeline-test-43"')" = 1 ] && echo 1 || echo 0)"
n=0; bad=""
while read -r row; do
  title="$(base64 -d <<<"$row" | jq -r .title)"; expr="$(base64 -d <<<"$row" | jq -r .expr)"
  e="${expr//__CATALYX_NAMESPACE__/ai-platform-poc}"; e="${e//\$__auto/5m}"; e="${e//\$namespace/ai-platform-poc}"; e="${e//\$app/.*}"; e="${e//\$search/}"
  c="$(lq "$e")"; n=$((n + 1)); [ "${c:-0}" -gt 0 ] 2>/dev/null || bad="$bad [$title: $c]"
done < <(jq -r '.panels[] | select(.datasource.uid=="loki") | {title, expr: .targets[0].expr} | @base64' "$CHART"/files/dashboards/*.json)
result "every Loki panel of the dashboards finds data ($n panels)" "$([ -z "$bad" ] && echo 1 || echo 0)" "$bad"

# The SIEM's lines: the syslog header and the line as written. (The test receiver may repeat the last line.)
siem() { docker logs "$NET-siem" 2>/dev/null | jq -r 'select(.log) | .log' | sort -u; }
BOM=$'\xef\xbb\xbf'
audit="$(grep -F 'catalyx::audit' "$L"/catalyx-api-*_api-*.log | sed 's/^[^ ]* [^ ]* F //')"
result "the SIEM gets the lines over TLS, as syslog RFC 5424, as written" \
  "$(siem | grep -qxF "<14>1 ${NOW%000Z}Z worker-1 api ai-platform-poc/catalyx-api-7d9f-abcde catalyx::audit - $BOM$audit" && echo 1 || echo 0)" "$(siem | head -2)"
result "a warning is severity 4 and Keycloak's events have their logger as MSGID" \
  "$(siem | grep -q "^<12>1 .* keycloak ai-platform-poc/catalyx-keycloak-0 org.keycloak.events - " && echo 1 || echo 0)"
result "the SIEM gets the 7 Catalyx lines, not another team's or Istio's" \
  "$([ "$(siem | grep -c ' ai-platform-poc/')" = 7 ] && [ "$(siem | grep -c 'other-team\|istio')" = 0 ] && echo 1 || echo 0)" "$(siem | wc -l) lines"

# An alert as Prometheus sends it; after the group wait (30 s) it goes out by e-mail and to Teams.
alert='[{"labels":{"alertname":"BackupNotDone","namespace":"ai-platform-poc","cronjob":"catalyx-postgres-backup","severity":"critical"},"annotations":{"summary":"pipeline test alert"}}]'
docker exec "$NET-alertmanager" wget -q -O- --header 'Content-Type: application/json' --post-data "$alert" http://127.0.0.1:9093/api/v2/alerts >/dev/null 2>&1 \
  || result "Alertmanager takes an alert" 0 "$(docker logs "$NET-alertmanager" 2>&1 | tail -3)"
mails() { docker exec "$NET-mail" wget -q -O- http://127.0.0.1:8025/api/v1/messages 2>/dev/null; }
for _ in $(seq 1 45); do [ "$(mails | jq '.total // 0')" -ge 1 ] 2>/dev/null && docker logs "$NET-teams" 2>/dev/null | grep -q BackupNotDone && break; sleep 2; done
result "Alertmanager e-mails the alert, signed in to the relay" \
  "$(mails | jq -e '.messages[0] | (.To[0].Address == "ops@catalyx.test") and (.From.Address == "alerts@catalyx.test") and (.Subject | test("BackupNotDone"))' >/dev/null && echo 1 || echo 0)" \
  "$(mails | jq -c '.messages[0] | {To, Subject}' 2>/dev/null) $(docker logs "$NET-alertmanager" 2>&1 | grep -i error | tail -2)"
result "Alertmanager posts the alert to the Teams webhook" \
  "$(docker logs "$NET-teams" 2>/dev/null | grep -q 'BackupNotDone' && echo 1 || echo 0)" "$(docker logs "$NET-alertmanager" 2>&1 | grep -i msteams | tail -2)"

echo "passed $pass, failed $fail"
[ "$fail" = 0 ] || { echo "--- fluent-bit"; docker logs "$NET-fluent-bit" 2>&1 | tail -15; echo "--- grafana errors"; docker logs "$NET-grafana" 2>&1 | grep -i '"level":"error"' | tail -5; echo "--- siem"; docker logs "$NET-siem" 2>&1 | tail -5; }
exit $((fail > 0))
