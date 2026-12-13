use std::path::PathBuf;
use std::time::{Duration, Instant};

use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
use tauri::AppHandle;

pub fn start_watcher(app: AppHandle) {
    std::thread::spawn(move || {
        let (tx, rx) = std::sync::mpsc::channel::<notify::Result<Event>>();
        let Ok(mut watcher) = RecommendedWatcher::new(tx, Config::default()) else {
            return;
        };

        if let Some(home) = dirs::home_dir() {
            let paths: Vec<(PathBuf, RecursiveMode)> = vec![
                (home.join(".codex").join("sessions"), RecursiveMode::Recursive),
                (home.join(".codex"), RecursiveMode::NonRecursive),
                (home.join(".claude"), RecursiveMode::NonRecursive),
            ];
            for (path, mode) in paths {
                if path.exists() {
                    let _ = watcher.watch(&path, mode);
                }
            }
        }

        let mut last_trigger = Instant::now() - Duration::from_secs(10);
        for res in rx {
            if res.is_ok() && last_trigger.elapsed() >= Duration::from_millis(800) {
                last_trigger = Instant::now();
                let handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    crate::refresh_and_emit(&handle, false).await;
                });
            }
        }
    });
}
