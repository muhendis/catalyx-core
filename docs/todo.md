# Open work

What is built but not yet on the cluster, the decisions it waits for, and what comes after. Updated
2026-12-17. Tick an item off by deleting it; a finished one belongs in [overview.md](overview.md).

## On the OpenShift test cluster

Run by the cluster admin, in this order ([openshift.md](openshift.md), [observability.md](observability.md)):

- [ ] `git pull`, then `scripts/build-openshift.sh`: the API and web images at the current commit (logs D58,
      workspaces D57). The chart still pins `catalyx-api/web:cf16fbfa52b9`; commit the new tag in
      `charts/catalyx/values.yaml` afterwards.
- [ ] Catalyx upgrade with `--set hosts.grafana=grafana-ai-platform-poc.$APPS` (Keycloak client `grafana`);
      `helm test catalyx`.
- [ ] Install `charts/catalyx-observability` (namespace `ai-platform-poc-observability`); `helm test observability`.
- [ ] First look in Grafana: sign-in as a `catalyx-admins` member, the three dashboards have data, no
      target down (the kubelets, node-exporter on the real nodes and the annotated pods were only tested
      locally).
- [ ] Logs: grant a role in Keycloak's console and find its line in Grafana (`org.keycloak.events`,
      `CLIENT_ROLE_MAPPING`, the role's name); *BackupNotDone* is not firing after the next night.
- [ ] SIEM: once its address is known, `fluentBit.siem.host` (and `caSecret` for a company CA); check that
      the SIEM shows `catalyx::audit` lines.
- [ ] Workspaces (D57): `scripts/install-kubeflow.sh plan`, then `apply` (their rights and admission
      policies), Catalyx upgrade with `--set workspaces.enabled=true`, then `tests/acceptance/workspaces.sh`.
- [ ] After the workspaces acceptance passes: `workspaces.enabled` moves into `values.yaml`.

## Decisions waiting for the owner

| Question | Recommendation |
| --- | --- |
| SIEM product, address, its CA | The form is decided (syslog RFC 5424 over TLS, D60); only the address and CA are needed |
| Alertmanager and where alerts go (e-mail, Teams, ...) | Yes, e-mail first; the 9 alert rules exist and are only shown in Grafana today |
| GPU metrics | Read the GPU operator's own DCGM exporter if the cluster has one; a second exporter conflicts with it |
| Retention and disk | Metrics 15 days / 50Gi, logs 30 days / 50Gi to start; the PVC sizes are fixed at the first install |
| Workspaces plan sizes | The defaults in the console; four eyes stays off for the POC |

## Code that comes next

- Alertmanager in the observability chart (after the decision above).
- GPU, LiteLLM and model (vLLM, KServe) metrics on the dashboards.
- Loki on object storage (S3) with more than one replica, when the log volume needs it.
- The API's own request metrics in Prometheus (today they come from its log lines through Loki).
- Only if the security team asks (D61): the Kubernetes API audit for our namespaces, LiteLLM's usage per
  request in the log, Kubernetes events, PostgreSQL connections and slow queries, who searched in Grafana.
- The larger items in [overview.md](overview.md#what-comes-next): deploy by chat, app deployment, model
  hosting from Catalyx, a permissions screen, one shared image registry.
