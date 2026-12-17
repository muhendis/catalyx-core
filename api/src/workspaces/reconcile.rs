//! The reconciler (`catalyx-api workspaces`, Deployment catalyx-workspaces): makes every workspace's
//! objects from the database and Keycloak, mirrors team membership into Kubeflow, stops the
//! notebooks of people who left, puts their data on the Awaiting deletion list, and deletes only
//! what an admin approved. Level-based and idempotent: every run compares and repairs.
//!
//! Several replicas may run; a Kubernetes Lease picks the one that works.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};

use anyhow::{Context, Result};
use chrono::{SecondsFormat, Utc};
use serde_json::{Value, json};
use tokio::sync::Mutex;

use super::{
    MANAGED_LABEL, MANAGER, OWNER_LABEL, STOPPED, TEAM_ROLES, TEAMS_GROUP, Workspaces,
    objects::{self, Binding, Home},
    slug,
    store::{Actor, Member, Workspace},
};
use crate::{
    keycloak::{KcGroup, KcUser},
    kube::{kube_error, paths},
    quantity,
};

const LEASE: &str = "catalyx-workspaces";

/// What the reconciler exposes on its health port (/metrics, Prometheus text).
#[derive(Default)]
pub struct Metrics {
    pub runs: AtomicU64,
    pub errors: AtomicU64,
    pub last_success: AtomicU64,
    pub leader: AtomicBool,
    pub repaired: AtomicU64,
    pub states: Mutex<BTreeMap<String, u64>>,
    pub awaiting_deletion: AtomicU64,
}

impl Metrics {
    pub async fn render(&self) -> String {
        let mut out = String::new();
        let mut line = |name: &str, help: &str, kind: &str, v: String| {
            out.push_str(&format!("# HELP {name} {help}\n# TYPE {name} {kind}\n{name} {v}\n"));
        };
        line("catalyx_workspaces_reconcile_runs_total", "Reconcile runs as leader.", "counter", self.runs.load(Ordering::Relaxed).to_string());
        line("catalyx_workspaces_reconcile_errors_total", "Reconcile runs that failed.", "counter", self.errors.load(Ordering::Relaxed).to_string());
        line(
            "catalyx_workspaces_last_success_timestamp_seconds",
            "When a reconcile run last succeeded.",
            "gauge",
            self.last_success.load(Ordering::Relaxed).to_string(),
        );
        line("catalyx_workspaces_leader", "1 on the replica that works.", "gauge", u8::from(self.leader.load(Ordering::Relaxed)).to_string());
        line(
            "catalyx_workspaces_objects_repaired_total",
            "Volumes made or grown, notebooks stopped, bindings removed.",
            "counter",
            self.repaired.load(Ordering::Relaxed).to_string(),
        );
        line(
            "catalyx_workspaces_awaiting_deletion",
            "Workspaces and home volumes waiting for an admin's decision.",
            "gauge",
            self.awaiting_deletion.load(Ordering::Relaxed).to_string(),
        );
        out.push_str("# HELP catalyx_workspaces Workspaces by state.\n# TYPE catalyx_workspaces gauge\n");
        for (state, n) in self.states.lock().await.iter() {
            out.push_str(&format!("catalyx_workspaces{{state=\"{state}\"}} {n}\n"));
        }
        out
    }
}

/// Runs forever: every interval, if this replica holds the Lease, one reconcile run.
pub async fn run(ws: Arc<Workspaces>, metrics: Arc<Metrics>) {
    let me = std::env::var("POD_NAME").unwrap_or_else(|_| format!("catalyx-workspaces-{}", std::process::id()));
    let period = Duration::from_secs(ws.cfg.reconcile_seconds.max(5));
    let mut tick = tokio::time::interval(period);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        let leader = match lease(&ws, &me, ws.cfg.reconcile_seconds.max(5) * 3).await {
            Ok(l) => l,
            Err(e) => {
                tracing::warn!(error = %e, "lease");
                false
            }
        };
        if leader != metrics.leader.swap(leader, Ordering::Relaxed) {
            tracing::info!(leader, "leadership changed");
        }
        if !leader {
            continue;
        }
        metrics.runs.fetch_add(1, Ordering::Relaxed);
        match reconcile(&ws, &metrics).await {
            Ok(()) => metrics.last_success.store(Utc::now().timestamp() as u64, Ordering::Relaxed),
            Err(e) => {
                metrics.errors.fetch_add(1, Ordering::Relaxed);
                tracing::error!(error = format!("{e:#}"), "reconcile");
            }
        }
    }
}

