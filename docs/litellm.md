# LiteLLM (`ai-platform-poc-litellm`)

LiteLLM is the model gateway of the Catalyx AI platform (D50): programs and apps call models through it
with an OpenAI-compatible API, and LiteLLM keeps the keys, budgets and per-model limits. The models
themselves will be served by Kubeflow (KServe) in `ai-platform-poc-kubeflow`; the Catalyx API gateway
(Envoy) stays for REST and gRPC services.

LiteLLM is installed from this repository by its own chart, `charts/catalyx-litellm`, in its own
namespace. Like `charts/catalyx` it has one static values file, only standard Kubernetes objects and no
fixed UID, so namespace-admin is enough on OpenShift (D51).

## What gets installed

| Object | What it is |
| --- | --- |
| Deployment `catalyx-litellm` | The LiteLLM proxy, image `ghcr.io/berriai/litellm` (port 4000): API at `/v1`, management routes, admin UI at `/ui`. One replica: it applies its database migrations when it starts |
| StatefulSet `catalyx-litellm-postgres` | Its own PostgreSQL (keys, teams, budgets, spend, models). PVC `data-catalyx-litellm-postgres-0` on the default StorageClass, kept on uninstall |
| Secret `catalyx-litellm-secrets` | `master-key` (admin key, starts with `sk-`), `ui-password` (admin UI, user `admin`), `database-password` |
| ConfigMap `catalyx-litellm-config` | LiteLLM's `config.yaml` from `litellm.config` in values |
| Ingress `catalyx-litellm` | `https://<hosts.litellm>/`; on OpenShift the router makes it an edge Route |
| NetworkPolicy `catalyx-litellm-postgres` | PostgreSQL accepts connections from LiteLLM only |

## Install on OpenShift

```bash
export KUBECONFIG=~/.kube/config                       # the file your oc login wrote
oc login --web --server=https://api.<cluster>:6443
oc new-project ai-platform-poc-litellm                 # or ask the cluster admins for the project
APPS=$(oc get ingresses.config cluster -o jsonpath='{.spec.domain}')
scripts/install-litellm.sh litellm-ai-platform-poc.$APPS
```

The script says which cluster, user and namespace it uses, stops if the namespace is missing or you may
not create the objects, runs `helm upgrade --install` with `--wait`, then `helm test` (LiteLLM answers
ready and refuses a call without a key). Run it again to upgrade. It prints the addresses and how to read
the passwords.

The cluster must be able to pull `ghcr.io/berriai/litellm` and `docker.io/library/postgres`, or their
mirror in `litellm.image` and `postgres.image`.

## Use it

```bash
H=https://litellm-ai-platform-poc.$APPS
MK=$(oc -n ai-platform-poc-litellm get secret catalyx-litellm-secrets -o jsonpath='{.data.master-key}' | base64 -d)

# Add a model (kept in LiteLLM's database; no redeploy). Example: a KServe vLLM model.
curl -sS -X POST $H/model/new -H "Authorization: Bearer $MK" -H 'Content-Type: application/json' -d '{
  "model_name": "llama-3-8b",
  "litellm_params": { "model": "openai/llama-3-8b",
                      "api_base": "http://<model>-predictor.ai-platform-poc-kubeflow.svc.cluster.local/v1",
                      "api_key": "none" } }'

# Give a program its own key, limited to that model
curl -sS -X POST $H/key/generate -H "Authorization: Bearer $MK" -H 'Content-Type: application/json' \
  -d '{"models": ["llama-3-8b"], "rpm_limit": 60, "key_alias": "reports-app"}'

# The program calls the model with its key
curl -sS $H/v1/chat/completions -H "Authorization: Bearer <key>" -H 'Content-Type: application/json' \
  -d '{"model": "llama-3-8b", "messages": [{"role": "user", "content": "hello"}]}'
```

The admin UI at `$H/ui` does the same (user `admin`, password from key `ui-password`). If the router
certificate comes from a company CA, give curl `--cacert <ca.crt>`.

## Passwords

The chart writes the static defaults from `values.yaml` to `catalyx-litellm-secrets` (laptop/POC, like
`charts/catalyx`). Production creates its own Secret with the keys `master-key`, `ui-password` and
`database-password` and names it in `passwords.existingSecret`. The database password is used when
PostgreSQL creates its data directory, so set it before the first install; changing it later needs
`ALTER USER litellm PASSWORD ...` in PostgreSQL too.

## Not yet

- **Single sign-on:** the admin UI signs in with the master key or `admin`/`ui-password`; Keycloak SSO for
  it comes with the Kubeflow work.
- **Backup:** there is no backup job for LiteLLM's PostgreSQL yet. Its data is keys, budgets and spend
  logs; take a `pg_dump` by hand until a backup job is added (as `charts/catalyx` has).
- **More replicas:** one replica, because the proxy migrates its database when it starts. Scaling out
  needs LiteLLM's separate migration Job (its upstream chart has one) and Redis for shared limits.

## Remove

```bash
helm uninstall litellm -n ai-platform-poc-litellm
oc -n ai-platform-poc-litellm delete pvc data-catalyx-litellm-postgres-0   # only to drop the data
```
