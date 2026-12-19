# Development

How the repository is laid out, how to build it, how to try it on the test cluster, and how the tests work. For
adding a permission see [access.md](access.md#add-a-new-permission).

## Repository layout

One folder per layer, and per add-on one folder with everything it needs: its chart or manifests, its
install script and its tests (D66). Each matches a namespace ([architecture.md](architecture.md#namespaces-and-what-runs-in-them)).

```text
core/                    Catalyx Core            namespace ai-platform-poc
  api/  web/  chart/  scripts/  tests/
addons/
  litellm/               LiteLLM                 namespace ai-platform-poc-litellm
    chart/  install.sh
  observability/         monitoring              namespace ai-platform-poc-observability
    chart/  tests/
  kubeflow/              Kubeflow, models        namespaces kubeflow, oauth2-proxy, ai-platform-poc-models
    overlay/  models-namespace.yaml  examples/  install.sh  preflight.sh  tests/
tests/                   across namespaces (NetworkPolicy contracts)
docs/
```

| Path | What |
| --- | --- |
| [`core/api/`](../core/api) | Rust/axum API. `src/main.rs` routes and handlers, `src/auth.rs` token and role checks, `src/jwks.rs` Keycloak key cache, `src/config.rs` settings from the environment, `src/gateway.rs` published services and Envoy's routes (xDS), `src/credentials.rs` access tokens and the gateway's token swap, `src/keycloak.rs` Keycloak admin API client, `src/bin/catalyx-hello.rs` the sample app hello |
| [`core/web/`](../core/web) | React + Vite + TypeScript single-page app. `src/App.tsx` landing page, app shell and panels, `src/ui.tsx` shared UI parts, `src/preview/` the preview screens and their sample data (D38), `src/auth.ts` sign-in (oidc-client-ts, PKCE, tokens in memory) and role names, `src/api.ts` API calls, `src/account.tsx` user menu, `src/systems.tsx` Systems (what the platform runs on, D71), `src/admin.tsx` Platform overview, `src/credentials.tsx` Access tokens, `src/playground.tsx` Playground, `src/theme.ts` day/night theme, `src/icons.tsx` icons (Lucide) and the Catalyx mark, `src/logos.tsx` product logos, `src/styles.css` the list of style files and `src/styles/` the design (Vodafone palette; `tokens.css` the variables, one file per group of screens, `README.md` the design guide), `nginx.conf` |
| [`core/chart/`](../core/chart) | The Helm chart: `values.yaml` (the one settings file), `values.schema.json`, one template per component, `templates/_gateway.tpl` (Envoy's configuration), `files/realm-catalyx.json` (the Keycloak realm) |
| [`core/scripts/`](../core/scripts) | `build.sh` (build and push images, write their tags), `build-openshift.sh` (the same, built inside OpenShift) |
| [`core/tests/`](../core/tests) | `lib.sh` (settings from the installed release), `acceptance/` (API, gateway, identity and workspaces tests), `e2e/` (browser tests) |
| [`addons/litellm/`](../addons/litellm) | `chart/` (LiteLLM and its PostgreSQL), `install.sh` ([litellm.md](litellm.md)) |
| [`addons/observability/`](../addons/observability) | `chart/` (Prometheus, Alertmanager, Loki, Fluent Bit, Grafana, exporters), `tests/` (pipeline in containers, alert rule unit tests) ([observability.md](observability.md)) |
| [`addons/kubeflow/`](../addons/kubeflow) | `overlay/` (on Kubeflow's manifests, with the workspaces' cluster rights `catalyx-workspaces.yaml`), `models-namespace.yaml`, `examples/`, `install.sh`, `uninstall.sh`, `preflight.sh`, `tests/policies.sh`, `tests/uninstall.sh`; `upstream/` and `rendered.yaml` are written by `install.sh` and not in Git ([kubeflow.md](kubeflow.md)) |
| [`addons/keda/`](../addons/keda) | `install.sh`, `uninstall.sh`, `kedacontroller.yaml`, `tests/scripts.sh` (D89) |
| [`tests/`](../tests) | `network-policies.sh`: the contracts between namespaces, enforced by K3s in a container |
| [`docs/`](.) | This documentation |
| [`.claude/skills/catalyx-way/`](../.claude/skills/catalyx-way) | The way of working: static checks, the test-cluster loop, the UI walk (`scripts/static-checks.sh`, `scripts/ui-walk.sh` against the test cluster, `scripts/ui-local.sh` on this machine with sign-in and the API faked) |
| [`CLAUDE.md`](../CLAUDE.md) | Rules for working on the repo with Claude Code |

## The test cluster

Changes are tried on the OpenShift test cluster, where the owner runs every cluster step
([openshift.md](openshift.md) has them in full). The loop after a commit:

| Command | Does |
| --- | --- |
| `core/scripts/build-openshift.sh` | Build the API and web images of the commit inside OpenShift; write their tags into `values.yaml` |
| `helm upgrade --install catalyx core/chart -n ai-platform-poc ... --set testUsers=true` | The install command with the cluster's addresses and registry ([openshift.md](openshift.md#4-install)) |
| `helm test catalyx -n ai-platform-poc` | The smoke test from inside the cluster |
| `core/tests/acceptance/api.sh`, `core/tests/acceptance/gateway.sh` | API and gateway acceptance tests; `--skip-expiry` (both) and `--skip-owner` (gateway) leave out the 18 s of the expired-token tests and up to 5 minutes of the access tokens' owner check |
| `core/tests/e2e/run.sh` | Browser tests |

The tests read the cluster from `KUBECONFIG` and change it (test services, tokens and users, removed at the
end). The static checks need no cluster.

## Build

There is no local Rust toolchain; the API builds in a container:

```bash
docker run --rm -u $(id -u):$(id -g) -e CARGO_HOME=/cargo -v <cache dir>:/cargo \
  -v $PWD/core/api:/src -w /src rust:1-slim-trixie cargo build
```

Web: `cd core/web && npm run build`. Chart: `helm lint core/chart --set hosts.app=a.example.com --set hosts.identity=b.example.com --set imageRegistry=registry.example.com/catalyx-core`.
To see what the chart would create without installing: `helm template` with the same `--set` flags.

Images: `core/scripts/build.sh` builds both images for `linux/amd64` as `<REGISTRY>/catalyx-api:<commit>` and
`<REGISTRY>/catalyx-web:<commit>`, pushes them, and writes `catalyx-api:<commit>` and `catalyx-web:<commit>`
into `values.yaml`. With uncommitted changes in `api/` or `web/` the tag gets `-dirty-<time>`, so a rebuild
never reuses a tag. Commit `values.yaml` afterwards. It needs the registry: `REGISTRY=<registry> core/scripts/build.sh`; it is for a
Kubernetes cluster that pulls from a registry you push to.

On OpenShift, `core/scripts/build-openshift.sh` does the same inside the cluster: OpenShift Builds from the same
Dockerfiles and the committed source, images in the internal registry tagged with the commit, and the same
line in `values.yaml` ([openshift.md](openshift.md#2-build-the-api-and-web-images-on-openshift)).

`values.yaml` holds only the image name and commit, never a registry, so it is the same for every cluster.
Each cluster's install command names its registry: `--set imageRegistry=…` (decision D36).

The admin console's Platform overview shows the version and commit the running API was built from.

## Tests

All test suites read their settings from the installed release (ConfigMap `catalyx-info` and the passwords
Secret, through [`core/tests/lib.sh`](../core/tests/lib.sh)), so they run against any cluster without config files.
They need `testUsers=true`. On a cluster whose certificate is not publicly trusted, pass `CA_CERT=<file>`; when
the namespace has the Secret `catalyx-ingress-tls` with a `ca.crt`, that one is used.

| Suite | Command | Checks |
| --- | --- | --- |
| Smoke | `helm test catalyx -n ai-platform-poc` | From inside the cluster: Keycloak's issuer, the API answers `401` without a token, the gateway answers `404` for an unknown service, the web serves its config. No test users needed |
| API | [`core/tests/acceptance/api.sh`](../core/tests/acceptance/api.sh) | Each role gets `200` on its endpoint and `403` elsewhere; grant and revoke of `catalyx-model-host` through Keycloak; missing, malformed, tampered and expired tokens get `401` from the API itself; every answer carries a request id (`x-request-id`, the caller's own kept), and the API's log has one JSON line for the request with the caller and route and without the query string (D58) |
| Gateway | [`core/tests/acceptance/gateway.sh`](../core/tests/acceptance/gateway.sh) | Through the ingress to the Envoy gateway. both1 publishes two services through the API and admin1 approves them (`acc-<time>-a` in front of the API, `acc-<time>-l` in front of hello with 3 requests a minute); they are removed at the end. Then: unknown service and `../` get `404`; missing, malformed, tampered and expired tokens get `401` from the gateway; a user without the service's role gets `403` from the gateway, a user with it `200` from the service, which sees the same token and still applies its own role checks; over the limit gets `429` from the gateway. Then the app's flow: a user without a role cannot publish, a bad URL gets `400`, a developer asks to publish (`201` pending, `409` for the same name again), the pending service gets `404`, a developer cannot approve, an admin approves, the owner calls it with a new token (`200`) while another user gets `403`, it is removed and answers `404`, and a service from `values.yaml` cannot be removed (`409`). The sample app hello: `401` and `403` from the gateway, `200` for a developer with who called, `/hello/<name>`, `/echo`. Access tokens (client credentials): no role or an app the user may not call gets `403`; one is made (client ID, secret once, token URL; never the secret in the list); the program gets a 5-minute JWT at the token URL, calls hello as its own client and gets `403` for another app; a wrong secret gets no JWT; last use (Keycloak's events) is shown; a new secret stops the old one at once while a JWT made with it still works; revoked means no new JWT and `403` for the JWTs it has within seconds, delete waits (`409`), a revoked one gets no new secret; a token with no end date for two apps, invisible to another developer; 600 requests a minute by default, one with 3 gets `429` (`x-catalyx-limit: access-token`) on its fourth call while other callers go on, more than 100000 gets `400`. Then the owner check: two new developers, a new admin, dev1 and both1 make tokens; one owner is disabled, one deleted, the admin loses `catalyx-admin`, dev1 loses `invoke` of an app, an app is removed; within 5 minutes those five are revoked by Catalyx with the reason, both1's stays active, and a revoked one gets no new JWT. The throwaway users are deleted |
| Workspaces | [`core/tests/acceptance/workspaces.sh`](../core/tests/acceptance/workspaces.sh) | Only with `workspaces.enabled`, Kubeflow, `testUsers=true` and a cluster-admin `KUBECONFIG` (the test cluster; `--no-team` skips the team part). Personal: a user without a role gets `403`; dev1's personal workspace is made on the first visit and becomes ready (namespace, quota, home volume); a notebook beyond the plan or with an image the plan does not offer is refused by the API (`409`, `"error":"limit"`), and one made past the API (server dry run) is refused by Kubernetes (the admission policy); a notebook within the plan is made and its pod runs (the test does not sign in through oauth2-proxy, so it does not open the page); a file written in the home volume survives the pod being deleted, and a VS Code notebook made after the first was deleted finds it; stop and start; an admin who is not a member cannot stop it (`403`); an admin sees it in the console list and a developer cannot use the console. Team: an admin makes a team with a lead; the lead adds dev1, who becomes a member within one reconcile run with Kubeflow's binding and a home volume; a member cannot ask for a deletion; the lead removes dev1, whose home volume then waits on Awaiting deletion and is not deleted; an admin keeps it, archives the team, cannot approve without typing its name, approves (with a second admin when four eyes is on), and the reconciler deletes the namespace; the audit has the decisions. It leaves dev1's personal workspace and home volume in place |
| Observability | [`addons/observability/tests/pipeline.sh`](../addons/observability/tests/pipeline.sh) | No cluster: a throwaway Kubernetes 1.31 API server, Loki, Fluent Bit and Grafana in containers, with `addons/observability/chart` rendered. Kubernetes accepts its 33 objects; 15 rights checks (each account reads what it needs, no secrets); Fluent Bit reads kubelet-format log files with its own token and sends the watched namespace's lines with their labels and leaves the rest out; Grafana starts as an arbitrary UID, provisions both data sources and the dashboards, and every Loki panel answers; a SIEM receiver over TLS gets the lines as RFC 5424 syslog with the right header (17 checks). `static-checks.sh` runs it, and the alert rules' unit tests ([`addons/observability/tests/rules-test.yaml`](../addons/observability/tests/rules-test.yaml), `promtool test rules`: the backup and API error alerts fire when they should and not otherwise), and parses every Prometheus query of the dashboards |
| Policies | [`addons/kubeflow/tests/policies.sh`](../addons/kubeflow/tests/policies.sh) | No cluster: a throwaway Kubernetes 1.31 API server in containers runs `addons/kubeflow/overlay/catalyx-workspaces.yaml`, `catalyx-hosting.yaml` and `models-namespace.yaml` through 108 cases (the reconciler's and the API's rights, the scope policy, the notebook limits policy, the model-serving quota, the apps' policies including KEDA's ScaledObjects, D89). `static-checks.sh` runs it |
| Kubeflow removal | [`addons/kubeflow/tests/uninstall.sh`](../addons/kubeflow/tests/uninstall.sh) | No cluster: K3s 1.31 in a container with a stand-in install (our label on namespaces, CRDs, a profile and cluster-wide objects; a Pipelines webhook without it) and objects that are not ours beside it; `uninstall.sh` through 42 cases: what blocks it (a workspace's profile, a notebook elsewhere, the reconciler) and that nothing then changes, the plan, a wrong answer, an object whose finalizer holds (it stops before the namespaces, and a rerun goes on), what is removed and what is kept. `static-checks.sh` runs it |
| KEDA scripts | [`addons/keda/tests/scripts.sh`](../addons/keda/tests/scripts.sh) | No cluster, no containers: a stand-in kubectl that plays a cluster with OperatorHub; `install.sh` and `uninstall.sh` through 37 cases (what blocks: no catalog entry, a Prometheus Adapter or another KEDA, no cluster admin, a ScaledObject in use; the pinned version and manual approval; only that install plan approved; the order of changes; a rerun). `static-checks.sh` runs it |
| Network | [`tests/network-policies.sh`](../tests/network-policies.sh) | No cluster: K3s 1.31 in a container (kube-router enforces NetworkPolicy) with the three charts' policies as rendered and the model namespace's; stand-in pods with each component's labels and ports (KEDA's operator among them, D89; the API to Prometheus and Loki, D93), 88 connections tried against the contracts in [architecture.md](architecture.md#contracts-between-namespaces), allowed and refused (D65). `static-checks.sh` runs it, and checks that the names crossing namespaces agree |
| Identity | [`core/tests/acceptance/identity.sh`](../core/tests/acceptance/identity.sh) | Keycloak only: reachable, tokens carry the right issuer, audience and roles. For installs without the API and web |
| Browser | [`core/tests/e2e/run.sh`](../core/tests/e2e/run.sh) | Playwright in a container: each test user lands on Home and sees the right menu, live panels and preview screens (each with its Preview note); the API calls from the panels succeed; a task typed on Home opens a draft chat; an admin works like a developer and switches to the admin console and back; the user menu closes on Escape and signs out; Keycloak's account page opens; Systems shows a developer the nine systems without details and an admin their details and links; the day/night toggle switches the theme and remembers it; the manifesto opens and closes; the Playground calls hello with the developer's own token (GET and POST) and offers the CA certificate when the cluster serves one; a developer makes an access token with 60 requests a minute, sees its client ID, secret and token URL once, tries it in the Playground (which gets the JWT from Keycloak), copies the two-step curl with the whole secret, makes a new secret (the old one gets `401` from Keycloak, the new one works), revokes it and gets no JWT; a Catalyx admin can manage users in Keycloak's console |

The test users all have the password from `passwords.testUsers` (or `test-password` in your Secret):

| User | Has |
| --- | --- |
| `dev1` | `catalyx-developer` |
| `admin1` | Member of `catalyx-admins` (so `catalyx-admin`) |
| `both1` | `catalyx-developer` and `catalyx-admin` |
| `norole1` | Nothing |

Two things the tests rely on:

- Every `401` must come from the API: its error bodies carry `"source":"catalyx-api"`, so a refusal from an
  ingress or router does not count as a pass.
- Keycloak's admin API accepts tokens only from Keycloak's own clients. The permission tests get admin
  tokens from `admin-cli`, not from the `catalyx-acceptance` client.

## Conventions

- Code, comments and docs in English.
- One `values.yaml` for every cluster. A new setting needs: `values.yaml` (with a comment), the schema, the
  template, a render check.
- Before changing the architecture, read [decisions.md](decisions.md); add a decision when you make one.
- The full loop (static checks, build, deploy and tests on the test cluster, a click-through of the UI, the image commit) is in
  [`.claude/skills/catalyx-way/SKILL.md`](../.claude/skills/catalyx-way/SKILL.md). Its `scripts/static-checks.sh`
  changes no cluster; `scripts/ui-walk.sh` opens every screen from every other one, clicks every preview
  action, fails on browser errors and saves screenshots; `scripts/ui-local.sh` shows every screen without
  a cluster (the build in a container, sign-in and the API faked with sample data; light, dark and phone,
  as a developer and as an admin) and fails on a browser error or a sideways scrollbar on a phone.
- Exact versions of everything are in [versions.md](versions.md).
- The realm file changes running Keycloaks only by hand: [access.md](access.md#changing-the-realm-on-a-live-install).

## Web UI

| Rule | Why |
| --- | --- |
| Colours, sizes and radii only through the variables in [`styles/tokens.css`](../core/web/src/styles/tokens.css) (Vodafone palette: VF Red for accents, greys for structure, secondary colours only for status), each defined for `light` and `dark` | One place to change the look; both themes stay complete. [`styles/README.md`](../core/web/src/styles/README.md) is the design guide: the tokens, the shared components of `ui.tsx`, the classes, and which file holds which screen |
| The theme is `<html data-theme>`: set before the first paint by `index.html`, changed by the toggle in the signed-in app ([`theme.ts`](../core/web/src/theme.ts)), stored in `localStorage` | No flash of the wrong theme; follows the system until the user picks one |
| The landing page has its own fixed dark palette ([`styles/landing.css`](../core/web/src/styles/landing.css)); the app's themes use soft tones: warm stone greys by day, charcoal around VF Dark Grey `#25282B` by night, no pure `#fff` or `#000` surfaces | Owner's choice: the dark landing stays; pure white and black are too harsh for long use |
| Nothing from the internet: the font is bundled into the build (the Vodafone typeface when installed, else Inter from `@fontsource-variable/inter`), no CDNs or external images | The page works on clusters without internet access |
| Icons come from [`icons.tsx`](../core/web/src/icons.tsx) only: Lucide (`lucide-react`, bundled at build time) under our own names, one size and line weight; a new icon is a named import and one line there. Product logos come from [`logos.tsx`](../core/web/src/logos.tsx) (`SystemLogo`, `ToolLogo`, `BrandLogo`): paths copied from `simple-icons`, one colour; a product without a logo there gets a Lucide icon, never a drawing of ours (D72) | A real icon set and the products' own marks, with nothing loaded at run time; one file to change the look |
| The Vodafone logo is never redrawn; the Catalyx mark is our own. The official logo file goes in as an asset when we have it | Brand rules |
| The landing page fits one screen on a desktop (no scrolling); smaller screens flow naturally. It is a deep wine red settling into charcoal, with bright red only on *Sign in*; it says what works today and marks what comes next as a preview, and names the environment | The first screen says what Catalyx does today and where to sign in, without a wall of bright red to read through |
| A screen without a backend is a preview: its sample data lives in [`core/web/src/preview/data.ts`](../core/web/src/preview/data.ts), it shows `PreviewNote`, its actions are `PreviewButton`s (a click only shows a note that nothing changed), and the top bar tags it *Preview*. When a screen gets its backend, drop all three and add the view to `LIVE` in `App.tsx` | Sample rows must never pass for real deployments (D38) |
| Design work follows the `frontend-design` skill (`.claude/skills/frontend-design`) within the brand rules above: a short plan first, then the code, then screenshots in light, dark and phone (`ui-local.sh`). Wide screens get content (a side column, a list beside its detail), not empty margins | One method for every screen, so new screens look like they belong; the brand rules stay the brief |
| Flows, forms, errors and accessibility follow the `ux-design` skill, components and their states the `react-ui-design` skill (`.claude/skills/`); their *In Catalyx Core* sections say where our rules win. A UI review is a heuristic review with findings ranked by severity | The same checklist for every screen, so usability problems are found before the owner finds them |
| ⌘K / Ctrl K (or *Go to…* in the top bar) opens the command palette ([`palette.tsx`](../core/web/src/palette.tsx)): every screen the person's roles show in the sidebar, *New task* and the theme, found by typing; arrows, Enter, Esc. A new screen gets its icon in `ICONS` and, if useful, words in `KEYWORDS` (`App.tsx`) | Experts jump without the mouse; it offers only what the sidebar and top bar already do |
| A row with details opens with a click anywhere on it: the row gets `className="row-click"` and `onClick={rowToggle}`, its toggle button `data-row-toggle` (`ui.tsx`). Clicks on controls in the row and text selection are left alone; the button stays the keyboard's way | A big target (Fitts); the button keeps it reachable by keyboard and screen readers |
| Every screen has an address: `#/<screen>` (`PATHS` in `App.tsx`; the console's under `#/console/…`, admins only). Back, forward, refresh and a shared link open the same screen; the sign-in carries the address in the OIDC `state` and returns to it. A new screen gets a path | People share links and use the browser's back button; a page that forgets where it was feels broken |
| Calm screens: what repeats in every row is quiet, only what differs stands out. Normal states are a dot and a word (`StatePill` ok/idle), states that need a look are filled; identifiers in rows are plain muted mono, not boxes; with a mouse, a row's secondary buttons, in-row choices and delete/revoke show their frame or red only when the row is pointed at or focused (touch screens keep them); red is for the primary action, errors, the active item and the console's own mark; one primary button per screen, in a chat the approval | A long list with a framed button, a coloured pill and a red word in every row tires the eye and hides the two rows that matter |
| Labels are sentence case (`h4`, table heads, menu labels); only short badges (*Preview*, *Console*) are capitals. On touch screens (`pointer: coarse`) controls grow to 36–44px | Capitals are harder to read; a 28px control is too small for a finger (WCAG 2.5.8 asks 24px, 40px is comfortable) |
| Keep the `data-testid` attributes when changing the markup | The browser tests find elements by them |
| Showing or hiding something by role is display only | The API checks every role again |

