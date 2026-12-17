# LiteLLM (`ai-platform-poc-litellm`)

LiteLLM is the model gateway of the Catalyx AI platform (D50): programs and apps call models through it
with an OpenAI-compatible API, and LiteLLM keeps the keys, budgets and per-model limits. The models
themselves are served by Kubeflow (KServe) in `ai-platform-poc-models`, where only LiteLLM may reach them (D56); the Catalyx API gateway
(Envoy) stays for REST and gRPC services.

LiteLLM is installed from this repository by its own chart, `addons/litellm/chart`, in its own
namespace. Like `core/chart` it has one static values file, only standard Kubernetes objects and no
fixed UID, so namespace-admin is enough on OpenShift (D51).

## What gets installed

| Object | What it is |
| --- | --- |
| Deployment `catalyx-litellm` | The LiteLLM proxy, image `ghcr.io/berriai/litellm` (port 4000): API at `/v1`, management routes, admin UI at `/ui`. One replica: it applies its database migrations when it starts |
| StatefulSet `catalyx-litellm-postgres` | Its own PostgreSQL (keys, teams, budgets, spend, models). PVC `data-catalyx-litellm-postgres-0` on the default StorageClass, kept on uninstall |
| CronJob `catalyx-litellm-postgres-backup` | Nightly `pg_dump` of the database (`backup.schedule`, 02:30 UTC by default), runs next to the PostgreSQL pod; dumps older than `backup.keepDays` (7) are deleted |
| PVC `catalyx-litellm-postgres-backup` | The dumps (`backup.storage.size`, 5Gi), on the default StorageClass, mounted by PostgreSQL at `/backup`, kept on uninstall |
| Secret `catalyx-litellm-secrets` | `master-key` (admin key, starts with `sk-`), `ui-password` (admin UI, user `admin`), `database-password`, `sso-client-secret` (Keycloak client `litellm`) |
| ConfigMap `catalyx-litellm-config` | LiteLLM's `config.yaml` from `litellm.config` in values |
| Ingress `catalyx-litellm` | `https://<hosts.litellm>/`; on OpenShift the router makes it an edge Route |
| NetworkPolicies `catalyx-default-deny`, `catalyx-litellm`, `catalyx-litellm-postgres` | Nothing comes in unless listed (D65): LiteLLM's port 4000 from anywhere (the router), PostgreSQL from LiteLLM and the backup job only |

## Install on OpenShift

```bash
export KUBECONFIG=~/.kube/config                       # the file your oc login wrote
oc login --web --server=https://api.<cluster>:6443
export CATALYX_NAMESPACE=ai-platform-poc               # Catalyx's namespace; LiteLLM goes into $CATALYX_NAMESPACE-litellm (D69)
oc new-project $CATALYX_NAMESPACE-litellm              # or ask the cluster admins for the project
APPS=$(oc get ingresses.config cluster -o jsonpath='{.spec.domain}')
addons/litellm/install.sh litellm-ai-platform-poc.$APPS id-ai-platform-poc.$APPS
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

The chart writes the static defaults from `values.yaml` to `catalyx-litellm-secrets` (POC, like
`core/chart`). Production creates its own Secret with the keys `master-key`, `ui-password` and
`database-password` and names it in `passwords.existingSecret`. The database password is used when
PostgreSQL creates its data directory, so set it before the first install; changing it later needs
`ALTER USER litellm PASSWORD ...` in PostgreSQL too.

## Backup and restore

The CronJob `catalyx-litellm-postgres-backup` writes `/backup/litellm-<UTC time>.dump` every night
(`pg_dump --format=custom`) to the PVC `catalyx-litellm-postgres-backup` and deletes dumps older than
`backup.keepDays`. Observability's alert `BackupNotDone` fires when a run has not succeeded an hour after
it started, or when no run started an hour past its time (`docs/observability.md`). The dumps stay in the
cluster: copy them off it for disaster recovery, as for the core backup (`docs/operations.md`).

```bash
NS=ai-platform-poc-litellm
# Run a backup now, then list the dumps
oc -n $NS create job --from=cronjob/catalyx-litellm-postgres-backup litellm-backup-manual
oc -n $NS exec catalyx-litellm-postgres-0 -- ls -l /backup
# Copy one off the cluster
oc -n $NS exec catalyx-litellm-postgres-0 -- cat /backup/<file>.dump > <file>.dump
```

Restore replaces the database with the dump: keys, teams, budgets and models made after it are gone.
Stop LiteLLM first so nothing writes during the restore:

```bash
NS=ai-platform-poc-litellm
oc -n $NS scale deploy/catalyx-litellm --replicas=0
oc -n $NS exec catalyx-litellm-postgres-0 -- pg_restore -U litellm -d litellm --clean --if-exists --no-owner /backup/<file>.dump
oc -n $NS scale deploy/catalyx-litellm --replicas=1
```

**Check a backup without touching the database**: restore the newest dump into a scratch database,
count the keys there, then drop it:

```bash
NS=ai-platform-poc-litellm
F=$(oc -n $NS exec catalyx-litellm-postgres-0 -- sh -c 'ls -t /backup/litellm-*.dump | head -1')
oc -n $NS exec catalyx-litellm-postgres-0 -- createdb -U litellm restore_check
oc -n $NS exec catalyx-litellm-postgres-0 -- pg_restore -U litellm -d restore_check --no-owner --exit-on-error "$F"
oc -n $NS exec catalyx-litellm-postgres-0 -- psql -U litellm -d restore_check -tAc 'select count(*) from "LiteLLM_VerificationToken"'
```

```bash
oc -n ai-platform-poc-litellm exec catalyx-litellm-postgres-0 -- dropdb -U litellm restore_check
```

Delete the manual job when it is done (the CronJob's own jobs are cleaned up by Kubernetes):

```bash
oc -n ai-platform-poc-litellm delete job litellm-backup-manual
```

## Not yet

- **More replicas:** one replica, because the proxy migrates its database when it starts. Scaling out
  needs LiteLLM's separate migration Job (its upstream chart has one) and Redis for shared limits.

## Remove

```bash
helm uninstall litellm -n ai-platform-poc-litellm
```

The uninstall keeps both PVCs: `data-catalyx-litellm-postgres-0` (the database) and
`catalyx-litellm-postgres-backup` (the dumps). Installing again uses them. To drop the data too, delete them,
one at a time:

```bash
oc -n ai-platform-poc-litellm delete pvc data-catalyx-litellm-postgres-0
```

```bash
oc -n ai-platform-poc-litellm delete pvc catalyx-litellm-postgres-backup
```
