# Catalyx Core

Catalyx Core is a web platform with two panels, **Developer** and **Admin**. Users sign in with
**Keycloak**; a **Rust API** decides who may do what; **PostgreSQL** stores Keycloak's data.

It ships as **one Helm chart with one settings file** (`values.yaml`). The same chart and the same file
install on a laptop (K3s), on any Kubernetes cluster and on OpenShift. The only things you type per cluster
are its two web addresses and its image registry.

```mermaid
flowchart LR
  user([Browser]) -- HTTPS --> ing["Ingress"]
  ing -- "app address /" --> web["Web UI"]
  ing -- "app address /api" --> api["API (Rust)"]
  ing -- "identity address" --> kc["Keycloak"]
  api -. "signing keys" .-> kc
  kc --> pg[("PostgreSQL")]
```

## Install

```bash
helm upgrade --install catalyx charts/catalyx -n ai-platfom-poc \
  --set hosts.app=<app address> \
  --set hosts.identity=<identity address> \
  --set imageRegistry=<registry> \
  --wait --timeout 15m
helm test catalyx -n ai-platfom-poc
```

The namespace `ai-platfom-poc` is spelled this way on purpose. Before the first install the cluster needs an
ingress controller with a certificate and a default StorageClass; the full guide is
[docs/install.md](docs/install.md). On the dev laptop, `make up` does everything.

## Documentation

| Page | Read it to |
| --- | --- |
| [Overview](docs/overview.md) | Know what Catalyx Core is, what it does today and what comes next |
| [Architecture](docs/architecture.md) | Understand the design: components, request flow, security model, Kubernetes objects |
| [Install](docs/install.md) | Install, check, upgrade or remove it on K3s, Kubernetes or OpenShift |
| [OpenShift](docs/openshift.md) | Install on OpenShift step by step |
| [Access](docs/access.md) | Grant permissions, make admins, add a new role |
| [Operations](docs/operations.md) | Change passwords, back up and restore, use a company database, collect metrics |
| [Development](docs/development.md) | Build, run and test it; find your way around the repository; web UI rules |
| [Decisions](docs/decisions.md) | Know why things are built the way they are |
| [Versions](docs/versions.md) | See the exact version of every component |

Working on the repository with Claude Code: [CLAUDE.md](CLAUDE.md).
