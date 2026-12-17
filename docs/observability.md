# Observability: metrics, logs and dashboards

The Catalyx AI platform brings its own monitoring (D59): **Prometheus** keeps the metrics, **Fluent Bit**
collects the logs and can forward them to the company's SIEM, **Loki** keeps the logs, and **Grafana** shows
both, with sign-in through the Catalyx Keycloak. One Helm chart, `charts/catalyx-observability`, in its own
namespace `ai-platform-poc-observability`.

It uses nothing the cluster may or may not have (no operators, no CRDs, not OpenShift's monitoring or
logging) and changes none of it, so it installs the same on OpenShift and on any Kubernetes and cannot clash
with what is there. Status: built 2026-12-17 and tested in containers (below); not yet installed on a cluster.

## What gets installed

| Part | Kind | What it does |
| --- | --- | --- |
| `catalyx-prometheus` | StatefulSet, PVC 50Gi | Scrapes every 30 s, keeps 15 days (at most 45GB). Alert rules (below). No address: Grafana reads it |
| `catalyx-loki` | StatefulSet, PVC 50Gi | All of Loki in one process, one tenant, logs on the PVC, kept 30 days (the compactor deletes older ones). No address |
| `catalyx-fluent-bit` | DaemonSet (every node) | Reads the containers' log files of the watched namespaces, adds the pod's namespace, name, container and labels, turns JSON lines into fields, sends them to Loki and to the SIEM outputs |
| `catalyx-grafana` | Deployment | Dashboards and data sources from Git; sign-in with Keycloak. Address `hosts.grafana` (Ingress) |
| `catalyx-kube-state-metrics` | Deployment | The state of pods, deployments, volumes, jobs, nodes ... |
| `catalyx-node-exporter` | DaemonSet (every node) | The node's CPU, memory, disks and network, on port 9110 of the node |

What is watched: the namespaces matching `namespaces` in values (`ai-platform-poc(-.+)?|kubeflow|oauth2-proxy`:
Catalyx, LiteLLM, this chart, every workspace, Kubeflow and its sign-in). Other namespaces of the cluster are
neither scraped nor collected. Istio's proxy logs are left out (`logs.excludePaths`).

| Metrics | From |
| --- | --- |
| Containers' CPU, memory, network, OOM kills | The kubelets (`/metrics/cadvisor`) |
| How full each volume is (Postgres, homes, team volumes, Loki, Prometheus) | The kubelets (`kubelet_volume_stats_*`) |
| Pods, restarts, deployments, jobs, PVCs | kube-state-metrics |
| Nodes | node-exporter |
| Keycloak, the API gateway (Envoy), the workspaces reconciler, Loki, Grafana, Fluent Bit, Prometheus, Istio's proxies in Kubeflow | Pods with the annotations `prometheus.io/scrape`, `port`, `path` (charts/catalyx sets them) |

| Logs | Fields |
| --- | --- |
| Every container of the watched namespaces | Loki labels `namespace`, `app` (the pod label `app.kubernetes.io/name`), `container`, `job`; `pod` and `node` as structured metadata; JSON lines (all of Catalyx, D58) as fields (LogQL `json`) |

## Install on OpenShift

A cluster admin installs it: it reads pods and nodes cluster-wide (ClusterRoles `catalyx-prometheus`,
`catalyx-fluent-bit`, `catalyx-kube-state-metrics`) and, on OpenShift, its two node readers use the
`privileged` SCC (RoleBindings in its namespace; see Security).

```bash
export KUBECONFIG=~/.kube/config
APPS=$(oc get ingresses.config cluster -o jsonpath='{.spec.domain}')
```

1. Catalyx keeps the Keycloak client `grafana`: run the Catalyx install command again with
   `--set hosts.grafana=grafana-ai-platform-poc.$APPS` ([openshift.md](openshift.md)).
2. Install:

   ```bash
   helm upgrade --install observability charts/catalyx-observability -n ai-platform-poc-observability \
     --create-namespace --set hosts.grafana=grafana-ai-platform-poc.$APPS \
     --set hosts.identity=id-ai-platform-poc.$APPS --wait --timeout 10m
   ```

3. Check: `helm test observability -n ai-platform-poc-observability --logs`. It checks that Prometheus, Loki
   and Grafana are ready, that Prometheus scrapes kube-state-metrics, the kubelets and the annotated pods,
   and that Loki has logs from the Catalyx namespaces.
4. Open `https://grafana-ai-platform-poc.$APPS`, *Sign in with Catalyx*. Only members of `catalyx-admins`
   get in (as Grafana admins); everyone else is refused. To let a group only look, name it in
   `keycloak.viewerGroup` (Grafana viewers; the group has to exist in the `catalyx` realm). Break-glass:
   user `admin`, password `grafana-admin-password` in Secret `catalyx-observability-secrets`.

The passwords (`grafana-admin-password`, `sso-client-secret`) are static defaults in values.yaml for the POC,
like charts/catalyx; production names its own Secret in `passwords.existingSecret`. `sso-client-secret` must
equal charts/catalyx `passwords.grafanaClient`.

## Use it

Dashboards (folder *Catalyx*; they come from `charts/catalyx-observability/files/dashboards`, a change made in
Grafana is not kept):

