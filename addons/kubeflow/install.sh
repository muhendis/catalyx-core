#!/usr/bin/env bash
# Install Kubeflow 1.10.2 next to Catalyx (D50, D52, D53, D54): notebooks (JupyterLab, VS Code),
# Pipelines and the dashboard, signed in with the Catalyx Keycloak, on the cluster's own Istio and
# cert-manager, without touching the shared Istio gateway or mesh configuration. Run it as a cluster
# admin, after addons/kubeflow/preflight.sh shows no BLOCK and the Catalyx release has hosts.kubeflow
# (that creates the Keycloak client kubeflow).
#
#   export KUBECONFIG=~/.kube/config
#   export CATALYX_NAMESPACE=ai-platform-poc       # the namespace Catalyx is installed in
#   addons/kubeflow/install.sh plan    <kubeflow host> <notebooks host> <identity host> <owner email>   # read-only (default)
#   addons/kubeflow/install.sh apply   <kubeflow host> <notebooks host> <identity host> <owner email>   # asks "yes" first
#   addons/kubeflow/install.sh render  <kubeflow host> <notebooks host> <identity host>                 # YAML only, no cluster
#
# The notebooks host is where notebooks open (D73), the same name as hosts.notebooks of the Catalyx release.
#
# plan:   fetches the upstream manifests (git, tag v1.10.2) into addons/kubeflow/upstream, builds the overlay,
#         writes it to addons/kubeflow/rendered.yaml and lists what would be created; it reports any
#         cluster-wide object that exists already. Changes nothing on the cluster.
# apply:  the same, then: namespaces and CRDs first, the Secrets (oauth2-proxy: client secret from the
#         Catalyx Secret, a random cookie secret; Pipelines: random MySQL and MinIO credentials; each
#         kept if it exists already), everything else (server-side
#         apply: it stops at a field another owner manages instead of overwriting it), waits for the pods,
#         then the model-serving profile <owner email> -> namespace $CATALYX_NAMESPACE-models (D64) and
#         there addons/kubeflow/models-namespace.yaml: the istio-cni network, nonroot-v2 for model pods,
#         a quota that refuses notebooks and pipeline runs, and only LiteLLM may call the models.
#
# Settings (environment): CATALYX_NAMESPACE (required: the namespace Catalyx is installed in; the
# model-serving namespace is <it>-models and LiteLLM's <it>-litellm, D69), CATALYX_SECRET (catalyx-secrets:
# the Secret with kubeflow-client-secret), KUBECTL (kubectl or oc). The overlay and models-namespace.yaml say
# __CATALYX_NAMESPACE__ where the namespace goes; the build puts it in.
set -euo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
OVERLAY="$ROOT/addons/kubeflow/overlay"
UPSTREAM="$ROOT/addons/kubeflow/upstream"
UPSTREAM_URL="https://github.com/kubeflow/manifests.git"
UPSTREAM_REF="v1.10.2"
RENDERED="$ROOT/addons/kubeflow/rendered.yaml"
export KUBECONFIG="${KUBECONFIG:-$HOME/.kube/config}"
K="${KUBECTL:-kubectl}"
CATALYX_NAMESPACE="${CATALYX_NAMESPACE:?set CATALYX_NAMESPACE to the namespace Catalyx is installed in, e.g. export CATALYX_NAMESPACE=ai-platform-poc}"
[[ "$CATALYX_NAMESPACE" =~ ^[a-z0-9]([-a-z0-9]*[a-z0-9])?$ ]] || { echo "ERROR: CATALYX_NAMESPACE is not a namespace name" >&2; exit 1; }
CATALYX_SECRET="${CATALYX_SECRET:-catalyx-secrets}"
PROFILE="$CATALYX_NAMESPACE-models"
LITELLM_NAMESPACE="$CATALYX_NAMESPACE-litellm"
LABEL="app.kubernetes.io/part-of=catalyx-kubeflow"
log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
usage() { sed -n '8,14p' "$0" >&2; exit 2; }

