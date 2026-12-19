# Overview

What Catalyx Core is, what it does today, and what comes next. Status as of 2026-12-19.

## What it is

Catalyx Core is the foundation of the Catalyx platform: a chat-first web app for developers and an **admin
console** for Catalyx admins, behind a company sign-in. It provides the parts every later feature needs:

- **Sign-in and users** (Keycloak).
- **Permissions:** who may do what, granted by Catalyx admins and recorded.
- **An API that enforces them** (Rust).
- **An API gateway** (Envoy) that publishes services and checks every call to them: token, permission, rate limit.
  A sample app, **hello**, comes with every install so the whole path can be tried at once.
- **Access tokens** for programs: standard OAuth2 client credentials (a client ID and a secret shown once)
  made in the app, limited in time and requests a minute, revoked within seconds, and revoked by themselves
  when their owner loses access.
- **One way to install it** on any cluster (a Helm chart).

Two open-source platforms run next to it and sign in with the same Catalyx account (D50, D53):

- **LiteLLM**, the model gateway: one OpenAI-compatible API for every model, a key per program with its
  models, budget and limits. Its admin UI is for Catalyx admins ([litellm.md](litellm.md)).
- **Kubeflow**, the workspaces: JupyterLab and VS Code notebooks with GPUs, Pipelines, and KServe models that
  programs call through LiteLLM ([kubeflow.md](kubeflow.md)).

