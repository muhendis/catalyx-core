# Access: roles and permissions

Who may do what in Catalyx, how admins grant and revoke access, and how developers add a new permission.

Access is managed in **Keycloak**, realm `catalyx`. Every role is a **client role of `catalyx-api`**.
Keycloak puts the user's roles into their token, and the API checks them on every request
(`resource_access.catalyx-api.roles`). Decision: D34 in [decisions.md](decisions.md).

## Roles today

| Role | Gives | API endpoint that requires it |
| --- | --- | --- |
| `catalyx-developer` | The app: chat, approvals, workspaces, deployments, access tokens and the Playground. **Includes `invoke` of `svc-hello`**, so every developer may call the sample app hello through the gateway | `GET /api/core/status`, `/api/credentials` |
| `catalyx-admin` | The admin console (platform overview, connected systems, platform screens). **Includes `catalyx-developer`** (a composite role): an admin also works as a developer | `GET /api/admin/status` (and everything `catalyx-developer` allows) |
| `catalyx-model-host` | Permission to host models (the model features will require it) | `GET /api/models/status` |

A user can have any combination. A user with none sees "No access" after signing in.

Services published behind the API gateway have a role each: `invoke` of the Keycloak client `svc-<name>`
(published from the app; whoever asked to publish it gets it) or of the client named in `values.yaml`.
Approving a service published through the API is a Catalyx admin's job (`POST /api/gateway/services/<name>/approve`). Granting and revoking it works the same way as below; [gateway.md](gateway.md) has the details.

