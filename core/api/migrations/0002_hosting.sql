-- App hosting (D75 to D78, docs/hosting.md): a team's apps and every version of their spec. What runs is
-- read from Kubernetes; secret values are never stored here. Migrations only ever add (see 0001).

CREATE TABLE apps (
    id                BIGSERIAL PRIMARY KEY,
    -- Also the Kubernetes names and the gateway path /gateway/<name>/; a deleted app's name gets '~<id>'.
    name              TEXT NOT NULL,
    workspace_id      BIGINT NOT NULL REFERENCES workspaces (id),
    namespace         TEXT NOT NULL,
    protocol          TEXT NOT NULL CHECK (protocol IN ('http', 'grpc', 'mcp', 'a2a')),
    description       TEXT,
    current_revision  INT NOT NULL DEFAULT 1,
    state             TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'deleted')),
    created_by        TEXT NOT NULL,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_by        TEXT,
    deleted_at        TIMESTAMPTZ
);
CREATE UNIQUE INDEX apps_name ON apps (name) WHERE state = 'active';
CREATE INDEX apps_workspace ON apps (workspace_id);

-- One version of an app's spec; a change or a rollback adds one, none is ever changed.
CREATE TABLE app_revisions (
    app_id      BIGINT NOT NULL REFERENCES apps (id) ON DELETE CASCADE,
    revision    INT NOT NULL,
    spec        JSONB NOT NULL,
    note        TEXT,
    created_by  TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (app_id, revision)
);
