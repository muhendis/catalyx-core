# Open work

What is built but not yet on the cluster, the decisions it waits for, and what comes after. Updated
2026-12-17. Tick an item off by deleting it; a finished one belongs in [overview.md](overview.md).

## On the OpenShift test cluster

Run by the cluster admin, in this order ([openshift.md](openshift.md), [observability.md](observability.md)):

- [ ] Before any script: `export CATALYX_NAMESPACE=ai-platform-poc` (D69: every script and test reads it, none
      has a default; [openshift.md](openshift.md#1-log-in)).
- [x] The router's CA in Secret `catalyx-ingress-tls` (2026-12-18; [openshift.md](openshift.md#3-the-routers-ca-once-per-namespace)):
      the tests and the Playground's `/ca.crt` trust the addresses with it.
- [ ] `git pull`, then `core/scripts/build-openshift.sh`: the API and web images at the current commit (logs D58,
      workspaces D57). The chart still pins `catalyx-api/web:cf16fbfa52b9`; commit the new tag in
      `core/chart/values.yaml` afterwards.
- [ ] Catalyx upgrade with `--set hosts.grafana=grafana-ai-platform-poc.$APPS` (Keycloak client `grafana`);
      `helm test catalyx`. It brings the default-deny NetworkPolicies (D65): afterwards sign in once to
      Catalyx, LiteLLM's `/ui` and Kubeflow (Keycloak still reachable from `ai-platform-poc-litellm`,
      `oauth2-proxy` and `istio-system`), and `oc -n ai-platform-poc get pods` shows every pod ready.
- [ ] LiteLLM upgrade (`addons/litellm/install.sh`, the same NetworkPolicies, and the new nightly backup:
      PostgreSQL restarts once to mount `/backup`); a model call still answers; run the backup once by hand
      and list it ([litellm.md](litellm.md#backup-and-restore)).
- [ ] Before the observability install: the cluster pulls its images from `quay.io`, `docker.io` and
      `registry.k8s.io` ([versions.md](versions.md)), or mirrors of them are set in its values.
- [ ] Install `addons/observability/chart` (namespace `ai-platform-poc-observability`); `helm test observability`
      (Prometheus, Alertmanager, Loki, Grafana ready; scrapes; logs arrive).
- [ ] Alerts: once the address or channel is known, set `alertmanager.email.*` or `alertmanager.teams`;
      a test alert (Grafana → Alerting) reaches it.
- [ ] First look in Grafana: sign-in as a `catalyx-admins` member, the three dashboards have data, no
      target down (the kubelets, node-exporter on the real nodes and the annotated pods were only tested
      locally).
- [ ] Logs: grant a role in Keycloak's console and find its line in Grafana (`org.keycloak.events`,
      `CLIENT_ROLE_MAPPING`, the role's name; if the name is missing, turn on *Include representation* in
      the live realm's Realm settings → Events → Admin events settings: the realm file does not update a
      running realm); *BackupNotDone* is not firing after the next night;
      the API's requests show on *Catalyx platform* (needs the new API image).
- [ ] SIEM: once its address is known, `fluentBit.siem.host` (and `caSecret` for a company CA); check that
      the SIEM shows `catalyx::audit` lines.
- [ ] Kubeflow: `addons/kubeflow/install.sh plan`, then `apply`: the model-serving namespace
      `ai-platform-poc-models` (D64), the workspaces' rights and admission policies (D57). Then move the
      models out of `ai-platform-poc-kubeflow`; `apply` then asks for its name to delete that profile
      ([kubeflow.md](kubeflow.md#move-from-ai-platform-poc-kubeflow-installs-before-d64)).
- [ ] Check both backups once with a restore into a scratch database ([operations.md](operations.md#backups-in-chart-postgres),
      [litellm.md](litellm.md#backup-and-restore)): Keycloak's users and LiteLLM's keys are counted there.
- [ ] Kubeflow removal, read-only: `addons/kubeflow/uninstall.sh plan` lists the profile, `kubeflow`,
      `oauth2-proxy`, the webhooks, the cluster-wide objects and our CRDs, and (with workspaces on) blocks
      on the workspaces' profiles and the reconciler. Run `apply` only to remove Kubeflow
      ([kubeflow.md](kubeflow.md#remove)).
- [ ] Once no cluster has `ai-platform-poc-kubeflow` any more: remove the migration step from
      `addons/kubeflow/install.sh` (marked "Migration from before D64") and the section in kubeflow.md.
- [ ] Workspaces (D57): Catalyx upgrade with `--set workspaces.enabled=true`, then `core/tests/acceptance/workspaces.sh`.
- [x] Notebooks on their own address (D73): runs on the test cluster (2026-12-18); *Open* goes to
      `https://notebooks-ai-platform-poc.<apps>/notebook/<ns>/<name>/`.
- [ ] After the workspaces acceptance passes: `workspaces.enabled` moves into `values.yaml`.
- [ ] Once all of the above runs: update the status in [overview.md](overview.md) (Monitoring, Workspaces,
      Logs: "built, not yet on a cluster" becomes what runs where).

- [ ] App and model hosting, step 1: run `core/scripts/hosting-preflight.sh` (read-only, cluster admin) and send the output ([hosting.md](hosting.md)).

- [ ] App hosting, step 3: after the images of this commit are built, `addons/kubeflow/install.sh apply` (adds `catalyx-hosting.yaml`), then `hosting.enabled: true` and a core upgrade; check `oc get ns -l catalyx.io/apps` ([hosting.md](hosting.md#turn-it-on)).
- [ ] App hosting, step 4.1: with hosting on, open **Apps**, deploy an app from a team's own image (pushed or `oc tag`ged into `<ns>-apps-<team>`), approve it in the gateway, call `/gateway/<app>/` with an access token; send screenshots of anything odd.
- [ ] Hosting, getting images in: today only a cluster admin can put an image into a team's registry project (`oc tag` or push); team members have no rights in `<ns>-apps-<team>`. Proposed (needs a decision row): CI builds, Catalyx runs. Per team a push-only account (image builder in its own apps namespace only), its credentials shown once in Apps for the team's GitLab CI, and Apps offers the tags it pushed. Not a build inside Catalyx: BuildConfig is OpenShift-only, and Kaniko/Buildah need root or extra rights.
- [ ] Hosting, hello as an app: give an app spec an optional start command (hello is a binary in the API image). Reaching Keycloak's keys is done: every app reaches Keycloak (D84).
- [ ] Hosting, Knative for apps and models (D83, D86: KServe's Serverless mode): for now on this cluster's Kubernetes (1.31), from the Knative its
  platform supports (OpenShift Serverless on OpenShift; elsewhere the upstream Knative release for that
  Kubernetes), not Kubeflow's bundled one. Run `core/scripts/hosting-preflight.sh` and send the output
  (it lists the Serverless versions in the catalog).
- [ ] Kubeflow upgrade with the next Kubernetes (owner, 2026-12-18): on a cluster with a newer Kubernetes,
  move Kubeflow from 1.10.2 to the newest release that Kubernetes supports (1.11 needs 1.32+/1.33+,
  26.03 needs 1.35+; [hosting.md](hosting.md#runtimes-autoscalers-and-versions-the-options-weighed)),
  with KServe and Knative as that release pins them. Until then Kubeflow stays on 1.10.2. With it, KServe
  becomes an add-on of its own (its own namespace, its newest release: llm-d, LMCache, the Envoy AI Gateway, D86).
- [ ] Hosting, in the order of [hosting.md](hosting.md#how-we-go-from-here-2026-12-19) (2026-12-19):
  1. the app path on the cluster first (KEDA, `hosting.enabled`, hello as an app, a load test);
  2. a 15 s scrape job for the gateway and a 1 min window in the requests query; CPU kept on beside requests;
     a Grafana dashboard per app linked from its page; logs from Loki;
  3. ML backend (D91, D92): `InferenceService` in `<ns>-apps-<team>` (`catalyx-apps` gets
     `inferenceservices`, an admission policy for them), files from SeaweedFS with the team's store
     credentials, published through the gateway;
  4. Gen AI (D91, D92): the form for `catalyx-model-host` only, GPUs from a platform pool, `<ns>-models`,
     an admin-approved sandbox pod that downloads a Hugging Face model into the store, the vLLM image in the
     internal registry, LiteLLM registration,
     KEDA on vLLM's queue;
  5. images by GitLab CI (below).
- [ ] Hosting: `addons/kubeflow/uninstall.sh` blocks while apps namespaces (`<ns>-apps-*`) exist, as it does for workspaces (with the hosting lifecycle, step 5).

## Decisions waiting for the owner

| Question | Recommendation |
| --- | --- |
| SIEM product, address, its CA | The form is decided (syslog RFC 5424 over TLS, D60); only the address and CA are needed |
| Where alerts go: an address and the mail relay, and/or a Teams channel | Alertmanager is built (D63); give the address (`alertmanager.email.*`) or the channel's webhook (`alertmanager.teams`) |
| GPU metrics | Read the GPU operator's own DCGM exporter if the cluster has one; a second exporter conflicts with it |
| Retention and disk | Metrics 15 days / 50Gi, logs 30 days / 50Gi to start; the PVC sizes are fixed at the first install |
| Workspaces plan sizes | The defaults in the console; four eyes stays off for the POC |
| Who else may look at Grafana | Only `catalyx-admins` for now; a read-only group later through `keycloak.viewerGroup` |
| GitLab runs in `ai-platform-poc`, the Catalyx namespace | Move it to a namespace of its own (one tool, one namespace, D64). Until then our policies and scrapes leave it alone (D70), but its logs go into our Loki and the SIEM, and its pods count in the pod alerts (`PodRestarting`, `PodNotReady`) |

## Questions for the platform and security teams

- The mail relay's address (host:port), whether it wants a sign-in, and the address alerts go to.
- The SIEM's syslog address and port, and the CA of its certificate.
- Does the cluster's network plugin let a pod's own node reach it under NetworkPolicy (the Kubernetes
  rule; OVN-Kubernetes does)? The observability namespace's data ports rely on it for their probes (D65).
- Does OpenShift's own API audit log already reach the SIEM? (Who changed our objects with `oc`, D61.)
- Where do backups go off the cluster? The nightly dumps sit on a PVC in the same cluster (and storage):
  OADP/Velero for the PVCs `catalyx-postgres-backup` and `catalyx-litellm-postgres-backup` (and the
  workspaces' volumes labelled `catalyx.io/backup=true`), or a copy to object storage.
- How long must audit records be kept? Loki keeps 30 days; the SIEM is the place for longer.
- Hosting (D89): run `addons/keda/install.sh plan` on the cluster (it shows the operator version and whether
  anything already serves `external.metrics.k8s.io`), then `apply`, `hosting.keda: true`, the core upgrade,
  `addons/kubeflow/install.sh apply` (rights for ScaledObjects) and the observability upgrade
  (`catalyx-prometheus-keda`). Check after: the KEDA operator's pods carry `app=keda-operator`.
- Hosting (D86): can a cluster admin install **OpenShift Serverless** (scale to zero)?
- Models (D92): can a pod reach huggingface.co through the company's proxy (for the sandbox download pod only), and
  is there a Hugging Face token for gated models (Llama)? Which GPU nodes are there (how many, which model,
  NVIDIA's GPU operator installed)?
- Model hosting: where do model files live (SeaweedFS in Kubeflow, or the company's S3), and which GPU nodes
  are there (how many, which model, is NVIDIA's GPU operator installed)?

## Code that comes next

- GPU and model (vLLM, KServe) metrics on the dashboards.
- LiteLLM's metrics: in the open-source image (checked on v1.113.5), but its `/metrics` needs a LiteLLM key
  and sits on the public port, and it labels by caller IP. Needs a key for Prometheus only, copied to the
  observability namespace, and the `client_ip` label dropped. Its own UI shows usage until then.
- Links in alert e-mails and Teams posts point at Alertmanager's own address, which nobody can open; make
  them lead to Grafana → Alerting.
- Loki on object storage (S3) with more than one replica, when the log volume needs it.
- Only if the security team asks (D61): the Kubernetes API audit for our namespaces, LiteLLM's usage per
  request in the log, Kubernetes events, PostgreSQL connections and slow queries, who searched in Grafana.
- The larger items in [overview.md](overview.md#what-comes-next): deploy by chat, app deployment, model
  hosting from Catalyx, a permissions screen, one shared image registry.
