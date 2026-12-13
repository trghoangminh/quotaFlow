use std::fs;
use std::path::PathBuf;

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use reqwest::{Client, StatusCode};
use serde::Deserialize;

use crate::models::{ProviderStatus, QuotaSnapshot, WindowUsage};
use crate::providers::QuotaProvider;

pub struct ClaudeProvider;

#[derive(Deserialize)]
struct ClaudeCredentialsFile {
    #[serde(rename = "claudeAiOauth")]
    claude_ai_oauth: Option<ClaudeOAuth>,
}

#[derive(Deserialize)]
struct ClaudeOAuth {
    #[serde(rename = "accessToken")]
    access_token: String,
    #[serde(rename = "expiresAt")]
    expires_at: Option<i64>,
}

#[derive(Deserialize)]
struct ClaudeUsageResponse {
    five_hour: Option<ClaudeWindow>,
    seven_day: Option<ClaudeWindow>,
    #[serde(default)]
    plan_type: Option<String>,
}

#[derive(Deserialize)]
struct ClaudeWindow {
    #[serde(alias = "used_percent", alias = "utilization")]
    utilization: Option<f64>,
    resets_at: Option<serde_json::Value>,
}

fn credentials_path() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".claude").join(".credentials.json"))
}

fn parse_reset_timestamp(val: Option<&serde_json::Value>) -> Option<i64> {
    match val? {
        serde_json::Value::Number(n) => n.as_i64(),
        serde_json::Value::String(s) => DateTime::parse_from_rfc3339(s)
            .ok()
            .map(|dt| dt.timestamp()),
        _ => None,
    }
}

fn map_window(w: Option<ClaudeWindow>) -> Option<WindowUsage> {
    let w = w?;
    let pct = w.utilization?;
    Some(WindowUsage {
        used_percent: pct.clamp(0.0, 100.0),
        resets_at: parse_reset_timestamp(w.resets_at.as_ref()),
    })
}

fn read_credentials_json() -> Option<String> {
    if let Some(path) = credentials_path() {
        if let Ok(raw) = fs::read_to_string(&path) {
            return Some(raw);
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(out) = std::process::Command::new("security")
            .args([
                "find-generic-password",
                "-s",
                "Claude Code-credentials",
                "-w",
            ])
            .output()
        {
            if out.status.success() {
                if let Ok(secret) = String::from_utf8(out.stdout) {
                    let trimmed = secret.trim().to_string();
                    if !trimmed.is_empty() {
                        return Some(trimmed);
                    }
                }
            }
        }
    }

    None
}

#[async_trait]
impl QuotaProvider for ClaudeProvider {
    async fn fetch(&self, client: &Client, _force_api: bool) -> QuotaSnapshot {
        let Some(raw) = read_credentials_json() else {
            return QuotaSnapshot::empty("claude", ProviderStatus::NotLoggedIn, "none");
        };

        let Ok(creds) = serde_json::from_str::<ClaudeCredentialsFile>(&raw) else {
            return QuotaSnapshot::empty(
                "claude",
                ProviderStatus::Error("Invalid .credentials.json format".into()),
                "none",
            );
        };

        let Some(oauth) = creds.claude_ai_oauth else {
            return QuotaSnapshot::empty("claude", ProviderStatus::NotLoggedIn, "none");
        };

        if let Some(exp_ms) = oauth.expires_at {
            if Utc::now().timestamp_millis() >= exp_ms {
                return QuotaSnapshot::empty("claude", ProviderStatus::TokenExpired, "api");
            }
        }

        let endpoints = [
            "https://api.anthropic.com/api/oauth/usage",
            "https://api.anthropic.com/api/balance",
        ];

        for url in endpoints {
            let resp = client
                .get(url)
                .header("Authorization", format!("Bearer {}", oauth.access_token))
                .header("anthropic-client-version", "claude-code")
                .send()
                .await;

            match resp {
                Ok(r) => match r.status() {
                    StatusCode::OK => match r.json::<ClaudeUsageResponse>().await {
                        Ok(body) => {
                            return QuotaSnapshot {
                                provider: "claude".into(),
                                plan_type: body.plan_type.or_else(|| Some("subscription".into())),
                                session_5h: map_window(body.five_hour),
                                weekly_7d: map_window(body.seven_day),
                                source: "api".into(),
                                status: ProviderStatus::Ok,
                                updated_at: Utc::now().timestamp(),
                            };
                        }
                        Err(e) => {
                            return QuotaSnapshot::empty(
                                "claude",
                                ProviderStatus::Error(format!("Parse error: {e}")),
                                "api",
                            );
                        }
                    },
                    StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                        return QuotaSnapshot::empty("claude", ProviderStatus::TokenExpired, "api");
                    }
                    StatusCode::TOO_MANY_REQUESTS => {
                        return QuotaSnapshot::empty("claude", ProviderStatus::RateLimited, "api");
                    }
                    StatusCode::NOT_FOUND => continue,
                    status => {
                        return QuotaSnapshot::empty(
                            "claude",
                            ProviderStatus::Error(format!("HTTP {status}")),
                            "api",
                        );
                    }
                },
                Err(e) => {
                    return QuotaSnapshot::empty(
                        "claude",
                        ProviderStatus::Error(format!("Network error: {e}")),
                        "api",
                    );
                }
            }
        }

        QuotaSnapshot::empty(
            "claude",
            ProviderStatus::Error("Usage endpoint unavailable".into()),
            "api",
        )
    }
}
