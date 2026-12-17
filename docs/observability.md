# Observability: metrics, logs and dashboards

The Catalyx AI platform brings its own monitoring (D59): **Prometheus** keeps the metrics, **Fluent Bit**
collects the logs and can forward them to the company's SIEM, **Loki** keeps the logs, and **Grafana** shows
both, with sign-in through the Catalyx Keycloak. One Helm chart, `addons/observability/chart`, in its own
namespace `ai-platform-poc-observability`.

It uses nothing the cluster may or may not have (no operators, no CRDs, not OpenShift's monitoring or
logging) and changes none of it, so it installs the same on OpenShift and on any Kubernetes and cannot clash
with what is there. Status: built 2026-12-17 and tested in containers (below); not yet installed on a cluster.

## What gets installed

| Part | Kind | What it does |
| --- | --- | --- |
| `catalyx-prometheus` | StatefulSet, PVC 50Gi | Scrapes every 30 s, keeps 15 days (at most 45GB). Alert rules (below). No address: Grafana reads it |
| `catalyx-alertmanager` | StatefulSet, PVC 1Gi | Sends the alerts by e-mail and to a Teams channel, when set (below); keeps silences. No address: Grafana shows it |
| `catalyx-loki` | StatefulSet, PVC 50Gi | All of Loki in one process, one tenant, logs on the PVC, kept 30 days (the compactor deletes older ones). No address |
| `catalyx-fluent-bit` | DaemonSet (every node) | Reads the containers' log files of the watched namespaces, adds the pod's namespace, name, container and labels, turns JSON lines into fields, sends them to Loki and, when set, to the SIEM (syslog over TLS) |
| `catalyx-grafana` | Deployment | Dashboards and data sources from Git; sign-in with Keycloak. Address `hosts.grafana` (Ingress) |
| `catalyx-kube-state-metrics` | Deployment | The state of pods, deployments, volumes, jobs, nodes ... |
| `catalyx-node-exporter` | DaemonSet (every node) | The node's CPU, memory, disks and network, on port 9110 of the node |

What is watched follows the namespace the chart is installed in, `<ns>-observability` (D69): `<ns>` and every
namespace that starts with `<ns>-` (Catalyx, LiteLLM, this chart, the models, every workspace), `kubeflow` and
`oauth2-proxy`. The chart refuses a namespace that does not end in `-observability`. Other namespaces of the cluster are
neither scraped nor collected. Istio's proxy logs are left out (`logs.excludePaths`).

| Metrics | From |
| --- | --- |
| Containers' CPU, memory, network, OOM kills | The kubelets (`/metrics/cadvisor`) |
| How full each volume is (Postgres, homes, team volumes, Loki, Prometheus) | The kubelets (`kubelet_volume_stats_*`) |
| Pods, restarts, deployments, jobs, PVCs | kube-state-metrics |
| Nodes | node-exporter |
| The API and hello (requests by route and status, durations, D62), Keycloak, the API gateway (Envoy), the workspaces reconciler, Loki, Grafana, Fluent Bit, Prometheus, Istio's proxies in Kubeflow | Pods with the annotations `prometheus.io/scrape`, `port`, `path` (core/chart sets them). In the Catalyx namespace only our own pods (`app.kubernetes.io/part-of: catalyx`, D70), not other teams' pods that share it; Istio's proxies on port 15020, which `catalyx-metrics-from-prometheus` opens to Prometheus in `kubeflow`, the models' namespace and team workspaces |

| Logs | Fields |
| --- | --- |
| Every container of the watched namespaces | Loki labels `namespace`, `app` (the pod label `app.kubernetes.io/name`), `container`, `job`; `pod` and `node` as structured metadata; JSON lines (all of Catalyx, D58) as fields (LogQL `json`) |

## Install on OpenShift

A cluster admin installs it: it reads pods and nodes cluster-wide (ClusterRoles `catalyx-prometheus`,
`catalyx-fluent-bit`, `catalyx-kube-state-metrics`) and, on OpenShift, its two node readers use the
`privileged` SCC (RoleBindings in its namespace; see Security).

