# Test settings, read from the installed release (ConfigMap catalyx-info and
# the Secret it names), so tests work on any cluster without config files.
# Uses the current KUBECONFIG and CATALYX_NAMESPACE (required: the namespace Catalyx is installed in).
NAMESPACE="${CATALYX_NAMESPACE:?set CATALYX_NAMESPACE to the namespace Catalyx is installed in, e.g. export CATALYX_NAMESPACE=ai-platform-poc}"
export KUBECONFIG="${KUBECONFIG:-$HOME/.kube/config}"

info() { kubectl -n "$NAMESPACE" get configmap catalyx-info -o jsonpath="{.data.$1}"; }

APP_URL="$(info appUrl)" || { echo "catalyx not installed in $NAMESPACE?" >&2; exit 2; }
ID_URL="$(info identityUrl)"
ENVIRONMENT="$(info environment)"
CATALYX_TEST_PASSWORD="$(kubectl -n "$NAMESPACE" get secret "$(info secretName)" -o jsonpath='{.data.test-password}' | base64 -d)"

# CA for a private certificate: CA_CERT if given, else ca.crt of Secret catalyx-ingress-tls if present.
if [ -z "${CA_CERT:-}" ]; then
  ca="$(kubectl -n "$NAMESPACE" get secret catalyx-ingress-tls -o jsonpath='{.data.ca\.crt}' 2>/dev/null | base64 -d)"
  if [ -n "$ca" ]; then CA_CERT="$(mktemp)"; printf '%s\n' "$ca" >"$CA_CERT"; fi
fi
export APP_URL ID_URL ENVIRONMENT CATALYX_TEST_PASSWORD CA_CERT
