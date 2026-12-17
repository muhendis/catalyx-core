# Install

How to install, check, upgrade and remove Catalyx Core on a cluster. The same chart and the same settings
file (`charts/catalyx/values.yaml`) work on K3s, any Kubernetes and OpenShift. The only things you give
per cluster are its two web addresses and the registry its API and web images are in.

- What gets installed and why: [architecture.md](architecture.md)
- OpenShift step by step: [openshift.md](openshift.md)
- Day-2 tasks (passwords, backups, external database): [operations.md](operations.md)

## In short

```bash
helm upgrade --install catalyx charts/catalyx -n ai-platform-poc \
  --set hosts.app=<app address> \
  --set hosts.identity=<identity address> \
  --set imageRegistry=<registry> \
  --wait --timeout 15m
helm test catalyx -n ai-platform-poc
```

The namespace is `ai-platform-poc`.

## 1. Prepare the cluster

The chart installs the application. The cluster provides the basics around it, set up once per cluster:

| The cluster needs | K3s on the dev laptop | OpenShift | Any other Kubernetes |
| --- | --- | --- | --- |
| The namespace `ai-platform-poc` | `make platform` creates it | An existing project; namespace-admin rights are enough | Create it |
| An ingress controller (the default IngressClass) with a TLS certificate for your addresses | `make platform` installs Traefik with a wildcard certificate | Already there: the OpenShift router and its certificate | Yours. No default certificate? Put a TLS Secret's name in `ingress.tlsSecret` |
| DNS for the two addresses | Nothing to do: `sslip.io` | Nothing to do: `*.apps.<cluster>` | Point both names at the ingress controller |
| Disk space (a default StorageClass) | Built in (`local-path`) | Built in | Built in, or set `postgres.storage.className` |
| Images it can pull | The dev registry `localhost:5000` (`make build`) | Its internal registry (`scripts/build-openshift.sh` builds there), or a registry it can reach | A registry it can reach, and a pull secret in `imagePullSecrets` |

The chart needs no cluster-admin rights: it creates no CRDs, no cluster roles and no cluster-wide objects.

Its NetworkPolicies (D65) refuse every incoming connection that is not written down, and open the public
port 8080 and the health and metrics ports from anywhere. They work on any network plugin that enforces
NetworkPolicy and lets a pod's own node reach it (the Kubernetes rule; OpenShift's OVN-Kubernetes and K3s
do). On a cluster without such a plugin they have no effect.