```bash
export KUBECONFIG=~/.kube/config
export CATALYX_NAMESPACE=ai-platform-poc   # Catalyx's namespace; this chart goes into $CATALYX_NAMESPACE-observability (D69)
APPS=$(oc get ingresses.config cluster -o jsonpath='{.spec.domain}')
```

1. Catalyx keeps the Keycloak client `grafana`: run the Catalyx install command again with
   `--set hosts.grafana=grafana-ai-platform-poc.$APPS` ([openshift.md](openshift.md)).
2. Install:

   ```bash
   helm upgrade --install observability addons/observability/chart -n $CATALYX_NAMESPACE-observability \
     --create-namespace --set hosts.grafana=grafana-ai-platform-poc.$APPS \
     --set hosts.identity=id-ai-platform-poc.$APPS --wait --timeout 10m
   ```

3. Check: `helm test observability -n ai-platform-poc-observability --logs`. It checks that Prometheus,
   Alertmanager, Loki and Grafana are ready, that Prometheus sends alerts to Alertmanager and scrapes kube-state-metrics, the kubelets and the annotated pods,
   and that Loki has logs from the Catalyx namespaces.
4. Open `https://grafana-ai-platform-poc.$APPS`, *Sign in with Catalyx*. Only members of `catalyx-admins`
   get in (as Grafana admins); everyone else is refused. To let a group only look, name it in
   `keycloak.viewerGroup` (Grafana viewers; the group has to exist in the `catalyx` realm). Break-glass:
   user `admin`, password `grafana-admin-password` in Secret `catalyx-observability-secrets`.

The passwords (`grafana-admin-password`, `sso-client-secret`) are static defaults in values.yaml for the POC,
like core/chart; production names its own Secret in `passwords.existingSecret`. `sso-client-secret` must
equal core/chart `passwords.grafanaClient`.

## Use it

Dashboards (folder *Catalyx*; they come from `addons/observability/chart/files/dashboards`, a change made in
Grafana is not kept):

| Dashboard | Shows |
| --- | --- |
| Catalyx platform | API requests by status and the slowest routes (Prometheus), refusals by reason (logs), sign-ins (Keycloak events, failures included), the gateway per service, workspaces by state and awaiting deletion, the reconciler, targets that cannot be scraped, the audit trail |
| Catalyx resources | Per namespace: CPU, memory, restarts, volumes' fill, pods not running; the nodes' CPU, memory and disks |
| Catalyx logs | Every line of a namespace and app, with a text box: paste the *reference* from an error message (the request id, D58) to find that request |

In *Explore*, LogQL for example:

```text
{namespace="ai-platform-poc", app="catalyx-api"} | json | target="catalyx::http" | status >= 500
{namespace="ai-platform-poc"} | json | target="catalyx::audit"
{namespace="ai-platform-poc", app="catalyx-keycloak"} |= "LOGIN_ERROR"
{namespace=~"ai-platform-poc-u-.+"}                     # every personal workspace
```

Alerts (Grafana *Alerting*, from Prometheus): the API answering more than 5% server errors (and more than
3 in 5 minutes) for 10 minutes, a target down for 10 minutes, a container restarting, a pod not
running, a volume or a node's disk over 90%, a node short of memory, the workspaces reconciler stalled or a
workspace failing, Fluent Bit unable to deliver (to Loki or the SIEM), Alertmanager unable to send (e-mail or Teams), a nightly PostgreSQL backup (Catalyx's or
LiteLLM's) not done (a run failed, never succeeded, or did not start; any schedule). Alertmanager sends them on (D63), grouped by alert and namespace, again every 4 hours while they
fire, and once more when they are resolved:

```bash
# e-mail through the company's mail relay
helm upgrade observability addons/observability/chart -n ai-platform-poc-observability --reuse-values \
  --set alertmanager.email.to=ai-platform-ops@example.com --set alertmanager.email.from=catalyx-alerts@example.com \
  --set alertmanager.email.smarthost=smtp.example.com:587
# add --set alertmanager.email.username=<user> --set passwords.smtpPassword=<password> if the relay wants a sign-in

# a Teams channel: its Workflows webhook ("Post to a channel when a webhook request is received")
helm upgrade observability addons/observability/chart -n ai-platform-poc-observability --reuse-values \
  --set alertmanager.teams.enabled=true --set passwords.teamsWebhookUrl='https://...'
```

With neither, nothing is sent and the alerts are only shown. To quiet an alert during planned work:
Grafana → Alerting → Silences, data source *Alertmanager*. In production put `smtp-password` and
`teams-webhook-url` in the Secret named by `passwords.existingSecret` instead.

## Send logs to the SIEM

The chart sends every collected line to the company's SIEM as **syslog (RFC 5424) over TLS** (RFC 5425,
port 6514), the one form every SIEM receives (QRadar, Splunk, ArcSight, Microsoft Sentinel, Elastic, Wazuh,
...) (D60). Off until a host is set:

