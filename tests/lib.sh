# Test settings, read from the installed release (ConfigMap catalyx-info and
# Secret catalyx-secrets), so tests work on any cluster without config files.
# Uses the current KUBECONFIG and NAMESPACE (default ai-platfom-poc).
NAMESPACE="${NAMESPACE:-ai-platfom-poc}"
export KUBECONFIG="${KUBECONFIG:-$HOME/.kube/config}"

info() { kubectl -n "$NAMESPACE" get configmap catalyx-info -o jsonpath="{.data.$1}"; }

APP_URL="$(info appUrl)" || { echo "catalyx not installed in $NAMESPACE?" >&2; exit 2; }
ID_URL="$(info identityUrl)"
ENVIRONMENT="$(info environment)"
if [ "$(info edgeJwt)" = true ]; then EXPECT_401_FROM=gateway; else EXPECT_401_FROM=api; fi
CATALYX_TEST_PASSWORD="$(kubectl -n "$NAMESPACE" get secret catalyx-secrets -o jsonpath='{.data.test-password}' | base64 -d)"

# CA for self-signed setups: CA_CERT if given, else the K3s Gateway CA if present.
if [ -z "${CA_CERT:-}" ]; then
  ca="$(kubectl -n "$NAMESPACE" get secret catalyx-gateway-tls -o jsonpath='{.data.ca\.crt}' 2>/dev/null | base64 -d)"
  if [ -n "$ca" ]; then CA_CERT="$(mktemp)"; printf '%s\n' "$ca" >"$CA_CERT"; fi
fi
export APP_URL ID_URL ENVIRONMENT EXPECT_401_FROM CATALYX_TEST_PASSWORD CA_CERT
