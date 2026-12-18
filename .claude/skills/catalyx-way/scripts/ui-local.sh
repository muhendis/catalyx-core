#!/usr/bin/env bash
# Shows every screen of the web app on this machine, with no cluster, no Keycloak and no API: builds core/web
# in a container on a copy, serves the build inside a Playwright container, and fakes sign-in, /config.json,
# the API, the gateway and /ca.crt in the browser with sample data (ui-local-mocks.ts). Signs in as a
# developer, an admin and a person without a role, opens every sidebar item it finds (and the tabs and
# expandable parts inside), and saves full-page screenshots: desktop light, desktop dark, phone light.
# Fails on a console or page error, an /api/ path without a mock, a request to another host, and a
# horizontal scrollbar at phone width. Touches no cluster: no kubeconfig, no oc, kubectl or helm.
#   bash .claude/skills/catalyx-way/scripts/ui-local.sh [out-dir]     (default /tmp/catalyx-ui-local)
# Settings (all optional):
#   UI_LOCAL_WORK   work dir for the copy, node_modules and Playwright (default /tmp/catalyx-ui-local-work)
#   UI_SCENARIO     few (default: a handful of rows per list) or many (a real install's size from a seeded
#                   generator in ui-local-mocks.ts: 60 access tokens, 40 notebooks and 25 members in a team,
#                   30 workspaces, 200 audit entries, 22 systems); `many` names its files many-<who>-…
#   UI_ROLES        who to walk as, of developer,admin,both,norole (default developer,admin,norole)
#   UI_BUILD_TRIES  build attempts, a minute apart, for a tree someone is editing (default 3)
#   UI_SKIP_BUILD=1 walk the build of the last run again
# Files are named [many-]<who>-<light|dark>-<desktop|phone>-<screen>[--<part>].png, e.g. admin-dark-desktop-nav-admin.png.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(git -C "$HERE" rev-parse --show-toplevel)"
OUT="${1:-/tmp/catalyx-ui-local}"
WORK="${UI_LOCAL_WORK:-/tmp/catalyx-ui-local-work}"
TRIES="${UI_BUILD_TRIES:-3}"
case "${UI_SCENARIO:-few}" in few) PRE="" ;; many) PRE="many-" ;; *) echo "UI_SCENARIO is few or many" >&2; exit 2 ;; esac
PW_VERSION="$(jq -r '.devDependencies["@playwright/test"]' "$ROOT/core/tests/e2e/package.json")"
started=$SECONDS
mkdir -p "$OUT" "$WORK/web" "$WORK/web-node_modules" "$WORK/walk" "$WORK/pw-$PW_VERSION"
OUT="$(cd "$OUT" && pwd)"
RUN=(docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -e npm_config_cache=/tmp/.npm)

echo "== web build (node:22-slim, on a copy in $WORK/web)"
if [ "${UI_SKIP_BUILD:-}" = 1 ] && [ -f "$WORK/web/dist/index.html" ]; then
  echo "  skipped: the build of the last run"
else
  try=1
  while :; do
    rsync -a --delete --exclude node_modules --exclude dist "$ROOT/core/web/" "$WORK/web/"
    if "${RUN[@]}" -v "$WORK/web:/src" -v "$WORK/web-node_modules:/src/node_modules" -w /src node:22-slim \
        sh -c 'npm ci --no-audit --no-fund >/dev/null 2>&1 && npm run build' >"$WORK/web.log" 2>&1; then
      echo "  ok    built (attempt $try)"; break
    fi
    echo "  FAIL  build, attempt $try of $TRIES (log: $WORK/web.log)"; grep -E "error|Error" "$WORK/web.log" | head -20 || true
    [ "$try" -ge "$TRIES" ] && exit 1
    try=$((try + 1)); echo "  the tree may be mid-edit: trying again in 60 s"; sleep 60
  done
fi

echo "== walk (Playwright $PW_VERSION, everything faked in the browser)"
# Only this scenario's screenshots are replaced, so the count below is this run's.
find "$OUT" -maxdepth 1 -type f \( -name "${PRE}signed-out-*.png" -o -name "${PRE}developer-*.png" -o -name "${PRE}admin-*.png" \
  -o -name "${PRE}both-*.png" -o -name "${PRE}norole-*.png" \) -delete
cp "$HERE/ui-local.spec.ts" "$HERE/ui-local-mocks.ts" "$HERE/ui-local-server.mjs" "$WORK/walk/"
cat >"$WORK/walk/playwright.config.ts" <<'CFG'
import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: ".",
  testMatch: "ui-local.spec.ts",
  timeout: 300_000,
  expect: { timeout: 10_000 },
  workers: 4,
  fullyParallel: true,
  reporter: [["list"]],
  outputDir: "/tmp/test-results",
  use: { baseURL: "http://127.0.0.1:4173", locale: "en-GB", timezoneId: "Europe/Istanbul", serviceWorkers: "block", actionTimeout: 8_000 },
  webServer: { command: "node ui-local-server.mjs /dist 4173", url: "http://127.0.0.1:4173/healthz", reuseExistingServer: false },
});
CFG
rc=0
"${RUN[@]}" --ipc host -e OUT=/out -e UI_ROLES -e UI_SCENARIO \
  -v "$WORK/walk:/walk" -v "$WORK/pw-$PW_VERSION:/tmp/pw" -v "$WORK/web/dist:/dist:ro" -v "$OUT:/out" -w /walk \
  "mcr.microsoft.com/playwright:v$PW_VERSION-noble" \
  bash -c '[ -d /tmp/pw/node_modules/@playwright/test ] || npm install --no-audit --no-fund --silent --no-save --prefix /tmp/pw @playwright/test@'"$PW_VERSION"' >/dev/null
    ln -sfn /tmp/pw/node_modules node_modules && npx playwright test' || rc=$?

if [ -n "$PRE" ]; then count="$(find "$OUT" -maxdepth 1 -type f -name "${PRE}*.png" | wc -l)"
else count="$(find "$OUT" -maxdepth 1 -type f -name '*.png' ! -name 'many-*' | wc -l)"; fi
echo "Screenshots: $OUT ($count files, $((SECONDS - started)) s)"
[ "$rc" = 0 ] || echo "FAILED: see the PROBLEM lines above"
exit "$rc"
