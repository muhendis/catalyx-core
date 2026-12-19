#!/usr/bin/env bash
# Static checks for Catalyx Core. Changes nothing on any cluster or registry: Helm only renders, and the web and
# API builds run in throwaway containers on copies kept under ${CHECK_DIR:-/tmp/catalyx-checks}.
#   bash .claude/skills/catalyx-way/scripts/static-checks.sh          # chart + web
#   bash .claude/skills/catalyx-way/scripts/static-checks.sh --api    # also cargo build + test for the API
set -uo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
CHART="$ROOT/core/chart"
CHECK_DIR="${CHECK_DIR:-/tmp/catalyx-checks}"
SET=(--set hosts.app=catalyx.example.com --set hosts.identity=id.example.com --set imageRegistry=localhost:5000/catalyx-core)
fails=0
mkdir -p "$CHECK_DIR"
ok()   { printf '  ok    %s\n' "$1"; }
bad()  { printf '  FAIL  %s\n' "$1"; fails=$((fails + 1)); }
# expect_fail <name> <helm template args...>: the chart must refuse these values.
expect_fail() {
  local name="$1"; shift
  if helm template catalyx "$CHART" -n ai-platform-poc "$@" >/dev/null 2>&1; then bad "rejects $name"; else ok "rejects $name"; fi
}

echo "== chart"
if helm lint "$CHART" "${SET[@]}" >/dev/null 2>&1; then ok "helm lint"; else bad "helm lint"; helm lint "$CHART" "${SET[@]}"; fi
if helm template catalyx "$CHART" -n ai-platform-poc "${SET[@]}" >/dev/null 2>"$CHECK_DIR.render.err"; then
  ok "renders with the install flags"
else
  bad "renders with the install flags"; cat "$CHECK_DIR.render.err"
fi
helm template catalyx "$CHART" -n ai-platform-poc "${SET[@]}" --set testUsers=true >/dev/null 2>&1 && ok "renders with testUsers=true" || bad "renders with testUsers=true"
expect_fail "missing hostnames"        --set imageRegistry=localhost:5000/catalyx-core
expect_fail "placeholder hostnames"    --set 'hosts.app=catalyx.<domain>' --set 'hosts.identity=id.<domain>' --set imageRegistry=localhost:5000/catalyx-core
expect_fail "missing imageRegistry"    --set hosts.app=catalyx.example.com --set hosts.identity=id.example.com
expect_fail "an unknown top-level key" "${SET[@]}" --set replicaz=2
expect_fail "a gateway service named catalyx-*" "${SET[@]}" --set 'gateway.services[0].name=catalyx-x' --set 'gateway.services[0].url=http://x:8080/'
expect_fail "a gateway service with an https URL" "${SET[@]}" --set 'gateway.services[0].name=x' --set 'gateway.services[0].url=https://x:8080/'
expect_fail "a gateway service listed twice" "${SET[@]}" --set 'gateway.services[0].name=x' --set 'gateway.services[0].url=http://x/' \
  --set 'gateway.services[1].name=x' --set 'gateway.services[1].url=http://y/'
