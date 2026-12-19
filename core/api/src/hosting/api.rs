//! HTTP endpoints of app hosting, under /api/v1/apps (docs/hosting.md, "Step 3"). People need
//! `catalyx-developer`; within a team, the role comes from the members the reconciler keeps from
//! Keycloak: leads and members make and change apps and their secrets, leads delete them, viewers read.
//! Catalyx admins may do everything.

use std::{
    collections::{BTreeMap, HashMap},
    sync::Arc,
};

use axum::{
    Json, Router,
    extract::{Path, Query, State, rejection::JsonRejection},
    http::StatusCode,
    routing::{get, post, put},
};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    APP_LABEL, HostingConfig, MANAGER, PART_OF, Protocol, Spec, apps_namespace, check_app_name, is_env_name,
    objects::{self, AppStatus, SECRETS_CHANGED},
    store::App,
};
use crate::{
    AppState,
    auth::{ApiError, AuthUser, ROLE_ADMIN, ROLE_DEVELOPER},
    gateway::{PublishRequest, Service},
    kube::{kube_error, paths},
    workspaces::{
        Workspaces,
        api::{Res, actor, body, db, kube, name_of, on, ready, role, workspace},
        store::Workspace,
    },
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/v1/apps", get(list).post(create))
        .route("/api/v1/apps/{name}", get(one).put(update).delete(remove))
        .route("/api/v1/apps/{name}/rollback", post(rollback))
        .route("/api/v1/apps/{name}/secrets/{key}", put(set_secret).delete(unset_secret))
        .route("/api/v1/apps/{name}/metrics", get(metrics))
        .route("/api/v1/apps/{name}/logs", get(logs))
}

/// A secret value's largest size; a Secret holds at most 1 MiB in all.
const MAX_SECRET: usize = 64 * 1024;
const REVISIONS_SHOWN: i64 = 20;

// ---------------------------------------------------------------------- helpers

fn enabled(state: &AppState) -> Res<(Arc<Workspaces>, HostingConfig)> {
    let w = on(state)?;
    let h = w
        .hosting
        .clone()
        .ok_or_else(|| ApiError::NotFound("app hosting is not turned on in this install (chart value hosting.enabled)".into()))?;
    Ok((w, h))
}

/// Kubernetes' refusals in an apps namespace: the quota is the team's apps quota.
fn kerr(e: anyhow::Error) -> ApiError {
    match kube(e) {
        ApiError::Limit("quota", m) => ApiError::Limit("quota", m.replacen("the workspace's quota", "the team's apps quota", 1)),
        other => other,
    }
}

fn is_admin(user: &AuthUser) -> bool {
    user.require(ROLE_ADMIN).is_ok()
}

/// The caller's role in the team, or 403 (admins see every team).
async fn team_role(w: &Workspaces, ws: &Workspace, user: &AuthUser) -> Res<String> {
    let r = role(w, ws, user).await?;
    Ok(if is_admin(user) { "admin".into() } else { r })
}

fn may_change(r: &str) -> bool {
    matches!(r, "lead" | "member" | "admin")
}

fn may_delete(r: &str) -> bool {
    matches!(r, "lead" | "admin")
}

async fn team(w: &Workspaces, name: &str) -> Res<Workspace> {
    let ws = workspace(w, name).await?;
    if ws.kind != "team" {
        return Err(ApiError::BadRequest(format!("{name} is a personal workspace; apps belong to a team")));
    }
    Ok(ws)
}

/// The app and its team, if the caller is in the team (or an admin).
async fn find(w: &Workspaces, name: &str, user: &AuthUser) -> Res<(App, Workspace, String)> {
    let app = w.db.app(name).await.map_err(db)?.ok_or_else(|| ApiError::NotFound(format!("no app {name}")))?;
    let ws = w.db.workspace(app.workspace_id).await.map_err(db)?.ok_or_else(|| ApiError::NotFound(format!("no app {name}")))?;
    let r = team_role(w, &ws, user).await?;
    Ok((app, ws, r))
}

