# Catalyx Core

Developer and Admin panels with Keycloak sign-in and a Rust API, as one Helm
chart that runs unchanged on a laptop (K3s) and on servers (Kubernetes, OpenShift).

```text
browser ──HTTPS──► Gateway (HTTPRoute) | OpenShift Route
                     ├─ app host  /     → web (React, nginx)
                     ├─ app host  /api  → api (Rust, validates token + role)
                     └─ identity host   → Keycloak ──► PostgreSQL
```

## Install

```bash
helm upgrade --install catalyx charts/catalyx -n ai-platfom-poc -f charts/catalyx/values-<env>.yaml
```

| Environment | File | Way in |
| --- | --- | --- |
| K3s (laptop) | `values-k3s.yaml` | HTTPRoutes on Gateway `catalyx-gateway` (kgateway, edge JWT check) |
| OpenShift | `values-openshift.yaml` | Routes, edge TLS on the router certificate |

## Laptop and server

The same chart and templates run in both places; only the environment file differs.

| | Laptop (K3s, single node) | Server (Kubernetes / OpenShift) |
|---|---|---|
| Way in | Gateway API + kgateway, local CA | Gateway API, or OpenShift Routes on the router certificate |
| Storage | Postgres PVC on the cluster's default StorageClass (`local-path`) | Postgres PVC on the cluster's default StorageClass (CSI: ODF/Ceph, vSphere, cloud disks) or `postgres.storage.className` |
| Images | Dev registry `localhost:5000` | Registry or mirror + `imagePullSecrets` |
| Scale | 1 replica each | `replicas`, `resources`, scheduling keys; PDBs and spread come with replicas > 1 |
| Security | Non-root, no fixed UID | Same spec passes OpenShift restricted-v2 |

Persistent data lives only in PVCs: Postgres is the only component that keeps state (Keycloak keeps
everything in Postgres; API and web are stateless). The chart names no StorageClass, hostPath or local
directory, so it uses whatever storage the cluster provides. The PVC is kept on `helm uninstall`.

## Settings

Every install-time choice is in [`charts/catalyx/values.yaml`](charts/catalyx/values.yaml), commented, with safe
defaults; [`values.schema.json`](charts/catalyx/values.schema.json) rejects unknown keys and bad values before
anything is applied. An environment file sets only what differs.

| Area | Keys |
|---|---|
| Names and exposure | `hosts`, `httpRoute` (Gateway ref, `jwt`) or `route` (annotations) |
| Components | `api`, `web`, `keycloak`, `postgres`: `image`, `replicas`, `resources`; `postgres.storage` (size, class: set once) |
| Images | `imagePullPolicy`, `imagePullSecrets` (all four images can point at a mirror) |
| Scheduling | `nodeSelector`, `tolerations`, `affinity`, `priorityClassName`; replicas > 1 adds a PDB and topology spread |
| Security | `podSecurityContext` (empty: OpenShift assigns UIDs; set `fsGroup` only where storage needs it), `networkPolicy` (Postgres only from Keycloak) |
| Metadata | `commonLabels`, `podAnnotations` |
| Test data | `testUsers` (off by default; the acceptance and e2e tests need it) |
| Passwords | `passwords` (static defaults; override per environment) |

Check an install with `helm test catalyx -n ai-platfom-poc`. Passwords are static defaults in `values.yaml` (`passwords`); see [docs/operations.md](docs/operations.md).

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
