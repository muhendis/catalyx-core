---
name: catalyx-way
description: How changes are made in Catalyx Core (Helm chart, Rust API, React web UI, Keycloak realm, scripts, docs) and how they are proven before they count as done. Use it for any change in this repository, small or large, and whenever the owner asks to add a setting or value, a role or permission, a page or screen, a template, an install step, to deploy or test on OpenShift, to fix something that "looks broken", or to write up a decision. Also use it before answering "is it done / does it work", because done here means built, deployed, tested and documented, not just edited.
---

# The Catalyx way of working

Catalyx Core is one Helm chart, a Rust/axum API, a React web app and Keycloak, installed the same way on
OpenShift and any Kubernetes, with add-ons (LiteLLM, observability, Kubeflow) in their own namespaces. The one
cluster is the owner's OpenShift test cluster. The owner reviews results, not diffs, and shares the docs
with others, so the way of working is built around three things: **decide like production**, **change
nothing by surprise**, and **prove every claim**.

The facts (layout, invariants, commands) live in `CLAUDE.md` and `docs/`. This skill is the *process* that
uses them. Read `CLAUDE.md` first if it is not already in context; read `docs/decisions.md` before anything
that touches architecture.

## 1. Decide like production

- **One answer for every cluster.** The same chart and the same `values.yaml` run on the test cluster and in
  production. Never add "on this cluster do X, on that one do Y", environment files, auto-detection or computed values.
  The only per-cluster inputs are `hosts.*`, `imageRegistry` (and `testUsers=true` on test clusters), given
  with `--set`. If a design seems to need a per-environment branch, look for the standard Kubernetes mechanism
  that works everywhere (an Ingress the cluster's default IngressClass serves, a default StorageClass, a
  Secret the user names) instead.
- **Standard objects only.** No vendor CRDs, no subcharts that pin UIDs, no controllers: on OpenShift we are
  namespace-admin only (D6, D30, D32). Things like Argo CD or KServe are the platform's job. The same holds for
  traffic: the API gateway is a plain Envoy Deployment in our namespace (D41), not Istio or kgateway.
- **Pick the best practice yourself.** When a choice is technical, choose the production best practice, do it,
  and say why. Ask the owner only when the answer depends on something they control (company systems,
  cluster-admin rights, money, a product decision). When you ask, give numbered options with your
  recommendation first, so "yes" settles it.
- **Every architecture choice gets a decision row.** Add `| D<n> | **What was decided.** details | Why |` to
  `docs/decisions.md` (next free number). When a new decision replaces an old one, strike the old one through
  and point to the new one; do not silently delete history.

## 2. Change nothing by surprise

The owner works on a live cluster. Two slips in the past (a "harmless" `make` call that ran `make up`, doc
claims that were not true) are why this section exists.

- Before running a command, know what it can trigger: Helm hooks, `--wait` installs, registry pushes, a
  script's default mode. Use the read-only form to look: `helm template`, `helm lint`, a script's `plan`,
  `kubectl ... --dry-run=server`, `git diff`.
- **Never run anything against OpenShift.** The owner runs every cluster step (`oc`, `helm`, the build, the
  tests) with `KUBECONFIG=~/.kube/config`; hand them the exact commands, a prompt, watch or delete on its own
  line. Tests that need a cluster here run in throwaway containers (K3s, a bare API server).
- Do not push images to Docker Hub. Images are built inside OpenShift (`core/scripts/build-openshift.sh`).
- No credentials in Git, except the static defaults the owner chose for `values.yaml`. If the owner pastes a
  password (sudo, cluster), use it only for that command; never write it to a file, a commit or memory.
- Destructive or outward-facing steps (deleting a PVC or namespace, dropping a realm, force-push, anything
  on a shared cluster): stop and ask first, naming the action and the target.
- Tool traps seen here: there is no local Rust toolchain and no `core/web/node_modules`. Build in containers
  (`scripts/static-checks.sh` does). Do not run `npx tsc` in `web/`: without node_modules it downloads an
  unrelated `tsc` package.

## 3. Make the change: recipes

### A new chart setting (value)