expect_fail "the gateway without the API (it serves the gateway its routes)" "${SET[@]}" --set api.enabled=false
# The chart must stay free of vendor CRDs and fixed UIDs (D30, D32, D15).
rendered="$(helm template catalyx "$CHART" -n ai-platform-poc "${SET[@]}" --set testUsers=true 2>/dev/null)"
kinds="$(printf '%s\n' "$rendered" | awk '/^kind:/{print $2}' | sort -u | tr '\n' ' ')"
std='ConfigMap CronJob Deployment Ingress Job NetworkPolicy PersistentVolumeClaim Pod PodDisruptionBudget Secret Service StatefulSet'
odd=""; for k in $kinds; do [[ " $std " == *" $k "* ]] || odd="$odd $k"; done
[ -z "$odd" ] && ok "only standard kinds ($kinds)" || bad "non-standard kinds:$odd"
if grep -Eq '^\s*(runAsUser|fsGroup):' <<<"$rendered"; then bad "a fixed runAsUser/fsGroup is rendered by default"; else ok "no fixed UID/fsGroup by default"; fi
# Two objects of the same kind and name: one silently replaces the other at install.
dups="$(printf '%s\n' "$rendered" | awk '/^---/{k=""; m=0} /^kind:/{k=$2} /^metadata:/{m=1; next} m && /^  name:/{print k "/" $2; m=0} /^[a-z]/{m=0}' | sort | uniq -d | tr '\n' ' ')"
[ -z "$dups" ] && ok "every object is rendered once" || bad "rendered twice: $dups"
# Workspaces (D57): the reconciler and its database Job, only with the API and a Kubeflow host.
WSET=("${SET[@]}" --set workspaces.enabled=true --set hosts.kubeflow=kubeflow.example.com --set hosts.notebooks=notebooks.example.com)
if wrendered="$(helm template catalyx "$CHART" -n ai-platform-poc "${WSET[@]}" 2>&1)"; then
  wkinds="$(printf '%s\n' "$wrendered" | awk '/^kind:/{print $2}' | sort -u | tr '\n' ' ')"
  wodd=""; for k in $wkinds; do [[ " $std ServiceAccount Role RoleBinding " == *" $k "* ]] || wodd="$wodd $k"; done
  [ -z "$wodd" ] && ok "renders with workspaces, standard kinds only (+ServiceAccount Role RoleBinding)" || bad "workspaces: non-standard kinds:$wodd"
  for o in Deployment/catalyx-workspaces Job/catalyx-workspaces-database-1 ServiceAccount/catalyx-api; do
    grep -q "name: ${o#*/}$" <<<"$(grep -A3 "^kind: ${o%/*}" <<<"$wrendered")" || bad "workspaces: no $o"
  done
  # A post-install/upgrade hook runs only after --wait, which waits for the reconciler, which waits for this
  # database: the install would hang until its timeout.
  awk 'BEGIN{RS="\n---\n"} /kind: Job/ && /name: catalyx-workspaces-database/' <<<"$wrendered" | grep -q 'helm.sh/hook' \
    && bad "workspaces: the database Job is a Helm hook (it would wait for the reconciler that waits for it)" \
    || ok "workspaces: the database Job is no hook, it runs beside the reconciler"
  grep -q 'CATALYX_WORKSPACES: "true"' <<<"$wrendered" && ok "workspaces: reconciler, database Job and the API's account" || bad "workspaces: CATALYX_WORKSPACES not in the API config"
else
  bad "renders with workspaces"; printf '%s\n' "$wrendered" | tail -3
fi
if grep -q 'catalyx-database-password' <<<"$rendered"; then bad "a workspaces password key without workspaces"; else ok "no workspaces objects or keys when off"; fi
# Logs (D58): JSON lines from every component, levels from values.
if grep -q 'RUST_LOG: "info"' <<<"$rendered" && grep -q 'KC_LOG_CONSOLE_OUTPUT: json' <<<"$rendered" \
  && grep -q '"info"' <<<"$(grep -A1 -- '- --log-level' <<<"$rendered")" && grep -q -- '- --log-format' <<<"$rendered"; then ok "logs: JSON settings and levels rendered"
else bad "logs: JSON settings or levels missing"; fi
lvl="$(helm template catalyx "$CHART" -n ai-platform-poc "${WSET[@]}" --set api.logLevel=debug --set workspaces.logLevel=warn --set gateway.logLevel=warn 2>&1)"
if grep -q 'RUST_LOG: "debug"' <<<"$lvl" && grep -q 'name: RUST_LOG, value: "warn"' <<<"$lvl" && grep -q '"warning"' <<<"$(grep -A1 -- '- --log-level' <<<"$lvl")"; then
  ok "logs: each component's level (Envoy's warn is warning)"
else bad "logs: levels"; fi
expect_fail "an unknown log level" "${SET[@]}" --set api.logLevel=verbose
expect_fail "workspaces without hosts.kubeflow" "${SET[@]}" --set workspaces.enabled=true
expect_fail "workspaces without hosts.notebooks" "${SET[@]}" --set workspaces.enabled=true --set hosts.kubeflow=kubeflow.example.com
expect_fail "hosts.notebooks without hosts.kubeflow" "${SET[@]}" --set hosts.notebooks=notebooks.example.com
expect_fail "notebooks host that is not a DNS name" "${SET[@]}" --set hosts.notebooks=https://nb.example.com
expect_fail "workspaces without the API" "${SET[@]}" --set workspaces.enabled=true --set hosts.kubeflow=kubeflow.example.com --set hosts.notebooks=notebooks.example.com --set api.enabled=false --set gateway.enabled=false
# App hosting (D75): settings for the API and the reconciler, only with workspaces and the gateway.
hrendered="$(helm template catalyx "$CHART" -n ai-platform-poc "${WSET[@]}" --set hosting.enabled=true 2>&1)"
if grep -q 'CATALYX_HOSTING_ENABLED: "true"' <<<"$hrendered" \
  && grep -q 'CATALYX_HOSTING_REGISTRIES: "image-registry.openshift-image-registry.svc:5000/{namespace}/"' <<<"$hrendered"; then
  ok "hosting: enabled and its registries in the config the API and the reconciler read"
else bad "hosting: settings not rendered"; printf '%s\n' "$hrendered" | tail -3; fi
if grep -q 'CATALYX_HOSTING' <<<"$wrendered"; then bad "hosting settings rendered while hosting is off"; else ok "no hosting settings when off"; fi
# Scaling on requests (D89): KEDA only when the value says it is installed.
krendered="$(helm template catalyx "$CHART" -n ai-platform-poc "${WSET[@]}" --set hosting.enabled=true --set hosting.keda=true 2>&1)"
if grep -q 'CATALYX_HOSTING_KEDA: "true"' <<<"$krendered" && ! grep -q 'CATALYX_HOSTING_KEDA' <<<"$hrendered"; then
  ok "hosting.keda: the API is told KEDA is there only when it is on"
else bad "hosting.keda not rendered as expected"; fi
expect_fail "hosting.keda not a boolean" "${WSET[@]}" --set hosting.enabled=true --set hosting.keda=maybe
expect_fail "hosting without workspaces" "${SET[@]}" --set hosting.enabled=true
expect_fail "hosting without the gateway" "${WSET[@]}" --set hosting.enabled=true --set gateway.enabled=false
expect_fail "hosting without a registry" "${WSET[@]}" --set hosting.enabled=true --set 'hosting.registries=null'
expect_fail "a registry without a path (all of a registry)" "${WSET[@]}" --set hosting.enabled=true --set 'hosting.registries[0]=quay.io/'
expect_fail "a registry prefix not ending with /" "${WSET[@]}" --set hosting.enabled=true --set 'hosting.registries[0]=quay.io/team'

echo "== chart catalyx-litellm (LiteLLM, namespace ai-platform-poc-litellm)"
LCHART="$ROOT/addons/litellm/chart"
LSET=(--set hosts.litellm=litellm.example.com)
lexpect_fail() {
  local name="$1"; shift
  if helm template litellm "$LCHART" -n ai-platform-poc-litellm "$@" >/dev/null 2>&1; then bad "rejects $name"; else ok "rejects $name"; fi
}
if helm lint "$LCHART" "${LSET[@]}" >/dev/null 2>&1; then ok "helm lint"; else bad "helm lint"; helm lint "$LCHART" "${LSET[@]}"; fi
lrendered="$(helm template litellm "$LCHART" -n ai-platform-poc-litellm "${LSET[@]}" 2>&1)" && ok "renders with the install flags" || { bad "renders"; printf '%s\n' "$lrendered" | tail -3; }
lexpect_fail "a missing hostname"
lexpect_fail "a placeholder hostname"      --set 'hosts.litellm=litellm.<apps-domain>'
lexpect_fail "a master key without sk-"    "${LSET[@]}" --set passwords.masterKey=changeme123
lexpect_fail "two replicas (the proxy migrates at start)" "${LSET[@]}" --set litellm.replicas=2
lexpect_fail "an unknown top-level key"    "${LSET[@]}" --set replicaz=2
lexpect_fail "a placeholder identity host" "${LSET[@]}" --set 'hosts.identity=id.<apps-domain>'
grep -q 'name: JSON_LOGS, value: "True"' <<<"$lrendered" && ok "JSON logs (D58)" || bad "no JSON_LOGS"
# Keycloak sign-in (D53): only with hosts.identity, and then only for the admin group.
if grep -q 'GENERIC_CLIENT_ID' <<<"$lrendered"; then bad "SSO settings rendered without hosts.identity"; else ok "no SSO without hosts.identity"; fi
lsso="$(helm template litellm "$LCHART" -n ai-platform-poc-litellm "${LSET[@]}" --set hosts.identity=id.example.com 2>&1)"
if grep -q 'https://id.example.com/realms/catalyx/protocol/openid-connect/auth' <<<"$lsso" \
  && grep -q 'restricted_sso_group: catalyx-admins' <<<"$lsso"; then ok "SSO with hosts.identity, restricted to catalyx-admins"
else bad "SSO with hosts.identity"; fi
lkinds="$(printf '%s\n' "$lrendered" | awk '/^kind:/{print $2}' | sort -u | tr '\n' ' ')"
lodd=""; for k in $lkinds; do [[ " $std " == *" $k "* ]] || lodd="$lodd $k"; done
[ -z "$lodd" ] && ok "only standard kinds ($lkinds)" || bad "non-standard kinds:$lodd"
if grep -Eq '^\s*(runAsUser|fsGroup):' <<<"$lrendered"; then bad "a fixed runAsUser/fsGroup is rendered by default"; else ok "no fixed UID/fsGroup by default"; fi
# Nightly backup of its database: a CronJob next to the PostgreSQL pod, a PVC kept on uninstall.
if grep -q 'name: catalyx-litellm-postgres-backup' <<<"$lrendered" && grep -q 'helm.sh/resource-policy: keep' <<<"$lrendered" \
  && grep -q 'mountPath: /backup' <<<"$lrendered"; then ok "backup on by default (CronJob, kept PVC, mounted by PostgreSQL)"
else bad "backup on by default"; fi
lnobackup="$(helm template litellm "$LCHART" -n ai-platform-poc-litellm "${LSET[@]}" --set backup.enabled=false 2>&1)"
if grep -q 'postgres-backup\|/backup' <<<"$lnobackup"; then bad "backup objects rendered with backup.enabled=false"; else ok "no backup objects with backup.enabled=false"; fi
lexpect_fail "a malformed backup schedule" "${LSET[@]}" --set backup.schedule=nightly

echo "== chart catalyx-observability (Prometheus, Alertmanager, Loki, Fluent Bit, Grafana; namespace ai-platform-poc-observability)"
OCHART="$ROOT/addons/observability/chart"
OSET=(--set hosts.grafana=grafana.example.com --set hosts.identity=id.example.com)
oexpect_fail() {
  local name="$1"; shift
  if helm template observability "$OCHART" -n ai-platform-poc-observability "$@" >/dev/null 2>&1; then bad "rejects $name"; else ok "rejects $name"; fi
}
if helm lint "$OCHART" "${OSET[@]}" >/dev/null 2>&1; then ok "helm lint"; else bad "helm lint"; fi
orendered="$(helm template observability "$OCHART" -n ai-platform-poc-observability "${OSET[@]}" 2>&1)" && ok "renders with the install flags" || { bad "renders"; printf '%s\n' "$orendered" | tail -3; }
oexpect_fail "a missing hostname"
oexpect_fail "a placeholder hostname"   --set 'hosts.grafana=grafana.<apps-domain>'
oexpect_fail "node-exporter on 9100 (taken by other exporters)" "${OSET[@]}" --set nodeExporter.port=9100
oexpect_fail "an unknown top-level key" "${OSET[@]}" --set replicaz=2
oexpect_fail "an extra output without a name" "${OSET[@]}" --set 'fluentBit.extraOutputs[0].host=siem.example.com'
oexpect_fail "a SIEM mode other than tls, tcp, udp" "${OSET[@]}" --set fluentBit.siem.host=siem.example.com --set fluentBit.siem.mode=http
if grep -q 'rewrite_tag\|name: syslog' <<<"$orendered"; then bad "SIEM off by default"; else ok "SIEM off by default (no copy, no syslog output)"; fi
osiem="$(helm template observability "$OCHART" -n ai-platform-poc-observability "${OSET[@]}" --set fluentBit.siem.host=siem.example.com 2>&1)"
if grep -q 'tls.verify: on' <<<"$osiem" && grep -q 'mode: tls' <<<"$osiem"; then ok "SIEM over TLS with the certificate checked by default"; else bad "SIEM over TLS with the certificate checked by default"; fi
okinds="$(printf '%s\n' "$orendered" | awk '/^kind:/{print $2}' | sort -u | tr '\n' ' ')"
oodd=""; for k in $okinds; do [[ " $std ServiceAccount ClusterRole ClusterRoleBinding RoleBinding DaemonSet " == *" $k "* ]] || oodd="$oodd $k"; done
[ -z "$oodd" ] && ok "standard kinds only, no CRDs ($okinds)" || bad "non-standard kinds:$oodd"
# Only the two node readers may be privileged or use the node's network and files.
priv="$(printf '%s\n' "$orendered" | awk '/^kind:/{k=$2} /^  name:/{if(!n)n=$2} /^---/{n=""} /privileged: true|hostNetwork: true|hostPath:/{print n}' | sort -u | tr '\n' ' ')"
[ "$priv" = "catalyx-fluent-bit catalyx-node-exporter " ] && ok "only Fluent Bit and node-exporter touch the node ($priv)" || bad "node access in: $priv"
grep -q 'GF_PLUGINS_PREINSTALL_DISABLED: "true"' <<<"$orendered" && grep -q 'reporting_enabled: false' <<<"$orendered" \
  && ok "nothing from the internet (Grafana plugins, Loki reports)" || bad "Grafana or Loki may reach the internet"
# Alert rules: valid, and they fire when they should (addons/observability/tests/rules-test.yaml).
mkdir -p "$CHECK_DIR/rules" && cp "$OCHART/files/prometheus-rules.yaml" "$ROOT/addons/observability/tests/rules-test.yaml" "$CHECK_DIR/rules/" && chmod -R a+rX "$CHECK_DIR/rules"
pimg="$(awk '/^prometheus:/{p=1} p && /image:/{print $2; exit}' "$OCHART/values.yaml")"
if out="$(docker run --rm -v "$CHECK_DIR/rules:/r:ro" -w /r --entrypoint promtool "$pimg" check rules prometheus-rules.yaml 2>&1)" \
  && tout="$(docker run --rm -v "$CHECK_DIR/rules:/r:ro" -w /r --entrypoint promtool "$pimg" test rules rules-test.yaml 2>&1)"; then
  ok "alert rules valid and unit-tested ($(grep -o '[0-9]* rules' <<<"$out"), $(grep -c '^  - name:' "$ROOT/addons/observability/tests/rules-test.yaml") cases)"
else bad "alert rules"; printf '%s\n' "$out" "${tout:-}" | tail -12; fi
# Alertmanager's configuration, without and with e-mail and Teams, as Alertmanager reads it.
amimg="$(awk '/^alertmanager:/{p=1} p && /image:/{print $2; exit}' "$OCHART/values.yaml")"
amcfg() { helm template observability "$OCHART" -n ai-platform-poc-observability "${OSET[@]}" "$@" -s templates/alertmanager.yaml \
  | python3 -c 'import sys,yaml; print([d for d in yaml.safe_load_all(sys.stdin) if d and d["kind"]=="ConfigMap"][0]["data"]["alertmanager.yaml"])'; }
amcfg > "$CHECK_DIR/rules/am-off.yaml"
amcfg --set alertmanager.email.to=ops@example.com --set alertmanager.email.from=alerts@example.com \
  --set alertmanager.email.smarthost=smtp.example.com:587 --set alertmanager.email.username=alerts \
  --set alertmanager.teams.enabled=true --set passwords.teamsWebhookUrl=https://example.com/hook > "$CHECK_DIR/rules/am-on.yaml"
chmod a+r "$CHECK_DIR"/rules/am-*.yaml
if out="$(docker run --rm -v "$CHECK_DIR/rules:/r:ro" --entrypoint amtool "$amimg" check-config /r/am-off.yaml /r/am-on.yaml 2>&1)" \
  && [ "$(grep -c SUCCESS <<<"$out")" = 2 ]; then ok "Alertmanager config valid (no receiver; e-mail and Teams)"
else bad "Alertmanager config"; printf '%s\n' "$out" | tail -6; fi
oexpect_fail "e-mail alerts without a sender and relay" "${OSET[@]}" --set alertmanager.email.to=ops@example.com
oexpect_fail "Teams alerts without a webhook" "${OSET[@]}" --set alertmanager.teams.enabled=true
oexpect_fail "a Teams webhook that is not https" "${OSET[@]}" --set passwords.teamsWebhookUrl=http://example.com/hook
oexpect_fail "a malformed alert address" "${OSET[@]}" --set alertmanager.email.to=not-an-address
# Every Prometheus query of the dashboards parses (as recording rules, the variables filled in).
jq -r '[.. | objects | select(.datasource?.uid=="prometheus" and has("expr")) | .expr] | .[]' "$OCHART"/files/dashboards/*.json \
  | sed 's/\$namespace/ai-platform-poc/g' \
  | python3 -c 'import sys,yaml; e=[l.strip() for l in sys.stdin if l.strip()]; print(yaml.safe_dump({"groups":[{"name":"dashboards","rules":[{"record":f"dashboard:q{i}","expr":x} for i,x in enumerate(e)]}]}))' \
  > "$CHECK_DIR/rules/dashboards.yaml"
if out="$(docker run --rm -v "$CHECK_DIR/rules:/r:ro" -w /r --entrypoint promtool "$pimg" check rules dashboards.yaml 2>&1)"; then
  ok "dashboards' Prometheus queries parse ($(grep -o '[0-9]* rules' <<<"$out" | cut -d' ' -f1))"
else bad "dashboards' Prometheus queries"; printf '%s\n' "$out" | tail -6; fi
if out="$(bash "$ROOT/addons/observability/tests/pipeline.sh" 2>&1)"; then ok "pipeline in containers ($(tail -1 <<<"$out"))"
else bad "pipeline in containers"; printf '%s\n' "$out" | grep -v '^  ok' | tail -12; fi
echo "== addons/kubeflow/overlay (only with the upstream manifests in addons/kubeflow/upstream: addons/kubeflow/install.sh plan fetches them)"
if [ -d "$ROOT/addons/kubeflow/upstream/.git" ] && command -v kubectl >/dev/null; then
  if [ -f "$ROOT/addons/kubeflow/overlay/cluster.env" ]; then kenv=""; else kenv="$ROOT/addons/kubeflow/overlay/cluster.env"
    printf 'KUBEFLOW_HOST=kubeflow.example.com\nNOTEBOOKS_HOST=notebooks.example.com\nIDENTITY_HOST=id.example.com\n' > "$kenv"; fi
  if kubectl kustomize "$ROOT/addons/kubeflow/overlay" 2>/dev/null | sed "s/__CATALYX_NAMESPACE__/ai-platform-poc/g" > "$CHECK_DIR/kubeflow.yaml" && [ -s "$CHECK_DIR/kubeflow.yaml" ]; then
    ok "renders ($(grep -c '^kind:' "$CHECK_DIR/kubeflow.yaml") objects)"
    # OpenShift: a pod Istio injects runs its proxy as UID 1337, which restricted-v2 refuses; its service
    # account needs nonroot-v2 (addons/kubeflow/overlay/openshift-scc.yaml), or the pod is never created.
    missing="$(python3 -I - "$CHECK_DIR/kubeflow.yaml" <<'PY'
import sys, yaml
docs = [d for d in yaml.safe_load_all(open(sys.argv[1])) if d]
granted = {(s.get("namespace"), s["name"]) for d in docs if d["kind"] == "RoleBinding"
           and d["roleRef"]["name"] == "system:openshift:scc:nonroot-v2" for s in d.get("subjects", [])}
injected = {d["metadata"]["name"] for d in docs if d["kind"] == "Namespace"
            and d["metadata"].get("labels", {}).get("istio-injection") == "enabled"}
for d in docs:
    if d["kind"] not in ("Deployment", "StatefulSet"): continue
    ns, t = d["metadata"].get("namespace"), d["spec"]["template"]
    flag = t["metadata"].get("labels", {}).get("sidecar.istio.io/inject", t["metadata"].get("annotations", {}).get("sidecar.istio.io/inject"))
    sa = t["spec"].get("serviceAccountName", "default")
    if flag != "false" and (ns in injected or flag == "true") and (ns, sa) not in granted:
        print(f"{ns}/{d['metadata']['name']} (account {sa})", end=" ")
PY
)"
    [ -z "$missing" ] && ok "every pod with Istio's proxy may run as UID 1337 (nonroot-v2)" || bad "Istio's proxy would be refused on OpenShift: $missing"
  else
    bad "renders"; kubectl kustomize "$ROOT/addons/kubeflow/overlay" 2>&1 | tail -3
  fi
  [ -n "$kenv" ] && unlink "$kenv"
  # The workspaces' rights and admission policies in a throwaway API server (no cluster touched).
  if bash "$ROOT/addons/kubeflow/tests/policies.sh" >"$CHECK_DIR/policies.log" 2>&1; then
    ok "workspaces rights and admission policies ($(tail -1 "$CHECK_DIR/policies.log"))"
  else
    bad "workspaces rights and admission policies (log: $CHECK_DIR/policies.log)"; grep -E "FAIL|passed" "$CHECK_DIR/policies.log" | head -10
  fi
else
  echo "  skip  no addons/kubeflow/upstream or no kubectl"
fi
# The removal script against a stand-in install in a throwaway K3s (needs no upstream manifests).
if bash "$ROOT/addons/kubeflow/tests/uninstall.sh" >"$CHECK_DIR/uninstall.log" 2>&1; then
  ok "uninstall.sh: order, blocks, kept objects, rerun ($(tail -1 "$CHECK_DIR/uninstall.log"))"
else
  bad "uninstall.sh (log: $CHECK_DIR/uninstall.log)"; grep -E "FAIL|passed" "$CHECK_DIR/uninstall.log" | head -10
fi

echo "== addons/keda (D89: Red Hat's Custom Metrics Autoscaler)"
if bash -n "$ROOT/addons/keda/install.sh" && bash -n "$ROOT/addons/keda/uninstall.sh" \
  && bash "$ROOT/addons/keda/tests/scripts.sh" >"$CHECK_DIR/keda.log" 2>&1; then
  ok "install.sh and uninstall.sh: checks, blocks, pinned version, order ($(tail -1 "$CHECK_DIR/keda.log"))"
else
  bad "addons/keda scripts (log: $CHECK_DIR/keda.log)"; grep -E "FAIL|passed" "$CHECK_DIR/keda.log" | head -10
fi

echo "== namespaces (D64, D65, D69: every name follows the Catalyx namespace; NetworkPolicies as a network plugin enforces them)"
# Every name follows the namespace Catalyx is installed in (D69): render everything for another one and
# look for the old name, a token left in, and the derived names where they belong.
P=acme-ai; ND="$CHECK_DIR/ns"; mkdir -p "$ND"
helm template catalyx "$ROOT/core/chart" -n $P "${SET[@]}" --set workspaces.enabled=true --set hosts.kubeflow=k.example.com --set hosts.notebooks=nb.example.com > "$ND/core.yaml" 2>&1
helm template litellm "$ROOT/addons/litellm/chart" -n $P-litellm --set hosts.litellm=l.example.com --set hosts.identity=id.example.com > "$ND/litellm.yaml" 2>&1
helm template observability "$ROOT/addons/observability/chart" -n $P-observability --set hosts.grafana=g.example.com --set hosts.identity=id.example.com > "$ND/obs.yaml" 2>&1
for f in catalyx-workspaces.yaml istio-auth.yaml oauth2_proxy.cfg; do sed "s/__CATALYX_NAMESPACE__/$P/g" "$ROOT/addons/kubeflow/overlay/$f" > "$ND/kf-$f"; done
sed "s/__CATALYX_NAMESPACE__/$P/g" "$ROOT/addons/kubeflow/models-namespace.yaml" > "$ND/models.yaml"
if drift="$(python3 -I - "$ROOT" "$ND" "$P" <<'PY'
import glob, os, re, sys
root, nd, p = sys.argv[1:4]
read = lambda f: open(f).read()
bad = []
for f in sorted(glob.glob(f"{nd}/*")):
    t = read(f); n = os.path.basename(f)
    for left in ("ai-platform-poc", "__CATALYX_NAMESPACE__", "Error:"):
        if left in t: bad.append(f"{n}: still has {left}")
want = {
    "core.yaml": [f'"namespace": "{p}"'],
    "litellm.yaml": [f"catalyx-keycloak.{p}.svc.cluster.local:8080"],
    "obs.yaml": [f"catalyx-keycloak.{p}.svc.cluster.local:8080", f"({p}(-.+)?|kubeflow|oauth2-proxy)",
                 f"/var/log/containers/*_{p}_*.log,/var/log/containers/*_{p}-*_*.log", f'namespace=\\\\\\"{p}\\\\\\"',
                 f'cluster: \\"{p}\\"', f"""grep -q '\\"{p}'"""],
    "kf-catalyx-workspaces.yaml": [f"system:serviceaccount:{p}:catalyx-workspaces", f"'{p}-u-'", f"'{p}-ws-'",
                                   f"name: catalyx-api, namespace: {p} "],
    "kf-istio-auth.yaml": [f"catalyx-keycloak.{p}.svc"],
    "kf-oauth2_proxy.cfg": [f"catalyx-keycloak.{p}.svc"],
    "models.yaml": [f"namespace: {p}-models", f"kubernetes.io/metadata.name: {p}-litellm "],
}
for n, needs in want.items():
    t = read(f"{nd}/{n}")
    for w in needs:
        if w not in t: bad.append(f"{n}: no {w}")
# No file the installs use names the namespace (docs, tests and the Rust tests may).
files = ["addons/kubeflow/overlay/catalyx-workspaces.yaml", "addons/kubeflow/overlay/catalyx-hosting.yaml", "addons/kubeflow/overlay/istio-auth.yaml",
         "addons/kubeflow/overlay/oauth2_proxy.cfg", "addons/kubeflow/models-namespace.yaml",
         "core/web/src/console-workspaces.tsx", "core/chart/templates/config.yaml", "core/chart/templates/web.yaml"]
files += [os.path.relpath(f, root) for f in glob.glob(f"{root}/addons/*/chart/templates/*.yaml")]
files += [os.path.relpath(f, root) for f in glob.glob(f"{root}/addons/observability/chart/files/*/*.json")]
for f in files:
    if "ai-platform-poc" in read(f"{root}/{f}"): bad.append(f"{f}: names ai-platform-poc")
y = read(f"{root}/addons/kubeflow/examples/sklearn-iris.yaml")
if re.search(r"^  namespace:", y, re.M): bad.append("examples/sklearn-iris.yaml: a fixed namespace")
# Every script takes the namespace from CATALYX_NAMESPACE, with no default.
for f in ("core/scripts/build-openshift.sh", "core/tests/lib.sh", "addons/litellm/install.sh", "addons/kubeflow/install.sh",
          "addons/kubeflow/uninstall.sh", "addons/kubeflow/preflight.sh", "core/scripts/hosting-preflight.sh"):
    t = read(f"{root}/{f}")
    if "${CATALYX_NAMESPACE:?" not in t: bad.append(f"{f}: does not require CATALYX_NAMESPACE")
    if re.search(r"\$\{[A-Z_]+:-ai-platform-poc", t): bad.append(f"{f}: a default namespace")
print("\n".join(bad))
sys.exit(1 if bad else 0)
PY
)"; then ok "every name follows the Catalyx namespace (rendered for $P: no old name, no token left, derived names in place)"
else bad "names that do not follow the Catalyx namespace:"; sed 's/^/        /' <<< "$drift"; fi
if helm template litellm "$ROOT/addons/litellm/chart" -n somewhere --set hosts.litellm=l.example.com >/dev/null 2>&1; then bad "LiteLLM accepts a namespace that is not <Catalyx namespace>-litellm"; else ok "LiteLLM refuses a namespace that is not <Catalyx namespace>-litellm"; fi
if helm template observability "$ROOT/addons/observability/chart" -n somewhere --set hosts.grafana=g.example.com >/dev/null 2>&1; then bad "observability accepts a namespace that is not <Catalyx namespace>-observability"; else ok "observability refuses a namespace that is not <Catalyx namespace>-observability"; fi
if bash "$ROOT/tests/network-policies.sh" >"$CHECK_DIR/network.log" 2>&1; then
  ok "NetworkPolicies enforced in K3s: every contract ($(tail -1 "$CHECK_DIR/network.log"))"
