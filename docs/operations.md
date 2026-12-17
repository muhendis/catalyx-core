# Operations

Day-2 tasks on a running install. Installing and upgrading: [install.md](install.md).

## Passwords

Production: create the Secret yourself (Vault, External Secrets, Sealed Secrets, ...) and set
`passwords.existingSecret` to its name. Keys:

| Secret key | Used by |
|---|---|
| `database-password` | Database user (`keycloak`, or `externalDatabase.user`) |
| `keycloak-admin-password` | Keycloak admin console, user `catalyx-kc-admin` (master realm) |
| `keycloak-bootstrap-password` | Temporary admin `bootstrap-admin`; the admin Job deletes it after install |
| `api-client-secret` | Secret of Keycloak client `catalyx-api`: the API's service account, which keeps the services published from the app ([gateway.md](gateway.md)) |
| `kubeflow-client-secret` | Secret of Keycloak client `kubeflow` (Kubeflow sign-in), only with `hosts.kubeflow` |
| `litellm-client-secret` | Secret of Keycloak client `litellm` (LiteLLM admin UI sign-in), only with `hosts.litellm` |
| `test-password` | Test users, only with `testUsers: true` |

The install fails early if that Secret exists but lacks a key. Without `existingSecret`
(laptop, POC) the chart writes the static defaults from `values.yaml` to Secret `catalyx-secrets`:

