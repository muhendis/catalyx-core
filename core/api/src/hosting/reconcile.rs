//! The reconciler's part of app hosting: each team workspace's apps namespace `<ns>-apps-<team>` with its
//! quota, policies and the API's rights (`objects::namespace_objects`), kept level-based every run; and
//! when an admin approved deleting a team, its apps namespace and the apps' gateway services go with it.

use anyhow::{Context, Result};
use serde_json::json;

use super::{HostingConfig, apps_namespace, objects};
use crate::{
    gateway::CLIENT_PREFIX,
    kube::paths,
    workspaces::{Limits, MANAGER, Workspaces, store::{Actor, Workspace}},
};

/// Makes or repairs a team's apps namespace. `archived`: no pod may start there.
pub async fn namespace(ws: &Workspaces, h: &HostingConfig, w: &Workspace, limits: &Limits, archived: bool) -> Result<()> {
    let Some(ns) = apps_namespace(&ws.cfg.release_namespace, &w.namespace) else {
        return Ok(());
    };
    let objs = objects::namespace_objects(&ws.cfg, &w.name, &ns, &h.registries_for(&ns), limits, archived);
    ws.kube.apply(&paths::namespace(&ns), &objs.namespace, MANAGER).await.context("apps namespace")?;
    for o in &objs.namespaced {
        let path = paths::of(o).context("object path")?;
        ws.kube.apply(&path, o, MANAGER).await.with_context(|| format!("{} {} in {ns}", o["kind"], o["metadata"]["name"]))?;
    }
    Ok(())
}

/// For a team whose deletion an admin approved: its apps are marked deleted, their gateway services
/// removed, the apps namespace deleted. True once the namespace is gone.
pub async fn delete_team(ws: &Workspaces, w: &Workspace) -> Result<bool> {
    let Some(ns) = apps_namespace(&ws.cfg.release_namespace, &w.namespace) else {
        return Ok(true);
    };
    for a in ws.db.apps(Some(&[w.id])).await? {
        if let Some(c) = ws.keycloak.client_by_client_id(&format!("{CLIENT_PREFIX}{}", a.name)).await? {
            ws.keycloak.delete_client(&c.id).await.with_context(|| format!("gateway service {}", a.name))?;
        }
        ws.db.delete_app(a.id, "catalyx-workspaces").await?;
        ws.db
            .audit(&Actor::RECONCILER, "app.delete", &format!("{}/{}", w.name, a.name), json!({ "why": "the team's deletion was approved" }))
            .await?;
    }
    if ws.kube.get(&paths::namespace(&ns)).await?.is_none() {
        return Ok(true);
    }
    ws.kube.delete(&paths::namespace(&ns)).await.context("apps namespace")?;
    Ok(ws.kube.get(&paths::namespace(&ns)).await?.is_none())
}