fn micro_time() -> String {
    Utc::now().format("%Y-%m-%dT%H:%M:%S%.6fZ").to_string()
}

/// Takes or renews the Lease; true when this replica holds it.
async fn lease(ws: &Workspaces, me: &str, duration: u64) -> Result<bool> {
    let ns = &ws.cfg.release_namespace;
    let path = paths::lease(ns, LEASE);
    let now = micro_time();
    let Some(mut l) = ws.kube.get(&path).await? else {
        let obj = json!({
            "apiVersion": "coordination.k8s.io/v1", "kind": "Lease",
            "metadata": { "name": LEASE, "namespace": ns },
            "spec": { "holderIdentity": me, "leaseDurationSeconds": duration, "acquireTime": now, "renewTime": now, "leaseTransitions": 0 },
        });
        return match ws.kube.create(&paths::leases(ns), &obj).await {
            Ok(_) => Ok(true),
            Err(e) if kube_error(&e).is_some_and(|k| k.status == 409) => Ok(false),
            Err(e) => Err(e),
        };
    };
    let holder = l["spec"]["holderIdentity"].as_str().unwrap_or("").to_string();
    let renewed = l["spec"]["renewTime"].as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok());
    let held_for = l["spec"]["leaseDurationSeconds"].as_i64().unwrap_or(duration as i64);
    let expired = renewed.is_none_or(|r| (Utc::now() - r.with_timezone(&Utc)).num_seconds() > held_for);
    if holder != me && !expired {
        return Ok(false);
    }
    if holder != me {
        l["spec"]["acquireTime"] = json!(now);
        l["spec"]["leaseTransitions"] = json!(l["spec"]["leaseTransitions"].as_i64().unwrap_or(0) + 1);
        tracing::info!(previous = holder, "taking over the lease");
    }
    l["spec"]["holderIdentity"] = json!(me);
    l["spec"]["renewTime"] = json!(now);
    l["spec"]["leaseDurationSeconds"] = json!(duration);
    match ws.kube.replace(&path, &l).await {
        Ok(_) => Ok(true),
        Err(e) if kube_error(&e).is_some_and(|k| k.status == 409) => Ok(false),
        Err(e) => Err(e),
    }
}

/// Users looked up once per run.
struct Users<'a> {
    ws: &'a Workspaces,
    cache: HashMap<String, Option<KcUser>>,
}

impl Users<'_> {
    async fn get(&mut self, sub: &str) -> Result<Option<KcUser>> {
        if !self.cache.contains_key(sub) {
            let u = self.ws.keycloak.user(sub).await?;
            self.cache.insert(sub.to_string(), u);
        }
        Ok(self.cache[sub].clone())
    }
}

/// One run.
pub async fn reconcile(ws: &Workspaces, metrics: &Metrics) -> Result<()> {
    adopt(ws).await.context("adopt the existing profile")?;
    let teams = ws.keycloak.ensure_group(None, TEAMS_GROUP).await.context("Keycloak group /teams")?;
    let mut users = Users { ws, cache: HashMap::new() };
    let mut failed = 0;
    for w in ws.db.workspaces().await? {
        if w.state == "deleting" {
            continue;
        }
        if let Err(e) = workspace(ws, metrics, &teams, &mut users, &w).await {
            failed += 1;
            let msg = format!("{e:#}");
            tracing::warn!(workspace = w.name, error = msg, "workspace");
            if w.state != "archived" {
                ws.db.set_state(w.id, "failed", Some(&msg)).await?;
            }
        }
    }
    deletions(ws, metrics).await.context("approved deletions")?;

    let mut states = BTreeMap::new();
    for w in ws.db.workspaces().await? {
        *states.entry(w.state).or_insert(0) += 1;
    }
    *metrics.states.lock().await = states;
    metrics.awaiting_deletion.store(ws.db.deletions(true).await?.len() as u64, Ordering::Relaxed);
    if failed > 0 {
        anyhow::bail!("{failed} workspace(s) failed");
    }
    Ok(())
}