Catalyx is the core of a larger platform: LiteLLM, observability and Kubeflow are add-ons, each in its own
namespace with its own install. The order: [openshift.md](openshift.md#the-whole-platform-in-order).

## 2. Choose the addresses and the image registry

| Address | Serves |
| --- | --- |
| App address (`hosts.app`) | The web UI, the API under `/api`, the published services under `/gateway/<service>/` |
| Identity address (`hosts.identity`) | Keycloak: sign-in pages and admin console |
| Kubeflow address (`hosts.kubeflow`, optional) | Not served by this chart: Kubeflow's own address. Set, the chart creates the Keycloak client `kubeflow` for it ([access.md](access.md#apps-that-sign-in-with-keycloak)) |
| LiteLLM address (`hosts.litellm`, optional) | Not served by this chart: LiteLLM's address ([litellm.md](litellm.md)). Set, the chart creates the Keycloak client `litellm` |
| Grafana address (`hosts.grafana`, optional) | Not served by this chart: the monitoring's address ([observability.md](observability.md)). Set, the chart creates the Keycloak client `grafana` |

| Cluster | App address | Identity address |
| --- | --- | --- |
| K3s on the dev laptop | `catalyx.192.168.1.107.sslip.io` | `id.192.168.1.107.sslip.io` |
| OpenShift | `catalyx-ai-platform-poc.<apps-domain>` | `id-ai-platform-poc.<apps-domain>` |

Kubeflow and LiteLLM: `kubeflow.192.168.1.107.sslip.io` and `litellm.192.168.1.107.sslip.io` on the laptop
(`make deploy` sets them), `kubeflow-ai-platform-poc.<apps-domain>` and `litellm-ai-platform-poc.<apps-domain>`
on OpenShift.
| Any other Kubernetes | Any name that reaches your ingress | Any name that reaches your ingress |

On OpenShift the apps domain comes from `oc get ingresses.config cluster -o jsonpath='{.spec.domain}'`.

The image registry (`imageRegistry`) is where this cluster pulls the API and web images from. The images are
`<imageRegistry>/catalyx-api:<commit>` and `<imageRegistry>/catalyx-web:<commit>`; the commit tags are in
`values.yaml` and the same on every cluster.

| Cluster | Image registry | Images built by |
| --- | --- | --- |
| K3s on the dev laptop | `localhost:5000/catalyx-core` | `make build` (`scripts/build.sh`) |
| OpenShift | `image-registry.openshift-image-registry.svc:5000/ai-platform-poc` (its internal registry) | `scripts/build-openshift.sh` ([openshift.md](openshift.md)) |
| Any other Kubernetes | A registry it can reach, with a pull secret in `imagePullSecrets` | `REGISTRY=<registry> scripts/build.sh` |

Choose them carefully. The identity address is written into every token as the issuer, so changing it
signs everyone out. The app address is written into the realm at its first import as the only place
Keycloak sends users back to after sign-in; changing it later also needs the `catalyx-web` client's
redirect URIs changed in the running Keycloak
([access.md](access.md#changing-the-realm-on-a-live-install)).

## 3. Install

```bash
helm upgrade --install catalyx charts/catalyx -n ai-platform-poc \
  --set hosts.app=<app address> \
  --set hosts.identity=<identity address> \
  --set imageRegistry=<registry> \
  --wait --timeout 15m
```

The same command also upgrades an existing install. Add a flag only when it applies:

| Add | When |
| --- | --- |
| `--set testUsers=true` | Test clusters. Creates the users `dev1`, `admin1`, `both1`, `norole1` and the clients the automated tests use. Never in production |
| `--set passwords.existingSecret=<name>` | Production. Passwords come from your own Secret instead of the built-in defaults ([details](operations.md#passwords)) |
| `--set api.enabled=false --set web.enabled=false` | The API and web images are not built for this cluster yet. Installs only Keycloak and PostgreSQL; `imageRegistry` is then not needed |

If something is wrong, the chart stops before changing anything and says what to fix: a missing address or
image registry,
a placeholder like `<apps-domain>`, a misspelled setting, a malformed image name, or a passwords Secret
that lacks a key.

What happens during the install:

1. The ConfigMaps, the Secret and the PostgreSQL disk are created.
2. PostgreSQL starts; Keycloak connects to it and imports the `catalyx` realm (first install only).
3. The API starts and reports ready once it has loaded Keycloak's signing keys; the web UI starts.
4. The API gateway starts and gets its routes from the API within seconds; the sample app hello starts.
5. After every install or upgrade, the Job `catalyx-keycloak-admin` creates the permanent Keycloak admin
   `catalyx-kc-admin` and deletes the temporary one.

The first install takes a few minutes, mostly Keycloak's first start.

## 4. Check it

```bash
helm test catalyx -n ai-platform-poc      # from inside the cluster: Keycloak, API, gateway and web answer correctly
helm status catalyx -n ai-platform-poc    # the addresses and where the passwords are
```

Then open `https://<app address>` in a browser and sign in. As a developer, *Playground* → *Send* calls the
sample app through the gateway and should answer `hello world`. With `testUsers=true` the full test suites
can run too ([development.md](development.md#tests)).

## Examples

**K3s on the dev laptop.** One command does everything:

```bash
sudo systemctl start k3s
make up      # prepare the cluster, start the registry, build the images, install, run the API tests
make e2e     # browser tests
```

`make deploy` alone runs only the install command (with `testUsers=true`). The browser needs to trust the
laptop's own certificate authority, stored in Secret `catalyx-ingress-tls` (key `ca.crt`); once it does, the
Playground offers the same file for programs (`/ca.crt`). If the laptop's
IP address changes, change `DOMAIN` in the [Makefile](../Makefile) and run `make platform deploy`.

**OpenShift.** After `oc login` ([openshift.md](openshift.md) has every step):

```bash
APPS=$(oc get ingresses.config cluster -o jsonpath='{.spec.domain}')
helm upgrade --install catalyx charts/catalyx -n ai-platform-poc \
  --set hosts.app=catalyx-ai-platform-poc.$APPS \
  --set hosts.identity=id-ai-platform-poc.$APPS \
  --set hosts.kubeflow=kubeflow-ai-platform-poc.$APPS \
  --set hosts.litellm=litellm-ai-platform-poc.$APPS \
  --set hosts.grafana=grafana-ai-platform-poc.$APPS \
  --set imageRegistry=image-registry.openshift-image-registry.svc:5000/ai-platform-poc \
  --wait --timeout 15m
```

The three last addresses only create the Keycloak clients for Kubeflow, LiteLLM and Grafana; leave out
those not installed. Metrics and logs: [observability.md](observability.md), a chart of its own that a
cluster admin installs.

## Upgrade

Run the install command again with the same addresses and registry. New API or web code: build the images,
commit `values.yaml`, then run it. Things to know:

- Pods restart only when their own settings change (each pod carries a checksum of its ConfigMap and Secret).
- Keycloak is replaced all at once (`Recreate`), so only one Keycloak version changes the database at a time.
  Expect a short sign-in outage during a Keycloak upgrade.
- The realm file in Git is **not** re-imported into an existing realm. Realm changes (a new role, for example)
  must also be applied to the running Keycloak: [access.md](access.md#changing-the-realm-on-a-live-install).
- Disk sizes (`postgres.storage`, `backup.storage`) are fixed after the first install.
- Changing a password needs a step in the running service first: [operations.md](operations.md#passwords).

## Uninstall

```bash
helm uninstall catalyx -n ai-platform-poc
```

The two PVCs (`data-catalyx-postgres-0` and `catalyx-postgres-backup`) are kept on purpose, so the data
survives. A new install with the same names picks them up again. To remove the data too, delete them by hand:

```bash
kubectl -n ai-platform-poc delete pvc data-catalyx-postgres-0 catalyx-postgres-backup
```

## Settings

Everything is in [`charts/catalyx/values.yaml`](../charts/catalyx/values.yaml), with a comment on every
setting and a safe default. There are no per-environment values files. A checker
([`values.schema.json`](../charts/catalyx/values.schema.json)) rejects unknown or invalid values before the
install starts.

| What | Settings |
| --- | --- |
| Addresses | `hosts.app`, `hosts.identity` (given in the install command); `hosts.kubeflow`, `hosts.litellm`, `hosts.grafana` (optional: the Keycloak clients of those apps) |
| Image registry | `imageRegistry` (given in the install command); `api.image`, `web.image` are `name:commit`, written by the build scripts |
| Ingress | `ingress.className` (empty: the cluster's default), `ingress.tlsSecret` (empty: the controller's certificate), `ingress.annotations`, `ingress.caSecret` (a Secret whose key `ca.crt` is a private CA the app offers for download at `/ca.crt`; missing = nothing offered) |
| Each component | `api`, `web`, `keycloak`, `postgres`: `image`, `replicas`, `resources` |
| API gateway | `gateway.enabled`, `gateway.image`, `gateway.replicas`, `gateway.resources`, `gateway.services` (always-on services), `gateway.hello` (the sample app: `enabled`, `replicas`, `resources`) ([gateway.md](gateway.md)) |
| Database | `postgres.enabled` (our own PostgreSQL), or `externalDatabase` (a company PostgreSQL) |
| Disk sizes | `postgres.storage`, `backup.storage` (fixed after the first install) |
| Passwords | `passwords.existingSecret`, or the defaults under `passwords` |
| Backup | `backup.enabled`, `backup.schedule`, `backup.keepDays` |
| Where pods run | `nodeSelector`, `tolerations`, `affinity`, `priorityClassName` |
| Security | `networkPolicy` (on: every pod refuses incoming connections that are not written down, D65), `podSecurityContext` (leave empty unless your storage needs an `fsGroup`; never on OpenShift) |
| Images | `imagePullPolicy`, `imagePullSecrets` |
| Labels | `commonLabels`, `podAnnotations` |
| Test users | `testUsers` (off by default) |
| Workspaces | `workspaces.enabled` (off by default; needs `hosts.kubeflow`, the API and Kubeflow with `platform/kubeflow/catalyx-workspaces.yaml`), `workspaces.replicas`, `reconcileSeconds`, `litellmNamespace`, `database`, `resources` ([workspaces.md](workspaces.md)) |
| Metrics | `metrics.enabled` |
| Name shown in the admin console | `environment` (empty: the app address) |

## Before production

- [ ] Passwords from your own Secret (`passwords.existingSecret`). The built-in defaults are in Git and only
      meant for laptops and trials.
- [ ] Test users off (the default; just don't add `testUsers=true`).
- [ ] The `catalyx-admins` group holds only the people who should grant permissions (they can assign any
      realm role in this MVP: [access.md](access.md#mvp-limit)).
- [ ] Images in a registry the cluster can reach (`imageRegistry`), tagged with the commit by the build scripts.
      With several clusters (test, then prod): one shared registry, so prod runs the tested image (D11).
- [ ] The addresses are covered by the ingress controller's certificate, or by `ingress.tlsSecret`.
- [ ] Backups are copied off the cluster, or a company PostgreSQL with its own backups (`externalDatabase`).
- [ ] Access tokens and published services reviewed: who owns what (the app lists every token for admins).
- [ ] With workspaces: plans sized in Console → Workspaces before people start, the Awaiting deletion
      alert in your monitoring ([operations.md](operations.md#workspaces)), and the workspace volumes
      (`catalyx.io/backup=true`) in the platform's backups.
- [ ] `replicas` and `resources` sized for the expected load. Keycloak with two or more replicas forms a
      cluster by itself.
