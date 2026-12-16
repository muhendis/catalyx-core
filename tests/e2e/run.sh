#!/usr/bin/env bash
# Browser acceptance tests in the official Playwright container (no local browser install).
#   NAMESPACE=ai-platform-poc tests/e2e/run.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
. "$ROOT/tests/lib.sh"
PW_VERSION="$(jq -r '.devDependencies["@playwright/test"]' "$ROOT/tests/e2e/package.json")"

docker run --rm --network host --ipc host \
  -u "$(id -u):$(id -g)" -e HOME=/tmp -e npm_config_cache=/tmp/.npm \
  -e APP_URL -e ID_URL -e ENVIRONMENT -e CATALYX_TEST_PASSWORD -e NAMESPACE="$NAMESPACE" \
  -v "$ROOT/tests/e2e:/e2e" -w /e2e \
  "mcr.microsoft.com/playwright:v$PW_VERSION-noble" \
  bash -c 'npm install --no-audit --no-fund --silent && npx playwright test'
