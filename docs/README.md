# Catalyx Core documentation

| Page | Read it to |
| --- | --- |
| [overview.md](overview.md) | Know what Catalyx Core is, what it does today and what comes next |
| [architecture.md](architecture.md) | Understand the design of the whole AI platform (Catalyx Core, LiteLLM, Kubeflow): namespaces and what runs in each, the contracts between them, install order, addresses, one sign-in, components, request flows, security model, Kubernetes objects |
| [diagrams.md](diagrams.md) | See the parts and every flow as pictures: sign-in, calls through the gateway, access tokens, publishing, builds; LiteLLM and Kubeflow sign-in, a model call, a notebook, where Kubeflow refuses a request, the OpenShift install order |
| [install.md](install.md) | Install, check, upgrade or remove it on OpenShift or any Kubernetes |
| [openshift.md](openshift.md) | Install the whole platform on OpenShift in order (Catalyx, LiteLLM, observability, Kubeflow, workspaces, models), and upgrade an older install |
| [access.md](access.md) | Grant permissions, make admins, add a new role |
| [gateway.md](gateway.md) | Publish a service behind the API gateway, give and take access, make access tokens, use the Playground and the sample app hello |
| [litellm.md](litellm.md) | Install LiteLLM, the model gateway, and add models and keys |
| [kubeflow.md](kubeflow.md) | Install Kubeflow (notebooks, Pipelines, KServe) and the model-serving namespace `ai-platform-poc-models` next to Catalyx on the cluster's Istio, with Keycloak sign-in, step by step |
| [workspaces.md](workspaces.md) | Personal and team workspaces (D57): notebooks opened from Catalyx, plans and limits set in the admin console and enforced by Kubernetes, volumes per person and team, deletion only with an admin's approval; built, off by default |
| [hosting.md](hosting.md) | App and model hosting: the 11-step plan, the analysis of what exists, the dependency list, the blockers on this cluster, the decisions waiting and the progress |
| [observability.md](observability.md) | Install the platform's monitoring (Prometheus, Loki, Fluent Bit, Grafana), use its dashboards and logs, send logs to the SIEM |
| [operations.md](operations.md) | Change passwords, back up and restore, use a company database, logs and metrics |
| [development.md](development.md) | Build, run and test it; find your way around the repository; web UI rules |
| [todo.md](todo.md) | See what is built but not yet on the cluster, the decisions waiting, and what comes next |
| [decisions.md](decisions.md) | Know why things are built the way they are |
| [versions.md](versions.md) | See the exact version of every component |

Where to start:

| You are | Start with |
| --- | --- |
| New to the project | [overview.md](overview.md), [diagrams.md](diagrams.md), then [architecture.md](architecture.md) |
| Installing it | [openshift.md](openshift.md) (the whole platform, in order), [install.md](install.md) (Catalyx on any cluster) |
| A Catalyx admin | [access.md](access.md) |
| Calling or publishing an API | [gateway.md](gateway.md) |
| Running it | [operations.md](operations.md) |
| Changing the code | [development.md](development.md) and [decisions.md](decisions.md) |
