mod audio;
mod bridge;
mod hid_driver;

use audio::AudioState;
use bridge::BridgeState;
use hid_driver::HidState;
use std::{thread, time::Duration};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, WindowEvent,
};

fn toggle_main_window(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let visible = win.is_visible().unwrap_or(false);
        if visible {
            let _ = win.hide();
            let _ = app.emit("ronin://window-visible", false);
        } else {
            let _ = win.show();
            let _ = win.set_focus();
            let _ = app.emit("ronin://window-visible", true);
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(HidState::new())
        .manage(BridgeState::start())
        .manage(AudioState::new())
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
        ])
        .setup(|app| {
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
                let _ = window.hide();
                let _ = window.app_handle().emit("ronin://window-visible", false);
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Ronin Deck");
}
