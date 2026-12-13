use std::sync::atomic::Ordering;

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, PhysicalPosition, WebviewWindow, WindowEvent,
};

pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let refresh_item = MenuItem::with_id(app, "refresh", "Refresh Quotas", true, None::<&str>)?;
    let toggle_item = MenuItem::with_id(app, "toggle", "Show / Hide", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit QuotaFlow", true, None::<&str>)?;

    let menu = Menu::with_items(app, &[&refresh_item, &toggle_item, &quit_item])?;

    let _tray = TrayIconBuilder::with_id("main-tray")
        .icon(app.default_window_icon().cloned().unwrap())
        .tooltip("QuotaFlow — Click to view quotas")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "refresh" => {
                let handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    crate::refresh_and_emit(&handle, true).await;
                });
            }
            "toggle" => {
                if let Some(win) = app.get_webview_window("main") {
                    toggle_window(&win);
                }
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(win) = app.get_webview_window("main") {
                    toggle_window(&win);
                }
            }
        })
        .build(app)?;

    if let Some(win) = app.get_webview_window("main") {
        position_bottom_right(&win);
        let _ = win.show();

        let app_handle = app.clone();
        let win_clone = win.clone();
        win.on_window_event(move |event| {
            if let WindowEvent::Focused(false) = event {
                let state = app_handle.state::<crate::AppState>();
                if !state.pinned.load(Ordering::Relaxed) {
                    let _ = win_clone.hide();
                }
            }
        });
    }

    Ok(())
}

pub fn toggle_window(win: &WebviewWindow) {
    if win.is_visible().unwrap_or(false) {
        let _ = win.hide();
    } else {
        position_bottom_right(win);
        let _ = win.show();
        let _ = win.set_focus();
    }
}

pub fn position_bottom_right(win: &WebviewWindow) {
    if let Ok(Some(monitor)) = win.current_monitor() {
        let work_area = monitor.work_area();
        let win_size = win.outer_size().unwrap_or(tauri::PhysicalSize {
            width: 400,
            height: 520,
        });
        let margin = 12;
        let x = work_area.position.x + work_area.size.width as i32 - win_size.width as i32 - margin;
        let y =
            work_area.position.y + work_area.size.height as i32 - win_size.height as i32 - margin;
        let _ = win.set_position(PhysicalPosition::new(x, y));
    }
}
