#!/usr/bin/env bash
# Uses the installed web app the way a person would, and fails on anything that breaks: every sidebar screen
# opened from every other one, every preview action clicked, console and page errors collected. Saves
# screenshots of every screen (light, dark, phone) for a human look. Read-only for the cluster: it signs in as
# the test user both1 (needs testUsers=true) and only reads.
#   bash .claude/skills/catalyx-way/scripts/ui-walk.sh [out-dir]      (default /tmp/catalyx-ui-walk)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(git -C "$HERE" rev-parse --show-toplevel)"
OUT="${1:-/tmp/catalyx-ui-walk}"
mkdir -p "$OUT"
export KUBECONFIG="${KUBECONFIG:-$HOME/.kube/config}"
. "$ROOT/core/tests/lib.sh"
PW_VERSION="$(jq -r '.devDependencies["@playwright/test"]' "$ROOT/core/tests/e2e/package.json")"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
cp "$HERE/ui-walk.spec.ts" "$WORK/"
cat >"$WORK/playwright.config.ts" <<'CFG'
import { defineConfig } from "@playwright/test";
export default defineConfig({ testDir: ".", timeout: 120_000, workers: 1, reporter: [["list"]] });
CFG
docker run --rm --network host --ipc host -u "$(id -u):$(id -g)" -e HOME=/tmp -e npm_config_cache=/tmp/.npm \
  -e APP_URL -e CATALYX_TEST_PASSWORD -e OUT=/out \
  -v "$WORK:/walk" -v "$ROOT/core/tests/e2e/package.json:/walk/package.json:ro" -v "$OUT:/out" -w /walk \
  "mcr.microsoft.com/playwright:v$PW_VERSION-noble" \
  bash -c 'npm install --no-audit --no-fund --silent --no-save --prefix /tmp/pw @playwright/test@'"$PW_VERSION"' >/dev/null && ln -s /tmp/pw/node_modules node_modules && npx playwright test'
echo "Screenshots: $OUT"