A new value is four edits, or it is not finished:

1. `core/chart/values.yaml`: the key with a safe default and a comment that says what it does and when
   to change it.
2. `core/chart/values.schema.json`: the key with a type and, for strings, a pattern
   (`additionalProperties: false` stays, so typos fail at install).
3. The template that uses it. Shared things go through the helpers: `include "catalyx.secretName"`,
   `include "catalyx.db"`, the `catalyx.validate` checks. Config reaches pods as a ConfigMap read with
   `envFrom`, and the pod gets a checksum annotation so it restarts on change.
4. A render check: `helm template` with the value on and off, and the schema rejecting a bad value.
   `scripts/static-checks.sh` covers the standing negatives; add a line for the new one when it matters.

Keep the invariants in `CLAUDE.md`. These are the ones that bite: fixed `catalyx-*` names; no fixed UID or
fsGroup; Postgres `volumeClaimTemplates` never change after install; PVCs only on the default StorageClass;
the backup PVC is bound by the Postgres pod; the API health port 8081 is not in the Service.

### A new permission (role)

A client role of `catalyx-api` in `files/realm-catalyx.json`, **and** in the live realm. The import skips
existing realms, so either change it in Keycloak or say that it has to be changed there. Then
`user.require(ROLE_…)` in Rust, the role name in `core/web/src/auth.ts` if the UI shows it, `docs/access.md`, and
an acceptance test that proves 200 with the role and 403 without.

### The API (Rust)

Token and role checks stay in Rust: signature, `iss`, `aud`, `exp`, then the role. Error bodies carry
`"source":"catalyx-api"`; the tests use it to tell the API's 401/403 from a router's. Build and test
through `scripts/static-checks.sh --api` or the container command in `CLAUDE.md`.

### A service behind the API gateway

Developers publish services from the app (D42): the API keeps each one as Keycloak client `svc-<name>` (role
`invoke`, attributes `catalyx.gateway.*`) and serves Envoy its routes over REST xDS (`core/api/src/gateway.rs`, port
8082). Platform services can instead be an entry in `gateway.services` plus a Keycloak client named after the
audience with the role `invoke`, in Git and in the live realm. `templates/_gateway.tpl` renders Envoy's fixed
part; `scripts/static-checks.sh` has Envoy validate it as an arbitrary UID. The gateway's own answers carry
`"source":"catalyx-gateway"`; `core/tests/acceptance/gateway.sh` proves 404/401/403/200/429 through the ingress and the
publish → approve → call → remove flow. Keycloak changes the API needs (scopes, realm-management roles) go into
the realm JSON and the live realm; test a fresh import in a throwaway local Keycloak container. How-to for others: `docs/gateway.md`.

### The web UI

