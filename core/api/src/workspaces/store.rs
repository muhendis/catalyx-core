//! Catalyx's own database (D57): the policy side of the workspaces. Runtime queries only; the
//! schema is in `core/api/migrations`, applied at start (sqlx takes a PostgreSQL advisory lock, so
//! several replicas starting together migrate once).

use std::time::Duration;

use anyhow::{Context, Result, bail};
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::Value;
use sqlx::{
    PgPool, Postgres, Row, Transaction,
    postgres::{PgConnectOptions, PgPoolOptions, PgRow, PgSslMode},
    types::Json,
};

use super::{Limits, LimitsPatch, Settings};

#[derive(Clone)]
pub struct Store {
    pub pool: PgPool,
}

/// How to reach the database: chart value `workspaces.database` with `externalDatabase`'s host.
pub struct DbConfig {
    pub host: String,
    pub port: u16,
    pub database: String,
    pub user: String,
    pub password: String,
    pub ssl_mode: String,
}

impl DbConfig {
    pub fn from_env() -> Result<Self> {
        let get = |k: &str| std::env::var(k).with_context(|| format!("{k} is required for the workspaces"));
        Ok(Self {
            host: get("CATALYX_DB_HOST")?,
            port: get("CATALYX_DB_PORT")?.parse().context("CATALYX_DB_PORT")?,
            database: get("CATALYX_DB_NAME")?,
            user: get("CATALYX_DB_USER")?,
            password: get("CATALYX_DB_PASSWORD")?,
            ssl_mode: std::env::var("CATALYX_DB_SSLMODE").unwrap_or_else(|_| "disable".into()),
        })
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub id: i64,
    pub name: String,
    pub kind: String,
    pub limits: Limits,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Image {
    pub key: String,
    pub name: String,
    pub kind: String,
    pub image: String,
    pub enabled: bool,
    pub sort: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: i64,
    pub kind: String,
    pub name: String,
    pub display_name: String,
    pub namespace: String,
    pub owner_sub: Option<String>,
    pub owner_username: Option<String>,
    pub owner_email: Option<String>,
    pub group_id: Option<String>,
    pub plan_id: i64,
    pub plan_name: String,
    pub state: String,
    pub state_reason: Option<String>,
    pub adopted: bool,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    pub workspace_id: i64,
    pub person_sub: String,
    pub username: String,
    pub email: Option<String>,
    pub role: String,
    pub home_pvc: String,
    pub state: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Exception {
    pub id: i64,
    pub workspace_id: i64,
    pub workspace: String,
    pub person_sub: Option<String>,
    pub person_name: Option<String>,
    pub limits: LimitsPatch,
    pub reason: String,
    pub set_by: String,
    pub until: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Deletion {
    pub id: i64,
    pub kind: String,
    pub workspace_id: i64,
    pub workspace: String,
    pub namespace: String,
    pub person_sub: Option<String>,
    pub person_name: Option<String>,
    pub reason: String,
    pub note: Option<String>,
    pub requested_by: String,
    pub requested_at: DateTime<Utc>,
    pub state: String,
    pub first_approver: Option<String>,
    pub decided_by: Option<String>,
    pub decided_at: Option<DateTime<Utc>>,
    pub decision_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditEntry {
    pub id: i64,
    pub at: DateTime<Utc>,
    pub actor: String,
    pub action: String,
    pub target: String,
    pub detail: Value,
}

/// Who did something, for the audit trail.
pub struct Actor<'a> {
    pub sub: &'a str,
    pub name: &'a str,
}

impl Actor<'static> {
    pub const RECONCILER: Actor<'static> = Actor { sub: "catalyx-workspaces", name: "catalyx-workspaces" };
}

const WORKSPACE_COLS: &str = "w.id, w.kind, w.name, w.display_name, w.namespace, w.owner_sub, w.owner_username, \
    w.owner_email, w.group_id, w.plan_id, p.name AS plan_name, w.state, w.state_reason, w.adopted, w.created_by, w.created_at";

fn workspace(r: &PgRow) -> Workspace {
    Workspace {
        id: r.get("id"),
        kind: r.get("kind"),
        name: r.get("name"),
        display_name: r.get("display_name"),
        namespace: r.get("namespace"),
        owner_sub: r.get("owner_sub"),
        owner_username: r.get("owner_username"),
        owner_email: r.get("owner_email"),
        group_id: r.get("group_id"),
        plan_id: r.get("plan_id"),
        plan_name: r.get("plan_name"),
        state: r.get("state"),
        state_reason: r.get("state_reason"),
        adopted: r.get("adopted"),
        created_by: r.get("created_by"),
        created_at: r.get("created_at"),
    }
}

fn member(r: &PgRow) -> Member {
    Member {
        workspace_id: r.get("workspace_id"),
        person_sub: r.get("person_sub"),
        username: r.get("username"),
        email: r.get("email"),
        role: r.get("role"),
        home_pvc: r.get("home_pvc"),
        state: r.get("state"),
    }
}

fn deletion(r: &PgRow) -> Deletion {
    Deletion {
        id: r.get("id"),
        kind: r.get("kind"),
        workspace_id: r.get("workspace_id"),
        workspace: r.get("workspace"),
        namespace: r.get("namespace"),
        person_sub: r.get("person_sub"),
        person_name: r.get("person_name"),
        reason: r.get("reason"),
        note: r.get("note"),
        requested_by: r.get("requested_by"),
        requested_at: r.get("requested_at"),
        state: r.get("state"),
        first_approver: r.get("first_approver"),
        decided_by: r.get("decided_by"),
        decided_at: r.get("decided_at"),
        decision_reason: r.get("decision_reason"),
    }
}

impl Store {
    /// Connects and applies the migrations.
    pub async fn connect(c: &DbConfig) -> Result<Self> {
        let ssl = match c.ssl_mode.as_str() {
            "disable" => PgSslMode::Disable,
            "allow" => PgSslMode::Allow,
            "prefer" => PgSslMode::Prefer,
            "require" => PgSslMode::Require,
            "verify-ca" => PgSslMode::VerifyCa,
            "verify-full" => PgSslMode::VerifyFull,
            other => bail!("CATALYX_DB_SSLMODE {other:?} is not a libpq sslmode"),
        };
        let opts = PgConnectOptions::new()
            .host(&c.host)
            .port(c.port)
            .database(&c.database)
            .username(&c.user)
            .password(&c.password)
            .ssl_mode(ssl)
            .application_name("catalyx-api");
        let pool = PgPoolOptions::new()
            .max_connections(10)
            .acquire_timeout(Duration::from_secs(10))
            .connect_with(opts)
            .await
            .with_context(|| format!("database {} on {}:{}", c.database, c.host, c.port))?;
        sqlx::migrate!("./migrations").run(&pool).await.context("database migrations")?;
        Ok(Self { pool })
    }

    pub async fn ping(&self) -> bool {
        sqlx::query("SELECT 1").execute(&self.pool).await.is_ok()
    }

    // ------------------------------------------------------------------ plans and images

    pub async fn plans(&self) -> Result<Vec<Plan>> {
        let rows = sqlx::query("SELECT id, name, kind, limits, updated_at FROM plans ORDER BY kind, name")
            .fetch_all(&self.pool)
            .await?;
        rows.iter().map(plan).collect()
    }

    pub async fn plan(&self, id: i64) -> Result<Option<Plan>> {
        let row = sqlx::query("SELECT id, name, kind, limits, updated_at FROM plans WHERE id = $1")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?;
        row.as_ref().map(plan).transpose()
    }

    pub async fn plan_by_name(&self, name: &str) -> Result<Option<Plan>> {
        let row = sqlx::query("SELECT id, name, kind, limits, updated_at FROM plans WHERE name = $1")
            .bind(name)
            .fetch_optional(&self.pool)
            .await?;
        row.as_ref().map(plan).transpose()
    }

    pub async fn create_plan(&self, name: &str, kind: &str, limits: &Limits) -> Result<Plan> {
        let row = sqlx::query("INSERT INTO plans (name, kind, limits) VALUES ($1, $2, $3) RETURNING id, name, kind, limits, updated_at")
            .bind(name)
            .bind(kind)
            .bind(Json(limits))
            .fetch_one(&self.pool)
            .await?;
        plan(&row)
    }

    pub async fn update_plan(&self, id: i64, name: &str, limits: &Limits) -> Result<Option<Plan>> {
        let row = sqlx::query(
            "UPDATE plans SET name = $2, limits = $3, updated_at = now() WHERE id = $1 RETURNING id, name, kind, limits, updated_at",
        )
        .bind(id)
        .bind(name)
        .bind(Json(limits))
        .fetch_optional(&self.pool)
        .await?;
        row.as_ref().map(plan).transpose()
    }

    /// Only a plan no workspace uses.
    pub async fn delete_plan(&self, id: i64) -> Result<bool> {
        let used: i64 = sqlx::query_scalar("SELECT count(*) FROM workspaces WHERE plan_id = $1")
            .bind(id)
            .fetch_one(&self.pool)
            .await?;
        if used > 0 {
            bail!("in use by {used} workspace(s)");
        }
        Ok(sqlx::query("DELETE FROM plans WHERE id = $1").bind(id).execute(&self.pool).await?.rows_affected() > 0)
    }

    pub async fn images(&self) -> Result<Vec<Image>> {
        let rows = sqlx::query("SELECT key, name, kind, image, enabled, sort FROM images ORDER BY sort, key")
            .fetch_all(&self.pool)
            .await?;
        Ok(rows
            .iter()
            .map(|r| Image {
                key: r.get("key"),
                name: r.get("name"),
                kind: r.get("kind"),
                image: r.get("image"),
                enabled: r.get("enabled"),
                sort: r.get("sort"),
            })
            .collect())
    }

    pub async fn put_image(&self, i: &Image) -> Result<()> {
        sqlx::query(
            "INSERT INTO images (key, name, kind, image, enabled, sort) VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (key) DO UPDATE SET name = $2, kind = $3, image = $4, enabled = $5, sort = $6, updated_at = now()",
        )
        .bind(&i.key)
        .bind(&i.name)
        .bind(&i.kind)
        .bind(&i.image)
        .bind(i.enabled)
        .bind(i.sort)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    // ------------------------------------------------------------------ settings

    pub async fn settings(&self) -> Result<Settings> {
        let rows = sqlx::query("SELECT key, value FROM settings").fetch_all(&self.pool).await?;
        let mut obj = serde_json::Map::new();
        for r in rows {
            let Json(v): Json<Value> = r.get("value");
            obj.insert(r.get("key"), v);
        }
        serde_json::from_value(Value::Object(obj)).context("settings in the database")
    }

    pub async fn put_settings(&self, s: &Settings) -> Result<()> {
        let Value::Object(obj) = serde_json::to_value(s)? else { unreachable!() };
        let mut tx = self.pool.begin().await?;
        for (k, v) in obj {
            sqlx::query(
                "INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = now()",
            )
            .bind(k)
            .bind(Json(v))
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    // ------------------------------------------------------------------ workspaces

    /// Every workspace that is not deleted.
    pub async fn workspaces(&self) -> Result<Vec<Workspace>> {
        let q = format!("SELECT {WORKSPACE_COLS} FROM workspaces w JOIN plans p ON p.id = w.plan_id WHERE w.state <> 'deleted' ORDER BY w.kind DESC, w.name");
        Ok(sqlx::query(&q).fetch_all(&self.pool).await?.iter().map(workspace).collect())
    }

    pub async fn workspace_by_name(&self, name: &str) -> Result<Option<Workspace>> {
        let q = format!("SELECT {WORKSPACE_COLS} FROM workspaces w JOIN plans p ON p.id = w.plan_id WHERE w.name = $1 AND w.state <> 'deleted'");
        Ok(sqlx::query(&q).bind(name).fetch_optional(&self.pool).await?.as_ref().map(workspace))
    }

    pub async fn workspace(&self, id: i64) -> Result<Option<Workspace>> {
        let q = format!("SELECT {WORKSPACE_COLS} FROM workspaces w JOIN plans p ON p.id = w.plan_id WHERE w.id = $1");
        Ok(sqlx::query(&q).bind(id).fetch_optional(&self.pool).await?.as_ref().map(workspace))
    }

    pub async fn personal_of(&self, sub: &str) -> Result<Option<Workspace>> {
        let q = format!("SELECT {WORKSPACE_COLS} FROM workspaces w JOIN plans p ON p.id = w.plan_id WHERE w.owner_sub = $1");
        Ok(sqlx::query(&q).bind(sub).fetch_optional(&self.pool).await?.as_ref().map(workspace))
    }

    pub async fn name_taken(&self, name: &str) -> Result<bool> {
        let n: i64 = sqlx::query_scalar("SELECT count(*) FROM workspaces WHERE name = $1")
            .bind(name)
            .fetch_one(&self.pool)
            .await?;
        Ok(n > 0)
    }

    /// A person's personal workspace, made on first use: the row only; the reconciler makes the rest.
    #[allow(clippy::too_many_arguments)]
    pub async fn insert_personal(
        &self,
        name: &str,
        namespace: &str,
        sub: &str,
        username: &str,
        email: Option<&str>,
        plan_id: i64,
        home_pvc: &str,
    ) -> Result<Workspace> {
        let mut tx = self.pool.begin().await?;
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO workspaces (kind, name, display_name, namespace, owner_sub, owner_username, owner_email, plan_id, created_by)
             VALUES ('personal', $1, $2, $3, $4, $5, $6, $7, $5) RETURNING id",
        )
        .bind(name)
        .bind(format!("{username} (personal)"))
        .bind(namespace)
        .bind(sub)
        .bind(username)
        .bind(email)
        .bind(plan_id)
        .fetch_one(&mut *tx)
        .await?;
        sqlx::query(
            "INSERT INTO workspace_members (workspace_id, person_sub, username, email, role, home_pvc) VALUES ($1, $2, $3, $4, 'owner', $5)",
        )
        .bind(id)
        .bind(sub)
        .bind(username)
        .bind(email)
        .bind(home_pvc)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(self.workspace(id).await?.expect("just inserted"))
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn insert_team(
        &self,
        name: &str,
        display_name: &str,
        namespace: &str,
        group_id: &str,
        plan_id: i64,
        adopted: bool,
        created_by: &str,
    ) -> Result<Workspace> {
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO workspaces (kind, name, display_name, namespace, group_id, plan_id, adopted, created_by)
             VALUES ('team', $1, $2, $3, $4, $5, $6, $7) RETURNING id",
        )
        .bind(name)
        .bind(display_name)
        .bind(namespace)
        .bind(group_id)
        .bind(plan_id)
        .bind(adopted)
        .bind(created_by)
        .fetch_one(&self.pool)
        .await?;
        Ok(self.workspace(id).await?.expect("just inserted"))
    }

    pub async fn set_state(&self, id: i64, state: &str, reason: Option<&str>) -> Result<()> {
        sqlx::query(
            "UPDATE workspaces SET state = $2, state_reason = $3, updated_at = now()
             WHERE id = $1 AND (state IS DISTINCT FROM $2 OR state_reason IS DISTINCT FROM $3)",
        )
        .bind(id)
        .bind(state)
        .bind(reason)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn set_plan(&self, id: i64, plan_id: i64) -> Result<()> {
        sqlx::query("UPDATE workspaces SET plan_id = $2, updated_at = now() WHERE id = $1")
            .bind(id)
            .bind(plan_id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn set_display_name(&self, id: i64, display_name: &str) -> Result<()> {
        sqlx::query("UPDATE workspaces SET display_name = $2, updated_at = now() WHERE id = $1")
            .bind(id)
            .bind(display_name)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// The workspace is gone from the cluster: its row stays for the audit trail, renamed so its name,
    /// namespace and (personal) owner can be used again.
    pub async fn finish_deletion(&self, id: i64) -> Result<()> {
        sqlx::query(
            "UPDATE workspaces SET state = 'deleted', state_reason = NULL, updated_at = now(),
             name = name || '~' || id, namespace = namespace || '~' || id,
             owner_sub = CASE WHEN owner_sub IS NULL THEN NULL ELSE owner_sub || '~' || id END
             WHERE id = $1 AND state <> 'deleted'",
        )
        .bind(id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    // ------------------------------------------------------------------ members

    pub async fn members(&self, workspace_id: i64) -> Result<Vec<Member>> {
        let rows = sqlx::query("SELECT * FROM workspace_members WHERE workspace_id = $1 ORDER BY username")
            .bind(workspace_id)
            .fetch_all(&self.pool)
            .await?;
        Ok(rows.iter().map(member).collect())
    }

    pub async fn all_members(&self) -> Result<Vec<Member>> {
        let rows = sqlx::query("SELECT * FROM workspace_members").fetch_all(&self.pool).await?;
        Ok(rows.iter().map(member).collect())
    }

    /// A person's active role in a workspace.
    pub async fn role(&self, workspace_id: i64, sub: &str) -> Result<Option<String>> {
        Ok(sqlx::query_scalar("SELECT role FROM workspace_members WHERE workspace_id = $1 AND person_sub = $2 AND state = 'active'")
            .bind(workspace_id)
            .bind(sub)
            .fetch_optional(&self.pool)
            .await?)
    }

    /// The workspaces a person is an active member of, with their role.
    pub async fn memberships(&self, sub: &str) -> Result<Vec<(Workspace, String)>> {
        let q = format!(
            "SELECT {WORKSPACE_COLS}, m.role FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
             JOIN plans p ON p.id = w.plan_id WHERE m.person_sub = $1 AND m.state = 'active' AND w.state <> 'deleted'
             ORDER BY w.kind DESC, w.name"
        );
        let rows = sqlx::query(&q).bind(sub).fetch_all(&self.pool).await?;
        Ok(rows.iter().map(|r| (workspace(r), r.get("role"))).collect())
    }

    /// Adds or updates a member; their home volume name is kept once chosen.
    pub async fn upsert_member(&self, m: &Member) -> Result<()> {
        sqlx::query(
            "INSERT INTO workspace_members (workspace_id, person_sub, username, email, role, home_pvc, state)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (workspace_id, person_sub) DO UPDATE
             SET username = $3, email = $4, role = $5, state = $7, updated_at = now(),
                 since = CASE WHEN workspace_members.state <> $7 THEN now() ELSE workspace_members.since END",
        )
        .bind(m.workspace_id)
        .bind(&m.person_sub)
        .bind(&m.username)
        .bind(&m.email)
        .bind(&m.role)
        .bind(&m.home_pvc)
        .bind(&m.state)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn remove_member_row(&self, workspace_id: i64, sub: &str) -> Result<()> {
        sqlx::query("DELETE FROM workspace_members WHERE workspace_id = $1 AND person_sub = $2")
            .bind(workspace_id)
            .bind(sub)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    // ------------------------------------------------------------------ exceptions and limits

    pub async fn exceptions(&self, workspace_id: Option<i64>) -> Result<Vec<Exception>> {
        let rows = sqlx::query(
            "SELECT e.*, w.name AS workspace FROM exceptions e JOIN workspaces w ON w.id = e.workspace_id
             WHERE ($1::BIGINT IS NULL OR e.workspace_id = $1) AND w.state <> 'deleted' ORDER BY w.name, e.person_name NULLS FIRST",
        )
        .bind(workspace_id)
        .fetch_all(&self.pool)
        .await?;
        rows.iter()
            .map(|r| {
                let Json(limits): Json<LimitsPatch> = r.try_get("limits")?;
                Ok(Exception {
                    id: r.get("id"),
                    workspace_id: r.get("workspace_id"),
                    workspace: r.get("workspace"),
                    person_sub: r.get("person_sub"),
                    person_name: r.get("person_name"),
                    limits,
                    reason: r.get("reason"),
                    set_by: r.get("set_by"),
                    until: r.get("until"),
                    created_at: r.get("created_at"),
                })
            })
            .collect()
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn put_exception(
        &self,
        workspace_id: i64,
        person_sub: Option<&str>,
        person_name: Option<&str>,
        limits: &LimitsPatch,
        reason: &str,
        set_by: &str,
        until: Option<DateTime<Utc>>,
    ) -> Result<()> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("DELETE FROM exceptions WHERE workspace_id = $1 AND COALESCE(person_sub, '') = COALESCE($2, '')")
            .bind(workspace_id)
            .bind(person_sub)
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "INSERT INTO exceptions (workspace_id, person_sub, person_name, limits, reason, set_by, until) VALUES ($1, $2, $3, $4, $5, $6, $7)",
        )
        .bind(workspace_id)
        .bind(person_sub)
        .bind(person_name)
        .bind(Json(limits))
        .bind(reason)
        .bind(set_by)
        .bind(until)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn delete_exception(&self, id: i64) -> Result<Option<Exception>> {
        let all = self.exceptions(None).await?;
        let found = all.into_iter().find(|e| e.id == id);
        sqlx::query("DELETE FROM exceptions WHERE id = $1").bind(id).execute(&self.pool).await?;
        Ok(found)
    }

    /// A workspace's limits: its plan, then its own exception. With a person, their exception last.
    /// Expired exceptions no longer count.
    pub async fn limits(&self, ws: &Workspace, person_sub: Option<&str>) -> Result<Limits> {
        let plan = self.plan(ws.plan_id).await?.context("the workspace's plan is gone")?;
        let now = Utc::now();
        let mut limits = plan.limits;
        let excs = self.exceptions(Some(ws.id)).await?;
        let live = |e: &&Exception| e.until.is_none_or(|u| u > now);
        if let Some(e) = excs.iter().filter(live).find(|e| e.person_sub.is_none()) {
            limits = limits.with(&e.limits);
        }
        if let Some(sub) = person_sub
            && let Some(e) = excs.iter().filter(live).find(|e| e.person_sub.as_deref() == Some(sub))
        {
            limits = limits.with(&e.limits);
        }
        Ok(limits)
    }

    /// The largest per-notebook limits anyone in the workspace has (plan, workspace and person
    /// exceptions): what the admission policy allows in the namespace.
    pub async fn ceiling(&self, ws: &Workspace) -> Result<Limits> {
        let base = self.limits(ws, None).await?;
        let mut top = base.clone();
        let now = Utc::now();
        for e in self.exceptions(Some(ws.id)).await? {
            if e.person_sub.is_none() || e.until.is_some_and(|u| u <= now) {
                continue;
            }
            let p = base.with(&e.limits);
            if crate::quantity::cpu_milli(&p.cpu_per_notebook) > crate::quantity::cpu_milli(&top.cpu_per_notebook) {
                top.cpu_per_notebook = p.cpu_per_notebook.clone();
            }
            if crate::quantity::bytes(&p.memory_per_notebook) > crate::quantity::bytes(&top.memory_per_notebook) {
                top.memory_per_notebook = p.memory_per_notebook.clone();
            }
            top.gpu_per_notebook = top.gpu_per_notebook.max(p.gpu_per_notebook);
            for i in p.images {
                if !top.images.contains(&i) {
                    top.images.push(i);
                }
            }
            if crate::quantity::bytes(&p.home_size) > crate::quantity::bytes(&top.home_size) {
                top.home_size = p.home_size.clone();
            }
        }
        Ok(top)
    }

    // ------------------------------------------------------------------ deletions

    const DELETION_SELECT: &str = "SELECT d.*, w.name AS workspace, w.namespace FROM deletions d JOIN workspaces w ON w.id = d.workspace_id";

    pub async fn deletions(&self, open_only: bool) -> Result<Vec<Deletion>> {
        let q = format!(
            "{} WHERE ($1 = false OR d.state IN ('pending', 'approved')) ORDER BY d.requested_at DESC LIMIT 500",
            Self::DELETION_SELECT
        );
        Ok(sqlx::query(&q).bind(open_only).fetch_all(&self.pool).await?.iter().map(deletion).collect())
    }

    pub async fn deletion(&self, id: i64) -> Result<Option<Deletion>> {
        let q = format!("{} WHERE d.id = $1", Self::DELETION_SELECT);
        Ok(sqlx::query(&q).bind(id).fetch_optional(&self.pool).await?.as_ref().map(deletion))
    }

    /// Puts something on the Awaiting deletion list, once: an open request for the same target is kept.
    /// Returns true when it is new.
    #[allow(clippy::too_many_arguments)]
    pub async fn request_deletion(
        &self,
        kind: &str,
        workspace_id: i64,
        person_sub: Option<&str>,
        person_name: Option<&str>,
        reason: &str,
        note: Option<&str>,
        requested_by: &str,
    ) -> Result<bool> {
        let n = sqlx::query(
            "INSERT INTO deletions (kind, workspace_id, person_sub, person_name, reason, note, requested_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING",
        )
        .bind(kind)
        .bind(workspace_id)
        .bind(person_sub)
        .bind(person_name)
        .bind(reason)
        .bind(note)
        .bind(requested_by)
        .execute(&self.pool)
        .await?
        .rows_affected();
        Ok(n > 0)
    }

    /// The person is back (enabled again, or rejoined): their open, undecided requests are withdrawn.
    pub async fn cancel_deletions(&self, workspace_id: i64, person_sub: Option<&str>, reasons: &[&str]) -> Result<u64> {
        let reasons: Vec<String> = reasons.iter().map(|s| s.to_string()).collect();
        Ok(sqlx::query(
            "UPDATE deletions SET state = 'cancelled', decided_by = 'catalyx-workspaces', decided_at = now(),
             decision_reason = 'the person is back' WHERE workspace_id = $1 AND COALESCE(person_sub, '') = COALESCE($2, '')
             AND state = 'pending' AND first_approver IS NULL AND reason = ANY($3)",
        )
        .bind(workspace_id)
        .bind(person_sub)
        .bind(&reasons)
        .execute(&self.pool)
        .await?
        .rows_affected())
    }

    /// An admin's decision. With four eyes, the first approval only records the approver; a second,
    /// different admin's approval makes it final. Returns the new state.
    pub async fn decide_deletion(&self, id: i64, approve: bool, admin: &str, reason: &str, four_eyes: bool) -> Result<String> {
        let mut tx: Transaction<'_, Postgres> = self.pool.begin().await?;
        let row = sqlx::query("SELECT state, first_approver FROM deletions WHERE id = $1 FOR UPDATE")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .context("no such deletion")?;
        let state: String = row.get("state");
        let first: Option<String> = row.get("first_approver");
        if state != "pending" {
            bail!("already {state}");
        }
        let next = if !approve {
            sqlx::query("UPDATE deletions SET state = 'kept', decided_by = $2, decided_at = now(), decision_reason = $3 WHERE id = $1")
                .bind(id)
                .bind(admin)
                .bind(reason)
                .execute(&mut *tx)
                .await?;
            "kept"
        } else if four_eyes && first.is_none() {
            sqlx::query("UPDATE deletions SET first_approver = $2, decision_reason = $3 WHERE id = $1")
                .bind(id)
                .bind(admin)
                .bind(reason)
                .execute(&mut *tx)
                .await?;
            "pending"
        } else {
            if four_eyes && first.as_deref() == Some(admin) {
                bail!("four eyes: a second admin must approve");
            }
            sqlx::query(
                "UPDATE deletions SET state = 'approved', decided_by = $2, decided_at = now(),
                 decision_reason = COALESCE(decision_reason || ' / ', '') || $3 WHERE id = $1",
            )
            .bind(id)
            .bind(admin)
            .bind(reason)
            .execute(&mut *tx)
            .await?;
            "approved"
        };
        tx.commit().await?;
        Ok(next.into())
    }

    pub async fn mark_deleted(&self, id: i64) -> Result<()> {
        sqlx::query("UPDATE deletions SET state = 'deleted' WHERE id = $1").bind(id).execute(&self.pool).await?;
        Ok(())
    }

    // ------------------------------------------------------------------ audit

    pub async fn audit(&self, actor: &Actor<'_>, action: &str, target: &str, detail: Value) -> Result<()> {
        sqlx::query("INSERT INTO audit (actor_sub, actor_name, action, target, detail) VALUES ($1, $2, $3, $4, $5)")
            .bind(actor.sub)
            .bind(actor.name)
            .bind(action)
            .bind(target)
            .bind(Json(&detail))
            .execute(&self.pool)
            .await?;
        // Also a log line, so a SIEM sees workspace changes with the others (D58).
        tracing::info!(target: "catalyx::audit", actor = actor.name, action, object = target, detail = %detail, "workspace change");
        Ok(())
    }

    /// Newest first; `before` pages back.
    pub async fn audit_list(&self, limit: i64, before: Option<i64>) -> Result<Vec<AuditEntry>> {
        let rows = sqlx::query(
            "SELECT id, at, actor_name, action, target, detail FROM audit WHERE ($2::BIGINT IS NULL OR id < $2) ORDER BY id DESC LIMIT $1",
        )
        .bind(limit.clamp(1, 500))
        .bind(before)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .iter()
            .map(|r| {
                let Json(detail): Json<Value> = r.get("detail");
                AuditEntry {
                    id: r.get("id"),
                    at: r.get("at"),
                    actor: r.get("actor_name"),
                    action: r.get("action"),
                    target: r.get("target"),
                    detail,
                }
            })
            .collect())
    }

    /// Serializes notebook creation and start for one person in one workspace, across API replicas,
    /// until the transaction ends: the per-person counts cannot be raced.
    pub async fn person_lock(&self, namespace: &str, sub: &str) -> Result<Transaction<'static, Postgres>> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(format!("{namespace}:{sub}"))
            .execute(&mut *tx)
            .await?;
        Ok(tx)
    }
}

fn plan(r: &PgRow) -> Result<Plan> {
    let Json(limits): Json<Limits> = r.try_get("limits")?;
    Ok(Plan { id: r.get("id"), name: r.get("name"), kind: r.get("kind"), limits, updated_at: r.get("updated_at") })
}

/// Against a real PostgreSQL, only when CATALYX_TEST_DB_HOST is set (static-checks.sh --api starts
/// one in a container): migrations, limits with exceptions, the deletion rules, the person lock.
#[cfg(test)]
mod db_tests {
    use super::*;
    use crate::workspaces::LimitsPatch;

    async fn store() -> Option<Store> {
        let host = std::env::var("CATALYX_TEST_DB_HOST").ok()?;
        let c = DbConfig {
            host,
            port: 5432,
            database: "catalyx".into(),
            user: "catalyx".into(),
            password: std::env::var("CATALYX_TEST_DB_PASSWORD").unwrap_or("catalyx".into()),
            ssl_mode: "disable".into(),
        };
        let s = Store::connect(&c).await.expect("connect and migrate");
        // A second start migrates nothing and does not fail.
        Store::connect(&c).await.expect("migrate twice");
        Some(s)
    }

    #[tokio::test]
    async fn the_policy_side_works_on_postgres() {
        let Some(s) = store().await else {
            eprintln!("skipped: CATALYX_TEST_DB_HOST is not set");
            return;
        };
        let plans = s.plans().await.unwrap();
        assert_eq!(plans.len(), 3, "the three starting plans");
        let personal = plans.iter().find(|p| p.kind == "personal").unwrap();
        let team_plan = s.plan_by_name("Team standard").await.unwrap().unwrap();
        assert_eq!(s.images().await.unwrap().len(), 3);
        let settings = s.settings().await.unwrap();
        assert!(!settings.four_eyes);
        assert_eq!(settings.quota_overhead.volumes, 5);

        let me = s.insert_personal("ali", "ai-platform-poc-u-ali", "sub-ali", "ali", Some("ali@x.io"), personal.id, "home-ali").await.unwrap();
        assert_eq!(s.role(me.id, "sub-ali").await.unwrap().as_deref(), Some("owner"));
        assert!(s.insert_personal("ali2", "ns2", "sub-ali", "ali", None, personal.id, "home").await.is_err(), "one personal workspace each");

        let team = s.insert_team("ml", "ML", "ai-platform-poc-ws-ml", "g1", team_plan.id, false, "admin").await.unwrap();
        for (sub, role, state) in [("sub-ali", "lead", "active"), ("sub-ayse", "member", "active"), ("sub-old", "member", "left")] {
            s.upsert_member(&Member {
                workspace_id: team.id,
                person_sub: sub.into(),
                username: sub.trim_start_matches("sub-").into(),
                email: Some(format!("{sub}@x.io")),
                role: role.into(),
                home_pvc: format!("home-{sub}"),
                state: state.into(),
            })
            .await
            .unwrap();
        }
        let mine = s.memberships("sub-ali").await.unwrap();
        assert_eq!(mine.len(), 2);
        assert_eq!(s.role(team.id, "sub-old").await.unwrap(), None, "people who left have no role");

        // Plan, then the workspace's exception, then the person's.
        s.put_exception(team.id, None, None, &LimitsPatch { total_gpu: Some(2), ..Default::default() }, "project", "admin", None).await.unwrap();
        let p = LimitsPatch { gpu_per_notebook: Some(1), cpu_per_notebook: Some("6".into()), ..Default::default() };
        s.put_exception(team.id, Some("sub-ayse"), Some("ayse"), &p, "thesis", "admin", None).await.unwrap();
        let expired = LimitsPatch { running_per_person: Some(9), ..Default::default() };
        s.put_exception(team.id, Some("sub-ali"), Some("ali"), &expired, "old", "admin", Some(Utc::now() - chrono::Duration::days(1))).await.unwrap();
        let ws = s.workspace(team.id).await.unwrap().unwrap();
        assert_eq!(s.limits(&ws, None).await.unwrap().total_gpu, 2);
        let ayse = s.limits(&ws, Some("sub-ayse")).await.unwrap();
        assert_eq!((ayse.gpu_per_notebook, ayse.cpu_per_notebook.as_str(), ayse.total_gpu), (1, "6", 2));
        assert_eq!(s.limits(&ws, Some("sub-ali")).await.unwrap().running_per_person, 1, "expired exceptions do not count");
        let top = s.ceiling(&ws).await.unwrap();
        assert_eq!((top.gpu_per_notebook, top.cpu_per_notebook.as_str()), (1, "6"));
        // Replacing an exception keeps one per target.
        s.put_exception(team.id, None, None, &LimitsPatch { total_gpu: Some(3), ..Default::default() }, "more", "admin", None).await.unwrap();
        assert_eq!(s.exceptions(Some(team.id)).await.unwrap().len(), 3);

        // Deletions: once per target; four eyes needs two different admins.
        assert!(s.request_deletion("home", team.id, Some("sub-old"), Some("old"), "left-team", None, "catalyx-workspaces").await.unwrap());
        assert!(!s.request_deletion("home", team.id, Some("sub-old"), Some("old"), "left-team", None, "catalyx-workspaces").await.unwrap());
        let d = s.deletions(true).await.unwrap().into_iter().find(|d| d.kind == "home").unwrap();
        assert_eq!(s.decide_deletion(d.id, true, "admin1", "gone", true).await.unwrap(), "pending");
        assert!(s.decide_deletion(d.id, true, "admin1", "again", true).await.is_err(), "the same admin twice");
        assert_eq!(s.decide_deletion(d.id, true, "admin2", "agreed", true).await.unwrap(), "approved");
        s.mark_deleted(d.id).await.unwrap();
        assert!(s.decide_deletion(d.id, false, "admin2", "x", false).await.is_err(), "decided once");

        // A person who comes back: their open request is withdrawn.
        s.request_deletion("workspace", me.id, None, Some("ali"), "user-disabled", None, "catalyx-workspaces").await.unwrap();
        assert_eq!(s.cancel_deletions(me.id, None, &["user-disabled", "user-deleted"]).await.unwrap(), 1);
        // Kept, with a reason.
        s.request_deletion("workspace", me.id, None, Some("ali"), "requested", Some("cleanup"), "ali").await.unwrap();
        let k = s.deletions(true).await.unwrap().into_iter().find(|d| d.workspace_id == me.id).unwrap();
        assert_eq!(s.decide_deletion(k.id, false, "admin1", "legal hold", true).await.unwrap(), "kept");

        // A deleted workspace frees its name and owner.
        s.finish_deletion(me.id).await.unwrap();
        assert!(s.personal_of("sub-ali").await.unwrap().is_none());
        s.insert_personal("ali", "ai-platform-poc-u-ali", "sub-ali", "ali", Some("ali@x.io"), personal.id, "home-ali").await.unwrap();

        // The person lock serializes two creations by the same person.
        let first = s.person_lock("ns", "sub-ali").await.unwrap();
        let s2 = s.clone();
        let second = tokio::spawn(async move { s2.person_lock("ns", "sub-ali").await.map(|_| ()) });
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(!second.is_finished(), "the second waits for the first");
        first.commit().await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), second).await.unwrap().unwrap().unwrap();

        s.audit(&Actor::RECONCILER, "test", "t", serde_json::json!({ "a": 1 })).await.unwrap();
        assert_eq!(s.audit_list(10, None).await.unwrap()[0].action, "test");
        // Settings round-trip.
        let mut st = s.settings().await.unwrap();
        st.four_eyes = true;
        s.put_settings(&st).await.unwrap();
        assert!(s.settings().await.unwrap().four_eyes);
    }
}