MODE="${1:-}"; HOST="${2:-}"; NOTEBOOKS="${3:-}"; IDENTITY="${4:-}"; OWNER="${5:-}"
case "$MODE" in plan|apply) [ -n "$OWNER" ] || usage ;; render) [ -n "$IDENTITY" ] || usage ;; *) usage ;; esac
host_re='^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$'
[[ "$HOST" =~ $host_re && "$NOTEBOOKS" =~ $host_re && "$IDENTITY" =~ $host_re ]] || die "hosts must be plain DNS names (no https://, no path)"
[ "$NOTEBOOKS" != "$HOST" ] || die "the notebooks host must differ from Kubeflow's: notebooks get an origin of their own (D73)"
[ -z "$OWNER" ] || [[ "$OWNER" == *@*.* ]] || die "owner must be the email address of a Keycloak user"
command -v git >/dev/null || die "git not found"
command -v "$K" >/dev/null || die "$K not found"

# ---------------------------------------------------------------- build (no cluster)
if [ ! -d "$UPSTREAM/.git" ]; then
  log "fetching $UPSTREAM_URL at $UPSTREAM_REF into addons/kubeflow/upstream"
  git clone -q --depth 1 --branch "$UPSTREAM_REF" "$UPSTREAM_URL" "$UPSTREAM"
