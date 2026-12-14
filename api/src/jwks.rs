//! Keycloak signing-key cache.
//!
//! Keys are fetched from the in-cluster JWKS URL at startup, refreshed every few
//! minutes, and refetched on demand when a token names an unknown `kid`
//! (Keycloak key rotation), at most once per `MIN_REFETCH`.

use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};

use jsonwebtoken::{
    DecodingKey,
    jwk::{JwkSet, PublicKeyUse},
};
use tokio::sync::RwLock;

const REFRESH_EVERY: Duration = Duration::from_secs(300);
const RETRY_EVERY: Duration = Duration::from_secs(5);
const MIN_REFETCH: Duration = Duration::from_secs(10);

#[derive(Default)]
struct State {
    keys: HashMap<String, DecodingKey>,
    last_attempt: Option<Instant>,
    last_error: Option<String>,
}

pub struct JwksCache {
    url: String,
    http: reqwest::Client,
    state: RwLock<State>,
}

/// Snapshot used by readiness and the admin status endpoint.
pub struct Health {
    pub key_count: usize,
    pub last_error: Option<String>,
}

impl Health {
    pub fn ok(&self) -> bool {
        self.key_count > 0 && self.last_error.is_none()
    }
}

impl JwksCache {
    pub fn new(url: String) -> Arc<Self> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .expect("reqwest client");
        Arc::new(Self {
            url,
            http,
            state: RwLock::new(State::default()),
        })
    }

    /// Background loop: keep the key set fresh for the lifetime of the process.
    pub fn spawn_refresher(self: &Arc<Self>) {
        let this = Arc::clone(self);
        tokio::spawn(async move {
            loop {
                let wait = match this.refresh().await {
                    Ok(()) => REFRESH_EVERY,
                    Err(_) => RETRY_EVERY,
                };
                tokio::time::sleep(wait).await;
            }
        });
    }

    pub async fn refresh(&self) -> Result<(), String> {
        let result = self.fetch().await;
        let mut state = self.state.write().await;
        state.last_attempt = Some(Instant::now());
        match result {
            Ok(keys) => {
                tracing::info!(count = keys.len(), "JWKS loaded");
                state.keys = keys;
                state.last_error = None;
                Ok(())
            }
            Err(e) => {
                tracing::warn!(error = %e, url = %self.url, "JWKS fetch failed");
                state.last_error = Some(e.clone());
                Err(e)
            }
        }
    }

    async fn fetch(&self) -> Result<HashMap<String, DecodingKey>, String> {
        let set: JwkSet = self
            .http
            .get(&self.url)
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|e| e.to_string())?
            .json()
            .await
            .map_err(|e| e.to_string())?;

        let keys: HashMap<_, _> = set
            .keys
            .iter()
            // Keycloak also publishes an encryption key; only signing keys matter here.
            .filter(|jwk| jwk.common.public_key_use != Some(PublicKeyUse::Encryption))
            .filter_map(|jwk| {
                let kid = jwk.common.key_id.clone()?;
                DecodingKey::from_jwk(jwk).ok().map(|key| (kid, key))
            })
            .collect();

        if keys.is_empty() {
            return Err("JWKS contains no usable signing keys".into());
        }
        Ok(keys)
    }

    /// Look up a key by `kid`, refetching once if it is unknown.
    pub async fn key(&self, kid: &str) -> Option<DecodingKey> {
        {
            let state = self.state.read().await;
            if let Some(key) = state.keys.get(kid) {
                return Some(key.clone());
            }
            if state.last_attempt.is_some_and(|t| t.elapsed() < MIN_REFETCH) {
                return None;
            }
        }
        self.refresh().await.ok()?;
        self.state.read().await.keys.get(kid).cloned()
    }

    pub async fn health(&self) -> Health {
        let state = self.state.read().await;
        Health {
            key_count: state.keys.len(),
            last_error: state.last_error.clone(),
        }
    }
}
