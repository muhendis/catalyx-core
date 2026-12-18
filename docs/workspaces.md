# Workspaces: notebooks from Catalyx, for people and teams

**Status (2026-12-17): approved (D57), phase 1 built, not yet run on a cluster.** The API and reconciler
(`core/api/src/workspaces/`), the chart (`workspaces.enabled`, off by default), the rights and admission
policies (`addons/kubeflow/overlay/catalyx-workspaces.yaml`) and the screens (Workspaces, Console →
Workspaces) are in Git and pass the static checks: 28 API tests (with PostgreSQL), 52 policy cases in a
Kubernetes 1.31 API server, and a browser walk of both screens against sample answers. Phase 1 is done
when `core/tests/acceptance/workspaces.sh` passes on the test cluster. Where the build differs from the
first design, this page says so ("as built").

People open JupyterLab and VS Code notebooks from the Catalyx app, alone or with their team. Catalyx
admins set the limits in the admin console. Kubeflow keeps doing what it already does well: the
notebook controller, the profiles, Pipelines and KServe. Catalyx decides who may have what. Kubernetes,
Kubeflow and LiteLLM enforce it.

## Goals

| Goal | How |
| --- | --- |
| Work alone or as a team | Each person has a **personal workspace**; each team has a **team workspace**. Both are Kubeflow profiles, so each has its own namespace |
| Files outlive notebooks | Each person has a persistent home volume, each team a shared volume, made by Catalyx and never deleted with a notebook: [storage](#persistent-storage) |
| Open notebooks from Catalyx | *Workspaces* screen: pick a workspace, make a notebook (JupyterLab or VS Code), open it in a new tab with the same sign-in |
| Admins set the limits | *Console → Workspaces*: plans, per-team and per-person exceptions, images, totals, every notebook |
| Limits hold even when Catalyx is wrong or bypassed | Hard limits live in Kubernetes (ResourceQuota, an admission policy), not only in Catalyx's code |
| Grows without a redesign | The same plan later sets LiteLLM team budgets (phase 2), and usage reports and GPU requests (phase 3) |
| Production ready | Least privilege, no single point of failure in Catalyx, backed-up state, audit trail, metrics, safe upgrades: [production](#production-readiness) |

Out of scope: one cluster per team, billing, a self-service team sign-up.

## The model

```text
Person (Keycloak user)
 ├─ Personal workspace   ai-platform-poc-u-<user>    owner: the person; nobody else sees it
 └─ Team workspaces      ai-platform-poc-ws-<team>   Keycloak group /teams/<team>
       lead    : manages members, stops and deletes any notebook in the team
       member  : makes, opens, stops their own notebooks; opens the team's
       viewer  : sees the team's notebooks and runs, changes nothing
```

- **A workspace = a Kubeflow profile = a namespace.** Kubeflow separates people by namespace, not by
  person, so this is where isolation comes from. Two teams cannot open each other's notebooks.
- **The personal workspace is made on first use**, not for every Keycloak user. Each Kubeflow profile
  costs two Pipelines Deployments (`ml-pipeline-visualizationserver`, `ml-pipeline-ui-artifact`) and an S3
  user. A thousand people who never open a notebook should not cost a thousand namespaces.
- **The model-serving namespace is not a workspace.** `ai-platform-poc-models` (D64), the Kubeflow profile
  that serves the platform's shared models to LiteLLM, holds no notebooks (its quota refuses them) and the
  reconciler cannot change it. (The first plan adopted the shared profile `ai-platform-poc-kubeflow` as
  team `poc`; D64 turned it into the model-serving namespace instead.)
- **A team is a Keycloak group** under `/teams`, with subgroups `lead`, `member` and `viewer`. Membership
  lives in Keycloak, like every other permission (D34). Catalyx mirrors it into Kubeflow.
- **Models behind LiteLLM live in `ai-platform-poc-models` or in a team workspace**, never in a personal
  one. A model always has a team or the platform that owns it, and it does not disappear when a person
  leaves. Personal workspaces are for trying things.
- **GPUs go to team plans by default.** A personal workspace gets one only through an exception. With 3
  GPUs on the cluster, they have to be shared on purpose.

### Plans and exceptions

A **plan** is a named set of limits, for example *Personal*, *Team standard* and *Team GPU*. Each workspace
has one plan. An admin can add an **exception** for one workspace, or for one person in one workspace.
The person's exception wins over the workspace's, and the workspace's over the plan's.

| Limit | Per | Enforced by |
| --- | --- | --- |
| CPU, memory, GPU and storage in total; number of volumes | Workspace | Kubernetes ResourceQuota, from the profile's `resourceQuotaSpec` |
| Number of notebooks in total | Workspace | ResourceQuota `count/notebooks.kubeflow.org` |
| CPU and memory per notebook; GPU allowed or not, and how many; allowed images | Workspace | ValidatingAdmissionPolicy on `Notebook` (Kubernetes 1.30+, a standard object) and the Catalyx API |
| Notebooks per person, notebooks running per person | Person in a workspace | Catalyx API (Kubernetes has no per-person quota) |
| LLM budget, tokens and requests per minute, allowed models (phase 2) | Workspace | LiteLLM team |

**Start small, grow by setting.** The starting values are deliberately low. Raising them is a change in
the console (plans, exceptions) or in `values.yaml` (replicas, resources), never a redesign. Nothing
in the model depends on the numbers: a plan with 1 CPU and a plan with 64 CPUs and 4 GPUs are the same
kind of object.

Starting values, changed in the console:

| Plan | Notebooks per person | Running per person | Per notebook, at most | GPU | Volumes ([storage](#persistent-storage)) | Workspace total |
| --- | --- | --- | --- | --- | --- | --- |
| Personal | 2 | 1 | 2 CPU, 8 Gi memory | none | home 20 Gi | 2 CPU, 8 Gi, 2 notebooks |
| Team standard | 2 | 1 | 4 CPU, 16 Gi | none | home 20 Gi per member, shared 100 Gi | 8 CPU, 32 Gi, storage = the volumes |
| Team GPU | 2 | 1 | 4 CPU, 32 Gi | 1 per notebook | home 50 Gi per member, shared 200 Gi | 8 CPU, 64 Gi, 1 GPU, storage = the volumes |

A new notebook starts at Kubeflow's own default size, 0.5 CPU and 1 Gi. People choose more up to the
plan's maximum. The quota counts requests, so a notebook that asks for little leaves room for others.

The sum of all workspace totals may be larger than the cluster (overcommit). The ResourceQuota keeps one
workspace from taking everything, but it does not guarantee capacity. A GPU queue can do that later
(phase 3).

### Persistent storage

A notebook's pod can die at any time: a node restarts, the pod is evicted, someone stops the notebook,
idle culling stops it. **A person's files must not go with it.** So volumes belong to the person and the
team, not to a notebook. The reconciler makes them, and they live as long as the workspace or the
membership does. Deleting a notebook never deletes a volume.

| Volume | PVC | Where | Mounted at, in every notebook there | Lives until |
| --- | --- | --- | --- | --- |
| Personal home | `home-<user>` | Personal workspace | `/home/jovyan` | An admin approves its deletion ([no automatic deletion](#nothing-is-deleted-without-an-admin)) |
| Member home in a team | `home-<user>` | Team workspace, one per member | `/home/jovyan` | An admin approves its deletion, after the person left the team |
| Team shared | `team-shared` | Team workspace, one per team | `/home/jovyan/shared` | An admin approves deleting the team workspace |

- **Sizes come from the plan.** An admin can grow a volume in the console, or with an exception, if the
  StorageClass allows expansion. Volumes never shrink. The workspace's ResourceQuota counts every volume
  (`requests.storage`, `persistentvolumeclaims`). That stops a notebook made in Kubeflow's own page from
  adding disks beyond the plan.
- **Notebooks get no disk of their own.** Catalyx mounts the person's home and, in a team, the shared
  volume. Notebooks made in Kubeflow's own page may pick the same volumes, because they exist in the
  namespace.
- **Access modes.** A person's notebooks share their home. A team's notebooks share `team-shared`.
  - On the test cluster (LVMS, one node), every volume is ReadWriteOnce. That works because all the pods
    are on the same node.
  - On a cluster with several nodes, `team-shared` needs a ReadWriteMany StorageClass (for example
    CephFS from OpenShift Data Foundation, or NFS). The console has a setting for that class, and the
    cluster default is used when it is empty. Without ReadWriteMany, the scheduler keeps a team's
    notebooks on the node of the shared volume, and the console says so.
- **Large data and models** still belong in the workspace's S3 prefix (`private/<namespace>/`) and code
  in Git. Volumes are for working files. Every volume is labelled `catalyx.io/backup: "true"`; see
  [Data](#production-readiness).

## Who enforces what

```mermaid
flowchart LR
  subgraph cat["ai-platform-poc (Catalyx)"]
    ui["Web app<br/>Workspaces, Console"] --> api["catalyx-api<br/>roles, per-person limits"]
    api --> db[("PostgreSQL<br/>database catalyx:<br/>plans, workspaces,<br/>exceptions, audit")]
    rec["catalyx-workspaces<br/>reconciler<br/>(no Ingress)"] --> db
  end
  kc["Keycloak<br/>users, /teams groups"]
  api -- "members (scoped)" --> kc
  rec -- "reads members" --> kc
  subgraph k8s["Kubernetes / Kubeflow"]
    prof["Profile + ResourceQuota<br/>RoleBindings, AuthorizationPolicies<br/>istio-cni, nonroot-v2, LimitRange"]
    vap["ValidatingAdmissionPolicy<br/>images, sizes, GPU"]
    nb["Notebook<br/>in the workspace"]
  end
  rec -- "server-side apply" --> prof
  api -- "only Notebooks,<br/>only in workspace namespaces" --> nb
  vap -. "checks every Notebook,<br/>from Catalyx, Kubeflow's page or oc" .-> nb
```

Three rules make it production-grade:

1. **The internet-facing API has few rights.** `catalyx-api` may only manage `Notebook`s, and only in
   workspace namespaces; volumes are the reconciler's. The reconciler grants it that right in each workspace with a RoleBinding.
   Everything powerful (Profiles, RBAC, Istio policies) belongs to `catalyx-workspaces`, a separate
   Deployment with no Service and no Ingress. If the API is compromised, it cannot grant itself more.
2. **Kubernetes holds the runtime truth; Catalyx holds the policy.** Notebooks are not copied into the
   database. Catalyx lists them from Kubernetes by label, so the list is always right, also for notebooks
   made in Kubeflow's own page. The database holds what Kubernetes cannot: plans, exceptions,
   workspace-to-group mapping, the audit trail.
3. **Hard limits do not depend on Catalyx.** ResourceQuota and the admission policy reject a notebook
   that breaks them, whether it comes from Catalyx, Kubeflow's notebooks page or `oc`. Catalyx checks the
   same rules first, only to give a clear message.

## What a workspace is made of

The reconciler makes and keeps these, with server-side apply (field manager `catalyx-workspaces`), and
puts them back if someone changes them:

| Object | Where | Why |
| --- | --- | --- |
| `Profile` (owner = the person; for a team, a placeholder user `catalyx-team-<team>` that no one signs in as, so every member's access comes from the bindings below; an adopted profile keeps its owner), with `resourceQuotaSpec` from the plan | Cluster | Kubeflow makes the namespace, the owner's roles, `default-editor` and `default-viewer`, and its Istio policy |
| RoleBinding + AuthorizationPolicy per member, in the format Kubeflow's KFAM writes (`kubeflow-admin` / `kubeflow-edit` / `kubeflow-view`) | Workspace | Members see the workspace in the Kubeflow dashboard, and may open its notebooks |
| NetworkAttachmentDefinition `istio-cni` | Workspace | The cluster's Istio CNI runs through Multus (D54) |
| RoleBinding `catalyx-scc-nonroot-v2` for `default-editor`, `default` | Workspace | Notebook images run as user 1000; model servers with fixed UIDs (D52) |
| LimitRange `catalyx-default-requests` | Workspace | A ResourceQuota on CPU and memory rejects pods without requests; this gives them defaults |
| RoleBinding `catalyx-api-notebooks` (ClusterRole `catalyx-notebooks`: Notebooks only) | Workspace | Lets the API make notebooks here and nowhere else |
| PVCs `home-<user>` per person or member, `team-shared` per team, sizes from the plan | Workspace | Persistent files that outlive every notebook ([storage](#persistent-storage)) |
| NetworkPolicy + AuthorizationPolicy `catalyx-models-from-litellm` | Team workspaces | Only LiteLLM reaches models (D56) |
| Namespace label `catalyx.io/workspace: personal\|team` | Namespace | The admission policy and the metrics find workspaces by it |

Once a cluster admin installs them (with Kubeflow, in `addons/kubeflow/overlay/`), two cluster-wide objects
apply to every workspace:

- **ValidatingAdmissionPolicy `catalyx-notebooks`**: on `Notebook`s in namespaces labelled
  `catalyx.io/workspace`. The image must be in the allowed list (a ConfigMap the reconciler keeps from the
  console), the resources must stay within the plan's sizes, GPUs only where the namespace label allows them.
  *As built:* the reconciler writes the allowed images and the per-notebook ceiling as annotations on the
  namespace (`catalyx.io/images`, `catalyx.io/max-cpu`, `max-memory`, `max-gpu`; the ceiling is the
  highest of the plan, the workspace's exception and any person's exception). The policy checks every
  container's image, its CPU and memory requests against the ceiling and its limits against 1.2 times
  it (Kubeflow's own limit factor), and its GPUs. Starting and stopping change only annotations, so they
  are never refused. A namespace without the annotations yet refuses notebooks ("not ready").
- **ValidatingAdmissionPolicy `catalyx-workspaces-scope`**: the reconciler's account may only make
  Profiles named `ai-platform-poc-u-*` / `ai-platform-poc-ws-*` (not `ai-platform-poc-models`),
  and may only write in those namespaces. Its ClusterRole is broad by kind; this narrows it by name.

## Flows

### A person makes and opens a notebook

```mermaid
sequenceDiagram
  actor P as Person
  participant W as Catalyx web
  participant A as catalyx-api
  participant D as PostgreSQL
  participant K as Kubernetes
  participant N as Notebook controller
  P->>W: Workspaces → New notebook (workspace, VS Code, 4 CPU, 16 Gi)
  W->>A: POST /api/v1/workspaces/{ws}/notebooks (Bearer token)
  A->>A: token, role catalyx-developer, member of {ws}?
  A->>D: lock (workspace, person), read plan and exceptions
  A->>K: list Notebooks with label catalyx.io/owner=<user id>
  A->>A: within per-person limits, image and size allowed?
  A->>K: create Notebook mounting home-<user> (and team-shared), annotation creator = email
  K->>K: ResourceQuota + admission policy check it again
  A->>D: write audit entry, release lock
  A-->>W: 201, status Starting
  K->>N: Notebook created
  N->>K: StatefulSet, Service, VirtualService /notebook/<ns>/<name>/
  P->>W: Open
  W-->>P: new tab: https://<notebooks host>/notebook/<ns>/<name>/ (D73)
  Note over P: oauth2-proxy → Keycloak (already signed in) →<br/>Kubeflow gateway → the workspace's policy: member?
```

Stop and start set and clear Kubeflow's `kubeflow-resource-stopped` annotation. The pod goes away and
the volumes stay. Delete removes only the Notebook; the person's home and the team's volume stay.

### Why notebooks open on their own address (D73)

*Open* goes to `https://notebooks-<namespace>.<apps-domain>/notebook/<ns>/<name>/`, not to an address
under Catalyx (`catalyx-…`) or Kubeflow (`kubeflow-…`).

In short: a notebook runs code its users write. If it opened on the Catalyx address, a person's code
could take over the Catalyx session of a teammate who opens that notebook, and act with the teammate's
rights. On its own address the browser keeps the two apart, so it cannot. A proxy would not change this:
the browser judges a page only by the address in its address bar.

| Option | Why not, or why |
| --- | --- |
| Under the Catalyx address, through a proxy | Unsafe for the reason above. It would also need a proxy of our own: an Ingress cannot point to another namespace, and the OpenShift router gives a host to one namespace only, unless a router-wide setting changes |
| Inside a Catalyx page (iframe) | Safe, but JupyterLab and VS Code refuse to be framed by another site; every notebook image would need a setting. Fragile |
| Under the Kubeflow address (before D73) | Notebooks share an origin with the Kubeflow dashboard: the same risk, for the Kubeflow session |
| **An address of their own (chosen)** | Notebook code is kept apart from Catalyx and from the Kubeflow dashboard |

How it works: Kubeflow's oauth2-proxy, which already signs Kubeflow in, has a second Ingress,
`catalyx-notebooks`, that serves only `/notebook/` and `/oauth2/` on the notebooks address (anything else
answers 503). Its redirect URL is a path, so it signs in on whichever address the request came to, and
the Keycloak client `kubeflow` allows both. Nothing on the router, the mesh or the cluster's settings
changed, and no new component was added.

The cost: the address differs from Catalyx's, and the first visit in a session takes one click on
*Sign in with Catalyx*, with no password while the Keycloak session lasts.

### An admin creates a team and adds members

1. Console → Workspaces → *New team*: name, plan, first lead.
2. The API writes the workspace to the database and makes the Keycloak groups `/teams/<team>/{lead,member,viewer}`,
   then writes the audit entry.
3. The reconciler sees the new workspace and makes the Profile, waits for the namespace, then makes the
   rest of the table above. The workspace's status in the console goes from *Creating* to *Ready*, or to
   *Failed* with the reason.
4. Members are added in the console (or by a team lead in the team's page, or in Keycloak's console). The
   reconciler mirrors every change into RoleBindings and AuthorizationPolicies within one loop (default 30 s).

### A person leaves

When the Keycloak user is disabled or deleted, the reconciler, in its next loop:

1. Stops all their notebooks, in every workspace.
2. Removes their RoleBindings and AuthorizationPolicies everywhere.
3. Archives their personal workspace: notebooks stopped, access removed, **data kept**.
4. Puts their personal workspace and their home volume in each team on the console's **Awaiting
   deletion** list, with the reason (*user disabled*, *user deleted in Keycloak*), and raises the warning.
   Nothing is deleted.

What they made in team workspaces stays with the team. If the user is enabled again before an admin
decides, the reconciler gives back their access and their notebooks can be started again: nothing was lost.

### Nothing is deleted without an admin

**Catalyx never deletes a person's or a team's data on its own:** not on a timer, not when a user is
deleted in Keycloak, not when someone leaves a team. Data here means a workspace and its volumes.
Deleting a notebook is different: it deletes no data, because the volumes are not the notebook's.

```mermaid
flowchart LR
  ev["User disabled or deleted,<br/>member removed from a team,<br/>team archived,<br/>or a lead asks to delete"] --> pend["Awaiting deletion<br/>access removed, notebooks stopped,<br/>data kept"]
  pend --> warn["Warning: console badge and banner,<br/>metric for alerts"]
  pend -- "admin: Keep (with a note)" --> kept["Kept, archived"]
  pend -- "user enabled again" --> back["Access restored"]
  pend -- "admin: Delete, types the name" --> del["Deleted: Profile, namespace, volumes<br/>audit entry: who, when, why"]
```

- **Warning.** The console shows a badge with the number of items awaiting deletion, and a banner on the
  admin's start page. Each item shows the owner, the reason, since when it has waited, its volumes and
  their sizes, when it was last used, and whether an off-cluster backup exists. The metric
  `catalyx_workspaces_awaiting_deletion` lets the platform's alerting tell admins as well. The docs give an
  example alert for items that have waited more than 30 days ([operations.md](operations.md)). *As
  built:* the count is on the console's Workspaces menu item and in a banner on that screen; each item
  shows the reason, who asked and when, the note, and the volumes with their sizes. Last use and backup
  state are not shown yet.
- **Approval.** Only a Catalyx admin can delete. The admin types the workspace's name to confirm and gives
  a reason, which goes to the audit trail. A team lead can only *ask* to delete their team's workspace or a
  former member's home, and the request joins the same list. An optional console setting, *four eyes*
  (off at the start), makes a second admin approve what the first one asked for.
- **Keep.** An admin can keep an item with a note, for example "legal hold" or "handed over to Ayşe". It
  leaves the list and stays archived until an admin deletes it.
- **Before deleting**, the admin can let a team lead copy what the team needs into `team-shared`: the
  archived home can be mounted read-only in a lead's notebook. *Not built yet* (later phase).
- **What an approved deletion does** (the reconciler, within one loop): a workspace: its notebooks are
  stopped, its Profile is deleted (Kubeflow deletes the namespace with everything in it, volumes
  included), then its Keycloak group `/teams/<team>` and its row are removed, and the name is free again.
  A home volume: the notebooks that mount it are stopped, the PVC is deleted, and the member's row goes.
  If the person came back meanwhile, the request is cancelled instead.

## Data model (database `catalyx`)

| Table | Holds |
| --- | --- |
| `plans` | Name, per-notebook sizes, GPU allowed and how many, allowed images, per-person counts, workspace totals |
| `workspaces` | Kind (personal/team), name, namespace (fixed once made), Keycloak group or owner user ID, plan, state (creating, ready, failed, archived, deleting), timestamps |
| `deletions` | What (a workspace, or a member's home volume), why (user disabled or deleted, left the team, team archived, a lead's request), asked by and when, decision (delete or keep) by whom, when, and the reason; the second approver when *four eyes* is on |
| `exceptions` | Workspace, optional person, the limits that differ, reason, who set it, until when |
| `images` | Display name, kind (JupyterLab, VS Code), image reference with digest, enabled |
| `settings` | *Four eyes* on or off, reconcile interval, culling time and other console settings |
| `audit` | When, who (user ID and email), action, target, before and after (JSON) |

Notebooks are not in the database (rule 2). Users and memberships stay in Keycloak.

Names: a personal namespace comes from the Keycloak username, lowercased, every other character turned
into `-`, cut to 40 characters, with a 5-character hash suffix when it is cut or already taken. It is
stored once and never recomputed, so a renamed user keeps their namespace.

## API (v1)

Every path is under `/api/v1`. Errors carry `"source":"catalyx-api"` and a machine code, for example
`{"error":"limit","code":"notebooks_per_person","message":"…"}` with status 409. Kubernetes' own refusals
come back the same way: `code` `quota` (the ResourceQuota) or `policy` (the admission policy).

| Who | Method and path | What |
| --- | --- | --- |
| Developer | `GET /workspaces` | My personal workspace (made on first call if missing) and my teams, with my role |
| Developer | `GET /workspaces/{ws}/notebooks` | Notebooks I may see there, with status and URL |
| Developer | `POST /workspaces/{ws}/notebooks` | Make one: name, image ID, CPU, memory, GPU (the volumes are mounted for them) |
| Developer | `POST /workspaces/{ws}/notebooks/{nb}/stop`, `/start`, `DELETE …/{nb}` | Own notebooks; leads: any in their team |
| Developer | `GET /workspaces/{ws}/limits` | My limits there, and what is used |
| Developer | `GET /images` | Images I may choose |
| Team lead | `GET/PUT/DELETE /workspaces/{ws}/members/{user}` | Members and their role |
| Admin | `/admin/plans`, `/admin/images`, `/admin/exceptions`, `/admin/settings` | Everything in the console |
| Admin | `/admin/workspaces` (`POST` team, `POST …/archive`) | Teams and the life of every workspace |
| Admin | `GET /admin/deletions`, `POST /admin/deletions/{id}/delete` (with the typed name and a reason), `POST …/{id}/keep` | The *Awaiting deletion* list; the only way any data is deleted |
| Team lead | `POST /workspaces/{ws}/deletion-requests` | Ask an admin to delete the team or a former member's home |
| Admin | `GET /admin/notebooks`, stop or delete any | Every notebook on the platform |
| Admin | `GET /admin/audit` | The audit trail, filtered |

## Screens

- **Workspaces** (everyone with `catalyx-developer`): a workspace picker (Personal, then teams), the
  notebooks with status, image, size and owner, *New notebook*, *Open*, *Stop*, *Start*, *Delete*, and a
  bar of what is used against the limits.
- **Console → Workspaces** (admins): plans, teams (new, plan, members, archive), exceptions, images,
  *Awaiting deletion* (with its badge), totals per workspace and for the cluster, every notebook, and the
  audit trail.

Kubeflow's own pages stay available for what Catalyx does not show (Pipelines, KServe, advanced notebook
options). The same quotas and admission policy apply there.

## Production readiness

| Area | How |
| --- | --- |
| Least privilege | The API manages only Notebooks, only in workspace namespaces, and reads Notebooks everywhere (the admin list). The reconciler is narrowed by the scope admission policy, holds `bind` only on `kubeflow-admin/edit/view`, `catalyx-notebooks` and `system:openshift:scc:nonroot-v2`, cannot read Secrets, create namespaces or delete notebooks, and is not reachable from the network. *As built,* in Keycloak the API and reconciler use the `catalyx-api` service account, which already holds `manage-users` (D44, D48); the code changes membership only under `/teams`. Narrowing it to `/teams` with Keycloak's fine-grained admin permissions v2 is a later step |
| High availability | Built for it, started small. The API is stateless; the reconciler uses leader election on a Kubernetes Lease; per-person limits are race-free across replicas through a PostgreSQL advisory lock. So more replicas are a `values.yaml` change (`api.replicas`, `workspaces.replicas`, both 1 to start, with small requests). With 2 or more, the chart's PodDisruptionBudget rule (one for every component with more than one replica) covers both, and a standby reconciler takes over within seconds. While there is 1 replica, a reconciler restart only delays changes; running notebooks are not affected |
| Self-healing | The reconciler is level-based and idempotent: every loop compares each workspace with its desired state and repairs drift. *As built* it runs every `workspaces.reconcileSeconds` (30 s); watches are a later optimisation |
| Data | The `catalyx` database is a separate database with its own user in the same PostgreSQL. The nightly backup dumps both databases. With `externalDatabase`, the company's DBA provides it. Volumes survive pods, notebooks and restarts. Against deletion and disk loss they are to be protected in two steps (*as built,* phase 1 only labels them `catalyx.io/backup=true`; neither step is set up yet): a nightly VolumeSnapshot of every `catalyx.io/backup` volume, kept 7 days, when the StorageClass has a snapshot class (a snapshot on LVMS is on the same node, so it guards against mistakes, not disk loss); and an off-cluster backup with OpenShift's OADP (Velero, the same on any Kubernetes) to an S3 outside the cluster, selecting the same label. OADP is the platform team's, so Catalyx only labels the volumes. Until OADP is in place, the screen says volumes are not backed up off the cluster. SeaweedFS backup is phase 3 |
| Disaster recovery | Everything the reconciler makes comes from the database and Keycloak. On a new cluster, restoring the database and Keycloak rebuilds every workspace; the volumes come back from the OADP backup, or empty without it |
| Schema changes | Migrations run at start under a lock, expand-then-contract, so one version back stays compatible and a rollback is the previous image |
| Audit | Every change in the console and every notebook action goes to `audit` (who, what, target, details). It is not trimmed yet; a retention job is a later step. Membership changes are also in Keycloak's admin events (90 days) |
| Observability | The reconciler's metrics on port 8081 (`/metrics`): `catalyx_workspaces_reconcile_runs_total`, `…_reconcile_errors_total`, `catalyx_workspaces_last_success_timestamp_seconds`, `…_leader`, `…_objects_repaired_total`, `…_awaiting_deletion`, `catalyx_workspaces{state}`. Quota use per workspace and limit rejections are later. Example alert rules are in [operations.md](operations.md) (the chart ships no monitoring CRDs) |
| Idle notebooks | *Changed from the first design:* culling stays **off**. Kubeflow's culler learns about activity only from Jupyter's `/api/kernels`; VS Code (code-server) has no such endpoint, so the culler would stop VS Code notebooks while people work in them (checked in Kubeflow 1.10's `culling_controller.go`). People stop their notebooks themselves, the running limit per person caps what idles, and admins see every notebook in the console. Revisit with a test on the cluster, or a culler that understands code-server |
| Supply chain | Only images on the console's list run in a workspace; the admission policy refuses any other. The console takes a tag or a digest and recommends a digest; the three starting images use Kubeflow's `v1.10.0` tags |
| Kubeflow upgrades | Only `kubeflow.org/v1` objects and KFAM's binding format are used, both stable since 1.x. An upgrade is tested against the reconciler's acceptance tests first |
| Feature switch | `workspaces.enabled` in `values.yaml` (off by default): off means no reconciler, no API endpoints, no screen. Turning it off leaves the workspaces running |

## Phases

| Phase | Delivers | Done when |
| --- | --- | --- |
| 1 | Database `catalyx` and migrations; reconciler; personal and team workspaces; plans, exceptions, images; quotas and the two admission policies; notebooks from Catalyx (JupyterLab, VS Code); console; offboarding; audit; metrics | Acceptance on the test cluster: a file written in a notebook is still there after its pod is killed, after stop and start, after the notebook is deleted and a new one made, and a teammate sees files in `team-shared`; limits refuse at the API **and** at Kubernetes (Kubeflow's page, `oc`); a team member opens a teammate's notebook and an outsider gets 403; a disabled user's notebooks stop within one loop, their workspace waits on *Awaiting deletion*, and nothing is deleted until an admin confirms it; killing the reconciler leader hands over; restore from backup rebuilds a deleted workspace's objects; UI walk clean in both themes |
| 2 | LiteLLM teams from the same plan (budget, TPM/RPM, models); models published per team | A team's LiteLLM key stops at its budget; a model belongs to exactly one team |
| 3 | Usage and cost per workspace; GPU request and approval; GPU queue (Kueue) and sharing (MIG or time-slicing); SeaweedFS backup | Agreed then |

## Decisions (approved 2026-12-17, D57)

The owner accepted all of them; 10 changed after the check it called for.

1. **People and teams.** A personal workspace per person, made on first use. Team workspaces bound to
   Keycloak groups `/teams/<team>`. **Yes.**
2. **Names.** `ai-platform-poc-u-<user>` and `ai-platform-poc-ws-<team>`. ~~`ai-platform-poc-kubeflow` stays
   as the first team.~~ **Yes**; D64 made that profile the model-serving namespace
   `ai-platform-poc-models` instead.
3. **Team roles.** Lead, member and viewer, mapped to `kubeflow-admin`, `kubeflow-edit` and
   `kubeflow-view`. **Yes.**
4. **GPU and models.** GPUs in team plans by default. Models only from team workspaces. **Yes.**
5. **Limits enforced by Kubernetes too.** ResourceQuota and admission policies, not only Catalyx. **Yes.**
6. **Catalyx gets its own database** in the same PostgreSQL. D42 and D48 stay as they are. **Yes.**
7. **A separate reconciler Deployment** with the powerful rights, while the API keeps few. **Yes.**
8. **No automatic deletion.** Leavers' notebooks stop and their access goes at once. Their data waits
   on *Awaiting deletion*, with a warning, until an admin deletes it (typing the name and giving a reason)
   or keeps it. Leads may only ask. *Four eyes* is optional. **Yes.**
9. **Persistent volumes per person and per team**, made by Catalyx and independent of notebooks:
   `home-<user>` (in the personal workspace, and one per member in each team) and `team-shared`. Nightly
   snapshots where the StorageClass supports them; off-cluster backup through OADP when the platform team
   sets it up. A ReadWriteMany class for `team-shared` on clusters with more than one node. **Yes.**
10. ~~**Idle notebooks stop after 8 hours** (Kubeflow culling on, cluster-wide), once checked with VS Code.~~
    Checked: Kubeflow's culler would stop VS Code notebooks in use, so culling stays off (see
    [Production readiness](#production-readiness)).
11. **Kubeflow's own pages stay open**, under the same limits. **Yes.**
12. **Start small.** Low plan values, 1 replica each, GPUs only on the *Team GPU* plan. Growing is a
    setting, not a redesign. **Yes.**

## Checked before writing, and still to check

Checked in the Kubeflow 1.10.2 manifests in `addons/kubeflow/upstream`:

- The Profile CRD has `resourceQuotaSpec`.
- KFAM runs beside the profile controller.
- The SeaweedFS Pipelines profile controller makes 2 Deployments and an S3 user per profile. Each S3 user
  reaches `private-artifacts/<profile>/`, `private/<profile>/`, `artifacts/` and `shared/`. `shared/` is
  readable by every workspace, so team data goes under `private/<namespace>/`.
- Notebook culling is off by default (`ENABLE_CULLING=false`, `CULL_IDLE_TIME=1440` minutes).
- The notebooks page offers JupyterLab images and `codeserver-python:v1.10.0` (VS Code), using the
  annotation `notebooks.kubeflow.org/http-rewrite-uri: "/"`.

Checked in the chart: PostgreSQL has one database (`keycloak`), and the backup dumps only that one.

Checked in phase 1:

- KFAM's binding format (Kubeflow v1.10.0 `bindings.go`): RoleBinding and AuthorizationPolicy named
  `user-<email, non-alphanumerics as ->-clusterrole-<role>`, annotations `user` and `role`, the
  AuthorizationPolicy admitting Kubeflow's gateway and `ml-pipeline-ui` when `kubeflow-userid` is the
  email. The reconciler writes exactly that.
- Culling with VS Code: it would stop them in use; culling stays off.
- Volume permissions: the notebook controller gives a notebook's pod `fsGroup: 100` when its pod spec has
  no `securityContext` (`ADD_FSGROUP`, on by default; `notebook_controller.go`). Catalyx's notebooks set
  none, and OpenShift's `nonroot-v2` allows any fsGroup, so `jovyan` can write to the volumes.
- Fine-grained admin permissions v2: not used in phase 1 (see Least privilege).

Still to check on the cluster:

- What one profile's two Pipelines Deployments request, to size personal workspaces.
- Whether `lvms-vg1` allows volume expansion and has a VolumeSnapshotClass (it needs a thin pool), and
  whether OADP is available to the platform team.
- That a file written in `team-shared` by one member is writable by another (same `fsGroup: 100`), on
  `lvms-vg1`.
