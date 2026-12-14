#!/usr/bin/env bash
# Build + push the api and web images (linux/amd64) and write the pushed
# digests into an environment values file.
#
#   scripts/build.sh                                   # localhost:5000, values-k3s.yaml
#   REGISTRY=docker.io/<account> VALUES=charts/catalyx/values-openshift.yaml scripts/build.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REGISTRY="${REGISTRY:-localhost:5000/catalyx-core}"
VALUES="${VALUES:-$ROOT/charts/catalyx/values-k3s.yaml}"

COMMIT="$(git -C "$ROOT" rev-parse --short=12 HEAD)"
git -C "$ROOT" diff --quiet HEAD -- api web || COMMIT="$COMMIT-dirty"
VERSION="$(awk -F'"' '/^appVersion:/ {print $2}' "$ROOT/charts/catalyx/Chart.yaml")"

for app in api web; do
  ref="$REGISTRY/$app:$COMMIT"
  echo "==> $ref"
  docker build --platform linux/amd64 \
    --build-arg "APP_VERSION=$VERSION" --build-arg "GIT_COMMIT=$COMMIT" -t "$ref" "$ROOT/$app"
  docker push "$ref" >/dev/null
  digest="$(docker inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$ref" \
    | grep "^$REGISTRY/$app@" | head -1)"
  [ -n "$digest" ] || { echo "no digest for $ref" >&2; exit 1; }
  # Replace the "  image: ..." line under "<app>:" in the values file.
  sed -i "/^$app:/,/^[^ ]/ s|^  image: .*|  image: $digest|" "$VALUES"
  echo "    $digest"
done
echo "==> updated $VALUES"