/// The profile made before the workspaces (scripts/install-kubeflow.sh) becomes the first team: its
/// owner stays its owner and becomes the team's lead. Once.
async fn adopt(ws: &Workspaces) -> Result<()> {
    let ns = ws.cfg.adopt_profile.as_str();
    if ns.is_empty() || ws.db.workspaces().await?.iter().any(|w| w.namespace == ns) {
        return Ok(());
    }
    let Some(profile) = ws.kube.get(&paths::profile(ns)).await? else {
        return Ok(());
    };
    let name = ws.cfg.adopt_team.as_str();
    if ws.db.workspace_by_name(name).await?.is_some() {
        anyhow::bail!("team {name} exists already; set workspaces.adopt.team to another name");
    }
    let plan = ws.db.plan_by_name("Team GPU").await?.or(ws.db.plans().await?.into_iter().find(|p| p.kind == "team"));
    let plan = plan.context("no team plan")?;
    let teams = ws.keycloak.ensure_group(None, TEAMS_GROUP).await?;
    let group = ws.keycloak.ensure_group(Some(&teams), name).await?;
    let w = ws.db.insert_team(name, name, ns, &group.id, plan.id, true, "catalyx-workspaces").await?;
    if let Some(owner) = profile["spec"]["owner"]["name"].as_str()
        && let Some(u) = ws.keycloak.user_by_email(owner).await?
    {
        let lead = ws.keycloak.ensure_group(Some(&group), "lead").await?;
        ws.keycloak.add_to_group(&u.id, &lead.id).await?;
    }
    ws.db
        .audit(&Actor::RECONCILER, "workspace.adopt", &w.name, json!({ "namespace": ns, "plan": plan.name }))
        .await?;
    tracing::info!(team = name, namespace = ns, "adopted the existing profile");
    Ok(())
}