/// The apps namespace must be made and carry its registries before anything runs there.
async fn apps_ns(w: &Workspaces, ws: &Workspace) -> Res<String> {
    let ns = apps_namespace(&w.cfg.release_namespace, &ws.namespace)
        .ok_or_else(|| ApiError::Conflict(format!("{} has no apps namespace", ws.name)))?;
    let obj = w.kube.get(&paths::namespace(&ns)).await.map_err(kerr)?;
    let made = obj.as_ref().is_some_and(|n| {
        n["status"]["phase"] == "Active" && n["metadata"]["annotations"][super::REGISTRIES].as_str().is_some_and(|r| !r.is_empty())
    });
    if !made {
        return Err(ApiError::Conflict(format!("the apps namespace of {} is still being made; try again in a minute", ws.name)));
    }
    Ok(ns)
}

fn check_spec(h: &HostingConfig, ns: &str, spec: &Spec, plan: &crate::workspaces::Limits) -> Res<()> {
    if spec.scales_on_requests() && !h.keda {
        return Err(ApiError::BadRequest("targetRequests: scaling on requests needs KEDA on the cluster; an admin installs it (addons/keda)".into()));
    }
    spec.validate(&h.registries_for(ns), plan).map_err(ApiError::BadRequest)
}

fn deployments(ns: &str) -> String {
    format!("/apis/apps/v1/namespaces/{ns}/deployments")
}
fn deployment(ns: &str, name: &str) -> String {
    format!("/apis/apps/v1/namespaces/{ns}/deployments/{name}")
}
fn service(ns: &str, name: &str) -> String {
    format!("/api/v1/namespaces/{ns}/services/{name}")
}
fn hpa(ns: &str, name: &str) -> String {
    format!("/apis/autoscaling/v2/namespaces/{ns}/horizontalpodautoscalers/{name}")
}
fn scaled_object(ns: &str, name: &str) -> String {
    format!("/apis/keda.sh/v1alpha1/namespaces/{ns}/scaledobjects/{name}")
}
/// KEDA is on the cluster (chart value `hosting.keda`, D89): only then are ScaledObjects read or
/// removed, since without it their API does not exist.
fn keda(w: &Workspaces) -> bool {
    w.hosting.as_ref().is_some_and(|h| h.keda)
}
/// The autoscalers an app may have: ours, and KEDA's when it is there.
fn scalers(w: &Workspaces, ns: &str, name: &str) -> Vec<String> {
    let mut out = vec![hpa(ns, name)];
    if keda(w) {
        out.push(scaled_object(ns, name));
    }
    out
}
fn egress(ns: &str, name: &str) -> String {
    format!("/apis/networking.k8s.io/v1/namespaces/{ns}/networkpolicies/{}", objects::egress_name(name))
}
fn secrets(ns: &str) -> String {
    format!("/api/v1/namespaces/{ns}/secrets")
}
fn secret(ns: &str, name: &str) -> String {
    format!("/api/v1/namespaces/{ns}/secrets/{}", objects::secret_name(name))
}
fn pods(ns: &str) -> String {
    format!("/api/v1/namespaces/{ns}/pods")
}
fn events(ns: &str) -> String {
    format!("/api/v1/namespaces/{ns}/events")
}

/// Writes one revision of an app: its Secret if missing, its outgoing connections, then Deployment,
/// Service and autoscaler.
async fn apply(w: &Workspaces, app: &str, ns: &str, protocol: Protocol, revision: i32, spec: &Spec) -> anyhow::Result<()> {
    if w.kube.get(&secret(ns, app)).await?.is_none() {
        match w.kube.create(&secrets(ns), &objects::secret(ns, app)).await {
            Err(e) if !kube_error(&e).is_some_and(|k| k.status == 409) => return Err(e),
            _ => {}
        }
    }
    // Outgoing connections before the pods that use them (D84).
    let eg = objects::egress_policy(&w.cfg, ns, app);
    w.kube.apply(&egress(ns, app), &eg, MANAGER).await?;
    let objs = objects::app_objects(&w.cfg, ns, app, protocol, revision, spec);
    // The autoscaler this revision does not use goes first: two on one Deployment would fight.
    let keep: Vec<String> = objs.iter().filter_map(paths::of).collect();
    for p in scalers(w, ns, app) {
        if !keep.contains(&p) {
            w.kube.delete(&p).await?;
        }
    }
    for o in objs {
        let path = paths::of(&o).ok_or_else(|| anyhow::anyhow!("no path for {}", o["kind"]))?;
        w.kube.apply(&path, &o, MANAGER).await?;
    }
    Ok(())
}

