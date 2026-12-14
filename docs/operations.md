# Operations

## Passwords

Static defaults live in `charts/catalyx/values.yaml` under `passwords`; an environment file
overrides them. The chart writes them to Secret `catalyx-secrets`.

| Key | Used by |
|---|---|
| `passwords.postgres` | Postgres user `keycloak` (Keycloak's database login) |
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

# then set the same values in values-<env>.yaml and run the usual helm upgrade --install
```

`passwords.keycloakBootstrap` needs no migration: it is only used on a fresh database.