fi
have="$(git -C "$UPSTREAM" describe --tags --exact-match 2>/dev/null || echo unknown)"
[ "$have" = "$UPSTREAM_REF" ] || die "addons/kubeflow/upstream is at $have, not $UPSTREAM_REF: remove it and run again"
printf 'KUBEFLOW_HOST=%s\nNOTEBOOKS_HOST=%s\nIDENTITY_HOST=%s\n' "$HOST" "$NOTEBOOKS" "$IDENTITY" > "$OVERLAY/cluster.env"
log "building addons/kubeflow/overlay ($($K version --client -o json 2>/dev/null | sed -n 's/.*"kustomizeVersion": *"\([^"]*\)".*/kustomize \1/p'))"
# build: the overlay, with the Catalyx namespace where it says __CATALYX_NAMESPACE__
build() { $K kustomize "$OVERLAY" | sed "s/__CATALYX_NAMESPACE__/$CATALYX_NAMESPACE/g"; }
build > "$RENDERED" 2> >(grep -v -e 'Warning: .* is deprecated' -e 'well-defined vars' >&2)
count() { grep -c '^kind:' "$RENDERED"; }
# "kind namespace-or-- name" for every object (kustomize prints metadata.name/namespace two spaces in)
objects() {
  awk 'function out(){ if (k) print k, (n ? n : "-"), nm; k=""; n=""; nm=""; m=0 }
       /^---/{out(); next} /^kind:/{k=$2} /^metadata:/{m=1; next} /^[^ ]/{m=0}
       m && /^  name:/{nm=$2} m && /^  namespace:/{n=$2} END{out()}' "$1"
}
# Cluster-wide KServe objects that several KServe installs share (D56): one that exists and is not ours is
# used as it is and left out of the apply. Its CRD must serve v1alpha1, the version KServe 0.15 reads.
SHARED="CustomResourceDefinition/clusterstoragecontainers.serving.kserve.io ClusterStorageContainer/default"
# without <file> [kind/name...]: the file's objects except those
without() {
  local f="$1"; shift
  awk -v skip="$*" 'BEGIN{ n = split(skip, a, " "); for (i = 1; i <= n; i++) s[a[i]] = 1; RS = "\n---\n"; ORS = "" }
    { k = ""; nm = ""; m = 0; c = split($0, L, "\n")
      for (i = 1; i <= c; i++) { l = L[i]
        if (l ~ /^kind:/) { split(l, x, " "); k = x[2] }
        else if (l ~ /^metadata:/) { m = 1; continue }
        else if (l ~ /^[^ ]/) { m = 0 }
        if (m && l ~ /^  name:/) { split(l, x, " "); nm = x[2] } }
      if (!((k "/" nm) in s)) printf "%s\n---\n", $0 }' "$f"
}
log "rendered $(count) objects into addons/kubeflow/rendered.yaml"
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
# Kubeflow's public defaults (root without a password, minio/minio123), written by an install from before
# the random credentials: a rerun keeps a Secret's values, and MySQL keeps the password its data was
# created with, so they have to be reset with Pipelines' data (docs/kubeflow.md#reset-pipelines-data).
decode() { "$K" -n kubeflow get secret "$1" -o jsonpath="{.data.$2}" 2>/dev/null | base64 -d 2>/dev/null || true; }
if "$K" -n kubeflow get secret mysql-secret >/dev/null 2>&1 && [ -z "$(decode mysql-secret password)" ] \
   || [ "$(decode mlpipeline-minio-artifact accesskey)/$(decode mlpipeline-minio-artifact secretkey)" = minio/minio123 ]; then
  die "kubeflow/mysql-secret or mlpipeline-minio-artifact holds Kubeflow's public defaults (an earlier install): reset Pipelines' data first, docs/kubeflow.md section 'Reset Pipelines' data'"
fi

log "what would be created (kind, namespace: count)"
objects "$RENDERED" | awk '{c[$1" "($2=="-"?"(cluster)":$2)]++} END{for(x in c) printf "    %-50s %d\n", x, c[x]}' | sort
echo "    + written by apply, not in the manifests: Secrets oauth2-proxy/catalyx-kubeflow-oidc, kubeflow/mysql-secret,"
echo "      kubeflow/mlpipeline-minio-artifact (random, kept if they exist); Profile $PROFILE (owner $OWNER), the"
echo "      model-serving namespace, with addons/kubeflow/models-namespace.yaml (models: callers from $LITELLM_NAMESPACE only)"
# A profile of ours under another name (ai-platform-poc-kubeflow before D64) is not removed by apply:
# deleting a profile deletes its namespace with every model, notebook and volume in it.
old_profiles="$("$K" get profiles.kubeflow.org -l "$LABEL" -o jsonpath='{range .items[*]}{.metadata.name}{"\n"}{end}' 2>/dev/null | grep -vx "$PROFILE" || true)"
for p in $old_profiles; do
  echo "    OLD PROFILE  $p (ours, no longer used): apply shows what is in it and deletes it only if you type its name"
done
log "cluster-wide objects that exist already (each one would be changed)"
existing=0; shared=""
while read -r kind name; do
  if "$K" get "$kind" "$name" >/dev/null 2>&1; then
    owner="$("$K" get "$kind" "$name" -o jsonpath="{.metadata.labels['app\.kubernetes\.io/part-of']}" 2>/dev/null)"
    [ "$owner" = catalyx-kubeflow ] && continue   # ours, from an earlier run
    case " $SHARED " in
      *" $kind/$name "*)
        release="$("$K" get "$kind" "$name" -o jsonpath="{.metadata.annotations['meta\.helm\.sh/release-namespace']}/{.metadata.annotations['meta\.helm\.sh/release-name']}" 2>/dev/null)"
        [ "$release" = / ] && release=""
        served="$("$K" get crd "$name" -o jsonpath='{range .spec.versions[?(@.served==true)]}{.name} {end}' 2>/dev/null || true)"
        if [ "$kind" = CustomResourceDefinition ] && ! grep -qw v1alpha1 <<< "$served"; then
          echo "    EXISTS  $kind/$name, without the version v1alpha1 that KServe 0.15 needs"; existing=$((existing + 1))
        else
          echo "    SHARED  $kind/$name: used as it is, not changed${release:+ (Helm release $release)}"; shared="$shared $kind/$name"
        fi ;;
      *) echo "    EXISTS  $kind/$name"; existing=$((existing + 1)) ;;
    esac
  fi
done < <(objects "$RENDERED" | awk '$2=="-"{print $1, $3}')
[ "$existing" -eq 0 ] && echo "    none that would be changed"

