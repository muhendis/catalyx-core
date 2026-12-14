# Operations

## Passwords

Production: create the Secret yourself (Vault, External Secrets, Sealed Secrets, ...) and set
`passwords.existingSecret` to its name. Keys:

| Secret key | Used by |
|---|---|
| `database-password` | Database user (`keycloak`, or `externalDatabase.user`) |
| `keycloak-admin-password` | Keycloak admin console, user `catalyx-kc-admin` (master realm) |
| `keycloak-bootstrap-password` | Temporary admin `bootstrap-admin`; the admin Job deletes it after install |
| `test-password` | Test users, only with `testUsers: true` |

The install fails early if that Secret exists but lacks a key. Without `existingSecret`
(laptop, POC) the chart writes the static defaults from `values.yaml` to Secret `catalyx-secrets`:

| Value | Used by |
|---|---|
| `passwords.database` | Database user `keycloak` (Keycloak's database login) |
| `passwords.keycloakAdmin` | Keycloak admin console, user `catalyx-kc-admin` (master realm) |
| `passwords.keycloakBootstrap` | Temporary admin `bootstrap-admin`; the admin Job deletes it after install |
| `passwords.testUsers` | `dev1`, `admin1`, `both1`, `norole1` (only with `testUsers: true`) |

Postgres and Keycloak store a password when they first start, so on an existing install
changing the value alone is not enough. Change it in the running service first, then in the
values file, then upgrade (Keycloak restarts because the pod carries a checksum of the passwords):

```bash
NS=ai-platfom-poc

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

`passwords.keycloakBootstrap` needs no migration: it is only used on a fresh database.

## Permissions

Access is managed in Keycloak, realm `catalyx`. A permission is a client role of `catalyx-api`; the API reads
it from the user's token. Today there is one permission: `catalyx-model-host` (may host models).

**Who can grant permissions:** members of the group `catalyx-admins`. The group gives the `catalyx-admin`
role (Admin panel) and these Keycloak rights in the `catalyx` realm only: `view-users`, `query-users`,
`query-groups`, `manage-users`, `view-clients`, `query-clients`.

**Make someone a Catalyx admin** (super admin `catalyx-kc-admin`):
1. Open `https://<identity address>/admin` and sign in as `catalyx-kc-admin`.
2. Switch to realm `catalyx` → Users → the user → Groups → Join group → `catalyx-admins`.

**Grant or revoke a permission** (Catalyx admin):
1. Open `https://<identity address>/admin/catalyx/console/` (the Admin panel links to it) and sign in with
   your own Catalyx account.
2. Users → the user → Role mapping → Assign role → filter by clients → `catalyx-api` → `catalyx-model-host` → Assign.
   To revoke: select the role in Role mapping → Unassign.
3. The change applies at the user's next token refresh, within 5 minutes (the web UI refreshes by itself).

**Audit:** Keycloak records every change as an admin event (who, what, when, from which address), kept for
90 days: realm `catalyx` → Events → Admin events.

**MVP limit:** `manage-users` lets a Catalyx admin assign any role of the realm to a user, `catalyx-admin`
included. Keep the group small; the admin events show every assignment. A Catalyx console that grants only
allowed permissions through the API replaces this later (decision D34).

**Changing the realm on a live install:** `files/realm-catalyx.json` is imported only on the first start.
Apply the same change to the running realm, e.g. with `kcadm.sh` in the Keycloak pod, as was done for this
permission (decision D34).

## Backups (in-chart Postgres)

CronJob `catalyx-postgres-backup` runs `pg_dump --format=custom` every night (`backup.schedule`)
into PVC `catalyx-postgres-backup` and deletes dumps older than `backup.keepDays`. The PVC is
kept on `helm uninstall`. The Postgres pod mounts the same PVC at `/backup`, which binds it at
install time and lets you restore from there; the backup job runs on the Postgres node, so a
ReadWriteOnce volume works on any storage. Copy dumps off the cluster with your backup tooling.

```bash
NS=ai-platfom-poc
# back up now
kubectl -n $NS create job backup-manual-$(date +%s) --from=cronjob/catalyx-postgres-backup
# list
kubectl -n $NS exec catalyx-postgres-0 -- ls -l /backup

# restore: stop Keycloak, restore, start Keycloak
kubectl -n $NS scale deploy/catalyx-keycloak --replicas=0
kubectl -n $NS exec catalyx-postgres-0 -- pg_restore -U keycloak -d keycloak --clean --if-exists --no-owner /backup/<file>.dump
kubectl -n $NS scale deploy/catalyx-keycloak --replicas=<keycloak.replicas>
```

With `externalDatabase` there is no backup job: use the managed service's backups (snapshots, PITR).

## External database

Set `postgres.enabled: false` and `externalDatabase` (host, port, database, user, `sslMode`,
default `require`). The database and user must exist; the password is `database-password` in
the passwords Secret. No Postgres pod, PVC, NetworkPolicy or backup job is created.

## Metrics

Keycloak serves Prometheus metrics on its management port: Service `catalyx-keycloak-management`,
port `management` (9000), path `/metrics` (cluster-internal, never routed). Point your Prometheus
at it; the chart ships no ServiceMonitor.

## Configuration

Non-secret settings live in ConfigMaps that pods read with `envFrom`: `catalyx-database` (standard
libpq `PG*` variables), `catalyx-keycloak-config`, `catalyx-api-config`, `catalyx-web-config`,
`catalyx-keycloak-realm`. Passwords only in the Secret. Pods restart when their ConfigMap changes
(checksum annotations).
