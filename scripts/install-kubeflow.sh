#!/usr/bin/env bash
# Install Kubeflow 1.10.2 next to Catalyx (D50, D52, D53, D54): notebooks (JupyterLab, VS Code),
# Pipelines and the dashboard, signed in with the Catalyx Keycloak, on the cluster's own Istio and
# cert-manager, without touching the shared Istio gateway or mesh configuration. Run it as a cluster
# admin, after scripts/kubeflow-preflight.sh shows no BLOCK and the Catalyx release has hosts.kubeflow
# (that creates the Keycloak client kubeflow).
#
#   export KUBECONFIG=~/.kube/config
#   scripts/install-kubeflow.sh plan    <kubeflow host> <identity host> <owner email>   # read-only (default)
#   scripts/install-kubeflow.sh apply   <kubeflow host> <identity host> <owner email>   # asks "yes" first
#   scripts/install-kubeflow.sh render  <kubeflow host> <identity host>                 # YAML only, no cluster
#
# plan:   fetches the upstream manifests (git, tag v1.10.2) into platform/upstream, builds the overlay,
#         writes it to platform/kubeflow-rendered.yaml and lists what would be created; it reports any
#         cluster-wide object that exists already. Changes nothing on the cluster.
# apply:  the same, then: namespaces and CRDs first, the Secrets (oauth2-proxy: client secret from the
#         Catalyx Secret, a random cookie secret; Pipelines: random MySQL and MinIO credentials; each
#         kept if it exists already), everything else (server-side
#         apply: it stops at a field another owner manages instead of overwriting it), waits for the pods,
#         then the profile <owner email> -> namespace ai-platform-poc-kubeflow, with the istio-cni network
#         and nonroot-v2 for its default-editor account (notebook and pipeline pods).
#
# Settings (environment): CATALYX_NAMESPACE (ai-platform-poc), CATALYX_SECRET (catalyx-secrets: the
# Secret with kubeflow-client-secret), PROFILE (ai-platform-poc-kubeflow), KUBECTL (kubectl or oc).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OVERLAY="$ROOT/platform/kubeflow"
UPSTREAM="$ROOT/platform/upstream"
UPSTREAM_URL="https://github.com/kubeflow/manifests.git"
UPSTREAM_REF="v1.10.2"
RENDERED="$ROOT/platform/kubeflow-rendered.yaml"
export KUBECONFIG="${KUBECONFIG:-$HOME/.kube/config}"
K="${KUBECTL:-kubectl}"
CATALYX_NAMESPACE="${CATALYX_NAMESPACE:-ai-platform-poc}"
CATALYX_SECRET="${CATALYX_SECRET:-catalyx-secrets}"
PROFILE="${PROFILE:-ai-platform-poc-kubeflow}"
LABEL="app.kubernetes.io/part-of=catalyx-kubeflow"
log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
usage() { sed -n '9,12p' "$0" >&2; exit 2; }

MODE="${1:-}"; HOST="${2:-}"; IDENTITY="${3:-}"; OWNER="${4:-}"
case "$MODE" in plan|apply) [ -n "$OWNER" ] || usage ;; render) [ -n "$IDENTITY" ] || usage ;; *) usage ;; esac
host_re='^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$'
[[ "$HOST" =~ $host_re && "$IDENTITY" =~ $host_re ]] || die "hosts must be plain DNS names (no https://, no path)"
[ -z "$OWNER" ] || [[ "$OWNER" == *@*.* ]] || die "owner must be the email address of a Keycloak user"
command -v git >/dev/null || die "git not found"
command -v "$K" >/dev/null || die "$K not found"

# ---------------------------------------------------------------- build (no cluster)
if [ ! -d "$UPSTREAM/.git" ]; then
  log "fetching $UPSTREAM_URL at $UPSTREAM_REF into platform/upstream"
  git clone -q --depth 1 --branch "$UPSTREAM_REF" "$UPSTREAM_URL" "$UPSTREAM"