# Ours from an earlier install that the manifests no longer have (MinIO before D55, say): apply never
# removes an object, so they would stay. Looked for among the kinds the manifests use, in kubeflow,
# oauth2-proxy and cluster-wide: our label and no owner (an object a controller made from one of ours
# has an ownerReference). The Secrets that apply writes itself are not in the manifests and are kept, and
# so is the namespace of every Profile, whoever made it (an old profile of ours included): deleting it would
# delete every notebook, volume and model in it. Those are deleted by hand, with the Profile.
# A cluster-scoped object of a kind kustomize does not know (Metacontroller's DecoratorController) is
# rendered with a namespace the cluster drops: it counts as present under either.
log "ours from an earlier install, no longer in the manifests (apply removes them)"
profiles="$("$K" get profiles.kubeflow.org -o jsonpath='{range .items[*]}{.metadata.name}{" "}{end}' 2>/dev/null || true)"
stale="$(
  awk '/^apiVersion:/{g=$2; sub(/\/?[^\/]*$/, "", g)} /^kind:/{print tolower($2) (g ? "." g : "")}' "$RENDERED" | sort -u |
  while read -r t; do
    "$K" get "$t" -A -l "$LABEL" -o jsonpath='{range .items[*]}{.kind}{"\t"}{.metadata.namespace}{"\t"}{.metadata.name}{"\t"}{.apiVersion}{"\t"}{.metadata.ownerReferences[0].kind}{"\n"}{end}' </dev/null 2>/dev/null || true
  done | awk -F'\t' -v profiles=" $PROFILE $profiles " 'NR == FNR { split($0, o, " "); want[o[1] " " o[2] " " o[3]] = 1; want[o[1] " - " o[3]] = 1; next }
    $5 != "" { next }
    { ns = ($2 == "" ? "-" : $2) }
    ns != "-" && ns != "kubeflow" && ns != "oauth2-proxy" { next }
    $1 == "Namespace" && index(profiles, " " $3 " ") { next }
    $1 == "Secret" && ($3 == "catalyx-kubeflow-oidc" || $3 == "mysql-secret" || $3 == "mlpipeline-minio-artifact") { next }
    !(($1 " " ns " " $3) in want) { g = $4; sub(/\/?[^\/]*$/, "", g); print ns, tolower($1) (g ? "." g : "") "/" $3 }' <(objects "$RENDERED") -
)"
if [ -n "$stale" ]; then awk '{printf "    REMOVE  %s%s\n", $2, ($1 == "-" ? "" : " in " $1)}' <<< "$stale"; else echo "    none"; fi
if [ "$MODE" = plan ]; then
  log "plan only: nothing was changed. Review addons/kubeflow/rendered.yaml, then run: $0 apply $HOST $NOTEBOOKS $IDENTITY $OWNER"
  exit 0
fi
[ "$existing" -eq 0 ] || die "$existing cluster-wide object(s) exist already and are not ours: find out whose they are first"

# ---------------------------------------------------------------- apply
printf '\nInstall Kubeflow on this cluster (profile %s for %s)? Type yes: ' "$PROFILE" "$OWNER"
read -r answer; [ "$answer" = yes ] || die "stopped, nothing was changed"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
apply() { "$K" apply --server-side --field-manager=catalyx-kubeflow "$@"; }

log "namespaces and CRDs"
build 2>/dev/null > "$TMP/built.yaml"
# shellcheck disable=SC2086   # one argument per shared object
without "$TMP/built.yaml" $shared > "$TMP/all.yaml"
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
fresh=""; [ -n "$db" ] || fresh=1
secret kubeflow mysql-secret "username=root" "password=${db:-$(random_hex 16)}"
ak="$(current kubeflow mlpipeline-minio-artifact accesskey)"; sk="$(current kubeflow mlpipeline-minio-artifact secretkey)"
secret kubeflow mlpipeline-minio-artifact "accesskey=${ak:-$(random_hex 8)}" "secretkey=${sk:-$(random_hex 16)}"

