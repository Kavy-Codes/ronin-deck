use evdev::{
    uinput::{VirtualDevice, VirtualDeviceBuilder},
    AttributeSet, Device, EventType, InputEvent, Key, RelativeAxisType,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

const RONIN_VID: u16 = 0x320F;
const RONIN_PIDS: [u16; 2] = [0x5055, 0x5088];
const VIRTUAL_NAME: &str = "Ronin Bridge";
const HTTP_PORT: u16 = 8766;

const KEY_ESC: u16 = 1;
const KEY_1: u16 = 2;
const KEY_0: u16 = 11;
const KEY_MINUS: u16 = 12;
const KEY_EQUAL: u16 = 13;
const KEY_BACKSPACE: u16 = 14;
const KEY_TAB: u16 = 15;
const KEY_LEFTBRACE: u16 = 26;
const KEY_RIGHTBRACE: u16 = 27;
const KEY_ENTER: u16 = 28;
const KEY_LEFTCTRL: u16 = 29;
const KEY_SEMICOLON: u16 = 39;
const KEY_APOSTROPHE: u16 = 40;
const KEY_GRAVE: u16 = 41;
const KEY_LEFTSHIFT: u16 = 42;
const KEY_BACKSLASH: u16 = 43;
const KEY_COMMA: u16 = 51;
const KEY_DOT: u16 = 52;
const KEY_SLASH: u16 = 53;
const KEY_RIGHTSHIFT: u16 = 54;
const KEY_LEFTALT: u16 = 56;
const KEY_SPACE: u16 = 57;
const KEY_CAPSLOCK: u16 = 58;
const KEY_NUMLOCK: u16 = 69;
const KEY_SCROLLLOCK: u16 = 70;
const KEY_F11: u16 = 87;
const KEY_F12: u16 = 88;
const KEY_RIGHTCTRL: u16 = 97;
const KEY_SYSRQ: u16 = 99;
const KEY_RIGHTALT: u16 = 100;
const KEY_HOME: u16 = 102;
const KEY_UP: u16 = 103;
const KEY_PAGEUP: u16 = 104;
const KEY_LEFT: u16 = 105;
const KEY_RIGHT: u16 = 106;
const KEY_END: u16 = 107;
const KEY_DOWN: u16 = 108;
const KEY_PAGEDOWN: u16 = 109;
const KEY_INSERT: u16 = 110;
const KEY_DELETE: u16 = 111;
const KEY_MUTE: u16 = 113;
const KEY_VOLUMEDOWN: u16 = 114;
const KEY_VOLUMEUP: u16 = 115;
const KEY_LEFTMETA: u16 = 125;
const KEY_RIGHTMETA: u16 = 126;
const KEY_MENU: u16 = 139;
const KEY_NEXTSONG: u16 = 163;
const KEY_PLAYPAUSE: u16 = 164;
const KEY_PREVIOUSSONG: u16 = 165;
const KEY_F13: u16 = 183;
const KEY_F14: u16 = 184;
const KEY_BRIGHTNESSDOWN: u16 = 224;
const KEY_BRIGHTNESSUP: u16 = 225;

const BTN_LEFT: u16 = 0x110;
const BTN_RIGHT: u16 = 0x111;
const BTN_MIDDLE: u16 = 0x112;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SocdConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_last")]
    pub mode: String,
    #[serde(default = "default_pairs")]
    pub pairs: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnobConfig {
    #[serde(default = "default_volume")]
    pub mode: String,
    #[serde(default = "default_default")]
    pub press: String,
    #[serde(default = "default_press_expr")]
    pub press_expr: String,
    #[serde(default = "default_up_expr")]
    pub up: String,
    #[serde(default = "default_down_expr")]
    pub down: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepeatConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_delay")]
    pub delay_ms: u64,
    #[serde(default = "default_rate")]
    pub rate_hz: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MouseConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_hold_key")]
    pub hold_key: String,
    #[serde(default = "default_speed")]
    pub speed: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwapsConfig {
    #[serde(default = "default_none")]
    pub preset: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModTapConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_mt_trigger")]
    pub trigger_key: String,
    #[serde(default = "default_mt_tap")]
    pub tap_key: String,
    #[serde(default = "default_mt_hold")]
    pub hold_key: String,
    #[serde(default = "default_mt_thresh")]
    pub threshold_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeConfig {
    #[serde(default)]
    pub socd: SocdConfig,
    #[serde(default)]
    pub knob: KnobConfig,
    #[serde(default)]
    pub repeat: RepeatConfig,
    #[serde(default)]
    pub mouse: MouseConfig,
    #[serde(default)]
    pub swaps: SwapsConfig,
    #[serde(default)]
    pub mod_tap: ModTapConfig,
}

fn default_true() -> bool { true }
fn default_last() -> String { "last".into() }
fn default_pairs() -> String { "W,S;A,D;LEFT,RIGHT;UP,DOWN".into() }
fn default_volume() -> String { "volume".into() }
fn default_default() -> String { "default".into() }
fn default_press_expr() -> String { "CTRL+0".into() }
fn default_up_expr() -> String { "CTRL+TAB".into() }
fn default_down_expr() -> String { "CTRL+SHIFT+TAB".into() }
fn default_delay() -> u64 { 400 }
fn default_rate() -> u64 { 30 }
fn default_hold_key() -> String { "SCROLLLOCK".into() }
fn default_speed() -> i32 { 12 }
fn default_none() -> String { "none".into() }
fn default_mt_trigger() -> String { "CAPSLOCK".into() }
fn default_mt_tap() -> String { "ESC".into() }
fn default_mt_hold() -> String { "LEFTCTRL".into() }
fn default_mt_thresh() -> u64 { 200 }

impl Default for SocdConfig {
    fn default() -> Self {
        Self { enabled: true, mode: default_last(), pairs: default_pairs() }
    }
}
impl Default for KnobConfig {
    fn default() -> Self {
        Self {
            mode: default_volume(),
            press: default_default(),
            press_expr: default_press_expr(),
            up: default_up_expr(),
            down: default_down_expr(),
        }
    }
}
impl Default for RepeatConfig {
    fn default() -> Self {
        Self { enabled: false, delay_ms: 400, rate_hz: 30 }
    }
}
impl Default for MouseConfig {
    fn default() -> Self {
        Self { enabled: false, hold_key: default_hold_key(), speed: 12 }
    }
}
impl Default for SwapsConfig {
    fn default() -> Self {
        Self { preset: default_none() }
    }
}
impl Default for ModTapConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            trigger_key: default_mt_trigger(),
            tap_key: default_mt_tap(),
            hold_key: default_mt_hold(),
            threshold_ms: default_mt_thresh(),
        }
    }
}
impl Default for BridgeConfig {
    fn default() -> Self {
        Self {
            socd: SocdConfig::default(),
            knob: KnobConfig::default(),
            repeat: RepeatConfig::default(),
            mouse: MouseConfig::default(),
            swaps: SwapsConfig::default(),
            mod_tap: ModTapConfig::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeStatus {
    pub ok: bool,
    pub name: &'static str,
    pub version: u32,
    pub uptime_sec: u64,
    pub dry_run: bool,
    pub grabbed: Vec<String>,
    pub config: BridgeConfig,
    pub error: Option<String>,
}

pub struct BridgeState {
    inner: Arc<Mutex<BridgeInner>>,
}

struct BridgeInner {
    config: BridgeConfig,
    grabbed: Vec<String>,
    started: Instant,
    error: Option<String>,
    config_dirty: bool,
}

fn config_path() -> Option<PathBuf> {
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))?;
    Some(base.join("ronin-bridge").join("config.json"))
}

fn load_config() -> BridgeConfig {
    if let Some(path) = config_path() {
        if let Ok(raw) = fs::read_to_string(path) {
            if let Ok(mut cfg) = serde_json::from_str::<BridgeConfig>(&raw) {
                sanitize_config(&mut cfg);
                return cfg;
            }
        }
    }
    BridgeConfig::default()
}

fn save_config(cfg: &BridgeConfig) {
    if let Some(path) = config_path() {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string_pretty(cfg) {
            let _ = fs::write(path, json);
        }
    }
}

fn sanitize_config(cfg: &mut BridgeConfig) {
    cfg.socd.mode = match cfg.socd.mode.to_lowercase().as_str() {
        "neutral" | "snap" | "null" => "neutral".into(),
        "first" | "absolute" => "first".into(),
        _ => "last".into(),
    };
    cfg.knob.mode = match cfg.knob.mode.to_lowercase().as_str() {
        "scroll" | "hscroll" | "zoom" | "brightness" | "media" | "custom" => {
            cfg.knob.mode.to_lowercase()
        }
        _ => "volume".into(),
    };
    cfg.knob.press = match cfg.knob.press.to_lowercase().as_str() {
        "mute" | "playpause" | "middle" | "left" | "prtsc" | "none" | "chord" => {
            cfg.knob.press.to_lowercase()
        }
        "custom" => "chord".into(),
        _ => "default".into(),
    };
    cfg.repeat.delay_ms = cfg.repeat.delay_ms.clamp(150, 1000);
    cfg.repeat.rate_hz = cfg.repeat.rate_hz.clamp(5, 60);
    cfg.mouse.speed = cfg.mouse.speed.clamp(4, 30);
    if cfg.mouse.hold_key.trim().is_empty() {
        cfg.mouse.hold_key = "SCROLLLOCK".into();
    } else {
        cfg.mouse.hold_key = cfg.mouse.hold_key.trim().to_uppercase();
    }
    cfg.swaps.preset = match cfg.swaps.preset.to_lowercase().as_str() {
        "caps-ctrl" | "alt-win" | "ctrl-alt" => cfg.swaps.preset.to_lowercase(),
        _ => "none".into(),
    };
    cfg.mod_tap.threshold_ms = cfg.mod_tap.threshold_ms.clamp(100, 450);
    if cfg.mod_tap.trigger_key.trim().is_empty() { cfg.mod_tap.trigger_key = "CAPSLOCK".into(); }
    else { cfg.mod_tap.trigger_key = cfg.mod_tap.trigger_key.trim().to_uppercase(); }
    if cfg.mod_tap.tap_key.trim().is_empty() { cfg.mod_tap.tap_key = "ESC".into(); }
    else { cfg.mod_tap.tap_key = cfg.mod_tap.tap_key.trim().to_uppercase(); }
    if cfg.mod_tap.hold_key.trim().is_empty() { cfg.mod_tap.hold_key = "LEFTCTRL".into(); }
    else { cfg.mod_tap.hold_key = cfg.mod_tap.hold_key.trim().to_uppercase(); }
}

fn merge_config_json(cfg: &mut BridgeConfig, val: &serde_json::Value) {
    if let Some(s) = val.get("socd") {
        if let Some(v) = s.get("enabled").and_then(|x| x.as_bool()) { cfg.socd.enabled = v; }
        if let Some(v) = s.get("mode").and_then(|x| x.as_str()) { cfg.socd.mode = v.into(); }
        if let Some(v) = s.get("pairs").and_then(|x| x.as_str()) { cfg.socd.pairs = v.into(); }
    }
    if let Some(k) = val.get("knob") {
        if let Some(v) = k.get("mode").and_then(|x| x.as_str()) { cfg.knob.mode = v.into(); }
        if let Some(v) = k.get("press").and_then(|x| x.as_str()) { cfg.knob.press = v.into(); }
        if let Some(v) = k.get("pressExpr").and_then(|x| x.as_str()) { cfg.knob.press_expr = v.into(); }
        if let Some(v) = k.get("up").and_then(|x| x.as_str()) { cfg.knob.up = v.into(); }
        if let Some(v) = k.get("down").and_then(|x| x.as_str()) { cfg.knob.down = v.into(); }
    }
    if let Some(r) = val.get("repeat") {
        if let Some(v) = r.get("enabled").and_then(|x| x.as_bool()) { cfg.repeat.enabled = v; }
        if let Some(v) = r.get("delayMs").and_then(|x| x.as_u64()) { cfg.repeat.delay_ms = v; }
        if let Some(v) = r.get("rateHz").and_then(|x| x.as_u64()) { cfg.repeat.rate_hz = v; }
    }
    if let Some(m) = val.get("mouse") {
        if let Some(v) = m.get("enabled").and_then(|x| x.as_bool()) { cfg.mouse.enabled = v; }
        if let Some(v) = m.get("holdKey").and_then(|x| x.as_str()) { cfg.mouse.hold_key = v.into(); }
        if let Some(v) = m.get("speed").and_then(|x| x.as_i64()) { cfg.mouse.speed = v as i32; }
    }
    if let Some(w) = val.get("swaps") {
        if let Some(v) = w.get("preset").and_then(|x| x.as_str()) { cfg.swaps.preset = v.into(); }
    }
    if let Some(mt) = val.get("modTap") {
        if let Some(v) = mt.get("enabled").and_then(|x| x.as_bool()) { cfg.mod_tap.enabled = v; }
        if let Some(v) = mt.get("triggerKey").and_then(|x| x.as_str()) { cfg.mod_tap.trigger_key = v.into(); }
        if let Some(v) = mt.get("tapKey").and_then(|x| x.as_str()) { cfg.mod_tap.tap_key = v.into(); }
        if let Some(v) = mt.get("holdKey").and_then(|x| x.as_str()) { cfg.mod_tap.hold_key = v.into(); }
        if let Some(v) = mt.get("thresholdMs").and_then(|x| x.as_u64()) { cfg.mod_tap.threshold_ms = v; }
    }
    sanitize_config(cfg);
}

fn key_name_to_code(name: &str) -> Option<u16> {
    let k = name.trim().to_uppercase();
    let k = k.strip_prefix("KEY_").unwrap_or(&k);
    match k {
        "ESC" | "ESCAPE" => Some(KEY_ESC),
        "1" => Some(KEY_1), "2" => Some(3), "3" => Some(4), "4" => Some(5), "5" => Some(6),
        "6" => Some(7), "7" => Some(8), "8" => Some(9), "9" => Some(10), "0" => Some(KEY_0),
        "MINUS" => Some(KEY_MINUS), "EQUAL" => Some(KEY_EQUAL), "BACKSPACE" => Some(KEY_BACKSPACE),
        "TAB" => Some(KEY_TAB),
        "Q" => Some(16), "W" => Some(17), "E" => Some(18), "R" => Some(19), "T" => Some(20),
        "Y" => Some(21), "U" => Some(22), "I" => Some(23), "O" => Some(24), "P" => Some(25),
        "LEFTBRACE" => Some(KEY_LEFTBRACE), "RIGHTBRACE" => Some(KEY_RIGHTBRACE), "ENTER" => Some(KEY_ENTER),
        "CTRL" | "LCTRL" | "LEFTCTRL" => Some(KEY_LEFTCTRL),
        "RCTRL" | "RIGHTCTRL" => Some(KEY_RIGHTCTRL),
        "A" => Some(30), "S" => Some(31), "D" => Some(32), "F" => Some(33), "G" => Some(34),
        "H" => Some(35), "J" => Some(36), "K" => Some(37), "L" => Some(38),
        "SEMICOLON" => Some(KEY_SEMICOLON), "APOSTROPHE" => Some(KEY_APOSTROPHE), "GRAVE" => Some(KEY_GRAVE),
        "SHIFT" | "LSHIFT" | "LEFTSHIFT" => Some(KEY_LEFTSHIFT),
        "RSHIFT" | "RIGHTSHIFT" => Some(KEY_RIGHTSHIFT),
        "BACKSLASH" => Some(KEY_BACKSLASH),
        "Z" => Some(44), "X" => Some(45), "C" => Some(46), "V" => Some(47), "B" => Some(48),
        "N" => Some(49), "M" => Some(50),
        "COMMA" => Some(KEY_COMMA), "DOT" => Some(KEY_DOT), "SLASH" => Some(KEY_SLASH),
        "ALT" | "LALT" | "LEFTALT" => Some(KEY_LEFTALT),
        "RALT" | "RIGHTALT" => Some(KEY_RIGHTALT),
        "SPACE" => Some(KEY_SPACE),
        "CAPSLOCK" | "CAPS" => Some(KEY_CAPSLOCK),
        "F1" => Some(59), "F2" => Some(60), "F3" => Some(61), "F4" => Some(62), "F5" => Some(63),
        "F6" => Some(64), "F7" => Some(65), "F8" => Some(66), "F9" => Some(67), "F10" => Some(68),
        "NUMLOCK" => Some(KEY_NUMLOCK), "SCROLLLOCK" => Some(KEY_SCROLLLOCK),
        "F11" => Some(KEY_F11), "F12" => Some(KEY_F12),
        "F13" => Some(KEY_F13), "F14" => Some(KEY_F14),
        "SYSRQ" | "PRTSC" | "PRINT" => Some(KEY_SYSRQ),
        "HOME" => Some(KEY_HOME), "UP" => Some(KEY_UP), "PAGEUP" | "PGUP" => Some(KEY_PAGEUP),
        "LEFT" => Some(KEY_LEFT), "RIGHT" => Some(KEY_RIGHT), "END" => Some(KEY_END),
        "DOWN" => Some(KEY_DOWN), "PAGEDOWN" | "PGDN" => Some(KEY_PAGEDOWN),
        "INSERT" | "INS" => Some(KEY_INSERT), "DELETE" | "DEL" => Some(KEY_DELETE),
        "WIN" | "SUPER" | "META" | "LWIN" | "LEFTMETA" => Some(KEY_LEFTMETA),
        "RWIN" | "RIGHTMETA" => Some(KEY_RIGHTMETA),
        "MENU" => Some(KEY_MENU),
        "MUTE" => Some(KEY_MUTE), "VOLUMEDOWN" => Some(KEY_VOLUMEDOWN), "VOLUMEUP" => Some(KEY_VOLUMEUP),
        "PLAYPAUSE" => Some(KEY_PLAYPAUSE), "NEXTSONG" => Some(KEY_NEXTSONG), "PREVIOUSSONG" => Some(KEY_PREVIOUSSONG),
        "BRIGHTNESSDOWN" => Some(KEY_BRIGHTNESSDOWN), "BRIGHTNESSUP" => Some(KEY_BRIGHTNESSUP),
        _ => None,
    }
}

fn parse_key_expr(expr: &str) -> Vec<u16> {
    expr.split('+')
        .filter_map(|part| key_name_to_code(part))
        .collect()
}

fn parse_pairs(s: &str) -> Vec<(u16, u16)> {
    let mut out = Vec::new();
    for seg in s.split(';') {
        let parts: Vec<&str> = seg.split(',').map(|x| x.trim()).filter(|x| !x.is_empty()).collect();
        if parts.len() == 2 {
            if let (Some(a), Some(b)) = (key_name_to_code(parts[0]), key_name_to_code(parts[1])) {
                if a != b {
                    out.push((a, b));
                }
            }
        }
    }
    out
}

struct SocdCleaner {
    mode: String,
    opposites: HashMap<u16, u16>,
    physical: HashSet<u16>,
    active: HashSet<u16>,
}

impl SocdCleaner {
    fn new(pairs_str: &str, mode: &str) -> Self {
        let mut opposites = HashMap::new();
        for (a, b) in parse_pairs(pairs_str) {
            opposites.insert(a, b);
            opposites.insert(b, a);
        }
        Self {
            mode: mode.into(),
            opposites,
            physical: HashSet::new(),
            active: HashSet::new(),
        }
    }

