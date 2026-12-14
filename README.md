# Catalyx Core

Developer and Admin panels with Keycloak sign-in and a Rust API, as one Helm
chart that runs unchanged on a laptop (K3s) and on servers (Kubernetes, OpenShift).

```text
browser ──HTTPS──► Ingress (any ingress controller; OpenShift router)
                     ├─ app host  /     → web (React, nginx)
                     ├─ app host  /api  → api (Rust, validates token + role)
                     └─ identity host   → Keycloak ──► PostgreSQL
```

## Install

```bash
helm upgrade --install catalyx charts/catalyx -n ai-platfom-poc -f charts/catalyx/values-<env>.yaml
```

One `values.yaml` for every cluster. An environment file holds only its hostnames and, on test
clusters, `testUsers: true`:

| Environment | File | Ingress served by |
| --- | --- | --- |
| K3s (laptop) | `values-k3s.yaml` | Traefik, wildcard certificate from a local CA |
| OpenShift | `values-openshift.yaml` | The router: edge Route on the router certificate |
| Any Kubernetes | `values-<env>.yaml` | The cluster's default IngressClass and its default certificate |

## Runs everywhere

The same chart, templates and defaults run on a laptop and on servers: K3s, Kubernetes, OpenShift.

- Persistent data lives only in PVCs: Postgres data and its backups. Keycloak keeps everything in Postgres; API and web are stateless.
- The PVCs use the cluster's default StorageClass. No hostPath, no local directories, no StorageClass in the chart.
- The PVCs are kept on `helm uninstall` and scale-down.
- Pods run non-root without a fixed UID, so the same spec passes OpenShift restricted-v2.

## Settings

Every install-time choice is in [`charts/catalyx/values.yaml`](charts/catalyx/values.yaml), commented, with safe
defaults; [`values.schema.json`](charts/catalyx/values.schema.json) rejects unknown keys and bad values before
anything is applied. An environment file sets only what differs.

| Area | Keys |
|---|---|
| Names and exposure | `hosts`; `ingress` (`className`, `tlsSecret`, `annotations`) |
| Components | `api`, `web`, `keycloak`, `postgres`: `image`, `replicas`, `resources`; `postgres.storage` (size, class: set once) |
| Images | `imagePullPolicy`, `imagePullSecrets` (all four images can point at a mirror) |
| Scheduling | `nodeSelector`, `tolerations`, `affinity`, `priorityClassName`; replicas > 1 adds a PDB and topology spread |
| Security | `podSecurityContext` (empty: OpenShift assigns UIDs; set `fsGroup` only where storage needs it), `networkPolicy` (Postgres only from Keycloak) |
| Metadata | `commonLabels`, `podAnnotations` |
| Test data | `testUsers` (off by default; the acceptance and e2e tests need it) |
| Passwords | `passwords.existingSecret` (production: your own Secret) or static defaults |
| Database | `postgres.enabled` (in-chart) or `externalDatabase` (managed PostgreSQL) |
| Backup | `backup` (nightly `pg_dump` to a kept PVC, `keepDays`) |
| Metrics | `metrics` (Keycloak `/metrics` on Service `catalyx-keycloak-management`) |

Check an install with `helm test catalyx -n ai-platfom-poc`. Passwords are static defaults in `values.yaml` (`passwords`); see [docs/operations.md](docs/operations.md).

## K3s on this laptop

```bash
sudo systemctl start k3s
make up        # platform (Traefik + TLS), registry, build, deploy, tests
make e2e       # browser tests
```

Open `https://catalyx.<laptop-ip>.sslip.io` (trust the CA from Secret `catalyx-ingress-tls`).

| Panel | Role | API |
| --- | --- | --- |
| Developer | `catalyx-developer` | `GET /api/core/status` |
| Admin | `catalyx-admin` | `GET /api/admin/status` |
| Models, Workspace | — | Coming soon |

- Decisions: [docs/decisions.md](docs/decisions.md) · Versions: [docs/versions.md](docs/versions.md) · OpenShift: [docs/openshift.md](docs/openshift.md)
- Working on this repo with Claude Code: [CLAUDE.md](CLAUDE.md)