```bash
helm upgrade observability addons/observability/chart -n ai-platform-poc-observability --reuse-values \
  --set fluentBit.siem.host=siem.example.com
```

If the SIEM's certificate comes from a company CA, put that CA in a Secret first and name it:

```bash
oc create secret generic catalyx-siem-ca -n ai-platform-poc-observability --from-file=ca.crt=company-ca.pem
helm upgrade observability addons/observability/chart -n ai-platform-poc-observability --reuse-values \
  --set fluentBit.siem.host=siem.example.com --set fluentBit.siem.caSecret=catalyx-siem-ca
```

What the SIEM receives, one message per line, for example:

```text
<14>1 2026-12-17T18:26:14.000000Z worker-1 api ai-platform-poc/catalyx-api-7d9f-abcde catalyx::audit - {"level":"INFO","message":"workspace change","actor":"admin1","action":"deletion.approve",...}
<12>1 2026-12-17T18:26:14.000000Z worker-1 keycloak ai-platform-poc/catalyx-keycloak-0 org.keycloak.events - {"level":"WARN","loggerName":"org.keycloak.events","message":"type=\"LOGIN_ERROR\", ..."}
```

| Syslog field | Holds |
| --- | --- |
| PRI | Facility user; severity from the line's `level`: error 3, warn 4, info 6, debug and trace 7 (6 when it has none) |
| TIMESTAMP | When the container wrote the line |
| HOSTNAME | The node |
| APP-NAME | The container (`api`, `keycloak`, `envoy`, `nginx`, ...) |
| PROCID | `<namespace>/<pod>` |
| MSGID | The line's `target` or `loggerName`: `catalyx::audit` (changes people make), `catalyx::http` (API requests), `envoy.access` (gateway), `nginx.access` (web), `org.keycloak.events` (sign-ins), `-` for others |
| MSG | The line exactly as the app wrote it: JSON for every Catalyx component (D58), text for a few (PostgreSQL) |

For security use cases, filter in the SIEM on MSGID; every line is sent, so nothing is lost if the
interest changes. Settings in `fluentBit.siem`: `port`, `mode` (`tls`, or `tcp` / `udp` in clear text inside
a trusted network only), `tlsVerify` (on), `maxSize` (8192 bytes: a longer line is cut), `bufferSize` (1G
per node kept while the SIEM cannot be reached; beyond that the oldest lines go). A SIEM that is down raises
the alert *LogsNotDelivered* for output `siem`.

