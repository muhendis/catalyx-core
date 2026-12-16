# Kubeflow (`ai-platform-poc-kubeflow`)

Kubeflow gives the AI platform its workspaces: JupyterLab and VS Code notebooks, Pipelines and the
Kubeflow dashboard (D50). People sign in with their Catalyx account (Keycloak, D53). Models (KServe)
come in a second step (D54).

It is installed from Kubeflow's own manifests (1.10.2, the release for Kubernetes 1.31-1.33) with our
overlay `platform/kubeflow/` (D52), by `scripts/install-kubeflow.sh`. It needs a cluster admin: Kubeflow
brings CRDs, cluster roles and webhooks.

## What changes in the cluster, and what does not

Kubeflow uses the cluster's **own Istio and cert-manager** and changes neither (D54):

- It has its own entry: Ingress `catalyx-kubeflow` (an edge Route with the router's certificate) →
  `oauth2-proxy` (Keycloak sign-in) → `kubeflow-ingressgateway`, an Istio gateway in `kubeflow` that the
  cluster's Istio injects → Kubeflow's services.
- Its token checks select only that gateway. Nothing is added to `istio-system`, the shared
  `istio-ingressgateway` and the mesh configuration stay as they are.
- KServe is left out, so the KServe CRD another install owns is not touched.

New objects:

| Where | What |
| --- | --- |
| Cluster | 16 CRDs (notebooks, profiles, pod defaults, Pipelines, Argo Workflows, Metacontroller; none exists before), 38 ClusterRoles and 14 bindings (no aggregation into the built-in admin, edit and view roles), 2 webhooks (only on Kubeflow's own namespaces and objects), PriorityClass `workflow-controller`, namespaces `kubeflow` and `oauth2-proxy` |
| `kubeflow` | Dashboard, notebook controller and UI, Pipelines (with MySQL and SeaweedFS as the artifact store, 2 PVCs on the default StorageClass, Secrets `mysql-secret` and `mlpipeline-minio-artifact`), profile controller, the gateway, NetworkPolicies, `istio-cni` network (the cluster's Istio CNI runs through Multus), `nonroot-v2` for the 14 accounts whose pods run as fixed non-root UIDs (Pipelines, SeaweedFS, Metacontroller, the gateway) |
| `oauth2-proxy` | oauth2-proxy (2 replicas), Secret `catalyx-kubeflow-oidc`, Ingress `catalyx-kubeflow` |
| `ai-platform-poc-kubeflow` | The profile: where notebooks and pipeline runs live. Owner: one Catalyx user. Also `istio-cni` and `nonroot-v2` for `default-editor` (notebooks run as the image's user 1000) |

Every object carries `app.kubernetes.io/part-of: catalyx-kubeflow`. How a request passes the six checks,
who may do what and the full object count: [architecture.md](architecture.md#kubeflow-workspaces-and-pipelines);
in pictures: [diagrams.md](diagrams.md) 13-17.

## Install, step by step

Run the steps in order, on a machine with `git` and `oc` (its built-in kustomize builds the overlay), as a
**cluster admin**. Steps 1-6 change nothing on the cluster; only step 7 installs. If a step does not show
what it should, stop there: [If a step fails](#if-a-step-fails).

The cluster pulls these images, so it needs to reach their registries or a mirror of them: `ghcr.io`
(Kubeflow, Pipelines, notebook images, Metacontroller), `gcr.io` (Pipelines' MySQL and ML Metadata),
`quay.io` (oauth2-proxy, Argo) and `docker.io` (SeaweedFS, `alpine/k8s`).

### 1. Get the repository

```bash
cd ~/kurulum/catalyx-core && git pull            # or: git clone https://github.com/muhendis/catalyx-core.git
git log --oneline -1
```

### 2. Log in and set the addresses

```bash
oc login --web --server=https://api.<cluster>:6443
export KUBECONFIG=~/.kube/config                 # the file oc login wrote
APPS=$(oc get ingresses.config cluster -o jsonpath='{.spec.domain}')
H=kubeflow-ai-platform-poc.$APPS                 # Kubeflow's address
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
scripts/kubeflow-preflight.sh
# last line must be: Result: 0 blocking, ... Nothing was changed.
```

It only reads: the cluster and its Kubernetes version, your rights, Istio and cert-manager, Kubeflow's objects
that exist already, capacity and pod security. A `WARN` is to look at; a `BLOCK` must be fixed first.

### 5. Plan: see what would be installed

```bash
scripts/install-kubeflow.sh plan $H $ID $OWNER
```

It fetches Kubeflow's manifests (git, tag `v1.10.2`) into `platform/upstream`, builds the overlay into
`platform/kubeflow-rendered.yaml` and checks the cluster. Look for:

| Line | Must show |
| --- | --- |
| `rendered … objects` | 243 |
| `cluster …, user …` | This cluster and your user |
| `what would be created` | Objects per kind and namespace, then the Secrets and the profile that `apply` writes |
| `cluster-wide objects that exist already` | `none` |

### 6. Review (optional)

`platform/kubeflow-rendered.yaml` is everything step 7 applies, except the three Secrets and the profile.
It is not in Git; read it or hand it to whoever approves changes on the cluster.

### 7. Apply: install

```bash
scripts/install-kubeflow.sh apply $H $ID $OWNER
```

It runs the checks of step 5 again, stops if a cluster-wide object exists that is not ours, and asks you to
type `yes`. Then, in this order:

| Output | What happens | Time |
| --- | --- | --- |
| `namespaces and CRDs` | Namespaces `kubeflow`, `oauth2-proxy` and the 16 CRDs, then waits until the CRDs are ready | Seconds |
| `Secret catalyx-kubeflow-oidc …`, `Secrets mysql-secret and mlpipeline-minio-artifact …` | The three Secrets ([Secrets](#secrets)) | Seconds |
| `everything else …` | Everything else, by server-side apply. `not all accepted yet (… errors), try 2 in 20 s` is normal at first: Kubeflow's webhooks and certificates come up while it applies. Up to 10 tries | 1-4 minutes |
| `waiting for the pods …` | Waits until every Deployment in `oauth2-proxy` and `kubeflow` is available; images are pulled the first time | 5-20 minutes |
| `profile ai-platform-poc-kubeflow …` | The profile for `OWNER`, its namespace, and there the `istio-cni` network and `nonroot-v2` for notebooks | Seconds |
| `ready` | The address and what to do next | |

Running `apply` again is safe at any point: it continues where it stopped and keeps the Secrets' values.

### 8. Check the pods

```bash
oc -n oauth2-proxy get pods,ingress      # 2 oauth2-proxy pods Running, Ingress catalyx-kubeflow with host $H
oc -n kubeflow get pods                  # all Running; 2/2 where Istio added its proxy
oc -n kubeflow get pods | grep -v -e Running -e NAME    # must print nothing
curl -sk -o /dev/null -w '%{http_code}\n' https://$H/            # 403: the sign-in page (not signed in)
curl -sk -o /dev/null -w '%{http_code}\n' https://$H/pipeline/   # 403
```

### 9. Sign in

Open `https://kubeflow-ai-platform-poc.<apps-domain>/` → *Sign in with Catalyx* → the Catalyx account of
`OWNER`. The dashboard opens with the profile `ai-platform-poc-kubeflow`.

### 10. Give others access

In the dashboard, *Manage Contributors*: add each person by their Catalyx email. Anyone with a Catalyx
account can sign in, but sees a profile only once added to it.

### 11. Start a first notebook

*Notebooks* → *New notebook*: a name, an image (JupyterLab or VS Code), CPU and memory, a GPU if needed.
Then:

```bash
oc -n ai-platform-poc-kubeflow get notebooks,pods,pvc   # the pod Running 2/2, its PVC Bound
```

*Connect* opens it. Stop it when done: idle notebooks are not stopped by themselves.

### If a step fails

| Where | What you see | What to do |
| --- | --- | --- |
| 3 | No `kubeflow:` line | Upgrade Catalyx with `--set hosts.kubeflow=$H`, then go on |
| 4 | `BLOCK` | Fix what it names; send the output if unsure |
| 5, 7 | `EXISTS <kind>/<name>` | Stop. Another install owns it; find out whose it is before going on |
| 5, 7 | `you may not create …` | Log in as a cluster admin |
| 7 | `a field belongs to another owner` | Stop. Nothing of theirs was overwritten; find out whose field it is |
| 7 | `apply did not finish` | Read the last lines it prints, fix, run `apply` again |
| 7 | `timed out waiting` | `oc -n kubeflow get pods \| grep -v Running`, then `oc -n kubeflow describe pod <pod>` for the one that is stuck (`ImagePullBackOff`: the registry cannot be reached; `Pending`: no node or no storage), fix, run `apply` again |
| 9 | Keycloak says *Invalid parameter: redirect_uri* | Step 3: the client `kubeflow` has another address |
| 9 | `403` after signing in | The user is not owner or contributor of the profile (step 10) |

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

## Not yet

- **Models (KServe):** a second step, once we know who owns the KServe already on the cluster.
- **Artifact store:** one SeaweedFS pod on a 5 GiB PVC, no backup yet. It replaces MinIO, whose image
  no longer exists (D55).
- **Idle notebooks are not stopped** (culling is off): stop notebooks with GPUs when done.
- **Sign-out** ends the Kubeflow session only; the Keycloak session stays, so the next sign-in needs no
  password.
- **Removal script:** remove by hand with the label above (`oc delete` per kind), CRDs last: deleting a
  CRD deletes every notebook and run with it.