    fn feed(&mut self, code: u16, value: i32) -> Vec<(u16, i32)> {
        let Some(&opp) = self.opposites.get(&code) else {
            return vec![(code, value)];
        };
        if value == 2 {
            return if self.active.contains(&code) {
                vec![(code, 2)]
            } else {
                vec![]
            };
        }
        let mut out = Vec::new();
        if value == 1 {
            self.physical.insert(code);
            if self.physical.contains(&opp) {
                match self.mode.as_str() {
                    "neutral" => {
                        if self.active.remove(&opp) {
                            out.push((opp, 0));
                        }
                    }
                    "first" => {}
                    _ => {
                        if self.active.remove(&opp) {
                            out.push((opp, 0));
                        }
                        self.active.insert(code);
                        out.push((code, 1));
                    }
                }
            } else {
                self.active.insert(code);
                out.push((code, 1));
            }
        } else if value == 0 {
            self.physical.remove(&code);
            if self.active.remove(&code) {
                out.push((code, 0));
            }
            if self.physical.contains(&opp) && !self.active.contains(&opp) {
                self.active.insert(opp);
                out.push((opp, 1));
            }
        }
        out
    }

    fn release_all(&mut self) -> Vec<(u16, i32)> {
        let out = self.active.iter().map(|&c| (c, 0)).collect();
        self.active.clear();
        self.physical.clear();
        out
    }
}

fn swap_code(code: u16, preset: &str) -> u16 {
    match preset {
        "caps-ctrl" => match code {
            KEY_CAPSLOCK => KEY_LEFTCTRL,
            KEY_LEFTCTRL => KEY_CAPSLOCK,
            _ => code,
        },
        "alt-win" => match code {
            KEY_LEFTALT => KEY_LEFTMETA,
            KEY_LEFTMETA => KEY_LEFTALT,
            _ => code,
        },
        "ctrl-alt" => match code {
            KEY_LEFTCTRL => KEY_LEFTALT,
            KEY_LEFTALT => KEY_LEFTCTRL,
            _ => code,
        },
        _ => code,
    }
}

fn create_virtual_device() -> Result<VirtualDevice, String> {
    let mut keys = AttributeSet::<Key>::new();
    for code in 1..=248u16 {
        keys.insert(Key::new(code));
    }
    keys.insert(Key::BTN_LEFT);
    keys.insert(Key::BTN_RIGHT);
    keys.insert(Key::BTN_MIDDLE);

    let mut rels = AttributeSet::<RelativeAxisType>::new();
    rels.insert(RelativeAxisType::REL_X);
    rels.insert(RelativeAxisType::REL_Y);
    rels.insert(RelativeAxisType::REL_WHEEL);
    rels.insert(RelativeAxisType::REL_HWHEEL);

    VirtualDeviceBuilder::new()
        .map_err(|e| format!("uinput open failed (check /dev/uinput permissions): {e}"))?
        .name(VIRTUAL_NAME)
        .with_keys(&keys)
        .map_err(|e| format!("uinput keys failed: {e}"))?
        .with_relative_axes(&rels)
        .map_err(|e| format!("uinput rel axes failed: {e}"))?
        .build()
        .map_err(|e| format!("uinput build failed: {e}"))
}

fn is_ronin_evdev(dev: &Device) -> bool {
    let name = dev.name().unwrap_or("");
    if name.contains("Ronin Bridge") || name.contains("Ronin Virtual") {
        return false;
    }
    let id = dev.input_id();
    if id.vendor() == RONIN_VID && RONIN_PIDS.contains(&id.product()) {
        return true;
    }
    let lower = name.to_lowercase();
    lower.contains("evofox") || lower.contains("ronin")
}

fn emit_key(vdev: &mut VirtualDevice, code: u16, value: i32) {
    let ev = InputEvent::new(EventType::KEY, code, value);
    let _ = vdev.emit(&[ev]);
}

fn emit_rel(vdev: &mut VirtualDevice, axis: RelativeAxisType, value: i32) {
    let ev = InputEvent::new(EventType::RELATIVE, axis.0, value);
    let _ = vdev.emit(&[ev]);
}

fn tap_chord(vdev: &mut VirtualDevice, codes: &[u16]) {
    if codes.is_empty() {
        return;
    }
    for &c in codes {
        emit_key(vdev, c, 1);
    }
    for &c in codes.iter().rev() {
        emit_key(vdev, c, 0);
    }
}

fn handle_knob_event(vdev: &mut VirtualDevice, cfg: &KnobConfig, code: u16, value: i32, last_detent: &mut HashMap<u16, Instant>) -> bool {
    if code == KEY_VOLUMEUP || code == KEY_VOLUMEDOWN {
        if value == 0 {
            return cfg.mode != "volume";
        }
        if value != 1 {
            return cfg.mode != "volume";
        }
        let now = Instant::now();
        if let Some(prev) = last_detent.get(&code) {
            if now.duration_since(*prev) < Duration::from_millis(40) {
                return true;
            }
        }
        last_detent.insert(code, now);
        let up = code == KEY_VOLUMEUP;
        match cfg.mode.as_str() {
            "volume" => return false,
            "scroll" => emit_rel(vdev, RelativeAxisType::REL_WHEEL, if up { 1 } else { -1 }),
            "hscroll" => emit_rel(vdev, RelativeAxisType::REL_HWHEEL, if up { 1 } else { -1 }),
            "zoom" => {
                emit_key(vdev, KEY_LEFTCTRL, 1);
                emit_rel(vdev, RelativeAxisType::REL_WHEEL, if up { 1 } else { -1 });
                emit_key(vdev, KEY_LEFTCTRL, 0);
            }
            "brightness" => {
                let k = if up { KEY_BRIGHTNESSUP } else { KEY_BRIGHTNESSDOWN };
                emit_key(vdev, k, 1);
                emit_key(vdev, k, 0);
            }
            "media" => {
                let k = if up { KEY_NEXTSONG } else { KEY_PREVIOUSSONG };
                emit_key(vdev, k, 1);
                emit_key(vdev, k, 0);
            }
            "custom" => {
                let expr = if up { &cfg.up } else { &cfg.down };
                let chord = parse_key_expr(expr);
                tap_chord(vdev, &chord);
            }
            _ => return false,
        }
        return true;
    }

    if code == KEY_MUTE {
        if value == 2 {
            return cfg.press != "default";
        }
        match cfg.press.as_str() {
            "default" => return false,
            "none" => return true,
            "mute" => emit_key(vdev, KEY_MUTE, value),
            "playpause" => emit_key(vdev, KEY_PLAYPAUSE, value),
            "middle" => emit_key(vdev, BTN_MIDDLE, value),
            "left" => emit_key(vdev, BTN_LEFT, value),
            "prtsc" => emit_key(vdev, KEY_SYSRQ, value),
            "chord" => {
                let chord = parse_key_expr(&cfg.press_expr);
                if value == 1 {
                    for &c in &chord { emit_key(vdev, c, 1); }
                } else {
                    for &c in chord.iter().rev() { emit_key(vdev, c, 0); }
                }
            }
            _ => return false,
        }
        return true;
    }

    false
}

fn spawn_http_server(inner: Arc<Mutex<BridgeInner>>) {
    let listener = match TcpListener::bind(("127.0.0.1", HTTP_PORT)) {
        Ok(l) => l,
        Err(_) => return, // external bridge already owns :8766
    };
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let inner = Arc::clone(&inner);
            thread::spawn(move || handle_http(stream, &inner));
        }
    });
}

