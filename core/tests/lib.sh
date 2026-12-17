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

# Stop with one clear message, not a FAIL per check, when this machine does not trust the address.
tls_args=(); [ -n "${CA_CERT:-}" ] && tls_args=(--cacert "$CA_CERT")
curl -s -o /dev/null --max-time 20 "${tls_args[@]}" "$ID_URL/" ; rc=$?
if [ "$rc" = 60 ] || [ "$rc" = 77 ]; then
  echo "This machine does not trust the certificate of $ID_URL (curl exit $rc)." >&2
  echo "Put the router's CA in Secret catalyx-ingress-tls (key ca.crt) in $NAMESPACE, or pass CA_CERT=<file>:" >&2
  echo "docs/openshift.md, step 3 \"The router's CA\"." >&2
  exit 2
fi