# conflicts <file>: each object whose apply would take a field another manager owns (kubectl's message
# does not name the object), found one by one with a server-side dry run, which changes nothing
conflicts() {
  mkdir -p "$TMP/one"
  awk -v d="$TMP/one" 'BEGIN{RS="\n---\n"} NF{f = sprintf("%s/%04d.yaml", d, NR); printf "%s\n", $0 > f; close(f)}' "$1"
  echo "    objects with a field that another manager owns:"
  for f in "$TMP"/one/*.yaml; do
    if ! out="$(apply --dry-run=server -f "$f" 2>&1)" && grep -q 'conflict with' <<< "$out"; then
      printf '    %s: %s\n' "$(objects "$f" | awk '{print $1 "/" $3 ($2 == "-" ? "" : " in " $2)}')" "$(grep -o 'conflict with.*' <<< "$out" | head -1)"
    fi
  done
}
log "everything else (repeats while webhooks and certificates come up)"
for i in $(seq 1 30); do
  if apply -f "$TMP/all.yaml" > "$TMP/apply.log" 2>&1; then break; fi
  [ "$i" = 30 ] && { tail -20 "$TMP/apply.log"; die "apply did not finish"; }
  grep -q 'conflict' "$TMP/apply.log" && { conflicts "$TMP/all.yaml"; die "a field belongs to another owner: nothing of theirs was overwritten; find out whose it is"; }
  echo "    not all accepted yet ($(grep -c 'Error' "$TMP/apply.log") errors), try $((i + 1)) in 20 s"; sleep 20
done
if [ -n "$stale" ]; then
  log "removing ours that the manifests no longer have"
  while read -r ns obj; do
    if [ "$ns" = - ]; then "$K" delete "$obj" --ignore-not-found --wait=false
    else "$K" -n "$ns" delete "$obj" --ignore-not-found --wait=false; fi
  done <<< "$stale"
fi
# New credentials while Pipelines runs already (after a reset): its pods read them at start, so restart them.
if [ -n "$fresh" ]; then
  for d in cache-server kubeflow-pipelines-profile-controller metadata-grpc-deployment ml-pipeline ml-pipeline-ui; do
    "$K" -n kubeflow rollout restart "deploy/$d" >/dev/null 2>&1 || true
  done
fi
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
# The namespace's own objects.
sed "s/__CATALYX_NAMESPACE__/$CATALYX_NAMESPACE/g" "$ROOT/addons/kubeflow/models-namespace.yaml" | apply -f - >/dev/null

# Migration from before D64 (remove once every cluster has moved): an old profile of ours. Its namespace,
# with every model, notebook and volume in it, goes with it, so it is deleted only when its name is typed.
for p in $old_profiles; do
  log "old profile $p (before D64): what is still in it"
  "$K" -n "$p" get inferenceservices,notebooks,pvc 2>&1 | sed 's/^/    /' || true
  echo "    Models listed above: apply them again in $PROFILE and change their api_base in LiteLLM first."
  printf 'Delete profile %s, its namespace and everything listed above? Type its name to delete, Enter to keep: ' "$p"
  read -r answer
  if [ "$answer" = "$p" ]; then
    "$K" delete profile "$p" --wait=false
    echo "    deleting: namespace $p goes with it (oc get ns $p shows Terminating until it is gone)"
  else
    echo "    kept; run apply again to be asked again"
  fi
done

log "ready"
echo "    Notebooks: https://$NOTEBOOKS/notebook/<namespace>/<name>/ (Catalyx's Open link goes there)"
echo "    Kubeflow: https://$HOST   (sign in with the Catalyx account $OWNER; others: add them as contributors in Manage Contributors)"
echo "    Pods:     $K -n kubeflow get pods; $K -n $PROFILE get pods"
echo "    Models:   KServe Endpoints in the dashboard; LiteLLM reaches http://<model>-predictor.$PROFILE.svc.cluster.local"
