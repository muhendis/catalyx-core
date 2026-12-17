# LiteLLM (`ai-platform-poc-litellm`)

LiteLLM is the model gateway of the Catalyx AI platform (D50): programs and apps call models through it
with an OpenAI-compatible API, and LiteLLM keeps the keys, budgets and per-model limits. The models
themselves are served by Kubeflow (KServe) in `ai-platform-poc-models`, where only LiteLLM may reach them (D56); the Catalyx API gateway
(Envoy) stays for REST and gRPC services.

LiteLLM is installed from this repository by its own chart, `charts/catalyx-litellm`, in its own
namespace. Like `charts/catalyx` it has one static values file, only standard Kubernetes objects and no
fixed UID, so namespace-admin is enough on OpenShift (D51).

## What gets installed

| Object | What it is |
| --- | --- |
| Deployment `catalyx-litellm` | The LiteLLM proxy, image `ghcr.io/berriai/litellm` (port 4000): API at `/v1`, management routes, admin UI at `/ui`. One replica: it applies its database migrations when it starts |
| StatefulSet `catalyx-litellm-postgres` | Its own PostgreSQL (keys, teams, budgets, spend, models). PVC `data-catalyx-litellm-postgres-0` on the default StorageClass, kept on uninstall |
| Secret `catalyx-litellm-secrets` | `master-key` (admin key, starts with `sk-`), `ui-password` (admin UI, user `admin`), `database-password`, `sso-client-secret` (Keycloak client `litellm`) |
| ConfigMap `catalyx-litellm-config` | LiteLLM's `config.yaml` from `litellm.config` in values |
| Ingress `catalyx-litellm` | `https://<hosts.litellm>/`; on OpenShift the router makes it an edge Route |
| NetworkPolicies `catalyx-default-deny`, `catalyx-litellm`, `catalyx-litellm-postgres` | Nothing comes in unless listed (D65): LiteLLM's port 4000 from anywhere (the router), PostgreSQL from LiteLLM only |

## Install on OpenShift

```bash
export KUBECONFIG=~/.kube/config                       # the file your oc login wrote
oc login --web --server=https://api.<cluster>:6443
oc new-project ai-platform-poc-litellm                 # or ask the cluster admins for the project
APPS=$(oc get ingresses.config cluster -o jsonpath='{.spec.domain}')
scripts/install-litellm.sh litellm-ai-platform-poc.$APPS id-ai-platform-poc.$APPS
```

The second address is the Catalyx identity address (`hosts.identity`); with it the admin UI signs in with
Keycloak ([below](#sign-in-with-keycloak)). Leave it out to install LiteLLM without single sign-on.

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

# Add a model (kept in LiteLLM's database; no redeploy). Example: a KServe Hugging Face (vLLM) model,
# its InferenceService named llama-3-8b with --model_name=llama-3-8b (kubeflow.md, step 12).
curl -sS -X POST $H/model/new -H "Authorization: Bearer $MK" -H 'Content-Type: application/json' -d '{
  "model_name": "llama-3-8b",
  "litellm_params": { "model": "openai/llama-3-8b",
                      "api_base": "http://llama-3-8b-predictor.ai-platform-poc-models.svc.cluster.local/openai/v1",
                      "api_key": "none" } }'

# Give a program its own key, limited to that model
curl -sS -X POST $H/key/generate -H "Authorization: Bearer $MK" -H 'Content-Type: application/json' \
  -d '{"models": ["llama-3-8b"], "rpm_limit": 60, "key_alias": "reports-app"}'

# The program calls the model with its key
curl -sS $H/v1/chat/completions -H "Authorization: Bearer <key>" -H 'Content-Type: application/json' \
  -d '{"model": "llama-3-8b", "messages": [{"role": "user", "content": "hello"}]}'
```

The admin UI at `$H/ui` does the same. If the router certificate comes from a company CA, give curl
`--cacert <ca.crt>`.

## Sign in with Keycloak

With the identity address, the admin UI's *Login with SSO* goes to the Catalyx Keycloak (realm `catalyx`,
client `litellm`) and only members of the Keycloak group **`catalyx-admins`** get in, as LiteLLM
`proxy_admin`. Everyone else gets 403 *not in the restricted SSO group* before LiteLLM creates a user, so
they take no seat (LiteLLM's free SSO allows 5 users). `admin` / `ui-password` keeps working as the break-glass
sign-in.

It needs, before the LiteLLM install:

1. The Catalyx release installed with `--set hosts.litellm=<litellm address>`: its admin Job then creates
   the confidential client `litellm` (redirect `https://<litellm address>/sso/callback`, a `groups` claim)
   with the secret `litellm-client-secret` of the Catalyx Secret ([access.md](access.md#apps-that-sign-in-with-keycloak)).
2. The same secret in `passwords.ssoClientSecret` here (or key `sso-client-secret` of your own Secret). The
   defaults of both charts match.
3. LiteLLM reaching Keycloak's Service `catalyx-keycloak.ai-platform-poc.svc:8080` (token and user info
   are fetched inside the cluster; the browser uses the public identity address). Catalyx's NetworkPolicy
   `catalyx-keycloak` opens port 8080 from anywhere; if the cluster adds its own rules, allow this namespace.

Programs do not sign in with Keycloak: they use LiteLLM keys (`/key/generate`). Checking Keycloak JWTs on
API calls is a LiteLLM Enterprise feature.

## Passwords

The chart writes the static defaults from `values.yaml` to `catalyx-litellm-secrets` (laptop/POC, like
`charts/catalyx`). Production creates its own Secret with the keys `master-key`, `ui-password` and
`database-password` and names it in `passwords.existingSecret`. The database password is used when
PostgreSQL creates its data directory, so set it before the first install; changing it later needs
`ALTER USER litellm PASSWORD ...` in PostgreSQL too.

## Not yet

- **Backup:** there is no backup job for LiteLLM's PostgreSQL yet. Its data is keys, budgets and spend
  logs; take a `pg_dump` by hand until a backup job is added (as `charts/catalyx` has).
- **More replicas:** one replica, because the proxy migrates its database when it starts. Scaling out
  needs LiteLLM's separate migration Job (its upstream chart has one) and Redis for shared limits.

## Remove

```bash
helm uninstall litellm -n ai-platform-poc-litellm
oc -n ai-platform-poc-litellm delete pvc data-catalyx-litellm-postgres-0   # only to drop the data
```