/// Takes every object of an app away; what is gone already is fine.
async fn delete_objects(w: &Workspaces, app: &str, ns: &str) -> anyhow::Result<()> {
    for p in scalers(w, ns, app).into_iter().chain([deployment(ns, app), service(ns, app), secret(ns, app), egress(ns, app)]) {
        w.kube.delete(&p).await?;
    }
    Ok(())
}

fn app_json(a: &App, status: &AppStatus, gw: Option<&Service>) -> Value {
    json!({
        "name": a.name,
        "team": a.team,
        "namespace": a.namespace,
        "protocol": a.protocol,
        "description": a.description,
        "revision": a.revision,
        "image": a.image,
        "createdBy": a.created_by,
        "createdAt": a.created_at,
        "updatedAt": a.updated_at,
        "status": status,
        "gateway": {
            "path": format!("/gateway/{}/", a.name),
            "status": gw.map(|s| json!(s.status)).unwrap_or(json!("missing")),
        },
    })
}

async fn status_of(w: &Workspaces, a: &App) -> (AppStatus, Vec<Value>) {
    let sel = format!("{APP_LABEL}={}", a.name);
    let dep = w.kube.get(&deployment(&a.namespace, &a.name)).await;
    let pods = w.kube.list(&pods(&a.namespace), Some(&sel)).await;
    match (dep, pods) {
        (Ok(d), Ok(p)) => (objects::app_status(d.as_ref(), &p), p),
        (Err(e), _) | (_, Err(e)) => (unknown(&e), Vec::new()),
    }
}

fn unknown(e: &anyhow::Error) -> AppStatus {
    AppStatus { state: "unknown", reason: Some(format!("Kubernetes did not answer: {e:#}")), revision: None, ready: 0, wanted: 0 }
}

/// The gateway's services, by name (the cached list; empty until loaded).
async fn gateway_services(state: &AppState) -> HashMap<String, Service> {
    state.gateway.services().await.unwrap_or_default().into_iter().map(|s| (s.name.clone(), s)).collect()
}

// ---------------------------------------------------------------------- endpoints

/// The caller's teams (an admin: every team), with their role, the registries their apps may use and the
/// plan's totals, which one replica must fit: what the new app form offers.
async fn teams_of(w: &Workspaces, h: &HostingConfig, user: &AuthUser) -> Res<Vec<Value>> {
    let mut teams: Vec<(Workspace, String)> =
        w.db.memberships(&user.subject).await.map_err(db)?.into_iter().filter(|(ws, _)| ws.kind == "team").collect();
    if is_admin(user) {
        for ws in w.db.workspaces().await.map_err(db)? {
            if ws.kind == "team" && ws.state != "deleted" && !teams.iter().any(|(t, _)| t.id == ws.id) {
                teams.push((ws, "admin".into()));
            }
        }
        for t in &mut teams {
            t.1 = "admin".into();
        }
    }
    let mut out = Vec::new();
    for (ws, r) in teams {
        let Some(ns) = apps_namespace(&w.cfg.release_namespace, &ws.namespace) else { continue };
        let l = w.db.limits(&ws, None).await.map_err(db)?;
        out.push(json!({
            "name": ws.name,
            "displayName": ws.display_name,
            "role": r,
            "state": ws.state,
            "namespace": ns,
            "registries": h.registries_for(&ns),
            "plan": { "cpu": l.total_cpu, "memory": l.total_memory, "gpu": l.total_gpu },
        }));
    }
    Ok(out)
}