Another product's own protocol (Splunk HEC, Kafka, HTTP): add it as a Fluent Bit output in
`fluentBit.extraOutputs` ([outputs](https://docs.fluentbit.io/manual/pipeline/outputs)), with
`match: "kube.*"`; it gets what Loki gets (the line's fields and the pod's metadata).

## Security

- **Two privileged pods.** The containers' log files are root's and, on OpenShift, SELinux-labelled for the
  node; Fluent Bit reads them as root in a privileged container, read-only (`/var/log`), and keeps its read
  positions and a buffer in `/var/lib/catalyx-fluent-bit` on the node. node-exporter uses the node's network
  and processes and reads its file systems, as `nobody`, unprivileged, with SELinux type `spc_t`. Both use
  OpenShift's `privileged` SCC; nothing else in the chart does (static checks hold that).
- **Least rights.** Prometheus: list pods and nodes, read the kubelets' metrics. Fluent Bit: read pods and
  namespaces. kube-state-metrics: list the kinds it reports. No secrets, no logs through the API, no node
  proxy (`addons/observability/tests/pipeline.sh` checks each).
- **Logs and metrics stay inside.** Loki, Prometheus, Alertmanager and kube-state-metrics have no address
  and answer this namespace only (NetworkPolicies `catalyx-default-deny`, `catalyx-same-namespace`, D65). Grafana is the only way in, and only for `catalyx-admins`.
- **Nothing from the internet.** Grafana installs no plugins and checks no updates; Loki sends no usage reports.
- Logs hold personal data (usernames, client addresses): the retention (30 days) is in values, access is the
  admin group.

## Operations

| Task | How |
| --- | --- |
| Retention | `prometheus.retention` / `retentionSize`, `loki.retention`; `helm upgrade` |
| Disk | The PVC sizes are set at the first install (StatefulSet `volumeClaimTemplates` cannot change). To grow one: expand the PVC itself if the StorageClass allows it (`oc patch pvc data-catalyx-loki-0 ...`) |
| More namespaces | Name them `<ns>-<something>`: they are watched from their first pod |
| Levels | Grafana, Loki and Prometheus log JSON at info; Fluent Bit at info |
| Remove | `helm uninstall observability -n ai-platform-poc-observability`. The PVCs (`data-catalyx-prometheus-0`, `data-catalyx-loki-0`, `data-catalyx-alertmanager-0`) and `/var/lib/catalyx-fluent-bit` on the nodes stay; delete them by hand to drop the data |

## How it was tested

`addons/observability/tests/pipeline.sh` (run by `static-checks.sh`), without a cluster: a Kubernetes 1.31 API server,
Loki, Fluent Bit and Grafana in local containers, with the chart's rendered objects and configs. Kubernetes
accepts all 33 objects; each account has the rights it needs and no more (15 checks); Grafana starts as an
arbitrary UID with a read-only root file system and provisions both data sources and the three dashboards;
Fluent Bit reads log files in the kubelet's format with only its own ServiceAccount, sends the 7 Catalyx lines
with their app, container and pod, and leaves out another namespace and Istio's proxies; JSON lines become
fields; a request id is found; every Loki panel of the dashboards returns data through Grafana; a SIEM
receiver over TLS (certificate from a test company CA) gets the same 7 lines as RFC 5424 syslog with the
right header and the line as written, and nothing of the other namespace or Istio; Alertmanager, as an
arbitrary UID, e-mails an alert through a test relay that wants a sign-in (Mailpit) and posts it to a test
Teams webhook, the password and webhook read from its Secret files (19 checks in all). Its configuration
passes `amtool check-config` with no receiver and with both. The alert rules are
unit-tested with `promtool test rules` (`addons/observability/tests/rules-test.yaml`: the backup alert fires
for a failed, never successful or missed run, in either namespace, not for a good or suspended one; the API alert for many
server errors, not for a few or at a quiet hour; the delivery alert for sending that keeps failing, not for
one failure), and every Prometheus query of the dashboards is parsed
by promtool. Prometheus's
configuration and rules pass `promtool`, Loki's `-verify-config`, Fluent Bit's `--dry-run`. Not tested here:
scraping real kubelets and pods, node-exporter on a node, the Keycloak sign-in: `helm test` and a first look
on the cluster do that.

## Not yet

- Paging by phone (on-call tools such as PagerDuty or Opsgenie): Alertmanager has receivers for them.
- GPU metrics (NVIDIA DCGM exporter), LiteLLM's and the models' (vLLM) metrics on the dashboards.
- Loki on object storage (S3) and in several replicas, for more volume and no single disk.
