#!/usr/bin/env bash
# Static checks for Catalyx Core. Changes nothing on any cluster or registry: Helm only renders, and the web and
# API builds run in throwaway containers on copies kept under ${CHECK_DIR:-/tmp/catalyx-checks}.
#   bash .claude/skills/catalyx-way/scripts/static-checks.sh          # chart + web
#   bash .claude/skills/catalyx-way/scripts/static-checks.sh --api    # also cargo build + test for the API
set -uo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
CHART="$ROOT/charts/catalyx"
CHECK_DIR="${CHECK_DIR:-/tmp/catalyx-checks}"
SET=(--set hosts.app=catalyx.example.com --set hosts.identity=id.example.com --set imageRegistry=localhost:5000/catalyx-core)
fails=0
ok()   { printf '  ok    %s\n' "$1"; }
bad()  { printf '  FAIL  %s\n' "$1"; fails=$((fails + 1)); }
# expect_fail <name> <helm template args...>: the chart must refuse these values.
expect_fail() {
  local name="$1"; shift
  if helm template catalyx "$CHART" -n ai-platfom-poc "$@" >/dev/null 2>&1; then bad "rejects $name"; else ok "rejects $name"; fi
}

echo "== chart"
if helm lint "$CHART" "${SET[@]}" >/dev/null 2>&1; then ok "helm lint"; else bad "helm lint"; helm lint "$CHART" "${SET[@]}"; fi
if helm template catalyx "$CHART" -n ai-platfom-poc "${SET[@]}" >/dev/null 2>"$CHECK_DIR.render.err"; then
  ok "renders with the install flags"
else
  bad "renders with the install flags"; cat "$CHECK_DIR.render.err"
fi
helm template catalyx "$CHART" -n ai-platfom-poc "${SET[@]}" --set testUsers=true >/dev/null 2>&1 && ok "renders with testUsers=true" || bad "renders with testUsers=true"
expect_fail "missing hostnames"        --set imageRegistry=localhost:5000/catalyx-core
expect_fail "placeholder hostnames"    --set 'hosts.app=catalyx.<domain>' --set 'hosts.identity=id.<domain>' --set imageRegistry=localhost:5000/catalyx-core
expect_fail "missing imageRegistry"    --set hosts.app=catalyx.example.com --set hosts.identity=id.example.com
expect_fail "an unknown top-level key" "${SET[@]}" --set replicaz=2
# The chart must stay free of vendor CRDs and fixed UIDs (D30, D32, D15).
rendered="$(helm template catalyx "$CHART" -n ai-platfom-poc "${SET[@]}" --set testUsers=true 2>/dev/null)"
kinds="$(printf '%s\n' "$rendered" | awk '/^kind:/{print $2}' | sort -u | tr '\n' ' ')"
std='ConfigMap CronJob Deployment Ingress Job NetworkPolicy PersistentVolumeClaim Pod PodDisruptionBudget Secret Service StatefulSet'
odd=""; for k in $kinds; do [[ " $std " == *" $k "* ]] || odd="$odd $k"; done
[ -z "$odd" ] && ok "only standard kinds ($kinds)" || bad "non-standard kinds:$odd"
if printf '%s\n' "$rendered" | grep -Eq '^\s*(runAsUser|fsGroup):'; then bad "a fixed runAsUser/fsGroup is rendered by default"; else ok "no fixed UID/fsGroup by default"; fi

echo "== web (type-check + build in node:22-slim)"
mkdir -p "$CHECK_DIR/web" "$CHECK_DIR/web-node_modules"
rsync -a --delete --exclude node_modules --exclude dist "$ROOT/web/" "$CHECK_DIR/web/"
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
  if docker run --rm -u "$(id -u):$(id -g)" -e CARGO_HOME=/cargo -v "$CHECK_DIR/cargo:/cargo" \
      -v "$ROOT/api:/src" -e CARGO_TARGET_DIR=/cargo/target -w /src rust:1-slim-trixie \
      sh -c 'cargo build && cargo test' >"$CHECK_DIR/api.log" 2>&1; then
    ok "api build + test"
  else
    bad "api build + test (log: $CHECK_DIR/api.log)"; grep -E "^error|panicked|FAILED" "$CHECK_DIR/api.log" | head -20
  fi
fi

echo
[ "$fails" -eq 0 ] && echo "All static checks passed." || echo "$fails check(s) failed."
exit "$fails"