/// The apps of the caller's teams (an admin: every app), with their state, and the caller's teams.
async fn list(State(state): State<AppState>, user: AuthUser) -> Res<Json<Value>> {
    user.require(ROLE_DEVELOPER)?;
    let (w, h) = enabled(&state)?;
    let teams = teams_of(&w, &h, &user).await?;
    let apps = if is_admin(&user) {
        w.db.apps(None).await.map_err(db)?
    } else {
        let ids: Vec<i64> = w.db.memberships(&user.subject).await.map_err(db)?.iter().filter(|(ws, _)| ws.kind == "team").map(|(ws, _)| ws.id).collect();
        w.db.apps(Some(&ids)).await.map_err(db)?
    };
    // One list of Deployments and pods per namespace, not per app.
    let mut by_ns: BTreeMap<&str, Result<(Vec<Value>, Vec<Value>), String>> = BTreeMap::new();
    for a in &apps {
        if by_ns.contains_key(a.namespace.as_str()) {
            continue;
        }
        let sel = format!("app.kubernetes.io/part-of={PART_OF}");
        let got = async {
            let d = w.kube.list(&deployments(&a.namespace), Some(&sel)).await?;
            let p = w.kube.list(&pods(&a.namespace), Some(&sel)).await?;
            anyhow::Ok((d, p))
        }
        .await
        .map_err(|e| format!("{e:#}"));
        by_ns.insert(&a.namespace, got);
    }
    let gw = gateway_services(&state).await;
    let list: Vec<Value> = apps
        .iter()
        .map(|a| {
            let status = match &by_ns[a.namespace.as_str()] {
                Ok((deps, pods)) => {
                    let d = deps.iter().find(|d| d["metadata"]["name"] == a.name.as_str());
                    let p: Vec<Value> = pods.iter().filter(|p| p["metadata"]["labels"][APP_LABEL] == a.name.as_str()).cloned().collect();
                    objects::app_status(d, &p)
                }
                Err(e) => AppStatus { state: "unknown", reason: Some(format!("Kubernetes did not answer: {e}")), revision: None, ready: 0, wanted: 0 },
            };
            app_json(a, &status, gw.get(&a.name))
        })
        .collect();
    // scaleOnRequests: KEDA is on the cluster, so the form offers requests as a target (D89).
    Ok(Json(json!({ "apps": list, "teams": teams, "scaleOnRequests": h.keda })))
}

/// One app: its spec, revisions, state, pods and recent events.
async fn one(State(state): State<AppState>, user: AuthUser, Path(name): Path<String>) -> Res<Json<Value>> {
    user.require(ROLE_DEVELOPER)?;
    let (w, _) = enabled(&state)?;
    let (a, _, my_role) = find(&w, &name, &user).await?;
    let revisions = w.db.revisions(a.id, REVISIONS_SHOWN).await.map_err(db)?;
    let (status, pod_list) = status_of(&w, &a).await;
    let mut evs: Vec<Value> = w
        .kube
        .list(&events(&a.namespace), None)
        .await
        .unwrap_or_default()
        .into_iter()
        .filter(|e| e["involvedObject"]["name"].as_str().is_some_and(|n| n == a.name || n.starts_with(&format!("{}-", a.name))))
        .map(|e| {
            json!({
                "type": e["type"],
                "reason": e["reason"],
                "message": e["message"],
                "object": format!("{}/{}", e["involvedObject"]["kind"].as_str().unwrap_or(""), e["involvedObject"]["name"].as_str().unwrap_or("")),
                "count": e["count"],
                "at": if e["lastTimestamp"].is_null() { e["eventTime"].clone() } else { e["lastTimestamp"].clone() },
            })
        })
        .collect();
    evs.sort_by(|x, y| y["at"].as_str().unwrap_or("").cmp(x["at"].as_str().unwrap_or("")));
    evs.truncate(20);
    let gw = gateway_services(&state).await;
    let mut v = app_json(&a, &status, gw.get(&a.name));
    v["role"] = json!(my_role);
    v["spec"] = json!(revisions.iter().find(|r| r.revision == a.revision).map(|r| &r.spec));
    v["revisions"] = json!(revisions);
    v["pods"] = json!(pod_list.iter().map(objects::pod_view).collect::<Vec<_>>());
    v["events"] = json!(evs);
    Ok(Json(v))
}

