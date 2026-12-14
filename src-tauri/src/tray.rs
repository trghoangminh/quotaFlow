use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, WebviewWindow,
};

pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let refresh_item = MenuItem::with_id(app, "refresh", "Làm mới quota", true, None::<&str>)?;
    let toggle_item = MenuItem::with_id(app, "toggle", "Mở QuotaFlow", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Thoát QuotaFlow", true, None::<&str>)?;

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

    Ok(())
}

pub fn toggle_window(win: &WebviewWindow) {
    if win.is_visible().unwrap_or(false) && win.is_focused().unwrap_or(false) {
        let _ = win.hide();
    } else {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}
