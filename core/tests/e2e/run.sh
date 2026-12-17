#!/usr/bin/env bash
# Browser acceptance tests in the official Playwright container (no local browser install).
#   CATALYX_NAMESPACE=ai-platform-poc core/tests/e2e/run.sh
set -euo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
. "$ROOT/core/tests/lib.sh"
PW_VERSION="$(jq -r '.devDependencies["@playwright/test"]' "$ROOT/core/tests/e2e/package.json")"

docker run --rm --network host --ipc host \
  -u "$(id -u):$(id -g)" -e HOME=/tmp -e npm_config_cache=/tmp/.npm \
  -e APP_URL -e ID_URL -e ENVIRONMENT -e CATALYX_TEST_PASSWORD -e NAMESPACE="$NAMESPACE" \
  -v "$ROOT/core/tests/e2e:/e2e" -w /e2e \
  "mcr.microsoft.com/playwright:v$PW_VERSION-noble" \
  bash -c 'npm install --no-audit --no-fund --silent && npx playwright test'
