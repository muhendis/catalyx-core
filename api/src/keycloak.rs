//! Keycloak admin API, called as the API's own service account (client `catalyx-api`, client
//! credentials). Used only for the gateway: the services published from the app (D42, clients
//! `svc-*` and their role `invoke`) and the credentials that call them (D43, clients `cred-*` with
//! a service account, their secrets, tokens and token events).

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

/// A token event (CLIENT_LOGIN or CLIENT_LOGIN_ERROR) from Keycloak's event store.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KcEvent {
    /// Milliseconds since the epoch.
    pub time: u64,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub ip_address: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub details: HashMap<String, String>,
}

/// A token from the token endpoint.
#[derive(Debug, Deserialize)]
pub struct IssuedToken {
    pub access_token: String,
    pub expires_in: u64,
}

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

    /// Client credentials grant for another client: the token a credential's caller would get.
    pub async fn client_token(&self, client_id: &str, secret: &str) -> Result<IssuedToken> {
        let url = format!("{}/realms/{}/protocol/openid-connect/token", self.base, self.realm);
        let res = self
            .http
            .post(url)
            .form(&[("grant_type", "client_credentials"), ("client_id", client_id), ("client_secret", secret)])
            .send()
            .await
            .context("Keycloak token request")?;
        if !res.status().is_success() {
            bail!("Keycloak refused a token for {client_id}: HTTP {}", res.status());
        }
        res.json().await.context("Keycloak token response")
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

    /// Creates a confidential client with a service account and nothing else: a machine caller.
    pub async fn create_service_account_client(
        &self,
        client_id: &str,
        description: &str,
        attributes: &HashMap<String, String>,
    ) -> Result<Created> {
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
            "attributes": attributes,
        });
        self.create_client_rep(&body).await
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

    pub async fn client_secret(&self, client_uuid: &str) -> Result<String> {
        let path = format!("/clients/{client_uuid}/client-secret");
        let v: Value = Self::expect_ok(self.call(Method::GET, &path, None).await?, "read secret").await?.json().await?;
        v["value"].as_str().map(str::to_string).context("client without secret")
    }

    /// A new secret; the old one stops working at once.
    pub async fn regenerate_secret(&self, client_uuid: &str) -> Result<String> {
        let path = format!("/clients/{client_uuid}/client-secret");
        let v: Value = Self::expect_ok(self.call(Method::POST, &path, None).await?, "new secret").await?.json().await?;
        v["value"].as_str().map(str::to_string).context("client without secret")
    }

    /// Token events of a client, newest first (needs realm events on and `view-events`).
    pub async fn token_events(&self, client_id: &str, max: u32) -> Result<Vec<KcEvent>> {
        let path = format!("/events?client={client_id}&type=CLIENT_LOGIN&type=CLIENT_LOGIN_ERROR&first=0&max={max}");
        let res = self.call(Method::GET, &path, None).await?;
        Self::expect_ok(res, "read events").await?.json().await.context("event list")
    }
}
