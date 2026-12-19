# Pinned versions

Latest stable on 2026-12-14. Image tags are in each chart's `values.yaml`.

| Component | Version | Where |
|---|---|---|
| OpenShift (test cluster) | 4.18 (Kubernetes 1.31), never upgraded | the cluster |
| K3s (tests in containers only) | v1.31.4-k3s1 (`docker.io/rancher/k3s`) | `tests/network-policies.sh`, `addons/kubeflow/tests/uninstall.sh` |
| Keycloak | 26.8.2 (`quay.io/keycloak/keycloak`) | `values.yaml` `keycloak.image` |
| PostgreSQL | 17.12 (`docker.io/library/postgres`) | `values.yaml` `postgres.image` (and `addons/litellm/chart`) |
| LiteLLM | v1.113.5 (`ghcr.io/berriai/litellm`, latest on 2026-12-16) | `addons/litellm/chart/values.yaml` `litellm.image` |
| Envoy (API gateway) | 1.40.2 (`docker.io/envoyproxy/envoy:distroless-v1.40.2`, latest stable on 2026-12-15) | `values.yaml` `gateway.image` |
| Rust toolchain | 1.100 (`rust:1-slim-trixie`) | `core/api/Dockerfile` |
| API runtime | `gcr.io/distroless/cc-debian13:nonroot` | `core/api/Dockerfile` |
| axum / jsonwebtoken / reqwest | 0.8 / 12 / 0.13 | `core/api/Cargo.toml` (exact in `Cargo.lock`) |
| sqlx / chrono | 0.8 / 0.4 | `core/api/Cargo.toml`: the workspaces' database `catalyx` (D57) |
| tracing-subscriber (json) / uuid | 0.3 / 1 | `core/api/Cargo.toml`: JSON log lines and request ids (D58) |
| Node (build) | 22 | `core/web/Dockerfile` |
| Web runtime | `nginxinc/nginx-unprivileged:1-alpine` | `core/web/Dockerfile` |
| React / Vite / TypeScript / oidc-client-ts | 19.3 / 8.4 / 7.0 / 3.5 | `core/web/package.json` |
| Inter font (`@fontsource-variable/inter`, OFL) | 5.3.0 | `core/web/package.json` |
| Icons: Lucide (`lucide-react`, ISC) | 1.94.0 | `core/web/package.json` |
| Product logos: paths copied from `simple-icons` (CC0) | 16.41.0 | `core/web/src/logos.tsx` |
| Playwright | 1.66.0 | `core/tests/e2e/package.json` |
| Helm (the machine that installs) | v4.3.3 | installed |
| Kubeflow (manifests) | v1.10.2 (Pipelines 2.5.0, notebooks and dashboard v1.10.0) | `addons/kubeflow/install.sh` `UPSTREAM_REF` |
| Prometheus | v3.17.0 (`quay.io/prometheus/prometheus`) | `addons/observability/chart/values.yaml` `prometheus.image` (D59) |
| Loki | 3.7.11 (`docker.io/grafana/loki`) | `addons/observability/chart` `loki.image` |
| Fluent Bit | 5.2.2 (`docker.io/fluent/fluent-bit`) | `addons/observability/chart` `fluentBit.image` |
| Grafana | 13.4.0 (`docker.io/grafana/grafana`) | `addons/observability/chart` `grafana.image` |
| Alertmanager | v0.35.1 (`quay.io/prometheus/alertmanager`) | `addons/observability/chart` `alertmanager.image` (D63) |
| kube-state-metrics | v2.21.0 (`registry.k8s.io/kube-state-metrics/kube-state-metrics`) | `addons/observability/chart` `kubeStateMetrics.image` |
| node-exporter | v1.13.1 (`quay.io/prometheus/node-exporter`) | `addons/observability/chart` `nodeExporter.image` |
| KEDA: Red Hat's Custom Metrics Autoscaler | the `stable` channel's current version on the day of `install.sh apply` (`startingCSV`, shown by `plan`); upgrades only by approving an install plan | `addons/keda/install.sh` (D89) |
| oauth2-proxy (Kubeflow sign-in) | v7.7.1 (`quay.io/oauth2-proxy/oauth2-proxy`) | Kubeflow's manifests |
| SeaweedFS (Pipelines' artifact store) | 3.85 (`chrislusf/seaweedfs`) | Kubeflow's `experimental/seaweedfs` (D55) |
| KServe | 0.15.0 (`kserve/kserve-controller`), models page v0.14.0 (`ghcr.io/kserve/models-web-app`) | Kubeflow's manifests (D56) |
| KServe scikit-learn server (example model) | v0.15.0 (`docker.io/kserve/sklearnserver`), the image of KServe's `kserve-sklearnserver` runtime | `addons/kubeflow/examples/sklearn-iris.yaml` |
