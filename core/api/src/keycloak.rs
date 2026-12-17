//! Keycloak admin API, called as the API's own service account (client `catalyx-api`, client
//! credentials). Used for the gateway: the services published from the app (D42, clients
//! `svc-*` and their role `invoke`) and the access tokens that call them (D48, clients `cred-*`
//! with a service account; programs get their JWTs from Keycloak themselves); and for the
//! workspaces (D57): the team groups `/teams/<team>/{lead,member,viewer}` and the users in them.

use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

use anyhow::{Context, Result, bail};
use reqwest::{Method, StatusCode};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::Mutex;

pub struct Keycloak {
    base: String,
    realm: String,
    client_id: String,
    secret: String,
    http: reqwest::Client,
    token: Mutex<Option<(String, Instant)>>,
}

/// The parts of a Keycloak client representation the gateway reads.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KcClient {
    pub id: String,
    pub client_id: String,
    #[serde(default = "yes")]
    pub enabled: bool,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub attributes: HashMap<String, String>,
}

fn yes() -> bool {
    true
}

/// A Keycloak user, as the workspaces read it.
#[derive(Debug, Clone, Deserialize)]
pub struct KcUser {
    pub id: String,
    pub username: String,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default = "yes")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct KcGroup {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub path: String,
}

/// Keycloak's client attribute for the lifespan of the client's access tokens, in seconds.
const LIFESPAN: &str = "access.token.lifespan";

/// Result of creating a client.
pub enum Created {
    Id(String),
    AlreadyExists,
}

