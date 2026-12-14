# Catalyx Core

Developer and Admin panels with Keycloak sign-in and a Rust API, as one Helm
chart that installs the same way on K3s, Kubernetes and OpenShift.

```text
browser ──HTTPS──► Gateway (HTTPRoute) | OpenShift Route | Ingress
                     ├─ app host  /     → web (React, nginx)
                     ├─ app host  /api  → api (Rust, validates token + role)
                     └─ identity host   → Keycloak ──► PostgreSQL
```

## Install

```bash
helm upgrade --install catalyx charts/catalyx -n <namespace> \
  --set global.hosts.app=catalyx.example.com \
  --set global.hosts.identity=id.example.com \
  --set route.enabled=true
```

Pick one way in:

| Cluster | Flag |
| --- | --- |
| OpenShift | `--set route.enabled=true` (edge TLS on the router certificate) |
| Gateway API (e.g. kgateway) | `--set httpRoute.enabled=true` (attaches to Gateway `catalyx-gateway`, listener `https`; change with `httpRoute.parentRefs`). Add `--set httpRoute.kgatewayJwt=true` for the edge JWT check on kgateway. |
| Ingress controller | `--set ingress.enabled=true --set ingress.className=<class>` (+ `ingress.tls`) |

Images default to the dev registry `localhost:5000`; point them elsewhere with
`api.image.*` / `web.image.*` (or `-f .build/images.yaml` from `scripts/build.sh`).
Passwords are generated on install; `helm status catalyx` prints how to read them.

## K3s on this laptop

```bash
sudo systemctl start k3s
make up        # platform (kgateway + Gateway + TLS), registry, build, deploy, tests
make e2e       # browser tests
```

Open `https://catalyx.<laptop-ip>.sslip.io` (trust the CA from Secret `catalyx-gateway-tls`).

| Panel | Role | API |
| --- | --- | --- |
| Developer | `catalyx-developer` | `GET /api/core/status` |
| Admin | `catalyx-admin` | `GET /api/admin/status` |
| Models, Workspace | — | Coming soon |

- Decisions: [docs/decisions.md](docs/decisions.md) · Versions: [docs/versions.md](docs/versions.md) · OpenShift: [docs/openshift.md](docs/openshift.md)
- Working on this repo with Claude Code: [CLAUDE.md](CLAUDE.md)
