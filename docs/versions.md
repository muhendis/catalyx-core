# Pinned versions

Latest stable on 2026-12-14. Infrastructure pins live in `scripts/infra-k3s.sh`; image tags in `charts/catalyx/values.yaml`.

| Component | Version | Where |
|---|---|---|
| K3s (laptop) | v1.35.11+k3s1 | installed |
| Traefik (official chart, K3s ingress controller) | chart 43.3.0, Traefik v3.8.2 | `scripts/infra-k3s.sh` |
| Keycloak | 26.8.2 (`quay.io/keycloak/keycloak`) | `values.yaml` `keycloak.image` |
| PostgreSQL | 17.12 (`docker.io/library/postgres`) | `values.yaml` `postgres.image` (and `charts/catalyx-litellm`) |
| LiteLLM | v1.113.5 (`ghcr.io/berriai/litellm`, latest on 2026-12-16) | `charts/catalyx-litellm/values.yaml` `litellm.image` |
| Envoy (API gateway) | 1.40.2 (`docker.io/envoyproxy/envoy:distroless-v1.40.2`, latest stable on 2026-12-15) | `values.yaml` `gateway.image` |
| Rust toolchain | 1.100 (`rust:1-slim-trixie`) | `api/Dockerfile` |
| API runtime | `gcr.io/distroless/cc-debian13:nonroot` | `api/Dockerfile` |
| axum / jsonwebtoken / reqwest | 0.8 / 12 / 0.13 | `api/Cargo.toml` (exact in `Cargo.lock`) |
| sqlx / chrono | 0.8 / 0.4 | `api/Cargo.toml`: the workspaces' database `catalyx` (D57) |
| tracing-subscriber (json) / uuid | 0.3 / 1 | `api/Cargo.toml`: JSON log lines and request ids (D58) |
| Node (build) | 22 | `web/Dockerfile` |
| Web runtime | `nginxinc/nginx-unprivileged:1-alpine` | `web/Dockerfile` |
| React / Vite / TypeScript / oidc-client-ts | 19.3 / 8.4 / 7.0 / 3.5 | `web/package.json` |
| Inter font (`@fontsource-variable/inter`, OFL) | 5.3.0 | `web/package.json` |
| Playwright | 1.66.0 | `tests/e2e/package.json` |
| Helm (laptop) | v4.3.3 | installed |
| Kubeflow (manifests) | v1.10.2 (Pipelines 2.5.0, notebooks and dashboard v1.10.0) | `scripts/install-kubeflow.sh` `UPSTREAM_REF` |
| Prometheus | v3.17.0 (`quay.io/prometheus/prometheus`) | `charts/catalyx-observability/values.yaml` `prometheus.image` (D59) |
| Loki | 3.7.11 (`docker.io/grafana/loki`) | `charts/catalyx-observability` `loki.image` |
| Fluent Bit | 5.2.2 (`docker.io/fluent/fluent-bit`) | `charts/catalyx-observability` `fluentBit.image` |
| Grafana | 13.4.0 (`docker.io/grafana/grafana`) | `charts/catalyx-observability` `grafana.image` |
| Alertmanager | v0.35.1 (`quay.io/prometheus/alertmanager`) | `charts/catalyx-observability` `alertmanager.image` (D63) |
| kube-state-metrics | v2.21.0 (`registry.k8s.io/kube-state-metrics/kube-state-metrics`) | `charts/catalyx-observability` `kubeStateMetrics.image` |
| node-exporter | v1.13.1 (`quay.io/prometheus/node-exporter`) | `charts/catalyx-observability` `nodeExporter.image` |
| oauth2-proxy (Kubeflow sign-in) | v7.7.1 (`quay.io/oauth2-proxy/oauth2-proxy`) | Kubeflow's manifests |
| SeaweedFS (Pipelines' artifact store) | 3.85 (`chrislusf/seaweedfs`) | Kubeflow's `experimental/seaweedfs` (D55) |
| KServe | 0.15.0 (`kserve/kserve-controller`), models page v0.14.0 (`ghcr.io/kserve/models-web-app`) | Kubeflow's manifests (D56) |
| KServe scikit-learn server (example model) | v0.15.0 (`docker.io/kserve/sklearnserver`), the image of KServe's `kserve-sklearnserver` runtime | `platform/kubeflow/examples/sklearn-iris.yaml` |