else
  bad "NetworkPolicies (log: $CHECK_DIR/network.log)"; grep -E "FAIL|passed" "$CHECK_DIR/network.log" | head -10
fi

echo "== gateway (Envoy validates its rendered config, as an arbitrary UID like OpenShift's)"
gw_image="$(helm template catalyx "$CHART" -n ai-platform-poc "${SET[@]}" --show-only templates/gateway.yaml 2>/dev/null | awk '/^ +image:/{print $2; exit}')"
for tu in false true; do
  helm template catalyx "$CHART" -n ai-platform-poc "${SET[@]}" --set testUsers=$tu --show-only templates/gateway.yaml 2>/dev/null \
    | awk '/envoy.yaml: \|-/{f=1; next} /^---/{f=0} f' | sed 's/^    //' >"$CHECK_DIR/envoy-$tu.yaml"
  if docker run --rm --user 1000770000:0 --read-only --cap-drop ALL -v "$CHECK_DIR/envoy-$tu.yaml:/etc/envoy/envoy.yaml:ro" \
      "$gw_image" --mode validate -c /etc/envoy/envoy.yaml >"$CHECK_DIR/envoy-$tu.log" 2>&1; then
    ok "envoy config valid (testUsers=$tu, $gw_image)"
  else
    bad "envoy config (testUsers=$tu, log: $CHECK_DIR/envoy-$tu.log)"; grep -iE "error|exception" "$CHECK_DIR/envoy-$tu.log" | head -5
  fi
