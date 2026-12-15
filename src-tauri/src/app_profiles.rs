use crate::bridge::BridgeState;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::PathBuf,
    process::Command,
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppProfileRule {
    pub match_class: String,
    #[serde(default)]
    pub socd_mode: Option<String>,
    #[serde(default)]
    pub knob_mode: Option<String>,
    #[serde(default)]
    pub profile_slot: Option<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AppProfilesConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub rules: Vec<AppProfileRule>,
}

pub struct AppProfilesState {
    inner: Arc<Mutex<AppProfilesConfig>>,
}

fn config_path() -> Option<PathBuf> {
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))?;
    Some(base.join("ronin-bridge").join("app-profiles.json"))
}

fn load_cfg() -> AppProfilesConfig {
    if let Some(path) = config_path() {
        if let Ok(raw) = fs::read_to_string(path) {
            if let Ok(cfg) = serde_json::from_str::<AppProfilesConfig>(&raw) {
                return cfg;
            }
        }
    }
    AppProfilesConfig::default()
}

fn save_cfg(cfg: &AppProfilesConfig) {
    if let Some(path) = config_path() {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string_pretty(cfg) {
            let _ = fs::write(path, json);
        }
    }
}

fn active_window_class() -> Option<String> {
    let out = Command::new("hyprctl")
        .args(["activewindow", "-j"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let val: serde_json::Value = serde_json::from_slice(&out.stdout).ok()?;
    val.get("class")
        .and_then(|c| c.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

impl AppProfilesState {
    pub fn start(app: AppHandle) -> Self {
        let cfg = load_cfg();
        let inner = Arc::new(Mutex::new(cfg));
        let inner_bg = Arc::clone(&inner);

        thread::spawn(move || {
            let mut last_matched: Option<String> = None;
            loop {
                let (enabled, rules) = {
                    let g = inner_bg.lock().unwrap();
                    (g.enabled, g.rules.clone())
                };
                if enabled && !rules.is_empty() {
                    if let Some(win_class) = active_window_class() {
                        let lower = win_class.to_lowercase();
                        if let Some(rule) = rules.iter().find(|r| {
                            let m = r.match_class.trim().to_lowercase();
                            !m.is_empty() && lower.contains(&m)
                        }) {
                            let key = format!("{}:{}", win_class, rule.match_class);
                            if last_matched.as_deref() != Some(&key) {
                                last_matched = Some(key);
                                let mut patch = serde_json::Map::new();
                                if let Some(ref sm) = rule.socd_mode {
                                    if !sm.is_empty() {
                                        patch.insert("socd".into(), serde_json::json!({ "mode": sm }));
                                    }
                                }
                                if let Some(ref km) = rule.knob_mode {
                                    if !km.is_empty() {
                                        patch.insert("knob".into(), serde_json::json!({ "mode": km }));
                                    }
                                }
                                if !patch.is_empty() {
                                    if let Some(bridge) = app.try_state::<BridgeState>() {
                                        bridge.apply_patch(&serde_json::Value::Object(patch));
                                    }
                                }
                                let _ = app.emit(
                                    "ronin://app-profile-matched",
                                    serde_json::json!({ "class": win_class, "rule": rule }),
                                );
                            }
                        } else {
                            last_matched = None;
                        }
                    }
                } else {
                    last_matched = None;
                }
                thread::sleep(Duration::from_millis(1500));
            }
        });

        Self { inner }
    }
}

#[tauri::command]
pub fn app_profiles_get(state: tauri::State<'_, AppProfilesState>) -> AppProfilesConfig {
    state.inner.lock().unwrap().clone()
}

#[tauri::command]
pub fn app_profiles_set(
    state: tauri::State<'_, AppProfilesState>,
    cfg: AppProfilesConfig,
) -> Result<AppProfilesConfig, String> {
    let mut g = state.inner.lock().map_err(|_| "AppProfiles mutex poisoned".to_string())?;
    *g = cfg;
    save_cfg(&g);
    Ok(g.clone())
}
