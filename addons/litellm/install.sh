#!/usr/bin/env bash
# Install or upgrade LiteLLM (addons/litellm/chart) in its own namespace, then run its helm test.
#
#   oc login --web --server=https://api.<cluster>:6443
#   APPS=$(oc get ingresses.config cluster -o jsonpath='{.spec.domain}')
#   export CATALYX_NAMESPACE=ai-platform-poc        # the namespace Catalyx is installed in
#   addons/litellm/install.sh litellm-ai-platform-poc.$APPS id-ai-platform-poc.$APPS
#
# The second name is the Catalyx Keycloak: the admin UI then signs in with it (Catalyx admins only;
# core/chart must have hosts.litellm set, which keeps the Keycloak client litellm). Leave it out
# for the master key and admin/ui-password only.
#
# Uses your current KUBECONFIG and context, and says which cluster it talks to before changing
# anything. Namespace-admin is enough: the chart has only standard objects and no fixed UID.
# LiteLLM goes into $CATALYX_NAMESPACE-litellm (D69), which must exist (OpenShift: oc new-project
# $CATALYX_NAMESPACE-litellm, or ask the admins).
#
# Settings (environment):
#   CATALYX_NAMESPACE   required: the namespace Catalyx is installed in
#   RELEASE             default litellm
set -euo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
CATALYX_NAMESPACE="${CATALYX_NAMESPACE:?set CATALYX_NAMESPACE to the namespace Catalyx is installed in, e.g. export CATALYX_NAMESPACE=ai-platform-poc}"
NAMESPACE="$CATALYX_NAMESPACE-litellm"
RELEASE="${RELEASE:-litellm}"
HOST="${1:-}"
IDENTITY="${2:-}"
log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

[ -n "$HOST" ] || die "usage: addons/litellm/install.sh <hostname> [<keycloak hostname>], e.g. litellm-ai-platform-poc.<apps-domain> id-ai-platform-poc.<apps-domain>"
command -v kubectl >/dev/null || die "kubectl not found"
command -v helm >/dev/null || die "helm not found"
server="$(kubectl config view --minify -o jsonpath='{.clusters[0].cluster.server}' 2>/dev/null || true)"
if [ -z "$server" ] || ! kubectl get --raw /version >/dev/null 2>&1; then
  die "cannot reach a cluster with KUBECONFIG=${KUBECONFIG:-~/.kube/config}: log in first"
fi
user="$(kubectl auth whoami -o jsonpath='{.status.userInfo.username}' 2>/dev/null || echo '?')"
log "cluster $server, user $user, namespace $NAMESPACE (KUBECONFIG=${KUBECONFIG:-~/.kube/config})"
kubectl -n "$NAMESPACE" get serviceaccount default >/dev/null 2>&1 \
  || die "namespace $NAMESPACE not found: create it (OpenShift: oc new-project $NAMESPACE; Kubernetes: kubectl create namespace $NAMESPACE)"
for what in deployments statefulsets secrets ingresses; do
  [ "$(kubectl auth can-i create "$what" -n "$NAMESPACE" 2>/dev/null)" = yes ] \
    || die "user $user may not create $what in $NAMESPACE (namespace admin or edit is needed)"
done

log "helm upgrade --install $RELEASE (host $HOST, Keycloak sign-in: ${IDENTITY:-off})"
helm upgrade --install "$RELEASE" "$ROOT/addons/litellm/chart" -n "$NAMESPACE" \
  --set hosts.litellm="$HOST" --set hosts.identity="$IDENTITY" --wait --timeout 10m
log "helm test $RELEASE"
helm test "$RELEASE" -n "$NAMESPACE" --logs

secret="$(helm get values "$RELEASE" -n "$NAMESPACE" --all -o json | sed -n 's/.*"existingSecret":"\([^"]*\)".*/\1/p')"
secret="${secret:-catalyx-litellm-secrets}"
log "ready"
cat <<EOF
    API:      https://$HOST/v1   (OpenAI-compatible; key: a LiteLLM virtual key, or the master key for admins)
    Admin UI: https://$HOST/ui   (${IDENTITY:+Keycloak sign-in for catalyx-admins, or }user admin)
    Password: kubectl -n $NAMESPACE get secret $secret -o jsonpath='{.data.ui-password}' | base64 -d
    Master:   kubectl -n $NAMESPACE get secret $secret -o jsonpath='{.data.master-key}' | base64 -d
EOF