| Value | Used by |
|---|---|
| `passwords.database` | Database user `keycloak` (Keycloak's database login) |
| `passwords.keycloakAdmin` | Keycloak admin console, user `catalyx-kc-admin` (master realm) |
| `passwords.keycloakBootstrap` | Temporary admin `bootstrap-admin`; the admin Job deletes it after install |
| `passwords.apiClient` | Secret of Keycloak client `catalyx-api` (`api-client-secret`) |
| `passwords.kubeflowClient` | Secret of Keycloak client `kubeflow` (`kubeflow-client-secret`) |
| `passwords.litellmClient` | Secret of Keycloak client `litellm` (`litellm-client-secret`) |
| `passwords.testUsers` | `dev1`, `admin1`, `both1`, `norole1` (only with `testUsers: true`) |

Postgres and Keycloak store a password when they first start, so on an existing install
changing the value alone is not enough. Change it in the running service first, then in the
values file, then upgrade (Keycloak restarts because the pod carries a checksum of the passwords):

```bash
NS=ai-platform-poc

# Keycloak admin and test users (log in with the CURRENT admin password)
kubectl -n $NS exec -it deploy/catalyx-keycloak -- bash -c '
  kc() { /opt/keycloak/bin/kcadm.sh "$@" --config /tmp/kcadm.config; }
  kc config credentials --server http://localhost:8080 --realm master --user catalyx-kc-admin --password "<current>"
  kc set-password -r master --username catalyx-kc-admin --new-password "<new admin password>"
  for u in dev1 admin1 both1 norole1; do kc set-password -r catalyx --username $u --new-password "<new test password>"; done
  rm -f /tmp/kcadm.config'

# Postgres (local socket, no password needed)
kubectl -n $NS exec catalyx-postgres-0 -- psql -U keycloak -d keycloak -c "ALTER USER keycloak PASSWORD '<new postgres password>'"

# then set the same values in values.yaml (or your Secret) and run the usual helm upgrade --install
```

`passwords.keycloakBootstrap` needs no migration: it is only used on a fresh database. To change
`api-client-secret`, regenerate or set the secret of client `catalyx-api` in realm `catalyx` (*Credentials*),
then put the same value in the Secret and upgrade; until both match, publishing and managing access tokens
fail (`503`); calls through the gateway, with sign-in tokens or access tokens, keep working.

LiteLLM's passwords: [litellm.md](litellm.md#passwords). Kubeflow's (oauth2-proxy, Pipelines' MySQL and
artifact store), written by its install script: [kubeflow.md](kubeflow.md#secrets); after an install from before
the random credentials, [reset Pipelines' data](kubeflow.md#reset-pipelines-data).

## API gateway and access tokens

Publishing services, access tokens, limits and the Playground: [gateway.md](gateway.md). On a running install:

| Task | How |
| --- | --- |
| Stop a program at once | Revoke its access token in the app (*Access tokens*; a Catalyx admin sees every token): no new JWT, and the gateway refuses its current ones within seconds |
| A program's secret leaked | *New secret* on its access token: the old secret stops at once; give the program the new one |
| Stop everything a person made | Disable the person in Keycloak: within 5 minutes the API revokes their access tokens, with the reason |
| See who called what | `kubectl -n ai-platform-poc logs deploy/catalyx-gateway`: one JSON line per request with the calling client (`azp`, `cred-<name>` for an access token), the user's ID (`sub`), service, status and time |
| See what the API did | `kubectl -n ai-platform-poc logs deploy/catalyx-api`: tokens made, given a new secret, revoked (and why), services published |
| See failed token requests | Realm `catalyx` → Events → User events, type `CLIENT_LOGIN_ERROR` (a wrong secret, a revoked token) |
| Gateway health | Connected systems in the admin console; `GET /ready` on port 8081 of each gateway pod |

## Permissions

Granting permissions, making admins, audit and adding roles: [access.md](access.md).

## Backups (in-chart Postgres)

CronJob `catalyx-postgres-backup` runs `pg_dump --format=custom` every night (`backup.schedule`)
into PVC `catalyx-postgres-backup` and deletes dumps older than `backup.keepDays`. The PVC is
kept on `helm uninstall`. The Postgres pod mounts the same PVC at `/backup`, which binds it at
install time and lets you restore from there; the backup job runs on the Postgres node, so a
ReadWriteOnce volume works on any storage. Copy dumps off the cluster with your backup tooling.

```bash
NS=ai-platform-poc
# back up now
kubectl -n $NS create job backup-manual-$(date +%s) --from=cronjob/catalyx-postgres-backup
# list
kubectl -n $NS exec catalyx-postgres-0 -- ls -l /backup

# restore: stop Keycloak, restore, start Keycloak
kubectl -n $NS scale deploy/catalyx-keycloak --replicas=0
kubectl -n $NS exec catalyx-postgres-0 -- pg_restore -U keycloak -d keycloak --clean --if-exists --no-owner /backup/<file>.dump
kubectl -n $NS scale deploy/catalyx-keycloak --replicas=<keycloak.replicas>
```

With workspaces on, the job also dumps the `catalyx` database, to `catalyx-<time>.dump` beside
`keycloak-<time>.dump`. Restore it the same way, with the API and the reconciler stopped:

```bash
kubectl -n $NS scale deploy/catalyx-api deploy/catalyx-workspaces --replicas=0
kubectl -n $NS exec catalyx-postgres-0 -- pg_restore -U keycloak -d catalyx --clean --if-exists --no-owner --role=catalyx /backup/catalyx-<time>.dump
kubectl -n $NS scale deploy/catalyx-api --replicas=<api.replicas>
kubectl -n $NS scale deploy/catalyx-workspaces --replicas=<workspaces.replicas>
```

The reconciler then makes every workspace's Kubernetes objects again from the database and Keycloak. The
notebooks' volumes are not in these dumps: they are PVCs labelled `catalyx.io/backup=true` in the workspace
namespaces, for the platform's volume backups (OADP/Velero).

With `externalDatabase` there is no backup job: use the managed service's backups (snapshots, PITR).

## External database

Set `postgres.enabled: false` and `externalDatabase` (host, port, database, user, `sslMode`,
default `require`). The database and user must exist; the password is `database-password` in
the passwords Secret. No Postgres pod, PVC, NetworkPolicy or backup job is created. With workspaces,
the DBA also makes the database `workspaces.database.name` owned by `workspaces.database.user` on the
same server (password: `catalyx-database-password`); Catalyx makes its tables itself.

## Metrics

Keycloak serves Prometheus metrics on its management port: Service `catalyx-keycloak-management`,
port `management` (9000), path `/metrics` (cluster-internal, never routed). The API gateway serves Envoy's
metrics at `/stats/prometheus` on port 8081 of each pod (requests, status codes, rate-limited and
authorization counts per route). The workspaces reconciler serves its own at `/metrics` on port 8081 of
`catalyx-workspaces` pods (below). Point your Prometheus at them; the chart ships no ServiceMonitor.

## Workspaces

With `workspaces.enabled` (D57, [workspaces.md](workspaces.md)):

- **Health.** `catalyx-workspaces` answers `/healthz` and `/readyz` (the database) on port 8081. One
  replica is the leader (Lease `catalyx-workspaces`); `catalyx_workspaces_leader` is 1 there. A
  workspace it cannot finish is shown as *Needs attention* in Console → Workspaces, with the reason.
- **Metrics.** `catalyx_workspaces_reconcile_runs_total`, `catalyx_workspaces_reconcile_errors_total`,
  `catalyx_workspaces_last_success_timestamp_seconds`, `catalyx_workspaces_objects_repaired_total`,
  `catalyx_workspaces_awaiting_deletion`, `catalyx_workspaces{state="ready|creating|failed|archived|…"}`.
- **Alerts** worth having (Prometheus rule expressions):

  ```text
  time() - catalyx_workspaces_last_success_timestamp_seconds > 600   # the reconciler stopped working
  catalyx_workspaces{state="failed"} > 0                             # a workspace needs attention
  catalyx_workspaces_awaiting_deletion > 0                           # for 30d: decide, or keep with a note
  ```

- **Nothing is deleted on its own.** Leavers and archived teams wait in Console → Workspaces → Awaiting
  deletion; only an admin deletes (typing the name and a reason). The audit tab lists every decision.
- **Turning it off** (`workspaces.enabled: false`) removes the reconciler and the screens; the workspaces,
  notebooks and volumes stay as they are in Kubernetes.

## Configuration

Non-secret settings live in ConfigMaps that pods read with `envFrom`: `catalyx-database` (standard
libpq `PG*` variables), `catalyx-keycloak-config`, `catalyx-api-config`, `catalyx-web-config`,
`catalyx-gateway-config`, `catalyx-keycloak-realm`. Passwords only in the Secret. Pods restart when their ConfigMap changes
(checksum annotations).