fi
have="$(git -C "$UPSTREAM" describe --tags --exact-match 2>/dev/null || echo unknown)"
[ "$have" = "$UPSTREAM_REF" ] || die "platform/upstream is at $have, not $UPSTREAM_REF: remove it and run again"
printf 'KUBEFLOW_HOST=%s\nIDENTITY_HOST=%s\n' "$HOST" "$IDENTITY" > "$OVERLAY/cluster.env"
log "building platform/kubeflow ($($K version --client -o json 2>/dev/null | sed -n 's/.*"kustomizeVersion": *"\([^"]*\)".*/kustomize \1/p'))"
$K kustomize "$OVERLAY" > "$RENDERED" 2> >(grep -v -e 'Warning: .* is deprecated' -e 'well-defined vars' >&2)
count() { grep -c '^kind:' "$RENDERED"; }
# "kind namespace-or-- name" for every object (kustomize prints metadata.name/namespace two spaces in)
objects() {
  awk 'function out(){ if (k) print k, (n ? n : "-"), nm; k=""; n=""; nm=""; m=0 }
       /^---/{out(); next} /^kind:/{k=$2} /^metadata:/{m=1; next} /^[^ ]/{m=0}
       m && /^  name:/{nm=$2} m && /^  namespace:/{n=$2} END{out()}' "$1"
}
log "rendered $(count) objects into platform/kubeflow-rendered.yaml"
[ "$MODE" = render ] && exit 0

# ---------------------------------------------------------------- cluster checks (read-only)
"$K" get --raw /version >/dev/null 2>&1 || die "cannot reach the cluster (KUBECONFIG=$KUBECONFIG): log in first"
log "cluster $("$K" config view --minify -o jsonpath='{.clusters[0].cluster.server}'), user $("$K" auth whoami -o jsonpath='{.status.userInfo.username}' 2>/dev/null || echo '?')"
for r in customresourcedefinitions clusterroles mutatingwebhookconfigurations namespaces; do
  [ "$("$K" auth can-i create "$r" 2>/dev/null)" = yes ] || die "you may not create $r: a cluster admin runs this"
done
[ -n "$("$K" get deploy -A -l app=istiod -o name 2>/dev/null)" ] || die "no Istio control plane (istiod) on this cluster"
"$K" get crd certificates.cert-manager.io >/dev/null 2>&1 || die "no cert-manager on this cluster"
"$K" -n "$CATALYX_NAMESPACE" get secret "$CATALYX_SECRET" >/dev/null 2>&1 \
  || die "Secret $CATALYX_SECRET not found in $CATALYX_NAMESPACE (CATALYX_NAMESPACE / CATALYX_SECRET)"
[ -n "$("$K" -n "$CATALYX_NAMESPACE" get secret "$CATALYX_SECRET" -o jsonpath='{.data.kubeflow-client-secret}')" ] \
  || die "Secret $CATALYX_SECRET has no kubeflow-client-secret: install Catalyx with --set hosts.kubeflow=$HOST first"

log "what would be created (kind, namespace: count)"
objects "$RENDERED" | awk '{c[$1" "($2=="-"?"(cluster)":$2)]++} END{for(x in c) printf "    %-50s %d\n", x, c[x]}' | sort
echo "    + written by apply, not in the manifests: Secrets oauth2-proxy/catalyx-kubeflow-oidc, kubeflow/mysql-secret,"
echo "      kubeflow/mlpipeline-minio-artifact (random, kept if they exist); Profile $PROFILE (owner $OWNER)"
log "cluster-wide objects that exist already (each one would be changed)"
existing=0
while read -r kind name; do
  if "$K" get "$kind" "$name" >/dev/null 2>&1; then
    owner="$("$K" get "$kind" "$name" -o jsonpath="{.metadata.labels['app\.kubernetes\.io/part-of']}" 2>/dev/null)"
    [ "$owner" = catalyx-kubeflow ] && continue   # ours, from an earlier run
    echo "    EXISTS  $kind/$name"; existing=$((existing + 1))
  fi
done < <(objects "$RENDERED" | awk '$2=="-"{print $1, $3}')
[ "$existing" -eq 0 ] && echo "    none"
if [ "$MODE" = plan ]; then
  log "plan only: nothing was changed. Review platform/kubeflow-rendered.yaml, then run: $0 apply $HOST $IDENTITY $OWNER"
  exit 0
fi
[ "$existing" -eq 0 ] || die "$existing cluster-wide object(s) exist already and are not ours: find out whose they are first"

# ---------------------------------------------------------------- apply
printf '\nInstall Kubeflow on this cluster (profile %s for %s)? Type yes: ' "$PROFILE" "$OWNER"
read -r answer; [ "$answer" = yes ] || die "stopped, nothing was changed"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
apply() { "$K" apply --server-side --field-manager=catalyx-kubeflow "$@"; }

log "namespaces and CRDs"
"$K" kustomize "$OVERLAY" 2>/dev/null > "$TMP/all.yaml"
awk 'BEGIN{RS="\n---\n"} /(^|\n)kind: (Namespace|CustomResourceDefinition)(\n|$)/{printf "%s\n---\n", $0}' "$TMP/all.yaml" > "$TMP/first.yaml"
apply -f "$TMP/first.yaml" >/dev/null
"$K" wait --for=condition=Established crd -l "$LABEL" --timeout=120s >/dev/null

# Secrets the install writes, never Git: a value that exists already is kept (a database keeps the
# password it was created with), a missing one is new and random (hex: safe in every connection string).
current() { "$K" -n "$1" get secret "$2" -o jsonpath="{.data.$3}" 2>/dev/null | base64 -d 2>/dev/null || true; }
random_hex() { head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }
secret() {   # secret <namespace> <name> <key=value>...
  local ns="$1" name="$2"; shift 2
  "$K" -n "$ns" create secret generic "$name" --dry-run=client -o yaml --from-env-file=<(printf '%s\n' "$@") \
    | "$K" label --local -f - "$LABEL" -o yaml | apply -f - >/dev/null
}

log "Secret catalyx-kubeflow-oidc in oauth2-proxy (client secret from $CATALYX_NAMESPACE/$CATALYX_SECRET)"
client="$(current "$CATALYX_NAMESPACE" "$CATALYX_SECRET" kubeflow-client-secret)"
cookie="$(current oauth2-proxy catalyx-kubeflow-oidc cookie-secret)"
secret oauth2-proxy catalyx-kubeflow-oidc "client-secret=$client" "cookie-secret=${cookie:-$(random_hex 16)}"

# Pipelines' MySQL and MinIO, instead of Kubeflow's public defaults (root without a password,
# minio/minio123). MySQL sets the root password when it creates its data directory, so the first value
# stays. MinIO of this release takes access keys of 3-20 and secret keys of 8-40 characters.
log "Secrets mysql-secret and mlpipeline-minio-artifact in kubeflow (random, kept on a rerun)"
db="$(current kubeflow mysql-secret password)"
secret kubeflow mysql-secret "username=root" "password=${db:-$(random_hex 16)}"
ak="$(current kubeflow mlpipeline-minio-artifact accesskey)"; sk="$(current kubeflow mlpipeline-minio-artifact secretkey)"
secret kubeflow mlpipeline-minio-artifact "accesskey=${ak:-$(random_hex 8)}" "secretkey=${sk:-$(random_hex 16)}"

log "everything else (repeats while webhooks and certificates come up)"
for i in 1 2 3 4 5 6 7 8 9 10; do
  if apply -f "$TMP/all.yaml" > "$TMP/apply.log" 2>&1; then break; fi
  [ "$i" = 10 ] && { tail -20 "$TMP/apply.log"; die "apply did not finish"; }
  grep -q 'conflict' "$TMP/apply.log" && { grep 'conflict' "$TMP/apply.log" | head; die "a field belongs to another owner: nothing of theirs was overwritten; find out whose it is"; }
  echo "    not all accepted yet ($(grep -c 'Error' "$TMP/apply.log") errors), try $((i + 1)) in 20 s"; sleep 20
done
log "waiting for the pods (up to 20 min: images are pulled the first time)"
"$K" -n oauth2-proxy wait --for=condition=Available deploy --all --timeout=10m
"$K" -n kubeflow wait --for=condition=Available deploy --all --timeout=20m

log "profile $PROFILE, owner $OWNER"
cat <<EOF | apply -f - >/dev/null
apiVersion: kubeflow.org/v1
kind: Profile
metadata:
  name: $PROFILE
  labels: { app.kubernetes.io/part-of: catalyx-kubeflow }
spec:
  owner: { kind: User, name: "$OWNER" }
EOF
for i in $(seq 1 30); do "$K" get namespace "$PROFILE" >/dev/null 2>&1 && break; sleep 2; done
"$K" get namespace "$PROFILE" >/dev/null 2>&1 || die "the profile controller did not create namespace $PROFILE"
cat <<EOF | apply -f - >/dev/null
apiVersion: k8s.cni.cncf.io/v1
kind: NetworkAttachmentDefinition
metadata: { name: istio-cni, namespace: $PROFILE, labels: { app.kubernetes.io/part-of: catalyx-kubeflow } }
---
# Notebook pods run as the image's user (1000) with fsGroup 100, pipeline pods as fixed non-root UIDs:
# nonroot-v2 (any UID but root), for this account only.
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata: { name: catalyx-scc-nonroot-v2, namespace: $PROFILE, labels: { app.kubernetes.io/part-of: catalyx-kubeflow } }
roleRef: { apiGroup: rbac.authorization.k8s.io, kind: ClusterRole, name: "system:openshift:scc:nonroot-v2" }
subjects: [ { kind: ServiceAccount, name: default-editor, namespace: $PROFILE } ]
EOF

log "ready"
echo "    Kubeflow: https://$HOST   (sign in with the Catalyx account $OWNER; others: add them as contributors in Manage Contributors)"
echo "    Pods:     $K -n kubeflow get pods; $K -n $PROFILE get pods"