fn handle_http(mut stream: TcpStream, inner: &Arc<Mutex<BridgeInner>>) {
    let mut buf = [0u8; 8192];
    let n = match stream.read(&mut buf) {
        Ok(n) if n > 0 => n,
        _ => return,
    };
    let req = String::from_utf8_lossy(&buf[..n]);
    let first_line = req.lines().next().unwrap_or("");
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("/");

    if method == "OPTIONS" {
        let resp = "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nConnection: close\r\n\r\n";
        let _ = stream.write_all(resp.as_bytes());
        return;
    }

    let (status_line, body) = if method == "GET" && path == "/status" {
        let guard = inner.lock().unwrap();
        let st = BridgeStatus {
            ok: guard.error.is_none(),
            name: "ronin-bridge",
            version: 2,
            uptime_sec: guard.started.elapsed().as_secs(),
            dry_run: false,
            grabbed: guard.grabbed.clone(),
            config: guard.config.clone(),
            error: guard.error.clone(),
        };
        ("200 OK", serde_json::to_string(&st).unwrap_or_else(|_| "{}".into()))
    } else if method == "POST" && path == "/config" {
        let body_str = req.split("\r\n\r\n").nth(1).unwrap_or("");
        match serde_json::from_str::<serde_json::Value>(body_str) {
            Ok(val) => {
                let mut guard = inner.lock().unwrap();
                merge_config_json(&mut guard.config, &val);
                guard.config_dirty = true;
                save_config(&guard.config);
                let res = serde_json::json!({ "ok": true, "config": guard.config });
                ("200 OK", res.to_string())
            }
            Err(_) => ("400 Bad Request", r#"{"ok":false,"error":"invalid json"}"#.into()),
        }
    } else {
        ("404 Not Found", r#"{"ok":false,"error":"not found"}"#.into())
    };

    let resp = format!(
        "HTTP/1.1 {status_line}\r\nContent-Type: application/json\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
}

impl BridgeState {
    pub fn start() -> Self {
        let cfg = load_config();
        let inner = Arc::new(Mutex::new(BridgeInner {
            config: cfg,
            grabbed: Vec::new(),
            started: Instant::now(),
            error: None,
            config_dirty: false,
        }));

        // Avoid double-grabbing if external python bridge is already listening on :8766
        let external_running = TcpStream::connect(("127.0.0.1", HTTP_PORT)).is_ok();
        if !external_running {
            spawn_http_server(Arc::clone(&inner));
            let inner_bg = Arc::clone(&inner);
            thread::spawn(move || run_bridge_loop(inner_bg));
        }

        Self { inner }
    }
}

fn run_bridge_loop(inner: Arc<Mutex<BridgeInner>>) {
    let mut vdev = match create_virtual_device() {
        Ok(v) => v,
        Err(e) => {
            if let Ok(mut g) = inner.lock() {
                g.error = Some(e);
            }
            return;
        }
    };

    enum Msg {
        Event(InputEvent),
        Disconnected(String),
    }

    let (tx, rx) = mpsc::channel::<Msg>();
    let active_paths: Arc<Mutex<HashSet<String>>> = Arc::new(Mutex::new(HashSet::new()));
    let stop_flag = Arc::new(AtomicBool::new(false));

    // Device scanner thread (handles initial attach + Fn+1..5 USB re-enumeration)
    {
        let tx_scan = tx.clone();
        let active_scan = Arc::clone(&active_paths);
        let inner_scan = Arc::clone(&inner);
        let stop_scan = Arc::clone(&stop_flag);
        thread::spawn(move || {
            while !stop_scan.load(Ordering::Relaxed) {
                for (path, mut dev) in evdev::enumerate() {
                    if !is_ronin_evdev(&dev) {
                        continue;
                    }
                    let path_str = path.to_string_lossy().to_string();
                    {
                        let paths = active_scan.lock().unwrap();
                        if paths.contains(&path_str) {
                            continue;
                        }
                    }
                    if dev.grab().is_err() {
                        continue;
                    }
                    {
                        let mut paths = active_scan.lock().unwrap();
                        paths.insert(path_str.clone());
                        if let Ok(mut g) = inner_scan.lock() {
                            g.grabbed = paths.iter().cloned().collect();
                            g.grabbed.sort();
                        }
                    }
                    let tx_dev = tx_scan.clone();
                    let p_clone = path_str.clone();
                    thread::spawn(move || {
                        loop {
                            let mut channel_closed = false;
                            match dev.fetch_events() {
                                Ok(iter) => {
                                    for ev in iter {
                                        if tx_dev.send(Msg::Event(ev)).is_err() {
                                            channel_closed = true;
                                            break;
                                        }
                                    }
                                }
                                Err(_) => {
                                    let _ = tx_dev.send(Msg::Disconnected(p_clone));
                                    return;
                                }
                            }
                            if channel_closed {
                                let _ = dev.ungrab();
                                return;
                            }
                        }
                    });
                }
                thread::sleep(Duration::from_millis(1200));
            }
        });
    }

    let mut cfg = inner.lock().unwrap().config.clone();
    let mut cleaner = SocdCleaner::new(&cfg.socd.pairs, &cfg.socd.mode);
    let mut last_detent: HashMap<u16, Instant> = HashMap::new();
    let mut mouse_hold_down = false;
    let mut mouse_held_dirs: HashSet<u16> = HashSet::new();
    let mut repeat_held: HashMap<u16, (Instant, Instant)> = HashMap::new(); // code -> (down_at, last_repeat)
    let mut mod_tap_down: Option<Instant> = None;
    let mut mod_tap_held_emitted = false;

    loop {
        let tick_ms = if cfg.repeat.enabled || (cfg.mouse.enabled && mouse_hold_down) || mod_tap_down.is_some() {
            20
        } else {
            200
        };
        match rx.recv_timeout(Duration::from_millis(tick_ms)) {
            Ok(Msg::Disconnected(path_str)) => {
                let mut paths = active_paths.lock().unwrap();
                paths.remove(&path_str);
                if let Ok(mut g) = inner.lock() {
                    g.grabbed = paths.iter().cloned().collect();
                    g.grabbed.sort();
                }
            }
            Ok(Msg::Event(ev)) => {
                if ev.event_type() == EventType::KEY {
                    let raw_code = ev.code();
                    let val = ev.value();
                    let code = swap_code(raw_code, &cfg.swaps.preset);

                    // Mod-Tap (tap for one key, hold for modifier)
                    if cfg.mod_tap.enabled {
                        let mt_trig = key_name_to_code(&cfg.mod_tap.trigger_key).unwrap_or(KEY_CAPSLOCK);
                        let mt_tap = key_name_to_code(&cfg.mod_tap.tap_key).unwrap_or(KEY_ESC);
                        let mt_hold = key_name_to_code(&cfg.mod_tap.hold_key).unwrap_or(KEY_LEFTCTRL);
                        if raw_code == mt_trig {
                            if val == 1 {
                                mod_tap_down = Some(Instant::now());
                                mod_tap_held_emitted = false;
                            } else if val == 0 {
                                if mod_tap_held_emitted {
                                    emit_key(&mut vdev, mt_hold, 0);
                                } else if mod_tap_down.is_some() {
                                    emit_key(&mut vdev, mt_tap, 1);
                                    emit_key(&mut vdev, mt_tap, 0);
                                }
                                mod_tap_down = None;
                                mod_tap_held_emitted = false;
                            }
                            continue;
                        } else if val == 1 && mod_tap_down.is_some() && !mod_tap_held_emitted {
                            emit_key(&mut vdev, mt_hold, 1);
                            mod_tap_held_emitted = true;
                        }
                    }

                    // Mouse layer
                    let hold_code = key_name_to_code(&cfg.mouse.hold_key).unwrap_or(KEY_SCROLLLOCK);
                    if cfg.mouse.enabled && code == hold_code {
                        if val == 1 {
                            mouse_hold_down = true;
                        } else if val == 0 {
                            mouse_hold_down = false;
                            mouse_held_dirs.clear();
                        }
                        continue;
                    }
                    if cfg.mouse.enabled && mouse_hold_down {
                        let mapped = match code {
                            17 | KEY_UP | 31 | KEY_DOWN | 30 | KEY_LEFT | 32 | KEY_RIGHT => {
                                if val == 1 { mouse_held_dirs.insert(code); }
                                else if val == 0 { mouse_held_dirs.remove(&code); }
                                true
                            }
                            KEY_SPACE | 16 => {
                                if val != 2 { emit_key(&mut vdev, BTN_LEFT, val); }
                                true
                            }
                            18 => {
                                if val != 2 { emit_key(&mut vdev, BTN_RIGHT, val); }
                                true
                            }
                            _ => false,
                        };
                        if mapped {
                            continue;
                        }
                    }

                    // Knob (volume wheel / press)
                    if handle_knob_event(&mut vdev, &cfg.knob, code, val, &mut last_detent) {
                        continue;
                    }

                    // Custom repeat suppression
                    if cfg.repeat.enabled && val == 2 {
                        continue;
                    }

                    // SOCD or passthrough
                    let emitted = if cfg.socd.enabled {
                        cleaner.feed(code, val)
                    } else {
                        vec![(code, val)]
                    };

                    let now = Instant::now();
                    for (ec, ev_val) in emitted {
                        emit_key(&mut vdev, ec, ev_val);
                        if cfg.repeat.enabled {
                            if ev_val == 1 {
                                repeat_held.insert(ec, (now, now));
                            } else if ev_val == 0 {
                                repeat_held.remove(&ec);
                            }
                        }
                    }
                } else if ev.event_type() == EventType::RELATIVE || ev.event_type() == EventType::MISC {
                    let _ = vdev.emit(&[ev]);
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }

        // Check live config updates
        {
            let mut g = inner.lock().unwrap();
            if g.config_dirty {
                let old_pairs = cfg.socd.pairs.clone();
                cfg = g.config.clone();
                g.config_dirty = false;
                if old_pairs != cfg.socd.pairs {
                    for (c, v) in cleaner.release_all() {
                        emit_key(&mut vdev, c, v);
                    }
                    cleaner = SocdCleaner::new(&cfg.socd.pairs, &cfg.socd.mode);
                } else {
                    cleaner.mode = cfg.socd.mode.clone();
                }
                if !cfg.repeat.enabled {
                    repeat_held.clear();
                }
                if !cfg.mouse.enabled {
                    mouse_hold_down = false;
                    mouse_held_dirs.clear();
                }
            }
        }

        // Mod-Tap hold threshold tick
        if cfg.mod_tap.enabled && !mod_tap_held_emitted {
            if let Some(down_at) = mod_tap_down {
                if down_at.elapsed() >= Duration::from_millis(cfg.mod_tap.threshold_ms) {
                    let mt_hold = key_name_to_code(&cfg.mod_tap.hold_key).unwrap_or(KEY_LEFTCTRL);
                    emit_key(&mut vdev, mt_hold, 1);
                    mod_tap_held_emitted = true;
                }
            }
        }

        // Mouse layer movement tick
        if cfg.mouse.enabled && mouse_hold_down && !mouse_held_dirs.is_empty() {
            let mut dx = 0i32;
            let mut dy = 0i32;
            if mouse_held_dirs.contains(&17) || mouse_held_dirs.contains(&KEY_UP) { dy -= cfg.mouse.speed; }
            if mouse_held_dirs.contains(&31) || mouse_held_dirs.contains(&KEY_DOWN) { dy += cfg.mouse.speed; }
            if mouse_held_dirs.contains(&30) || mouse_held_dirs.contains(&KEY_LEFT) { dx -= cfg.mouse.speed; }
            if mouse_held_dirs.contains(&32) || mouse_held_dirs.contains(&KEY_RIGHT) { dx += cfg.mouse.speed; }
            if dx != 0 { emit_rel(&mut vdev, RelativeAxisType::REL_X, dx); }
            if dy != 0 { emit_rel(&mut vdev, RelativeAxisType::REL_Y, dy); }
        }

        // Custom repeat tick
        if cfg.repeat.enabled && !repeat_held.is_empty() {
            let now = Instant::now();
            let delay = Duration::from_millis(cfg.repeat.delay_ms);
            let period = Duration::from_millis(1000 / cfg.repeat.rate_hz.max(1));
            for (&code, (down_at, last_rep)) in repeat_held.iter_mut() {
                if now.duration_since(*down_at) >= delay && now.duration_since(*last_rep) >= period {
                    emit_key(&mut vdev, code, 2);
                    *last_rep = now;
                }
            }
        }
    }
}

impl BridgeState {
    pub fn apply_patch(&self, patch: &serde_json::Value) {
        if let Ok(mut g) = self.inner.lock() {
            merge_config_json(&mut g.config, patch);
            g.config_dirty = true;
            save_config(&g.config);
        }
    }
}

#[tauri::command]
pub fn bridge_status(state: tauri::State<'_, BridgeState>) -> BridgeStatus {
    let g = state.inner.lock().unwrap();
    BridgeStatus {
        ok: g.error.is_none(),
        name: "ronin-bridge",
        version: 2,
        uptime_sec: g.started.elapsed().as_secs(),
        dry_run: false,
        grabbed: g.grabbed.clone(),
        config: g.config.clone(),
        error: g.error.clone(),
    }
}

#[tauri::command]
pub fn bridge_set_config(
    state: tauri::State<'_, BridgeState>,
    patch: serde_json::Value,
) -> Result<BridgeConfig, String> {
    let mut g = state.inner.lock().map_err(|_| "Bridge mutex poisoned".to_string())?;
    merge_config_json(&mut g.config, &patch);
    g.config_dirty = true;
    save_config(&g.config);
    Ok(g.config.clone())
}
