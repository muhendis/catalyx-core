//! Apps and their revisions in the database `catalyx` (migration 0002_hosting.sql). Kubernetes holds
//! what runs; this holds what was asked for, by whom, and every earlier version to roll back to.

use anyhow::{Context, Result};
use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::{Row, postgres::PgRow, types::Json};

use super::{Protocol, Spec};
use crate::workspaces::store::Store;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct App {
    pub id: i64,
    pub name: String,
    pub workspace_id: i64,
    /// The team workspace's name.
    pub team: String,
    pub namespace: String,
    pub protocol: Protocol,
    pub description: Option<String>,
    pub revision: i32,
    /// The current revision's image.
    pub image: Option<String>,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Revision {
    pub revision: i32,
    pub spec: Spec,
    pub note: Option<String>,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
}

const APP_SELECT: &str = "SELECT a.*, w.name AS team, r.spec->>'image' AS image FROM apps a JOIN workspaces w ON w.id = a.workspace_id \
    LEFT JOIN app_revisions r ON r.app_id = a.id AND r.revision = a.current_revision WHERE a.state = 'active'";

fn app(r: &PgRow) -> Result<App> {
    let protocol: String = r.get("protocol");
    Ok(App {
        id: r.get("id"),
        name: r.get("name"),
        workspace_id: r.get("workspace_id"),
        team: r.get("team"),
        namespace: r.get("namespace"),
        protocol: Protocol::parse(&protocol).with_context(|| format!("app protocol {protocol:?}"))?,
        description: r.get("description"),
        revision: r.get("current_revision"),
        image: r.get("image"),
        created_by: r.get("created_by"),
        created_at: r.get("created_at"),
        updated_at: r.get("updated_at"),
    })
}

fn revision(r: &PgRow) -> Result<Revision> {
    let Json(spec): Json<Spec> = r.try_get("spec")?;
    Ok(Revision { revision: r.get("revision"), spec, note: r.get("note"), created_by: r.get("created_by"), created_at: r.get("created_at") })
}

impl Store {
    /// Every app, or those of the given workspaces; by name.
    pub async fn apps(&self, workspaces: Option<&[i64]>) -> Result<Vec<App>> {
        let rows = match workspaces {
            None => sqlx::query(&format!("{APP_SELECT} ORDER BY a.name")).fetch_all(&self.pool).await?,
            Some(ids) => {
                sqlx::query(&format!("{APP_SELECT} AND a.workspace_id = ANY($1) ORDER BY a.name"))
                    .bind(ids)
                    .fetch_all(&self.pool)
                    .await?
            }
        };
        rows.iter().map(app).collect()
    }

    pub async fn app(&self, name: &str) -> Result<Option<App>> {
        let row = sqlx::query(&format!("{APP_SELECT} AND a.name = $1")).bind(name).fetch_optional(&self.pool).await?;
        row.as_ref().map(app).transpose()
    }

    /// A new app with its first revision.
    #[allow(clippy::too_many_arguments)]
    pub async fn create_app(
        &self,
        name: &str,
        workspace_id: i64,
        namespace: &str,
        protocol: Protocol,
        description: Option<&str>,
        spec: &Spec,
        by: &str,
    ) -> Result<App> {
        let mut tx = self.pool.begin().await?;
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO apps (name, workspace_id, namespace, protocol, description, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
        )
        .bind(name)
        .bind(workspace_id)
        .bind(namespace)
        .bind(protocol.as_str())
        .bind(description)
        .bind(by)
        .fetch_one(&mut *tx)
        .await?;
        sqlx::query("INSERT INTO app_revisions (app_id, revision, spec, note, created_by) VALUES ($1, 1, $2, 'first version', $3)")
            .bind(id)
            .bind(Json(spec))
            .bind(by)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        self.app(name).await?.context("the new app")
    }

    /// Adds the next revision and makes it current; two changes at once get two numbers.
    pub async fn add_revision(&self, app_id: i64, spec: &Spec, note: Option<&str>, by: &str) -> Result<i32> {
        let mut tx = self.pool.begin().await?;
        let current: i32 = sqlx::query_scalar("SELECT current_revision FROM apps WHERE id = $1 AND state = 'active' FOR UPDATE")
            .bind(app_id)
            .fetch_one(&mut *tx)
            .await?;
        let next = current + 1;
        sqlx::query("INSERT INTO app_revisions (app_id, revision, spec, note, created_by) VALUES ($1, $2, $3, $4, $5)")
            .bind(app_id)
            .bind(next)
            .bind(Json(spec))
            .bind(note)
            .bind(by)
            .execute(&mut *tx)
            .await?;
        sqlx::query("UPDATE apps SET current_revision = $2, updated_at = now() WHERE id = $1")
            .bind(app_id)
            .bind(next)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(next)
    }

    /// Newest first.
    pub async fn revisions(&self, app_id: i64, limit: i64) -> Result<Vec<Revision>> {
        let rows = sqlx::query("SELECT * FROM app_revisions WHERE app_id = $1 ORDER BY revision DESC LIMIT $2")
            .bind(app_id)
            .bind(limit)
            .fetch_all(&self.pool)
            .await?;
        rows.iter().map(revision).collect()
    }

    pub async fn revision(&self, app_id: i64, n: i32) -> Result<Option<Revision>> {
        let row = sqlx::query("SELECT * FROM app_revisions WHERE app_id = $1 AND revision = $2")
            .bind(app_id)
            .bind(n)
            .fetch_optional(&self.pool)
            .await?;
        row.as_ref().map(revision).transpose()
    }

    /// The app is gone from the cluster: its rows stay for the audit trail, its name is free again.
    pub async fn delete_app(&self, app_id: i64, by: &str) -> Result<()> {
        sqlx::query(
            "UPDATE apps SET state = 'deleted', name = name || '~' || id, deleted_by = $2, deleted_at = now(), updated_at = now()
             WHERE id = $1 AND state = 'active'",
        )
        .bind(app_id)
        .bind(by)
        .execute(&self.pool)
        .await?;
        Ok(())
    }
}

/// Against a real PostgreSQL, only when CATALYX_TEST_DB_HOST is set (static-checks.sh --api starts one).
#[cfg(test)]
mod db_tests {
    use super::*;
    use crate::workspaces::store::DbConfig;

    #[tokio::test]
    async fn apps_and_revisions_on_postgres() {
        let Ok(host) = std::env::var("CATALYX_TEST_DB_HOST") else {
            eprintln!("skipped: CATALYX_TEST_DB_HOST is not set");
            return;
        };
        let c = DbConfig {
            host,
            port: 5432,
            database: "catalyx".into(),
            user: "catalyx".into(),
            password: std::env::var("CATALYX_TEST_DB_PASSWORD").unwrap_or("catalyx".into()),
            ssl_mode: "disable".into(),
        };
        let s = Store::connect(&c).await.expect("connect and migrate");
        let plan = s.plans().await.unwrap().into_iter().find(|p| p.kind == "team").unwrap();
        let ws = s.insert_team("apps-test", "Apps test", "t-ws-apps-test", "g", plan.id, false, "test").await.unwrap();
        let spec: Spec = serde_json::from_value(serde_json::json!({ "image": "r/x:v1" })).unwrap();
        let a = s.create_app("hello", ws.id, "t-apps-apps-test", Protocol::Mcp, Some("hi"), &spec, "ali").await.unwrap();
        assert_eq!((a.revision, a.protocol, a.team.as_str()), (1, Protocol::Mcp, "apps-test"));
        assert!(s.create_app("hello", ws.id, "t-apps-apps-test", Protocol::Http, None, &spec, "ali").await.is_err(), "names are unique");
        let mut v2 = spec.clone();
        v2.image = "r/x:v2".into();
        assert_eq!(s.add_revision(a.id, &v2, Some("v2"), "veli").await.unwrap(), 2);
        assert_eq!(s.app("hello").await.unwrap().unwrap().image.as_deref(), Some("r/x:v2"));
        let revs = s.revisions(a.id, 10).await.unwrap();
        assert_eq!(revs.iter().map(|r| r.revision).collect::<Vec<_>>(), [2, 1]);
        assert_eq!(s.revision(a.id, 1).await.unwrap().unwrap().spec, spec);
        assert_eq!(s.apps(Some(&[ws.id])).await.unwrap().len(), 1);
        s.delete_app(a.id, "ali").await.unwrap();
        assert!(s.app("hello").await.unwrap().is_none());
        // The name is free again.
        let b = s.create_app("hello", ws.id, "t-apps-apps-test", Protocol::Http, None, &spec, "ali").await.unwrap();
        s.delete_app(b.id, "ali").await.unwrap();
    }
}
