# Shared helpers. Source from other scripts: . "$(dirname "$0")/lib.sh"
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD_DIR="$ROOT/.build"
mkdir -p "$BUILD_DIR"

# shellcheck source=versions.env
. "$ROOT/scripts/versions.env"

# K3s writes its kubeconfig root-only; scripts use the user copy.
export KUBECONFIG="${KUBECONFIG:-$HOME/.kube/config}"

log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }

load_env() {
  [ -f "$ROOT/.env" ] || die ".env missing: run scripts/secrets.sh first"
  set -a; . "$ROOT/.env"; set +a
}

# Laptop LAN IP, used for <name>.<ip>.sslip.io hostnames.
host_ip() {
  ip -4 route get 1.1.1.1 | awk '{for (i = 1; i < NF; i++) if ($i == "src") print $(i + 1)}'
}

k3s_hosts() {
  local ip; ip="${K3S_HOST_IP:-$(host_ip)}"
  APP_HOST="catalyx.$ip.sslip.io"
  ID_HOST="id.$ip.sslip.io"
}