/// The last hour of an app's traffic: requests, server errors and latency at the gateway; CPU, memory and
/// ready replicas of its pods (D93). Everyone of the team may look, viewers too.
async fn metrics(State(state): State<AppState>, user: AuthUser, Path(name): Path<String>) -> Res<Json<Value>> {
    user.require(ROLE_DEVELOPER)?;
    let (w, _) = enabled(&state)?;
    let (a, _, _) = find(&w, &name, &user).await?;
    Ok(Json(super::insight::metrics(&w.cfg, &a.namespace, &a.name, chrono::Utc::now().timestamp()).await))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LogsQuery {
    /// How far back, 5 to 1440 minutes; 60 when not given.
    minutes: Option<i64>,
    /// At most this many lines, 1 to 1000; 200 when not given.
    limit: Option<usize>,
}

/// An app's newest log lines, from Loki (D93). Leads and members only: an app's logs can hold what its
/// callers sent, which a viewer is not meant to read.
async fn logs(State(state): State<AppState>, user: AuthUser, Path(name): Path<String>, Query(q): Query<LogsQuery>) -> Res<Json<Value>> {
    user.require(ROLE_DEVELOPER)?;
    let (w, _) = enabled(&state)?;
    let (a, _, r) = find(&w, &name, &user).await?;
    if !may_change(&r) {
        return Err(ApiError::Denied("an app's logs are for its team's leads and members".into()));
    }
    let minutes = q.minutes.unwrap_or(60);
    let limit = q.limit.unwrap_or(200);
    if !(5..=1440).contains(&minutes) || !(1..=1000).contains(&limit) {
        return Err(ApiError::BadRequest("minutes: 5 to 1440; limit: 1 to 1000".into()));
    }
    Ok(Json(super::insight::logs(&w.cfg, &a.namespace, &a.name, chrono::Utc::now().timestamp(), minutes, limit).await))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NewApp {
    team: String,
    name: String,
    protocol: Protocol,
    #[serde(default)]
    description: Option<String>,
    spec: Spec,
}

/// Makes an app: published through the gateway (waiting for an admin, D76), stored as revision 1,
/// rolled out. On a failure nothing half-made stays.
async fn create(State(state): State<AppState>, user: AuthUser, b: Result<Json<NewApp>, JsonRejection>) -> Res<(StatusCode, Json<Value>)> {
    user.require(ROLE_DEVELOPER)?;
    let req = body(b)?;
    let (w, h) = enabled(&state)?;
    check_app_name(&req.name).map_err(ApiError::BadRequest)?;
    if req.protocol == Protocol::Grpc {
        return Err(ApiError::BadRequest(
            "protocol: gRPC apps are not offered yet; their gateway route comes next (docs/hosting.md)".into(),
        ));
    }
    let description = req.description.as_deref().map(str::trim).filter(|d| !d.is_empty());
    if description.is_some_and(|d| d.chars().count() > 200) {
        return Err(ApiError::BadRequest("description: at most 200 characters".into()));
    }
    let ws = team(&w, &req.team).await?;
    let my_role = team_role(&w, &ws, &user).await?;
    if !may_change(&my_role) {
        return Err(ApiError::Denied(format!("a {my_role} may not make apps in {}", ws.name)));
    }
    ready(&ws)?;
    let ns = apps_ns(&w, &ws).await?;
    check_spec(&h, &ns, &req.spec, &w.db.limits(&ws, None).await.map_err(db)?)?;
    if w.db.app(&req.name).await.map_err(db)?.is_some() {
        return Err(ApiError::Conflict(format!("an app named {} exists", req.name)));
    }

    let publish = PublishRequest {
        name: req.name.clone(),
        url: format!("http://{}.{ns}.svc.cluster.local", req.name),
        description: Some(description.map(String::from).unwrap_or_else(|| format!("App of team {}", ws.name))),
        requests_per_minute: Some(req.spec.requests_per_minute),
        timeout_seconds: Some(req.protocol.timeout_seconds()),
    };
    state.gateway.publish(publish, &user).await?;
    let app = match w.db.create_app(&req.name, ws.id, &ns, req.protocol, description, &req.spec, &name_of(&user)).await {
        Ok(a) => a,
        Err(e) => {
            let _ = state.gateway.remove_app(&req.name).await;
            return Err(ApiError::Conflict(format!("{e:#}")));
        }
    };
    if let Err(e) = apply(&w, &app.name, &ns, app.protocol, 1, &req.spec).await {
        let _ = delete_objects(&w, &app.name, &ns).await;
        let _ = w.db.delete_app(app.id, "catalyx-api").await;
        let _ = state.gateway.remove_app(&app.name).await;
        return Err(kerr(e));
    }
    w.db.audit(
        &actor(&user),
        "app.create",
        &format!("{}/{}", ws.name, app.name),
        json!({ "protocol": app.protocol, "image": req.spec.image, "revision": 1 }),
    )
    .await
    .map_err(db)?;
    let (status, _) = status_of(&w, &app).await;
    let gw = gateway_services(&state).await;
    Ok((StatusCode::CREATED, Json(app_json(&app, &status, gw.get(&app.name)))))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    spec: Spec,
    #[serde(default)]
    note: Option<String>,
}

fn note(n: Option<&str>) -> Res<Option<String>> {
    let n = n.map(str::trim).filter(|n| !n.is_empty());
    if n.is_some_and(|n| n.chars().count() > 200) {
        return Err(ApiError::BadRequest("note: at most 200 characters".into()));
    }
    Ok(n.map(String::from))
}

/// Stores the spec as the next revision and rolls it out; the same spec again changes nothing.
#[allow(clippy::too_many_arguments)]
async fn roll_out(state: &AppState, w: &Workspaces, h: &HostingConfig, user: &AuthUser, name: &str, spec: Spec, note: Option<String>, action: &str) -> Res<Json<Value>> {
    let (a, ws, my_role) = find(w, name, user).await?;
    if !may_change(&my_role) {
        return Err(ApiError::Denied(format!("a {my_role} may not change apps in {}", ws.name)));
    }
    ready(&ws)?;
    check_spec(h, &a.namespace, &spec, &w.db.limits(&ws, None).await.map_err(db)?)?;
    let current = w.db.revision(a.id, a.revision).await.map_err(db)?;
    let revision = if current.is_some_and(|c| c.spec == spec) {
        a.revision
    } else {
        w.db.add_revision(a.id, &spec, note.as_deref(), &name_of(user)).await.map_err(db)?
    };
    // Written also when nothing changed, so a Deployment removed by hand comes back.
    apply(w, &a.name, &a.namespace, a.protocol, revision, &spec).await.map_err(kerr)?;
    // The gateway's limit follows the version (D85); an app whose service is gone keeps running unpublished.
    match state.gateway.set_limit(&a.name, spec.requests_per_minute).await {
        Ok(()) | Err(ApiError::NotFound(_)) => {}
        Err(e) => return Err(e),
    }
    if revision != a.revision {
        w.db.audit(
            &actor(user),
            action,
            &format!("{}/{}", ws.name, a.name),
            json!({ "revision": revision, "from": a.revision, "image": spec.image, "note": note }),
        )
        .await
        .map_err(db)?;
    }
    let a = w.db.app(name).await.map_err(db)?.ok_or_else(|| ApiError::NotFound(format!("no app {name}")))?;
    let (status, _) = status_of(w, &a).await;
    let gw = gateway_services(state).await;
    Ok(Json(app_json(&a, &status, gw.get(&a.name))))
}

async fn update(State(state): State<AppState>, user: AuthUser, Path(name): Path<String>, b: Result<Json<Change>, JsonRejection>) -> Res<Json<Value>> {
    user.require(ROLE_DEVELOPER)?;
    let c = body(b)?;
    let (w, h) = enabled(&state)?;
    let n = note(c.note.as_deref())?;
    roll_out(&state, &w, &h, &user, &name, c.spec, n, "app.update").await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rollback {
    revision: i32,
    #[serde(default)]
    note: Option<String>,
}

/// An earlier revision's spec, rolled out as a new revision; it must still fit today's rules.
async fn rollback(State(state): State<AppState>, user: AuthUser, Path(name): Path<String>, b: Result<Json<Rollback>, JsonRejection>) -> Res<Json<Value>> {
    user.require(ROLE_DEVELOPER)?;
    let r = body(b)?;
    let (w, h) = enabled(&state)?;
    let (a, _, _) = find(&w, &name, &user).await?;
    let old = w
        .db
        .revision(a.id, r.revision)
        .await
        .map_err(db)?
        .ok_or_else(|| ApiError::NotFound(format!("{name} has no revision {}", r.revision)))?;
    let why = note(r.note.as_deref())?;
    let n = Some(match why {
        Some(why) => format!("rollback to {}: {why}", r.revision),
        None => format!("rollback to {}", r.revision),
    });
    roll_out(&state, &w, &h, &user, &name, old.spec, n, "app.rollback").await
}

/// Deletes the app: its objects, its gateway service; its revisions stay in the audit trail.
async fn remove(State(state): State<AppState>, user: AuthUser, Path(name): Path<String>) -> Res<StatusCode> {
    user.require(ROLE_DEVELOPER)?;
    let (w, _) = enabled(&state)?;
    let (a, ws, my_role) = find(&w, &name, &user).await?;
    if !may_delete(&my_role) {
        return Err(ApiError::Denied(format!("only the leads of {} and admins delete apps", ws.name)));
    }
    delete_objects(&w, &a.name, &a.namespace).await.map_err(kerr)?;
    state.gateway.remove_app(&a.name).await?;
    w.db.delete_app(a.id, &name_of(&user)).await.map_err(db)?;
    w.db.audit(&actor(&user), "app.delete", &format!("{}/{}", ws.name, a.name), json!({ "revision": a.revision })).await.map_err(db)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SecretValue {
    value: String,
}

/// Restarts the app's pods when a secret it reads changed (they read values at start).
async fn restart_if_used(w: &Workspaces, a: &App, key: &str) -> Res<()> {
    let spec = w.db.revision(a.id, a.revision).await.map_err(db)?.map(|r| r.spec);
    if !spec.is_some_and(|s| s.secret_env.iter().any(|k| k == key)) {
        return Ok(());
    }
    if w.kube.get(&deployment(&a.namespace, &a.name)).await.map_err(kerr)?.is_none() {
        return Ok(());
    }
    let now = crate::gateway::now();
    let patch = json!({ "spec": { "template": { "metadata": { "annotations": { SECRETS_CHANGED: now } } } } });
    w.kube.merge_patch(&deployment(&a.namespace, &a.name), &patch).await.map_err(kerr)?;
    Ok(())
}

async fn secret_access(w: &Workspaces, user: &AuthUser, name: &str, key: &str) -> Res<(App, Workspace)> {
    if !is_env_name(key) {
        return Err(ApiError::BadRequest(format!("{key:?} is not a variable name (letters, digits, _; not starting with a digit)")));
    }
    let (a, ws, my_role) = find(w, name, user).await?;
    if !may_change(&my_role) {
        return Err(ApiError::Denied(format!("a {my_role} may not change the secrets of apps in {}", ws.name)));
    }
    ready(&ws)?;
    Ok((a, ws))
}

/// Sets one secret value: written into the app's Secret, never stored by Catalyx, never read back.
async fn set_secret(
    State(state): State<AppState>,
    user: AuthUser,
    Path((name, key)): Path<(String, String)>,
    b: Result<Json<SecretValue>, JsonRejection>,
) -> Res<StatusCode> {
    user.require(ROLE_DEVELOPER)?;
    let v = body(b)?;
    if v.value.len() > MAX_SECRET {
        return Err(ApiError::BadRequest(format!("value: at most {} KiB", MAX_SECRET / 1024)));
    }
    let (w, _) = enabled(&state)?;
    let (a, ws) = secret_access(&w, &user, &name, &key).await?;
    if w.kube.get(&secret(&a.namespace, &a.name)).await.map_err(kerr)?.is_none() {
        w.kube.create(&secrets(&a.namespace), &objects::secret(&a.namespace, &a.name)).await.map_err(kerr)?;
    }
    w.kube
        .merge_patch(&secret(&a.namespace, &a.name), &json!({ "stringData": { key.as_str(): v.value } }))
        .await
        .map_err(kerr)?;
    restart_if_used(&w, &a, &key).await?;
    // The name only: never the value.
    w.db.audit(&actor(&user), "app.secret.set", &format!("{}/{}", ws.name, a.name), json!({ "key": key })).await.map_err(db)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn unset_secret(State(state): State<AppState>, user: AuthUser, Path((name, key)): Path<(String, String)>) -> Res<StatusCode> {
    user.require(ROLE_DEVELOPER)?;
    let (w, _) = enabled(&state)?;
    let (a, ws) = secret_access(&w, &user, &name, &key).await?;
    match w.kube.merge_patch(&secret(&a.namespace, &a.name), &json!({ "data": { key.as_str(): null } })).await {
        Err(e) if kube_error(&e).is_some_and(|k| k.status == 404) => {}
        other => {
            other.map_err(kerr)?;
        }
    }
    restart_if_used(&w, &a, &key).await?;
    w.db.audit(&actor(&user), "app.secret.remove", &format!("{}/{}", ws.name, a.name), json!({ "key": key })).await.map_err(db)?;
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------- archive and restore of a team

/// An archived team's apps stop: every Deployment to no replicas, autoscalers removed. Their specs
/// stay, so a restore brings them back (`start_team`).
pub async fn stop_team(w: &Workspaces, ws: &Workspace) -> anyhow::Result<()> {
    for a in w.db.apps(Some(&[ws.id])).await? {
        for p in scalers(w, &a.namespace, &a.name) {
            w.kube.delete(&p).await?;
        }
        if w.kube.get(&deployment(&a.namespace, &a.name)).await?.is_some() {
            w.kube.merge_patch(&deployment(&a.namespace, &a.name), &json!({ "spec": { "replicas": 0 } })).await?;
        }
    }
    Ok(())
}

/// A restored team's apps run their current revision again.
pub async fn start_team(w: &Workspaces, ws: &Workspace) -> anyhow::Result<()> {
    for a in w.db.apps(Some(&[ws.id])).await? {
        if let Some(r) = w.db.revision(a.id, a.revision).await? {
            apply(w, &a.name, &a.namespace, a.protocol, a.revision, &r.spec).await?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn who_may_do_what() {
        for r in ["lead", "member", "admin"] {
            assert!(may_change(r), "{r}");
        }
        assert!(!may_change("viewer"));
        assert!(may_delete("lead") && may_delete("admin"));
        assert!(!may_delete("member") && !may_delete("viewer"));
    }

    #[test]
    fn notes_are_short() {
        assert_eq!(note(Some("  ")).unwrap(), None);
        assert_eq!(note(Some(" v2 ")).unwrap().as_deref(), Some("v2"));
        assert!(note(Some(&"x".repeat(201))).is_err());
    }

    #[test]
    fn the_quota_is_the_teams_apps_quota() {
        let e: anyhow::Error = crate::kube::KubeError { status: 403, reason: "Forbidden".into(), message: "exceeded quota: catalyx-apps".into() }.into();
        assert!(matches!(kerr(e), ApiError::Limit("quota", m) if m.starts_with("the team's apps quota")));
    }
}
