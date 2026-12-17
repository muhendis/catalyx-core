#!/usr/bin/env bash
# Build + push the api and web images (linux/amd64) as <REGISTRY>/catalyx-<app>:<commit>
# and write catalyx-<app>:<commit> into core/chart/values.yaml (the one values file
# for every cluster; the registry comes from the install command: --set imageRegistry=).
#
#   REGISTRY=<registry>/<path> core/scripts/build.sh     # a registry the cluster pulls from
# On OpenShift, core/scripts/build-openshift.sh builds inside the cluster instead.
set -euo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
REGISTRY="${REGISTRY:?set REGISTRY to the registry to push to, e.g. REGISTRY=registry.example.com/catalyx-core}"
VALUES="$ROOT/core/chart/values.yaml"

COMMIT="$(git -C "$ROOT" rev-parse --short=12 HEAD)"
# Uncommitted changes: a unique tag, so a node never runs a stale image of the same name.
[ -z "$(git -C "$ROOT" status --porcelain -- core/api core/web)" ] || COMMIT="$COMMIT-dirty-$(date +%Y%m%d%H%M%S)"
VERSION="$(awk -F'"' '/^appVersion:/ {print $2}' "$ROOT/core/chart/Chart.yaml")"

for app in api web; do
  image="catalyx-$app:$COMMIT"
  ref="$REGISTRY/$image"
  echo "==> $ref"
  docker build --platform linux/amd64 \
    --build-arg "APP_VERSION=$VERSION" --build-arg "GIT_COMMIT=$COMMIT" -t "$ref" "$ROOT/core/$app"
  docker push "$ref" >/dev/null
  # Replace the "  image: ..." line under "<app>:" in the values file.
  sed -i "/^$app:/,/^[^ ]/ s|^  image: .*|  image: $image|" "$VALUES"
done
echo "==> updated $VALUES (install with --set imageRegistry=$REGISTRY)"