How the three fit together: [architecture.md](architecture.md#the-ai-platform), in pictures
[diagrams.md](diagrams.md) 9-18.

Its motto is **AI for AI**. The goal built on top of it: developers **deploy by chat**. They ask Catalyx for a model, an agent, an MCP
server, a REST API or a workspace; Catalyx prepares the change, a Catalyx admin approves it, and only then is
it merged and rolled out.

## What a user sees today

After signing in, everyone with a role lands on **Home**: "What shall we get done today?", a box to type a
task in, four quick actions (open a workspace, publish a model, publish an app, GPU usage), then **Your
notebooks** (live: their own notebooks in every workspace they belong to, the ones that need a look or run
first, *Open* for a running one, the rest in Workspaces) and the recent chats. Beside them: a banner for
changes that wait for approval and three live tiles that read the API: how many workspaces they have, their
active access tokens (and how many end within a week), and whether every system works (naming the ones that
are down); each opens its screen. On a phone the same parts follow each other: the task, what waits, the
notebooks, the platform, the chats. The sidebar is the same for every user: **New task**, Chat (**Home**,
**Chats**, **Approvals**), My work (**Workspaces**, **Deployments**), APIs (**Access tokens**, **Playground**) and Platform (**Systems**). A Catalyx admin is also a developer
(`catalyx-admin` includes `catalyx-developer`) and works in the app the same way. **⌘K** (Ctrl K elsewhere),
or *Go to…* in the top bar, opens a search over every screen the person may open (an admin's console screens
too), *New task* and the theme. Every screen has an address (`#/workspaces`, `#/console/systems`, …), so the
browser's back button, a refresh (after signing in again) and a shared link open the same screen. In a list
whose rows have details (Console → Workspaces, Awaiting deletion), a click anywhere on a row opens it.

Admins also get a **Console** button at the top right. It switches to the **admin console**, a separate area
with its own sidebar (a red *Admin console* badge marks it): **Platform overview**, **Platform agents**,
**Software layer**, **Hardware layer**, **Systems** and *Users and roles* (Keycloak's admin
console). *Exit console* returns to the screen the admin left. With workspaces on, the console also has
**Workspaces**.

| Who | Live screens (wired to the API) | Preview screens (sample data) |
| --- | --- | --- |
| Developer (`catalyx-developer`) | Their roles in the user menu (the API checks them on every call); **Workspaces** (with workspaces on, D57): their own workspace and their teams', JupyterLab and VS Code notebooks within their plan (make, open in Kubeflow, stop, start, delete; files stay in their home volume), their limits and use; team leads manage members; **Deployments** (with hosting on, D75, D86): their teams' REST APIs, MCP servers and A2A agents from the team's own image (ML and Gen AI shown as a preview form until they can be deployed; ML by framework, with the API and batching under Advanced; Gen AI with ready vLLM profiles and their settings under Advanced), set in a form in sections with a summary (size, replicas fixed or automatic on CPU, memory and, with KEDA installed (D89), requests a second per replica; Gen AI on vLLM's queue; requests a minute, health and metrics paths), each a new version on every change (state, replicas, the last hour's traffic from the observability add-on, recent events, its logs for leads and members (D93), roll back to an earlier version, secret values set but never shown again, stop, start, delete; viewers only look), reached at `/gateway/<app>/` once an admin approves it; **Access tokens**: make one for a program to call chosen apps through the gateway, with an end date and a limit of requests a minute (client ID, secret shown once, token URL), see when each last got a token, give it a new secret, revoke it; **Playground**: call an app through the gateway (the sample app hello at first) with their own token or an access token's client ID and secret, see the answer and copy the same call as curl; **Systems**: the nine systems the platform runs on, each with what it is for, its state (working, down, not installed or not checked) and one plain sentence | Home, **Chats**, **Approvals** (their prod changes waiting) |
| Catalyx admin (group `catalyx-admins`) | Everything a developer has, and every access token with its owner; in the admin console **Platform overview** (environment, the API's version and commit, API and Keycloak health, an *Access management* card for Keycloak's console), **Workspaces** (teams, plans, exceptions, images, settings, every notebook, the *Awaiting deletion* list with a count on the menu, the audit trail) and **Systems** with each check's details, how long it took and the link that opens the system | Everything a developer has, approving prod changes in **Approvals**; in the admin console **Platform agents**, **Software layer**, **Hardware layer** |
| Someone without a role | A "No access" page that says which role to ask for, and no menu | — |

The **user card** at the bottom of the sidebar opens the user menu: name, email and roles,
*Password and sessions* (Keycloak's account page) and *Sign out*.

**Systems** is live for developers and admins, from `GET /api/systems` (D71): one line that sums it up
("Every checked system works", "Kubeflow is down"), the way of a request as a strip (browser, the cluster's
router, the web app, the API, the gateway, Keycloak, PostgreSQL; the cluster and the add-ons beside it), and
one row per system: the API, Keycloak, the API gateway, PostgreSQL, then Kubernetes, Kubeflow, model
serving, LiteLLM and observability. A state says only what the API asked
([what each check asks](architecture.md#api-catalyx-api)): a system that is not part of the install or that the API
cannot check reads *Not installed* or *Not checked*, never *Working*. The page asks again every 30 seconds
while its tab is visible. An admin opens a row for the details (version, the address asked, counts, the error
text) and the link to the system, and sees below the list what deploying by chat still needs (a Git server,
rollout, the chat model) as *Planned*, without a state. The Platform overview repeats the nine states in one
row that opens the page.

**Preview screens** show how deploying by chat will work, with sample data: a *Preview* tag in the top bar,
a note on every screen, and actions that only say nothing changed. A task typed on Home opens a draft chat that says nothing
was started. **Chats** lists the conversations with their last activity; an open one shows the task's way to
prod as steps (done, where it is now, what comes next) and, behind *Agent steps*, what the agents did. On a
phone the list and a conversation take turns (*Chats* goes back). **Approvals** shows a waiting prod change
with the same steps, what was checked (security checks, evaluation, code review, staging) and the changes
decided lately; an admin decides in two steps: *Approve…* first says what approving does (merge, a rollout at
10% of traffic, rollback on errors), *Reject…* asks for the reason the developer will read. Nothing on them reads or changes the cluster ([D38](decisions.md)); the backend comes next.

Before signing in, a one-screen landing page leads with the **AI for AI** motto (a link opens the manifesto: six
rules for how Catalyx builds), what Catalyx is, and *Sign in* with the company account (and who to ask when a
person has no role). Beside it: what works today (Workspaces, Access tokens, Playground, Systems) and what comes
next (deploying by chat, a sample conversation marked *Preview*); the footer names the environment. The UI uses
the Vodafone palette: the landing page is
always dark; inside, a day/night toggle (it follows the system until the user picks one) switches between soft
stone and charcoal tones. It works on small screens.

## What works today

| Area | Status |
| --- | --- |
| Sign-in | Keycloak, standard browser flow with PKCE, tokens in memory only, refreshed automatically |
| Roles | `catalyx-developer`, `catalyx-admin`, `catalyx-model-host` ([access.md](access.md)) |
| Granting permissions | Catalyx admins grant and revoke roles in Keycloak's console; every change is recorded for 90 days |
| API | Checks every token and role itself; status endpoints per role, published services and access tokens ([architecture.md](architecture.md#api-catalyx-api)) |
| API gateway | Publishes services at `/gateway/<service>/`; checks the token, the service's Keycloak role and a rate limit per service. Developers ask to publish a service through the API and a Catalyx admin approves it there (hosted apps from **Deployments**); platform services are listed in `values.yaml`, among them the sample app **hello**. Programs call with **access tokens** made in the app, each with its own requests a minute, revoked at once when needed or by themselves when their owner loses access ([gateway.md](gateway.md)) |
| Install | One Helm chart and one settings file for OpenShift and any Kubernetes; namespace rights are enough ([install.md](install.md)) |
| Data | PostgreSQL on a persistent disk, nightly backup; a company PostgreSQL can replace it |
| Production basics | Passwords from your own Secret, settings checked before install, network policies (each namespace refuses what is not written down: the database, the API's gateway port and hello only from the pods that use them, D65), more replicas with disruption budgets, Keycloak and gateway metrics |
| Tests | Install smoke test, API, gateway, identity and browser tests ([development.md](development.md#tests)) |
| LiteLLM | Installed by its own chart; admin UI sign-in with Keycloak for `catalyx-admins` only; keys and models through its API or UI ([litellm.md](litellm.md)) |
| App hosting | Built 2026-12-18, off by default, not yet run on a cluster: a team's apps (REST, MCP, A2A; gRPC next) in the team's own apps namespace from the team's own images, every change a version to roll back to, published through the gateway after an admin's approval; the **Apps** screen ([hosting.md](hosting.md)) |
| Workspaces | Built 2026-12-17, off by default, not yet run on a cluster: notebooks for people and teams from Catalyx, limits from the console enforced by Kubernetes too, volumes per person and team, deletion only with an admin's approval ([workspaces.md](workspaces.md)) |
| Logs | JSON lines on stdout from every component, one line per API request with a request id (shown with server errors), changes people make as audit lines ([operations.md](operations.md#logs)) |
| Monitoring | Built 2026-12-17, not yet run on a cluster: the platform's own Prometheus, Loki, Fluent Bit and Grafana, one chart in its own namespace; Grafana for Catalyx admins with dashboards for the platform, resources and logs, alert rules, logs to the SIEM when configured ([observability.md](observability.md)) |
| Kubeflow | Installed by its script: notebooks, Pipelines, KServe models (reached only through LiteLLM), dashboard, Keycloak sign-in, on the cluster's own Istio without changing it; an example model without a GPU or the internet ([kubeflow.md](kubeflow.md)) |

## Where it runs

| Cluster | Status |
| --- | --- |
| OpenShift test cluster, `ai-platform-poc` | Catalyx installed, `helm test` passes; the API and web images are built on OpenShift itself ([openshift.md](openshift.md)) |
| OpenShift test cluster, `ai-platform-poc-litellm` | LiteLLM installed, `helm test` passes |
| OpenShift test cluster, Kubeflow | Installed 2026-12-16: every pod in `kubeflow` and `oauth2-proxy` runs; the scikit-learn example (step 13) served by KServe in the profile and answered from LiteLLM's namespace. The first install needed four fixes, now in the script and the overlay ([kubeflow.md](kubeflow.md#if-a-step-fails)) |

## Known limits

- **Admins can grant any role.** Keycloak's user management right cannot be limited to some roles. Keep
  `catalyx-admins` small and watch the admin events ([access.md](access.md#mvp-limit)).
- **Realm changes are applied by hand.** The realm file in Git is imported only into a new Keycloak. Running
  ones are changed by the super admin ([access.md](access.md#changing-the-realm-on-a-live-install)).
- **Rate limits are counted per gateway pod.** A service's limit and an access token's: with two gateway
  replicas each allows up to twice the number. A shared limit service comes when it is needed.
- **No screens for publishing yet.** Services are published and approved through the API until app
  deployment brings its screens (under **Deployments**).
- **Backups stay on the cluster.** Copying them elsewhere is the platform's backup tool's job.
- **Each cluster builds its own images.** Each cluster builds the commit into its own registry, so two
  clusters' images match by commit, not byte for byte. With several clusters (test, then prod), one
  shared registry lets prod run exactly the tested image (D11).

## What comes next

Not started; each needs a decision first:

- Deploy by chat with admin approval: a chat that turns a request into a change, an approval queue for Catalyx
  admins, and a merge that rolls the approved change out.
- App hosting, the rest: gRPC through the gateway, logs and the lifecycle, then models (steps 4 to 11 of
  [hosting.md](hosting.md#progress)).
- Model hosting from Catalyx, behind `catalyx-model-host`: screens that make a KServe model in the Kubeflow
  profile and register it in LiteLLM (today both are done by hand, [kubeflow.md](kubeflow.md)).
- A screen in the admin console that grants only allowed permissions through the API, replacing the
  Keycloak console for admins.
- One shared image registry once there are several production clusters.
