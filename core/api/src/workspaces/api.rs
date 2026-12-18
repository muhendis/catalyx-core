//! HTTP endpoints of the workspaces, under /api/v1 (docs/workspaces.md, "API (v1)"). People need
//! `catalyx-developer` (admins have it too, D40); the /admin ones need `catalyx-admin`. Within a
//! workspace, the role comes from the members table the reconciler keeps from Keycloak.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{Path, Query, State, rejection::JsonRejection},
    http::StatusCode,
    routing::{delete, get, post, put},
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    Limits, LimitsPatch, STOPPED, Settings, TEAMS_GROUP, Workspaces, is_simple_name,
    objects::{self, NotebookRequest, NotebookView},
    reconcile::stop_notebook,
    slug,
    store::{Actor, Image, Workspace},
};
use crate::{
    AppState,
    auth::{ApiError, AuthUser, ROLE_ADMIN, ROLE_DEVELOPER},
    kube::{KubeError, kube_error, paths},
    quantity,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/v1/workspaces", get(my_workspaces))
        .route("/api/v1/workspaces/{ws}", get(one_workspace))
        .route("/api/v1/workspaces/{ws}/limits", get(my_limits))
        .route("/api/v1/workspaces/{ws}/notebooks", get(list_notebooks).post(create_notebook))
        .route("/api/v1/workspaces/{ws}/notebooks/{nb}", delete(delete_notebook))
        .route("/api/v1/workspaces/{ws}/notebooks/{nb}/stop", post(stop))
        .route("/api/v1/workspaces/{ws}/notebooks/{nb}/start", post(start))
        .route("/api/v1/workspaces/{ws}/members", get(members))
        .route("/api/v1/workspaces/{ws}/members/{username}", put(set_member).delete(remove_member))
        .route("/api/v1/workspaces/{ws}/deletion-requests", post(ask_deletion))
        .route("/api/v1/images", get(images))
        .route("/api/v1/admin/plans", get(plans).post(create_plan))
        .route("/api/v1/admin/plans/{id}", put(update_plan).delete(delete_plan))
        .route("/api/v1/admin/images", get(admin_images))
        .route("/api/v1/admin/images/{key}", put(put_image))
        .route("/api/v1/admin/exceptions", get(exceptions).put(put_exception))
        .route("/api/v1/admin/exceptions/{id}", delete(delete_exception))
        .route("/api/v1/admin/settings", get(settings).put(put_settings))
        .route("/api/v1/admin/workspaces", get(admin_workspaces).post(create_team))
        .route("/api/v1/admin/workspaces/{ws}", put(update_workspace))
        .route("/api/v1/admin/workspaces/{ws}/archive", post(archive))
        .route("/api/v1/admin/workspaces/{ws}/restore", post(restore))
        .route("/api/v1/admin/notebooks", get(admin_notebooks))
        .route("/api/v1/admin/notebooks/{ns}/{nb}/stop", post(admin_stop))
        .route("/api/v1/admin/notebooks/{ns}/{nb}", delete(admin_delete))
        .route("/api/v1/admin/deletions", get(deletions))
        .route("/api/v1/admin/deletions/{id}/delete", post(approve_deletion))
        .route("/api/v1/admin/deletions/{id}/keep", post(keep))
        .route("/api/v1/admin/audit", get(audit))
}

// ---------------------------------------------------------------------- helpers

pub(crate) type Res<T> = Result<T, ApiError>;

pub(crate) fn on(state: &AppState) -> Res<Arc<Workspaces>> {
    state.workspaces().map_err(|why| match why {
        "off" => ApiError::NotFound("workspaces are not turned on in this install (chart value workspaces.enabled)".into()),
        _ => ApiError::Unavailable("workspaces are starting: the database or Kubernetes is not reachable yet".into()),
    })
}

pub(crate) fn db<E: std::fmt::Display>(e: E) -> ApiError {
    ApiError::Unavailable(format!("{e:#}"))
}

/// Kubernetes' refusals as answers for people: a quota or an admission policy is a limit.
pub(crate) fn kube(e: anyhow::Error) -> ApiError {
    match kube_error(&e) {
        Some(KubeError { status: 403, message, .. }) if message.contains("exceeded quota") => {
            ApiError::Limit("quota", format!("the workspace's quota is used up: {message}"))
        }
        Some(KubeError { status: 403 | 422, message, .. }) if message.contains("ValidatingAdmissionPolicy") || message.contains("denied request") => {
            ApiError::Limit("policy", message.clone())
        }
        Some(KubeError { status: 409, .. }) => ApiError::Conflict("it exists already".into()),
        Some(KubeError { status: 404, .. }) => ApiError::NotFound("not found".into()),
        _ => ApiError::Unavailable(format!("{e:#}")),
    }
}

pub(crate) fn body<T>(b: Result<Json<T>, JsonRejection>) -> Res<T> {
    b.map(|Json(v)| v).map_err(|e| ApiError::BadRequest(e.body_text()))
}

pub(crate) fn name_of(user: &AuthUser) -> String {
    user.username.clone().unwrap_or_else(|| user.subject.clone())
}

pub(crate) fn actor(user: &AuthUser) -> Actor<'_> {
    Actor { sub: &user.subject, name: user.username.as_deref().unwrap_or(&user.subject) }
}

pub(crate) async fn workspace(w: &Workspaces, name: &str) -> Res<Workspace> {
    w.db.workspace_by_name(name).await.map_err(db)?.ok_or_else(|| ApiError::NotFound(format!("no workspace {name}")))
}

/// The caller's role in the workspace, or 403 (admins see every workspace, as viewers).
pub(crate) async fn role(w: &Workspaces, ws: &Workspace, user: &AuthUser) -> Res<String> {
    if let Some(r) = w.db.role(ws.id, &user.subject).await.map_err(db)? {
        return Ok(r);
    }
    if user.require(ROLE_ADMIN).is_ok() {
        return Ok("admin".into());
    }
    Err(ApiError::Denied(format!("you are not a member of {}", ws.name)))
}

fn can_make(role: &str) -> bool {
    matches!(role, "owner" | "lead" | "member")
}

pub(crate) fn ready(ws: &Workspace) -> Res<()> {
    if ws.state == "ready" {
        return Ok(());
    }
    Err(ApiError::Conflict(match ws.state.as_str() {
        "creating" => format!("{} is still being made; try again in a minute", ws.name),
        "archived" => format!("{} is archived", ws.name),
        _ => format!("{} is {}: {}", ws.name, ws.state, ws.state_reason.clone().unwrap_or_default()),
    }))
}

