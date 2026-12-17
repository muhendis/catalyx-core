#!/usr/bin/env bash
# Build the api and web images inside OpenShift, the OpenShift twin of core/scripts/build.sh:
# same Dockerfiles, same build args, same values.yaml line (catalyx-<app>:<commit>).
#
#   oc login --web --server=https://api.<cluster>:6443
#   export CATALYX_NAMESPACE=ai-platform-poc                   # the namespace Catalyx is installed in
#   core/scripts/build-openshift.sh
#
# How: one ImageStream and one BuildConfig per image (Docker strategy, binary source) in
# the namespace. The source is `git archive` of the committed core/api/ and core/web/ folders, so
# the image always matches a commit. Images go to OpenShift's internal registry, tagged
# with the commit; pods in the same namespace pull them without a pull secret. Install
# with --set imageRegistry=<the registry printed at the end>. Namespace rights are enough.
#
# Settings (environment):
#   KUBECONFIG         default ~/.kube/config (the file oc login writes)
#   CATALYX_NAMESPACE  required: the namespace Catalyx is installed in; the images are built there
#   BUILD_MEMORY   memory limit of each build pod, default 4Gi (the Rust build needs it)
#   BUILD_TIMEOUT  seconds to wait for each build, default 3600
set -euo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
export KUBECONFIG="${KUBECONFIG:-$HOME/.kube/config}"
NAMESPACE="${CATALYX_NAMESPACE:?set CATALYX_NAMESPACE to the namespace Catalyx is installed in, e.g. export CATALYX_NAMESPACE=ai-platform-poc}"
BUILD_MEMORY="${BUILD_MEMORY:-4Gi}"
BUILD_TIMEOUT="${BUILD_TIMEOUT:-3600}"
VALUES="$ROOT/core/chart/values.yaml"
log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
oc() { command oc -n "$NAMESPACE" "$@"; }

# ---------------------------------------------------------------- checks
command -v oc >/dev/null || die "oc not found"
apis="$(command oc api-resources --api-group=build.openshift.io -o name 2>/dev/null)" \
  || die "cannot reach the cluster (KUBECONFIG=$KUBECONFIG): run oc login first"
grep -q '^buildconfigs' <<<"$apis" \
  || die "$(command oc whoami --show-server) is not OpenShift (no BuildConfig API); check KUBECONFIG"
[ "$(oc auth can-i create buildconfigs)" = yes ] || die "no right to create builds in $NAMESPACE"
[ -z "$(git -C "$ROOT" status --porcelain -- core/api core/web)" ] \
  || die "api/ or web/ has uncommitted changes: builds use the committed code, commit first"

COMMIT="$(git -C "$ROOT" rev-parse --short=12 HEAD)"
VERSION="$(awk -F'"' '/^appVersion:/ {print $2}' "$ROOT/core/chart/Chart.yaml")"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
log "OpenShift $(command oc whoami --show-server), namespace $NAMESPACE, commit $COMMIT"

for app in api web; do
  name="catalyx-$app"

  # ---------------------------------------------------------------- build objects
  oc apply -f - >/dev/null <<EOF
apiVersion: image.openshift.io/v1
kind: ImageStream
metadata:
  name: $name
  labels: { app.kubernetes.io/part-of: catalyx, app.kubernetes.io/component: build }
---
apiVersion: build.openshift.io/v1
kind: BuildConfig
metadata:
  name: $name
  labels: { app.kubernetes.io/part-of: catalyx, app.kubernetes.io/component: build }
spec:
  runPolicy: Serial
  source: { type: Binary, binary: {} }
  strategy: { type: Docker, dockerStrategy: {} }
  output:
    to: { kind: ImageStreamTag, name: "$name:latest" }
  resources:
    limits: { memory: $BUILD_MEMORY }
  successfulBuildsHistoryLimit: 3
  failedBuildsHistoryLimit: 3
EOF

  # ---------------------------------------------------------------- build
  git -C "$ROOT" archive --format=tar.gz -o "$TMP/$app.tar.gz" "HEAD:core/$app"
  log "$name: building $COMMIT"
  build="$(oc start-build "$name" --from-archive="$TMP/$app.tar.gz" \
    --build-arg="APP_VERSION=$VERSION" --build-arg="GIT_COMMIT=$COMMIT" -o name)"
  oc logs -f "$build" || true

  phase=""
  for _ in $(seq 1 "$BUILD_TIMEOUT"); do
    phase="$(oc get "$build" -o jsonpath='{.status.phase}')"
    case "$phase" in Complete|Failed|Error|Cancelled) break ;; esac
    sleep 1
  done
  [ "$phase" = Complete ] || die "$build ended as '${phase:-unknown}': oc -n $NAMESPACE describe $build"

  # ---------------------------------------------------------------- digest
  digest="$(oc get "$build" -o jsonpath='{.status.output.to.imageDigest}')"
  repo="$(oc get imagestream "$name" -o jsonpath='{.status.dockerImageRepository}')"
  [ -n "$digest" ] && [ -n "$repo" ] || die "no image digest for $build"
  oc tag "$name@$digest" "$name:$COMMIT" >/dev/null   # the tag the chart pulls
  # Replace the "  image: ..." line under "<app>:" in the values file.
  sed -i "/^$app:/,/^[^ ]/ s|^  image: .*|  image: $name:$COMMIT|" "$VALUES"
  echo "    $repo:$COMMIT ($digest)"
done

log "updated $VALUES. Install on OpenShift with --set imageRegistry=${repo%/*} (docs/openshift.md)."