/// Team members from Keycloak: the highest role wins (lead, then member, then viewer).
async fn team_members(ws: &Workspaces, teams: &KcGroup, w: &Workspace) -> Result<(KcGroup, Vec<(KcUser, &'static str)>)> {
    let group = ws.keycloak.ensure_group(Some(teams), &w.name).await?;
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for role in TEAM_ROLES {
        let g = ws.keycloak.ensure_group(Some(&group), role).await?;
        for u in ws.keycloak.group_members(&g.id).await? {
            if seen.insert(u.id.clone()) {
                out.push((u, role));
            }
        }
    }
    Ok((group, out))
}

fn home_name(username: &str, sub: &str, taken: &HashSet<String>) -> String {
    format!("home-{}", slug(username, 40, sub, |s| taken.contains(&format!("home-{s}"))))
}

async fn workspace(ws: &Workspaces, metrics: &Metrics, teams: &KcGroup, users: &mut Users<'_>, w: &Workspace) -> Result<()> {
    let known = ws.db.members(w.id).await?;
    let mut archived = w.state == "archived";
    let owner: Option<String>;

    if w.kind == "personal" {
        let sub = w.owner_sub.clone().unwrap_or_default();
        let user = users.get(&sub).await?;
        let gone = match &user {
            None => Some("user-deleted"),
            Some(u) if !u.enabled => Some("user-disabled"),
            Some(_) => None,
        };
        let row = known.iter().find(|m| m.person_sub == sub).cloned();
        if let Some(reason) = gone {
            if !archived {
                ws.db.set_state(w.id, "archived", Some(reason)).await?;
                ws.db
                    .request_deletion("workspace", w.id, None, w.owner_username.as_deref(), reason, None, "catalyx-workspaces")
                    .await?;
                ws.db.audit(&Actor::RECONCILER, "workspace.archive", &w.name, json!({ "reason": reason })).await?;
                archived = true;
            }
            if let Some(mut m) = row.clone()
                && m.state != "offboarded"
            {
                m.state = "offboarded".into();
                ws.db.upsert_member(&m).await?;
            }
        } else if archived && w.state_reason.as_deref().is_some_and(|r| r.starts_with("user-")) {
            // Enabled again before an admin decided: nothing was lost, access comes back.
            ws.db.cancel_deletions(w.id, None, &["user-disabled", "user-deleted"]).await?;
            ws.db.set_state(w.id, "creating", None).await?;
            if let Some(mut m) = row.clone() {
                m.state = "active".into();
                ws.db.upsert_member(&m).await?;
            }
            ws.db.audit(&Actor::RECONCILER, "workspace.restore", &w.name, json!({})).await?;
            archived = false;
        }
        owner = w.owner_email.clone();
        if owner.is_none() {
            anyhow::bail!("{} has no email in Keycloak; Kubeflow knows people by their email", w.owner_username.as_deref().unwrap_or(&sub));
        }
    } else {
        let (_, present) = team_members(ws, teams, w).await?;
        let mut taken: HashSet<String> = known.iter().map(|m| m.home_pvc.clone()).collect();
        for (u, role) in &present {
            let prev = known.iter().find(|m| m.person_sub == u.id);
            let state = if u.enabled { "active" } else { "offboarded" };
            let home = prev.map(|m| m.home_pvc.clone()).unwrap_or_else(|| {
                let n = home_name(&u.username, &u.id, &taken);
                taken.insert(n.clone());
                n
            });
            let m = Member {
                workspace_id: w.id,
                person_sub: u.id.clone(),
                username: u.username.clone(),
                email: u.email.clone(),
                role: role.to_string(),
                home_pvc: home,
                state: state.into(),
            };
            if prev.is_none_or(|p| p.role != m.role || p.state != m.state || p.email != m.email || p.username != m.username) {
                ws.db.upsert_member(&m).await?;
            }
            match (prev.map(|p| p.state.as_str()), state) {
                (Some("left" | "offboarded"), "active") => {
                    ws.db.cancel_deletions(w.id, Some(&u.id), &["left-team", "user-disabled", "user-deleted"]).await?;
                }
                (Some("active") | None, "offboarded") => {
                    ws.db
                        .request_deletion("home", w.id, Some(&u.id), Some(&u.username), "user-disabled", None, "catalyx-workspaces")
                        .await?;
                }
                _ => {}
            }
        }
        // Members Keycloak no longer lists: left the team, or the user was deleted.
        let present_ids: HashSet<&str> = present.iter().map(|(u, _)| u.id.as_str()).collect();
        for m in known.iter().filter(|m| m.state == "active" && !present_ids.contains(m.person_sub.as_str())) {
            let reason = if users.get(&m.person_sub).await?.is_none() { "user-deleted" } else { "left-team" };
            let mut gone = m.clone();
            gone.state = if reason == "left-team" { "left".into() } else { "offboarded".into() };
            ws.db.upsert_member(&gone).await?;
            ws.db
                .request_deletion("home", w.id, Some(&m.person_sub), Some(&m.username), reason, None, "catalyx-workspaces")
                .await?;
            ws.db.audit(&Actor::RECONCILER, "member.gone", &w.name, json!({ "person": m.username, "reason": reason })).await?;
        }
        owner = if w.adopted { None } else { Some(format!("catalyx-team-{}", w.name)) };
    }

    let members = ws.db.members(w.id).await?;
    let limits = ws.db.limits(w, None).await?;
    let ceiling = ws.db.ceiling(w).await?;
    let settings = ws.db.settings().await?;
    let images = ws.db.images().await?;
    let mut homes = Vec::new();
    for m in &members {
        homes.push(Home {
            pvc: m.home_pvc.clone(),
            size: ws.db.limits(w, Some(&m.person_sub)).await?.home_size,
            person_sub: m.person_sub.clone(),
            person_name: m.username.clone(),
        });
    }
    let bindings: Vec<Binding> = if w.kind == "team" && !archived {
        members
            .iter()
            .filter(|m| m.state == "active")
            .filter_map(|m| Some(Binding { email: m.email.clone()?, role: objects::kubeflow_role(&m.role)? }))
            .collect()
    } else {
        Vec::new()
    };
    let objs = objects::workspace_objects(
        &ws.cfg,
        &w.kind,
        &w.namespace,
        owner.as_deref(),
        &limits,
        &ceiling,
        &images,
        &settings,
        &homes,
        &bindings,
    );

    ws.kube.apply(&paths::profile(&w.namespace), &objs.profile, MANAGER).await.context("Profile")?;
    let ns = ws.kube.get(&paths::namespace(&w.namespace)).await?;
    if ns.as_ref().and_then(|n| n["status"]["phase"].as_str()) != Some("Active") {
        ws.db.set_state(w.id, if archived { "archived" } else { "creating" }, Some("waiting for Kubeflow to make the namespace")).await?;
        return Ok(());
    }
    ws.kube.apply(&paths::namespace(&w.namespace), &objs.namespace, MANAGER).await.context("namespace labels")?;
    let mut want: HashSet<(String, String)> = HashSet::new();
    for o in &objs.namespaced {
        let path = paths::of(o).context("object path")?;
        ws.kube.apply(&path, o, MANAGER).await.with_context(|| format!("{} {}", o["kind"], o["metadata"]["name"]))?;
        want.insert((o["kind"].as_str().unwrap_or("").into(), o["metadata"]["name"].as_str().unwrap_or("").into()));
    }
    // Member bindings that are no longer wanted (a member left, a role changed, archived).
    for (kind, coll) in [
        ("RoleBinding", format!("/apis/rbac.authorization.k8s.io/v1/namespaces/{}/rolebindings", w.namespace)),
        ("AuthorizationPolicy", format!("/apis/security.istio.io/v1beta1/namespaces/{}/authorizationpolicies", w.namespace)),
    ] {
        for o in ws.kube.list(&coll, Some(&format!("{MANAGED_LABEL}={MANAGER}"))).await? {
            let name = o["metadata"]["name"].as_str().unwrap_or("").to_string();
            if !want.contains(&(kind.to_string(), name.clone())) {
                ws.kube.delete(&format!("{coll}/{name}")).await?;
                metrics.repaired.fetch_add(1, Ordering::Relaxed);
                tracing::info!(namespace = w.namespace, kind, name, "removed a binding no longer wanted");
            }
        }
    }
    let mut warning = None;
    for v in &objs.volumes {
        if let Err(e) = ensure_volume(ws, metrics, &w.namespace, v).await {
            warning = Some(format!("{e:#}"));
        }
    }

    // Stop what must not run: everything in an archived workspace, and the notebooks of people who
    // left or were disabled.
    let stop_subs: HashSet<&str> = members.iter().filter(|m| m.state != "active").map(|m| m.person_sub.as_str()).collect();
    let stop_mails: HashSet<&str> = members.iter().filter(|m| m.state != "active").filter_map(|m| m.email.as_deref()).collect();
    for nb in ws.kube.list(&paths::notebooks(&w.namespace), None).await? {
        let md = &nb["metadata"];
        if md["annotations"].get(STOPPED).is_some() {
            continue;
        }
        let by_sub = md["labels"][OWNER_LABEL].as_str().is_some_and(|s| stop_subs.contains(s));
        let by_mail = md["annotations"]["notebooks.kubeflow.org/creator"].as_str().is_some_and(|e| stop_mails.contains(e));
        if archived || by_sub || by_mail {
            let name = md["name"].as_str().unwrap_or_default();
            stop_notebook(ws, &w.namespace, name).await?;
            metrics.repaired.fetch_add(1, Ordering::Relaxed);
            ws.db
                .audit(&Actor::RECONCILER, "notebook.stop", &format!("{}/{name}", w.name), json!({ "why": "owner gone or workspace archived" }))
                .await?;
        }
    }
    if archived {
        ws.db.set_state(w.id, "archived", w.state_reason.as_deref()).await?;
    } else {
        ws.db.set_state(w.id, "ready", warning.as_deref()).await?;
    }
    Ok(())
}

pub async fn stop_notebook(ws: &Workspaces, namespace: &str, name: &str) -> Result<()> {
    let patch = json!({ "metadata": { "annotations": { STOPPED: Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true) } } });
    ws.kube.merge_patch(&paths::notebook(namespace, name), &patch).await?;
    Ok(())
}