fn workspace_json(w: &Workspaces, ws: &Workspace, role: &str) -> Value {
    json!({
        "name": ws.name,
        "displayName": ws.display_name,
        "kind": ws.kind,
        "namespace": ws.namespace,
        "role": role,
        "state": ws.state,
        "stateReason": ws.state_reason,
        "plan": ws.plan_name,
        "kubeflowUrl": w.cfg.kubeflow_url,
    })
}

async fn notebooks_in(w: &Workspaces, ns: &str) -> Res<Vec<NotebookView>> {
    let items = w.kube.list(&paths::notebooks(ns), None).await.map_err(kube)?;
    Ok(items.iter().map(|n| objects::view(n, &w.cfg.notebooks_url)).collect())
}

fn is_mine(nb: &NotebookView, user: &AuthUser) -> bool {
    nb.owner_sub.as_deref() == Some(user.subject.as_str())
        || (nb.owner_sub.is_none() && nb.owner.is_some() && nb.owner.as_deref() == user.email.as_deref())
}

fn running(nb: &NotebookView) -> bool {
    !matches!(nb.status.as_str(), "stopped" | "stopping")
}

// ---------------------------------------------------------------------- people

/// My personal workspace (made on the first call) and my teams.
async fn my_workspaces(State(state): State<AppState>, user: AuthUser) -> Res<Json<Value>> {
    user.require(ROLE_DEVELOPER)?;
    let w = on(&state)?;
    if w.db.personal_of(&user.subject).await.map_err(db)?.is_none() {
        make_personal(&w, &user).await?;
    }
    let list: Vec<Value> = w
        .db
        .memberships(&user.subject)
        .await
        .map_err(db)?
        .iter()
        .map(|(ws, role)| workspace_json(&w, ws, role))
        .collect();
    Ok(Json(json!({ "workspaces": list, "kubeflowUrl": w.cfg.kubeflow_url })))
}

async fn make_personal(w: &Workspaces, user: &AuthUser) -> Res<()> {
    let Some(email) = user.email.as_deref() else {
        return Err(ApiError::Conflict("your account has no email in Keycloak; Kubeflow knows people by their email".into()));
    };
    let username = name_of(user);
    let plan = w
        .db
        .plans()
        .await
        .map_err(db)?
        .into_iter()
        .find(|p| p.kind == "personal")
        .ok_or_else(|| ApiError::Unavailable("no personal plan; an admin makes one in Console → Workspaces".into()))?;
    let mut taken = std::collections::HashSet::new();
    for w2 in w.db.workspaces().await.map_err(db)? {
        taken.insert(w2.name);
    }
    let name = slug(&username, 40, &user.subject, |s| taken.contains(s));
    let ns = w.cfg.personal_namespace(&name);
    match w.db.insert_personal(&name, &ns, &user.subject, &username, Some(email), plan.id, &format!("home-{name}")).await {
        Ok(ws) => {
            w.db.audit(&actor(user), "workspace.create", &ws.name, json!({ "kind": "personal", "plan": plan.name }))
                .await
                .map_err(db)?;
            Ok(())
        }
        // Two first calls at once: the other one made it.
        Err(_) if w.db.personal_of(&user.subject).await.map_err(db)?.is_some() => Ok(()),
        Err(e) => Err(db(e)),
    }
}

async fn one_workspace(State(state): State<AppState>, user: AuthUser, Path(name): Path<String>) -> Res<Json<Value>> {
    user.require(ROLE_DEVELOPER)?;
    let w = on(&state)?;
    let ws = workspace(&w, &name).await?;
    let role = role(&w, &ws, &user).await?;
    Ok(Json(workspace_json(&w, &ws, &role)))
}

/// My limits in the workspace, what I use, and the workspace's quota.
async fn my_limits(State(state): State<AppState>, user: AuthUser, Path(name): Path<String>) -> Res<Json<Value>> {
    user.require(ROLE_DEVELOPER)?;
    let w = on(&state)?;
    let ws = workspace(&w, &name).await?;
    role(&w, &ws, &user).await?;
    let limits = w.db.limits(&ws, Some(&user.subject)).await.map_err(db)?;
    let nbs = notebooks_in(&w, &ws.namespace).await?;
    let mine: Vec<&NotebookView> = nbs.iter().filter(|n| is_mine(n, &user)).collect();
    let quota = quota(&w, &ws.namespace).await;
    Ok(Json(json!({
        "limits": limits,
        "mine": { "notebooks": mine.len(), "running": mine.iter().filter(|n| running(n)).count() },
        "quota": quota,
    })))
}

async fn quota(w: &Workspaces, ns: &str) -> Value {
    match w.kube.list(&paths::resource_quotas(ns), None).await {
        Ok(items) => items
            .iter()
            .find(|q| q["metadata"]["name"] == "kf-resource-quota")
            .or(items.first())
            .map(|q| json!({ "hard": q["status"]["hard"], "used": q["status"]["used"] }))
            .unwrap_or(Value::Null),
        Err(_) => Value::Null,
    }
}

