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
(POC) the chart writes the static defaults from `values.yaml` to Secret `catalyx-secrets`:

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
| Gateway health | Systems in the app and the admin console (`GET /api/systems`); `GET /ready` on port 8081 of each gateway pod |

## Permissions

Granting permissions, making admins, audit and adding roles: [access.md](access.md).

## Backups (in-chart Postgres)

CronJob `catalyx-postgres-backup` runs `pg_dump --format=custom` every night (`backup.schedule`)
into PVC `catalyx-postgres-backup` and deletes dumps older than `backup.keepDays`. The PVC is
kept on `helm uninstall`. The Postgres pod mounts the same PVC at `/backup`, which binds it at
install time and lets you restore from there; the backup job runs on the Postgres node, so a
ReadWriteOnce volume works on any storage. Copy dumps off the cluster with your backup tooling. LiteLLM's database has its own nightly backup in its
namespace, the same way ([litellm.md](litellm.md#backup-and-restore)).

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

**Check a backup without touching the database** (once after install, then now and again: a backup nobody
has restored is not known to work). It restores the newest dump into a scratch database, counts
Keycloak's users there and drops it again:

```bash
NS=ai-platform-poc
F=$(kubectl -n $NS exec catalyx-postgres-0 -- sh -c 'ls -t /backup/keycloak-*.dump | head -1')
kubectl -n $NS exec catalyx-postgres-0 -- createdb -U keycloak restore_check
kubectl -n $NS exec catalyx-postgres-0 -- pg_restore -U keycloak -d restore_check --no-owner --exit-on-error "$F"
kubectl -n $NS exec catalyx-postgres-0 -- psql -U keycloak -d restore_check -tAc 'select count(*) from user_entity'
```

```bash
kubectl -n ai-platform-poc exec catalyx-postgres-0 -- dropdb -U keycloak restore_check
```

With `externalDatabase` there is no backup job: use the managed service's backups (snapshots, PITR).

## External database

Set `postgres.enabled: false` and `externalDatabase` (host, port, database, user, `sslMode`,
default `require`). The database and user must exist; the password is `database-password` in
the passwords Secret. No Postgres pod, PVC, NetworkPolicy or backup job is created. With workspaces,
the DBA also makes the database `workspaces.database.name` owned by `workspaces.database.user` on the
same server (password: `catalyx-database-password`); Catalyx makes its tables itself.

## Logs

Every component writes **one JSON object per line on stdout** (D58). The app's charts only write them;
`addons/observability/chart` (D59, [observability.md](observability.md)) collects them on every node with
Fluent Bit, keeps them 30 days in Loki, shows them in Grafana (dashboard *Catalyx logs*) and can forward them
to the company's SIEM. Any other collector works too: the lines are plain stdout. Without one,
`oc logs` / `kubectl logs` shows what the pods still have.

| Component | Lines | Level |
| --- | --- | --- |
| API `catalyx-api` | `target` `catalyx::http`: one per request (below); `catalyx::audit`: changes people make (services published, approved, removed; access tokens made, renewed, revoked, deleted; every workspace change); `catalyx_api::*`: the rest | `api.logLevel` |
| Reconciler `catalyx-workspaces` | What it made, grew, repaired or deleted, leadership changes, errors per workspace | `workspaces.logLevel` |
| Sample app `catalyx-hello` | One per request, like the API | `api.logLevel` |
| Gateway `catalyx-gateway` | Access log (`target` `envoy.access`): timestamp, method, path, status, `flags` and `detail` (why Envoy refused), service, the token's client (`client`), subject and id, duration, `request_id`, `remote`. Envoy's own log: `target` `envoy.*` | `gateway.logLevel` (its own log; the access log is always on) |
| Web `catalyx-web` | nginx access log (`target` `nginx.access`): method, path without the query string, status, bytes, `duration_s`, `request_id`, `remote`, `user_agent`. Health checks are not logged | — |
| Keycloak `catalyx-keycloak` | Keycloak's JSON log; sign-ins and token grants (`loggerName` `org.keycloak.events`, `type="LOGIN"`, `"CLIENT_LOGIN"`, ...) at info, failed ones (`LOGIN_ERROR`, ...) at warn; admin changes (`operationType`, `resourceType` such as `CLIENT_ROLE_MAPPING` or `GROUP_MEMBERSHIP`, `resourcePath`, the admin's `userId`, `ipAddress`, and `representation`: the changed object, e.g. the role's name, secrets masked) at info. A few plain lines at start, before Keycloak's logging begins | `keycloak.logLevel` |
| LiteLLM `catalyx-litellm` | LiteLLM's JSON log (`JSON_LOGS`); prompts and answers are not logged at info | — |
| PostgreSQL | PostgreSQL's own text lines (its JSON log writes only to files) | — |

The API's line for a request:

```json
{"timestamp":"2026-12-17T17:40:18.49Z","level":"INFO","message":"request","status":409,"duration_ms":12,
 "path":"/api/v1/workspaces/dev1/notebooks","remote":"10.1.2.3","target":"catalyx::http",
 "span":{"request_id":"support-case-42","method":"POST","route":"/api/v1/workspaces/{ws}/notebooks",
         "user":"dev1","client":"catalyx-web","refused":"limit cpu_per_notebook","name":"request"}}
```

- **Request id.** Each answer of the API carries `x-request-id`: the caller's own when it is a plain token
  (letters, digits, `-_.:`, at most 64), otherwise a new one. Every API line written during that request has
  it in `span.request_id`. The web app shows it with server errors ("reference ..."): search for it.
- **Levels.** `info` in production. `debug` or `trace` only for a short look at a problem, then back
  (`helm upgrade ... --set api.logLevel=debug`; the pods restart). A 5xx answer is logged at `warn`.
- **Never logged:** tokens, secrets, passwords, query strings, request and answer bodies. Logged on purpose,
  for security: usernames, client IDs, client addresses (`X-Forwarded-For` as the ingress controller set it).
  Treat the log store like the audit trail: personal data, access limited, retention by your policy.
- **Useful searches:** `target="catalyx::audit"` (who changed what); `target="catalyx::http" and status>=500`;
  Keycloak `type="LOGIN_ERROR"` (failed sign-ins); the gateway's `status=429` (rate limits) and `401/403`
  with `detail`.

### What is recorded, and where

Every line below is on stdout, so it is also in Loki (30 days, Grafana → *Catalyx logs*) and, when set, in
the SIEM ([observability.md](observability.md#send-logs-to-the-siem), whose MSGID is the `target` or
`loggerName` here). Some records are also kept by the component itself.

| What happened | Who records it | In the log | Also kept in |
| --- | --- | --- | --- |
| Someone signs in, fails to sign in, signs out | Keycloak | `org.keycloak.events`: `type="LOGIN"`, `"LOGIN_ERROR"` (warn), `"LOGOUT"`, with user, client, IP | — |
| A program gets a JWT with an access token | Keycloak | `org.keycloak.events`: `type="CLIENT_LOGIN"`, `"CLIENT_LOGIN_ERROR"` | Keycloak's database, 90 days (the app's *last used*) |
| An admin grants or removes a role, changes a group, a user or a client | Keycloak | `org.keycloak.events`: `operationType`, `resourceType`, `resourcePath`, `representation` (the role's name); the admin by `userId`, and `realmName` is the realm the admin signed in to | Keycloak's database, 90 days, with the details (the *catalyx* realm's console → Events → Admin events) |
| A service is asked for, approved or removed | API | `catalyx::audit` | Keycloak (the client `svc-<name>` and its attributes) |
| An access token is made, given a new secret, revoked (also by Catalyx when its owner loses access), disabled when it expires, or deleted | API | `catalyx::audit` | Keycloak (the client `cred-<name>`) |
| A workspace, notebook, plan, member, exception, image or setting changes; a deletion is asked, approved or refused | API, reconciler | `catalyx::audit` (actor, action, object, detail) | Database `catalyx`, table `audit`, kept until removed by hand and backed up nightly; Console → Workspaces → *Audit* (`GET /api/v1/admin/audit`) |
| Every API request, refusals with their reason | API | `catalyx::http`: request id, route, status, user, client, `refused` | — |
| Every call through the gateway, refusals with their reason | Gateway | `envoy.access`: service, status, `detail`, the token's client and subject | — |
| Every page and file of the web app | Web | `nginx.access` | — |
| A model call | LiteLLM | LiteLLM's own log lines | LiteLLM's database and admin UI (spend per key, model and user) |
| A request to Kubeflow | oauth2-proxy | Its own request lines (text), with the user | — |
| The nightly database backup | Backup CronJob | `wrote <file> (<size>)` | The backup PVC (`keepDays`); alert *BackupNotDone* when a run fails or does not start ([observability.md](observability.md#use-it)) |
| `oc` / `kubectl` changes to our objects | OpenShift's API server | Not collected by Catalyx | OpenShift's own API audit log (the platform team's; ask whether it reaches the SIEM) |

## Metrics

Keycloak serves Prometheus metrics on its management port: Service `catalyx-keycloak-management`,
port `management` (9000), path `/metrics` (cluster-internal, never routed). The API gateway serves Envoy's
metrics at `/stats/prometheus` on port 8081 of each pod (requests, status codes, rate-limited and
authorization counts per route). The workspaces reconciler serves its own at `/metrics` on port 8081 of
`catalyx-workspaces` pods (below). The API and the sample app hello serve theirs at `/metrics` on port
8081 (D62): `catalyx_http_requests_total` (by `route` template, `method`, `status`),
`catalyx_http_request_duration_seconds` (a histogram by route and method) and, on the API,
`catalyx_build_info` (version and commit). An unknown path counts as route `unmatched`, an unusual method as
`other`, so a caller cannot add labels. Each of these pods carries the annotations `prometheus.io/scrape`,
`prometheus.io/port` and `prometheus.io/path`; `addons/observability/chart` scrapes them (D59,
[observability.md](observability.md)), and so can any Prometheus that reads them. The chart ships no
ServiceMonitor (no CRDs).

## Is everything up

`GET /api/systems` (D71; the app's systems page) says for each system the platform runs on whether it works:
the API, Keycloak, the gateway, PostgreSQL, Kubernetes, Kubeflow, model serving, LiteLLM, observability.
An admin's answer carries, per system, the address that was asked and the error text. `off` is not a fault:
that system is not part of the install, or the API cannot check it there
([what each check asks](architecture.md#api-catalyx-api)). The answer is up to 15 s old. When a check starts
to fail the API logs one line at `warn` (`system check failed`, with `system` and `error`), and one at `info`
when it passes again; Prometheus' alerts ([observability.md](observability.md)) stay the way to be told,
this page is where to look.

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
