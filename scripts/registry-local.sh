#!/usr/bin/env bash
# Dev only: local image registry on 127.0.0.1:5000 (Docker container, survives reboots).
# K3s on this machine pulls localhost:5000/... directly.
set -euo pipefail
log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

if ! docker inspect catalyx-registry >/dev/null 2>&1; then
  log "Starting local registry on 127.0.0.1:5000"
  docker run -d --name catalyx-registry --restart unless-stopped \
    -p 127.0.0.1:5000:5000 -v catalyx-registry:/var/lib/registry docker.io/library/registry:2 >/dev/null
else
  docker start catalyx-registry >/dev/null
fi
for _ in $(seq 1 20); do curl -fsS http://localhost:5000/v2/ >/dev/null 2>&1 && { log "registry up"; exit 0; }; sleep 1; done
die "registry did not start"