async fn list_notebooks(State(state): State<AppState>, user: AuthUser, Path(name): Path<String>) -> Res<Json<Value>> {
    user.require(ROLE_DEVELOPER)?;
    let w = on(&state)?;
    let ws = workspace(&w, &name).await?;
    role(&w, &ws, &user).await?;
    let list: Vec<Value> = notebooks_in(&w, &ws.namespace)
        .await?
        .into_iter()
        .map(|n| {
            let mine = is_mine(&n, &user);
            let mut v = json!(n);
            v["mine"] = json!(mine);
            v
        })
        .collect();
    Ok(Json(json!({ "notebooks": list })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NewNotebook {
    name: String,
    image: String,
    #[serde(default)]
    cpu: Option<String>,
    #[serde(default)]
    memory: Option<String>,
    #[serde(default)]
    gpu: Option<u32>,
}

async fn create_notebook(
    State(state): State<AppState>,
    user: AuthUser,
    Path(name): Path<String>,
    b: Result<Json<NewNotebook>, JsonRejection>,
) -> Res<(StatusCode, Json<Value>)> {
    user.require(ROLE_DEVELOPER)?;
    let req = body(b)?;
    let w = on(&state)?;
    let ws = workspace(&w, &name).await?;
    let my_role = role(&w, &ws, &user).await?;
    if !can_make(&my_role) {
        return Err(ApiError::Denied(format!("a {my_role} may not make notebooks in {}", ws.name)));
    }
    ready(&ws)?;
    if !is_simple_name(&req.name, 40) {
        return Err(ApiError::BadRequest("name: 2 to 40 lowercase letters, digits and dashes, starting with a letter".into()));
    }
    let limits = w.db.limits(&ws, Some(&user.subject)).await.map_err(db)?;
    let images = w.db.images().await.map_err(db)?;
    let image = images
        .iter()
        .find(|i| i.key == req.image && i.enabled && limits.images.contains(&i.key))
        .ok_or_else(|| ApiError::Limit("image", format!("image {} is not offered in {}", req.image, ws.name)))?;
    let cpu = req.cpu.as_deref().unwrap_or("500m");
    let memory = req.memory.as_deref().unwrap_or("1Gi");
    let cpu_milli = quantity::cpu_milli(cpu).filter(|c| *c > 0).ok_or_else(|| ApiError::BadRequest(format!("cpu {cpu:?}")))?;
    let mem = quantity::bytes(memory).filter(|m| *m >= 1 << 27).ok_or_else(|| ApiError::BadRequest(format!("memory {memory:?} (at least 128Mi)")))?;
    let gpu = req.gpu.unwrap_or(0);
    check_size(&limits, cpu_milli, mem, gpu)?;
    let member = w
        .db
        .members(ws.id)
        .await
        .map_err(db)?
        .into_iter()
        .find(|m| m.person_sub == user.subject)
        .ok_or_else(|| ApiError::Denied("only members make notebooks here".into()))?;
    let email = user.email.clone().unwrap_or_default();

    // Per-person limits, race-free across API replicas until the notebook exists.
    let tx = w.db.person_lock(&ws.namespace, &user.subject).await.map_err(db)?;
    let all = notebooks_in(&w, &ws.namespace).await?;
    if all.iter().any(|n| n.name == req.name) {
        return Err(ApiError::Conflict(format!("{} has a notebook named {} already", ws.name, req.name)));
    }
    let mine: Vec<&NotebookView> = all.iter().filter(|n| is_mine(n, &user)).collect();
    if mine.len() as u32 >= limits.notebooks_per_person {
        return Err(ApiError::Limit(
            "notebooks_per_person",
            format!("you have {} notebook(s) in {}, the most your plan allows; delete one first", mine.len(), ws.name),
        ));
    }
    if mine.iter().filter(|n| running(n)).count() as u32 >= limits.running_per_person {
        return Err(ApiError::Limit("running_per_person", format!("{} of your notebooks may run at once; stop one first", limits.running_per_person)));
    }
    let nb = objects::notebook(
        &ws.namespace,
        &NotebookRequest { name: &req.name, image, cpu_milli, memory_bytes: mem, gpu },
        &user.subject,
        &email,
        &member.home_pvc,
        ws.kind == "team" && limits.has_shared(),
    );
    let made = w.kube.create(&paths::notebooks(&ws.namespace), &nb).await.map_err(kube)?;
    tx.commit().await.map_err(db)?;
    w.db.audit(
        &actor(&user),
        "notebook.create",
        &format!("{}/{}", ws.name, req.name),
        json!({ "image": image.key, "cpu": cpu, "memory": memory, "gpu": gpu }),
    )
    .await
    .map_err(db)?;
    Ok((StatusCode::CREATED, Json(json!(objects::view(&made, &w.cfg.notebooks_url)))))
}

fn check_size(l: &Limits, cpu: u64, mem: u64, gpu: u32) -> Res<()> {
    if cpu > quantity::cpu_milli(&l.cpu_per_notebook).unwrap_or(0) {
        return Err(ApiError::Limit("cpu_per_notebook", format!("at most {} CPU per notebook", l.cpu_per_notebook)));
    }
    if mem > quantity::bytes(&l.memory_per_notebook).unwrap_or(0) {
        return Err(ApiError::Limit("memory_per_notebook", format!("at most {} memory per notebook", l.memory_per_notebook)));
    }
    if gpu > l.gpu_per_notebook {
        return Err(ApiError::Limit(
            "gpu_per_notebook",
            if l.gpu_per_notebook == 0 { "no GPUs in this plan; ask an admin".into() } else { format!("at most {} GPU per notebook", l.gpu_per_notebook) },
        ));
    }
    Ok(())
}

/// The notebook, if the caller may change it: their own, or any for a team lead or personal owner.
async fn my_notebook(w: &Workspaces, ws: &Workspace, user: &AuthUser, nb: &str) -> Res<NotebookView> {
    let my_role = role(w, ws, user).await?;
    let found = notebooks_in(w, &ws.namespace)
        .await?
        .into_iter()
        .find(|n| n.name == nb)
        .ok_or_else(|| ApiError::NotFound(format!("no notebook {nb} in {}", ws.name)))?;
    if is_mine(&found, user) || matches!(my_role.as_str(), "lead" | "owner") {
        Ok(found)
    } else {
        Err(ApiError::Denied(format!("{nb} is not yours; its owner or a team lead may change it")))
    }
}

async fn stop(State(state): State<AppState>, user: AuthUser, Path((name, nb)): Path<(String, String)>) -> Res<Json<Value>> {
    user.require(ROLE_DEVELOPER)?;
    let w = on(&state)?;
    let ws = workspace(&w, &name).await?;
    my_notebook(&w, &ws, &user, &nb).await?;
    stop_notebook(&w, &ws.namespace, &nb).await.map_err(kube)?;
    w.db.audit(&actor(&user), "notebook.stop", &format!("{}/{nb}", ws.name), json!({})).await.map_err(db)?;
    Ok(Json(json!({ "status": "stopping" })))
}

async fn start(State(state): State<AppState>, user: AuthUser, Path((name, nb)): Path<(String, String)>) -> Res<Json<Value>> {
    user.require(ROLE_DEVELOPER)?;
    let w = on(&state)?;
    let ws = workspace(&w, &name).await?;
    ready(&ws)?;
    let found = my_notebook(&w, &ws, &user, &nb).await?;
    // The running limit counts the notebook's owner.
    let owner_sub = found.owner_sub.clone().unwrap_or_else(|| user.subject.clone());
    let limits = w.db.limits(&ws, Some(&owner_sub)).await.map_err(db)?;
    let tx = w.db.person_lock(&ws.namespace, &owner_sub).await.map_err(db)?;
    let running_now = notebooks_in(&w, &ws.namespace)
        .await?
        .iter()
        .filter(|n| n.owner_sub.as_deref() == Some(owner_sub.as_str()) && running(n) && n.name != nb)
        .count() as u32;
    if running_now >= limits.running_per_person {
        return Err(ApiError::Limit("running_per_person", format!("{} notebook(s) may run at once; stop one first", limits.running_per_person)));
    }
    w.kube
        .merge_patch(&paths::notebook(&ws.namespace, &nb), &json!({ "metadata": { "annotations": { STOPPED: null } } }))
        .await
        .map_err(kube)?;
    tx.commit().await.map_err(db)?;
    w.db.audit(&actor(&user), "notebook.start", &format!("{}/{nb}", ws.name), json!({})).await.map_err(db)?;
    Ok(Json(json!({ "status": "starting" })))
}

/// Deletes the notebook only; its volumes are the person's and the team's, and stay.
async fn delete_notebook(State(state): State<AppState>, user: AuthUser, Path((name, nb)): Path<(String, String)>) -> Res<StatusCode> {
    user.require(ROLE_DEVELOPER)?;
    let w = on(&state)?;
    let ws = workspace(&w, &name).await?;
    my_notebook(&w, &ws, &user, &nb).await?;
    w.kube.delete(&paths::notebook(&ws.namespace, &nb)).await.map_err(kube)?;
    w.db.audit(&actor(&user), "notebook.delete", &format!("{}/{nb}", ws.name), json!({})).await.map_err(db)?;
    Ok(StatusCode::NO_CONTENT)
}

/// Images the caller may choose in a workspace (or every enabled one without `workspace`).
#[derive(Deserialize)]
struct ImagesQuery {
    workspace: Option<String>,
}

async fn images(State(state): State<AppState>, user: AuthUser, Query(q): Query<ImagesQuery>) -> Res<Json<Value>> {
    user.require(ROLE_DEVELOPER)?;
    let w = on(&state)?;
    let mut list: Vec<Image> = w.db.images().await.map_err(db)?.into_iter().filter(|i| i.enabled).collect();
    if let Some(name) = q.workspace {
        let ws = workspace(&w, &name).await?;
        role(&w, &ws, &user).await?;
        let limits = w.db.limits(&ws, Some(&user.subject)).await.map_err(db)?;
        list.retain(|i| limits.images.contains(&i.key));
    }
    Ok(Json(json!({ "images": list })))
}

// ---------------------------------------------------------------------- team members

async fn members(State(state): State<AppState>, user: AuthUser, Path(name): Path<String>) -> Res<Json<Value>> {
    user.require(ROLE_DEVELOPER)?;
    let w = on(&state)?;
    let ws = workspace(&w, &name).await?;
    role(&w, &ws, &user).await?;
    let list = w.db.members(ws.id).await.map_err(db)?;
    Ok(Json(json!({ "members": list })))
}

/// Team leads and admins manage members; Keycloak holds the membership (group /teams/<team>/<role>).
async fn may_manage(w: &Workspaces, ws: &Workspace, user: &AuthUser) -> Res<()> {
    if ws.kind != "team" {
        return Err(ApiError::BadRequest("a personal workspace has no members".into()));
    }
    let r = role(w, ws, user).await?;
    if r == "lead" || user.require(ROLE_ADMIN).is_ok() {
        Ok(())
    } else {
        Err(ApiError::Denied("only the team's leads and admins manage members".into()))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SetRole {
    role: String,
}

async fn set_member(
    State(state): State<AppState>,
    user: AuthUser,
    Path((name, username)): Path<(String, String)>,
    b: Result<Json<SetRole>, JsonRejection>,
) -> Res<Json<Value>> {
    user.require(ROLE_DEVELOPER)?;
    let req = body(b)?;
    if !super::TEAM_ROLES.contains(&req.role.as_str()) {
        return Err(ApiError::BadRequest("role: lead, member or viewer".into()));
    }
    let w = on(&state)?;
    let ws = workspace(&w, &name).await?;
    may_manage(&w, &ws, &user).await?;
    let kc = &w.keycloak;
    let u = kc
        .user_by_username(&username)
        .await
        .map_err(db)?
        .ok_or_else(|| ApiError::NotFound(format!("no Catalyx user {username}")))?;
    if u.email.is_none() {
        return Err(ApiError::Conflict(format!("{username} has no email in Keycloak; Kubeflow knows people by their email")));
    }
    let teams = kc.ensure_group(None, TEAMS_GROUP).await.map_err(db)?;
    let team = kc.ensure_group(Some(&teams), &ws.name).await.map_err(db)?;
    for r in super::TEAM_ROLES {
        let g = kc.ensure_group(Some(&team), r).await.map_err(db)?;
        if r == req.role {
            kc.add_to_group(&u.id, &g.id).await.map_err(db)?;
        } else {
            kc.remove_from_group(&u.id, &g.id).await.map_err(db)?;
        }
    }
    w.db.audit(&actor(&user), "member.set", &ws.name, json!({ "person": u.username, "role": req.role })).await.map_err(db)?;
    Ok(Json(json!({ "member": u.username, "role": req.role, "note": "Kubeflow follows within one reconcile run" })))
}

async fn remove_member(State(state): State<AppState>, user: AuthUser, Path((name, username)): Path<(String, String)>) -> Res<StatusCode> {
    user.require(ROLE_DEVELOPER)?;
    let w = on(&state)?;
    let ws = workspace(&w, &name).await?;
    may_manage(&w, &ws, &user).await?;
    let kc = &w.keycloak;
    let u = kc
        .user_by_username(&username)
        .await
        .map_err(db)?
        .ok_or_else(|| ApiError::NotFound(format!("no Catalyx user {username}")))?;
    let teams = kc.ensure_group(None, TEAMS_GROUP).await.map_err(db)?;
    let team = kc.ensure_group(Some(&teams), &ws.name).await.map_err(db)?;
    for r in super::TEAM_ROLES {
        let g = kc.ensure_group(Some(&team), r).await.map_err(db)?;
        kc.remove_from_group(&u.id, &g.id).await.map_err(db)?;
    }
    w.db.audit(&actor(&user), "member.remove", &ws.name, json!({ "person": u.username })).await.map_err(db)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AskDeletion {
    kind: String,
    #[serde(default)]
    person: Option<String>,
    note: String,
}

/// A lead (or an admin) asks to delete the team, or a former member's home volume. Only an admin
/// decides, in Console → Workspaces → Awaiting deletion.
async fn ask_deletion(
    State(state): State<AppState>,
    user: AuthUser,
    Path(name): Path<String>,
    b: Result<Json<AskDeletion>, JsonRejection>,
) -> Res<(StatusCode, Json<Value>)> {
    user.require(ROLE_DEVELOPER)?;
    let req = body(b)?;
    let w = on(&state)?;
    let ws = workspace(&w, &name).await?;
    may_manage(&w, &ws, &user).await?;
    if req.note.trim().is_empty() {
        return Err(ApiError::BadRequest("note: say why".into()));
    }
    let (sub, pname) = match req.kind.as_str() {
        "workspace" => (None, None),
        "home" => {
            let p = req.person.as_deref().ok_or_else(|| ApiError::BadRequest("person: whose home volume".into()))?;
            let m = w
                .db
                .members(ws.id)
                .await
                .map_err(db)?
                .into_iter()
                .find(|m| m.username == p)
                .ok_or_else(|| ApiError::NotFound(format!("{p} has no home volume in {}", ws.name)))?;
            if m.state == "active" {
                return Err(ApiError::Conflict(format!("{p} is still a member; remove them from the team first")));
            }
            (Some(m.person_sub), Some(m.username))
        }
        _ => return Err(ApiError::BadRequest("kind: workspace or home".into())),
    };
    let new = w
        .db
        .request_deletion(&req.kind, ws.id, sub.as_deref(), pname.as_deref(), "requested", Some(req.note.trim()), &name_of(&user))
        .await
        .map_err(db)?;
    if !new {
        return Err(ApiError::Conflict("it is on the Awaiting deletion list already".into()));
    }
    w.db.audit(&actor(&user), "deletion.request", &ws.name, json!({ "kind": req.kind, "person": pname, "note": req.note }))
        .await
        .map_err(db)?;
    Ok((StatusCode::CREATED, Json(json!({ "state": "pending" }))))
}

// ---------------------------------------------------------------------- admin

fn admin(user: &AuthUser) -> Res<()> {
    user.require(ROLE_ADMIN)
}

async fn plans(State(state): State<AppState>, user: AuthUser) -> Res<Json<Value>> {
    admin(&user)?;
    let w = on(&state)?;
    Ok(Json(json!({ "plans": w.db.plans().await.map_err(db)? })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PlanBody {
    name: String,
    #[serde(default)]
    kind: Option<String>,
    limits: Limits,
}

fn check_plan(p: &PlanBody, images: &[Image]) -> Res<()> {
    if p.name.trim().is_empty() || p.name.len() > 60 {
        return Err(ApiError::BadRequest("name: 1 to 60 characters".into()));
    }
    p.limits.validate().map_err(ApiError::BadRequest)?;
    for i in &p.limits.images {
        if !images.iter().any(|x| &x.key == i) {
            return Err(ApiError::BadRequest(format!("images: no image {i}")));
        }
    }
    Ok(())
}

async fn create_plan(State(state): State<AppState>, user: AuthUser, b: Result<Json<PlanBody>, JsonRejection>) -> Res<(StatusCode, Json<Value>)> {
    admin(&user)?;
    let p = body(b)?;
    let w = on(&state)?;
    check_plan(&p, &w.db.images().await.map_err(db)?)?;
    let kind = p.kind.clone().unwrap_or_else(|| "team".into());
    if kind != "team" && kind != "personal" {
        return Err(ApiError::BadRequest("kind: personal or team".into()));
    }
    let made = w.db.create_plan(p.name.trim(), &kind, &p.limits).await.map_err(|e| ApiError::Conflict(format!("{e:#}")))?;
    w.db.audit(&actor(&user), "plan.create", &made.name, json!(made.limits)).await.map_err(db)?;
    Ok((StatusCode::CREATED, Json(json!(made))))
}

async fn update_plan(State(state): State<AppState>, user: AuthUser, Path(id): Path<i64>, b: Result<Json<PlanBody>, JsonRejection>) -> Res<Json<Value>> {
    admin(&user)?;
    let p = body(b)?;
    let w = on(&state)?;
    check_plan(&p, &w.db.images().await.map_err(db)?)?;
    let before = w.db.plan(id).await.map_err(db)?.ok_or_else(|| ApiError::NotFound(format!("no plan {id}")))?;
    let after = w
        .db
        .update_plan(id, p.name.trim(), &p.limits)
        .await
        .map_err(|e| ApiError::Conflict(format!("{e:#}")))?
        .ok_or_else(|| ApiError::NotFound(format!("no plan {id}")))?;
    w.db.audit(&actor(&user), "plan.update", &after.name, json!({ "before": before.limits, "after": after.limits }))
        .await
        .map_err(db)?;
    Ok(Json(json!(after)))
}

async fn delete_plan(State(state): State<AppState>, user: AuthUser, Path(id): Path<i64>) -> Res<StatusCode> {
    admin(&user)?;
    let w = on(&state)?;
    let p = w.db.plan(id).await.map_err(db)?.ok_or_else(|| ApiError::NotFound(format!("no plan {id}")))?;
    w.db.delete_plan(id).await.map_err(|e| ApiError::Conflict(format!("{e:#}")))?;
    w.db.audit(&actor(&user), "plan.delete", &p.name, json!({})).await.map_err(db)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn admin_images(State(state): State<AppState>, user: AuthUser) -> Res<Json<Value>> {
    admin(&user)?;
    let w = on(&state)?;
    Ok(Json(json!({ "images": w.db.images().await.map_err(db)? })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ImageBody {
    name: String,
    kind: String,
    image: String,
    enabled: bool,
    #[serde(default)]
    sort: i32,
}

async fn put_image(State(state): State<AppState>, user: AuthUser, Path(key): Path<String>, b: Result<Json<ImageBody>, JsonRejection>) -> Res<Json<Value>> {
    admin(&user)?;
    let i = body(b)?;
    if !is_simple_name(&key, 40) {
        return Err(ApiError::BadRequest("key: 2 to 40 lowercase letters, digits and dashes".into()));
    }
    if i.kind != "jupyter" && i.kind != "vscode" {
        return Err(ApiError::BadRequest("kind: jupyter or vscode".into()));
    }
    if i.image.is_empty() || i.image.contains(char::is_whitespace) || !(i.image.contains(':') || i.image.contains('@')) {
        return Err(ApiError::BadRequest("image: a full reference with a tag or, better, a digest (…@sha256:…)".into()));
    }
    let w = on(&state)?;
    let img = Image { key: key.clone(), name: i.name, kind: i.kind, image: i.image, enabled: i.enabled, sort: i.sort };
    w.db.put_image(&img).await.map_err(db)?;
    w.db.audit(&actor(&user), "image.put", &key, json!(img)).await.map_err(db)?;
    Ok(Json(json!(img)))
}

async fn exceptions(State(state): State<AppState>, user: AuthUser) -> Res<Json<Value>> {
    admin(&user)?;
    let w = on(&state)?;
    Ok(Json(json!({ "exceptions": w.db.exceptions(None).await.map_err(db)? })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ExceptionBody {
    workspace: String,
    #[serde(default)]
    person: Option<String>,
    limits: LimitsPatch,
    reason: String,
    #[serde(default)]
    until: Option<DateTime<Utc>>,
}

async fn put_exception(State(state): State<AppState>, user: AuthUser, b: Result<Json<ExceptionBody>, JsonRejection>) -> Res<Json<Value>> {
    admin(&user)?;
    let e = body(b)?;
    if e.reason.trim().is_empty() {
        return Err(ApiError::BadRequest("reason: say why".into()));
    }
    if e.limits.is_empty() {
        return Err(ApiError::BadRequest("limits: set at least one".into()));
    }
    let w = on(&state)?;
    let ws = workspace(&w, &e.workspace).await?;
    let base = w.db.limits(&ws, None).await.map_err(db)?;
    base.with(&e.limits).validate().map_err(ApiError::BadRequest)?;
    let person = match &e.person {
        None => None,
        Some(p) => {
            e.limits.person_fields_only().map_err(ApiError::BadRequest)?;
            let m = w
                .db
                .members(ws.id)
                .await
                .map_err(db)?
                .into_iter()
                .find(|m| &m.username == p)
                .ok_or_else(|| ApiError::NotFound(format!("{p} is not a member of {}", ws.name)))?;
            Some(m)
        }
    };
    w.db.put_exception(
        ws.id,
        person.as_ref().map(|m| m.person_sub.as_str()),
        person.as_ref().map(|m| m.username.as_str()),
        &e.limits,
        e.reason.trim(),
        &name_of(&user),
        e.until,
    )
    .await
    .map_err(db)?;
    w.db.audit(&actor(&user), "exception.put", &ws.name, json!({ "person": e.person, "limits": e.limits, "reason": e.reason, "until": e.until }))
        .await
        .map_err(db)?;
    Ok(Json(json!({ "workspace": ws.name, "person": e.person, "limits": w.db.limits(&ws, person.as_ref().map(|m| m.person_sub.as_str())).await.map_err(db)? })))
}

async fn delete_exception(State(state): State<AppState>, user: AuthUser, Path(id): Path<i64>) -> Res<StatusCode> {
    admin(&user)?;
    let w = on(&state)?;
    let gone = w.db.delete_exception(id).await.map_err(db)?.ok_or_else(|| ApiError::NotFound(format!("no exception {id}")))?;
    w.db.audit(&actor(&user), "exception.delete", &gone.workspace, json!({ "person": gone.person_name, "limits": gone.limits }))
        .await
        .map_err(db)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn settings(State(state): State<AppState>, user: AuthUser) -> Res<Json<Value>> {
    admin(&user)?;
    let w = on(&state)?;
    Ok(Json(json!(w.db.settings().await.map_err(db)?)))
}

async fn put_settings(State(state): State<AppState>, user: AuthUser, b: Result<Json<Settings>, JsonRejection>) -> Res<Json<Value>> {
    admin(&user)?;
    let s = body(b)?;
    s.validate().map_err(ApiError::BadRequest)?;
    let w = on(&state)?;
    let before = w.db.settings().await.map_err(db)?;
    w.db.put_settings(&s).await.map_err(db)?;
    w.db.audit(&actor(&user), "settings.put", "settings", json!({ "before": before, "after": s })).await.map_err(db)?;
    Ok(Json(json!(s)))
}

/// Every workspace with its members, quota and open deletions.
async fn admin_workspaces(State(state): State<AppState>, user: AuthUser) -> Res<Json<Value>> {
    admin(&user)?;
    let w = on(&state)?;
    let open = w.db.deletions(true).await.map_err(db)?;
    let mut list = Vec::new();
    for ws in w.db.workspaces().await.map_err(db)? {
        let members = w.db.members(ws.id).await.map_err(db)?;
        let mut v = workspace_json(&w, &ws, "admin");
        v["owner"] = json!(ws.owner_username);
        v["createdAt"] = json!(ws.created_at);
        v["members"] = json!(members);
        v["quota"] = quota(&w, &ws.namespace).await;
        v["awaitingDeletion"] = json!(open.iter().filter(|d| d.workspace_id == ws.id).count());
        list.push(v);
    }
    Ok(Json(json!({ "workspaces": list })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NewTeam {
    name: String,
    #[serde(default)]
    display_name: Option<String>,
    plan: i64,
    lead: String,
}

async fn create_team(State(state): State<AppState>, user: AuthUser, b: Result<Json<NewTeam>, JsonRejection>) -> Res<(StatusCode, Json<Value>)> {
    admin(&user)?;
    let t = body(b)?;
    if !is_simple_name(&t.name, 30) {
        return Err(ApiError::BadRequest("name: 2 to 30 lowercase letters, digits and dashes, starting with a letter".into()));
    }
    let w = on(&state)?;
    let plan = w.db.plan(t.plan).await.map_err(db)?.ok_or_else(|| ApiError::BadRequest(format!("no plan {}", t.plan)))?;
    if plan.kind != "team" {
        return Err(ApiError::BadRequest(format!("{} is not a team plan", plan.name)));
    }
    if w.db.name_taken(&t.name).await.map_err(db)? {
        return Err(ApiError::Conflict(format!("the name {} is taken", t.name)));
    }
    let lead = w
        .keycloak
        .user_by_username(&t.lead)
        .await
        .map_err(db)?
        .ok_or_else(|| ApiError::NotFound(format!("no Catalyx user {}", t.lead)))?;
    if lead.email.is_none() {
        return Err(ApiError::Conflict(format!("{} has no email in Keycloak; Kubeflow knows people by their email", t.lead)));
    }
    let kc = &w.keycloak;
    let teams = kc.ensure_group(None, TEAMS_GROUP).await.map_err(db)?;
    let group = kc.ensure_group(Some(&teams), &t.name).await.map_err(db)?;
    let lead_group = kc.ensure_group(Some(&group), "lead").await.map_err(db)?;
    kc.add_to_group(&lead.id, &lead_group.id).await.map_err(db)?;
    let ns = w.cfg.team_namespace(&t.name);
    let display = t.display_name.clone().filter(|d| !d.trim().is_empty()).unwrap_or_else(|| t.name.clone());
    let ws = w.db.insert_team(&t.name, display.trim(), &ns, &group.id, plan.id, false, &name_of(&user)).await.map_err(db)?;
    w.db.audit(&actor(&user), "workspace.create", &ws.name, json!({ "kind": "team", "plan": plan.name, "lead": lead.username }))
        .await
        .map_err(db)?;
    Ok((StatusCode::CREATED, Json(workspace_json(&w, &ws, "admin"))))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UpdateWorkspace {
    #[serde(default)]
    plan: Option<i64>,
    #[serde(default)]
    display_name: Option<String>,
}

async fn update_workspace(State(state): State<AppState>, user: AuthUser, Path(name): Path<String>, b: Result<Json<UpdateWorkspace>, JsonRejection>) -> Res<Json<Value>> {
    admin(&user)?;
    let u = body(b)?;
    let w = on(&state)?;
    let ws = workspace(&w, &name).await?;
    if let Some(p) = u.plan {
        let plan = w.db.plan(p).await.map_err(db)?.ok_or_else(|| ApiError::BadRequest(format!("no plan {p}")))?;
        if plan.kind != ws.kind {
            return Err(ApiError::BadRequest(format!("{} is a {} plan; {} is a {} workspace", plan.name, plan.kind, ws.name, ws.kind)));
        }
        w.db.set_plan(ws.id, p).await.map_err(db)?;
        w.db.audit(&actor(&user), "workspace.plan", &ws.name, json!({ "from": ws.plan_name, "to": plan.name })).await.map_err(db)?;
    }
    if let Some(d) = u.display_name.filter(|d| !d.trim().is_empty()) {
        w.db.set_display_name(ws.id, d.trim()).await.map_err(db)?;
    }
    let ws = workspace(&w, &name).await?;
    Ok(Json(workspace_json(&w, &ws, "admin")))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reason {
    reason: String,
}

/// Archive: access removed and notebooks stopped by the reconciler, data kept; the workspace goes on
/// the Awaiting deletion list.
async fn archive(State(state): State<AppState>, user: AuthUser, Path(name): Path<String>, b: Result<Json<Reason>, JsonRejection>) -> Res<Json<Value>> {
    admin(&user)?;
    let r = body(b)?;
    let w = on(&state)?;
    let ws = workspace(&w, &name).await?;
    if r.reason.trim().is_empty() {
        return Err(ApiError::BadRequest("reason: say why".into()));
    }
    let why = if ws.kind == "team" { "team-archived" } else { "requested" };
    w.db.set_state(ws.id, "archived", Some(why)).await.map_err(db)?;
    w.db.request_deletion("workspace", ws.id, None, None, why, Some(r.reason.trim()), &name_of(&user)).await.map_err(db)?;
    // The team's apps stop too; the reconciler's quota keeps them from starting again.
    if ws.kind == "team" && w.hosting.is_some() {
        crate::hosting::api::stop_team(&w, &ws).await.map_err(kube)?;
    }
    w.db.audit(&actor(&user), "workspace.archive", &ws.name, json!({ "reason": r.reason })).await.map_err(db)?;
    Ok(Json(json!({ "state": "archived" })))
}

async fn restore(State(state): State<AppState>, user: AuthUser, Path(name): Path<String>) -> Res<Json<Value>> {
    admin(&user)?;
    let w = on(&state)?;
    let ws = workspace(&w, &name).await?;
    if ws.state != "archived" {
        return Err(ApiError::Conflict(format!("{} is {}, not archived", ws.name, ws.state)));
    }
    if ws.state_reason.as_deref().is_some_and(|r| r.starts_with("user-")) {
        return Err(ApiError::Conflict("its owner is disabled or deleted in Keycloak; enable them and it comes back by itself".into()));
    }
    w.db.cancel_deletions(ws.id, None, &["team-archived", "requested"]).await.map_err(db)?;
    w.db.set_state(ws.id, "creating", None).await.map_err(db)?;
    if ws.kind == "team" && w.hosting.is_some() {
        crate::hosting::api::start_team(&w, &ws).await.map_err(kube)?;
    }
    w.db.audit(&actor(&user), "workspace.restore", &ws.name, json!({})).await.map_err(db)?;
    Ok(Json(json!({ "state": "creating" })))
}

/// Every notebook in every workspace.
async fn admin_notebooks(State(state): State<AppState>, user: AuthUser) -> Res<Json<Value>> {
    admin(&user)?;
    let w = on(&state)?;
    let spaces = w.db.workspaces().await.map_err(db)?;
    let items = w.kube.list(&paths::all_notebooks(), None).await.map_err(kube)?;
    let list: Vec<Value> = items
        .iter()
        .filter_map(|n| {
            let v = objects::view(n, &w.cfg.notebooks_url);
            let ws = spaces.iter().find(|s| s.namespace == v.namespace)?;
            let mut j = json!(v);
            j["workspace"] = json!(ws.name);
            Some(j)
        })
        .collect();
    Ok(Json(json!({ "notebooks": list })))
}

async fn workspace_of_ns(w: &Workspaces, ns: &str) -> Res<Workspace> {
    w.db.workspaces()
        .await
        .map_err(db)?
        .into_iter()
        .find(|s| s.namespace == ns)
        .ok_or_else(|| ApiError::NotFound(format!("{ns} is not a workspace")))
}

async fn admin_stop(State(state): State<AppState>, user: AuthUser, Path((ns, nb)): Path<(String, String)>) -> Res<Json<Value>> {
    admin(&user)?;
    let w = on(&state)?;
    let ws = workspace_of_ns(&w, &ns).await?;
    stop_notebook(&w, &ns, &nb).await.map_err(kube)?;
    w.db.audit(&actor(&user), "notebook.stop", &format!("{}/{nb}", ws.name), json!({ "by": "admin" })).await.map_err(db)?;
    Ok(Json(json!({ "status": "stopping" })))
}

async fn admin_delete(State(state): State<AppState>, user: AuthUser, Path((ns, nb)): Path<(String, String)>) -> Res<StatusCode> {
    admin(&user)?;
    let w = on(&state)?;
    let ws = workspace_of_ns(&w, &ns).await?;
    w.kube.delete(&paths::notebook(&ns, &nb)).await.map_err(kube)?;
    w.db.audit(&actor(&user), "notebook.delete", &format!("{}/{nb}", ws.name), json!({ "by": "admin" })).await.map_err(db)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct DeletionsQuery {
    #[serde(default)]
    all: bool,
}

/// The Awaiting deletion list (and, with ?all=true, the decided ones), with the volumes at stake.
async fn deletions(State(state): State<AppState>, user: AuthUser, Query(q): Query<DeletionsQuery>) -> Res<Json<Value>> {
    admin(&user)?;
    let w = on(&state)?;
    let list = w.db.deletions(!q.all).await.map_err(db)?;
    let settings = w.db.settings().await.map_err(db)?;
    let mut out = Vec::new();
    for d in list {
        let mut v = json!(d);
        if matches!(d.state.as_str(), "pending" | "approved") {
            let pvcs = w.kube.list(&paths::pvcs(&d.namespace), None).await.unwrap_or_default();
            let at_stake: Vec<Value> = pvcs
                .iter()
                .filter(|p| match &d.person_sub {
                    Some(sub) => p["metadata"]["labels"]["catalyx.io/person"].as_str() == Some(sub.as_str()),
                    None => true,
                })
                .map(|p| json!({ "name": p["metadata"]["name"], "size": p["spec"]["resources"]["requests"]["storage"] }))
                .collect();
            v["volumes"] = json!(at_stake);
        }
        out.push(v);
    }
    Ok(Json(json!({ "deletions": out, "fourEyes": settings.four_eyes })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Approve {
    /// The workspace's name, typed by the admin.
    confirm: String,
    reason: String,
}

async fn approve_deletion(State(state): State<AppState>, user: AuthUser, Path(id): Path<i64>, b: Result<Json<Approve>, JsonRejection>) -> Res<Json<Value>> {
    admin(&user)?;
    let a = body(b)?;
    let w = on(&state)?;
    let d = w.db.deletion(id).await.map_err(db)?.ok_or_else(|| ApiError::NotFound(format!("no deletion {id}")))?;
    if a.confirm.trim() != d.workspace {
        return Err(ApiError::BadRequest(format!("type the workspace's name, {}, to confirm", d.workspace)));
    }
    if a.reason.trim().is_empty() {
        return Err(ApiError::BadRequest("reason: say why".into()));
    }
    let four = w.db.settings().await.map_err(db)?.four_eyes;
    let next = w
        .db
        .decide_deletion(id, true, &name_of(&user), a.reason.trim(), four)
        .await
        .map_err(|e| ApiError::Conflict(format!("{e:#}")))?;
    w.db.audit(&actor(&user), "deletion.approve", &d.workspace, json!({ "id": id, "kind": d.kind, "person": d.person_name, "reason": a.reason, "state": next }))
        .await
        .map_err(db)?;
    let note = if next == "pending" { "four eyes: a second admin must approve too" } else { "the reconciler deletes it within one run" };
    Ok(Json(json!({ "state": next, "note": note })))
}

async fn keep(State(state): State<AppState>, user: AuthUser, Path(id): Path<i64>, b: Result<Json<Reason>, JsonRejection>) -> Res<Json<Value>> {
    admin(&user)?;
    let r = body(b)?;
    if r.reason.trim().is_empty() {
        return Err(ApiError::BadRequest("reason: say why it is kept".into()));
    }
    let w = on(&state)?;
    let d = w.db.deletion(id).await.map_err(db)?.ok_or_else(|| ApiError::NotFound(format!("no deletion {id}")))?;
    w.db.decide_deletion(id, false, &name_of(&user), r.reason.trim(), false).await.map_err(|e| ApiError::Conflict(format!("{e:#}")))?;
    w.db.audit(&actor(&user), "deletion.keep", &d.workspace, json!({ "id": id, "kind": d.kind, "person": d.person_name, "reason": r.reason }))
        .await
        .map_err(db)?;
    Ok(Json(json!({ "state": "kept" })))
}

#[derive(Deserialize)]
struct AuditQuery {
    #[serde(default)]
    before: Option<i64>,
    #[serde(default)]
    limit: Option<i64>,
}

async fn audit(State(state): State<AppState>, user: AuthUser, Query(q): Query<AuditQuery>) -> Res<Json<Value>> {
    admin(&user)?;
    let w = on(&state)?;
    let list = w.db.audit_list(q.limit.unwrap_or(100), q.before).await.map_err(db)?;
    Ok(Json(json!({ "entries": list })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspaces::tests_support;

    #[test]
    fn sizes_are_checked_against_the_plan() {
        let l = tests_support::personal();
        assert!(check_size(&l, 2000, 8 << 30, 0).is_ok());
        assert!(matches!(check_size(&l, 2001, 1 << 30, 0), Err(ApiError::Limit("cpu_per_notebook", _))));
        assert!(matches!(check_size(&l, 500, 9 << 30, 0), Err(ApiError::Limit("memory_per_notebook", _))));
        assert!(matches!(check_size(&l, 500, 1 << 30, 1), Err(ApiError::Limit("gpu_per_notebook", _))));
    }

    #[test]
    fn kubernetes_refusals_become_limits() {
        let quota: anyhow::Error = KubeError { status: 403, reason: "Forbidden".into(), message: "exceeded quota: kf-resource-quota".into() }.into();
        assert!(matches!(kube(quota), ApiError::Limit("quota", _)));
        let vap: anyhow::Error = KubeError {
            status: 403,
            reason: "Forbidden".into(),
            message: "admission webhook denied request: ValidatingAdmissionPolicy 'catalyx-notebooks' denied request".into(),
        }
        .into();
        assert!(matches!(kube(vap), ApiError::Limit("policy", _)));
        let exists: anyhow::Error = KubeError { status: 409, reason: "AlreadyExists".into(), message: String::new() }.into();
        assert!(matches!(kube(exists), ApiError::Conflict(_)));
    }
}
