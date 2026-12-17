# Catalyx Core

Catalyx Core is a chat-first web app for developers with an **admin console** for Catalyx admins. Users sign
in with **Keycloak**; a **Rust API** decides who may do what; an **API gateway** (Envoy) publishes services and
checks every call to them; **PostgreSQL** stores Keycloak's data. Developers make **access tokens** for their
programs and try every call in a **Playground**, starting with the sample app **hello** that comes with every
install.

It ships as **one Helm chart with one settings file** (`values.yaml`). The same chart and the same file
install on a laptop (K3s), on any Kubernetes cluster and on OpenShift. The only things you type per cluster
are its two web addresses and its image registry.

```mermaid
flowchart LR
  user([Browser]) -- HTTPS --> ing["Ingress"]
  ing -- "app address /" --> web["Web UI"]
  ing -- "app address /api" --> api["API (Rust)"]
  ing -- "app address /gateway" --> gw["API gateway (Envoy)"]
  gw --> svc["Published services, hello"]
  gw -. "routes, access tokens" .-> api
  ing -- "identity address" --> kc["Keycloak"]
  api -. "signing keys, clients" .-> kc
  kc --> pg[("PostgreSQL")]
```

## Install

```bash
helm upgrade --install catalyx core/chart -n ai-platform-poc \
  --set hosts.app=<app address> \
  --set hosts.identity=<identity address> \
  --set imageRegistry=<registry> \
  --wait --timeout 15m
helm test catalyx -n ai-platform-poc
```

The namespace is `ai-platform-poc`. Before the first install the cluster needs an
ingress controller with a certificate and a default StorageClass; the full guide is
[docs/install.md](docs/install.md). On the dev laptop, `make up` does everything.

## Repository

```text
core/          Catalyx Core: api/ (Rust), web/ (React), chart/ (Helm), scripts/, tests/
addons/        one folder per add-on, each in its own namespace: litellm/, observability/, kubeflow/
tests/         tests across namespaces (NetworkPolicy contracts)
dev/           the dev laptop (K3s) only
docs/          the documentation
```

The whole platform on OpenShift, in order: [docs/openshift.md](docs/openshift.md).

## Documentation

| Page | Read it to |
| --- | --- |
| [Overview](docs/overview.md) | Know what Catalyx Core is, what it does today and what comes next |
| [Architecture](docs/architecture.md) | Understand the design: components, request flow, security model, Kubernetes objects |
| [Diagrams](docs/diagrams.md) | See the parts and every flow as pictures |
| [Install](docs/install.md) | Install, check, upgrade or remove it on K3s, Kubernetes or OpenShift |
| [OpenShift](docs/openshift.md) | Install on OpenShift step by step |
| [Access](docs/access.md) | Grant permissions, make admins, add a new role |
| [API gateway](docs/gateway.md) | Publish a service, give and take access, make access tokens, use the Playground |
| [Operations](docs/operations.md) | Change passwords, back up and restore, use a company database, collect metrics |
| [Development](docs/development.md) | Build, run and test it; find your way around the repository; web UI rules |
| [Decisions](docs/decisions.md) | Know why things are built the way they are |
| [Versions](docs/versions.md) | See the exact version of every component |

Working on the repository with Claude Code: [CLAUDE.md](CLAUDE.md).
