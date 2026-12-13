use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowUsage {
    pub used_percent: f64,
    pub resets_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "kind", content = "message", rename_all = "camelCase")]
pub enum ProviderStatus {
    Ok,
    NotLoggedIn,
    TokenExpired,
    RateLimited,
    Error(String),
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaSnapshot {
    pub provider: String,
    pub plan_type: Option<String>,
    pub session_5h: Option<WindowUsage>,
    pub weekly_7d: Option<WindowUsage>,
    pub source: String,
    pub status: ProviderStatus,
    pub updated_at: i64,
}

impl QuotaSnapshot {
    pub fn empty(provider: &str, status: ProviderStatus, source: &str) -> Self {
        Self {
            provider: provider.to_string(),
            plan_type: None,
            session_5h: None,
            weekly_7d: None,
            source: source.to_string(),
            status,
            updated_at: chrono::Utc::now().timestamp(),
        }
    }
}
