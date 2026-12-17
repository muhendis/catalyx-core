-- Workspaces (D57): plans, workspaces, their members, exceptions, images, deletions waiting for an admin,
-- settings and the audit trail. Notebooks are not here: Kubernetes holds them (docs/workspaces.md).
-- Migrations only ever add (expand, then contract a release later), so the previous image still runs.

CREATE TABLE plans (
    id          BIGSERIAL PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,
    kind        TEXT NOT NULL CHECK (kind IN ('personal', 'team')),
    limits      JSONB NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE images (
    key         TEXT PRIMARY KEY CHECK (key ~ '^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$'),
    name        TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('jupyter', 'vscode')),
    image       TEXT NOT NULL,
    enabled     BOOLEAN NOT NULL DEFAULT true,
    sort        INT NOT NULL DEFAULT 0,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE workspaces (
    id              BIGSERIAL PRIMARY KEY,
    kind            TEXT NOT NULL CHECK (kind IN ('personal', 'team')),
    name            TEXT NOT NULL UNIQUE,
    display_name    TEXT NOT NULL,
    namespace       TEXT NOT NULL UNIQUE,
    owner_sub       TEXT UNIQUE,              -- personal: the Keycloak user id
    owner_username  TEXT,
    owner_email     TEXT,
    group_id        TEXT,                     -- team: the Keycloak group /teams/<name>
    plan_id         BIGINT NOT NULL REFERENCES plans (id),
    state           TEXT NOT NULL DEFAULT 'creating'
                    CHECK (state IN ('creating', 'ready', 'failed', 'archived', 'deleting', 'deleted')),
    state_reason    TEXT,
    adopted         BOOLEAN NOT NULL DEFAULT false,   -- a profile that existed before (its owner is kept)
    created_by      TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK ((kind = 'personal') = (owner_sub IS NOT NULL))
);

-- Who is in a workspace, as the reconciler last saw it in Keycloak, and their home volume there.
CREATE TABLE workspace_members (
    workspace_id    BIGINT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
    person_sub      TEXT NOT NULL,
    username        TEXT NOT NULL,
    email           TEXT,
    role            TEXT NOT NULL CHECK (role IN ('owner', 'lead', 'member', 'viewer')),
    home_pvc        TEXT NOT NULL,
    state           TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'left', 'offboarded')),
    since           TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, person_sub),
    UNIQUE (workspace_id, home_pvc)
);

-- Limits that differ from the plan: for a whole workspace (person_sub NULL) or one person in it.
CREATE TABLE exceptions (
    id              BIGSERIAL PRIMARY KEY,
    workspace_id    BIGINT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
    person_sub      TEXT,
    person_name     TEXT,
    limits          JSONB NOT NULL,
    reason          TEXT NOT NULL,
    set_by          TEXT NOT NULL,
    until           TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX exceptions_target ON exceptions (workspace_id, COALESCE(person_sub, ''));

-- Data is deleted only when an admin approves it (docs/workspaces.md, "Nothing is deleted without an admin").
CREATE TABLE deletions (
    id              BIGSERIAL PRIMARY KEY,
    kind            TEXT NOT NULL CHECK (kind IN ('workspace', 'home')),
    workspace_id    BIGINT NOT NULL REFERENCES workspaces (id),
    person_sub      TEXT,
    person_name     TEXT,
    reason          TEXT NOT NULL CHECK (reason IN ('user-disabled', 'user-deleted', 'left-team', 'team-archived', 'requested')),
    note            TEXT,
    requested_by    TEXT NOT NULL,
    requested_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    state           TEXT NOT NULL DEFAULT 'pending'
                    CHECK (state IN ('pending', 'approved', 'deleted', 'kept', 'cancelled')),
    first_approver  TEXT,                     -- four eyes: the first admin's approval
    decided_by      TEXT,
    decided_at      TIMESTAMPTZ,
    decision_reason TEXT,
    CHECK ((kind = 'home') = (person_sub IS NOT NULL))
);
CREATE UNIQUE INDEX deletions_open ON deletions (kind, workspace_id, COALESCE(person_sub, ''))
    WHERE state IN ('pending', 'approved');

CREATE TABLE settings (
    key         TEXT PRIMARY KEY,
    value       JSONB NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE audit (
    id          BIGSERIAL PRIMARY KEY,
    at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    actor_sub   TEXT NOT NULL,
    actor_name  TEXT NOT NULL,
    action      TEXT NOT NULL,
    target      TEXT NOT NULL,
    detail      JSONB NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_at ON audit (at DESC);

-- Starting values: deliberately small (decision 12); admins change them in the console.
INSERT INTO images (key, name, kind, image, sort) VALUES
    ('jupyter-scipy', 'JupyterLab (SciPy)', 'jupyter', 'ghcr.io/kubeflow/kubeflow/notebook-servers/jupyter-scipy:v1.10.0', 10),
    ('jupyter-pytorch-cuda', 'JupyterLab (PyTorch, CUDA)', 'jupyter', 'ghcr.io/kubeflow/kubeflow/notebook-servers/jupyter-pytorch-cuda-full:v1.10.0', 20),
    ('codeserver-python', 'VS Code (Python)', 'vscode', 'ghcr.io/kubeflow/kubeflow/notebook-servers/codeserver-python:v1.10.0', 30);

INSERT INTO plans (name, kind, limits) VALUES
    ('Personal', 'personal', '{"notebooksPerPerson": 2, "runningPerPerson": 1, "cpuPerNotebook": "2", "memoryPerNotebook": "8Gi",
      "gpuPerNotebook": 0, "homeSize": "20Gi", "sharedSize": "0", "totalCpu": "2", "totalMemory": "8Gi", "totalGpu": 0,
      "totalNotebooks": 2, "images": ["jupyter-scipy", "codeserver-python"]}'),
    ('Team standard', 'team', '{"notebooksPerPerson": 2, "runningPerPerson": 1, "cpuPerNotebook": "4", "memoryPerNotebook": "16Gi",
      "gpuPerNotebook": 0, "homeSize": "20Gi", "sharedSize": "100Gi", "totalCpu": "8", "totalMemory": "32Gi", "totalGpu": 0,
      "totalNotebooks": 10, "images": ["jupyter-scipy", "codeserver-python"]}'),
    ('Team GPU', 'team', '{"notebooksPerPerson": 2, "runningPerPerson": 1, "cpuPerNotebook": "4", "memoryPerNotebook": "32Gi",
      "gpuPerNotebook": 1, "homeSize": "50Gi", "sharedSize": "200Gi", "totalCpu": "8", "totalMemory": "64Gi", "totalGpu": 1,
      "totalNotebooks": 10, "images": ["jupyter-scipy", "jupyter-pytorch-cuda", "codeserver-python"]}');

INSERT INTO settings (key, value) VALUES
    ('fourEyes', 'false'),
    ('homeStorageClass', '""'),
    ('sharedStorageClass', '""'),
    ('sharedAccessMode', '"ReadWriteOnce"'),
    -- Room in every workspace's quota for what Kubeflow runs there besides notebooks (Pipelines' two
    -- Deployments and Istio's proxies) and for volumes made outside Catalyx.
    ('quotaOverhead', '{"cpu": "1", "memory": "2Gi", "storage": "10Gi", "volumes": 5}');