- Design: for any change people see (a new screen, a layout, "it looks empty or ugly"), load the
  `frontend-design` skill (`.claude/skills/frontend-design`, Anthropic's, Apache 2.0) and follow its two
  passes: a short plan (layout as an ASCII sketch, what fills the width and why), reviewed against the
  brief, then the code, then screenshots and a self-critique. The brief here is fixed: the Vodafone palette,
  the bundled font and the tokens below win over its advice on choosing palettes and typefaces. Use its
  rules on layout, hierarchy, copy, empty states and the "generated look" tells. Wide screens are used
  for content (a side column, a list beside its detail), never left as empty margins.
- UX and React craft: also load `ux-design` (flows, forms, errors, latency, accessibility, the heuristic
  review) and `react-ui-design` (components, states, the review checklist). Their *In Catalyx Core*
  sections at the end override their generic advice (no Tailwind or new libraries, our tokens and font).
  When asked to make the UI "better", start with a heuristic review: findings ranked by severity, fix
  the worst first, then screenshots.
- Look: the Vodafone palette through the CSS variables only, both themes (stone greys by day, charcoal by
  night, never pure white or black), the landing page always dark and one screen. Nothing from the internet:
  the font is bundled, icons are inline SVG, no external images, never redraw the Vodafone logo (D37).
- Keep every `data-testid`; the e2e tests find elements by them. New screens get one.
- A screen without a backend is a **preview** (D38): sample data in `core/web/src/preview/data.ts`, `PreviewNote`
  on the screen, actions as `PreviewButton` (it responds with a note that nothing changed), the view not in
  `LIVE` in `App.tsx`. Sample rows must never pass for real deployments.
- React gotcha that broke navigation once: an effect must not return a value
  (`useEffect(() => el.scrollIntoView())` returns a Promise in current Chromium, and React then calls it as a
  cleanup). Use a block body. Scroll a container, not the window.
- Buttons that do something must not carry `aria-disabled`; screen readers announce them as disabled and
  Playwright refuses to click them.

### Docs

Docs are for people who will run and own this, in English. Before writing a sentence about behaviour, check
it in the code or templates. Which doc to update:

| Change | Doc |
| --- | --- |
| What a user sees or can do | `docs/overview.md` (and its status date) |
| Objects, ports, flows | `docs/architecture.md` |
| Install inputs or steps | `docs/install.md`, `docs/openshift.md` |
| Roles | `docs/access.md` |
| Passwords, backup, external DB, metrics | `docs/operations.md` |
| Build, tests, UI rules | `docs/development.md` |
| A choice and its reason | `docs/decisions.md` |
| A pinned version | `docs/versions.md` |
| Layout or an invariant | `CLAUDE.md` |

## 4. Prove it: the loop

Nothing is "done" until it has gone through this loop. Report the numbers, not "should work".

1. **Static checks, no cluster changes:** `bash .claude/skills/catalyx-way/scripts/static-checks.sh`
   (helm lint, render, schema negatives, web type-check and build in a container; add `--api` for the Rust
   build). Fix everything before going on.
2. **Commit and push the code first.** The build tags images with the commit and builds what is pushed; uncommitted `api/` or `web/`
   changes give a `-dirty-` tag. One concern per commit, a message that says why. End every message with
   the `Co-Authored-By` line the harness gives.
3. **On the OpenShift test cluster, by the owner:** give them the steps (`git pull`,
   `core/scripts/build-openshift.sh`, the `helm upgrade` of each changed part, `helm test`, the acceptance
   tests in `core/tests/acceptance/`, `core/tests/e2e/run.sh`) and keep the ones still to run in
   `docs/todo.md`. Read their failures from what they paste; e2e failures are in
   `core/tests/e2e/test-results/*/error-context.md`.
4. **For UI changes, use it like the owner will:** the owner runs
   `bash .claude/skills/catalyx-way/scripts/ui-walk.sh <out-dir>` against the test cluster and sends the screenshots. It signs in as `both1`, opens every
   sidebar screen from every other one, clicks every preview action, fails on any console or page error,
   and saves screenshots in light, dark and mobile. Then look at the screenshots yourself: layout, wrapping,
   contrast in both themes, nothing cut off on 390 px. Tests passing is not the same as looking right.
   When a screen is added, add its `[nav-testid, screen-testid]` pair in `ui-walk.spec.ts`: to `APP` (the
   sidebar everyone sees) or `CONSOLE` (the admin console).
5. **Pin the images:** the build rewrote the two `image:` lines in `core/chart/values.yaml` on the owner's
   machine. They commit that alone as `Images: catalyx-api/web at <commit>` and push (the remote is private
   GitHub); pull it before the next change.

If a step fails, fix the cause, commit, and run the loop again from the step that matters. Say in the report
which run failed and why; never present a rerun as the first try.

## 5. Report to the owner

The owner writes short, informal Turkish with typos. Read it generously and answer in Turkish. Code, comments,
docs and commit messages stay in English. The report is short:

- **What changed**, in their words, not file names first.
- **How it was proven:** `helm test` result, API `n/18`, e2e `n/n`, the UI walk (transitions, errors), what
  the screenshots showed.
- **What was broken and fixed** along the way, plainly, including your own mistakes.
- **Open decisions** as numbered questions with a recommendation each.

If the owner says something "looks broken" (bozuk) without details, do not argue from passing tests: ask for a
screenshot or the UI walk's screenshots (desktop and mobile) and look; the bug is usually real and visible there.
