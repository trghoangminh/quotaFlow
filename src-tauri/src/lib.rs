mod models;
mod orchestrator;
mod providers;
mod tray;
mod watcher;

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use reqwest::Client;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_notification::NotificationExt;

use crate::models::{ProviderStatus, QuotaSnapshot};
use crate::providers::{claude::ClaudeProvider, codex::CodexProvider, QuotaProvider};

pub struct AppState {
    pub client: Client,
    pub snapshots: Mutex<Vec<QuotaSnapshot>>,
    pub alerted_keys: Mutex<HashSet<String>>,
    pub pinned: AtomicBool,
    pub orchestrator_running: AtomicBool,
    pub orchestrator_cancel: AtomicBool,
}

#[tauri::command]
fn set_pinned(pinned: bool, state: State<'_, AppState>) {
    state.pinned.store(pinned, Ordering::Relaxed);
}

#[tauri::command]
async fn get_quotas(
    force_api: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<QuotaSnapshot>, String> {
    let snapshots = fetch_all(&state.client, force_api).await;
    {
        let mut guard = state.snapshots.lock().map_err(|e| e.to_string())?;
        *guard = snapshots.clone();
    }
    update_tray_tooltip(&app, &snapshots);
    Ok(snapshots)
}

async fn fetch_all(client: &Client, force_api: bool) -> Vec<QuotaSnapshot> {
    let claude = ClaudeProvider;
    let codex = CodexProvider;

    let (claude_snap, codex_snap) = tokio::join!(
        claude.fetch(client, force_api),
        codex.fetch(client, force_api)
    );

    vec![claude_snap, codex_snap]
}

pub async fn refresh_and_emit(app: &AppHandle, force_api: bool) {
    let state = app.state::<AppState>();
    let snapshots = fetch_all(&state.client, force_api).await;

    if let Ok(mut guard) = state.snapshots.lock() {
        *guard = snapshots.clone();
    }

    update_tray_tooltip(app, &snapshots);
    check_threshold_alerts(app, &state, &snapshots);
    let _ = app.emit("quota-updated", &snapshots);
}

fn update_tray_tooltip(app: &AppHandle, snapshots: &[QuotaSnapshot]) {
    let mut parts = Vec::new();
    for s in snapshots {
        let label = if s.provider == "claude" {
            "Claude"
        } else {
            "Codex"
        };
        let pct = match (&s.status, &s.session_5h) {
            (ProviderStatus::Ok, Some(w)) => format!("{:.0}%", w.used_percent),
            (ProviderStatus::TokenExpired, _) => "Expired".into(),
            (ProviderStatus::NotLoggedIn, _) => "Offline".into(),
            _ => "--".into(),
        };
        parts.push(format!("{label}: {pct}"));
    }
    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_tooltip(Some(format!("QuotaFlow — {}", parts.join(" | "))));
    }
}

fn check_threshold_alerts(app: &AppHandle, state: &AppState, snapshots: &[QuotaSnapshot]) {
    let Ok(mut alerted) = state.alerted_keys.lock() else {
        return;
    };

    for s in snapshots {
        if s.status != ProviderStatus::Ok {
            continue;
        }
        for (window_name, window) in [("5h", &s.session_5h), ("7d", &s.weekly_7d)] {
            if let Some(w) = window {
                let key = format!("{}:{}:{}", s.provider, window_name, w.resets_at.unwrap_or(0));
                if w.used_percent >= 85.0 && !alerted.contains(&key) {
                    alerted.insert(key);
                    let _ = app
                        .notification()
                        .builder()
                        .title(format!("{} {} quota high", s.provider.to_uppercase(), window_name))
                        .body(format!("Used {:.0}% of your {} window.", w.used_percent, window_name))
                        .show();
                } else if w.used_percent < 50.0 {
                    alerted.remove(&key);
                }
            }
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let client = Client::builder()
        .timeout(Duration::from_secs(12))
        .user_agent("QuotaFlow/0.1.0")
        .build()
        .expect("Failed to build HTTP client");

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(AppState {
            client,
            snapshots: Mutex::new(Vec::new()),
            alerted_keys: Mutex::new(HashSet::new()),
            pinned: AtomicBool::new(false),
            orchestrator_running: AtomicBool::new(false),
            orchestrator_cancel: AtomicBool::new(false),
        })
        .setup(|app| {
            tray::setup_tray(app.handle())?;
            watcher::start_watcher(app.handle().clone());

            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                refresh_and_emit(&handle, true).await;
                let mut ticker = tokio::time::interval(Duration::from_secs(180));
                ticker.tick().await;
                loop {
                    ticker.tick().await;
                    refresh_and_emit(&handle, true).await;
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_quotas,
            set_pinned,
            orchestrator::run_dual_ai,
            orchestrator::cancel_dual_ai
        ])
        .run(tauri::generate_context!())
        .expect("error while running QuotaFlow");
}