impl Keycloak {
    pub fn new(base: String, realm: String, client_id: String, secret: String) -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .expect("reqwest client");
        Self {
            base: base.trim_end_matches('/').to_string(),
            realm,
            client_id,
            secret,
            http,
            token: Mutex::new(None),
        }
    }

    async fn token(&self) -> Result<String> {
        let mut cached = self.token.lock().await;
        if let Some((token, until)) = cached.as_ref()
            && Instant::now() < *until
        {
            return Ok(token.clone());
        }
        let url = format!("{}/realms/{}/protocol/openid-connect/token", self.base, self.realm);
        let res = self
            .http
            .post(url)
            .form(&[
                ("grant_type", "client_credentials"),
                ("client_id", self.client_id.as_str()),
                ("client_secret", self.secret.as_str()),
            ])
            .send()
            .await
            .context("Keycloak token request")?;
        if !res.status().is_success() {
            bail!("Keycloak refused the API's service account: HTTP {}", res.status());
        }
        #[derive(Deserialize)]
        struct Token {
            access_token: String,
            expires_in: u64,
        }
        let t: Token = res.json().await.context("Keycloak token response")?;
        let until = Instant::now() + Duration::from_secs(t.expires_in.saturating_sub(30).max(5));
        *cached = Some((t.access_token.clone(), until));
        Ok(t.access_token)
    }

    /// One admin API request. On 401 the cached token is dropped and the request sent once more with a
    /// new one: Keycloak may have restarted, or the client's scopes or roles changed since it was issued.
    async fn call(&self, method: Method, path: &str, body: Option<&Value>) -> Result<reqwest::Response> {
        let url = format!("{}/admin/realms/{}{}", self.base, self.realm, path);
        let send = |token: String| {
            let mut req = self.http.request(method.clone(), &url).bearer_auth(token);
            if let Some(b) = body {
                req = req.json(b);
            }
            req.send()
        };
        let res = send(self.token().await?).await.with_context(|| format!("Keycloak admin {path}"))?;
        if res.status() != StatusCode::UNAUTHORIZED {
            return Ok(res);
        }
        *self.token.lock().await = None;
        send(self.token().await?).await.with_context(|| format!("Keycloak admin {path}"))
    }

    async fn expect_ok(res: reqwest::Response, what: &str) -> Result<reqwest::Response> {
        if res.status().is_success() {
            Ok(res)
        } else {
            bail!("Keycloak {what}: HTTP {}", res.status())
        }
    }

    /// Clients whose clientId starts with `prefix`.
    pub async fn clients_with_prefix(&self, prefix: &str) -> Result<Vec<KcClient>> {
        let path = format!("/clients?clientId={prefix}&search=true&first=0&max=10000");
        let res = Self::expect_ok(self.call(Method::GET, &path, None).await?, "list clients").await?;
        let all: Vec<KcClient> = res.json().await.context("client list")?;
        Ok(all.into_iter().filter(|c| c.client_id.starts_with(prefix)).collect())
    }

    /// Creates a client that signs nobody in: it only holds roles and names an audience.
    pub async fn create_client(&self, client_id: &str, description: &str, attributes: &HashMap<String, String>) -> Result<Created> {
        let body = json!({
            "clientId": client_id,
            "name": client_id,
            "description": description,
            "enabled": true,
            "publicClient": false,
            "standardFlowEnabled": false,
            "implicitFlowEnabled": false,
            "directAccessGrantsEnabled": false,
            "serviceAccountsEnabled": false,
            "attributes": attributes,
        });
        self.create_client_rep(&body).await
    }

    /// Creates a confidential client with a service account and nothing else: a machine caller that
    /// gets its JWTs with the client credentials grant. `web_origins`: pages that may ask for its
    /// tokens from a browser (the app's Playground); `lifespan`: seconds its JWTs live.
    pub async fn create_service_account_client(
        &self,
        client_id: &str,
        description: &str,
        attributes: &HashMap<String, String>,
        web_origins: &[String],
        lifespan: u64,
    ) -> Result<Created> {
        let mut attributes = attributes.clone();
        attributes.insert(LIFESPAN.into(), lifespan.to_string());
        let body = json!({
            "clientId": client_id,
            "name": client_id,
            "description": description,
            "enabled": true,
            "publicClient": false,
            "clientAuthenticatorType": "client-secret",
            "standardFlowEnabled": false,
            "implicitFlowEnabled": false,
            "directAccessGrantsEnabled": false,
            "serviceAccountsEnabled": true,
            "webOrigins": web_origins,
            "attributes": attributes,
        });
        self.create_client_rep(&body).await
    }

    /// Sets a machine client's browser origins and JWT lifespan, keeping the rest (clients made
    /// before D48 lack them).
    pub async fn set_machine_settings(&self, client_uuid: &str, web_origins: &[String], lifespan: u64) -> Result<()> {
        let path = format!("/clients/{client_uuid}");
        let mut rep: Value = Self::expect_ok(self.call(Method::GET, &path, None).await?, "read client")
            .await?
            .json()
            .await?;
        if !rep["attributes"].is_object() {
            rep["attributes"] = json!({});
        }
        rep["attributes"][LIFESPAN] = json!(lifespan.to_string());
        rep["webOrigins"] = json!(web_origins);
        let res = self.call(Method::PUT, &path, Some(&rep)).await?;
        Self::expect_ok(res, "update client").await.map(|_| ())
    }

    async fn create_client_rep(&self, body: &Value) -> Result<Created> {
        let res = self.call(Method::POST, "/clients", Some(body)).await?;
        if res.status() == StatusCode::CONFLICT {
            return Ok(Created::AlreadyExists);
        }
        let res = Self::expect_ok(res, "create client").await?;
        let id = res
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.rsplit('/').next())
            .map(str::to_string)
            .context("Keycloak returned no client id")?;
        Ok(Created::Id(id))
    }

    pub async fn create_client_role(&self, client_uuid: &str, name: &str, description: &str) -> Result<()> {
        let body = json!({ "name": name, "description": description });
        let res = self.call(Method::POST, &format!("/clients/{client_uuid}/roles"), Some(&body)).await?;
        Self::expect_ok(res, "create role").await.map(|_| ())
    }

    /// Gives a user (by id, the token's `sub`) a role of a client.
    pub async fn grant_client_role(&self, user_id: &str, client_uuid: &str, role: &str) -> Result<()> {
        let res = self.call(Method::GET, &format!("/clients/{client_uuid}/roles/{role}"), None).await?;
        let role: Value = Self::expect_ok(res, "read role").await?.json().await?;
        let body = json!([{ "id": role["id"], "name": role["name"] }]);
        let path = format!("/users/{user_id}/role-mappings/clients/{client_uuid}");
        let res = self.call(Method::POST, &path, Some(&body)).await?;
        Self::expect_ok(res, "grant role").await.map(|_| ())
    }

    /// Sets attributes on a client, keeping the rest of its representation.
    pub async fn update_attributes(&self, client_uuid: &str, set: &HashMap<String, String>) -> Result<()> {
        self.update_client(client_uuid, None, set).await
    }

    /// Sets attributes and, if given, `enabled` on a client, keeping the rest of its representation.
    pub async fn update_client(&self, client_uuid: &str, enabled: Option<bool>, set: &HashMap<String, String>) -> Result<()> {
        let path = format!("/clients/{client_uuid}");
        let mut rep: Value = Self::expect_ok(self.call(Method::GET, &path, None).await?, "read client")
            .await?
            .json()
            .await?;
        if !rep["attributes"].is_object() {
            rep["attributes"] = json!({});
        }
        for (k, v) in set {
            rep["attributes"][k] = json!(v);
        }
        if let Some(e) = enabled {
            rep["enabled"] = json!(e);
        }
        let res = self.call(Method::PUT, &path, Some(&rep)).await?;
        Self::expect_ok(res, "update client").await.map(|_| ())
    }

    pub async fn delete_client(&self, client_uuid: &str) -> Result<()> {
        let res = self.call(Method::DELETE, &format!("/clients/{client_uuid}"), None).await?;
        if res.status() == StatusCode::NOT_FOUND {
            return Ok(());
        }
        Self::expect_ok(res, "delete client").await.map(|_| ())
    }

    /// The client with exactly this clientId, if any.
    pub async fn client_by_client_id(&self, client_id: &str) -> Result<Option<KcClient>> {
        let res = self.call(Method::GET, &format!("/clients?clientId={client_id}"), None).await?;
        let all: Vec<KcClient> = Self::expect_ok(res, "find client").await?.json().await?;
        Ok(all.into_iter().find(|c| c.client_id == client_id))
    }

    /// Whether a user holds a client role, directly or through a group or composite role.
    pub async fn user_has_client_role(&self, user_id: &str, client_uuid: &str, role: &str) -> Result<bool> {
        let path = format!("/users/{user_id}/role-mappings/clients/{client_uuid}/composite");
        let roles: Vec<Value> = Self::expect_ok(self.call(Method::GET, &path, None).await?, "read role mappings")
            .await?
            .json()
            .await?;
        Ok(roles.iter().any(|r| r["name"] == role))
    }

    /// The user id of a client's service account.
    pub async fn service_account_user(&self, client_uuid: &str) -> Result<String> {
        let path = format!("/clients/{client_uuid}/service-account-user");
        let user: Value = Self::expect_ok(self.call(Method::GET, &path, None).await?, "read service account")
            .await?
            .json()
            .await?;
        user["id"].as_str().map(str::to_string).context("service account without id")
    }

    /// A client's secret, read once when it is made, to show it to its maker.
    pub async fn client_secret(&self, client_uuid: &str) -> Result<String> {
        let path = format!("/clients/{client_uuid}/client-secret");
        let v: Value = Self::expect_ok(self.call(Method::GET, &path, None).await?, "read secret").await?.json().await?;
        v["value"].as_str().map(str::to_string).context("client without secret")
    }

    /// A new secret for a client; the old one stops working at once.
    pub async fn regenerate_secret(&self, client_uuid: &str) -> Result<String> {
        let path = format!("/clients/{client_uuid}/client-secret");
        let v: Value = Self::expect_ok(self.call(Method::POST, &path, None).await?, "new secret").await?.json().await?;
        v["value"].as_str().map(str::to_string).context("Keycloak returned no secret")
    }

    /// The latest client credentials sign-ins (event CLIENT_LOGIN), newest first: (clientId, epoch
    /// seconds). Needs the realm's login events and the role view-events.
    pub async fn client_logins(&self, max: u32) -> Result<Vec<(String, u64)>> {
        let path = format!("/events?type=CLIENT_LOGIN&first=0&max={max}");
        let events: Vec<Value> = Self::expect_ok(self.call(Method::GET, &path, None).await?, "read events")
            .await?
            .json()
            .await?;
        Ok(events
            .iter()
            .filter_map(|e| Some((e["clientId"].as_str()?.to_string(), e["time"].as_u64()? / 1000)))
            .collect())
    }


    /// Whether a user is enabled; None if the user no longer exists.
    pub async fn user_enabled(&self, user_id: &str) -> Result<Option<bool>> {
        let res = self.call(Method::GET, &format!("/users/{user_id}"), None).await?;
        if res.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let user: Value = Self::expect_ok(res, "read user").await?.json().await?;
        Ok(Some(user["enabled"].as_bool().unwrap_or(false)))
    }

    // ------------------------------------------------------------------ workspaces (D57)

    /// A group by its full path, e.g. `/teams/ml/lead`.
    pub async fn group_by_path(&self, path: &str) -> Result<Option<KcGroup>> {
        let res = self.call(Method::GET, &format!("/group-by-path{path}"), None).await?;
        if res.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        Ok(Some(Self::expect_ok(res, "find group").await?.json().await?))
    }

    /// The id of a group, made when missing: top-level without a parent, else a child of it.
    pub async fn ensure_group(&self, parent: Option<&KcGroup>, name: &str) -> Result<KcGroup> {
        let path = match parent {
            Some(p) => format!("{}/{name}", p.path),
            None => format!("/{name}"),
        };
        if let Some(g) = self.group_by_path(&path).await? {
            return Ok(g);
        }
        let url = match parent {
            Some(p) => format!("/groups/{}/children", p.id),
            None => "/groups".to_string(),
        };
        let res = self.call(Method::POST, &url, Some(&json!({ "name": name }))).await?;
        if res.status() != StatusCode::CONFLICT {
            Self::expect_ok(res, "create group").await?;
        }
        self.group_by_path(&path).await?.with_context(|| format!("group {path} was not created"))
    }

    /// The direct members of a group.
    pub async fn group_members(&self, group_id: &str) -> Result<Vec<KcUser>> {
        let path = format!("/groups/{group_id}/members?first=0&max=2000&briefRepresentation=false");
        Ok(Self::expect_ok(self.call(Method::GET, &path, None).await?, "group members").await?.json().await?)
    }

    pub async fn add_to_group(&self, user_id: &str, group_id: &str) -> Result<()> {
        let res = self.call(Method::PUT, &format!("/users/{user_id}/groups/{group_id}"), None).await?;
        Self::expect_ok(res, "add to group").await.map(|_| ())
    }

    pub async fn remove_from_group(&self, user_id: &str, group_id: &str) -> Result<()> {
        let res = self.call(Method::DELETE, &format!("/users/{user_id}/groups/{group_id}"), None).await?;
        if res.status() == StatusCode::NOT_FOUND {
            return Ok(());
        }
        Self::expect_ok(res, "remove from group").await.map(|_| ())
    }

    /// A user by exact username.
    pub async fn user_by_username(&self, username: &str) -> Result<Option<KcUser>> {
        let q: String = url_query(username);
        let res = self.call(Method::GET, &format!("/users?username={q}&exact=true"), None).await?;
        let users: Vec<KcUser> = Self::expect_ok(res, "find user").await?.json().await?;
        Ok(users.into_iter().find(|u| u.username.eq_ignore_ascii_case(username)))
    }

    /// A user by exact email.
    pub async fn user_by_email(&self, email: &str) -> Result<Option<KcUser>> {
        let q: String = url_query(email);
        let res = self.call(Method::GET, &format!("/users?email={q}&exact=true"), None).await?;
        let users: Vec<KcUser> = Self::expect_ok(res, "find user").await?.json().await?;
        Ok(users.into_iter().find(|u| u.email.as_deref().is_some_and(|e| e.eq_ignore_ascii_case(email))))
    }

    /// Removes a group and its subgroups (a team whose deletion an admin approved).
    pub async fn delete_group(&self, group_id: &str) -> Result<()> {
        let res = self.call(Method::DELETE, &format!("/groups/{group_id}"), None).await?;
        if res.status() == StatusCode::NOT_FOUND {
            return Ok(());
        }
        Self::expect_ok(res, "delete group").await.map(|_| ())
    }

    /// A user by id; None when the user no longer exists.
    pub async fn user(&self, user_id: &str) -> Result<Option<KcUser>> {
        let res = self.call(Method::GET, &format!("/users/{user_id}"), None).await?;
        if res.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        Ok(Some(Self::expect_ok(res, "read user").await?.json().await?))
    }
}

/// Percent-encodes a query value.
fn url_query(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}