| Dashboard | Shows |
| --- | --- |
| Catalyx platform | API requests by status, refusals and server errors, the slowest routes, sign-ins (Keycloak events, failures included), the gateway per service, workspaces by state and awaiting deletion, the reconciler, targets that cannot be scraped, the audit trail |
| Catalyx resources | Per namespace: CPU, memory, restarts, volumes' fill, pods not running; the nodes' CPU, memory and disks |
| Catalyx logs | Every line of a namespace and app, with a text box: paste the *reference* from an error message (the request id, D58) to find that request |

In *Explore*, LogQL for example:

```text
{namespace="ai-platform-poc", app="catalyx-api"} | json | target="catalyx::http" | status >= 500
{namespace="ai-platform-poc"} | json | target="catalyx::audit"
{namespace="ai-platform-poc", app="catalyx-keycloak"} |= "LOGIN_ERROR"
{namespace=~"ai-platform-poc-u-.+"}                     # every personal workspace
```

Alerts (Grafana *Alerting*, from Prometheus): a target down for 10 minutes, a container restarting, a pod not
running, a volume or a node's disk over 90%, a node short of memory, the workspaces reconciler stalled or a
workspace failing, Fluent Bit unable to deliver. There is no Alertmanager yet: nobody is paged.

## Send logs to the SIEM

Add the company's SIEM as Fluent Bit outputs in `fluentBit.siemOutputs`
([outputs](https://docs.fluentbit.io/manual/pipeline/outputs): syslog over TLS, Splunk HEC, HTTP, Kafka, ...).
Each gets every collected line with its pod's namespace, name and labels. For example, syslog over TLS:

```yaml
fluentBit:
  siemOutputs:
    - name: syslog
      match: "kube.*"
      host: siem.example.com
      port: 6514
      mode: tls
      syslog_format: rfc5424
      syslog_message_key: log
```

Only security-relevant lines: add a Fluent Bit `grep` filter in front, or filter in the SIEM on
`target = catalyx::audit`, `catalyx::http`, `loggerName = org.keycloak.events` and the gateway's access log
(`target = envoy.access`).

## Security

- **Two privileged pods.** The containers' log files are root's and, on OpenShift, SELinux-labelled for the
  node; Fluent Bit reads them as root in a privileged container, read-only (`/var/log`), and keeps its read
  positions and a buffer in `/var/lib/catalyx-fluent-bit` on the node. node-exporter uses the node's network
  and processes and reads its file systems, as `nobody`, unprivileged, with SELinux type `spc_t`. Both use
  OpenShift's `privileged` SCC; nothing else in the chart does (static checks hold that).
- **Least rights.** Prometheus: list pods and nodes, read the kubelets' metrics. Fluent Bit: read pods and
  namespaces. kube-state-metrics: list the kinds it reports. No secrets, no logs through the API, no node
  proxy (`tests/observability/pipeline.sh` checks each).
- **Logs and metrics stay inside.** Loki and Prometheus have no address and answer this namespace only
  (NetworkPolicies). Grafana is the only way in, and only for `catalyx-admins`.
- **Nothing from the internet.** Grafana installs no plugins and checks no updates; Loki sends no usage reports.
- Logs hold personal data (usernames, client addresses): the retention (30 days) is in values, access is the
  admin group.

## Operations

| Task | How |
| --- | --- |
| Retention | `prometheus.retention` / `retentionSize`, `loki.retention`; `helm upgrade` |
| Disk | The PVC sizes are set at the first install (StatefulSet `volumeClaimTemplates` cannot change). To grow one: expand the PVC itself if the StorageClass allows it (`oc patch pvc data-catalyx-loki-0 ...`) |
| More namespaces | `namespaces` (regular expression) and `logs.paths` (`/var/log/containers/*_<namespace>_*.log`) |
| Levels | Grafana, Loki and Prometheus log JSON at info; Fluent Bit at info |
| Remove | `helm uninstall observability -n ai-platform-poc-observability`. The PVCs (`data-catalyx-prometheus-0`, `data-catalyx-loki-0`) and `/var/lib/catalyx-fluent-bit` on the nodes stay; delete them by hand to drop the data |

## How it was tested

`tests/observability/pipeline.sh` (run by `static-checks.sh`), without a cluster: a Kubernetes 1.31 API server,
Loki, Fluent Bit and Grafana in local containers, with the chart's rendered objects and configs. Kubernetes
accepts all 33 objects; each account has the rights it needs and no more (15 checks); Grafana starts as an
arbitrary UID with a read-only root file system and provisions both data sources and the three dashboards;
Fluent Bit reads log files in the kubelet's format with only its own ServiceAccount, sends the 7 Catalyx lines
with their app, container and pod, and leaves out another namespace and Istio's proxies; JSON lines become
fields; a request id is found; every Loki panel of the dashboards returns data through Grafana. Prometheus's
configuration and rules pass `promtool`, Loki's `-verify-config`, Fluent Bit's `--dry-run`. Not tested here:
scraping real kubelets and pods, node-exporter on a node, the Keycloak sign-in: `helm test` and a first look
on the cluster do that.

## Not yet

- Alertmanager (paging, e-mail, Teams): the alerts are only shown.
- GPU metrics (NVIDIA DCGM exporter), LiteLLM's and the models' (vLLM) metrics on the dashboards.
- Loki on object storage (S3) and in several replicas, for more volume and no single disk.
- The API's own request metrics (today from its log lines, through Loki).