Programs get access with an **access token** that a developer makes in the app for apps they may call
themselves (a Catalyx admin: any app). It stops working on its own within 5 minutes when its owner is
disabled or deleted, loses `invoke` of one of its apps, or (for a token an admin made) loses `catalyx-admin`;
so taking a role from a person also takes it from their programs ([gateway.md](gateway.md#access-tokens)).
An access token is a Keycloak client `cred-<name>` whose program gets its JWTs with the OAuth2 client
credentials grant (D48).

## Who is who

| Person | Is | Can |
| --- | --- | --- |
| User | An account in realm `catalyx` | Sign in; use what their roles allow |
| Catalyx admin | A member of group `catalyx-admins` | Everything a developer can; the admin console; grant and revoke roles of users in realm `catalyx` |
| Super admin | `catalyx-kc-admin` in realm `master` (password in the passwords Secret) | Everything in Keycloak: make Catalyx admins, create roles, change the realm |
| The Catalyx API | The service account of client `catalyx-api` (secret `api-client-secret`) | Manage clients and users of realm `catalyx` (`manage-clients`, `view-clients`, `query-clients`, `manage-users`, `view-users`, `query-users`) and read the login events (`view-events`): it keeps published services (`svc-*`) and access tokens (`cred-*`), checks their owners and shows when each token last got a JWT. It acts only on requests the API has allowed |

The group `catalyx-admins` gives its members the `catalyx-admin` role and these Keycloak rights, in realm
`catalyx` only: `view-users`, `query-users`, `query-groups`, `manage-users`, `view-clients`, `query-clients`.
It cannot create roles or change clients; that stays with the super admin.

## Grant or revoke a permission

As a Catalyx admin:

1. Open `https://<identity address>/admin/catalyx/console/` (the admin console's *Open Keycloak admin console*
   button goes there) and sign in with your own Catalyx account.
2. Users → the user → Role mapping → Assign role → filter by clients → `catalyx-api` → choose the role
   (for example `catalyx-model-host`) → Assign.
3. To revoke: Role mapping → select the role → Unassign.

The change applies at the user's next token refresh, within 5 minutes (access tokens live 5 minutes; the web UI
refreshes them by itself). Signing out and in again applies it at once.

## Make someone a Catalyx admin

As the super admin:

1. Open `https://<identity address>/admin` and sign in as `catalyx-kc-admin`.
2. Switch to realm `catalyx` → Users → the user → Groups → Join group → `catalyx-admins`.

To remove an admin, leave the group in the same place.

## Audit

Keycloak records every change as an admin event: who, what, when, from which address. They are kept 90 days.
See them in realm `catalyx` → Events → Admin events. A role grant shows as `CREATE` on `CLIENT_ROLE_MAPPING`,
a revoke as `DELETE`. Changes the API makes (a published service, an access token made or revoked) show with
the API's service account as the actor; who asked is in the client's attributes (`owner`, `revokedBy`).

Login events (`CLIENT_LOGIN`, `CLIENT_LOGIN_ERROR`, also 90 days) record every JWT issued to a client, each
access token's included (that is its *last used*), and every refused attempt, such as a wrong secret. The gateway logs every call with the caller's client and user ID
(`kubectl logs deploy/catalyx-gateway`).

## Workspace teams

Team workspaces (D57) take their members from Keycloak groups, not roles: `/teams/<team>/lead`,
`/teams/<team>/member` and `/teams/<team>/viewer` (Kubeflow's `kubeflow-admin`, `kubeflow-edit` and
`kubeflow-view` in the team's namespace). An admin makes a team in Console → Workspaces with its first
lead; leads add and remove members in the app (Workspaces → Members), and an admin can do the same in
Keycloak's console. Changes reach Kubeflow within one reconcile run (30 s). A member needs an email in
Keycloak: Kubeflow knows people by it. Everyone with `catalyx-developer` gets a personal workspace on
their first visit. A person disabled or deleted in Keycloak loses access at once; their data waits for an
admin ([workspaces.md](workspaces.md#nothing-is-deleted-without-an-admin)).

## Apps that sign in with Keycloak

Kubeflow, LiteLLM (D50) and Grafana (D59) use the same realm `catalyx`, so people sign in once. Their Keycloak clients are
kept by the Catalyx chart: after every install or upgrade its admin Job creates or updates them, and removes
a client whose address is not set.

| Client | Created when | Redirect | Secret (Catalyx Secret key) | Who gets in |
| --- | --- | --- | --- | --- |
| `kubeflow` | `hosts.kubeflow` is set | `https://<hosts.kubeflow>/oauth2/callback` | `kubeflow-client-secret` | Every user of the realm with an email address. What they may do is Kubeflow's own access (profiles and contributors) |
| `litellm` | `hosts.litellm` is set | `https://<hosts.litellm>/sso/callback` | `litellm-client-secret` | Members of `catalyx-admins` only, as LiteLLM proxy admins ([litellm.md](litellm.md#sign-in-with-keycloak)) |
| `grafana` | `hosts.grafana` is set | `https://<hosts.grafana>/login/generic_oauth` | `grafana-client-secret` | Members of `catalyx-admins` as Grafana admins, and of the observability chart's `keycloak.viewerGroup` (if set) as viewers; nobody else ([observability.md](observability.md)) |

All are confidential clients with the standard (authorization code) flow and a `groups` mapper, so their
tokens carry the user's groups by name (for example `"groups": ["catalyx-admins"]`). The Job sets the
secret from the Catalyx Secret on every run; change it there, upgrade, then give the app the same value
(LiteLLM: `passwords.ssoClientSecret`; Grafana: the observability chart's `passwords.ssoClientSecret`; Kubeflow: Secret `catalyx-kubeflow-oidc` in namespace
`oauth2-proxy`). A client created by hand with one of these names is taken over by the Job.

## MVP limit

Keycloak's `manage-users` right lets a Catalyx admin assign **any** role of the realm to a user,
`catalyx-admin` included. Keycloak cannot narrow it to "only these roles" without its fine-grained
permission features. So:

- Keep `catalyx-admins` small.
- Review the admin events.

Later, a screen in the Catalyx admin console will grant only allowed permissions through the API, and admins
will no longer need Keycloak's console. The roles stay the same, so nothing has to be migrated.

## Add a new permission

A new permission is a new client role of `catalyx-api`, plus a check in the API. Example: a permission
`catalyx-dataset-upload` for a new endpoint `POST /api/datasets`.

### 1. Choose the name

- Prefix `catalyx-`, lowercase, words joined with `-`.
- Name what it allows (`catalyx-model-host`), not who gets it (`catalyx-ml-team`).
- One role per permission. Combine them on users or groups, not in the role.

### 2. Add the role to the realm file

In [`core/chart/files/realm-catalyx.json`](../core/chart/files/realm-catalyx.json), under
`roles.client.catalyx-api`:

```json
{
  "name": "catalyx-dataset-upload",
  "description": "May upload datasets (POST /api/datasets). Granted per user by a Catalyx admin"
}
```

The description shows in Keycloak's console, where admins choose roles: say what it allows and which
endpoint needs it.

Also, only if they apply:

- Every Catalyx admin should have it: add it to group `catalyx-admins` under `clientRoles.catalyx-api`.
- A test user should have it from the start: add it to that user's `clientRoles.catalyx-api`. Test users exist
  only with `testUsers=true`.

### 3. Check the role in the API

In [`core/api/src/auth.rs`](../core/api/src/auth.rs), next to the other roles:

```rust
/// Permission to upload datasets. Granted per user in Keycloak by a Catalyx admin.
pub const ROLE_DATASET_UPLOAD: &str = "catalyx-dataset-upload";
```

In [`core/api/src/main.rs`](../core/api/src/main.rs), the route and the handler. The first line of the handler is the
check: `AuthUser` validates the token, `require` returns `403` without the role.

```rust
.route("/api/datasets", post(upload_dataset))

async fn upload_dataset(user: AuthUser) -> Result<Json<Value>, ApiError> {
    user.require(ROLE_DATASET_UPLOAD)?;
    // ...
}
```

Every endpoint takes `AuthUser` and calls `require` before doing anything. An endpoint without `AuthUser`
is open to anyone.

### 4. Show it in the web UI (optional)

The web UI reads the roles from the token with `rolesFromToken` in [`core/web/src/auth.ts`](../core/web/src/auth.ts)
and decides what to show, as [`core/web/src/App.tsx`](../core/web/src/App.tsx) does for the panels. This is display
only: the API's check is the security.

### 5. Test it

In [`core/tests/acceptance/api.sh`](../core/tests/acceptance/api.sh), follow the `catalyx-model-host` tests: a user
without the role gets `403`; an admin grants it through Keycloak's admin API; a new token gets `200`; the
admin revokes it; a new token gets `403` again. See [development.md](development.md#tests).

### 6. Create the role in every running Keycloak

Keycloak imports the realm file only when the realm does not exist yet. On every cluster that already runs
Catalyx, the super admin creates the role too, either in the console or with one command.

In the console: `https://<identity address>/admin` as `catalyx-kc-admin` → realm `catalyx` → Clients →
`catalyx-api` → Roles → Create role → name and description from step 2.

With `kcadm.sh` in the Keycloak pod:

```bash
kubectl -n ai-platform-poc exec -it deploy/catalyx-keycloak -- bash -c '
  kc() { /opt/keycloak/bin/kcadm.sh "$@" --config /tmp/kcadm.config; }
  kc config credentials --server http://localhost:8080 --realm master --user catalyx-kc-admin --password "<admin password>"
  API=$(kc get clients -r catalyx -q clientId=catalyx-api --fields id --format csv --noquotes)
  kc create clients/$API/roles -r catalyx -s name=catalyx-dataset-upload \
    -s "description=May upload datasets (POST /api/datasets). Granted per user by a Catalyx admin"
  # only if every Catalyx admin should have it:
  # kc add-roles -r catalyx --gname catalyx-admins --cclientid catalyx-api --rolename catalyx-dataset-upload
  rm -f /tmp/kcadm.config'
```

Check it: `kc get clients/$API/roles -r catalyx --fields name --format csv --noquotes` lists the roles.

### 7. Ship it

Build the images (the build scripts write their commit tags into `values.yaml`), run the install command, run the
tests. Then add the role to [Roles today](#roles-today) on this page.

Order on a live cluster: create the role in Keycloak (step 6) before or with the API that requires it.
Until an admin grants it, the new endpoint answers `403` to everyone, which is the safe default.

## Remove a permission

1. Remove the check and the endpoint from the API, and the role from the realm file.
2. Ship the API.
3. As the super admin, delete the role in every running Keycloak: Clients → `catalyx-api` → Roles → the role
   → Delete. This also removes it from every user and group.

## Changing the realm on a live install

Everything in [`realm-catalyx.json`](../core/chart/files/realm-catalyx.json) is imported only on
Keycloak's first start, when the realm does not exist yet. On a running install, a change to the file does
nothing by itself. Apply the same change to the running realm as the super admin, in the console or with
`kcadm.sh` as in [step 6](#6-create-the-role-in-every-running-keycloak). Keep the file and the running realms
the same, so a new cluster starts exactly like the old ones.

Two examples of what this covers: a new role (above), and a new app address, which needs the client
`catalyx-web`'s *Valid redirect URIs* and *Valid post logout redirect URIs* set to `https://<new app address>/*`.

A realm imported before 2026-12-15 also needs what came with the API gateway (the first realms were changed
this way):

| Change | Decision |
| --- | --- |
| Client `catalyx-api`: *Client authentication* on, *Service accounts roles* on, its secret = `api-client-secret`, default client scope `kc-admin-api`; its service account gets the realm-management roles above | D42 |
| Client `svc-hello` with role `invoke`; `catalyx-developer` includes it (composite) | D44 |
| Events: save events on, types `CLIENT_LOGIN` and `CLIENT_LOGIN_ERROR`, expiry 90 days | D43 |
| Client `catalyx-acceptance-service` removed (test clusters) | 2026-12-15 |
| The service account of `catalyx-api` gets realm-management `view-events` | D48 |

On a test cluster there is a shortcut: uninstall, delete the PostgreSQL PVC, and install again; the realm is
then imported fresh. This deletes all users and data.
