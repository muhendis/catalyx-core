# Kubeflow

Kubeflow gives the AI platform its workspaces and models: JupyterLab and VS Code notebooks, Pipelines,
KServe for serving models, and the Kubeflow dashboard (D50, D56). People sign in with their Catalyx
account (Keycloak, D53); programs call the models through LiteLLM ([litellm.md](litellm.md)).

It is installed from Kubeflow's own manifests (1.10.2, the release for Kubernetes 1.31-1.33) with our
overlay `addons/kubeflow/overlay/` (D52), by `addons/kubeflow/install.sh`. It needs a cluster admin: Kubeflow
brings CRDs, cluster roles and webhooks.

## What changes in the cluster, and what does not

Kubeflow uses the cluster's **own Istio and cert-manager** and changes neither (D54):

- It has its own entry: Ingress `catalyx-kubeflow` (an edge Route with the router's certificate) →
  `oauth2-proxy` (Keycloak sign-in) → `kubeflow-ingressgateway`, an Istio gateway in `kubeflow` that the
  cluster's Istio injects → Kubeflow's services.
- Its token checks select only that gateway. Nothing is added to `istio-system`, the shared
  `istio-ingressgateway` and the mesh configuration stay as they are.
- KServe runs in Standard mode (no Knative) and makes no Ingress per model; only LiteLLM reaches the
  models (D56).
- KServe's CRD `clusterstoragecontainers.serving.kserve.io` and its object `default`, which another KServe
  install on the cluster already owns, are used as they are and not changed (D56).

New objects:

| Where | What |
| --- | --- |
| Cluster | 25 CRDs (notebooks, profiles, pod defaults, Pipelines, Argo Workflows, Metacontroller, KServe; only KServe's `clusterstoragecontainers` may exist before, and is then shared), 46 ClusterRoles and 19 bindings (no aggregation into the built-in admin, edit and view roles), 9 webhooks (only on Kubeflow's own namespaces, KServe's own objects and model pods), 11 KServe model servers (`ClusterServingRuntime`s), PriorityClass `workflow-controller`, namespaces `kubeflow` and `oauth2-proxy` |
| `kubeflow` | Dashboard, notebook controller and UI, Pipelines (with MySQL and SeaweedFS as the artifact store, 2 PVCs on the default StorageClass, Secrets `mysql-secret` and `mlpipeline-minio-artifact`), profile controller, KServe and its models page, the gateway, NetworkPolicies, `istio-cni` network (the cluster's Istio CNI runs through Multus), `nonroot-v2` for the 21 accounts whose pods run as fixed non-root UIDs (Pipelines, SeaweedFS, Metacontroller, the gateway, the models page) or get Istio's proxy, which runs as UID 1337 (the dashboard, notebook and profile controllers, Argo, KServe's local model controller) |
| `oauth2-proxy` | oauth2-proxy (2 replicas), Secret `catalyx-kubeflow-oidc`, Ingresses `catalyx-kubeflow` (Kubeflow) and `catalyx-notebooks` (the notebooks, only `/notebook/` and `/oauth2/`, D73) |
| Cluster, for Catalyx workspaces (D57) | `catalyx-workspaces.yaml`: ClusterRoles `catalyx-workspaces` (the reconciler: profiles, the namespaces' labels, volumes, bindings, Istio and network policies in workspace namespaces), `catalyx-notebooks` (bound per workspace for the API) and `catalyx-api-read` (the API reads notebooks), two bindings, and ValidatingAdmissionPolicies `catalyx-workspaces-scope` (the reconciler changes only `ai-platform-poc-u-*` and `ai-platform-poc-ws-*`) and `catalyx-notebooks` (images and sizes in workspace namespaces). Unused until Catalyx's `workspaces.enabled` |
| Cluster, for Catalyx app hosting (D78) | `catalyx-hosting.yaml`: ClusterRoles `catalyx-hosting` (the reconciler makes and deletes `ai-platform-poc-apps-*` namespaces and their quotas, and binds `catalyx-apps`) and `catalyx-apps` (bound per apps namespace for the API: Deployments, Services, autoscalers, Secrets, NetworkPolicies; reads pods, logs, events), a binding, and ValidatingAdmissionPolicies `catalyx-hosting-namespaces` (the reconciler makes only apps namespaces; they keep their label), `catalyx-apps-binding` (`catalyx-apps` only in apps namespaces), `catalyx-apps` (images from the allowed registries, non-root, no privilege, no host access, requests and limits) `catalyx-apps-services` (ClusterIP only) and `catalyx-apps-egress` (the API writes only apps' outgoing connections, `<app>-egress`, to the Catalyx and LiteLLM namespaces). Unused until Catalyx's `hosting.enabled` |
| `ai-platform-poc-models` | The model-serving profile (D64): KServe models and nothing else. Owner: one Catalyx user; the people who serve models are its contributors. [`models-namespace.yaml`](../addons/kubeflow/models-namespace.yaml): `istio-cni`, `nonroot-v2` for `default` (model servers with a fixed UID), quota `catalyx-serving-only` (no notebooks, no pipeline runs: those belong in workspaces), and `catalyx-models-from-litellm` (only LiteLLM reaches models) |

Every object carries `app.kubernetes.io/part-of: catalyx-kubeflow`. How a request passes the six checks,
who may do what and the full object count: [architecture.md](architecture.md#kubeflow-workspaces-and-pipelines);
in pictures: [diagrams.md](diagrams.md) 13-17.

## Install, step by step

Run the steps in order, on a machine with `git` and `oc` (its built-in kustomize builds the overlay), as a
**cluster admin**. Steps 1-6 change nothing on the cluster; only step 7 installs. If a step does not show
what it should, stop there: [If a step fails](#if-a-step-fails).

The cluster pulls these images, so it needs to reach their registries or a mirror of them: `ghcr.io`
(Kubeflow, Pipelines, notebook images, Metacontroller, KServe's models page), `gcr.io` (Pipelines' MySQL
and ML Metadata), `quay.io` (oauth2-proxy, Argo, `kube-rbac-proxy`), `docker.io` (SeaweedFS, `alpine/k8s`,
KServe and its model servers) and `nvcr.io` (only for the Triton model server).

### 1. Get the repository

```bash
cd ~/kurulum/catalyx-core && git pull            # or: git clone https://github.com/muhendis/catalyx-core.git
git log --oneline -1
```

### 2. Log in and set the addresses

```bash
oc login --web --server=https://api.<cluster>:6443
export KUBECONFIG=~/.kube/config                 # the file oc login wrote
export CATALYX_NAMESPACE=ai-platform-poc         # Catalyx's namespace; models go into $CATALYX_NAMESPACE-models (D69)
APPS=$(oc get ingresses.config cluster -o jsonpath='{.spec.domain}')
H=kubeflow-ai-platform-poc.$APPS                 # Kubeflow's address
NB=notebooks-ai-platform-poc.$APPS               # where notebooks open (D73): an origin of their own
ID=id-ai-platform-poc.$APPS                      # the Catalyx identity address
OWNER=admin1@catalyx.test                        # the Catalyx account that owns the profile
oc auth can-i create customresourcedefinitions   # must say: yes
```

`OWNER` is the email of an existing Catalyx (Keycloak) user; on a test cluster `admin1@catalyx.test`.

### 3. Check that Catalyx knows Kubeflow's address

```bash
helm -n ai-platform-poc get values catalyx | grep kubeflow
# must show: kubeflow: kubeflow-ai-platform-poc.<apps-domain>
```

If it does not, run the Catalyx install command once more with `--set hosts.kubeflow=$H`
([openshift.md](openshift.md)). Its admin Job then creates the Keycloak client `kubeflow` and the Secret
`catalyx-secrets` gets the key `kubeflow-client-secret`, which step 7 copies to oauth2-proxy.

### 4. Check the cluster

```bash
addons/kubeflow/preflight.sh
# last line must be: Result: 0 blocking, ... Nothing was changed.
```

It only reads: the cluster and its Kubernetes version, your rights, Istio and cert-manager, another KServe
controller, Kubeflow's objects that exist already, capacity and pod security. A `WARN` is to look at; a `BLOCK` must be fixed first.
Objects with the label `app.kubernetes.io/part-of=catalyx-kubeflow` were made by an earlier `apply` and count as
ours (`OK`): running `apply` again continues that install.

### 5. Plan: see what would be installed

```bash
addons/kubeflow/install.sh plan $H $NB $ID $OWNER
```

It fetches Kubeflow's manifests (git, tag `v1.10.2`) into `addons/kubeflow/upstream`, builds the overlay into
`addons/kubeflow/rendered.yaml` and checks the cluster. Look for:

| Line | Must show |
| --- | --- |
| `rendered … objects` | 315 (306 for Kubeflow and its sign-in, 9 for the Catalyx workspaces) |
| `cluster …, user …` | This cluster and your user |
| `what would be created` | Objects per kind and namespace, then the Secrets and the profile that `apply` writes |
| `cluster-wide objects that exist already` | `none that would be changed`. Before it, `SHARED` lines are fine: KServe's `clusterstoragecontainers` CRD and its `default` object, used as they are. On the test cluster both show `Helm release kserve/llmisvc-crd` |
| `OLD PROFILE ai-platform-poc-kubeflow` | Only on an install from before D64: the old profile, which `apply` offers to delete ([move](#move-from-ai-platform-poc-kubeflow-installs-before-d64)) |
| `ours from an earlier install, no longer in the manifests` | `none` on a first install. After an earlier `apply` of an older version, `REMOVE` lines name what this version no longer has, for example `deployment.apps/minio` and `persistentvolumeclaim/minio-pvc` from before SeaweedFS (D55); `apply` deletes them, with their data. Only objects with our label and no owner, in `kubeflow`, `oauth2-proxy` and cluster-wide |

### 6. Review (optional)

`addons/kubeflow/rendered.yaml` is everything step 7 applies, except the three Secrets and the profile;
shared objects that already exist (step 5) are left out of the apply.
It is not in Git; read it or hand it to whoever approves changes on the cluster.

### 7. Apply: install

```bash
addons/kubeflow/install.sh apply $H $NB $ID $OWNER
```

Paste this line alone and type `yes` by hand when asked: the question reads the next line of the terminal,
so a line pasted after it is taken as the answer (`stopped, nothing was changed`). The same holds for the
old-profile question at the end, on an install from before D64. It runs the checks of
step 5 again, stops if a cluster-wide object exists that is not ours, and asks you to type `yes`. Then, in
this order:

| Output | What happens | Time |
| --- | --- | --- |
| `namespaces and CRDs` | Namespaces `kubeflow`, `oauth2-proxy` and the CRDs (24, or 25 where none is shared), then waits until they are ready | Seconds |
| `Secret catalyx-kubeflow-oidc …`, `Secrets mysql-secret and mlpipeline-minio-artifact …` | The three Secrets ([Secrets](#secrets)) | Seconds |
| `everything else …` | Everything else, by server-side apply. `not all accepted yet (… errors), try 2 in 20 s` is normal at first: Kubeflow's and KServe's webhooks and certificates come up while it applies. Up to 30 tries | 1-10 minutes |
| `removing ours that the manifests no longer have` | Only if step 5 listed `REMOVE` lines: deletes those objects | Seconds |
| `waiting for the pods …` | Waits until every Deployment in `oauth2-proxy` and `kubeflow` is available; images are pulled the first time | 5-20 minutes |
| `profile ai-platform-poc-models …` | The model-serving profile for `OWNER`, its namespace, and there `models-namespace.yaml`: the `istio-cni` network, `nonroot-v2` for model pods, the serving-only quota, `catalyx-models-from-litellm` | Seconds |
| `old profile ai-platform-poc-kubeflow …` | Only on an install from before D64: what is still in the old profile, then a question. Its name deletes it with its namespace; Enter keeps it ([move](#move-from-ai-platform-poc-kubeflow-installs-before-d64)) | Seconds |
| `ready` | The address and what to do next | |

Running `apply` again is safe at any point: it continues where it stopped and keeps the Secrets' values.

### 8. Check the pods

```bash
oc -n oauth2-proxy get pods,ingress      # 2 oauth2-proxy pods Running, Ingresses catalyx-kubeflow ($H) and catalyx-notebooks ($NB)
oc -n kubeflow get pods                  # all Running; 2/2 where Istio added its proxy
oc -n kubeflow get deploy kserve-controller-manager kserve-models-web-app   # both 1/1 available
oc -n kubeflow get pods | grep -v -e Running -e Completed -e NAME    # must print nothing
curl -sk -o /dev/null -w '%{http_code}\n' https://$H/            # 403: the sign-in page (not signed in)
curl -sk -o /dev/null -w '%{http_code}\n' https://$H/pipeline/   # 403
curl -sk -o /dev/null -w '%{http_code}\n' https://$NB/notebook/   # 403: the sign-in page, on the notebooks' address
curl -sk -o /dev/null -w '%{http_code}\n' https://$NB/           # 503: the notebooks' address serves nothing else
```

### 9. Sign in

Open `https://kubeflow-ai-platform-poc.<apps-domain>/` → *Sign in with Catalyx* → the Catalyx account of
`OWNER`. The dashboard opens with the profile `ai-platform-poc-models`.

### 10. Give others access

In the dashboard, *Manage Contributors*: add the people who serve models by their Catalyx email. Anyone
with a Catalyx account can sign in, but sees a profile only once added to it. Everyone else works in a
workspace (next step).

### 11. Notebooks and pipelines: in workspaces

Notebooks and pipeline runs do not go into `ai-platform-poc-models`: its quota refuses them (*exceeded
quota: catalyx-serving-only*), so that the namespace that LiteLLM calls holds only models. They go into
workspaces (D57): with Catalyx's `workspaces.enabled`, each person gets `ai-platform-poc-u-<person>` on
their first visit to *Workspaces*, and each team `ai-platform-poc-ws-<team>`, under the limits of the
admin console ([workspaces.md](workspaces.md)). Kubeflow's own pages work there too, under the same limits.

### 12. Serve a first model and give it to LiteLLM

A small LLM on one GPU, downloaded from Hugging Face (the cluster needs to reach `huggingface.co`; a model
in S3 or on a PVC works the same way with another `storageUri`):

```bash
cat <<'EOF' | oc apply -f -
apiVersion: serving.kserve.io/v1beta1
kind: InferenceService
metadata:
  name: qwen-small
  namespace: ai-platform-poc-models
spec:
  predictor:
    model:
      modelFormat: { name: huggingface }
      args: [--model_name=qwen-small]
      storageUri: hf://Qwen/Qwen2.5-0.5B-Instruct
      resources:
        requests: { cpu: "2", memory: 8Gi, nvidia.com/gpu: "1" }
        limits: { cpu: "4", memory: 16Gi, nvidia.com/gpu: "1" }
EOF
oc -n ai-platform-poc-models get inferenceservice qwen-small -w     # READY True after the download
```

It also shows in the dashboard under *KServe Endpoints*. KServe makes the Service `qwen-small-predictor`;
only LiteLLM may connect to it. Register it in LiteLLM and call it there:

```bash
L=https://litellm-ai-platform-poc.$APPS
MK=$(oc -n ai-platform-poc-litellm get secret catalyx-litellm-secrets -o jsonpath='{.data.master-key}' | base64 -d)
curl -sk -X POST $L/model/new -H "Authorization: Bearer $MK" -H 'Content-Type: application/json' -d '{
  "model_name": "qwen-small",
  "litellm_params": { "model": "openai/qwen-small", "api_key": "none",
    "api_base": "http://qwen-small-predictor.ai-platform-poc-models.svc.cluster.local/openai/v1" } }'
curl -sk $L/v1/chat/completions -H "Authorization: Bearer $MK" -H 'Content-Type: application/json' \
  -d '{"model": "qwen-small", "messages": [{"role": "user", "content": "hello"}]}'
```

Programs get their own LiteLLM key for the model ([litellm.md](litellm.md#use-it)), never the master key.
Remove the test model with `oc -n ai-platform-poc-models delete inferenceservice qwen-small`.

### 13. Example: a scikit-learn model without a GPU

[`addons/kubeflow/examples/sklearn-iris.yaml`](../addons/kubeflow/examples/sklearn-iris.yaml): an iris
classifier that the pod trains when it starts, from the data that ships with scikit-learn, served by KServe's
own scikit-learn server image. Nothing is downloaded but that image (`docker.io/kserve/sklearnserver`), so it
works without the internet and without a GPU, and can also be run right after step 8. A real model is not
trained at start: it is stored once (S3, a PVC) and given as `storageUri`.

```bash
oc -n $CATALYX_NAMESPACE-models apply -f addons/kubeflow/examples/sklearn-iris.yaml
oc -n ai-platform-poc-models get inferenceservice sklearn-iris -w      # READY True
```

Only `ai-platform-poc-litellm` may connect to models, so call it from the LiteLLM pod (its image has
Python; nothing new is started). It is not a language model, so it is not registered in LiteLLM:

```bash
oc -n ai-platform-poc-litellm exec deploy/catalyx-litellm -- python -c "
import json, urllib.request
u = 'http://sklearn-iris-predictor.ai-platform-poc-models.svc.cluster.local/v1/models/sklearn-iris:predict'
d = json.dumps({'instances': [[6.8, 2.8, 4.8, 1.4], [6.0, 3.4, 4.5, 1.6]]}).encode()
print(urllib.request.urlopen(urllib.request.Request(u, data=d, headers={'Content-Type': 'application/json'})).read().decode())"
# {"predictions":[1,1]}
oc -n ai-platform-poc-models delete inferenceservice sklearn-iris
```

### If a step fails

| Where | What you see | What to do |
| --- | --- | --- |
| 3 | No `kubeflow:` line | Upgrade Catalyx with `--set hosts.kubeflow=$H`, then go on |
| 4 | `BLOCK` | Fix what it names; send the output if unsure |
| 5, 7 | `EXISTS <kind>/<name>` | Stop. Another install owns it; find out whose it is before going on |
| 5, 7 | `you may not create …` | Log in as a cluster admin |
| 7 | `a field belongs to another owner` | Stop. Nothing of theirs was overwritten. The lines before it name each object and the manager that owns the field (found with a dry run, which changes nothing); send them |
| 7 | `apply did not finish` | Read the last lines it prints, fix, run `apply` again |
| 7 | `stopped, nothing was changed` right after the question | The answer was not `yes`, often a line pasted after the command. Paste the `apply` line alone and type `yes` |
| 7 | `holds Kubeflow's public defaults` | An earlier install from before the random credentials: [Reset Pipelines' data](#reset-pipelines-data) |
| 7 | `timed out waiting` | `oc -n kubeflow get pods \| grep -v Running`, then `oc -n kubeflow describe pod <pod>` for the one that is stuck (`ImagePullBackOff`: the registry cannot be reached; `Pending`: no node or no storage), fix, run `apply` again |
| 7, 8 | A Deployment `0/1` with no pod | `oc -n kubeflow get rs` and the ReplicaSet's message. `runAsUser: Invalid value: 1337`: its account lacks `nonroot-v2` for Istio's proxy (`addons/kubeflow/overlay/openshift-scc.yaml`) |
| 8 | `ml-pipeline` in `CrashLoopBackOff`, its log ends at `Initializing DB client` | MySQL refuses the password. `oc -n kubeflow exec deploy/mysql -c mysql -- mysql -uroot -e 'select 1'` works: MySQL was created without a password by an earlier install; [Reset Pipelines' data](#reset-pipelines-data) |
| 9 | Keycloak says *Invalid parameter: redirect_uri* | Step 3: the client `kubeflow` has another address |
| 9 | `403` after signing in | The user is not owner or contributor of the profile (step 10) |
| 9 | Sign-in hangs, or `Jwks doesn't have key` / `jwks fetch` errors in Istio | Kubeflow reads Keycloak over `catalyx-keycloak.ai-platform-poc.svc:8080` from `oauth2-proxy` and `istio-system`. Catalyx's NetworkPolicy `catalyx-keycloak` opens that port to every namespace (D65); check `oc -n ai-platform-poc get networkpolicy catalyx-keycloak` |
| 12, 13 | The InferenceService stays not ready | `oc -n ai-platform-poc-models describe inferenceservice <name>`, then the pod's logs: `storage-initializer` (the download), `kserve-container` (the server). `Pending`: no free GPU |
| 12, 13 | LiteLLM answers 500, or the call from its pod a connection error | The model's pods are not ready, or the call does not come from `ai-platform-poc-litellm` (NetworkPolicy `catalyx-models-from-litellm`) |

## Secrets

`apply` writes three Secrets; none is in Git. A value that exists already is kept, so rerunning `apply` never
changes a password a database was created with.

| Secret | Keys | Value |
| --- | --- | --- |
| `oauth2-proxy/catalyx-kubeflow-oidc` | `client-secret`, `cookie-secret` | The Catalyx Secret's `kubeflow-client-secret`; a random cookie secret |
| `kubeflow/mysql-secret` | `username`, `password` | `root` and a random password: MySQL sets it when it creates its data directory, Pipelines and ML Metadata log in with it |
| `kubeflow/mlpipeline-minio-artifact` | `accesskey`, `secretkey` | Random: SeaweedFS's admin user, which Pipelines, Argo and the Pipelines profile controller use. Each profile gets its own S3 user from that controller, limited to its own artifacts |

Kubeflow's own manifests hold public defaults for the last two (MySQL `root` without a password,
`minio`/`minio123`); the overlay leaves them out and MySQL takes its root password from the Secret. To read
one: `oc -n kubeflow get secret mysql-secret -o jsonpath='{.data.password}' | base64 -d`.

## Reset Pipelines' data

Only for an install whose Pipelines Secrets hold, or held, Kubeflow's public defaults (MySQL's root without a
password, `minio`/`minio123`): an `apply` from before the random credentials. `plan` and `apply` stop
with `holds Kubeflow's public defaults`; or, when a later `apply` already wrote a random password,
`ml-pipeline` restarts forever because MySQL refuses it (MySQL keeps the password its data was created with). This **deletes all Pipelines runs, experiments and artifacts**
(MySQL and SeaweedFS volumes); notebooks and models are not touched.

```bash
oc -n kubeflow delete deploy mysql seaweedfs                       # apply makes them again
oc -n kubeflow delete pvc mysql-pv-claim seaweedfs-pvc
oc -n kubeflow delete secret mysql-secret mlpipeline-minio-artifact
oc -n kubeflow get pvc                                             # wait until both are gone
addons/kubeflow/install.sh apply $H $NB $ID $OWNER                    # new volumes, new random credentials
```

`apply` restarts the Pipelines pods that read the credentials when it writes new ones.

## Move from `ai-platform-poc-kubeflow` (installs before D64)

Earlier installs made one profile, `ai-platform-poc-kubeflow`, for notebooks, runs and models. Models now
have their own namespace, `ai-platform-poc-models`, and notebooks go to workspaces. `plan` lists the old
profile as `OLD PROFILE`. Deleting a profile deletes its namespace with every notebook, volume and model
in it, so `apply` asks first:

1. Before `apply`: copy what people need from the old notebooks' volumes
   (`oc -n ai-platform-poc-kubeflow get pvc`).
2. `addons/kubeflow/install.sh apply $H $NB $ID $OWNER` makes the new profile and its objects, then shows what
   is still in the old one (models, notebooks, volumes) and asks for its name. Enter keeps it.
3. Before you type the name: apply each model again in `ai-platform-poc-models` (the example:
   `oc -n $CATALYX_NAMESPACE-models apply -f addons/kubeflow/examples/sklearn-iris.yaml`), wait for `READY True`, and change its
   `api_base` in LiteLLM to `http://<model>-predictor.ai-platform-poc-models.svc.cluster.local/...`
   (*Models* in LiteLLM's admin UI, or `/model/update`). Pressing Enter and running `apply` again later is
   fine: it asks again.
4. Type `ai-platform-poc-kubeflow`: the profile and its namespace are deleted.

This step leaves the script once every cluster has moved.

## Remove

`addons/kubeflow/uninstall.sh` removes what `install.sh` installed, found on the cluster by the label
`app.kubernetes.io/part-of=catalyx-kubeflow`. Like the install it has a read-only `plan` and an `apply` that
asks first. It needs no hosts and no upstream manifests.

**Before:** removing Kubeflow deletes every model and notebook. So the script stops, and removes
nothing, while workspaces could lose data:

1. Delete every workspace in Catalyx (*Console → Workspaces*, an admin types each name,
   [workspaces.md](workspaces.md#nothing-is-deleted-without-an-admin)). Copy out what should be kept
   first.
2. Upgrade Catalyx without `--set workspaces.enabled=true` and without `--set hosts.kubeflow=...`. This stops
   the reconciler and removes the Keycloak client `kubeflow`.
3. In LiteLLM, delete the models whose `api_base` points at `ai-platform-poc-models`.

```bash
addons/kubeflow/uninstall.sh plan
```

The plan lists five things:

- **What it removes:** each Profile of ours, with the models, notebooks and volumes in its namespace;
  `kubeflow` and `oauth2-proxy` with their volumes (Pipelines' MySQL and SeaweedFS); the webhooks;
  the cluster-wide objects by kind; our CRDs.
- **What it keeps.**
- **What blocks it.** Each of these blocks:
  - a Profile that is not ours (a workspace's);
  - the workspaces reconciler still running;
  - an object of our CRDs in a namespace that stays, such as a notebook somewhere else (deleting its
    CRD would delete it);
  - a `kubeflow` or `oauth2-proxy` namespace without our label.

When it shows no block:

```bash
addons/kubeflow/uninstall.sh apply
```

It asks you to type `delete kubeflow`. That is a prompt, so paste the command on its own line. Then it
removes in this order, so that Kubeflow's controllers are still running while their objects go (they clear
the finalizers; a namespace whose controller went first stays *Terminating*):

1. Our profiles: `ai-platform-poc-models`, and an older one of ours. Their namespaces go with them.
2. The objects of our CRDs left in `kubeflow` and `oauth2-proxy`, such as pipeline schedules.
3. Every webhook configuration whose service is in a namespace that goes, whoever made it. A webhook
   whose service is gone can refuse pods anywhere in the cluster.
4. The namespaces `kubeflow` and `oauth2-proxy`.
5. The rest of ours cluster-wide: ClusterRoles and their bindings, the workspaces' admission policies, the
   PriorityClass, the ClusterServingRuntimes.
6. Our CRDs, last.

Each step waits until its objects are gone (`WAIT`, 900 s by default). If one is still there after that,
the script names it and stops, and nothing further is removed. Find what holds it:
`oc get <it> -o yaml`, under `finalizers`. Then run `apply` again; it goes on from where it stopped.

**Kept:**

- The shared KServe objects: the CRD `clusterstoragecontainers.serving.kserve.io` and its
  `ClusterStorageContainer` `default` (D56). Another KServe install may use them. Delete them by hand only
  when none does:

  ```bash
  oc delete clusterstoragecontainer default
  ```

  ```bash
  oc delete crd clusterstoragecontainers.serving.kserve.io
  ```

- The cluster's Istio and cert-manager.
- Every other namespace.

**On your machine:** `addons/kubeflow/upstream`, `addons/kubeflow/rendered.yaml` and
`addons/kubeflow/overlay/cluster.env` are untracked; a later install reuses them.

## Not yet

- **Models in Catalyx:** models are made with `oc` or the *KServe Endpoints* page and registered in LiteLLM by
  hand; Catalyx screens for this come with model hosting (`catalyx-model-host`).
- **Pipelines' data:** MySQL (runs, experiments) and the artifact store, both on PVCs in `kubeflow`, have no
  backup job; the platform's volume backups (OADP/Velero) can take them. Notebooks and models are not kept
  there: notebooks' files are in the workspaces' volumes, and a model is loaded from its `storageUri`.
- **Artifact store:** one SeaweedFS pod on a 5 GiB PVC. It replaces MinIO, whose image
  no longer exists (D55).
- **Idle notebooks are not stopped** (culling is off): stop notebooks with GPUs when done.
- **Sign-out** ends the Kubeflow session only; the Keycloak session stays, so the next sign-in needs no
  password.
