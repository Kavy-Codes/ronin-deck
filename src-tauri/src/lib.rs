mod app_profiles;
mod audio;
mod bridge;
mod hid_driver;

use app_profiles::AppProfilesState;
use audio::AudioState;
use bridge::BridgeState;
use hid_driver::HidState;
use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::Duration,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, WebviewWindowBuilder, WindowEvent,
};

struct TrayPrefs {
    headless_tray: AtomicBool,
}

fn config_dir() -> Option<PathBuf> {
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))?;
    Some(base.join("ronin-bridge"))
}

fn load_headless_pref() -> bool {
    let Some(path) = config_dir().map(|d| d.join("tray.json")) else {
        return false;
    };
    let Ok(raw) = fs::read_to_string(path) else {
        return false;
    };
    serde_json::from_str::<serde_json::Value>(&raw)
        .ok()
        .and_then(|v| v.get("headlessTray").and_then(|b| b.as_bool()))
        .unwrap_or(false)
}

fn save_headless_pref(val: bool) {
    if let Some(dir) = config_dir() {
        let _ = fs::create_dir_all(&dir);
        let _ = fs::write(
            dir.join("tray.json"),
            serde_json::json!({ "headlessTray": val }).to_string(),
        );
    }
}

fn autostart_path() -> Option<PathBuf> {
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))?;
    Some(base.join("autostart").join("ronin-deck.desktop"))
}

#[tauri::command]
fn autostart_get() -> bool {
    autostart_path().map(|p| p.exists()).unwrap_or(false)
}

#[tauri::command]
fn autostart_set(enabled: bool) -> Result<bool, String> {
    let path = autostart_path().ok_or("Cannot resolve XDG autostart directory")?;
    if enabled {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let exe = std::env::current_exe()
            .ok()
            .and_then(|p| p.to_str().map(|s| s.to_string()))
            .unwrap_or_else(|| "ronin-deck".to_string());
        let entry = format!(
            "[Desktop Entry]\nType=Application\nName=Ronin Deck\nComment=EvoFox Ronin TKL Configurator & Host Bridge\nExec={exe} --minimized\nIcon=ronin-deck\nTerminal=false\nCategories=Utility;HardwareSettings;\nX-GNOME-Autostart-enabled=true\n"
        );
        fs::write(&path, entry).map_err(|e| e.to_string())?;
        Ok(true)
    } else {
        if path.exists() {
            fs::remove_file(&path).map_err(|e| e.to_string())?;
        }
        Ok(false)
    }
}

#[tauri::command]
fn tray_prefs_get(state: tauri::State<'_, TrayPrefs>) -> bool {
    state.headless_tray.load(Ordering::Relaxed)
}

#[tauri::command]
fn tray_prefs_set(state: tauri::State<'_, TrayPrefs>, headless: bool) -> bool {
    state.headless_tray.store(headless, Ordering::Relaxed);
    save_headless_pref(headless);
    headless
}

fn hide_or_destroy_window(win: &tauri::WebviewWindow) {
    let app = win.app_handle();
    let headless = app
        .try_state::<TrayPrefs>()
        .map(|s| s.headless_tray.load(Ordering::Relaxed))
        .unwrap_or(false);
    if headless {
        let _ = win.destroy();
    } else {
        let _ = win.hide();
        let _ = app.emit("ronin://window-visible", false);
    }
}

fn toggle_main_window(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let visible = win.is_visible().unwrap_or(false);
        if visible {
            hide_or_destroy_window(&win);
        } else {
            let _ = win.show();
            let _ = win.set_focus();
            let _ = app.emit("ronin://window-visible", true);
        }
    } else if let Some(cfg) = app.config().app.windows.first() {
        if let Ok(builder) = WebviewWindowBuilder::from_config(app, cfg) {
            if let Ok(win) = builder.build() {
                let _ = win.show();
                let _ = win.set_focus();
            }
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let start_minimized = std::env::args().any(|a| a == "--minimized");

    tauri::Builder::default()
        .manage(HidState::new())
        .manage(BridgeState::start())
        .manage(AudioState::new())
        .manage(TrayPrefs {
            headless_tray: AtomicBool::new(load_headless_pref()),
        })
        .invoke_handler(tauri::generate_handler![
            hid_driver::hid_connect,
            hid_driver::hid_disconnect,
            hid_driver::hid_is_connected,
            hid_driver::hid_list_devices,
            hid_driver::hid_send_report,
            hid_driver::hid_send_pipelined,
            hid_driver::hid_request,
            bridge::bridge_status,
            bridge::bridge_set_config,
            audio::audio_start,
            audio::audio_stop,
            audio::audio_status,
            app_profiles::app_profiles_get,
            app_profiles::app_profiles_set,
            autostart_get,
            autostart_set,
            tray_prefs_get,
            tray_prefs_set,
        ])
        .setup(move |app| {
            app.manage(AppProfilesState::start(app.handle().clone()));

            if start_minimized {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.hide();
                    let _ = app.emit("ronin://window-visible", false);
                }
            }

            // USB hotplug watcher: emit ronin://device-available when 320F:5055 appears while disconnected
            let handle = app.handle().clone();
            thread::spawn(move || {
                let mut was_avail = false;
                loop {
                    let connected = handle
                        .try_state::<HidState>()
                        .and_then(|s| s.device.lock().ok().map(|g| g.is_some()))
                        .unwrap_or(false);
                    let avail = if connected { true } else { hid_driver::is_usb_available() };
                    if avail && !was_avail && !connected {
                        let _ = handle.emit("ronin://device-available", true);
                    }
                    was_avail = avail;
                    thread::sleep(Duration::from_millis(1500));
                }
            });

            let show_item = MenuItem::with_id(app, "toggle", "Show / Hide Ronin Deck", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit Ronin Deck", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Ronin Deck — EvoFox Ronin TKL")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "toggle" => toggle_main_window(app),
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
                        toggle_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            tray_builder.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if let Some(win) = window.app_handle().get_webview_window("main") {
                    hide_or_destroy_window(&win);
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Ronin Deck");
}
