use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use async_trait::async_trait;
use chrono::Utc;
use reqwest::{Client, StatusCode};
use serde::Deserialize;

use crate::models::{ProviderStatus, QuotaSnapshot, WindowUsage};
use crate::providers::QuotaProvider;

pub struct CodexProvider;

#[derive(Deserialize)]
struct CodexAuthFile {
    tokens: Option<CodexTokens>,
}

#[derive(Deserialize)]
struct CodexTokens {
    access_token: Option<String>,
    account_id: Option<String>,
}

#[derive(Deserialize)]
struct CodexRateLimits {
    plan_type: Option<String>,
    primary: Option<CodexWindow>,
    secondary: Option<CodexWindow>,
}

#[derive(Deserialize)]
struct CodexWindow {
    used_percent: Option<f64>,
    resets_at: Option<i64>,
}

#[derive(Deserialize)]
struct CodexSessionEvent {
    #[serde(rename = "type")]
    event_type: Option<String>,
    payload: Option<CodexPayload>,
}

#[derive(Deserialize)]
struct CodexPayload {
    #[serde(rename = "type")]
    payload_type: Option<String>,
    rate_limits: Option<CodexRateLimits>,
}

#[derive(Deserialize)]
struct WhamUsageResponse {
    plan_type: Option<String>,
    rate_limit: Option<WhamRateLimit>,
}

#[derive(Deserialize)]
struct WhamRateLimit {
    primary_window: Option<WhamWindow>,
    secondary_window: Option<WhamWindow>,
}

#[derive(Deserialize)]
struct WhamWindow {
    used_percent: Option<f64>,
    reset_at: Option<i64>,
}

fn codex_dir() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".codex"))
}

fn collect_jsonl_files(dir: &Path, out: &mut Vec<(SystemTime, PathBuf)>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_jsonl_files(&path, out);
        } else if path.extension().and_then(|e| e.to_str()) == Some("jsonl") {
            let modified = entry
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(SystemTime::UNIX_EPOCH);
            out.push((modified, path));
        }
    }
}

fn read_latest_local_quota() -> Option<QuotaSnapshot> {
    let sessions_dir = codex_dir()?.join("sessions");
    if !sessions_dir.exists() {
        return None;
    }

    let mut files = Vec::new();
    collect_jsonl_files(&sessions_dir, &mut files);
    files.sort_by(|a, b| b.0.cmp(&a.0));

    for (_, path) in files.into_iter().take(5) {
        let Ok(file) = File::open(&path) else {
            continue;
        };
        let reader = BufReader::new(file);
        let lines: Vec<String> = reader.lines().map_while(Result::ok).collect();

        for line in lines.into_iter().rev() {
            let Ok(ev) = serde_json::from_str::<CodexSessionEvent>(&line) else {
                continue;
            };
            if ev.event_type.as_deref() != Some("event_msg") {
                continue;
            }
            let Some(payload) = ev.payload else {
                continue;
            };
            if payload.payload_type.as_deref() != Some("token_count") {
                continue;
            }
            if let Some(rl) = payload.rate_limits {
                return Some(QuotaSnapshot {
                    provider: "codex".into(),
                    plan_type: rl.plan_type,
                    session_5h: rl.primary.and_then(|w| {
                        Some(WindowUsage {
                            used_percent: w.used_percent?.clamp(0.0, 100.0),
                            resets_at: w.resets_at,
                        })
                    }),
                    weekly_7d: rl.secondary.and_then(|w| {
                        Some(WindowUsage {
                            used_percent: w.used_percent?.clamp(0.0, 100.0),
                            resets_at: w.resets_at,
                        })
                    }),
                    source: "local_log".into(),
                    status: ProviderStatus::Ok,
                    updated_at: Utc::now().timestamp(),
                });
            }
        }
    }
    None
}

async fn fetch_from_api(client: &Client) -> Result<QuotaSnapshot, ProviderStatus> {
    let auth_path = codex_dir()
        .map(|d| d.join("auth.json"))
        .ok_or(ProviderStatus::NotLoggedIn)?;

    let raw = fs::read_to_string(&auth_path).map_err(|_| ProviderStatus::NotLoggedIn)?;
    let auth: CodexAuthFile = serde_json::from_str(&raw)
        .map_err(|_| ProviderStatus::Error("Invalid auth.json format".into()))?;

    let tokens = auth.tokens.ok_or(ProviderStatus::NotLoggedIn)?;
    let access_token = tokens.access_token.ok_or(ProviderStatus::NotLoggedIn)?;

    let mut req = client
        .get("https://chatgpt.com/backend-api/wham/usage")
        .header("Authorization", format!("Bearer {access_token}"));

    if let Some(account_id) = tokens.account_id {
        req = req.header("ChatGPT-Account-Id", account_id);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| ProviderStatus::Error(format!("Network error: {e}")))?;

    match resp.status() {
        StatusCode::OK => {
            let body: WhamUsageResponse = resp
                .json()
                .await
                .map_err(|e| ProviderStatus::Error(format!("Parse error: {e}")))?;

            let rl = body.rate_limit;
            Ok(QuotaSnapshot {
                provider: "codex".into(),
                plan_type: body.plan_type,
                session_5h: rl
                    .as_ref()
                    .and_then(|r| r.primary_window.as_ref())
                    .and_then(|w| {
                        Some(WindowUsage {
                            used_percent: w.used_percent?.clamp(0.0, 100.0),
                            resets_at: w.reset_at,
                        })
                    }),
                weekly_7d: rl
                    .as_ref()
                    .and_then(|r| r.secondary_window.as_ref())
                    .and_then(|w| {
                        Some(WindowUsage {
                            used_percent: w.used_percent?.clamp(0.0, 100.0),
                            resets_at: w.reset_at,
                        })
                    }),
                source: "api".into(),
                status: ProviderStatus::Ok,
                updated_at: Utc::now().timestamp(),
            })
        }
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err(ProviderStatus::TokenExpired),
        StatusCode::TOO_MANY_REQUESTS => Err(ProviderStatus::RateLimited),
        status => Err(ProviderStatus::Error(format!("HTTP {status}"))),
    }
}

#[async_trait]
impl QuotaProvider for CodexProvider {
    async fn fetch(&self, client: &Client, force_api: bool) -> QuotaSnapshot {
        if !force_api {
            if let Some(local) = read_latest_local_quota() {
                return local;
            }
        }

        match fetch_from_api(client).await {
            Ok(snap) => snap,
            Err(err_status) => {
                if let Some(local) = read_latest_local_quota() {
                    return local;
                }
                QuotaSnapshot::empty("codex", err_status, "api")
            }
        }
    }
}
