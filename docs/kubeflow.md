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

## Install

Before: `scripts/kubeflow-preflight.sh` shows no BLOCK, and the Catalyx release has
`--set hosts.kubeflow=kubeflow-ai-platform-poc.$APPS` ([install.md](install.md)), which makes the
Keycloak client `kubeflow`.

```bash
export KUBECONFIG=~/.kube/config
APPS=$(oc get ingresses.config cluster -o jsonpath='{.spec.domain}')
H=kubeflow-ai-platform-poc.$APPS; ID=id-ai-platform-poc.$APPS; OWNER=admin1@catalyx.test

scripts/install-kubeflow.sh plan  $H $ID $OWNER     # read-only: what would be created, what exists already
scripts/install-kubeflow.sh apply $H $ID $OWNER     # asks "yes", then installs (10-20 minutes)
```

`plan` fetches the upstream manifests into `platform/upstream` (git, tag `v1.10.2`), writes the result to
`platform/kubeflow-rendered.yaml` for review, and lists it. `apply` stops if a cluster-wide object exists
that is not ours, and uses server-side apply, which stops at a field another owner manages instead of
overwriting it. Run `apply` again after a fix; it picks up where it stopped.

Open `https://kubeflow-ai-platform-poc.<apps-domain>/`, *Sign in with Catalyx*. The owner sees the
profile `ai-platform-poc-kubeflow`; add others in *Manage Contributors* with their Catalyx email.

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

## Check

```bash
oc -n kubeflow get pods                     # all Running, 2/2 where Istio adds its proxy
oc -n oauth2-proxy get pods,ingress
oc -n ai-platform-poc-kubeflow get pods     # after the first notebook
curl -sk -o /dev/null -w '%{http_code}\n' https://$H/            # 403 sign-in page (not signed in)
curl -sk -o /dev/null -w '%{http_code}\n' https://$H/pipeline/   # 403
```

## Not yet

- **Models (KServe):** a second step, once we know who owns the KServe already on the cluster.
- **Artifact store:** one SeaweedFS pod on a 5 GiB PVC, no backup yet. It replaces MinIO, whose image
  no longer exists (D55).
- **Idle notebooks are not stopped** (culling is off): stop notebooks with GPUs when done.
- **Sign-out** ends the Kubeflow session only; the Keycloak session stays, so the next sign-in needs no
  password.
- **Removal script:** remove by hand with the label above (`oc delete` per kind), CRDs last: deleting a
  CRD deletes every notebook and run with it.