/// A volume: made when missing, grown when the plan grew; never shrunk, never deleted here.
async fn ensure_volume(ws: &Workspaces, metrics: &Metrics, namespace: &str, v: &Value) -> Result<()> {
    let name = v["metadata"]["name"].as_str().unwrap_or_default();
    let want = v["spec"]["resources"]["requests"]["storage"].as_str().unwrap_or("0");
    match ws.kube.get(&paths::pvc(namespace, name)).await? {
        None => {
            ws.kube.create(&paths::pvcs(namespace), v).await.with_context(|| format!("volume {name}"))?;
            metrics.repaired.fetch_add(1, Ordering::Relaxed);
            tracing::info!(namespace, name, size = want, "volume made");
        }
        Some(cur) => {
            let have = cur["spec"]["resources"]["requests"]["storage"].as_str().unwrap_or("0");
            if quantity::bytes(want) > quantity::bytes(have) {
                let patch = json!({ "spec": { "resources": { "requests": { "storage": want } } } });
                ws.kube
                    .merge_patch(&paths::pvc(namespace, name), &patch)
                    .await
                    .with_context(|| format!("volume {name} cannot grow from {have} to {want} (does its StorageClass allow expansion?)"))?;
                metrics.repaired.fetch_add(1, Ordering::Relaxed);
                tracing::info!(namespace, name, from = have, to = want, "volume grown");
            }
        }
    }
    Ok(())
}