done

echo "== NetworkPolicies select only the charts' own pods (D70): every pod carries the label they select"
partof() { python3 -I -c '
import sys, yaml
want = sys.argv[1]; bad = []; n = 0
for d in yaml.safe_load_all(sys.stdin):
    if not d or "kind" not in d: continue
    k = d["kind"]; t = None
    if k in ("Deployment", "StatefulSet", "DaemonSet", "Job"): t = d["spec"]["template"]["metadata"]
    elif k == "CronJob": t = d["spec"]["jobTemplate"]["spec"]["template"]["metadata"]
    elif k == "Pod": t = d["metadata"]
    if t is None: continue
    n += 1
    if (t.get("labels") or {}).get("app.kubernetes.io/part-of") != want: bad.append(k + "/" + d["metadata"]["name"])
print(n, " ".join(bad)); sys.exit(1 if bad or not n else 0)' "$1"; }
for spec in "core|catalyx|$(helm template catalyx "$ROOT/core/chart" -n ai-platform-poc "${SET[@]}" --set workspaces.enabled=true --set hosts.kubeflow=k.example.com --set hosts.notebooks=nb.example.com 2>/dev/null)" \
            "litellm|catalyx|$(helm template litellm "$ROOT/addons/litellm/chart" -n ai-platform-poc-litellm --set hosts.litellm=l.example.com 2>/dev/null)" \
            "observability|catalyx-observability|$(helm template observability "$ROOT/addons/observability/chart" -n ai-platform-poc-observability --set hosts.grafana=g.example.com --set hosts.identity=i.example.com 2>/dev/null)"; do
  chart="${spec%%|*}"; rest="${spec#*|}"; label="${rest%%|*}"; out="$(printf '%s' "${rest#*|}" | partof "$label")"
  if [ $? -eq 0 ]; then ok "$chart: every pod (${out% *}) has app.kubernetes.io/part-of=$label"; else bad "$chart: pods without app.kubernetes.io/part-of=$label: $out"; fi
done
grep -q 'podSelector: {}' "$ROOT/core/chart/templates/networkpolicy.yaml" "$ROOT"/addons/{litellm,observability}/chart/templates/networkpolicy.yaml \
  && bad "a chart NetworkPolicy selects every pod of the namespace (podSelector: {})" || ok "no chart NetworkPolicy selects every pod of the namespace"

echo "== image sources (every committed file of core/api and core/web reaches its image build)"
# The cargo and npm checks below build from the folder, the images from their Dockerfile: a folder the
# code needs at compile time but the Dockerfile does not copy builds here and fails on OpenShift.
for app in api web; do
  df="$ROOT/core/$app/Dockerfile"
  if grep -qE '^COPY \. ' "$df"; then ok "core/$app: Dockerfile copies the whole folder"; continue; fi
  missing=""
  for entry in $(git -C "$ROOT" ls-tree --name-only HEAD "core/$app/" | xargs -n1 basename); do
    case "$entry" in Dockerfile|.dockerignore) continue ;; esac
    grep -qE "^COPY .*(^| )$entry( |/|$)" "$df" || grep -qE "^COPY ([^ ]+ )*$entry " "$df" || missing="$missing $entry"
  done
  [ -z "$missing" ] && ok "core/$app: Dockerfile copies every committed entry" || bad "core/$app: Dockerfile does not copy:$missing"
done

echo "== web (type-check + build in node:22-slim)"
mkdir -p "$CHECK_DIR/web" "$CHECK_DIR/web-node_modules"
rsync -a --delete --exclude node_modules --exclude dist "$ROOT/core/web/" "$CHECK_DIR/web/"
if docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -e npm_config_cache=/tmp/.npm \
    -v "$CHECK_DIR/web:/src" -v "$CHECK_DIR/web-node_modules:/src/node_modules" -w /src node:22-slim \
    sh -c 'npm ci --no-audit --no-fund >/dev/null 2>&1 && npm run build' >"$CHECK_DIR/web.log" 2>&1; then
  ok "web build"
else
  bad "web build (log: $CHECK_DIR/web.log)"; grep -E "error|Error" "$CHECK_DIR/web.log" | head -20
fi

if [ "${1:-}" = "--api" ]; then
  echo "== api (cargo build + test in rust:1-slim-trixie)"
  mkdir -p "$CHECK_DIR/cargo"
  # The workspaces store's tests run against a real PostgreSQL (the chart's version), thrown away after.
  pg_image="$(awk '/^postgres:/{f=1} f && /^  image:/{print $2; exit}' "$CHART/values.yaml")"
  dbnet="catalyx-checks-$$"; dbpw="$(openssl rand -hex 12)"
  docker network create "$dbnet" >/dev/null
  docker run -d --rm --name "$dbnet-pg" --network "$dbnet" -e POSTGRES_USER=catalyx -e POSTGRES_DB=catalyx \
    -e POSTGRES_PASSWORD="$dbpw" "$pg_image" >/dev/null
  for _ in $(seq 1 30); do docker exec "$dbnet-pg" pg_isready -U catalyx -h 127.0.0.1 >/dev/null 2>&1 && break; sleep 1; done
  if docker run --rm -u "$(id -u):$(id -g)" -e CARGO_HOME=/cargo -v "$CHECK_DIR/cargo:/cargo" \
      -v "$ROOT/core/api:/src" -e CARGO_TARGET_DIR=/cargo/target -w /src --network "$dbnet" \
      -e CATALYX_TEST_DB_HOST="$dbnet-pg" -e CATALYX_TEST_DB_PASSWORD="$dbpw" rust:1-slim-trixie \
      sh -c 'cargo build && cargo test' >"$CHECK_DIR/api.log" 2>&1; then
    ok "api build + test ($(grep -o '[0-9]* passed' "$CHECK_DIR/api.log" | awk '{n+=$1} END{print n}') tests, with PostgreSQL $pg_image)"
  else
    bad "api build + test (log: $CHECK_DIR/api.log)"; grep -E "^error|panicked|FAILED" "$CHECK_DIR/api.log" | head -20
  fi
  docker stop "$dbnet-pg" >/dev/null 2>&1; docker network rm "$dbnet" >/dev/null 2>&1
fi

echo
[ "$fails" -eq 0 ] && echo "All static checks passed." || echo "$fails check(s) failed."
exit "$fails"
