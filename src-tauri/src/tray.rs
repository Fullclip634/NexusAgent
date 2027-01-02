//! Background mode: with it on, closing the window hides it instead of
//! quitting, so scheduled tasks keep running. A tray icon is the only way back
//! to the window and to a real quit.
//!
//! The tray icon only exists while background mode is on, so an opted-out user
//! never gets a permanent tray entry.

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WindowEvent};

const TRAY_ID: &str = "nexus-background-tray";

const MAIN_WINDOW: &str = "main";

static BACKGROUND_MODE: AtomicBool = AtomicBool::new(false);

pub fn background_mode_enabled() -> bool {
    BACKGROUND_MODE.load(Ordering::SeqCst)
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn build_tray(app: &AppHandle) -> Result<(), String> {
    if app.tray_by_id(TRAY_ID).is_some() {
        return Ok(());
    }
    let show = MenuItemBuilder::with_id("show", "Show NexusAgent")
        .build(app)
        .map_err(|err| format!("Could not build the tray menu: {err}"))?;
    let quit = MenuItemBuilder::with_id("quit", "Quit NexusAgent")
        .build(app)
        .map_err(|err| format!("Could not build the tray menu: {err}"))?;
    let menu = MenuBuilder::new(app)
        .items(&[&show, &quit])
        .build()
        .map_err(|err| format!("Could not build the tray menu: {err}"))?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("NexusAgent — running in the background")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main_window(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    // A tray entry without an icon is not usable: use the bundled window icon,
    // and fall back to the icon shipped in the repository when a dev build has
    // none.
    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    } else if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/32x32.png")) {
        builder = builder.icon(icon);
    }
    builder
        .build(app)
        .map_err(|err| format!("Could not create the tray icon: {err}"))?;
    Ok(())
}

/// Turns background mode on or off. Turning it on creates the tray icon;
/// turning it off removes it, so closing the window quits again.
#[tauri::command]
pub fn set_background_mode(app: AppHandle, enabled: bool) -> Result<(), String> {
    if enabled {
        if let Err(err) = build_tray(&app) {
            // Background mode must never fail silently: without a tray icon the
            // window could not be reopened, so the mode stays off and the
            // caller is told why.
            eprintln!("[nexus] background mode unavailable: {err}");
            return Err(err);
        }
        BACKGROUND_MODE.store(true, Ordering::SeqCst);
        return Ok(());
    }
    BACKGROUND_MODE.store(false, Ordering::SeqCst);
    let _ = app.remove_tray_by_id(TRAY_ID);
    Ok(())
}

#[tauri::command]
pub fn get_background_mode() -> bool {
    background_mode_enabled()
}

/// Builder hook: while background mode is on, a close request hides the window
/// instead of destroying it. With background mode off this does nothing, so the
/// app quits exactly as before.
pub fn handle_window_event(window: &tauri::Window, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        if background_mode_enabled() {
            api.prevent_close();
            let _ = window.hide();
        }
    }
}