/// Carries out what admins approved; nothing else is ever deleted.
async fn deletions(ws: &Workspaces, metrics: &Metrics) -> Result<()> {
    for d in ws.db.deletions(true).await?.into_iter().filter(|d| d.state == "approved") {
        let Some(w) = ws.db.workspace(d.workspace_id).await? else { continue };
        if d.kind == "workspace" {
            if w.state != "deleting" {
                ws.db.set_state(w.id, "deleting", Some("approved by an admin")).await?;
            }
            for nb in ws.kube.list(&paths::notebooks(&w.namespace), None).await? {
                if nb["metadata"]["annotations"].get(STOPPED).is_none() {
                    stop_notebook(ws, &w.namespace, nb["metadata"]["name"].as_str().unwrap_or_default()).await?;
                }
            }
            ws.kube.delete(&paths::profile(&w.namespace)).await?;
            // The profile controller deletes the namespace, and the volumes with it.
            if ws.kube.get(&paths::profile(&w.namespace)).await?.is_none() && ws.kube.get(&paths::namespace(&w.namespace)).await?.is_none() {
                if let Some(g) = &w.group_id {
                    ws.keycloak.delete_group(g).await?;
                }
                ws.db.finish_deletion(w.id).await?;
                ws.db.mark_deleted(d.id).await?;
                ws.db
                    .audit(&Actor::RECONCILER, "workspace.deleted", &w.name, json!({ "namespace": w.namespace, "deletion": d.id }))
                    .await?;
                metrics.repaired.fetch_add(1, Ordering::Relaxed);
                tracing::info!(workspace = w.name, "deleted, as approved");
            }
        } else {
            let sub = d.person_sub.clone().unwrap_or_default();
            let Some(m) = ws.db.members(w.id).await?.into_iter().find(|m| m.person_sub == sub) else {
                ws.db.mark_deleted(d.id).await?;
                continue;
            };
            if m.state == "active" {
                // Back in the team since: keep the volume.
                ws.db.cancel_deletions(w.id, Some(&sub), &["left-team", "user-disabled", "user-deleted", "requested"]).await?;
                continue;
            }
            for nb in ws.kube.list(&paths::notebooks(&w.namespace), None).await? {
                let mounts = objects::view(&nb, "").volumes;
                if mounts.contains(&m.home_pvc) && nb["metadata"]["annotations"].get(STOPPED).is_none() {
                    stop_notebook(ws, &w.namespace, nb["metadata"]["name"].as_str().unwrap_or_default()).await?;
                }
            }
            ws.kube.delete(&paths::pvc(&w.namespace, &m.home_pvc)).await?;
            if ws.kube.get(&paths::pvc(&w.namespace, &m.home_pvc)).await?.is_none() {
                ws.db.remove_member_row(w.id, &sub).await?;
                ws.db.mark_deleted(d.id).await?;
                ws.db
                    .audit(&Actor::RECONCILER, "volume.deleted", &format!("{}/{}", w.name, m.home_pvc), json!({ "deletion": d.id }))
                    .await?;
                metrics.repaired.fetch_add(1, Ordering::Relaxed);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn home_names_are_unique_in_a_workspace() {
        let mut taken = HashSet::new();
        let a = home_name("Ali", "s1", &taken);
        assert_eq!(a, "home-ali");
        taken.insert(a);
        let b = home_name("ali", "s2", &taken);
        assert_ne!(b, "home-ali");
        assert!(b.starts_with("home-ali-"));
    }
}
