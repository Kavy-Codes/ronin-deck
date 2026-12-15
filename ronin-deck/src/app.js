import { 
  DEVICE_CONFIG, 
  COLOR_PALETTE, 
  BACKLIGHT_MODES, 
  BOXLIGHT_MODES, 
  SLEEP_LEVELS, 
  RESPONSE_LEVELS, 
  GRADIENT_PALETTE,
  FN_LAYER_MODES,
  FN_LAYER_RESERVED_CODES,
  KEYBOARD_LAYOUT, 
  AVAILABLE_REMAP_KEYS,
  KEYBOARD_SHORTCUTS
} from './config.js';

import { EvoFoxRoninHID } from './protocol.js';
import { KeyboardLightingVisualizer } from './lighting_visualizer.js';
import { icon, spot, MODE_ICON } from './icons.js';
import { createToaster } from './toast.js';
import { initDialogs, initIcons, initClickables, delayedFlag, registerUndo, initUndoShortcut } from './ui.js';
import { spinner, busyButton, busySection, hideSplash } from './feedback.js';
import { enhanceAllSelects } from './select.js';

// Safety net: never leave the first-load splash up if start-up throws.
setTimeout(hideSplash, 5000);

// ==========================================================================
// Application State
// ==========================================================================
const state = {
  driver: null,
  visualizerBacklight: null,
  visualizerDashboard: null,
  visualizerConnect: null,
  systemEnv: null,
  liveSync: true,
  streamFx: true,
  reactiveBg: 'off',
  streamFps: 30,
  audioSource: 'mic',
  eqMode: 'center',
  eqSensitivity: 1,
  socdReminder: false,
  socdMode: 'last',
  knobMode: 'volume',
  knobPress: 'default',
  knobPressExpr: 'CTRL+0',
  knobUp: 'CTRL+TAB',
  knobDown: 'CTRL+SHIFT+TAB',
  socdPairs: 'W,S;A,D;LEFT,RIGHT;UP,DOWN',
  special: { socdEnabled: true, audioEnabled: true, repeatEnabled: false, repeatDelay: 400, repeatRate: 30, mouseEnabled: false, mouseKey: 'SCROLLLOCK', mouseSpeed: 12, swapPreset: 'none', modTapEnabled: false, modTapTrigger: 'CAPSLOCK', modTapTap: 'ESC', modTapHold: 'LEFTCTRL', modTapThresh: 200 },
  eqColor: 'rainbow',
  eqBeat: 0.35,
  activeTab: 'tab-dashboard',
  autoDemoActive: false,
  verifiedHwLightMode: 1, // Hardware committed mode tracker
  backlight: {
    mode: 1,
    brightness: 5,
    speed: 3,
    direction: 255,
    colorIndex: 7,
    customColor: '#6d9bff'
  },
  boxlight: {
    mode: 1,
    brightness: 5,
    speed: 3
  },
  settings: {
    lockWin: 0, keyWasd: 0, sixKeyNoConflict: 255,
    reportRate: 0, hitRate: 0, hitDelay: 0
  },
  remap: {
    layer: 0,
    activeKey: null,
    overrides: {} // layer_idx -> { name, code }
  },
  customRgb: {
    brushColor: '#FF0000', // official default brush: red (keys start off = #000000)
    keyColors: {}, // keyIndex -> hexColor
    history: []    // Undo stack
  },
  profiles: {
    current: 'default',
    list: {
      default: { name: 'Default Profile' },
      gaming: { name: 'Gaming FPS' },
      night: { name: 'Nocturnal Coding' }
    }
  }
};

// ==========================================================================
// Session memory: the last settings you applied are kept in this browser
// (localStorage only, never sent anywhere) and restored on reload, so the
// controls match what the keyboard is already showing.
// ==========================================================================
const SESSION_KEY = 'evofox_last_session';

// Layout v1 (app builds before this fix) used wrong key indices from the Tab
// row down. v2 uses the official table. Saved per-key colours and remaps are
// keyed by index, so v1 data is moved to the new indices exactly once.
const LAYOUT_VERSION = 2;
const V1_TO_V2_INDEX = {"30":45,"31":46,"32":47,"33":48,"34":49,"35":50,"36":51,"37":52,"38":53,"39":54,"40":55,"41":56,"42":57,"45":58,"46":59,"47":60,"48":61,"49":62,"50":63,"51":64,"52":65,"53":66,"54":67,"55":68,"56":69,"57":70,"58":32,"59":41,"60":79,"61":80,"62":81,"63":82,"64":83,"65":84,"66":85,"67":86,"68":87,"69":88,"70":89,"71":90,"72":78,"73":91,"74":92,"75":93,"76":94,"77":95,"78":97,"80":100,"81":99};
const migrateIndex = (i) => (V1_TO_V2_INDEX[i] ?? Number(i));
function migrateKeyColors(colors = {}) {
  const out = {};
  for (const [i, c] of Object.entries(colors)) out[migrateIndex(i)] = c;
  return out;
}
function migrateRemaps(remaps = {}) {
  const out = {};
  for (const [k, v] of Object.entries(remaps)) {
    const [layer, i] = k.split('_');
    out[`${layer}_${migrateIndex(i)}`] = v;
  }
  return out;
}
function migrateProfile(p) {
  if (!p) return p;
  return { ...p, customRgb: migrateKeyColors(p.customRgb), remaps: migrateRemaps(p.remaps) };
}
let sessionTimer = null;

function saveSession() {
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(writeSession, 200);
}

function writeSession() {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      v: LAYOUT_VERSION,
      backlight: state.backlight,
      boxlight: state.boxlight,
      settings: state.settings,
      remaps: state.remap.overrides,
      customRgb: state.customRgb.keyColors,
      liveSync: state.liveSync,
      streamFx: state.streamFx,
      reactiveBg: state.reactiveBg,
      streamFps: state.streamFps,
      audioSource: state.audioSource,
      eqMode: state.eqMode,
      eqSensitivity: state.eqSensitivity,
      socdReminder: !!state.socdReminder,
      socdMode: state.socdMode,
      knobMode: state.knobMode,
      knobPress: state.knobPress,
      knobPressExpr: state.knobPressExpr,
      knobUp: state.knobUp,
      knobDown: state.knobDown,
      socdPairs: state.socdPairs,
      special: state.special,
      eqColor: state.eqColor,
      eqBeat: state.eqBeat,
      profile: state.profiles.current,
      verifiedHwLightMode: state.verifiedHwLightMode,
      lastPid: state.lastPid ?? null
    }));
  } catch (e) { /* storage blocked (private window): nothing to keep */ }
}

function restoreSession() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { saved = null; }
  if (!saved || (saved.v !== 1 && saved.v !== LAYOUT_VERSION)) return false;
  if (saved.v === 1) {
    saved.customRgb = migrateKeyColors(saved.customRgb);
    saved.remaps = migrateRemaps(saved.remaps);
  }
  const num = (v, lo, hi, d) => (Number.isInteger(v) && v >= lo && v <= hi ? v : d);
  const b = saved.backlight || {};
  state.backlight = {
    mode: BACKLIGHT_MODES.some(m => m.id === b.mode) ? b.mode : state.backlight.mode,
    brightness: num(b.brightness, 1, 5, state.backlight.brightness),
    speed: num(b.speed, 1, 5, state.backlight.speed),
    direction: num(b.direction, 0, 255, 255),
    colorIndex: num(b.colorIndex, 0, 8, state.backlight.colorIndex),
    customColor: /^#[0-9a-f]{6}$/i.test(b.customColor || '') ? b.customColor : state.backlight.customColor
  };
  if (state.backlight.direction === 0 && !saved._directionExplicit) state.backlight.direction = 255; // legacy saved default, not a deliberate choice
  const x = saved.boxlight || {};
  state.boxlight = {
    mode: num(x.mode, 1, BOXLIGHT_MODES.length, state.boxlight.mode),
    brightness: num(x.brightness, 1, 5, state.boxlight.brightness),
    speed: num(x.speed, 1, 5, state.boxlight.speed)
  };
  const st = saved.settings || {};
  state.settings = {
    lockWin: num(st.lockWin, 0, 1, state.settings.lockWin),
    keyWasd: num(st.keyWasd, 0, 1, state.settings.keyWasd),
    sixKeyNoConflict: num(st.sixKeyNoConflict, 0, 255, state.settings.sixKeyNoConflict),
    reportRate: num(st.reportRate, 0, 255, state.settings.reportRate),
    hitRate: num(st.hitRate, 0, 255, state.settings.hitRate),
    hitDelay: num(st.hitDelay, 0, 255, state.settings.hitDelay)
  };
  if (saved.remaps && typeof saved.remaps === 'object') state.remap.overrides = saved.remaps;
  if (saved.customRgb && typeof saved.customRgb === 'object') state.customRgb.keyColors = saved.customRgb;
  if (typeof saved.liveSync === 'boolean') state.liveSync = saved.liveSync;
  if (saved.reactiveBg === 'dim' || saved.reactiveBg === 'off') state.reactiveBg = saved.reactiveBg;
  if (Number.isInteger(saved.streamFps)) state.streamFps = Math.max(20, Math.min(60, saved.streamFps)); // migrate pre-slider defaults (12fps) up
  if (['mic', 'system', 'native', 'sim'].includes(saved.audioSource)) state.audioSource = saved.audioSource;
  if (['bottom', 'top', 'center', 'sides', 'wave'].includes(saved.eqMode)) state.eqMode = saved.eqMode;
  if (Number.isFinite(saved.eqSensitivity)) state.eqSensitivity = Math.max(0.25, Math.min(3, saved.eqSensitivity));
  if (typeof saved.socdReminder === 'boolean') state.socdReminder = saved.socdReminder;
  if (['last', 'neutral', 'first'].includes(saved.socdMode)) state.socdMode = saved.socdMode;
  if (['volume', 'scroll', 'hscroll', 'zoom', 'brightness', 'media', 'custom'].includes(saved.knobMode)) state.knobMode = saved.knobMode;
  if (['default', 'mute', 'playpause', 'middle', 'left', 'prtsc', 'none', 'chord'].includes(saved.knobPress)) state.knobPress = saved.knobPress;
  if (typeof saved.knobPressExpr === 'string') state.knobPressExpr = saved.knobPressExpr.slice(0, 48);
  if (typeof saved.knobUp === 'string') state.knobUp = saved.knobUp.slice(0, 48);
  if (typeof saved.knobDown === 'string') state.knobDown = saved.knobDown.slice(0, 48);
  if (typeof saved.socdPairs === 'string' && saved.socdPairs.trim()) state.socdPairs = saved.socdPairs.slice(0, 120);
  if (saved.special && typeof saved.special === 'object') {
    const sp = saved.special, cur = state.special;
    if (typeof sp.socdEnabled === 'boolean') cur.socdEnabled = sp.socdEnabled;
    if (typeof sp.audioEnabled === 'boolean') cur.audioEnabled = sp.audioEnabled;
    if (typeof sp.repeatEnabled === 'boolean') cur.repeatEnabled = sp.repeatEnabled;
    if (Number.isFinite(sp.repeatDelay)) cur.repeatDelay = Math.max(150, Math.min(1000, sp.repeatDelay));
    if (Number.isFinite(sp.repeatRate)) cur.repeatRate = Math.max(5, Math.min(60, sp.repeatRate));
    if (typeof sp.mouseEnabled === 'boolean') cur.mouseEnabled = sp.mouseEnabled;
    if (['SCROLLLOCK', 'F13', 'F14', 'MENU'].includes(sp.mouseKey)) cur.mouseKey = sp.mouseKey;
    if (Number.isFinite(sp.mouseSpeed)) cur.mouseSpeed = Math.max(4, Math.min(30, sp.mouseSpeed));
    if (['none', 'caps-ctrl', 'alt-win', 'ctrl-alt'].includes(sp.swapPreset)) cur.swapPreset = sp.swapPreset;
  }
  if (['rainbow', 'single', 'gradient'].includes(saved.eqColor)) state.eqColor = saved.eqColor;
  if (Number.isFinite(saved.eqBeat)) state.eqBeat = Math.max(0, Math.min(1, saved.eqBeat));
  if (typeof saved.streamFx === 'boolean') state.streamFx = saved.streamFx;
  if (typeof saved.profile === 'string') state.profiles.current = saved.profile;
  state.verifiedHwLightMode = Number.isInteger(saved.verifiedHwLightMode) ? saved.verifiedHwLightMode : state.backlight.mode;
  if (saved.lastPid === 0x5055) state.lastPid = saved.lastPid;
  return true;
}

let updateModeGuideRef = null;   // set by initControls

// Push the values in `state` back into every control (after restore or profile load).
function socdExpr(v) { return String(v || '').toUpperCase().replace(/[^A-Z0-9_+.\-]/g, ''); }
function buildSocdCommand() {
  const parts = ['python3 ~/ronin-software/native/ronin-bridge.py'];
  if (state.socdMode && state.socdMode !== 'last') parts.push('--mode', state.socdMode);
  if (state.socdPairs && state.socdPairs !== 'W,S;A,D;LEFT,RIGHT;UP,DOWN') parts.push('--pairs', `'${state.socdPairs.replace(/'/g, '')}'`);
  if (state.knobMode && state.knobMode !== 'volume') parts.push('--knob', state.knobMode);
  if (state.knobPress === 'chord') { const e = socdExpr(state.knobPressExpr); if (e) parts.push('--knob-press', e); }
  else if (state.knobPress && state.knobPress !== 'default') parts.push('--knob-press', state.knobPress);
  if (state.knobMode === 'custom') {
    const u = socdExpr(state.knobUp); if (u) parts.push('--knob-up', u);
    const d = socdExpr(state.knobDown); if (d) parts.push('--knob-down', d);
  }
  return parts.join(' ');
}
function refreshSocdPicker() {
  if (els.socdCommand) els.socdCommand.textContent = buildSocdCommand();
  const show = (el, on) => { if (el) el.hidden = !on; };
  show(els.fieldKnobPressExpr, state.knobPress === 'chord');
  show(els.fieldKnobUp, state.knobMode === 'custom');
  show(els.fieldKnobDown, state.knobMode === 'custom');
}

// ---- Ronin Bridge client (native/ronin-bridge.py): live status + config ----
const BRIDGE_HTTP = 'http://127.0.0.1:8766';
let bridgeOnline = false, bridgeTimer = null, bridgePostTimer = null;
function buildBridgeConfig() {
  const sp = state.special;
  return {
    socd: { enabled: sp.socdEnabled, mode: state.socdMode, pairs: state.socdPairs },
    knob: { mode: state.knobMode, press: state.knobPress, pressExpr: state.knobPressExpr, up: state.knobUp, down: state.knobDown },
    repeat: { enabled: sp.repeatEnabled, delayMs: sp.repeatDelay, rateHz: sp.repeatRate },
    mouse: { enabled: sp.mouseEnabled, holdKey: sp.mouseKey, speed: sp.mouseSpeed },
    swaps: { preset: sp.swapPreset },
    modTap: { enabled: !!sp.modTapEnabled, triggerKey: sp.modTapTrigger || 'CAPSLOCK', tapKey: sp.modTapTap || 'ESC', holdKey: sp.modTapHold || 'LEFTCTRL', thresholdMs: sp.modTapThresh || 200 }
  };
}
function syncSpecialControls() {
  const sp = state.special;
  if (els.swSpecialSocd) els.swSpecialSocd.checked = !!sp.socdEnabled;
  if (els.inputSpecialSocdPairs) els.inputSpecialSocdPairs.value = state.socdPairs || 'W,S;A,D;LEFT,RIGHT;UP,DOWN';
  if (els.swSpecialRepeat) els.swSpecialRepeat.checked = !!sp.repeatEnabled;
  if (els.rangeSpecialRepeatDelay) els.rangeSpecialRepeatDelay.value = String(sp.repeatDelay);
  if (els.valSpecialRepeatDelay) els.valSpecialRepeatDelay.textContent = `${sp.repeatDelay} ms`;
  if (els.rangeSpecialRepeatRate) els.rangeSpecialRepeatRate.value = String(sp.repeatRate);
  if (els.valSpecialRepeatRate) els.valSpecialRepeatRate.textContent = `${sp.repeatRate} /s`;
  if (els.swSpecialMouse) els.swSpecialMouse.checked = !!sp.mouseEnabled;
  if (els.selectSpecialMouseKey) els.selectSpecialMouseKey.value = sp.mouseKey;
  if (els.rangeSpecialMouseSpeed) els.rangeSpecialMouseSpeed.value = String(sp.mouseSpeed);
  if (els.valSpecialMouseSpeed) els.valSpecialMouseSpeed.textContent = String(sp.mouseSpeed);
  if (els.selectSpecialSwapPreset) els.selectSpecialSwapPreset.value = sp.swapPreset;
  const swMt = document.getElementById('swSpecialModTap');
  const selMtTrig = document.getElementById('selectModTapTrigger');
  const selMtTap = document.getElementById('selectModTapTap');
  const selMtHold = document.getElementById('selectModTapHold');
  const rngMt = document.getElementById('rangeModTapThresh');
  const valMt = document.getElementById('valModTapThresh');
  if (swMt) swMt.checked = !!sp.modTapEnabled;
  if (selMtTrig) selMtTrig.value = sp.modTapTrigger || 'CAPSLOCK';
  if (selMtTap) selMtTap.value = sp.modTapTap || 'ESC';
  if (selMtHold) selMtHold.value = sp.modTapHold || 'LEFTCTRL';
  if (rngMt) rngMt.value = String(sp.modTapThresh || 200);
  if (valMt) valMt.textContent = `${sp.modTapThresh || 200} ms`;
}
function applyBridgeConfigToState(cfg) {
  if (!cfg || typeof cfg !== 'object') return;
  const sp = state.special;
  if (cfg.socd) {
    if (typeof cfg.socd.enabled === 'boolean') sp.socdEnabled = cfg.socd.enabled;
    if (['last', 'neutral', 'first'].includes(cfg.socd.mode)) state.socdMode = cfg.socd.mode;
    if (typeof cfg.socd.pairs === 'string' && cfg.socd.pairs.trim()) state.socdPairs = cfg.socd.pairs;
  }
  if (cfg.knob) {
    if (['volume', 'scroll', 'hscroll', 'zoom', 'brightness', 'media', 'custom'].includes(cfg.knob.mode)) state.knobMode = cfg.knob.mode;
    if (cfg.knob.press === 'custom') state.knobPress = 'chord';
    else if (['default', 'mute', 'playpause', 'middle', 'left', 'prtsc', 'none', 'chord'].includes(cfg.knob.press)) state.knobPress = cfg.knob.press;
    if (typeof cfg.knob.pressExpr === 'string') state.knobPressExpr = cfg.knob.pressExpr;
    if (typeof cfg.knob.up === 'string') state.knobUp = cfg.knob.up;
    if (typeof cfg.knob.down === 'string') state.knobDown = cfg.knob.down;
  }
  if (cfg.repeat) {
    if (typeof cfg.repeat.enabled === 'boolean') sp.repeatEnabled = cfg.repeat.enabled;
    if (Number.isFinite(cfg.repeat.delayMs)) sp.repeatDelay = Math.max(150, Math.min(1000, cfg.repeat.delayMs));
    if (Number.isFinite(cfg.repeat.rateHz)) sp.repeatRate = Math.max(5, Math.min(60, cfg.repeat.rateHz));
  }
  if (cfg.mouse) {
    if (typeof cfg.mouse.enabled === 'boolean') sp.mouseEnabled = cfg.mouse.enabled;
    if (typeof cfg.mouse.holdKey === 'string') sp.mouseKey = cfg.mouse.holdKey.toUpperCase();
    if (Number.isFinite(cfg.mouse.speed)) sp.mouseSpeed = Math.max(4, Math.min(30, cfg.mouse.speed));
  }
  if (cfg.swaps && ['none', 'caps-ctrl', 'alt-win', 'ctrl-alt'].includes(cfg.swaps.preset)) sp.swapPreset = cfg.swaps.preset;
  if (cfg.modTap) {
    if (typeof cfg.modTap.enabled === 'boolean') sp.modTapEnabled = cfg.modTap.enabled;
    if (typeof cfg.modTap.triggerKey === 'string') sp.modTapTrigger = cfg.modTap.triggerKey;
    if (typeof cfg.modTap.tapKey === 'string') sp.modTapTap = cfg.modTap.tapKey;
    if (typeof cfg.modTap.holdKey === 'string') sp.modTapHold = cfg.modTap.holdKey;
    if (Number.isFinite(cfg.modTap.thresholdMs)) sp.modTapThresh = Math.max(100, Math.min(400, cfg.modTap.thresholdMs));
  }
  syncControlsFromState();
  saveSession();
  updateBridgeStageHighlights();
}
function fmtUptime(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(sec / 60), s = sec % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}
function updateBridgeStatus(st) {
  if (els.bridgeDot) els.bridgeDot.classList.toggle('live', !!st);
  if (els.bridgeStatusText) els.bridgeStatusText.textContent = st
    ? `Connected · v${st.version ?? '?'} · up ${fmtUptime(st.uptimeSec)}${st.dryRun ? ' · DRY RUN' : ''} · ${Array.isArray(st.grabbed) ? st.grabbed.length : 0} device(s)`
    : 'Bridge offline — start it with the command above';
}
const tauriInvoke = () => window.__TAURI__?.core?.invoke;
async function pollBridge(sync) {
  const invoke = tauriInvoke();
  if (invoke) {
    try {
      const st = await invoke('bridge_status');
      bridgeOnline = !!st?.ok;
      updateBridgeStatus(st);
      if (sync && st?.config) applyBridgeConfigToState(st.config);
      if (st?.error && els.bridgeStatusText) els.bridgeStatusText.textContent = st.error;
      return;
    } catch (_) {}
  }
  try {
    const r = await fetch(BRIDGE_HTTP + '/status', { signal: AbortSignal.timeout(1500) });
    if (!r.ok) throw new Error('status ' + r.status);
    const st = await r.json();
    bridgeOnline = true;
    updateBridgeStatus(st);
    if (sync && st.config) applyBridgeConfigToState(st.config);
  } catch (e) {
    bridgeOnline = false;
    updateBridgeStatus(null);
  }
}
async function postBridgeConfig() {
  const invoke = tauriInvoke();
  if (invoke) {
    try {
      await invoke('bridge_set_config', { patch: buildBridgeConfig() });
      bridgeOnline = true;
      if (els.bridgeApplyState) els.bridgeApplyState.textContent = 'Applied to native bridge ✓';
      return;
    } catch (_) {}
  }
  if (!bridgeOnline) return;
  try {
    const r = await fetch(BRIDGE_HTTP + '/config', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildBridgeConfig()), signal: AbortSignal.timeout(2500)
    });
    if (!r.ok) throw new Error('config ' + r.status);
    if (els.bridgeApplyState) els.bridgeApplyState.textContent = 'Applied to bridge ✓';
  } catch (e) {
    if (els.bridgeApplyState) els.bridgeApplyState.textContent = 'Bridge unreachable — saved here only.';
  }
}
function queueBridgePost() {
  if (els.bridgeApplyState) els.bridgeApplyState.textContent = bridgeOnline ? 'Applying…' : 'Saved here — bridge offline.';
  clearTimeout(bridgePostTimer);
  bridgePostTimer = setTimeout(postBridgeConfig, 450);
}

function syncControlsFromState() {
  const set = (el, v) => { if (el) el.value = String(v); };
  set(els.lightModeSelect, state.backlight.mode);
  updateModeGuideRef?.(state.backlight.mode);
  set(els.sliderBrightness, state.backlight.brightness);
  if (els.valBrightness) els.valBrightness.textContent = Math.round((state.backlight.brightness - 1) / 4 * 100) + '%';
  set(els.sliderSpeed, state.backlight.speed);
  if (els.valSpeed) els.valSpeed.textContent = Math.round((state.backlight.speed - 1) / 4 * 100) + '%';
  renderPalette();
  applyModeCapabilities(state.backlight.mode);

  set(els.boxlightModeSelect, state.boxlight.mode);
  const box = BOXLIGHT_MODES.find(m => m.id === state.boxlight.mode);
  if (els.boxlightModeDesc) els.boxlightModeDesc.textContent = box ? box.desc : '';
  if (els.pillEffectName) els.pillEffectName.textContent = box ? box.name : 'Custom';
  set(els.sliderBoxBrightness, state.boxlight.brightness);
  if (els.valBoxBrightness) els.valBoxBrightness.textContent = state.boxlight.brightness;
  if (els.pillBrightness) els.pillBrightness.textContent = `${state.boxlight.brightness} / 5`;
  set(els.sliderBoxSpeed, state.boxlight.speed);
  if (els.valBoxSpeed) els.valBoxSpeed.textContent = state.boxlight.speed;
  if (els.pillSpeed) els.pillSpeed.textContent = `${state.boxlight.speed} / 5`;

  set(els.checkLockWin, state.settings.lockWin ? 1 : 0);
  set(els.checkWasd, state.settings.keyWasd ? 1 : 0);
  set(els.selectSixKey, state.settings.sixKeyNoConflict);
  set(els.inputReportRate, state.settings.reportRate);
  set(els.inputHitRate, state.settings.hitRate);
  set(els.inputHitDelay, state.settings.hitDelay);
  if (els.checkLiveSync) els.checkLiveSync.checked = state.liveSync;
  if (els.checkStreamFx) els.checkStreamFx.checked = state.streamFx !== false;
  document.querySelectorAll('.reactive-bg-btn').forEach(b => b.classList.toggle('on', b.dataset.bg === state.reactiveBg));
  if (els.streamFpsRange) els.streamFpsRange.value = String(state.streamFps || 12);
  if (els.streamFpsVal) els.streamFpsVal.textContent = `${state.streamFps || 30} fps`;
  document.querySelectorAll('.audio-source-btn').forEach(b => b.classList.toggle('on', b.dataset.src === state.audioSource));
  document.querySelectorAll('.eq-mode-btn').forEach(b => b.classList.toggle('on', b.dataset.eq === state.eqMode));
  if (els.eqSensRange) els.eqSensRange.value = String(Math.round((state.eqSensitivity || 1) * 100));
  if (els.eqSensVal) els.eqSensVal.textContent = `${Math.round((state.eqSensitivity || 1) * 100)}%`;
  if (els.lightCustomColor) els.lightCustomColor.value = state.backlight.customColor || '#6d9bff';
  if (els.lightCustomHex) els.lightCustomHex.value = (state.backlight.customColor || '#6d9bff').toUpperCase();
  if (els.selectDirection) els.selectDirection.value = String(state.backlight.direction ?? 255);
  document.querySelectorAll('.eq-color-btn').forEach(b => b.classList.toggle('on', b.dataset.eqcolor === state.eqColor));
  if (els.eqBeatRange) els.eqBeatRange.value = String(Math.round((state.eqBeat ?? 0.35) * 100));
  if (els.eqBeatVal) els.eqBeatVal.textContent = `${Math.round((state.eqBeat ?? 0.35) * 100)}%`;
  if (els.checkSocdReminder) els.checkSocdReminder.checked = !!state.socdReminder;
  if (els.socdChip) els.socdChip.hidden = !state.socdReminder;
  set(els.selectSocdMode, state.socdMode || 'last');
  set(els.selectKnobMode, state.knobMode || 'volume');
  set(els.selectKnobPress, state.knobPress || 'default');
  if (els.inputKnobPressExpr) els.inputKnobPressExpr.value = state.knobPressExpr || 'CTRL+0';
  if (els.inputKnobUp) els.inputKnobUp.value = state.knobUp || 'CTRL+TAB';
  if (els.inputKnobDown) els.inputKnobDown.value = state.knobDown || 'CTRL+SHIFT+TAB';
  refreshSocdPicker();
  syncSpecialControls();
  if (els.selectProfileList && state.profiles.list[state.profiles.current]) els.selectProfileList.value = state.profiles.current;
  updateLightingStateBar();
  paintRanges();
  updateLiveSyncHint();
}

// ==========================================================================
// UI Elements Mapping
// ==========================================================================
const els = {
  // Navigation & Shell
  sidebarNav: document.getElementById('sidebarNav'),
  viewHeading: document.getElementById('viewHeading'),
  viewSubheading: document.getElementById('viewSubheading'),
  navButtons: document.querySelectorAll('.nav-item'),
  tabPanes: document.querySelectorAll('.tab-pane'),
  toastContainer: document.getElementById('toastContainer'),

  // Header Telemetry
  btnConnect: document.getElementById('btnConnect'),
  statusBadge: document.getElementById('statusBadge'),
  statusText: document.getElementById('statusText'),
  batteryPill: document.getElementById('batteryPill'),
  batteryFill: document.getElementById('batteryFill'),
  batteryText: document.getElementById('batteryText'),
  chargeIcon: document.getElementById('chargeIcon'),
  fwBadge: document.getElementById('fwBadge'),
  fwVersion: document.getElementById('fwVersion'),
  logConsole: document.getElementById('logConsole'),
  btnClearLogs: document.getElementById('btnClearLogs'),

  // Dashboard Overview Views
  dashDisconnectedView: document.getElementById('dashDisconnectedView'),
  dashConnectedView: document.getElementById('dashConnectedView'),
  dashConnectedMode: document.getElementById('dashConnectedMode'),
  dashConnectedBattery: document.getElementById('dashConnectedBattery'),
  dashConnectedFw: document.getElementById('dashConnectedFw'),
  btnDashDisconnect: document.getElementById('btnDashDisconnect'),
  btnWelcomeConnect: document.getElementById('btnWelcomeConnect'),
  btnWelcomeGuide: document.getElementById('btnWelcomeGuide'),
  keyboardStageDashboard: document.getElementById('keyboardStageDashboard'),

  // Guided Connection Screen Elements
  envCompatibilityWrap: document.getElementById('envCompatibilityWrap'),
  connectStageHero: document.getElementById('connectStageHero'),
  roninScene: document.getElementById('roninScene'),
  connectHeroStatus: document.getElementById('connectHeroStatus'),
  connectHeroStatusDot: document.getElementById('connectHeroStatusDot'),
  connectHeroStatusText: document.getElementById('connectHeroStatusText'),
  btnHeroConnect: document.getElementById('btnHeroConnect'),
  btnToggleConnectHelp: document.getElementById('btnToggleConnectHelp'),
  troubleshootToggleArrow: document.getElementById('troubleshootToggleArrow'),
  troubleshootDrawerContent: document.getElementById('troubleshootDrawerContent'),

  incompatibleModal: document.getElementById('incompatibleModal'),
  btnCloseIncompatibleModal: document.getElementById('btnCloseIncompatibleModal'),
  btnAcknowledgeIncompatible: document.getElementById('btnAcknowledgeIncompatible'),

  // Quick Navigation Status Tags
  quickLightStatus: document.getElementById('quickLightStatus'),
  quickUnderglowStatus: document.getElementById('quickUnderglowStatus'),
  quickRemapStatus: document.getElementById('quickRemapStatus'),
  quickProfileStatus: document.getElementById('quickProfileStatus'),
  quickSettingsStatus: document.getElementById('quickSettingsStatus'),

  // Connection Required Banners on Hardware Tabs
  connReqBacklight: document.getElementById('connReqBacklight'),
  connReqUnderglow: document.getElementById('connReqUnderglow'),
  connReqKeymap: document.getElementById('connReqKeymap'),
  connReqCustomRgb: document.getElementById('connReqCustomRgb'),
  connReqSettings: document.getElementById('connReqSettings'),

  // Control Grids (dimmed when disconnected)
  backlightControlGrid: document.getElementById('backlightControlGrid'),
  sidestripControlGrid: document.getElementById('sidestripControlGrid'),
  keymapControlGrid: document.getElementById('keymapControlGrid'),
  customRgbControlGrid: document.getElementById('customRgbControlGrid'),
  settingsControlGrid: document.getElementById('settingsControlGrid'),

  // Backlight Controls
  checkLiveSync: document.getElementById('checkLiveSync'),
  checkStreamFx: document.getElementById('checkStreamFx'),
  eqSensRange: document.getElementById('eqSensRange'),
  eqSensVal: document.getElementById('eqSensVal'),
  lightCustomColor: document.getElementById('lightCustomColor'),
  lightCustomHex: document.getElementById('lightCustomHex'),
  selectDirection: document.getElementById('selectDirection'),
  eqBeatRange: document.getElementById('eqBeatRange'),
  eqBeatVal: document.getElementById('eqBeatVal'),
  fieldAudioSource: document.getElementById('fieldAudioSource'),
  fieldEq: document.getElementById('fieldEq'),
  fieldEqSens: document.getElementById('fieldEqSens'),
  fieldEqColor: document.getElementById('fieldEqColor'),
  fieldEqBeat: document.getElementById('fieldEqBeat'),
  fieldDirection: document.getElementById('fieldDirection'),
  checkSocdReminder: document.getElementById('checkSocdReminder'),
  socdChip: document.getElementById('socdChip'),
  selectSocdMode: document.getElementById('selectSpecialSocdMode'),
  selectKnobMode: document.getElementById('selectSpecialKnobMode'),
  selectKnobPress: document.getElementById('selectSpecialKnobPress'),
  inputKnobPressExpr: document.getElementById('inputSpecialKnobPressExpr'),
  inputKnobUp: document.getElementById('inputSpecialKnobUp'),
  inputKnobDown: document.getElementById('inputSpecialKnobDown'),
  fieldKnobPressExpr: document.getElementById('fieldSpecialKnobPressExpr'),
  fieldKnobUp: document.getElementById('fieldSpecialKnobUp'),
  fieldKnobDown: document.getElementById('fieldSpecialKnobDown'),
  socdCommand: document.getElementById('bridgeCommand'),
  btnCopySocdCommand: document.getElementById('btnCopyBridgeCommand'),
  swSpecialSocd: document.getElementById('swSpecialSocd'),
  inputSpecialSocdPairs: document.getElementById('inputSpecialSocdPairs'),
  toggleSpecialAudio: document.getElementById('toggleSpecialAudio'),
  specialAudioStatus: document.getElementById('specialAudioStatus'),
  specialAudioCmd: document.getElementById('specialAudioCmd'),
  btnSpecialAudioUse: document.getElementById('btnSpecialAudioUse'),
  swSpecialRepeat: document.getElementById('swSpecialRepeat'),
  rangeSpecialRepeatDelay: document.getElementById('rangeSpecialRepeatDelay'),
  valSpecialRepeatDelay: document.getElementById('valSpecialRepeatDelay'),
  rangeSpecialRepeatRate: document.getElementById('rangeSpecialRepeatRate'),
  valSpecialRepeatRate: document.getElementById('valSpecialRepeatRate'),
  swSpecialMouse: document.getElementById('swSpecialMouse'),
  selectSpecialMouseKey: document.getElementById('selectSpecialMouseKey'),
  rangeSpecialMouseSpeed: document.getElementById('rangeSpecialMouseSpeed'),
  valSpecialMouseSpeed: document.getElementById('valSpecialMouseSpeed'),
  selectSpecialSwapPreset: document.getElementById('selectSpecialSwapPreset'),
  bridgeDot: document.getElementById('bridgeDot'),
  bridgeStatusText: document.getElementById('bridgeStatusText'),
  bridgeApplyState: document.getElementById('bridgeApplyState'),
  btnBridgeRecheck: document.getElementById('btnBridgeRecheck'),
  btnOpenSpecial: document.getElementById('btnOpenSpecial'),
  streamFpsRange: document.getElementById('streamFpsRange'),
  streamFpsVal: document.getElementById('streamFpsVal'),
  modePickerGrid: document.getElementById('modePickerGrid'),
  lightModeSelect: document.getElementById('lightModeSelect'),
  lightModeDesc: document.getElementById('lightModeDesc'),
  reactiveGuideBar: document.getElementById('reactiveGuideBar'),
  reactiveGuideText: document.getElementById('reactiveGuideText'),
  btnToggleAutoDemo: document.getElementById('btnToggleAutoDemo'),
  sliderBrightness: document.getElementById('sliderBrightness'),
  valBrightness: document.getElementById('valBrightness'),
  sliderSpeed: document.getElementById('sliderSpeed'),
  valSpeed: document.getElementById('valSpeed'),
  fieldPalette: document.getElementById('fieldPalette'),
  paletteLabel: document.getElementById('paletteLabel'),
  fieldBrightness: document.getElementById('fieldBrightness'),
  fieldSpeed: document.getElementById('fieldSpeed'),
  modeCapsHint: document.getElementById('modeCapsHint'),
  checkLockWin: document.getElementById('checkLockWin'),
  checkWasd: document.getElementById('checkWasd'),
  selectSixKey: document.getElementById('selectSixKey'),
  inputReportRate: document.getElementById('inputReportRate'),
  inputHitRate: document.getElementById('inputHitRate'),
  inputHitDelay: document.getElementById('inputHitDelay'),
  colorPaletteContainer: document.getElementById('colorPaletteContainer'),
  btnApplyLight: document.getElementById('btnApplyLight'),
  keyboardStageBacklight: document.getElementById('keyboardStageBacklight'),

  // Quick Presets
  presetRainbowWave: document.getElementById('presetRainbowWave'),
  presetCyberpunk: document.getElementById('presetCyberpunk'),
  presetBreathing: document.getElementById('presetBreathing'),
  presetStealth: document.getElementById('presetStealth'),

  // Underglow (Side Strip)
  boxlightModeSelect: document.getElementById('boxlightModeSelect'),
  boxlightModeDesc: document.getElementById('boxlightModeDesc'),
  sliderBoxBrightness: document.getElementById('sliderBoxBrightness'),
  valBoxBrightness: document.getElementById('valBoxBrightness'),
  sliderBoxSpeed: document.getElementById('sliderBoxSpeed'),
  valBoxSpeed: document.getElementById('valBoxSpeed'),
  btnApplyBoxlight: document.getElementById('btnApplyBoxlight'),
  pillEffectName: document.getElementById('pillEffectName'),
  pillBrightness: document.getElementById('pillBrightness'),
  pillSpeed: document.getElementById('pillSpeed'),

  // Key Remapping
  selectRemapLayer: document.getElementById('selectRemapLayer'),
  btnResetRemaps: document.getElementById('btnResetRemaps'),
  keyboardStageRemap: document.getElementById('keyboardStageRemap'),
  remapModal: document.getElementById('remapModal'),
  btnCloseModal: document.getElementById('btnCloseModal'),
  modalKeyTitle: document.getElementById('modalKeyTitle'),
  modalKeyInfo: document.getElementById('modalKeyInfo'),
  remapGroupsContainer: document.getElementById('remapGroupsContainer'),
  inspectorKeyIndex: document.getElementById('inspectorKeyIndex'),
  inspectorKeyName: document.getElementById('inspectorKeyName'),
  inspectorCurrentBinding: document.getElementById('inspectorCurrentBinding'),
  btnOpenRemapPicker: document.getElementById('btnOpenRemapPicker'),

  // Custom RGB Designer
  pickerCustomRgb: document.getElementById('pickerCustomRgb'),
  brushColorHex: document.getElementById('brushColorHex'),
  customRgbSwatches: document.getElementById('customRgbSwatches'),
  btnUndoCustomRgb: document.getElementById('btnUndoCustomRgb'),
  btnSetAllKeys: document.getElementById('btnSetAllKeys'),
  btnUploadCustomRgb: document.getElementById('btnUploadCustomRgb'),
  keyboardStageCustomRgb: document.getElementById('keyboardStageCustomRgb'),

  // Profiles & Backup
  selectProfileList: document.getElementById('selectProfileList'),
  inputNewProfileName: document.getElementById('inputNewProfileName'),
  btnCreateProfile: document.getElementById('btnCreateProfile'),
  btnDeleteProfile: document.getElementById('btnDeleteProfile'),
  btnExportProfileJson: document.getElementById('btnExportProfileJson'),
  btnImportProfileJson: document.getElementById('btnImportProfileJson'),
  fileProfileInput: document.getElementById('fileProfileInput'),

  // Device Settings (320F build: fields above)
  btnApplySettings: document.getElementById('btnApplySettings'),
  btnFactoryReset: document.getElementById('btnFactoryReset'),

  // Modals & Overlay
  btnOpenTroubleshoot: document.getElementById('btnOpenTroubleshoot'),
  troubleshootModal: document.getElementById('troubleshootModal'),
  btnCloseTroubleshoot: document.getElementById('btnCloseTroubleshoot'),
  btnCloseTroubleshootFooter: document.getElementById('btnCloseTroubleshootFooter'),
  btnTroubleshootConnect: document.getElementById('btnTroubleshootConnect'),
  btnDashOpenGuide: document.getElementById('btnDashOpenGuide'),
  guideSearchInput: document.getElementById('guideSearchInput'),
  guideCatNav: document.getElementById('guideCatNav'),
  guideShortcutsContainer: document.getElementById('guideShortcutsContainer'),
  pageGuideSearchInput: document.getElementById('pageGuideSearchInput'),
  pageGuideCatNav: document.getElementById('pageGuideCatNav'),
  pageGuideShortcutsContainer: document.getElementById('pageGuideShortcutsContainer'),
  pageSlotsRow: document.getElementById('pageSlotsRow'),
  pageModeDrawer: document.getElementById('pageModeDrawer'),
  pageModeContent: document.getElementById('pageModeContent'),

  // Hardware Mode Centre & Lighting State Elements
  dashVerifiedPipeVal: document.getElementById('dashVerifiedPipeVal'),
  dashVerifiedPipeIcon: document.getElementById('dashVerifiedPipeIcon'),
  dashVerifiedPipeTitle: document.getElementById('dashVerifiedPipeTitle'),
  dashVerifiedPipeDesc: document.getElementById('dashVerifiedPipeDesc'),
  dashVerifiedPipeBadge: document.getElementById('dashVerifiedPipeBadge'),
  dashSlotsRow: document.getElementById('dashSlotsRow'),
  dashModeDrawer: document.getElementById('dashModeDrawer'),
  dashModeContent: document.getElementById('dashModeContent'),
  welcomeSlotsRow: document.getElementById('welcomeSlotsRow'),
  welcomeModeDrawer: document.getElementById('welcomeModeDrawer'),
  welcomeModeContent: document.getElementById('welcomeModeContent'),
  badgeHwLightMode: document.getElementById('badgeHwLightMode'),
  lblSelectedLightMode: document.getElementById('lblSelectedLightMode'),
  badgePendingLight: document.getElementById('badgePendingLight'),

  resetConfirmModal: document.getElementById('resetConfirmModal'),
  btnCloseResetModal: document.getElementById('btnCloseResetModal'),
  btnCancelReset: document.getElementById('btnCancelReset'),
  btnConfirmReset: document.getElementById('btnConfirmReset'),

  loadingOverlay: document.getElementById('loadingOverlay'),
  loadingTitle: document.getElementById('loadingTitle'),
  loadingDesc: document.getElementById('loadingDesc'),
  loadingProgressWrap: document.getElementById('loadingProgressWrap'),
  loadingProgressBar: document.getElementById('loadingProgressBar'),
  loadingReassure: document.getElementById('loadingReassure'),
  saveState: document.getElementById('saveState'),
  connectErrorCard: document.getElementById('connectErrorCard'),
  dropVeil: document.getElementById('dropVeil')
};

// ==========================================================================
// Reusable Toast Notification System (4 States, Inline SVGs, Auto-Dismiss)
// ==========================================================================
const toaster = els.toastContainer ? createToaster(els.toastContainer) : null;

/**
 * Show a toast. Kinds: success | error | warning | info | busy.
 * duration: ms (omit for the kind default: 3.5s / 6s / 8s, busy = sticky).
 * opts: { action: { label, onClick }, id, progress }
 */
function showToast(title, message, type = 'info', duration, opts = {}) {
  if (!toaster) return null;
  return toaster.show({ kind: type, title, message, duration, ...opts });
}

// ==========================================================================
// Branded Fullscreen Loading Screen Overlay
// ==========================================================================
let loadingReassureTimer = null;
const loadingFlag = delayedFlag(
  () => els.loadingOverlay?.classList.add('active'),
  () => els.loadingOverlay?.classList.remove('active', 'is-done')
);

// Progress values are ignored: none of these steps report real progress,
// so the bar stays indeterminate (guide principle 9: never fake progress).
function showLoading(title = 'Connecting to EvoFox Ronin...', desc = 'Negotiating WebHID pipe and reading MCU state...') {
  if (!els.loadingOverlay) return;
  els.loadingTitle.textContent = title;
  els.loadingDesc.textContent = desc;
  els.loadingOverlay.classList.remove('is-done');
  if (els.loadingReassure) els.loadingReassure.hidden = true;
  clearTimeout(loadingReassureTimer);
  loadingReassureTimer = setTimeout(() => {
    if (els.loadingReassure) {
      els.loadingReassure.textContent = 'Still working. Keep the keyboard awake and connected.';
      els.loadingReassure.hidden = false;
    }
  }, 10000);
  loadingFlag.start();
}

function updateLoading(title, desc, progress = null) {
  if (title && els.loadingTitle) els.loadingTitle.textContent = title;
  if (desc && els.loadingDesc) els.loadingDesc.textContent = desc;
  if (progress === 100) els.loadingOverlay?.classList.add('is-done');
}

function hideLoading() {
  clearTimeout(loadingReassureTimer);
  loadingFlag.stop();
}

// ==========================================================================
// Save state (autosave pattern): Saving… → Saved ✓ → Couldn't save + Retry
// ==========================================================================
let saveStateTimer = null;
function setSaveState(kind, retry) {
  const el = els.saveState;
  if (!el) return;
  clearTimeout(saveStateTimer);
  el.className = 'save-state';
  if (kind === 'saving') {
    el.classList.add('is-saving');
    el.innerHTML = `${spinner(12)}<span>Saving…</span>`;
  } else if (kind === 'saved') {
    el.classList.add('is-saved');
    el.innerHTML = `${icon('check', 15)}<span>Saved</span>`;
    saveStateTimer = setTimeout(() => {
      el.classList.add('is-fading');
      saveStateTimer = setTimeout(() => { el.className = 'save-state is-idle'; el.innerHTML = ''; }, 220);
    }, 2000);
  } else if (kind === 'error') {
    el.classList.add('is-error');
    el.innerHTML = `${icon('alert', 15)}<span>Couldn't save</span><button type="button" class="retry">Retry</button>`;
    el.querySelector('.retry')?.addEventListener('click', () => retry?.());
  } else {
    el.className = 'save-state is-idle';
    el.innerHTML = '';
  }
}

/**
 * Run a hardware write with the shared feedback system: busy button (spinner +
 * label, double-submit guard), optional card overlay, save indicator, and a
 * toast only once the write has really succeeded or failed (with Retry).
 */
async function runHardwareWrite(btn, fn, { success, errorTitle = "Couldn't save", busyLabel = 'Saving…', section = null, sectionLabel } = {}) {
  const restore = btn ? busyButton(btn, busyLabel) : () => {};
  if (restore === null) return false;                 // already running: ignore the extra click
  const done = section ? busySection(section, sectionLabel || busyLabel) : () => {};
  setSaveState('saving');
  try {
    await fn();
    setSaveState('saved');
    if (success) showToast(success[0], success[1], 'success');
    return true;
  } catch (err) {
    const retry = () => runHardwareWrite(btn, fn, { success, errorTitle, busyLabel, section, sectionLabel });
    setSaveState('error', retry);
    showToast(errorTitle, err?.message || 'The keyboard did not answer.', 'error', undefined, { action: { label: 'Retry', onClick: retry } });
    return false;
  } finally {
    restore();
    done();
  }
}

// ==========================================================================
// Terminal Diagnostics Logging
// ==========================================================================
function appendLog(msg, type = 'info') {
  const time = new Date().toLocaleTimeString();
  const entry = document.createElement('div');
  entry.className = `log-entry ${type}`;
  entry.textContent = `[${time}] ${msg}`;
  if (els.logConsole) {
    els.logConsole.appendChild(entry);
    els.logConsole.scrollTop = els.logConsole.scrollHeight;
  }
}

// ==========================================================================
// Driver Instance & Debounced Hardware Sync
// ==========================================================================
state.driver = new EvoFoxRoninHID((msg, type) => appendLog(msg, type));
state.driver.onKeyPress = (usage) => {
  if (state._streamDeadline) state._streamDeadline = Date.now() + 300000;
  const k = KEYBOARD_LAYOUT.find(x => x.code === usage);
  if (!k) return;
  [state.visualizerBacklight, state.visualizerDashboard, state.visualizerDeck].forEach(v => v?.triggerKeyPress(k.index, k.x, k.y));
  streamWorker?.postMessage({ type: 'press', index: k.index, x: k.x, y: k.y });
  streamNow();
};
state.driver.onKeyRelease = (usage) => {
  const k = KEYBOARD_LAYOUT.find(x => x.code === usage);
  if (!k) return;
  [state.visualizerBacklight, state.visualizerDashboard, state.visualizerDeck].forEach(v => v?.triggerKeyRelease(k.index));
  streamWorker?.postMessage({ type: 'release', index: k.index });
};
state.driver.onStatusChange = (status) => {
  if (status && status.settings) {
    state.settings = { ...state.settings, ...status.settings };
    if (els.checkLockWin) els.checkLockWin.value = String(state.settings.lockWin ? 1 : 0);
    if (els.checkWasd) els.checkWasd.value = String(state.settings.keyWasd ? 1 : 0);
    if (els.selectSixKey) els.selectSixKey.value = String(state.settings.sixKeyNoConflict);
    if (els.inputReportRate) els.inputReportRate.value = String(state.settings.reportRate);
    if (els.inputHitRate) els.inputHitRate.value = String(state.settings.hitRate);
    if (els.inputHitDelay) els.inputHitDelay.value = String(state.settings.hitDelay);
  }
  updateUI();
};

let syncTimeout = null;
const EQ_WORKLET_CODE = `
class RoninEq extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buf = new Float32Array(128); this._pos = 0; this._frames = 0;
    this._peak = new Float32Array(64);
    this._rev = new Uint8Array(128); this._cos = new Float32Array(64); this._sin = new Float32Array(64); this._win = new Float32Array(128);
    for (let i = 0; i < 128; i++) { let r = 0, x = i; for (let b = 0; b < 7; b++) { r = (r << 1) | (x & 1); x >>= 1; } this._rev[i] = r; this._win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / 127); }
    for (let i = 0; i < 64; i++) { const a = -2 * Math.PI * i / 128; this._cos[i] = Math.cos(a); this._sin[i] = Math.sin(a); }
  }
  _fft(buf) {
    const re = new Float32Array(128), im = new Float32Array(128);
    for (let i = 0; i < 128; i++) { const j = this._rev[i]; re[i] = buf[j] * this._win[j]; }
    for (let len = 2; len <= 128; len *= 2) {
      const step = 128 / len;
      for (let i = 0; i < 128; i += len) {
        for (let j = 0; j < len / 2; j++) {
          const wi = j * step, wr = this._cos[wi], wim = this._sin[wi];
          const a = i + j, b = i + j + len / 2;
          const xr = re[b] * wr - im[b] * wim, xi = re[b] * wim + im[b] * wr;
          re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        }
      }
    }
    return [re, im];
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this._buf[this._pos++] = ch[i];
      if (this._pos === 128) {
        this._pos = 0;
        const [re, im] = this._fft(this._buf);
        for (let b = 0; b < 64; b++) {
          const m = Math.sqrt(re[b] * re[b] + im[b] * im[b]) / 32;
          this._peak[b] = Math.max(this._peak[b] * 0.92, m);
        }
        if (++this._frames >= 16) {
          this._frames = 0;
          const buckets = new Float32Array(24);
          for (let i2 = 0; i2 < 24; i2++) {
            const lo = Math.floor(Math.pow(64, i2 / 24));
            const hi = Math.max(lo + 1, Math.floor(Math.pow(64, (i2 + 1) / 24)));
            let s = 0; for (let b = lo; b < hi && b < 64; b++) s += this._peak[b];
            const avg = s / Math.max(1, Math.min(hi, 64) - lo);
            buckets[i2] = Math.min(1, Math.sqrt(avg) * 1.35);
          }
          this.port.postMessage({ buckets }, [buckets.buffer]);
        }
      }
    }
    return true;
  }
}
registerProcessor('ronin-eq', RoninEq);
`;
function publishAudioLevels(buckets) {
  const arr = buckets instanceof Float32Array ? buckets : Float32Array.from(buckets || []);
  [state.visualizerBacklight, state.visualizerDashboard, state.visualizerDeck].forEach(v => { if (v) v.audioLevels = arr; });
  if (typeof streamWorker !== 'undefined' && streamWorker) {
    try { streamWorker.postMessage({ type: 'levels', buckets: Array.from(arr) }); } catch {}
  }
}
function teardownAudio() {
  if (state.audioStream) { state.audioStream.getTracks().forEach(tr => tr.stop()); state.audioStream = null; }
  if (state._audioTick) { clearInterval(state._audioTick); state._audioTick = null; }
  if (state._audioNode) { try { state._audioNode.disconnect(); } catch {} state._audioNode = null; }
  if (state._audioWs) { try { state._audioWs.close(); } catch {} state._audioWs = null; }
  state._audioSrcActive = null;
  if (tauriInvoke()) {
    try { tauriInvoke()('audio_stop'); } catch {}
    if (els.toggleSpecialAudio) els.toggleSpecialAudio.checked = false;
    if (els.specialAudioStatus) els.specialAudioStatus.textContent = 'Off';
  }
  [state.visualizerBacklight, state.visualizerDashboard, state.visualizerDeck].forEach(v => { if (v) { v.micAnalyser = null; if ('audioLevels' in v) v.audioLevels = null; } });
  if (typeof streamWorker !== 'undefined' && streamWorker) { try { streamWorker.postMessage({ type: 'levels', buckets: null }); } catch {} }
}
async function acquireAudio() {
  if (state._audioAcquiring) return;
  const src = state.audioSource;
  if (src === 'sim') return;
  state._audioAcquiring = true;
  const fail = (msg) => { state._audioAcquiring = false; teardownAudio(); showToast('Audio unavailable', msg + ' Showing simulated wave.', 'warning'); };
  try {
    if (src === 'native') {
      const invoke = tauriInvoke();
      if (invoke) {
        try {
          await invoke('audio_start');
          state._audioSrcActive = 'native';
          state._audioAcquiring = false;
          if (els.toggleSpecialAudio) els.toggleSpecialAudio.checked = true;
          if (els.specialAudioStatus) els.specialAudioStatus.textContent = 'Live';
          return;
        } catch (err) {
          fail(String(err));
          return;
        }
      }
      const ws = new WebSocket('ws://127.0.0.1:8765');
      state._audioWs = ws; state._audioSrcActive = 'native';
      ws.onopen = () => { state._audioAcquiring = false; showToast('Native bridge live', 'Bars now follow system audio (native capture).', 'success'); };
      ws.onmessage = (e) => { try { const d = JSON.parse(e.data); if (Array.isArray(d.levels)) publishAudioLevels(d.levels); } catch {} };
      ws.onerror = ws.onclose = () => {
        if (state._audioWs === ws) {
          state._audioWs = null; state._audioAcquiring = false;
          showToast('Native bridge not running', 'Start it with: python3 ~/ronin-software/native/audio-bridge.py — showing simulated wave meanwhile.', 'warning', 6000);
        }
      };
      return;
    }
    let stream;
    if (src === 'system') {
      stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
      stream.getVideoTracks().forEach(tr => tr.stop());
      if (!stream.getAudioTracks().length) { stream.getTracks().forEach(tr => tr.stop()); fail('No audio track was shared — pick a tab with sound, or Entire Screen with system audio.'); return; }
    } else {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    }
    state.audioStream = stream; state._audioSrcActive = src;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    state.micCtx = state.micCtx || new Ctx();
    const ctx = state.micCtx;
    if (ctx.state === 'suspended') { try { await ctx.resume(); } catch {} }
    const source = ctx.createMediaStreamSource(stream);
    try {
      const blob = new Blob([EQ_WORKLET_CODE], { type: 'application/javascript' });
      await ctx.audioWorklet.addModule(URL.createObjectURL(blob));
      const node = new AudioWorkletNode(ctx, 'ronin-eq');
      node.port.onmessage = (e) => publishAudioLevels(e.data.buckets);
      source.connect(node);
      state._audioNode = node;
      state._audioAcquiring = false;
      showToast(src === 'system' ? 'System audio live' : 'Microphone live', 'Bars now follow ' + (src === 'system' ? 'system/tab' : 'your microphone') + ' (preview + stream).', 'success');
    } catch (workletErr) {
      const an = ctx.createAnalyser(); an.fftSize = 256; an.smoothingTimeConstant = 0.72;
      source.connect(an);
      [state.visualizerBacklight, state.visualizerDashboard, state.visualizerDeck].forEach(v => { if (v) v.micAnalyser = an; });
      state._audioAcquiring = false;
      showToast(src === 'system' ? 'System audio live' : 'Microphone live', 'Bars now follow ' + (src === 'system' ? 'system/tab' : 'your microphone') + ' (preview + stream).', 'success');
    }
  } catch (err) {
    fail(src === 'system' ? 'System/tab audio capture was cancelled or unavailable.' : 'Microphone permission denied or no device.');
  }
}

let streamWorker = null, streamWorkerFailed = false;
function ensureStreamWorker() {
  if (streamWorker || streamWorkerFailed) return streamWorker;
  try {
    streamWorker = new Worker(new URL('./stream-worker.js', import.meta.url));
    const rgb = (hex) => { const h = String(hex).replace('#', ''); return [parseInt(h.slice(0, 2), 16) || 0, parseInt(h.slice(2, 4), 16) || 0, parseInt(h.slice(4, 6), 16) || 0]; };
    streamWorker.postMessage({ type: 'init', layout: KEYBOARD_LAYOUT.map(k => ({ index: k.index, x: k.x, y: k.y })), palette: COLOR_PALETTE.slice(0, 7).map(c => rgb(c.hex)) });
    streamWorker.onmessage = (e) => {
      if (e.data?.type !== 'frame' || !state._streamOn) return;
      window.__roninStreamFrames = (window.__roninStreamFrames || 0) + 1;
      if (state._streamDeadline && Date.now() > state._streamDeadline) {
        stopStreamTransport(true);
        showToast('Stream paused', 'Safety limit (5 min continuous streaming). Press a key or toggle Stream to resume.', 'warning', 4000);
        return;
      }
      if (!state.driver?.isConnected) return;
      if (state._streamBusy) { state._pendingSamples = e.data.samples; return; }
      const flushSamples = (samples) => {
        state._streamBusy = true;
        state.driver.streamFrameFromSamples(samples).catch(() => {}).finally(() => {
          state._streamBusy = false;
          if (state._pendingSamples && state._streamOn && state.driver?.isConnected) {
            const next = state._pendingSamples;
            state._pendingSamples = null;
            flushSamples(next);
          }
        });
      };
      flushSamples(e.data.samples);
    };
    streamWorker.onerror = () => { streamWorkerFailed = true; };
  } catch { streamWorkerFailed = true; }
  return streamWorker;
}
async function streamNow() {
  if (streamWorker && !streamWorkerFailed) return; // worker owns the stream when active
  if (!state._streamOn || state._streamBusy || !state.driver?.isConnected) return;
  const vis = state.visualizerDeck || state.visualizerBacklight;
  if (!vis) return;
  vis.renderFrame?.(performance.now());
  const frame = vis.sampleFrame?.();
  if (!frame?.size) return;
  state._streamBusy = true;
  try {
    const samples = [...frame.entries()].map(([index, [r, g, b, lit]]) => ({ index, r, g, b, lit }));
    await state.driver.streamFrameFromSamples(samples);
    window.__roninStreamFrames = (window.__roninStreamFrames || 0) + 1;
  } catch {}
  state._streamBusy = false;
}
function startStreamTransport() {
  state._streamDeadline = Date.now() + 300000;
  if (streamWorker) {
    streamWorker.postMessage({ type: 'start', fps: state.streamFps });
    return;
  }
  state._streamTimer = setInterval(async () => {
    if (!state.driver?.isConnected) { clearInterval(state._streamTimer); state._streamTimer = null; return; }
    if (state._streamDeadline && Date.now() > state._streamDeadline) {
      stopStreamTransport(true);
      showToast('Stream paused', 'Safety limit (5 min continuous streaming). Press a key or toggle Stream to resume.', 'warning', 4000);
      return;
    }
    if (state._streamBusy) return;
    const vis = state.visualizerDeck || state.visualizerBacklight;
    vis?.renderFrame?.(performance.now());
    const frame = vis?.sampleFrame?.();
    if (!frame?.size) return;
    state._streamBusy = true;
    try {
      const samples = [...frame.entries()].map(([index, [r, g, b, lit]]) => ({ index, r, g, b, lit }));
      await state.driver.streamFrameFromSamples(samples);
    } catch {}
    state._streamBusy = false;
  }, Math.round(1000 / Math.max(5, Math.min(60, state.streamFps || 30))));
}
function stopStreamTransport(restoreFx = false) {
  state._streamDeadline = 0;
  state._streamOn = false;
  if (restoreFx && state.driver?.isConnected && Number.isInteger(state._preStreamMode) && state._preStreamMode < 900 && state._preStreamMode !== 29) {
    state.driver.setLightMode({ mode: state._preStreamMode, brightness: state.backlight.brightness, speed: state.backlight.speed, direction: state.backlight.direction, colorIndex: state.backlight.colorIndex, customColor: state.backlight.customColor }).catch(() => {});
  }
  if (streamWorker) { try { streamWorker.postMessage({ type: 'stop' }); } catch {} }
  if (state._streamTimer) { clearInterval(state._streamTimer); state._streamTimer = null; }
}

function triggerHardwareSync({ write = true } = {}) {
  saveSession();
  const fxMode = state.backlight.mode === 29 ? 904 : state.backlight.mode; // fw29 dead on this revision -> Mic Wave stream
  const params = {
    mode: fxMode,
    brightness: state.backlight.brightness,
    speed: state.backlight.speed,
    direction: state.backlight.direction,
    colorIndex: state.backlight.colorIndex,
    customColors: state.customRgb.keyColors,
    boxlightMode: state.boxlight.mode,
    boxBrightness: state.boxlight.brightness,
    boxSpeed: state.boxlight.speed,
    reactiveBg: state.reactiveBg,
    eqMode: state.eqMode,
    eqSensitivity: state.eqSensitivity,
    eqColor: state.eqColor,
    eqBeat: state.eqBeat,
    customColorHex: state.backlight.customColor
  };

  // Update visualizer parameters
  if (state.visualizerBacklight) state.visualizerBacklight.updateParams(params);
  if (state.visualizerDashboard) state.visualizerDashboard.updateParams(params);
  if (state.visualizerDeck) state.visualizerDeck.updateParams(params);
  syncVisualizerLifecycle(state.activeTab);

  // Audio sources: mic / tab-system (AudioWorklet buckets, AnalyserNode
  // fallback) / native bridge WS / simulated (visualizer fallback math).
  const wantAudio = (state.backlight.mode === 904 || state.backlight.mode === 29) && state.audioSource !== 'sim';
  if (wantAudio) {
    const activeSrc = state._audioWs ? 'native' : (state.audioStream ? state._audioSrcActive : null);
    if (!state.audioStream && !state._audioWs && !state._audioAcquiring) acquireAudio();
    else if (activeSrc && activeSrc !== state.audioSource) { teardownAudio(); acquireAudio(); }
  } else if (state.audioStream || state._audioWs) {
    teardownAudio();
  }

  // Preview-effect hardware streaming (modes >= 900, plus 29->904):
  // worker computes framebuffers (keeps ticking when hidden); main thread
  // writes them pipelined. Falls back to a main-thread interval without workers.
  const wantStream = state.streamFx && state.driver?.isConnected && state.driver?.isOnline && (state.backlight.mode >= 900 || state.backlight.mode === 29);
  if (wantStream) {
    if (state._streamOn) state._streamDeadline = Date.now() + 300000; // interaction keeps the session alive
    ensureStreamWorker();
    if (streamWorker) {
      streamWorker.postMessage({ type: 'config', cfg: { mode: fxMode, brightness: state.backlight.brightness, speed: state.backlight.speed, direction: state.backlight.direction, colorIndex: state.backlight.colorIndex, reactiveBg: state.reactiveBg, eqMode: state.eqMode, eqSensitivity: state.eqSensitivity, eqColor: state.eqColor, eqBeat: state.eqBeat, customColor: state.backlight.customColor }, fps: state.streamFps });
    }
    if (!state._streamOn) {
      state._streamOn = true;
      if (Number.isInteger(state.verifiedHwLightMode)) state._preStreamMode = state.verifiedHwLightMode;
      (async () => {
        try {
          await state.driver.setLightMode({ mode: 19, brightness: state.backlight.brightness, speed: state.backlight.speed, direction: state.backlight.direction, colorIndex: state.backlight.colorIndex });
        } catch {}
        if (state._streamOn) startStreamTransport();
        showToast('Streaming to keyboard', 'Preview effect is rendering live on your board (Custom mode).', 'info', 3000);
      })();
    }
  } else if (state._streamOn) {
    state._streamOn = false;
    stopStreamTransport();
  }

  // Mode switches apply to hardware immediately (even with Live Sync off):
  // picking a firmware effect is an explicit user action, Deck-style.
  const modeChanged = state._lastHwMode !== state.backlight.mode;
  if (modeChanged) state._lastHwMode = state.backlight.mode;
  if (write && modeChanged && !state.liveSync && state.driver?.isConnected && state.backlight.mode < 900 && state.backlight.mode !== 29) {
    state.driver.setLightMode(state.backlight)
      .then(() => { state.verifiedHwLightMode = state.backlight.mode; updateLightingStateBar(); })
      .catch(() => {});
  }

  // Transmit to hardware only if device is connected, online, and Live Sync is enabled
  if (write && state.driver && state.driver.isConnected && state.driver.isOnline && state.liveSync) {
    if (syncTimeout) clearTimeout(syncTimeout);
    syncTimeout = setTimeout(async () => {
      // Optimistic: the preview already shows the change; write in the background.
      setSaveState('saving');
      try {
        await state.driver.setLightMode(state.backlight);
        state.verifiedHwLightMode = state.backlight.mode;
        updateLightingStateBar();
        setSaveState('saved');
      } catch (e) {
        console.warn('Sync failed:', e.message);
        // Roll back the "applied" claim: the pending badge stays until a write succeeds.
        updateLightingStateBar();
        setSaveState('error', triggerHardwareSync);
        showToast("Couldn't sync lighting", e.message, 'error', undefined, { id: 'sync-error', action: { label: 'Retry', onClick: triggerHardwareSync } });
      }
    }, 75);
  }
}

// ==========================================================================
// View Routing & Animation Lifecycle Management
// ==========================================================================
const VIEW_METADATA = {
  'tab-dashboard': { section: 'Overview',  title: 'Dashboard',          sub: 'Your keyboard at a glance', cat: 'keymap' },
  'tab-backlight': { section: 'Customise', title: 'RGB Lighting',       sub: 'Pick an effect, tune it and watch it live', cat: 'lighting' },
  'tab-customrgb': { section: 'Customise', title: 'Custom RGB',         sub: 'Paint each key and save it to the keyboard', cat: 'lighting' },
  'tab-keymap':    { section: 'Customise', title: 'Key Remapping',      sub: 'Change what any key does, on both layers', cat: 'keymap' },
  'tab-tester':    { section: 'Customise', title: 'Key Matrix Tester',  sub: 'Test every switch, NKRO, and HID usage codes', cat: 'keymap' },
  'tab-special':   { section: 'Special',   title: 'Special Features',   sub: 'SOCD, knob remap, repeat, mouse layer — host bridge', cat: 'bridge' },
  'tab-macros':    { section: 'Special',   title: 'Macros',             sub: 'Record and inspect multi-key macro sequences (M0–M6)', cat: 'bridge' },
  'tab-profiles':  { section: 'Manage',    title: 'Profiles & Backup',  sub: 'Save, switch and share your setups', cat: 'settings' },
  'tab-settings':  { section: 'Manage',    title: 'Device Settings',    sub: 'Sleep timer, key response, Fn layer and reset', cat: 'settings' },
  'tab-guide':     { section: 'Help',      title: 'Shortcuts & Guide',  sub: 'Every Fn shortcut and how to connect', cat: 'settings' }
};

// ==========================================================================
// Comprehensive Device & Browser Compatibility Detection
// ==========================================================================
function checkSystemEnvironment() {
  const ua = (navigator.userAgent || navigator.vendor || window.opera || '').toLowerCase();
  
  // 1. Mobile OS regex (Android, iOS, iPadOS, Windows Phone, etc.)
  const isMobileUA = /android|webos|iphone|ipad|ipod|blackberry|iemobile|opera mini|mobile|silk|fennec|windows phone/i.test(ua);
  
  // 2. iPad on iOS 13+ detection (reports MacIntel, but has multi-touch)
  const isIPadOS = (navigator.platform === 'MacIntel' || ua.includes('macintosh')) && (navigator.maxTouchPoints > 1);
  
  // 3. Small screen viewport (supports mobile phones, tablets, Chrome DevTools device mode)
  const isSmallScreen = window.innerWidth <= 860;

  // Comprehensive mobile evaluation:
  const isMobile = isMobileUA || isIPadOS || isSmallScreen;

  // WebHID / Native Tauri HID Support Detection
  const isTauri = Boolean(window.__TAURI__?.core?.invoke);
  const hasWebHID = isTauri || (typeof navigator !== 'undefined' && 'hid' in navigator && typeof navigator.hid.requestDevice === 'function');

  // Browser Identification for tailored guidance
  let browserName = 'Current Browser';
  if (ua.includes('edg/')) browserName = 'Microsoft Edge';
  else if (ua.includes('opr/') || ua.includes('opera')) browserName = 'Opera';
  else if (ua.includes('brave') || (navigator.brave && typeof navigator.brave.isBrave === 'function')) browserName = 'Brave';
  else if (ua.includes('chrome')) browserName = 'Google Chrome';
  else if (ua.includes('firefox')) browserName = 'Mozilla Firefox';
  else if (ua.includes('safari') && !ua.includes('chrome')) browserName = 'Apple Safari';

  let status = 'DESKTOP_READY';
  if (isMobile) {
    status = 'MOBILE';
  } else if (!hasWebHID) {
    status = 'UNSUPPORTED_BROWSER';
  } else {
    status = 'DESKTOP_READY';
  }

  return {
    isMobile,
    isSmallScreen,
    hasWebHID,
    browserName,
    status
  };
}

function renderEnvironmentStatus(env) {
  if (!els.envCompatibilityWrap) return;
  
  if (env.status === 'MOBILE') {
    document.body.classList.add('is-mobile');
    els.envCompatibilityWrap.innerHTML = `
      <div class="env-compatibility-banner mobile-env">
        <div class="env-banner-icon">${icon('phone', 26)}</div>
        <div class="env-banner-body">
          <div class="env-banner-badge mobile-badge">Phone or tablet</div>
          <h3 class="env-banner-title">Setting up the keyboard needs a computer</h3>
          <p class="env-banner-desc">
            Browsers on phones and tablets can't talk to a keyboard directly (no WebHID on iOS or Android). Open this page in Chrome, Edge, Brave or Opera on a computer to change lighting, keys and settings.
          </p>
          <div class="env-banner-note">
            ${icon('bulb', 15)} <span><strong>The shortcuts guide works here.</strong> Look up any Fn shortcut, pairing step or battery check while you play.</span>
          </div>
          <div class="env-banner-actions">
            <button class="btn-action-primary" id="btnCopyDesktopLink">
              ${icon('copy')}<span>Copy link for your computer</span>
            </button>
            <button class="btn-action-secondary" id="btnMobileOpenGuide">
              ${icon('book')}<span>Open the shortcuts guide</span>
            </button>
          </div>
        </div>
      </div>
    `;

    // Adjust connect buttons for mobile
    if (els.btnHeroConnect) {
      els.btnHeroConnect.innerHTML = icon('phone') + '<span>Use a Desktop Browser</span>';
      els.btnHeroConnect.title = 'WebHID hardware communication requires a desktop browser';
    }
    if (els.btnConnect) {
      els.btnConnect.innerHTML = icon('phone') + '<span>Desktop Required</span>';
      els.btnConnect.title = 'WebHID requires Google Chrome, Edge, or Brave on desktop';
    }

    // Bind mobile copy button
    const copyBtn = document.getElementById('btnCopyDesktopLink');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(window.location.href);
          showToast('Link copied', 'App URL copied to clipboard. Open it on your PC to configure hardware.', 'success');
        } catch {
          showToast('Link', window.location.href, 'info', 6000);
        }
      });
    }

    const mobileGuideBtn = document.getElementById('btnMobileOpenGuide');
    if (mobileGuideBtn) {
      mobileGuideBtn.addEventListener('click', () => switchTab('tab-guide'));
    }

  } else {
    document.body.classList.remove('is-mobile');
    if (env.status === 'UNSUPPORTED_BROWSER') {
      els.envCompatibilityWrap.innerHTML = `
        <div class="env-compatibility-banner unsupported-browser">
          <div class="env-banner-icon">${icon('globe', 26)}</div>
          <div class="env-banner-body">
            <div class="env-banner-badge browser-badge">Browser Unsupported</div>
            <h3 class="env-banner-title">WebHID is Not Supported in ${env.browserName}</h3>
            <p class="env-banner-desc">
              Your current browser does not support the <strong>WebHID standard</strong> required to communicate with the EvoFox Ronin 75% MCU. To customize RGB effects, underglow, and key remapping, please open this app in a WebHID-compatible browser:
            </p>
            <div class="browser-recommend-grid">
              <a href="https://www.google.com/chrome/" target="_blank" rel="noopener noreferrer" class="browser-chip">
                <span class="browser-chip-icon">${icon('globe', 20)}</span>
                <div class="browser-info">
                  <span class="browser-name">Google Chrome</span>
                  <span class="browser-status recommended">Recommended • Supported</span>
                </div>
                <span class="browser-arrow">${icon('external', 16)}</span>
              </a>
              <a href="https://www.microsoft.com/edge" target="_blank" rel="noopener noreferrer" class="browser-chip">
                <span class="browser-chip-icon">${icon('globe', 20)}</span>
                <div class="browser-info">
                  <span class="browser-name">Microsoft Edge</span>
                  <span class="browser-status">Windows Default • Supported</span>
                </div>
                <span class="browser-arrow">${icon('external', 16)}</span>
              </a>
              <a href="https://brave.com/" target="_blank" rel="noopener noreferrer" class="browser-chip">
                <span class="browser-chip-icon">${icon('globe', 20)}</span>
                <div class="browser-info">
                  <span class="browser-name">Brave Browser</span>
                  <span class="browser-status">Privacy-Focused • Supported</span>
                </div>
                <span class="browser-arrow">${icon('external', 16)}</span>
              </a>
              <a href="https://www.opera.com/" target="_blank" rel="noopener noreferrer" class="browser-chip">
                <span class="browser-chip-icon">${icon('globe', 20)}</span>
                <div class="browser-info">
                  <span class="browser-name">Opera / Opera GX</span>
                  <span class="browser-status">Gaming Browser • Supported</span>
                </div>
                <span class="browser-arrow">${icon('external', 16)}</span>
              </a>
            </div>
            <div class="env-banner-actions">
              <button class="btn-action-secondary" id="btnUnsupportedOpenGuide">
                ${icon('book')}<span>View Shortcuts Guide (Supported)</span>
              </button>
            </div>
          </div>
        </div>
      `;

      if (els.btnHeroConnect) {
        els.btnHeroConnect.innerHTML = icon('alert') + '<span>WebHID Unsupported</span>';
        els.btnHeroConnect.title = 'Please use Google Chrome, Microsoft Edge, or Brave';
      }
      if (els.btnConnect) {
        els.btnConnect.innerHTML = icon('alert') + '<span>Unsupported</span>';
        els.btnConnect.title = 'Please use Google Chrome, Microsoft Edge, or Brave';
      }

      const unsuppGuideBtn = document.getElementById('btnUnsupportedOpenGuide');
      if (unsuppGuideBtn) {
        unsuppGuideBtn.addEventListener('click', () => switchTab('tab-guide'));
      }

    } else {
      // DESKTOP_READY: nothing to warn about, so no banner (notices only appear when they matter)
      els.envCompatibilityWrap.innerHTML = '';
    }
  }
}

const CAT_DEFAULT_TAB = {
  keymap: 'tab-dashboard',
  lighting: 'tab-backlight',
  bridge: 'tab-special',
  settings: 'tab-settings'
};
const lastTabByCat = { ...CAT_DEFAULT_TAB };

function initSidebar() {
  els.navButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const tabId = btn.getAttribute('data-tab');
      switchTab(tabId);
    });
  });

  document.querySelectorAll('.deck-cat-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const cat = btn.dataset.cat;
      if (cat) switchTab(lastTabByCat[cat] || CAT_DEFAULT_TAB[cat] || 'tab-dashboard');
    });
  });

  // Dashboard Quick Access Navigation Cards
  document.querySelectorAll('.quick-nav-card').forEach(card => {
    card.addEventListener('click', () => {
      const tabId = card.getAttribute('data-jump');
      if (tabId) switchTab(tabId);
    });
  });
}

let _demoNoticeShown = false;
let _deckStageMode = 'preview';
let windowInTray = false;

function syncVisualizerLifecycle(tabId = state.activeTab) {
  if (document.hidden || windowInTray) {
    state.visualizerDashboard?.stop();
    state.visualizerBacklight?.stop();
    state.visualizerConnect?.stop();
    state.visualizerDeck?.stop();
    return;
  }
  const isConn = state.driver && state.driver.isConnected && state.driver.isOnline;
  const isDeck = document.documentElement.dataset.layout !== 'sidebar';
  const deckStageVisible = isDeck && tabId !== 'tab-settings';
  const nextDeckMode = tabId === 'tab-keymap' ? 'remap' : tabId === 'tab-customrgb' ? 'customrgb' : 'preview';

  if (isDeck && deckStageVisible && nextDeckMode !== _deckStageMode) {
    _deckStageMode = nextDeckMode;
    const deckStageEl = document.getElementById('keyboardStageDeck');
    if (deckStageEl) {
      renderKeyboardStage(deckStageEl, _deckStageMode);
      state.visualizerDeck?.refreshKeyElements();
    }
  }

  if (deckStageVisible && _deckStageMode === 'preview' && tabId !== 'tab-special') state.visualizerDeck?.start();
  else state.visualizerDeck?.stop();
  if (tabId === 'tab-special') updateBridgeStageHighlights();
  else clearBridgeStageHighlights();

  if (tabId === 'tab-dashboard') {
    if (isConn && !isDeck) {
      state.visualizerDashboard?.start();
      state.visualizerConnect?.stop();
    } else if (!isConn && !isDeck) {
      state.visualizerConnect?.start();
      state.visualizerDashboard?.stop();
    } else {
      state.visualizerDashboard?.stop();
      state.visualizerConnect?.stop();
    }
    state.visualizerBacklight?.stop();
  } else if (tabId === 'tab-backlight') {
    if (!isDeck) state.visualizerBacklight?.start();
    else state.visualizerBacklight?.stop();
    state.visualizerDashboard?.stop();
    state.visualizerConnect?.stop();
  } else {
    state.visualizerDashboard?.stop();
    state.visualizerBacklight?.stop();
    state.visualizerConnect?.stop();
  }
}

function switchTab(tabId) {
  const isConn = state.driver && state.driver.isConnected && state.driver.isOnline;
  const isHardwareTab = tabId === 'tab-backlight' || tabId === 'tab-customrgb' || tabId === 'tab-keymap' || tabId === 'tab-profiles';

  // Demo Mode: allow exploring all tabs without hardware; only warn once about USB writes.
  if (isHardwareTab && !isConn && !_demoNoticeShown) {
    _demoNoticeShown = true;
    showToast('Demo Mode', 'Exploring preview — connect your Ronin over USB (Fn + 5) to save changes to the keyboard.', 'info', 4500, { action: { label: 'Connect', onClick: handleConnect } });
  }

  state.activeTab = tabId;

  els.navButtons.forEach(b => {
    if (b.getAttribute('data-tab') === tabId) b.classList.add('active');
    else b.classList.remove('active');
  });

  els.tabPanes.forEach(p => {
    const on = p.id === tabId;
    p.classList.toggle('active', on);
    if (on) {
      // replay the page entrance
      p.classList.remove('is-entering');
      void p.offsetWidth;
      p.classList.add('is-entering');
    }
  });
  els.navButtons.forEach(b => b.setAttribute('aria-current', b.dataset.tab === tabId ? 'page' : 'false'));
  document.querySelector('.view-container')?.scrollTo({ top: 0 });

  if (VIEW_METADATA[tabId]) {
    els.viewHeading.textContent = VIEW_METADATA[tabId].title;
    els.viewSubheading.textContent = VIEW_METADATA[tabId].sub;
    const eb = document.getElementById('viewEyebrow');
    if (eb) eb.textContent = VIEW_METADATA[tabId].section;
    const cat = VIEW_METADATA[tabId].cat;
    if (cat) {
      lastTabByCat[cat] = tabId;
      if (els.sidebarNav) els.sidebarNav.dataset.activeCat = cat;
      document.querySelectorAll('.deck-cat-btn').forEach(b => b.classList.toggle('active', b.dataset.cat === cat));
    }
  }

  // Bridge lifecycle: poll only while Special is open; sync config on open.
  if (tabId === 'tab-special') {
    pollBridge(true);
    clearInterval(bridgeTimer);
    bridgeTimer = setInterval(() => {
      if (!document.hidden && !windowInTray) pollBridge(false);
    }, 3000);
  } else if (bridgeTimer) { clearInterval(bridgeTimer); bridgeTimer = null; }

  syncVisualizerLifecycle(tabId);

  // Auto Demo reset when switching away from lighting
  if (tabId !== 'tab-backlight' && state.autoDemoActive) {
    state.autoDemoActive = false;
    state.visualizerBacklight?.setAutoDemo(false);
    if (els.btnToggleAutoDemo) els.btnToggleAutoDemo.innerHTML = icon('play', 15) + '<span>Auto demo</span>';
  }
}

// Pause animation loop when browser tab is inactive to preserve battery & CPU
document.addEventListener('visibilitychange', () => {
  syncVisualizerLifecycle(state.activeTab);
});

// ==========================================================================
// Standardized 79-Key Matrix Visualizer Stage Renderer
// ==========================================================================
function renderKeyboardStage(stageEl, mode = 'preview') {
  if (!stageEl) return;
  // Same realistic Ronin as the welcome hero, scaled to the card (src/hero.css).
  stageEl.innerHTML = '';
  stageEl.classList.add('is-ronin');
  const scene = document.createElement('div');
  scene.className = `ronin-scene is-live is-${mode}`;
  const box = document.createElement('div');
  box.className = 'ronin-case';
  box.innerHTML = '<div class="ronin-plate"></div>';
  scene.appendChild(box);
  stageEl.appendChild(scene);

  const legendFor = (k) => {
    const o = state.remap.overrides[`${state.remap.layer}_${k.index}`];
    return mode === 'remap' && o ? o.name : undefined;
  };

  buildRoninBoard(box, { legendFor }).forEach(({ key, el: keyEl }) => {
    keyEl.classList.add('key-cap');
    keyEl.dataset.index = key.index;
    keyEl.dataset.code = key.code;
    const overrideKey = `${state.remap.layer}_${key.index}`;
    const displayName = state.remap.overrides[overrideKey] ? state.remap.overrides[overrideKey].name : key.name;
    keyEl.title = mode === 'remap' ? `${key.name} (#${key.index})` : key.name;

    // Preview Mode Key Clicks (affects simulated visualizer only, never writes to hardware)
    if (mode === 'preview') {
      keyEl.addEventListener('pointerdown', () => {
        const activeVis = state.activeTab === 'tab-dashboard' ? state.visualizerDashboard : state.visualizerBacklight;
        if (activeVis) activeVis.triggerKeyPress(key.index, key.x, key.y);
        if (state.visualizerDeck && state.visualizerDeck !== activeVis) state.visualizerDeck.triggerKeyPress(key.index, key.x, key.y);
        streamWorker?.postMessage({ type: 'press', index: key.index, x: key.x, y: key.y });
        streamNow();
      });

      const releasePreviewKey = () => {
        const activeVis = state.activeTab === 'tab-dashboard' ? state.visualizerDashboard : state.visualizerBacklight;
        if (activeVis) activeVis.triggerKeyRelease(key.index);
        if (state.visualizerDeck && state.visualizerDeck !== activeVis) state.visualizerDeck.triggerKeyRelease(key.index);
        streamWorker?.postMessage({ type: 'release', index: key.index });
      };
      keyEl.addEventListener('pointerup', releasePreviewKey);
      keyEl.addEventListener('pointerleave', releasePreviewKey);
      keyEl.addEventListener('pointercancel', releasePreviewKey);
    }

    // Custom RGB Designer Mode
    if (mode === 'customrgb') {
      // Official behaviour: unpainted keys are off; clicking a key that already has
      // the brush colour turns it off again.
      const paint = (hex) => {
        const off = !hex || hex.toUpperCase() === '#000000';
        keyEl.style.setProperty('--glow', off ? 'transparent' : hex);
        keyEl.style.setProperty('--lit', off ? '0' : '1');
        keyEl.classList.toggle('is-off', off);
      };
      paint(state.customRgb.keyColors[key.index]);

      // Drag painting: hold left button and sweep across keys. One history
      // entry per stroke; first key decides paint vs erase for the stroke.
      if (!stageEl._strokeBound) {
        stageEl._strokeBound = true;
        window.addEventListener('pointerup', () => { stageEl._paintStroke = null; });
      }
      const applyStroke = (erase) => {
        if (erase) { delete state.customRgb.keyColors[key.index]; paint('#000000'); }
        else { state.customRgb.keyColors[key.index] = state.customRgb.brushColor; paint(state.customRgb.brushColor); }
      };
      keyEl.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (!stageEl._paintStroke) state.customRgb.history.push({ ...state.customRgb.keyColors });
        const cur = (state.customRgb.keyColors[key.index] || '#000000').toUpperCase();
        stageEl._paintStroke = { erase: cur === state.customRgb.brushColor.toUpperCase() };
        applyStroke(stageEl._paintStroke.erase);
      });
      keyEl.addEventListener('pointerover', () => {
        if (stageEl._paintStroke) applyStroke(stageEl._paintStroke.erase);
      });
    }

    // Remap Mode Key Selection
    if (mode === 'remap') {
      const lockReason = isRemapLocked(key);
      if (lockReason) { keyEl.classList.add('key-locked'); keyEl.title = lockReason; }
      keyEl.addEventListener('click', () => {
        stageEl.querySelectorAll('.key-cap').forEach(k => k.classList.remove('key-selected'));
        keyEl.classList.add('key-selected');
        state.remap.activeKey = key;

        if (els.inspectorKeyName) els.inspectorKeyName.textContent = key.name;
        if (els.inspectorKeyIndex) els.inspectorKeyIndex.textContent = `Key #${key.index} · code 0x${key.code.toString(16).toUpperCase()}`;
        if (els.inspectorCurrentBinding) els.inspectorCurrentBinding.textContent = `Does: ${displayName}`;
      });
    }

  });
}

// Colour presets for the selected effect: the 8 colours, or the 8 gradients
// for Float. Both go into the same byte, so switching keeps the index.
function renderPalette() {
  const box = els.colorPaletteContainer;
  if (!box) return;
  const mode = BACKLIGHT_MODES.find(m => m.id === state.backlight.mode);
  const list = mode?.hasGradient ? GRADIENT_PALETTE : COLOR_PALETTE;
  if (els.paletteLabel) els.paletteLabel.textContent = mode?.hasGradient ? 'Gradient' : 'Colour';
  box.innerHTML = '';
  box.classList.toggle('is-gradient', !!mode?.hasGradient);
  list.forEach(c => {
    const dot = document.createElement('div');
    dot.className = `swatch-circle ${c.index === state.backlight.colorIndex ? 'selected' : ''}`;
    dot.style.background = c.hex;
    dot.title = c.name;
    dot.setAttribute('aria-label', c.name);
    dot.setAttribute('aria-pressed', String(c.index === state.backlight.colorIndex));
    dot.addEventListener('click', () => {
      state.backlight.colorIndex = c.index;
      box.querySelectorAll('.swatch-circle').forEach(d => { d.classList.remove('selected'); d.setAttribute('aria-pressed', 'false'); });
      dot.classList.add('selected');
      dot.setAttribute('aria-pressed', 'true');
      triggerHardwareSync();
    });
    box.appendChild(dot);
  });
}

// Show only the controls the selected effect really accepts (official flags).
function applyModeCapabilities(modeId) {
  const m = BACKLIGHT_MODES.find(x => x.id === modeId);
  if (!m) return;
  const show = (el, on) => { if (el) el.hidden = !on; };
  show(els.fieldPalette, m.hasColor || m.hasGradient);
  show(els.fieldBrightness, m.hasBrightness);
  const isAudio = modeId === 904 || modeId === 29;
  show(els.fieldAudioSource, isAudio);
  show(els.fieldEq, isAudio);
  show(els.fieldEqSens, isAudio);
  show(els.fieldEqColor, isAudio);
  show(els.fieldEqBeat, isAudio);
  show(els.fieldDirection, !!m.hasDir);
  show(document.getElementById('fieldSnakePad'), modeId === 914);
  show(els.fieldSpeed, m.hasSpeed);
  const notes = [];
  if (m.id === 23) notes.push('Paint the colours in the Custom RGB tab.');
  else if (m.id === 21) notes.push('The backlight is off. Pick any effect to turn it back on.');
  else {
    if (!m.hasColor && !m.hasGradient) notes.push('This effect uses its own colours.');
    if (!m.hasSpeed) notes.push('This effect has no speed setting.');
  }
  if (els.modeCapsHint) els.modeCapsHint.textContent = notes.join(' ');
  renderPalette();
}

// ==========================================================================
// Welcome hero + live previews: the real Ronin (src/hero.css)
// ==========================================================================
// Legends exactly as printed on the Ronin (live top-down photo).
const HERO_LEGEND = {
  ESC: 'Esc', '~': '`~', 1: '1!', 2: '2@', 3: '3#', 4: '4$', 5: '5%', 6: '6^', 7: '7&', 8: '8*', 9: '9(', 0: '0)',
  '-': '-_', '+': '=+', Backspace: '←', '[': '[{', ']': ']}', '\\': '\\|', ';': ';:', "'": '\'"',
  '<': ',<', '>': '.>', '?': '/?', Caps: 'Caps', 'R-Shift': 'Shift', 'R-Alt': 'Alt'
};
// Grey keycaps: number row and letter block. Everything else is black.
const HERO_GREY = new Set(['~', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '+', 'Backspace',
  'Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P', '[', ']', '\\',
  'A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', ';', "'",
  'Z', 'X', 'C', 'V', 'B', 'N', 'M', '<', '>', '?']);
// Small secondary legends (Fn functions, OS modifiers).
const S = (d) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const SUN = '<circle cx="8" cy="8" r="2.4"/><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1"/>';
const SPK = '<path d="M2.5 6h2.2L8 3.5v9L4.7 10H2.5z"/>';
const HERO_SUB = {
  F1: S('<circle cx="8" cy="8" r="2.4"/><path d="M8 3v1M8 12v1M3 8h1M12 8h1"/>'),
  F2: S(SUN),
  F3: S('<circle cx="7" cy="7" r="3.6"/><path d="M9.8 9.8 13 13"/>'),
  F7: S('<path d="M4 4v8M12 4 6.5 8 12 12z"/>'),
  F8: S('<path d="M3 4l5 4-5 4zM10.5 4v8M13 4v8"/>'),
  F9: S('<path d="M2.5 4l4.5 4-4.5 4zM7.5 4l4.5 4-4.5 4zM13.5 4v8"/>'),
  F10: S('<circle cx="8" cy="8" r="5.5"/><path d="M4.2 4.2l7.6 7.6"/>'),
  F11: S(SPK + '<path d="M10.5 8h3.5"/>'),
  F12: S(SPK + '<path d="M10.5 8h3.5M12.25 6.25v3.5"/>'),
  Del: S(SUN + '<path d="M2.5 13.5l11-11"/>'),
  '\\': S(SUN), '↑': S(SUN), '↓': S(SUN), '←': S(SUN), '→': S(SUN),
  Ctrl: '^', Win: '⌥', Alt: '⌘', 'R-Alt': '⌘', PgUp: 'Home', PgDn: 'End', Enter: '↵',
  F4: S('<circle cx="8" cy="8" r="4.4"/><path d="M8 5.4a2.6 2.6 0 1 1-2.6 2.6M8 5.4a2.6 2.6 0 0 1 2.6 2.6"/>'),
  F5: S('<rect x="2.5" y="4" width="11" height="8" rx="1.6" stroke-dasharray="2.6 2"/><path d="M5.5 8h5"/>'),
  F6: S('<rect x="2.5" y="5.5" width="7" height="7" rx="1.4"/><rect x="6.5" y="3.5" width="7" height="7" rx="1.4"/>')
};
let heroState = 'idle';
let heroTimer = null;

// Static rainbow per key (diagonal, like the keyboard's default effect).
// Hardware RGB colour = user content, so it is computed here, not themed.
function heroGlow(x, y) {
  const hue = Math.round((x * 23 + y * 38) % 360);
  return `hsl(${hue} 95% 60%)`;
}

// Build the real Ronin into a .ronin-case: keycaps (black + grey, legends and
// sub-legends as printed), volume knob, EVOFOX plate, lock LEDs, OS switch.
// Returns [{ key, el }] so callers can wire clicks (stages) or leave it static (hero).
function buildRoninBoard(box, { legendFor } = {}) {
  const frag = document.createDocumentFragment();
  const out = [];
  KEYBOARD_LAYOUT.forEach((k) => {
    const el = document.createElement('span');
    el.className = 'rk'
      + (HERO_GREY.has(k.name) ? ' is-grey' : '')
      + (k.w >= 1.5 ? ' is-wide' : '')
      + (k.name === 'Space' ? ' is-space' : '')
      + (['↑', '↓', '←', '→', 'Backspace'].includes(k.name) ? ' is-arrow' : '')
      + (['Del', 'PgUp', 'PgDn', 'Enter'].includes(k.name) ? ' rk-sub-accent' : '');
    el.style.cssText = `--x:${k.x};--y:${k.y};--w:${k.w};--h:${k.h || 1};--glow:${heroGlow(k.x + k.w / 2, k.y)}`;
    const main = document.createElement('b');
    const custom = legendFor?.(k);
    main.textContent = custom ?? (k.name === 'Space' ? '' : (HERO_LEGEND[k.name] ?? k.name));
    el.appendChild(main);
    const sub = custom ? null : HERO_SUB[k.name];
    if (sub) {
      const i = document.createElement('i');
      const isSvg = sub.startsWith('<svg');
      i.className = isSvg ? 'rk-sub is-icon' : 'rk-sub';
      if (isSvg) i.innerHTML = sub; else i.textContent = sub;
      el.appendChild(i);
    }
    frag.appendChild(el);
    out.push({ key: k, el });
  });
  const knob = document.createElement('span');
  knob.className = 'rk-knob';
  knob.title = 'Volume roller: scroll to turn, click to press';
  let knobOffset = 0, knobRollTimer = null;
  knob.addEventListener('wheel', (e) => {
    e.preventDefault();
    knobOffset += e.deltaY > 0 ? -4 : 4;
    knob.style.setProperty('--knob-offset', `${knobOffset}px`);
    knob.classList.add('is-rolling');
    clearTimeout(knobRollTimer);
    knobRollTimer = setTimeout(() => knob.classList.remove('is-rolling'), 160);
  }, { passive: false });
  knob.addEventListener('pointerdown', () => {
    knob.classList.add('is-pressed');
  });
  const releaseKnob = () => knob.classList.remove('is-pressed');
  knob.addEventListener('pointerup', releaseKnob);
  knob.addEventListener('pointerleave', releaseKnob);
  const logo = document.createElement('span');
  logo.className = 'rk-logo';
  logo.innerHTML = '<i class="rk-fox"></i><span>EVOFOX</span><span class="rk-logo-sub">RONIN WIRELESS</span>';
  const lock = S('<rect x="4" y="7.5" width="8" height="6" rx="1.2"/><path d="M5.8 7.5V5.6a2.2 2.2 0 0 1 4.4 0v1.9"/>');
  const leds = document.createElement('span');
  leds.className = 'rk-leds';
  leds.title = 'Caps Lock and Win Lock lights';
  leds.innerHTML = `<span class="dot"></span>${lock}${lock}<span class="dot"></span>`;
  const os = document.createElement('span');
  os.className = 'rk-os';
  os.title = 'Windows / macOS switch';
  os.innerHTML = '<i class="rk-win"></i><span class="rk-toggle"></span><i class="rk-mac">⌘</i>';
  frag.append(knob, logo, leds, os);
  box.appendChild(frag);
  return out;
}

function renderRoninHero() {
  const box = document.getElementById('roninCase');
  if (!box || box.dataset.ready) return;
  box.dataset.ready = '1';
  buildRoninBoard(box);
}

const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// idle | waiting | connected | unplugged | error.  link: 'usb' | 'rf'
function setHeroState(next, { link, fromSeated = false } = {}) {
  const scene = els.roninScene;
  if (!scene) return;
  clearTimeout(heroTimer);
  if (link) scene.dataset.link = link;
  if (fromSeated && !prefersReducedMotion()) {
    // Start from "plugged in" without animating, then play the change.
    scene.classList.add('no-anim');
    scene.dataset.state = 'connected';
    void scene.offsetWidth;
    scene.classList.remove('no-anim');
    requestAnimationFrame(() => requestAnimationFrame(() => { scene.dataset.state = next; }));
  } else {
    scene.dataset.state = next;
  }
  heroState = next;
  if (next === 'error') heroTimer = setTimeout(() => { if (heroState === 'error') setHeroState('idle'); }, 1800);
}

function renderKeyboards() {
  renderKeyboardStage(els.keyboardStageDashboard, 'preview');
  const deckStageEl = document.getElementById('keyboardStageDeck');
  if (deckStageEl) renderKeyboardStage(deckStageEl, _deckStageMode);
  renderKeyboardStage(els.keyboardStageBacklight, 'preview');
  renderKeyboardStage(els.keyboardStageRemap, 'remap');
  renderKeyboardStage(els.keyboardStageCustomRgb, 'customrgb');
  
  if (!state.visualizerBacklight) {
    state.visualizerBacklight = new KeyboardLightingVisualizer(els.keyboardStageBacklight, KEYBOARD_LAYOUT);
  } else {
    state.visualizerBacklight.refreshKeyElements();
  }

  if (!state.visualizerDashboard) {
    state.visualizerDashboard = new KeyboardLightingVisualizer(els.keyboardStageDashboard, KEYBOARD_LAYOUT);
    if (state.driver && state.driver.isConnected) {
      state.visualizerDashboard.start();
    }
  } else {
    state.visualizerDashboard.refreshKeyElements();
  }

  if (deckStageEl && !state.visualizerDeck) {
    state.visualizerDeck = new KeyboardLightingVisualizer(deckStageEl, KEYBOARD_LAYOUT);
  } else if (state.visualizerDeck) {
    state.visualizerDeck.refreshKeyElements();
  }

  syncVisualizerLifecycle(state.activeTab);
  triggerHardwareSync({ write: false });   // render only; never write just because we redrew
}

// Deck layout: "Read Config" re-reads keyboard state into the preview/session.
document.getElementById('btnReadConfig')?.addEventListener('click', async () => {
  if (!state.driver?.isConnected) {
    showToast('Connect first', 'Plug in over USB (Fn + 5), then Read Config.', 'warning');
    return;
  }
  try {
    await state.driver.refreshDeviceStatus();
    triggerHardwareSync({ write: false });
    showToast('Config read', `Keyboard re-read — FW ${state.driver.firmwareVersion}.`, 'success');
  } catch (e) {
    showToast("Couldn't read config", e.message, 'error');
  }
});

// ==========================================================================
// Physical Keystroke Feedback Listener (Preview testing only)
// ==========================================================================
function initInteractiveKeystrokes() {
  const codeMap = {
    Escape: 41, F1: 58, F2: 59, F3: 60, F4: 61, F5: 62, F6: 63, F7: 64, F8: 65, F9: 66, F10: 67, F11: 68, F12: 69, Delete: 76,
    Backquote: 53, Digit1: 30, Digit2: 31, Digit3: 32, Digit4: 33, Digit5: 34, Digit6: 35, Digit7: 36, Digit8: 37, Digit9: 38, Digit0: 39, Minus: 45, Equal: 46, Backspace: 42,
    Tab: 43, KeyQ: 20, KeyW: 26, KeyE: 8, KeyR: 21, KeyT: 23, KeyY: 28, KeyU: 24, KeyI: 12, KeyO: 18, KeyP: 19, BracketLeft: 47, BracketRight: 48, Backslash: 49,
    CapsLock: 57, KeyA: 4, KeyS: 22, KeyD: 7, KeyF: 9, KeyG: 10, KeyH: 11, KeyJ: 13, KeyK: 14, KeyL: 15, Semicolon: 51, Quote: 52, Enter: 40, PageUp: 75,
    ShiftLeft: 225, KeyZ: 29, KeyX: 27, KeyC: 6, KeyV: 25, KeyB: 5, KeyN: 17, KeyM: 16, Comma: 54, Period: 55, Slash: 56, ShiftRight: 229, ArrowUp: 82, PageDown: 78,
    ControlLeft: 224, MetaLeft: 227, AltLeft: 226, Space: 44, AltRight: 230, ArrowLeft: 80, ArrowDown: 81, ArrowRight: 79
  };

  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
    const hidCode = codeMap[e.code];
    if (hidCode) {
      const keyObj = KEYBOARD_LAYOUT.find(k => k.code === hidCode);
      if (keyObj) {
        if (state.activeTab === 'tab-backlight' && state.visualizerBacklight) {
          state.visualizerBacklight.triggerKeyPress(keyObj.index, keyObj.x, keyObj.y);
        } else if (state.activeTab === 'tab-dashboard' && state.visualizerDashboard) {
          state.visualizerDashboard.triggerKeyPress(keyObj.index, keyObj.x, keyObj.y);
        }
        if (state.visualizerDeck) state.visualizerDeck.triggerKeyPress(keyObj.index, keyObj.x, keyObj.y);
        streamWorker?.postMessage({ type: 'press', index: keyObj.index, x: keyObj.x, y: keyObj.y });
        streamNow();
      }
    }
  });

  window.addEventListener('keyup', (e) => {
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
    const hidCode = codeMap[e.code];
    if (hidCode) {
      const keyObj = KEYBOARD_LAYOUT.find(k => k.code === hidCode);
      if (keyObj) {
        if (state.activeTab === 'tab-backlight' && state.visualizerBacklight) {
          state.visualizerBacklight.triggerKeyRelease(keyObj.index);
        } else if (state.activeTab === 'tab-dashboard' && state.visualizerDashboard) {
          state.visualizerDashboard.triggerKeyRelease(keyObj.index);
        }
        if (state.visualizerDeck) state.visualizerDeck.triggerKeyRelease(keyObj.index);
        streamWorker?.postMessage({ type: 'release', index: keyObj.index });
      }
    }
  });
}

// ==========================================================================
// Control Listeners (RGB, Underglow, Presets, Settings)
// ==========================================================================
function updateLiveSyncHint() {
  const h = document.getElementById('liveSyncHint');
  if (h) h.textContent = state.liveSync ? 'Your keyboard follows every change' : 'Preview only. Press Apply to send';
}

// Level sliders show their filled part (CSS reads --pct).
function paintRanges(root = document) {
  root.querySelectorAll('input[type="range"]').forEach(r => {
    const min = +r.min || 0, max = +r.max || 100;
    r.style.setProperty('--pct', `${((+r.value - min) / (max - min)) * 100}%`);
  });
}
document.addEventListener('input', (e) => { if (e.target.matches?.('input[type="range"]')) paintRanges(e.target.parentElement); });

function initControls() {
  // Live Sync Toggle
  if (els.checkLiveSync) {
    els.checkLiveSync.addEventListener('change', () => {
      state.liveSync = els.checkLiveSync.checked;
      saveSession();
      updateLiveSyncHint();
      showToast(state.liveSync ? 'Live Sync on' : 'Live Sync off', state.liveSync ? 'Your keyboard follows every change.' : 'Changes stay in the preview until you press Apply.', 'info', 2500);
      if (state.liveSync) triggerHardwareSync();
    });
  els.checkStreamFx?.addEventListener('change', () => {
    state.streamFx = els.checkStreamFx.checked;
    saveSession();
    triggerHardwareSync();
  });
  els.lightCustomColor?.addEventListener('input', () => {
    state.backlight.customColor = els.lightCustomColor.value;
    state.backlight.colorIndex = 8;
    if (els.lightCustomHex) els.lightCustomHex.value = state.backlight.customColor.toUpperCase();
    renderPalette();
    triggerHardwareSync();
  });
  const commitLightHex = () => {
    const v = (els.lightCustomHex?.value || '').trim();
    if (/^#?[0-9a-f]{6}$/i.test(v)) {
      const hex = (v.startsWith('#') ? v : '#' + v).toLowerCase();
      if (els.lightCustomColor) els.lightCustomColor.value = hex;
      els.lightCustomColor?.dispatchEvent(new Event('input', { bubbles: true }));
    } else if (els.lightCustomHex) {
      els.lightCustomHex.value = (state.backlight.customColor || '#6d9bff').toUpperCase();
    }
  };
  els.lightCustomHex?.addEventListener('change', commitLightHex);
  els.lightCustomHex?.addEventListener('keydown', (e) => { if (e.key === 'Enter') commitLightHex(); });
  els.selectDirection?.addEventListener('change', () => {
    state.backlight.direction = parseInt(els.selectDirection.value, 10);
    state.backlight._directionExplicit = true;
    saveSession();
    triggerHardwareSync();
  });
  document.querySelectorAll('.eq-color-btn').forEach(b => b.addEventListener('click', () => {
    state.eqColor = b.dataset.eqcolor;
    document.querySelectorAll('.eq-color-btn').forEach(x => x.classList.toggle('on', x === b));
    saveSession();
    triggerHardwareSync({ write: false });
  }));
  els.eqBeatRange?.addEventListener('input', () => {
    state.eqBeat = Math.max(0, Math.min(1, (parseInt(els.eqBeatRange.value, 10) || 0) / 100));
    if (els.eqBeatVal) els.eqBeatVal.textContent = `${Math.round(state.eqBeat * 100)}%`;
    saveSession();
    triggerHardwareSync({ write: false });
  });
  els.streamFpsRange?.addEventListener('input', () => {
    state.streamFps = Math.max(5, Math.min(60, parseInt(els.streamFpsRange.value, 10) || 30));
    if (els.streamFpsVal) els.streamFpsVal.textContent = `${state.streamFps} fps`;
    saveSession();
    if (state._streamTimer) { clearInterval(state._streamTimer); state._streamTimer = null; triggerHardwareSync({ write: false }); }
  });
  document.querySelectorAll('.audio-source-btn').forEach(b => b.addEventListener('click', () => {
    state.audioSource = b.dataset.src;
    document.querySelectorAll('.audio-source-btn').forEach(x => x.classList.toggle('on', x === b));
    if (state.audioStream) { state.audioStream.getTracks().forEach(tr => tr.stop()); state.audioStream = null; [state.visualizerBacklight, state.visualizerDashboard, state.visualizerDeck].forEach(v => { if (v) v.micAnalyser = null; }); }
    saveSession();
    triggerHardwareSync({ write: false });
  }));
  els.btnOpenSpecial?.addEventListener('click', () => switchTab('tab-special'));
  els.btnBridgeRecheck?.addEventListener('click', async () => { await pollBridge(true); showToast(bridgeOnline ? 'Bridge connected' : 'Bridge offline', bridgeOnline ? 'Controls synced from the running bridge.' : 'Start it: python3 ~/ronin-software/native/ronin-bridge.py', bridgeOnline ? 'success' : 'warning', 4000); });
  els.swSpecialSocd?.addEventListener('change', () => { state.special.socdEnabled = !!els.swSpecialSocd.checked; saveSession(); queueBridgePost(); });
  els.inputSpecialSocdPairs?.addEventListener('input', () => { state.socdPairs = els.inputSpecialSocdPairs.value; saveSession(); refreshSocdPicker(); queueBridgePost(); });
  els.toggleSpecialAudio?.addEventListener('change', async () => {
    const on = !!els.toggleSpecialAudio.checked;
    const invoke = tauriInvoke();
    if (invoke) {
      try {
        if (on) {
          await invoke('audio_start');
          state.audioSource = 'native';
          if (els.specialAudioStatus) els.specialAudioStatus.textContent = 'Live';
          showToast('System Audio On', 'Audio wave now listens to system output.', 'success');
        } else {
          await invoke('audio_stop');
          teardownAudio();
          state.audioSource = 'sim';
          if (els.specialAudioStatus) els.specialAudioStatus.textContent = 'Off';
          showToast('System Audio Off', 'Stopped system audio listening.', 'info');
        }
        document.querySelectorAll('.audio-source-btn').forEach(x => x.classList.toggle('on', x.dataset.src === state.audioSource));
        saveSession();
        triggerHardwareSync({ write: false });
      } catch (err) {
        els.toggleSpecialAudio.checked = false;
        if (els.specialAudioStatus) els.specialAudioStatus.textContent = 'Unavailable';
        showToast('Audio capture failed', String(err), 'warning');
      }
      return;
    }
    if (on) {
      state.audioSource = 'native';
      if (els.specialAudioStatus) els.specialAudioStatus.textContent = 'Connecting…';
      await acquireAudio();
      if (els.specialAudioStatus) els.specialAudioStatus.textContent = state._audioWs ? 'Live' : 'Offline';
    } else {
      teardownAudio();
      state.audioSource = 'sim';
      if (els.specialAudioStatus) els.specialAudioStatus.textContent = 'Off';
    }
    document.querySelectorAll('.audio-source-btn').forEach(x => x.classList.toggle('on', x.dataset.src === state.audioSource));
    saveSession();
    triggerHardwareSync({ write: false });
  });
  els.btnSpecialAudioUse?.addEventListener('click', () => {
    if (els.toggleSpecialAudio && !els.toggleSpecialAudio.checked) {
      els.toggleSpecialAudio.checked = true;
      els.toggleSpecialAudio.dispatchEvent(new Event('change'));
    } else {
      document.querySelector('.audio-source-btn[data-src="native"]')?.click();
    }
    switchTab('tab-backlight');
  });
  els.swSpecialRepeat?.addEventListener('change', () => { state.special.repeatEnabled = !!els.swSpecialRepeat.checked; saveSession(); queueBridgePost(); });
  els.rangeSpecialRepeatDelay?.addEventListener('input', () => {
    state.special.repeatDelay = Math.max(150, Math.min(1000, parseInt(els.rangeSpecialRepeatDelay.value, 10) || 400));
    if (els.valSpecialRepeatDelay) els.valSpecialRepeatDelay.textContent = `${state.special.repeatDelay} ms`;
    saveSession(); queueBridgePost();
  });
  els.rangeSpecialRepeatRate?.addEventListener('input', () => {
    state.special.repeatRate = Math.max(5, Math.min(60, parseInt(els.rangeSpecialRepeatRate.value, 10) || 30));
    if (els.valSpecialRepeatRate) els.valSpecialRepeatRate.textContent = `${state.special.repeatRate} /s`;
    saveSession(); queueBridgePost();
  });
  els.swSpecialMouse?.addEventListener('change', () => { state.special.mouseEnabled = !!els.swSpecialMouse.checked; saveSession(); queueBridgePost(); });
  els.selectSpecialMouseKey?.addEventListener('change', () => { state.special.mouseKey = els.selectSpecialMouseKey.value; saveSession(); queueBridgePost(); });
  els.rangeSpecialMouseSpeed?.addEventListener('input', () => {
    state.special.mouseSpeed = Math.max(4, Math.min(30, parseInt(els.rangeSpecialMouseSpeed.value, 10) || 12));
    if (els.valSpecialMouseSpeed) els.valSpecialMouseSpeed.textContent = String(state.special.mouseSpeed);
    saveSession(); queueBridgePost();
  });
  els.selectSpecialSwapPreset?.addEventListener('change', () => { state.special.swapPreset = els.selectSpecialSwapPreset.value; saveSession(); queueBridgePost(); });
  els.checkSocdReminder?.addEventListener('change', () => {
    state.socdReminder = !!els.checkSocdReminder.checked;
    if (els.socdChip) els.socdChip.hidden = !state.socdReminder;
    saveSession();
    if (state.socdReminder) showToast('SOCD reminder on', 'Run the bridge in a terminal (see Special Features).', 'info', 3500);
  });
  const socdChanged = () => { saveSession(); refreshSocdPicker(); queueBridgePost(); };
  els.selectSocdMode?.addEventListener('change', () => { state.socdMode = els.selectSocdMode.value; socdChanged(); });
  els.selectKnobMode?.addEventListener('change', () => { state.knobMode = els.selectKnobMode.value; socdChanged(); });
  els.selectKnobPress?.addEventListener('change', () => { state.knobPress = els.selectKnobPress.value; socdChanged(); });
  els.inputKnobPressExpr?.addEventListener('input', () => { state.knobPressExpr = els.inputKnobPressExpr.value; socdChanged(); });
  els.inputKnobUp?.addEventListener('input', () => { state.knobUp = els.inputKnobUp.value; socdChanged(); });
  els.inputKnobDown?.addEventListener('input', () => { state.knobDown = els.inputKnobDown.value; socdChanged(); });
  els.btnCopySocdCommand?.addEventListener('click', async () => {
    const cmd = buildSocdCommand();
    try { await navigator.clipboard.writeText(cmd); showToast('Command copied', 'Restart the daemon with it to apply.', 'info', 3000); }
    catch { showToast('Copy failed — command:', cmd, 'info', 6000); }
  });
  document.querySelectorAll('.eq-mode-btn').forEach(b => b.addEventListener('click', () => {
    state.eqMode = b.dataset.eq;
    document.querySelectorAll('.eq-mode-btn').forEach(x => x.classList.toggle('on', x === b));
    saveSession();
    triggerHardwareSync({ write: false });
  }));
  els.eqSensRange?.addEventListener('input', () => {
    state.eqSensitivity = Math.max(0.25, Math.min(3, (parseInt(els.eqSensRange.value, 10) || 100) / 100));
    if (els.eqSensVal) els.eqSensVal.textContent = `${Math.round(state.eqSensitivity * 100)}%`;
    saveSession();
    triggerHardwareSync({ write: false });
  });
  document.querySelectorAll('.reactive-bg-btn').forEach(b => b.addEventListener('click', () => {
    state.reactiveBg = b.dataset.bg;
    document.querySelectorAll('.reactive-bg-btn').forEach(x => x.classList.toggle('on', x === b));
    saveSession();
    triggerHardwareSync({ write: false });
  }));
  }

  // Populate Categorized Backlight Modes (Grouped with optgroup)
  const modeGroups = [
    {
      label: 'Continuous Waves & Streams',
      modes: BACKLIGHT_MODES.filter(m => !m.isReactive && m.id !== 7 && m.id !== 8 && m.id !== 21 && m.id !== 23)
    },
    {
      label: 'Key-Reactive (Click or Type to Trigger)',
      modes: BACKLIGHT_MODES.filter(m => m.isReactive)
    },
    {
      label: 'Solid, Pulsing & Ambient',
      modes: BACKLIGHT_MODES.filter(m => !m.isReactive && (m.id === 7 || m.id === 8 || m.id === 21 || m.id === 23))
    }
  ];

  // Mode tiles use the 8 lighting-mode icon families from icons.js (MODE_ICON).

  els.lightModeSelect.innerHTML = '';
  modeGroups.forEach(g => {
    const optGroup = document.createElement('optgroup');
    optGroup.label = g.label;
    g.modes.forEach(mode => {
      const opt = document.createElement('option');
      opt.value = mode.id;
      opt.textContent = `${mode.id}: ${mode.name}`;
      optGroup.appendChild(opt);
    });
    els.lightModeSelect.appendChild(optGroup);
  });

  // Render the visual effect picker (all of the Ronin's effects)
  if (els.modePickerGrid) {
    els.modePickerGrid.innerHTML = '';
    const catOf = (m) => m.isReactive ? 'reactive' : ([7, 8, 21, 23].includes(m.id) ? 'ambient' : 'waves');
    BACKLIGHT_MODES.forEach(m => {
      const tile = document.createElement('div');
      tile.className = `mode-tile ${m.id === state.backlight.mode ? 'active' : ''}`;
      tile.setAttribute('data-mode-id', m.id);
      tile.dataset.cat = catOf(m);
      tile.setAttribute('role', 'option');
      tile.setAttribute('aria-selected', String(m.id === state.backlight.mode));
      tile.innerHTML = `
        <span class="mode-tile-icon">${icon(MODE_ICON[m.id] || 'bulb', 18)}</span>
        <span class="mode-tile-name">${m.name}</span>
        ${m.isReactive ? '<span class="mode-tile-tag">Reactive</span>' : ''}
      `;
      tile.title = `${m.name}: ${m.desc}`;
      tile.addEventListener('click', () => {
        state.backlight.mode = m.id;
        if (els.lightModeSelect) els.lightModeSelect.value = m.id;
        updateModeGuide(m.id);
        triggerHardwareSync();
      });
      els.modePickerGrid.appendChild(tile);
    });
  }

  function updateModeGuide(modeId) {
    const modeObj = BACKLIGHT_MODES.find(m => m.id === modeId);
    if (!modeObj) return;
    els.lightModeDesc.textContent = modeObj.desc;
    applyModeCapabilities(modeId);

    // Highlight active tile in modePickerGrid
    if (els.modePickerGrid) {
      els.modePickerGrid.querySelectorAll('.mode-tile').forEach(tile => {
        const on = parseInt(tile.getAttribute('data-mode-id'), 10) === modeId;
        tile.classList.toggle('active', on);
        tile.setAttribute('aria-selected', String(on));
      });
    }
    const nowIcon = document.getElementById('rgbNowIcon');
    if (nowIcon) {
      nowIcon.innerHTML = icon(MODE_ICON[modeId] || 'bulb', 22);
      nowIcon.classList.remove('is-bumped'); void nowIcon.offsetWidth; nowIcon.classList.add('is-bumped');
    }

    // Reactive notice & auto demo button
    if (modeObj.isReactive) {
      if (els.reactiveGuideBar) els.reactiveGuideBar.style.display = 'flex';
      if (els.reactiveGuideText) els.reactiveGuideText.textContent = `${modeObj.name} reacts to typing. Press keys on your keyboard, or click keys in the preview.`;
    } else {
      if (els.reactiveGuideBar) els.reactiveGuideBar.style.display = 'none';
      if (state.autoDemoActive) {
        state.autoDemoActive = false;
        state.visualizerBacklight?.setAutoDemo(false);
        if (els.btnToggleAutoDemo) els.btnToggleAutoDemo.innerHTML = icon('play', 15) + '<span>Auto demo</span>';
      }
    }
  }

  updateModeGuideRef = updateModeGuide;

  // Effect filters (All / Waves / Reactive / Solid & more)
  document.querySelectorAll('#effectFilters .effect-filter').forEach(btn => {
    btn.addEventListener('click', () => {
      const cat = btn.dataset.cat;
      document.querySelectorAll('#effectFilters .effect-filter').forEach(b => {
        const on = b === btn; b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', String(on));
      });
      els.modePickerGrid?.querySelectorAll('.mode-tile').forEach(t => { t.hidden = cat !== 'all' && t.dataset.cat !== cat; });
    });
  });

  els.lightModeSelect.addEventListener('change', () => {
    state.backlight.mode = parseInt(els.lightModeSelect.value, 10);
    updateModeGuide(state.backlight.mode);
    triggerHardwareSync();
  });
  updateModeGuide(state.backlight.mode);

  // Auto Demo Toggle Button
  if (els.btnToggleAutoDemo) {
    els.btnToggleAutoDemo.addEventListener('click', () => {
      state.autoDemoActive = !state.autoDemoActive;
      state.visualizerBacklight?.setAutoDemo(state.autoDemoActive);
      els.btnToggleAutoDemo.innerHTML = state.autoDemoActive ? icon('pause', 15) + '<span>Pause demo</span>' : icon('play', 15) + '<span>Auto demo</span>';
      showToast('Auto demo', state.autoDemoActive ? 'Simulated keypress demo active.' : 'Auto Demo paused.', 'info', 2000);
    });
  }

  // Sliders
  els.sliderBrightness.addEventListener('input', () => {
    state.backlight.brightness = parseInt(els.sliderBrightness.value, 10);
    els.valBrightness.textContent = Math.round((state.backlight.brightness - 1) / 4 * 100) + '%';
    triggerHardwareSync();
  });

  els.sliderSpeed.addEventListener('input', () => {
    state.backlight.speed = parseInt(els.sliderSpeed.value, 10);
    els.valSpeed.textContent = Math.round((state.backlight.speed - 1) / 4 * 100) + '%';
    triggerHardwareSync();
  });

  // Colour / gradient swatches are drawn by renderPalette() (mode-aware).
  renderPalette();

  // Manual Apply Backlight Effect
  els.btnApplyLight.addEventListener('click', async () => {
    if (!state.driver.isConnected) {
      showToast('Connect your keyboard first', 'Plug in the cable or receiver, then click Connect.', 'warning');
      return;
    }
    if (!state.driver.isOnline) {
      showToast('Keyboard is on Bluetooth', 'The receiver is plugged in, but the keyboard is on Bluetooth. Press Fn + 4 to switch to 2.4 GHz.', 'warning', 7000);
      return;
    }
    await runHardwareWrite(els.btnApplyLight, async () => {
      await state.driver.setLightMode(state.backlight);
      state.verifiedHwLightMode = state.backlight.mode;
      updateLightingStateBar();
    }, { success: ['Lighting applied', 'Your keyboard now shows the selected effect.'], errorTitle: "Couldn't apply lighting", busyLabel: 'Applying…' });
  });

  // Underglow (side strip): the Ronin 75% has no side light strip (spec:
  // "Per Key RGB with 21 Effects"), so its tab was removed. Kept guarded so
  // the controls come back if the markup is ever restored for another board.
  if (els.boxlightModeSelect) {
    // Underglow (Side Strip) Mode Selector
    BOXLIGHT_MODES.forEach(mode => {
      const opt = document.createElement('option');
      opt.value = mode.id;
      opt.textContent = `${mode.id}: ${mode.name}`;
      els.boxlightModeSelect.appendChild(opt);
    });

    els.boxlightModeSelect.addEventListener('change', () => {
      state.boxlight.mode = parseInt(els.boxlightModeSelect.value, 10);
      const obj = BOXLIGHT_MODES.find(m => m.id === state.boxlight.mode);
      els.boxlightModeDesc.textContent = obj ? obj.desc : '';
      if (els.pillEffectName) els.pillEffectName.textContent = obj ? obj.name : 'Custom';
      triggerHardwareSync();
    });
    els.boxlightModeDesc.textContent = BOXLIGHT_MODES[0].desc;

    els.sliderBoxBrightness.addEventListener('input', () => {
      state.boxlight.brightness = parseInt(els.sliderBoxBrightness.value, 10);
      els.valBoxBrightness.textContent = state.boxlight.brightness;
      if (els.pillBrightness) els.pillBrightness.textContent = `${state.boxlight.brightness} / 5`;
      triggerHardwareSync();
    });

    els.sliderBoxSpeed.addEventListener('input', () => {
      state.boxlight.speed = parseInt(els.sliderBoxSpeed.value, 10);
      els.valBoxSpeed.textContent = state.boxlight.speed;
      if (els.pillSpeed) els.pillSpeed.textContent = `${state.boxlight.speed} / 5`;
      triggerHardwareSync();
    });

    els.btnApplyBoxlight.addEventListener('click', async () => {
      if (!state.driver.isConnected) {
        showToast('Connect your keyboard first', 'Please connect your keyboard first.', 'warning');
        return;
      }
      if (!state.driver.isOnline) {
        showToast('Keyboard is on Bluetooth', 'The receiver is plugged in, but the keyboard is on Bluetooth. Press Fn + 4 to switch to 2.4 GHz.', 'warning', 7000);
        return;
      }
      await runHardwareWrite(els.btnApplyBoxlight, () => state.driver.setLightBoxMode(state.boxlight),
        { success: ['Underglow Applied', 'Side strip lighting updated.'], errorTitle: 'Error' });
    });
}

  // Quick Presets
  els.presetRainbowWave?.addEventListener('click', () => {
    state.backlight.mode = 1;
    state.backlight.speed = 3;
    state.backlight.brightness = 5;
    state.backlight.colorIndex = 7;
    els.lightModeSelect.value = "1";
    syncControlsFromState();
    triggerHardwareSync();
    showToast('Preset applied', 'Rainbow Wave activated.', 'success');
  });

  els.presetCyberpunk?.addEventListener('click', () => {
    state.backlight.mode = 9; // Cross Flow
    state.backlight.speed = 4;
    state.backlight.brightness = 5;
    state.backlight.colorIndex = 4; // Magenta
    els.lightModeSelect.value = "9";
    syncControlsFromState();
    triggerHardwareSync();
    showToast('Preset applied', 'Cyber Neon activated.', 'success');
  });

  els.presetBreathing?.addEventListener('click', () => {
    state.backlight.mode = 5; // Breath (320F firmware id)
    state.backlight.speed = 2;
    state.backlight.brightness = 4;
    state.backlight.colorIndex = 5; // Cyan
    els.lightModeSelect.value = "5";
    syncControlsFromState();
    triggerHardwareSync();
    showToast('Preset applied', 'Cyan Pulse activated.', 'success');
  });

  els.presetStealth?.addEventListener('click', () => {
    state.backlight.mode = 20; // Off (320F firmware id)
    els.lightModeSelect.value = "20";
    syncControlsFromState();
    triggerHardwareSync();
    showToast('Preset applied', 'Stealth Mode (Lights Off) activated.', 'info');
  });

  // Settings (320F build): Win lock, WASD, conflict mode, raw rate bytes.
  els.btnApplySettings?.addEventListener('click', async () => {
    if (!state.driver.isConnected) {
      showToast('Heads up', 'Connect keyboard to commit settings.', 'warning');
      return;
    }
    const settings = {
      lockWin: parseInt(els.checkLockWin?.value ?? '0', 10) ? 1 : 0,
      keyWasd: parseInt(els.checkWasd?.value ?? '0', 10) ? 1 : 0,
      sixKeyNoConflict: parseInt(els.selectSixKey?.value ?? '255', 10) & 0xff,
      reportRate: parseInt(els.inputReportRate?.value ?? '0', 10) & 0xff,
      hitRate: parseInt(els.inputHitRate?.value ?? '0', 10) & 0xff,
      hitDelay: parseInt(els.inputHitDelay?.value ?? '0', 10) & 0xff,
    };
    await runHardwareWrite(els.btnApplySettings, async () => {
      await state.driver.setSettings(settings);
      state.settings = settings;
      saveSession();
      updateUI();
    }, { success: ['Settings saved', 'Win lock, WASD, conflict mode and rate fields are stored on the keyboard.'], errorTitle: "Couldn't save settings", busyLabel: 'Saving…' });
  });

  // Factory Reset Confirmation Modal Handlers
  els.btnFactoryReset?.addEventListener('click', () => {
    if (!state.driver.isConnected) {
      showToast('Heads up', 'Connect keyboard to execute factory reset.', 'warning');
      return;
    }
    els.resetConfirmModal?.classList.add('open');
  });

  els.btnCloseResetModal?.addEventListener('click', () => els.resetConfirmModal?.classList.remove('open'));
  els.btnCancelReset?.addEventListener('click', () => els.resetConfirmModal?.classList.remove('open'));

  els.btnConfirmReset?.addEventListener('click', async () => {
    els.resetConfirmModal?.classList.remove('open');
    showLoading('Resetting your keyboard…', 'Restoring factory settings. This takes a moment.');
    try {
      await state.driver.restoreFactoryDefaults();
      state.remap.overrides = {};
      state.customRgb.keyColors = {};
      state.backlight.mode = 1;
      state.backlight.brightness = 5;
      state.backlight.speed = 3;
      renderKeyboards();
      hideLoading();
      showToast('Factory reset done', 'All settings and keybindings restored to defaults.', 'success');
    } catch (err) {
      hideLoading();
      showToast("Couldn't reset", err.message, 'error');
    }
  });

  // Clear Terminal Diagnostics Log
  els.btnClearLogs?.addEventListener('click', () => {
    if (els.logConsole) els.logConsole.innerHTML = '';
  });
}

// ==========================================================================
// Hardware Mode Centre, Shortcuts Guide & Telemetry Synchronizer
// ==========================================================================
const MODE_EXPLANATIONS = {
  bt1: {
    title: 'Bluetooth slot 1 (Fn + 1)',
    badge: 'Shows up as “EvoFox Ronin TKL #1”',
    desc: 'Long press <strong>Fn + 1</strong> until key 1 blinks fast, then pick “EvoFox Ronin TKL #1” in your device’s Bluetooth settings. Tap <strong>Fn + 1</strong> to switch back later.',
    hardware: icon('bulb', 15) + ' Hold <strong>Fn</strong>: key <strong>1</strong> lights up when this slot is active.',
    webhid: 'This app can’t configure the keyboard over Bluetooth. Configure over <strong>wired USB (Fn + 5)</strong>, then switch back to Bluetooth freely.'
  },
  bt2: {
    title: 'Bluetooth slot 2 (Fn + 2)',
    badge: 'Shows up as “EvoFox Ronin TKL #2”',
    desc: 'Long press <strong>Fn + 2</strong> to pair a second device. Tap <strong>Fn + 2</strong> to switch to it.',
    hardware: icon('bulb', 15) + ' Hold <strong>Fn</strong>: key <strong>2</strong> lights up when active.',
    webhid: 'Use 2.4 GHz or wired mode to configure the keyboard here.'
  },
  bt3: {
    title: 'Bluetooth slot 3 (Fn + 3)',
    badge: 'Shows up as “EvoFox Ronin TKL #3”',
    desc: 'Long press <strong>Fn + 3</strong> to pair a third device. Tap <strong>Fn + 3</strong> to switch to it.',
    hardware: icon('bulb', 15) + ' Hold <strong>Fn</strong>: key <strong>3</strong> lights up when active.',
    webhid: 'Use 2.4 GHz or wired mode to configure the keyboard here.'
  },
  '24g': {
    title: '2.4 GHz wireless (Fn + 4)',
    badge: 'USB receiver • no config channel (320F)',
    desc: 'Take the receiver out of its slot on the keyboard, plug it into your computer and press <strong>Fn + 4</strong>. If it isn’t recognised, long press <strong>Fn + 4</strong> until the LED blinks fast.',
    hardware: icon('bulb', 15) + ' Hold <strong>Fn</strong>: key <strong>4</strong> lights up when active.',
    webhid: 'On this variant the dongle has no config channel. Configure over wired USB (Fn + 5), then switch to Fn + 4 to use wirelessly — settings stay in flash.'
  },
  usb: {
    title: 'Wired (Fn + 5)',
    badge: 'Type-C cable • PID 0x5055',
    desc: 'Connect the Type-C cable to the port on the top edge of the keyboard and press <strong>Fn + 5</strong>. The cable also charges the battery.',
    hardware: icon('bulb', 15) + ' Hold <strong>Fn</strong>: key <strong>5</strong> lights up when active.',
    webhid: '✓ Works with this app. Wired mode is also the one to use for firmware updates.'
  }
};

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderGuideShortcuts(filterCat = 'all', searchQuery = '') {
  const query = searchQuery.trim().toLowerCase();

  // 1. Render to Dedicated Full-Page Container (High Contrast, Responsive Grid)
  if (els.pageGuideShortcutsContainer) {
    els.pageGuideShortcutsContainer.innerHTML = '';
    let totalMatches = 0;

    KEYBOARD_SHORTCUTS.forEach(cat => {
      if (filterCat !== 'all' && cat.categoryId !== filterCat) return;

      const matchingItems = cat.items.filter(item => {
        if (!query) return true;
        return item.combo.toLowerCase().includes(query) ||
               item.title.toLowerCase().includes(query) ||
               (item.pairingName && item.pairingName.toLowerCase().includes(query)) ||
               item.description.toLowerCase().includes(query) ||
               (item.note && item.note.toLowerCase().includes(query));
      });

      if (matchingItems.length === 0) return;
      totalMatches += matchingItems.length;

      const sectionWrap = document.createElement('div');
      sectionWrap.className = 'guide-category-section';

      const sectionHeader = document.createElement('div');
      sectionHeader.className = 'guide-section-header';
      sectionHeader.innerHTML = `${icon(cat.icon, 20)} <span>${cat.categoryName} (${matchingItems.length})</span>`;
      sectionWrap.appendChild(sectionHeader);

      const cardsGrid = document.createElement('div');
      cardsGrid.className = 'guide-cards-grid';

      matchingItems.forEach(item => {
        const card = document.createElement('div');
        card.className = 'page-shortcut-card';

        const keycapsHtml = item.keys.map(k => `<span class="fn-cap ${k === 'Fn' ? '' : 'fn-cap-secondary'}">${k}</span>`).join(' <span class="fn-plus">+</span> ');

        card.innerHTML = `
          <div class="guide-card-top">
            <div class="guide-keycap-badge">
              ${keycapsHtml}
            </div>
            <span class="guide-action-pill">${item.actionType}</span>
          </div>
          <div class="card-title">${item.title}</div>
          <p class="card-desc">${item.description}</p>
          ${item.ledBehavior ? `
            <div class="guide-feedback-row">
              <span class="label">${icon('bulb', 15)} LED Feedback:</span>
              <span>${item.ledBehavior}</span>
            </div>
          ` : ''}
          ${item.note ? `
            <div class="guide-note-box">
              <strong>Note:</strong> ${item.note}
            </div>
          ` : ''}
        `;
        cardsGrid.appendChild(card);
      });

      sectionWrap.appendChild(cardsGrid);
      els.pageGuideShortcutsContainer.appendChild(sectionWrap);
    });

    if (totalMatches === 0) {
      els.pageGuideShortcutsContainer.innerHTML = `
        <div class="empty-state">
          ${spot('no-results')}
          <h3>No results for "${escapeHtml(searchQuery)}"</h3>
          <p>No shortcuts match "<strong>${escapeHtml(searchQuery)}</strong>". Try searching for <em>Bluetooth</em>, <em>2.4G</em>, <em>RGB</em>, <em>Mac</em>, <em>Knob</em>, <em>Battery</em>, or <em>Reset</em>.</p>
          <div class="empty-state-actions">
            <button type="button" class="btn-action-primary" data-clear="pageGuideSearchInput">${icon('x', 16)}<span>Clear search</span></button>
          </div>
        </div>
      `;
    }
  }

  // 2. Also keep modal container populated (fallback)
  if (els.guideShortcutsContainer) {
    els.guideShortcutsContainer.innerHTML = '';
    KEYBOARD_SHORTCUTS.forEach(cat => {
      if (filterCat !== 'all' && cat.categoryId !== filterCat) return;

      const matchingItems = cat.items.filter(item => {
        if (!query) return true;
        return item.combo.toLowerCase().includes(query) ||
               item.title.toLowerCase().includes(query) ||
               (item.pairingName && item.pairingName.toLowerCase().includes(query)) ||
               item.description.toLowerCase().includes(query) ||
               (item.note && item.note.toLowerCase().includes(query));
      });

      if (matchingItems.length === 0) return;

      const groupHeader = document.createElement('div');
      groupHeader.className = 'guide-group-header';
      groupHeader.innerHTML = `${icon(cat.icon, 16)} <span>${cat.categoryName}</span>`;
      els.guideShortcutsContainer.appendChild(groupHeader);

      matchingItems.forEach(item => {
        const card = document.createElement('div');
        card.className = 'guide-shortcut-card';

        const keycapsHtml = item.keys.map(k => `<span class="fn-cap ${k === 'Fn' ? '' : 'fn-cap-secondary'}">${k}</span>`).join(' <span class="fn-plus">+</span> ');

        card.innerHTML = `
          <div class="guide-card-top">
            <div class="guide-keycap-badge">
              ${keycapsHtml}
              <span class="guide-shortcut-title">${item.title}</span>
            </div>
            <span class="guide-action-pill">${item.actionType}</span>
          </div>
          <p class="guide-shortcut-desc">${item.description}</p>
          ${item.ledBehavior ? `
            <div class="guide-feedback-row">
              <span class="label">${icon('bulb', 15)} LED Feedback:</span>
              <span>${item.ledBehavior}</span>
            </div>
          ` : ''}
          ${item.note ? `
            <div class="guide-note-box">
              <strong>Note:</strong> ${item.note}
            </div>
          ` : ''}
        `;
        els.guideShortcutsContainer.appendChild(card);
      });
    });

    if (els.guideShortcutsContainer.children.length === 0) {
      els.guideShortcutsContainer.innerHTML = `
        <div class="empty-state">
          ${spot('no-results')}
          <h3>No results for "${escapeHtml(searchQuery)}"</h3>
          <p>No shortcuts match your search: "<strong>${escapeHtml(searchQuery)}</strong>". Try searching for "Bluetooth", "2.4G", "RGB", "Mac", "Knob", or "Reset".</p>
          <div class="empty-state-actions">
            <button type="button" class="btn-action-secondary" data-clear="guideSearchInput">${icon('x', 16)}<span>Clear search</span></button>
          </div>
        </div>
      `;
    }
  }
}

function updateModeDrawer(containerEl, modeKey) {
  if (!containerEl) return;
  const m = MODE_EXPLANATIONS[modeKey] || MODE_EXPLANATIONS['24g'];
  containerEl.innerHTML = `
    <div class="explainer-head">
      <strong class="explainer-title">${m.title}</strong>
      <span class="explainer-badge">${m.badge}</span>
    </div>
    <p class="explainer-desc">${m.desc}</p>
    <div class="explainer-hw">${m.hardware}</div>
    <div class="explainer-webhid ${m.webhid.includes('✓') ? 'is-supported' : 'is-unsupported'}">
      ${m.webhid.replace('✓', icon('check', 15))}
    </div>
  `;
}

function updateLightingStateBar() {
  if (!els.lblSelectedLightMode) return;
  const curMode = BACKLIGHT_MODES.find(m => m.id === state.backlight.mode);
  els.lblSelectedLightMode.textContent = curMode ? curMode.name : `Effect ${state.backlight.mode}`;
  const hwMode = BACKLIGHT_MODES.find(m => m.id === state.verifiedHwLightMode);
  const isPending = !!state.verifiedHwLightMode && state.verifiedHwLightMode !== state.backlight.mode;

  if (els.badgeHwLightMode) {
    if (!state.verifiedHwLightMode) {
      els.badgeHwLightMode.className = 'lighting-state-badge is-idle';
      els.badgeHwLightMode.innerHTML = `<span class="status-dot"></span><span>Not sent yet</span>`;
      els.badgeHwLightMode.style.display = '';
    } else if (!isPending) {
      els.badgeHwLightMode.className = 'lighting-state-badge verified';
      els.badgeHwLightMode.innerHTML = `${icon('check', 14)}<span>On your keyboard</span>`;
      els.badgeHwLightMode.style.display = '';
    } else {
      els.badgeHwLightMode.style.display = 'none';
    }
  }
  if (els.badgePendingLight) {
    els.badgePendingLight.style.display = isPending ? 'inline-flex' : 'none';
    if (isPending) els.badgePendingLight.innerHTML = `${icon('alert', 14)}<span>Not applied yet · keyboard shows ${hwMode ? hwMode.name : 'another effect'}</span>`;
  }
}

function initModeCentreAndGuide() {
  let activeGuideCat = 'all';

  const navigateToGuideTab = () => {
    switchTab('tab-guide');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Wire all Guide buttons to seamlessly navigate to the full-width dedicated page
  els.btnOpenTroubleshoot?.addEventListener('click', navigateToGuideTab);
  els.btnWelcomeGuide?.addEventListener('click', navigateToGuideTab);
  els.btnDashOpenGuide?.addEventListener('click', navigateToGuideTab);
  document.querySelectorAll('.btnWelcomeOpenGuide').forEach(b => b.addEventListener('click', navigateToGuideTab));

  // Search: 150ms debounce, clear button, "/" to focus (guide ch. 13)
  const debounce = (fn, ms = 150) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const syncClear = (input) => {
    const btn = document.querySelector(`.guide-search-clear[data-clear="${input.id}"]`);
    if (btn) btn.hidden = !input.value;
  };
  const runSearch = debounce((input) => renderGuideShortcuts(activeGuideCat, input.value));
  [els.pageGuideSearchInput, els.guideSearchInput].forEach((input) => {
    input?.addEventListener('input', () => { syncClear(input); runSearch(input); });
    input?.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && input.value) { e.stopPropagation(); input.value = ''; syncClear(input); renderGuideShortcuts(activeGuideCat, ''); }
    });
  });
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-clear]');
    if (!btn) return;
    const input = document.getElementById(btn.dataset.clear);
    if (!input) return;
    input.value = '';
    syncClear(input);
    renderGuideShortcuts(activeGuideCat, '');
    input.focus();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const modalOpen = els.troubleshootModal?.classList.contains('open');
    const target = modalOpen ? els.guideSearchInput : (state.activeTab === 'tab-guide' ? els.pageGuideSearchInput : null);
    if (target) { e.preventDefault(); target.focus(); }
  });

  // Dedicated Page Category Buttons
  if (els.pageGuideCatNav) {
    els.pageGuideCatNav.querySelectorAll('.guide-cat-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        els.pageGuideCatNav.querySelectorAll('.guide-cat-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        activeGuideCat = btn.dataset.cat || 'all';
        renderGuideShortcuts(activeGuideCat, els.pageGuideSearchInput ? els.pageGuideSearchInput.value : '');
      });
    });
  }

  // Dedicated Page Hardware Slot Selector Pills
  if (els.pageSlotsRow) {
    els.pageSlotsRow.querySelectorAll('.slot-pill').forEach(pill => {
      pill.addEventListener('click', () => {
        els.pageSlotsRow.querySelectorAll('.slot-pill').forEach(p => p.classList.remove('active'));
        pill.classList.add('active');
        updateModeDrawer(els.pageModeContent, pill.dataset.mode);
      });
    });
    updateModeDrawer(els.pageModeContent, '24g');
  }

  // Fallback modal controls
  const closeTroubleshoot = () => {
    if (els.troubleshootModal) els.troubleshootModal.classList.remove('open');
  };
  els.btnCloseTroubleshoot?.addEventListener('click', closeTroubleshoot);
  els.btnCloseTroubleshootFooter?.addEventListener('click', closeTroubleshoot);
  els.troubleshootModal?.addEventListener('click', (e) => {
    if (e.target === els.troubleshootModal) closeTroubleshoot();
  });
  els.btnTroubleshootConnect?.addEventListener('click', () => {
    closeTroubleshoot();
    handleConnect();
  });


  if (els.guideCatNav) {
    els.guideCatNav.querySelectorAll('.guide-cat-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        els.guideCatNav.querySelectorAll('.guide-cat-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        activeGuideCat = btn.dataset.cat || 'all';
        renderGuideShortcuts(activeGuideCat, els.guideSearchInput ? els.guideSearchInput.value : '');
      });
    });
  }

  // Interactive slot selector pills on Welcome Screen
  if (els.welcomeSlotsRow) {
    els.welcomeSlotsRow.querySelectorAll('.slot-pill').forEach(pill => {
      pill.addEventListener('click', () => {
        els.welcomeSlotsRow.querySelectorAll('.slot-pill').forEach(p => p.classList.remove('active'));
        pill.classList.add('active');
        updateModeDrawer(els.welcomeModeContent, pill.dataset.mode);
      });
    });
    updateModeDrawer(els.welcomeModeContent, '24g');
  }

  // Interactive slot selector pills on Dashboard
  if (els.dashSlotsRow) {
    els.dashSlotsRow.querySelectorAll('.slot-pill').forEach(pill => {
      pill.addEventListener('click', () => {
        els.dashSlotsRow.querySelectorAll('.slot-pill').forEach(p => p.classList.remove('active'));
        pill.classList.add('active');
        updateModeDrawer(els.dashModeContent, pill.dataset.mode);
      });
    });
    updateModeDrawer(els.dashModeContent, '24g');
  }

  // Initial render
  renderGuideShortcuts('all', '');
  updateLightingStateBar();
}

// ==========================================================================
// Key Remapping Modal & Inspector Logic
// ==========================================================================
function initRemapModal() {
  els.selectRemapLayer.addEventListener('change', () => {
    state.remap.layer = parseInt(els.selectRemapLayer.value, 10);
    renderKeyboardStage(els.keyboardStageRemap, 'remap');
    updateUI();
  });

  els.btnCloseModal.addEventListener('click', () => {
    els.remapModal.classList.remove('open');
  });

  els.btnOpenRemapPicker?.addEventListener('click', () => {
    if (!state.remap.activeKey) {
      showToast('Heads up', 'Please click a keycap on the keyboard matrix first.', 'warning');
      return;
    }
    openRemapModal(state.remap.activeKey);
  });

  els.btnResetRemaps.addEventListener('click', async () => {
    const previous = { ...state.remap.overrides };
    state.remap.overrides = {};
    saveSession();
    renderKeyboardStage(els.keyboardStageRemap, 'remap');
    if (state.driver.isConnected) {
      try {
        // Map every changed key back to its own code (layer by layer).
        for (const k of Object.keys(previous)) {
          const [layer, idx] = k.split('_').map(Number);
          const key = KEYBOARD_LAYOUT.find(x => x.index === idx);
          if (key) await state.driver.setKeyRemap(layer, key.code, key.code);
        }
        showToast('Keys reset', 'Changed keys are back to their normal function.', 'success');
      } catch (e) {
        showToast('Something went wrong', e.message, 'error');
      }
    } else {
      showToast('Keys reset', 'Local overrides cleared. Connect keyboard to sync.', 'info');
    }
    updateUI();
  });
}

// Keys the firmware keeps for itself (official driver): Fn on the normal layer,
// and the hardware shortcut keys on the Fn layer.
function isRemapLocked(key, layer = state.remap.layer) {
  if (key.code === 223) return 'Fn can’t be remapped: the keyboard needs it for its shortcuts.';
  if (layer === 1 && FN_LAYER_RESERVED_CODES.includes(key.code)) {
    return `${key.name} is used by a built-in Fn shortcut, so it can’t be changed on the Fn layer.`;
  }
  return null;
}

function openRemapModal(key) {
  const locked = isRemapLocked(key);
  if (locked) { showToast('Key locked', locked, 'info'); return; }
  state.remap.activeKey = key;
  els.modalKeyTitle.textContent = `Remap Key: ${key.name}`;
  els.modalKeyInfo.textContent = `Choose what ${key.name} should do on the ${state.remap.layer === 1 ? 'Fn' : 'normal'} layer.`;

  els.remapGroupsContainer.innerHTML = '';
  const REMAP_TABS = [
    ['basic', 'Basic', ['Alphanumeric', 'Controls & Navigation']],
    ['media', 'Media', ['Media Controls']],
    ['function', 'Function', ['Function Keys']],
    ['mouse', 'Mouse', ['Mouse']],
    ['lighting', 'Lighting', ['Lighting']],
    ['layers', 'Layers', ['Layers']],
  ];
  const remapTabBar = document.createElement('div');
  remapTabBar.className = 'remap-tabs';
  const applyRemapTab = (id) => {
    remapTabBar.querySelectorAll('.remap-tab').forEach(b => b.classList.toggle('is-on', b.dataset.tab === id));
    const groups = REMAP_TABS.find(x => x[0] === id)?.[2] || [];
    els.remapGroupsContainer.querySelectorAll('.remap-group').forEach(g => {
      g.style.display = groups.includes(g.dataset.groupName) ? '' : 'none';
    });
  };
  REMAP_TABS.forEach(([id, label]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'remap-tab' + (id === 'basic' ? ' is-on' : '');
    b.dataset.tab = id;
    b.textContent = label;
    b.addEventListener('click', () => applyRemapTab(id));
    remapTabBar.appendChild(b);
  });
  els.remapGroupsContainer.appendChild(remapTabBar);
  AVAILABLE_REMAP_KEYS.forEach(group => {
    const groupDiv = document.createElement('div');
    groupDiv.className = 'remap-group';
    groupDiv.dataset.groupName = group.group;
    groupDiv.innerHTML = `<div class="remap-group-title">${group.group}</div>`;

    const grid = document.createElement('div');
    grid.className = 'remap-keys-grid';

    group.keys.forEach(target => {
      const btn = document.createElement('button');
      btn.className = 'remap-key-btn';
      btn.textContent = target.name;
      btn.title = `Code: 0x${target.code.toString(16)}`;

      btn.addEventListener('click', async () => {
        const overrideKey = `${state.remap.layer}_${key.index}`;
        state.remap.overrides[overrideKey] = { name: target.name, code: target.code };
        saveSession();
        els.remapModal.classList.remove('open');
        renderKeyboardStage(els.keyboardStageRemap, 'remap');

        // Update inspector info
        if (els.inspectorCurrentBinding) els.inspectorCurrentBinding.textContent = `Does: ${target.name}`;

        if (state.driver.isConnected) {
          await runHardwareWrite(null, () => state.driver.setKeyRemap(state.remap.layer, key.code, target.code),
            { success: ['Key remapped', `${key.name} now does ${target.name}.`], errorTitle: "Couldn't remap the key", section: els.keyboardStageRemap?.closest('.surface-card'), sectionLabel: `Remapping ${key.name}…` });
        } else {
          showToast('Saved in this browser', `[${key.name}] -> [${target.name}]. Connect keyboard to upload.`, 'info');
        }
        updateUI();
      });
      grid.appendChild(btn);
    });

    groupDiv.appendChild(grid);
    els.remapGroupsContainer.appendChild(groupDiv);
  });

    applyRemapTab('basic');
  els.remapModal.classList.add('open');
}

// ==========================================================================
// Custom Per-Key RGB Designer
// ==========================================================================
function initCustomRgb() {
  els.pickerCustomRgb.addEventListener('input', () => {
    state.customRgb.brushColor = els.pickerCustomRgb.value;
    if (els.brushColorHex) els.brushColorHex.textContent = state.customRgb.brushColor.toUpperCase();
  });

  // Brush swatches: the keyboard's solid colours (same as the official software and the
  // RGB Lighting tab). Multicolour is an effect, not a key colour.
  const brushes = COLOR_PALETTE.filter(c => c.hex.startsWith('#'));   // official 7 colours
  const markBrush = () => els.customRgbSwatches?.querySelectorAll('.swatch-circle').forEach(d => {
    const on = d.dataset.color.toUpperCase() === state.customRgb.brushColor.toUpperCase();
    d.classList.toggle('selected', on);
    d.setAttribute('aria-pressed', String(on));
  });
  if (els.customRgbSwatches) {
    els.customRgbSwatches.innerHTML = '';
    brushes.forEach(c => {
      const dot = document.createElement('div');
      dot.className = 'swatch-circle';
      dot.dataset.color = c.hex;
      dot.style.background = c.hex;
      dot.title = c.name;
      dot.setAttribute('aria-label', c.name);
      dot.addEventListener('click', () => {
        state.customRgb.brushColor = c.hex;
        els.pickerCustomRgb.value = c.hex.toLowerCase();
        if (els.brushColorHex) els.brushColorHex.textContent = c.hex.toUpperCase();
        markBrush();
        showToast('Brush colour', c.name, 'info', 1500);
      });
      els.customRgbSwatches.appendChild(dot);
    });
    markBrush();
  }
  els.pickerCustomRgb.addEventListener('input', markBrush);

  els.btnSetAllKeys.addEventListener('click', () => {
    state.customRgb.history.push({ ...state.customRgb.keyColors });
    KEYBOARD_LAYOUT.forEach(k => {
      state.customRgb.keyColors[k.index] = state.customRgb.brushColor;
    });
    renderKeyboardStage(els.keyboardStageCustomRgb, 'customrgb');
    showToast('All keys filled', `All keys painted with ${state.customRgb.brushColor}`, 'info', 6000, {
      action: { label: 'Undo', onClick: undoLastPaint }
    });
    registerUndo(undoLastPaint);
  });

  function undoLastPaint() {
    if (state.customRgb.history.length > 0) {
      state.customRgb.keyColors = state.customRgb.history.pop();
      renderKeyboardStage(els.keyboardStageCustomRgb, 'customrgb');
      showToast('Undo', 'Reverted previous RGB paint action.', 'info', 2000);
    }
  }

  els.btnUndoCustomRgb.addEventListener('click', () => {
    if (state.customRgb.history.length > 0) {
      state.customRgb.keyColors = state.customRgb.history.pop();
      renderKeyboardStage(els.keyboardStageCustomRgb, 'customrgb');
      showToast('Undo', 'Reverted previous RGB paint action.', 'info', 2000);
    } else {
      showToast('Undo', 'No previous paint actions to undo.', 'info', 2000);
    }
  });

  els.btnUploadCustomRgb.addEventListener('click', async () => {
    if (!state.driver.isConnected) {
      showToast('Heads up', 'Connect EvoFox Ronin keyboard first.', 'warning');
      return;
    }
    if (!state.driver.isOnline) {
      showToast('Keyboard is on Bluetooth', 'The receiver is plugged in, but the keyboard is on Bluetooth. Press Fn + 4 to switch to 2.4 GHz.', 'warning', 7000);
      return;
    }
    const colorList = KEYBOARD_LAYOUT.map(k => ({
      index: k.index,
      color: state.customRgb.keyColors[k.index] || '#000000'
    }));

    await runHardwareWrite(els.btnUploadCustomRgb, () => state.driver.setUserLightAllKeys(colorList), {
      success: ['Saved to keyboard', 'Your per-key colours stay on the keyboard, even when unplugged.'],
      errorTitle: "Couldn't save to keyboard",
      busyLabel: 'Saving to keyboard…',
      section: els.keyboardStageCustomRgb?.closest('.surface-card'),
      sectionLabel: 'Saving your colours…'
    });
  });
}

// ==========================================================================
// Profiles & Backup Manager (Offline Supported)
// ==========================================================================
function initProfiles() {
  const saved = localStorage.getItem('evofox_profiles');
  if (!saved) { try { localStorage.setItem('evofox_layout_v', String(LAYOUT_VERSION)); } catch (e) { /* storage blocked */ } }
  if (saved) {
    try {
      state.profiles.list = JSON.parse(saved);
      if (localStorage.getItem('evofox_layout_v') !== String(LAYOUT_VERSION)) {
        for (const k of Object.keys(state.profiles.list)) state.profiles.list[k] = migrateProfile(state.profiles.list[k]);
        localStorage.setItem('evofox_layout_v', String(LAYOUT_VERSION));
        saveProfilesToStorage();
      }
      refreshProfileDropdown();
    } catch (e) {
      console.warn('Failed to load profiles:', e);
    }
  }

  els.btnCreateProfile.addEventListener('click', () => {
    const name = els.inputNewProfileName.value.trim();
    if (!name) {
      showToast('Something went wrong', 'Please enter a valid profile name.', 'error');
      return;
    }
    const key = `prof_${Date.now()}`;
    state.profiles.list[key] = {
      name,
      createdAt: new Date().toISOString(),
      backlight: { ...state.backlight },
      boxlight: { ...state.boxlight },
      remaps: { ...state.remap.overrides },
      customRgb: { ...state.customRgb.keyColors }
    };
    saveProfilesToStorage();
    refreshProfileDropdown();
    els.selectProfileList.value = key;
    els.inputNewProfileName.value = '';
    showToast('Profile created', `Created and saved profile "${name}"`, 'success');
    updateUI();
  });

  els.btnDeleteProfile?.addEventListener('click', () => {
    const key = els.selectProfileList.value;
    if (key === 'default') {
      showToast('Heads up', 'The Default profile cannot be deleted.', 'warning');
      return;
    }
    const removed = state.profiles.list[key];
    delete state.profiles.list[key];
    saveProfilesToStorage();
    refreshProfileDropdown();
    els.selectProfileList.value = 'default';
    const restore = () => {
      state.profiles.list[key] = removed;
      saveProfilesToStorage();
      refreshProfileDropdown();
      els.selectProfileList.value = key;
      showToast('Profile restored', `"${removed.name}" is back.`, 'success');
      updateUI();
    };
    showToast('Profile deleted', 'Profile removed from local storage.', 'info', 6000, { action: { label: 'Undo', onClick: restore } });
    registerUndo(restore);
    updateUI();
  });

  els.selectProfileList.addEventListener('change', () => {
    const key = els.selectProfileList.value;
    const prof = state.profiles.list[key];
    if (prof) {
      state.profiles.current = key;
      if (prof.backlight) state.backlight = { ...prof.backlight };
      if (prof.boxlight) state.boxlight = { ...prof.boxlight };
      if (prof.remaps) state.remap.overrides = { ...prof.remaps };
      if (prof.customRgb) state.customRgb.keyColors = { ...prof.customRgb };

      renderKeyboards();
      syncControlsFromState();
      triggerHardwareSync();
      showToast('Profile loaded', `Switched to profile "${prof.name}"`, 'info');
      updateUI();
    }
  });

  // Export JSON Profile Backup
  els.btnExportProfileJson.addEventListener('click', () => {
    const payload = {
      app: 'EvoFox Ronin WebHID Configurator',
      version: '1.1.0',
      layoutVersion: LAYOUT_VERSION,
      exportedAt: new Date().toISOString(),
      profile: {
        id: state.profiles.current,
        name: state.profiles.list[state.profiles.current]?.name || 'Current Profile',
        backlight: state.backlight,
        boxlight: state.boxlight,
        remapOverrides: state.remap.overrides,
        customKeyColors: state.customRgb.keyColors,
        settings: state.settings
      }
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `evofox-ronin-${state.profiles.current}-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Exported', 'Configuration JSON downloaded.', 'success');
  });

  // Import JSON Profile Backup
  els.btnImportProfileJson.addEventListener('click', () => els.fileProfileInput.click());
  els.fileProfileInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const data = JSON.parse(event.target.result);
        if (!data.profile) throw new Error('Invalid schema: Missing profile node.');

        const key = `import_${Date.now()}`;
        state.profiles.list[key] = {
          name: data.profile.name || 'Imported Profile',
          createdAt: new Date().toISOString(),
          backlight: data.profile.backlight || state.backlight,
          boxlight: data.profile.boxlight || state.boxlight,
          remaps: data.profile.remapOverrides || {},
          customRgb: data.profile.customKeyColors || {}
        };
        // Files exported before layout v2 carry the old key indices.
        if ((data.layoutVersion || 1) < LAYOUT_VERSION) state.profiles.list[key] = migrateProfile(state.profiles.list[key]);
        saveProfilesToStorage();
        refreshProfileDropdown();
        els.selectProfileList.value = key;

        // Apply imported settings
        state.backlight = { ...state.profiles.list[key].backlight };
        state.boxlight = { ...state.profiles.list[key].boxlight };
        state.remap.overrides = { ...state.profiles.list[key].remaps };
        state.customRgb.keyColors = { ...state.profiles.list[key].customRgb };

        renderKeyboards();
        triggerHardwareSync();
        showToast('Profiles imported', 'Profile loaded successfully from JSON.', 'success');
        updateUI();
      } catch (err) {
        showToast("Couldn't import", err.message || 'Invalid JSON file.', 'error');
      }
    };
    reader.readAsText(file);
    els.fileProfileInput.value = '';
  });
}

// Drag a backup .json anywhere to import it (profiles are available once connected)
function initProfileDrop() {
  const veil = els.dropVeil;
  if (!veil) return;
  let depth = 0;
  const canImport = (e) => [...(e.dataTransfer?.types || [])].includes('Files') &&
    !document.querySelector('.nav-item[data-tab="tab-profiles"]')?.classList.contains('locked-tab');
  window.addEventListener('dragenter', (e) => {
    if (!canImport(e)) return;
    depth++;
    veil.hidden = false;
  });
  window.addEventListener('dragover', (e) => { if (canImport(e)) e.preventDefault(); });
  window.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) veil.hidden = true; });
  window.addEventListener('drop', (e) => {
    if (!canImport(e)) return;
    e.preventDefault();
    depth = 0;
    veil.hidden = true;
    const file = [...e.dataTransfer.files].find((f) => f.name.toLowerCase().endsWith('.json'));
    if (!file) { showToast("Couldn't import", 'Drop a .json profile backup exported from this app.', 'error'); return; }
    const dt = new DataTransfer();
    dt.items.add(file);
    els.fileProfileInput.files = dt.files;
    els.fileProfileInput.dispatchEvent(new Event('change'));
    switchTab('tab-profiles');
  });
}

function saveProfilesToStorage() {
  localStorage.setItem('evofox_profiles', JSON.stringify(state.profiles.list));
  localStorage.setItem('evofox_layout_v', String(LAYOUT_VERSION));
}

function refreshProfileDropdown() {
  els.selectProfileList.innerHTML = '';
  for (const [key, prof] of Object.entries(state.profiles.list)) {
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = prof.name;
    els.selectProfileList.appendChild(opt);
  }
}

// ==========================================================================
// Device Connection State & Telemetry Synchronization
// ==========================================================================
// Sidebar device card: live connection, mode and battery.
function updateSidebarDevice() {
  const card = document.getElementById('sidebarDevice');
  if (!card) return;
  const d = state.driver;
  const status = document.getElementById('sidebarDeviceStatus');
  const meter = document.getElementById('sidebarDeviceMeter');
  let st = 'off', text = 'Not connected';
  if (state.systemEnv?.isMobile) { st = 'off'; text = 'Use a desktop browser'; }
  else if (d?.isConnected && d.isOnline) { st = 'on'; text = d.deviceMode === '2.4G' ? 'Connected • 2.4 GHz' : 'Connected • Type-C'; }
  else if (d?.isConnected) { st = 'wait'; text = state.waitingForLink ? 'Waking keyboard…' : 'Receiver only • press Fn + 4'; }
  card.dataset.state = st;
  if (status) status.textContent = text;
  card.setAttribute('aria-label', `Keyboard: ${text}`);
  if (meter) {
    meter.hidden = st !== 'on';
    const pct = Math.max(0, Math.min(100, d?.battery ?? 0));
    const fill = document.getElementById('sidebarBatteryFill');
    if (fill) { fill.style.width = pct + '%'; fill.dataset.level = pct <= 15 ? 'low' : pct <= 35 ? 'mid' : 'ok'; }
    const t = document.getElementById('sidebarBatteryText');
    if (t) t.textContent = `${pct}%${d?.isCharging ? ' • charging' : ''}`;
  }
}

function updateUI() {
  updateSidebarDevice();
  const isConn = state.driver && state.driver.isConnected;
  const isOnline = isConn && state.driver.isOnline;

  // Mobile Environment Safety Guard: If in mobile environment, lock out configurator and show mobile view
  if (state.systemEnv && state.systemEnv.isMobile) {
    if (els.sidebarNav) els.sidebarNav.classList.add('device-disconnected');
    els.navButtons.forEach(b => {
      if (b.dataset.tab !== 'tab-dashboard' && b.dataset.tab !== 'tab-guide' && b.dataset.tab !== 'tab-special' && b.dataset.tab !== 'tab-settings') b.classList.add('locked-tab');
    });

    if (state.activeTab !== 'tab-dashboard' && state.activeTab !== 'tab-guide') {
      switchTab('tab-dashboard');
    }

    els.statusBadge.className = 'device-pill';
    els.statusText.textContent = 'Phone: shortcuts guide only';
    els.btnConnect.innerHTML = icon('phone') + '<span>Desktop Required</span>';
    els.btnConnect.classList.remove('connected-state');
    els.batteryPill.style.display = 'none';
    els.fwBadge.style.display = 'none';

    if (els.dashDisconnectedView) els.dashDisconnectedView.style.display = 'flex';
    if (els.dashConnectedView) els.dashConnectedView.style.display = 'none';

    if (els.btnHeroConnect) {
      els.btnHeroConnect.innerHTML = icon('phone') + '<span>Use a Desktop Browser</span>';
    }

    state.visualizerDashboard?.stop();
    if (state.activeTab === 'tab-dashboard') state.visualizerConnect?.start();
    return;
  }

  if (isConn) {
    if (isOnline) {
      // 1. ONLINE & CONNECTED (USB or 2.4G active)
      if (els.sidebarNav) els.sidebarNav.classList.remove('device-disconnected');
      els.navButtons.forEach(b => b.classList.remove('locked-tab'));

      // Hero: plugged in (kept in sync for when the welcome view shows again)
      setHeroState('connected', { link: state.driver.deviceMode === '2.4G' ? 'rf' : 'usb' });

      // Visualizers: Switch from connect stage to dashboard
      state.visualizerConnect?.stop();
      if (state.activeTab === 'tab-dashboard') state.visualizerDashboard?.start();

      // Top Bar Telemetry
      els.statusBadge.className = 'device-pill connected';
      const modeLabel = state.driver.deviceMode === '2.4G' ? 'Connected via 2.4 GHz' : 'Connected via USB';
      els.statusText.textContent = modeLabel;
      els.btnConnect.innerHTML = icon('plug') + '<span>Disconnect</span>';
      els.btnConnect.classList.add('connected-state');

      els.batteryPill.style.display = 'inline-flex';
      els.batteryText.textContent = `${state.driver.battery}%`;
      els.batteryFill.style.width = `${state.driver.battery}%`;
      els.chargeIcon.style.display = state.driver.isCharging ? 'inline' : 'none';

      if (state.driver.firmwareVersion && state.driver.firmwareVersion !== 'Unknown') {
        els.fwBadge.style.display = 'inline-flex';
        els.fwVersion.textContent = state.driver.firmwareVersion;
      }

      // Always show Guide button in header
      if (els.btnOpenTroubleshoot) {
        els.btnOpenTroubleshoot.style.display = 'inline-flex';
        els.btnOpenTroubleshoot.innerHTML = icon('book') + '<span class="btn-guide-label">Guide</span>';
      }

      // Dashboard Overview: Reveal Connected View
      // While the plug-in moment plays on the welcome hero, keep it on screen.
      if (!state.holdWelcome) {
        if (els.dashDisconnectedView) els.dashDisconnectedView.style.display = 'none';
        if (els.dashConnectedView) els.dashConnectedView.style.display = 'flex';
      }
      
      const is24G = state.driver.deviceMode === '2.4G';
      if (els.dashConnectedMode) els.dashConnectedMode.textContent = is24G ? '2.4 GHz wireless' : 'Wired (Type-C)';
      if (els.dashConnectedBattery) els.dashConnectedBattery.innerHTML = `${state.driver.battery}%${state.driver.isCharging ? ` <span class="telemetry-sub">${icon('bolt', 16)} Charging</span>` : ''}`;
      if (els.dashConnectedFw) els.dashConnectedFw.textContent = state.driver.firmwareVersion || 'Shinetek MCU';

      // Update Verified Hardware Pipe Status Box
      if (els.dashVerifiedPipeVal) {
        if (els.dashVerifiedPipeIcon) els.dashVerifiedPipeIcon.innerHTML = icon(is24G ? 'signal' : 'plug', 20);
        if (els.dashVerifiedPipeTitle) els.dashVerifiedPipeTitle.textContent = is24G ? '2.4 GHz wireless' : 'Wired (Type-C)';
        if (els.dashVerifiedPipeDesc) els.dashVerifiedPipeDesc.textContent = is24G ? 
          'Connected through the 2.4 GHz receiver (configuration needs wired USB on this variant).' : 
          'Type-C cable · PID 0x5055 · charging';
        if (els.dashVerifiedPipeBadge) {
          els.dashVerifiedPipeBadge.className = 'mode-verified-badge';
          els.dashVerifiedPipeBadge.innerHTML = icon('check', 14) + (is24G ? ' Verified Ronin • 2.4 GHz receiver' : ' Verified Ronin • Type-C cable');
        }
      }

      // Highlight verified hardware slot pill on Dashboard
      if (els.dashSlotsRow) {
        const targetMode = is24G ? '24g' : 'usb';
        // every mode row (dashboard, welcome, guide page) follows the real connection
        [els.dashSlotsRow, els.welcomeSlotsRow, els.pageSlotsRow].forEach(row => row?.querySelectorAll('.slot-pill').forEach(pill => {
          const isTarget = pill.dataset.mode === targetMode;
          pill.classList.toggle('active-hardware', isTarget);
          pill.classList.toggle('active', isTarget);
        }));
        updateModeDrawer(els.dashModeContent, targetMode);
      }

      // Hide Connection-Required banners on hardware tabs
      [els.connReqBacklight, els.connReqUnderglow, els.connReqKeymap, els.connReqCustomRgb, els.connReqSettings].forEach(b => {
        if (b) b.classList.add('hidden');
      });

      // Unlock hardware control panels
      [els.backlightControlGrid, els.sidestripControlGrid, els.keymapControlGrid, els.customRgbControlGrid, els.settingsControlGrid].forEach(g => {
        if (g) g.classList.remove('hardware-locked');
      });

    } else {
      // 2. RECEIVER CONNECTED BUT KEYBOARD HARDWARE OFFLINE (Switched to Bluetooth or asleep)
      if (els.sidebarNav) els.sidebarNav.classList.add('device-disconnected');
      els.navButtons.forEach(b => {
        if (b.dataset.tab !== 'tab-dashboard' && b.dataset.tab !== 'tab-guide' && b.dataset.tab !== 'tab-special' && b.dataset.tab !== 'tab-settings') b.classList.add('locked-tab');
      });

      if (state.activeTab !== 'tab-dashboard' && state.activeTab !== 'tab-guide') {
        switchTab('tab-dashboard');
      }

      // Top Bar Warning Pill
      els.statusBadge.className = 'device-pill warning';
      els.statusText.textContent = state.waitingForLink
        ? 'Receiver found • waking keyboard… press any key'
        : 'Receiver found • keyboard not on 2.4 GHz (press Fn + 4)';
      els.btnConnect.innerHTML = icon('plug') + '<span>Disconnect</span>';
      els.btnConnect.classList.add('connected-state');

      els.batteryPill.style.display = 'none';
      els.fwBadge.style.display = 'none';
      if (els.btnOpenTroubleshoot) els.btnOpenTroubleshoot.style.display = 'inline-flex';

      // Dashboard Overview: Reveal Disconnected Welcome Screen
      if (els.dashDisconnectedView) els.dashDisconnectedView.style.display = 'flex';
      if (els.dashConnectedView) els.dashConnectedView.style.display = 'none';

      // Hero: receiver found, keyboard not answering (Bluetooth mode or asleep)
      setHeroState('waiting', { link: 'rf' });
      if (els.connectHeroStatus) els.connectHeroStatus.className = 'connect-status-pill ' + (state.waitingForLink ? 'busy' : 'warning');
      if (els.connectHeroStatusText) els.connectHeroStatusText.textContent = state.waitingForLink
        ? 'Receiver found • waking the keyboard (press any key)'
        : 'Receiver found • switch the keyboard to 2.4 GHz with Fn + 4';

      // Show Connection-Required banners on hardware tabs
      [els.connReqBacklight, els.connReqUnderglow, els.connReqKeymap, els.connReqCustomRgb, els.connReqSettings].forEach(b => {
        if (b) b.classList.remove('hidden');
      });

      // Dim hardware control panels
      [els.backlightControlGrid, els.sidestripControlGrid, els.keymapControlGrid, els.customRgbControlGrid, els.settingsControlGrid].forEach(g => {
        if (g) g.classList.add('hardware-locked');
      });
    }

  } else {
    // 3. FULLY DISCONNECTED STATE
    if (els.sidebarNav) els.sidebarNav.classList.add('device-disconnected');
    els.navButtons.forEach(b => {
      if (b.dataset.tab !== 'tab-dashboard' && b.dataset.tab !== 'tab-guide' && b.dataset.tab !== 'tab-special' && b.dataset.tab !== 'tab-settings') b.classList.add('locked-tab');
    });

    if (state.activeTab !== 'tab-dashboard' && state.activeTab !== 'tab-guide') {
      switchTab('tab-dashboard');
    }

    // Top Bar Disconnected State
    els.statusBadge.className = 'device-pill';
    els.statusText.textContent = 'Disconnected';
    els.btnConnect.innerHTML = icon('plug') + '<span>Connect</span>';
    els.btnConnect.classList.remove('connected-state');
    els.batteryPill.style.display = 'none';
    els.fwBadge.style.display = 'none';

    // Show Guide button in header when disconnected
    if (els.btnOpenTroubleshoot) els.btnOpenTroubleshoot.style.display = 'inline-flex';

    // Dashboard Overview: Reveal Disconnected Welcome Screen
    if (els.dashDisconnectedView) els.dashDisconnectedView.style.display = 'flex';
    if (els.dashConnectedView) els.dashConnectedView.style.display = 'none';

    // Hero: back to waiting above the port (soft states set elsewhere are kept)
    if (heroState === 'connected' || heroState === 'waiting') setHeroState('idle', { link: 'usb', fromSeated: heroState === 'connected' });

    // Visualizers: Run connection stage visualizer when on dashboard
    state.visualizerDashboard?.stop();
    if (state.activeTab === 'tab-dashboard') state.visualizerConnect?.start();

    // Reset Hero Connect CTA according to environment
    if (els.btnHeroConnect) {
      if (state.systemEnv && state.systemEnv.isMobile) {
        els.btnHeroConnect.innerHTML = icon('phone') + '<span>Use a Desktop Browser</span>';
      } else if (state.systemEnv && !state.systemEnv.hasWebHID) {
        els.btnHeroConnect.innerHTML = icon('alert') + '<span>WebHID Unsupported</span>';
      } else {
        els.btnHeroConnect.innerHTML = icon('plug', 20) + '<span>Connect Keyboard</span>';
      }
    }

    if (els.connectHeroStatusText) {
      els.connectHeroStatusText.textContent = "Your keyboard isn't connected yet";
    }
    if (els.connectHeroStatus) {
      els.connectHeroStatus.className = 'connect-status-pill';
    }

    // Show Connection-Required banners on hardware tabs
    [els.connReqBacklight, els.connReqUnderglow, els.connReqKeymap, els.connReqCustomRgb, els.connReqSettings].forEach(b => {
      if (b) b.classList.remove('hidden');
    });

    // Dim hardware control panels to avoid misleading user
    [els.backlightControlGrid, els.sidestripControlGrid, els.keymapControlGrid, els.customRgbControlGrid, els.settingsControlGrid].forEach(g => {
      if (g) g.classList.add('hardware-locked');
    });

    if (els.dashVerifiedPipeVal) {
      if (els.dashVerifiedPipeIcon) els.dashVerifiedPipeIcon.innerHTML = '<span class="status-dot"></span>';
      if (els.dashVerifiedPipeTitle) els.dashVerifiedPipeTitle.textContent = 'WebHID Disconnected';
      if (els.dashVerifiedPipeDesc) els.dashVerifiedPipeDesc.textContent = 'Connect via braided USB-C cable (Fn+5) or 2.4 GHz wireless receiver (Fn+4) to begin.';
      if (els.dashVerifiedPipeBadge) {
        els.dashVerifiedPipeBadge.className = 'mode-verified-badge is-unverified';
        els.dashVerifiedPipeBadge.innerHTML = '<span class="status-dot"></span> WebHID Offline';
      }
    }
  }

  // Toggle RF Offline Alert on Disconnected screen
  const rfAlert = document.getElementById('rfOfflineAlert');
  if (rfAlert) {
    rfAlert.style.display = (isConn && !isOnline) ? 'flex' : 'none';
  }

  // Update quick access card status readouts
  const curMode = BACKLIGHT_MODES.find(m => m.id === state.backlight.mode);
  if (els.quickLightStatus) els.quickLightStatus.textContent = curMode ? curMode.name : 'Flow';
  const curBox = BOXLIGHT_MODES.find(m => m.id === state.boxlight.mode);
  if (els.quickUnderglowStatus) els.quickUnderglowStatus.textContent = curBox ? curBox.name : 'Ripple Glow';
  if (els.quickRemapStatus) els.quickRemapStatus.textContent = (n => n ? `${n} remapped ${n === 1 ? 'key' : 'keys'}` : 'No remaps yet')(Object.keys(state.remap.overrides).length);
  if (els.quickProfileStatus) els.quickProfileStatus.textContent = state.profiles.list[state.profiles.current]?.name || 'Default';
  if (els.quickSettingsStatus) els.quickSettingsStatus.textContent = `${state.settings.lockWin ? 'Win locked' : 'Win on'} · ${state.settings.sixKeyNoConflict === 1 ? '6K rollover' : state.settings.sixKeyNoConflict === 255 ? 'NKRO' : 'Conflict raw ' + state.settings.sixKeyNoConflict}`;

  // Keep lighting state strip in sync
  updateLightingStateBar();
}

// ==========================================================================
// 6-Step Guided Connection Flow
// ==========================================================================
async function handleConnect() {
  if (state.systemEnv && state.systemEnv.isMobile) {
    showToast('Needs a computer', 'WebHID hardware communication requires a desktop computer (Windows, macOS, Linux, ChromeOS).', 'warning');
    return;
  }

  if (state.systemEnv && !state.systemEnv.hasWebHID) {
    showToast('Browser not supported', 'WebHID is not supported in this browser. Please open this app in Google Chrome, Microsoft Edge, or Brave.', 'warning');
    return;
  }

  if (state.driver.isConnected) {
    // DISCONNECT ACTION
    await state.driver.disconnect();
    setHeroState('idle', { link: 'usb', fromSeated: true });
    updateUI();
    showToast('Disconnected', 'EvoFox Ronin keyboard disconnected.', 'info');
  } else {
    // 1. STEP 1 & 2: Welcome & Ready Prompt
    if (els.connectHeroStatusText) els.connectHeroStatusText.textContent = 'Waiting for device selection in browser dialog...';
    if (els.connectHeroStatus) els.connectHeroStatus.className = 'connect-status-pill';
    if (els.btnHeroConnect) els.btnHeroConnect.innerHTML = spinner(18) + '<span>Connecting…</span>';
    if (els.connectHeroStatus) els.connectHeroStatus.className = 'connect-status-pill busy';
    if (els.statusBadge) els.statusBadge.className = 'device-pill busy';
    if (els.statusText) els.statusText.textContent = 'Connecting…';
    hideConnectError();
    state.holdWelcome = true;   // keep the hero visible until the plug-in moment has played
    setHeroState('waiting', { link: 'usb' });

    try {
      // 2. STEP 3: Request WebHID Device Chooser
      showLoading('Connecting…', 'Choose your Ronin in the browser prompt.', 25);
      const connectedDevice = await state.driver.requestConnection();

      // 3. STEP 4: Connecting & Verifying MCU
      updateLoading('Connected', 'Reading battery and firmware…', 90);

      hideLoading();

      // 5. Plug seats into the port, keys light up in one sweep
      setHeroState('connected', { link: state.driver.deviceMode === '2.4G' ? 'rf' : 'usb' });

      if (els.connectHeroStatus) els.connectHeroStatus.className = 'connect-status-pill connected';
      if (els.connectHeroStatusText) els.connectHeroStatusText.textContent = 'EvoFox Ronin 75% Verified & Ready!';
      if (els.btnHeroConnect) els.btnHeroConnect.innerHTML = icon('check', 20) + '<span>Connected</span>';
      hideConnectError();

      // 6. STEP 6: Smooth Transition to Dashboard
      setTimeout(() => {
        state.holdWelcome = false;
        state.lastPid = state.driver.device?.productId ?? state.lastPid;
        saveSession();
        updateUI();
        if (state.driver.isOnline) {
          // The keyboard keeps its own lighting in memory: connecting never overwrites it.
          triggerHardwareSync({ write: false });
          showToast('Connected', `Your Ronin is connected over ${state.driver.deviceMode === '2.4G' ? '2.4 GHz wireless' : 'the Type-C cable'}.`, 'success');
        } else {
          showToast('Receiver connected', 'The receiver is plugged in, but the keyboard is asleep or on Bluetooth. Press any key, or Fn + 4.', 'warning', 6000);
          waitForKeyboardLink();
        }
      }, prefersReducedMotion() ? 300 : 1500);   // let the plug-in moment play once

    } catch (err) {
      state.holdWelcome = false;
      hideLoading();
      const cancelled = err.name === 'NotFoundError' || (err.message && err.message.includes('No device'));
      setHeroState(cancelled ? 'idle' : 'error', { link: 'usb' });

      if (err.message === 'INCOMPATIBLE_DEVICE') {
        if (els.connectHeroStatus) els.connectHeroStatus.className = 'connect-status-pill error';
        if (els.connectHeroStatusText) els.connectHeroStatusText.textContent = 'Incompatible Hardware Detected';
        if (els.btnHeroConnect) els.btnHeroConnect.innerHTML = icon('plug', 20) + '<span>Connect Keyboard</span>';
        if (els.incompatibleModal) els.incompatibleModal.classList.add('active');
        showToast('Not a Ronin', 'The selected device is not an EvoFox Ronin 75% keyboard.', 'error');
        updateUI();
      } else if (err.name === 'NotFoundError' || (err.message && err.message.includes('No device selected'))) {
        if (els.connectHeroStatus) els.connectHeroStatus.className = 'connect-status-pill';
        if (els.connectHeroStatusText) els.connectHeroStatusText.textContent = 'Connection Cancelled • No device was selected';
        if (els.btnHeroConnect) els.btnHeroConnect.innerHTML = icon('refresh', 20) + '<span>Retry Connection</span>';
        showToast('Connection cancelled', 'No keyboard was selected in the browser prompt.', 'warning');
        updateUI();
      } else {
        if (els.connectHeroStatus) els.connectHeroStatus.className = 'connect-status-pill error';
        if (els.connectHeroStatusText) els.connectHeroStatusText.textContent = 'Connection Failed • Check cable or 2.4G receiver';
        if (els.btnHeroConnect) els.btnHeroConnect.innerHTML = icon('refresh', 20) + '<span>Retry Connection</span>';
        showToast("Couldn't connect", err.message || 'Could not communicate with device.', 'error', undefined, { action: { label: 'Retry', onClick: handleConnect } });
        showConnectError(err.message || 'Could not communicate with device.');
        if (els.statusBadge) els.statusBadge.className = 'device-pill error';
        if (els.statusText) els.statusText.textContent = 'Connection failed';
        // Expand troubleshooting drawer on error to assist user
        if (els.troubleshootDrawerContent) els.troubleshootDrawerContent.style.display = 'block';
        if (els.troubleshootToggleArrow) els.troubleshootToggleArrow.innerHTML = icon('chevronUp');
      }
    }
  }
}

// Four states: inline error card under the hero status
function showConnectError(message) {
  const card = els.connectErrorCard;
  if (!card) return;
  card.innerHTML = `
    ${spot('error')}
    <div>
      <h4>Couldn't connect</h4>
      <p>${escapeHtml(message)}</p>
      <button type="button" class="btn-action-secondary btn-sm" id="btnErrorTroubleshoot">${icon('help', 16)}<span>Show quick fixes</span></button>
    </div>`;
  card.hidden = false;
  card.querySelector('#btnErrorTroubleshoot')?.addEventListener('click', () => {
    if (els.troubleshootDrawerContent) els.troubleshootDrawerContent.style.display = 'block';
    if (els.troubleshootToggleArrow) els.troubleshootToggleArrow.innerHTML = icon('chevronUp');
    document.getElementById('connectTroubleshootDrawer')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
}

function hideConnectError() {
  if (els.connectErrorCard) { els.connectErrorCard.hidden = true; els.connectErrorCard.innerHTML = ''; }
}

// Sync / connection status badge doubles as the help link
els.statusBadge?.addEventListener('click', () => switchTab('tab-guide'));
document.getElementById('sidebarDevice')?.addEventListener('click', () => {
  if (state.driver?.isConnected) switchTab('tab-dashboard'); else handleConnect();
});

// Attach connection triggers
els.btnConnect.addEventListener('click', handleConnect);
els.btnHeroConnect?.addEventListener('click', handleConnect);
els.btnWelcomeConnect?.addEventListener('click', handleConnect);
els.btnDashDisconnect?.addEventListener('click', async () => {
  if (state.driver.isConnected) {
    await state.driver.disconnect();
    updateUI();
    showToast('Disconnected', 'Keyboard disconnected.', 'info');
  }
});

// All ".btn-connect-trigger" buttons inside connection-required banners
document.querySelectorAll('.btn-connect-trigger').forEach(btn => {
  btn.addEventListener('click', handleConnect);
});

// Incompatible Device Modal Listeners
els.btnCloseIncompatibleModal?.addEventListener('click', () => {
  els.incompatibleModal?.classList.remove('active');
});
els.btnAcknowledgeIncompatible?.addEventListener('click', () => {
  els.incompatibleModal?.classList.remove('active');
});

// Expandable Troubleshooting Drawer Listener
els.btnToggleConnectHelp?.addEventListener('click', () => {
  if (!els.troubleshootDrawerContent) return;
  const isHidden = els.troubleshootDrawerContent.style.display === 'none';
  els.troubleshootDrawerContent.style.display = isHidden ? 'block' : 'none';
  if (els.troubleshootToggleArrow) els.troubleshootToggleArrow.innerHTML = icon(isHidden ? 'chevronUp' : 'chevronDown');
});

// Periodic Battery Sync
setInterval(async () => {
  if (document.hidden || windowInTray) return;
  if (state.driver && state.driver.isConnected) {
    await state.driver.refreshDeviceStatus();
    updateUI();
  }
}, 15000);

// Auto-detect previously authorized devices.
// Chrome remembers the permission you gave, so a reload reconnects on its own.
// It does NOT write anything: the keyboard already holds your lighting.
let autoDetectBusy = false;

function showConnectedVisuals() {
  setHeroState('connected', { link: state.driver.deviceMode === '2.4G' ? 'rf' : 'usb' });
  if (els.connectHeroStatus) els.connectHeroStatus.className = 'connect-status-pill connected';
  if (els.connectHeroStatusText) els.connectHeroStatusText.textContent = 'EvoFox Ronin 75% Verified & Ready!';
  hideConnectError();
}

async function autoDetect({ attempts = 3, quiet = false } = {}) {
  // Mobile Safety Guard: NEVER auto-connect in mobile environment
  if (state.systemEnv && state.systemEnv.isMobile) {
    appendLog("Auto-connect bypassed: Mobile environment active.", "info");
    return;
  }
  if (!state.driver.isSupported() || state.driver.isConnected || autoDetectBusy) return;
  autoDetectBusy = true;
  try {
    let devices = [];
    const manual = () => state.driver.isConnected || state.holdWelcome;   // a manual connect took over
    for (let i = 0; i < attempts && devices.length === 0; i++) {
      if (manual()) return;
      devices = await state.driver.getAuthorizedDevices();
      // The receiver/cable can take a moment to enumerate after a reload or replug.
      if (devices.length === 0 && i < attempts - 1) await new Promise(r => setTimeout(r, 700));
    }
    if (devices.length === 0) {
      appendLog("No remembered keyboard found. If you closed the browser, Chrome asks for permission again.", 'info');
      return;
    }
    // Chrome remembers every device you approved (cable AND dongle). Try the one
    // you used last first, then the other; take the first one the keyboard answers on.
    devices.sort((a, b) => (b.productId === state.lastPid) - (a.productId === state.lastPid));
    let fallback = null;
    for (const dev of devices) {
      if (manual()) return;
      try {
        await state.driver.connect(dev);
      } catch (e) {
        appendLog(`Auto-connect to ${dev.productName} failed: ${e.message}`, 'info');
        continue;
      }
      if (state.driver.isOnline) {
        onAutoConnected(dev, quiet);
        return;
      }
      // Dongle found but the keyboard isn't on 2.4 GHz (or is asleep): try the next device.
      fallback = fallback || dev;
      try { await state.driver.disconnect(); } catch (e) { /* ignore */ }
    }
    // Nothing answered yet: stay on the preferred receiver and keep listening for the keyboard.
    if (fallback) {
      await state.driver.connect(fallback);
      updateUI();
      waitForKeyboardLink();
    }
  } finally {
    autoDetectBusy = false;
  }
}

function onAutoConnected(dev, quiet) {
  state.lastPid = dev.productId;
  saveSession();
  showConnectedVisuals();
  updateUI();
  triggerHardwareSync({ write: false });
  if (!quiet) showToast('Reconnected', `Back on ${state.driver.deviceMode === '2.4G' ? '2.4 GHz wireless' : 'the Type-C cable'}. Your settings are as you left them.`, 'success');
}

// Receiver is plugged in but the keyboard isn't talking over 2.4 GHz yet (asleep, or in
// Bluetooth / wired mode). Ask every 1.5 s for 30 s, then fall back to the normal 15 s poll.
let linkWaitTimer = null;
function waitForKeyboardLink(tries = 20) {
  clearTimeout(linkWaitTimer);
  state.waitingForLink = true;
  updateUI();
  const tick = async (left) => {
    if (!state.driver.isConnected || state.driver.isOnline) {
      state.waitingForLink = false;
      if (state.driver.isOnline) {
        state.lastPid = state.driver.device?.productId ?? state.lastPid;
        saveSession();
        showConnectedVisuals();
        updateUI();
        showToast('Keyboard linked', 'Connected over 2.4 GHz wireless.', 'success');
      }
      return;
    }
    if (left <= 0) { state.waitingForLink = false; updateUI(); return; }
    try { await state.driver.refreshDeviceStatus(); } catch (e) { /* keep waiting */ }
    linkWaitTimer = setTimeout(() => tick(left - 1), 1500);
  };
  linkWaitTimer = setTimeout(() => tick(tries), 600);
}

// Plug / unplug of the dongle or cable while the page is open.
function initHidHotplug() {
  const tauriListen = window.__TAURI__?.event?.listen;
  if (tauriListen) {
    tauriListen('ronin://device-available', () => {
      appendLog('USB device detected — auto-connecting…', 'info');
      autoDetect({ attempts: 2, quiet: true });
    });
    tauriListen('ronin://audio-levels', (ev) => {
      if (Array.isArray(ev?.payload)) publishAudioLevels(ev.payload);
    });
    tauriListen('ronin://window-visible', (ev) => {
      windowInTray = ev?.payload === false;
      syncVisualizerLifecycle(state.activeTab);
      if (!windowInTray && state.activeTab === 'tab-special') pollBridge(false);
    });
    if (els.specialAudioCmd) els.specialAudioCmd.textContent = 'Built-in native PipeWire capture (off until toggled on)';
  }
  if (!state.driver.isSupported() || !navigator.hid) return;
  navigator.hid.addEventListener('connect', ({ device }) => {
    if (device.vendorId !== DEVICE_CONFIG.vendorId) return;
    appendLog(`Device plugged in: ${device.productName || 'EvoFox Ronin'}`, 'info');
    autoDetect({ attempts: 3 });
  });
  navigator.hid.addEventListener('disconnect', async ({ device }) => {
    if (!state.driver.isConnected || state.driver.device !== device) return;
    try { await state.driver.disconnect(); } catch (e) { /* already gone */ }
    state.driver.isConnected = false;
    state.driver.isOnline = false;
    setHeroState('unplugged', { fromSeated: true });
    updateUI();
    if (els.connectHeroStatus) els.connectHeroStatus.className = 'connect-status-pill warning';
    if (els.connectHeroStatusText) els.connectHeroStatusText.textContent = 'Keyboard unplugged • plug it back in to reconnect';
    showToast('Keyboard unplugged', 'Plug the dongle or cable back in and it reconnects on its own.', 'warning');
  });
}

// ==========================================================================
// Application Bootstrap
// ==========================================================================
document.addEventListener('DOMContentLoaded', () => {
  initIcons();
  // Locked tabs: friendly illustration instead of a bare plug icon
  document.querySelectorAll('.connection-required-card .req-icon').forEach(el => { el.innerHTML = spot('no-keyboard'); });
  initDialogs();
  enhanceAllSelects();   // branded dropdowns; native <select> stays the source of truth
  initClickables();
  initUndoShortcut();
  initProfileDrop();

  // Quick-access cards are focusable: Enter / Space open them
  document.querySelectorAll('.quick-nav-card[tabindex]').forEach((card) => {
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); card.click(); }
    });
  });

  // Detect Environment & Browser Compatibility
  state.systemEnv = checkSystemEnvironment();
  renderEnvironmentStatus(state.systemEnv);

  restoreSession();
  initSidebar();
  initControls();
  initRemapModal();
  initCustomRgb();
  initProfiles();
  initModeCentreAndGuide();
  initDeckExtras();
  renderRoninHero();
  renderKeyboards();
  syncControlsFromState();
  initInteractiveKeystrokes();
  updateUI();
  initHidHotplug();
  autoDetect();
  window.addEventListener('pagehide', writeSession);

  // First-load splash: shown for at least 1 s from launch (intentional brand
  // moment), and until fonts are ready. Only here; actions are never delayed.
  const minSplash = new Promise(r => setTimeout(r, Math.max(0, 1000 - performance.now())));
  Promise.all([minSplash, document.fonts?.ready?.catch(() => {})]).then(hideSplash);
  appendLog("EvoFox Ronin WebHID Controller initialized successfully.");

  // Window Resize & Orientation Change Listener for immediate responsive updates
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const prevMobile = state.systemEnv?.isMobile;
      state.systemEnv = checkSystemEnvironment();
      if (prevMobile !== state.systemEnv.isMobile) {
        renderEnvironmentStatus(state.systemEnv);
        updateUI();
      }
    }, 150);
  });
});

function initDeckExtras() {
  // Collapsible second sidebar (hover to reveal)
  const sidebarToggle = document.getElementById('deckSidebarToggle');
  const applySidebarCollapsed = (collapsed) => {
    if (collapsed) document.documentElement.dataset.deckCollapsed = '1';
    else delete document.documentElement.dataset.deckCollapsed;
    if (sidebarToggle) sidebarToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  };
  applySidebarCollapsed(localStorage.getItem('ronin-deck-collapsed') === '1');
  sidebarToggle?.addEventListener('click', () => {
    const next = document.documentElement.dataset.deckCollapsed !== '1';
    applySidebarCollapsed(next);
    localStorage.setItem('ronin-deck-collapsed', next ? '1' : '0');
  });

  // Adjustable keyboard stage / settings panel split (slider + live drag handle)
  const rangeStage = document.getElementById('rangeDeckStageSize');
  const valStage = document.getElementById('valDeckStageSize');
  const btnResetStage = document.getElementById('btnResetDeckStage');
  const splitHandle = document.getElementById('deckSplitHandle');
  let stageScale = Math.min(1.25, Math.max(0.55, parseFloat(localStorage.getItem('ronin-deck-stage-scale') || '1') || 1));
  const applyStageScale = (scale, persist = true) => {
    stageScale = Math.min(1.25, Math.max(0.55, Math.round(scale * 100) / 100));
    document.documentElement.style.setProperty('--deck-stage-scale', String(stageScale));
    const pct = Math.round(stageScale * 100);
    if (rangeStage) {
      rangeStage.value = String(Math.round(pct / 5) * 5);
      rangeStage.style.setProperty('--pct', `${((pct - 55) / 70) * 100}%`);
    }
    if (valStage) valStage.textContent = `${pct}%`;
    if (persist) localStorage.setItem('ronin-deck-stage-scale', String(stageScale));
  };
  applyStageScale(stageScale, false);
  rangeStage?.addEventListener('input', () => applyStageScale((parseInt(rangeStage.value, 10) || 100) / 100));
  btnResetStage?.addEventListener('click', () => applyStageScale(1));
  splitHandle?.addEventListener('dblclick', () => applyStageScale(1));
  splitHandle?.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startY = e.clientY;
    const startScale = stageScale;
    document.documentElement.classList.add('is-splitting');
    splitHandle.setPointerCapture?.(e.pointerId);
    const onMove = (ev) => applyStageScale(startScale + (ev.clientY - startY) / 360, false);
    const onUp = (ev) => {
      document.documentElement.classList.remove('is-splitting');
      applyStageScale(stageScale, true);
      splitHandle.removeEventListener('pointermove', onMove);
      splitHandle.removeEventListener('pointerup', onUp);
      splitHandle.removeEventListener('pointercancel', onUp);
      try { splitHandle.releasePointerCapture?.(ev.pointerId); } catch {}
    };
    splitHandle.addEventListener('pointermove', onMove);
    splitHandle.addEventListener('pointerup', onUp);
    splitHandle.addEventListener('pointercancel', onUp);
  });

  // Floating board shell toggle (White / Black)
  document.getElementById('deckThemeToggle')?.addEventListener('click', () => {
    const next = document.documentElement.dataset.kbtheme === 'black' ? 'white' : 'black';
    document.querySelector(`.kbtheme-btn[data-kb="${next}"]`)?.click();
  });

  // Mod-Tap controls -> Ronin Bridge
  const swMt = document.getElementById('swSpecialModTap');
  const selMtTrig = document.getElementById('selectModTapTrigger');
  const selMtTap = document.getElementById('selectModTapTap');
  const selMtHold = document.getElementById('selectModTapHold');
  const rngMt = document.getElementById('rangeModTapThresh');
  const valMt = document.getElementById('valModTapThresh');
  swMt?.addEventListener('change', () => { state.special.modTapEnabled = !!swMt.checked; saveSession(); queueBridgePost(); });
  selMtTrig?.addEventListener('change', () => { state.special.modTapTrigger = selMtTrig.value; saveSession(); queueBridgePost(); });
  selMtTap?.addEventListener('change', () => { state.special.modTapTap = selMtTap.value; saveSession(); queueBridgePost(); });
  selMtHold?.addEventListener('change', () => { state.special.modTapHold = selMtHold.value; saveSession(); queueBridgePost(); });
  rngMt?.addEventListener('input', () => {
    state.special.modTapThresh = Math.max(100, Math.min(400, parseInt(rngMt.value, 10) || 200));
    if (valMt) valMt.textContent = `${state.special.modTapThresh} ms`;
    saveSession(); queueBridgePost();
  });

  // App Auto-Profiles + Autostart + Headless Tray (Tauri native)
  const swAppProf = document.getElementById('swAppProfiles');
  const badgeAppProf = document.getElementById('appProfilesActiveBadge');
  const inRuleClass = document.getElementById('inputAppRuleClass');
  const selRuleSocd = document.getElementById('selectAppRuleSocd');
  const selRuleKnob = document.getElementById('selectAppRuleKnob');
  const btnAddRule = document.getElementById('btnAddAppRule');
  const listRules = document.getElementById('appRulesList');
  let appProfilesCfg = { enabled: false, rules: [] };
  const renderAppRules = () => {
    if (swAppProf) swAppProf.checked = !!appProfilesCfg.enabled;
    if (badgeAppProf) badgeAppProf.textContent = appProfilesCfg.enabled ? 'Watching' : 'Off';
    if (!listRules) return;
    listRules.innerHTML = '';
    appProfilesCfg.rules.forEach((r, idx) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border-radius:10px;background:#141418;border:1px solid #222229;font-size:12px;';
      const meta = [r.socdMode ? `SOCD:${r.socdMode}` : '', r.knobMode ? `Knob:${r.knobMode}` : ''].filter(Boolean).join(' · ') || 'No changes';
      row.innerHTML = `<span><strong>${r.matchClass}</strong> <span style="color:var(--muted)">(${meta})</span></span>`;
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn-action-secondary btn-xs';
      del.textContent = '×';
      del.addEventListener('click', async () => {
        appProfilesCfg.rules.splice(idx, 1);
        await saveAppProfiles();
      });
      row.appendChild(del);
      listRules.appendChild(row);
    });
  };
  const saveAppProfiles = async () => {
    renderAppRules();
    const inv = tauriInvoke();
    if (inv) { try { appProfilesCfg = await inv('app_profiles_set', { cfg: appProfilesCfg }); renderAppRules(); } catch {} }
  };
  if (tauriInvoke()) {
    tauriInvoke()('app_profiles_get').then((c) => { if (c) { appProfilesCfg = c; renderAppRules(); } }).catch(() => {});
    window.__TAURI__?.event?.listen('ronin://app-profile-matched', (ev) => {
      const cls = ev?.payload?.class;
      if (badgeAppProf && cls) badgeAppProf.textContent = `Matched: ${cls}`;
      pollBridge(true);
    });
    const tgAuto = document.getElementById('toggleAutostart');
    const tgHeadless = document.getElementById('toggleHeadlessTray');
    tauriInvoke()('autostart_get').then((v) => { if (tgAuto) tgAuto.checked = !!v; }).catch(() => {});
    tauriInvoke()('tray_prefs_get').then((v) => { if (tgHeadless) tgHeadless.checked = !!v; }).catch(() => {});
    tgAuto?.addEventListener('change', async () => {
      try {
        const res = await tauriInvoke()('autostart_set', { enabled: !!tgAuto.checked });
        showToast(res ? 'Autostart enabled' : 'Autostart disabled', res ? 'Ronin Deck will start minimized in tray on login.' : 'Removed login autostart entry.', 'success');
      } catch (e) { tgAuto.checked = !tgAuto.checked; showToast('Autostart error', String(e), 'warning'); }
    });
    tgHeadless?.addEventListener('change', async () => {
      const res = await tauriInvoke()('tray_prefs_set', { headless: !!tgHeadless.checked });
      showToast(res ? 'Ultra-low RAM tray enabled' : 'Instant tray hide enabled', res ? 'Closing the window unloads the UI (~10 MB RAM); click the tray icon to reopen.' : 'Closing the window hides it with animations paused.', 'info');
    });
  }
  swAppProf?.addEventListener('change', () => { appProfilesCfg.enabled = !!swAppProf.checked; saveAppProfiles(); });
  btnAddRule?.addEventListener('click', () => {
    const cls = (inRuleClass?.value || '').trim();
    if (!cls) return;
    appProfilesCfg.rules.push({
      matchClass: cls,
      socdMode: selRuleSocd?.value || null,
      knobMode: selRuleKnob?.value || null,
    });
    if (inRuleClass) inRuleClass.value = '';
    saveAppProfiles();
  });

  // Floating Demo Mode connect button
  document.getElementById('btnDemoConnect')?.addEventListener('click', handleConnect);

  // Polling rate segmented pills -> #inputReportRate
  const rateMap = { '125': 3, '250': 2, '500': 1, '1000': 0 };
  const ratePills = document.querySelectorAll('#reportRatePills [data-rate]');
  const rateInput = document.getElementById('inputReportRate');
  ratePills.forEach(btn => {
    btn.addEventListener('click', () => {
      ratePills.forEach(b => b.classList.toggle('active', b === btn));
      if (rateInput && btn.dataset.rate in rateMap) rateInput.value = rateMap[btn.dataset.rate];
    });
  });

  // Onboard Hardware Profile Slots (P1 / P2 / P3)
  const hwSlots = document.querySelectorAll('#hwProfileSlots [data-hwprofile]');
  hwSlots.forEach(btn => {
    btn.addEventListener('click', async () => {
      const slot = Number(btn.dataset.hwprofile);
      hwSlots.forEach(b => b.classList.toggle('active', b === btn));
      if (state.driver?.isConnected && state.driver?.isOnline) {
        try {
          await state.driver._writeFunc({ profile: slot });
          await state.driver.refreshDeviceStatus();
          triggerHardwareSync({ write: false });
          showToast('Onboard profile', `Switched keyboard to Profile ${slot + 1}.`, 'success');
        } catch (e) {
          showToast("Couldn't switch profile", e.message, 'error');
        }
      } else {
        showToast('Demo Mode', `Selected Profile ${slot + 1} (connect USB Fn + 5 to switch hardware).`, 'info');
      }
    });
  });

  // Key Matrix Tester
  const testedKeys = new Set();
  const downKeys = new Set();
  let peakNkro = 0;
  const elLast = document.getElementById('testerLastKey');
  const elCode = document.getElementById('testerLastCode');
  const elCount = document.getElementById('testerCount');
  const elPeak = document.getElementById('testerPeakNkro');
  const elHist = document.getElementById('testerHistory');

  window.addEventListener('keydown', (e) => {
    if (state.activeTab !== 'tab-tester') return;
    downKeys.add(e.code);
    testedKeys.add(e.code);
    if (downKeys.size > peakNkro) peakNkro = downKeys.size;
    if (elLast) elLast.textContent = e.key === ' ' ? 'Space' : e.key;
    if (elCode) elCode.textContent = e.code;
    if (elCount) elCount.textContent = `${testedKeys.size} / 79`;
    if (elPeak) elPeak.textContent = String(peakNkro);
    if (elHist) {
      if (elHist.querySelector('.field-hint')) elHist.innerHTML = '';
      const chip = document.createElement('span');
      chip.className = 'tester-chip';
      chip.textContent = e.key === ' ' ? 'Space' : e.key;
      elHist.prepend(chip);
      while (elHist.children.length > 24) elHist.lastElementChild.remove();
    }
  });
  window.addEventListener('keyup', (e) => {
    downKeys.delete(e.code);
  });
  document.getElementById('btnResetTester')?.addEventListener('click', () => {
    testedKeys.clear(); downKeys.clear(); peakNkro = 0;
    if (elLast) elLast.textContent = '—';
    if (elCode) elCode.textContent = '—';
    if (elCount) elCount.textContent = '0 / 79';
    if (elPeak) elPeak.textContent = '0';
    if (elHist) elHist.innerHTML = '<span class="field-hint">Waiting for keystrokes…</span>';
  });

  // Macro Recorder (M0..M6)
  const MACRO_KEY = 'ronin_macros_v1';
  let macros = {};
  try { macros = JSON.parse(localStorage.getItem(MACRO_KEY) || '{}'); } catch (_) {}
  let activeMacro = '0';
  let recording = false;
  let recLastTs = 0;

  const macroSlots = document.querySelectorAll('#macroSlotBar [data-macro]');
  const macroName = document.getElementById('inputMacroName');
  const macroTitle = document.getElementById('macroActiveTitle');
  const macroCount = document.getElementById('macroStepCount');
  const macroTimeline = document.getElementById('macroTimeline');
  const btnRec = document.getElementById('btnMacroRecord');

  function renderMacro() {
    const m = macros[activeMacro] || { name: '', steps: [] };
    if (macroTitle) macroTitle.textContent = `Macro — M${activeMacro}`;
    if (macroName) macroName.value = m.name || '';
    if (macroCount) macroCount.textContent = `${m.steps.length} steps`;
    if (macroTimeline) {
      if (!m.steps.length) {
        macroTimeline.innerHTML = '<span class="field-hint">No keys recorded. Press Record to start.</span>';
      } else {
        macroTimeline.innerHTML = m.steps.map(s =>
          `<span class="macro-step ${s.type === 'down' ? 'is-down' : 'is-up'}">${s.type === 'down' ? '↓' : '↑'} ${escapeHtml(s.key)}${s.delay ? ` +${s.delay}ms` : ''}</span>`
        ).join('');
      }
    }
  }
  function saveMacros() {
    try { localStorage.setItem(MACRO_KEY, JSON.stringify(macros)); } catch (_) {}
  }

  macroSlots.forEach(btn => {
    btn.addEventListener('click', () => {
      activeMacro = btn.dataset.macro;
      macroSlots.forEach(b => b.classList.toggle('active', b === btn));
      renderMacro();
    });
  });
  macroName?.addEventListener('input', () => {
    (macros[activeMacro] ||= { name: '', steps: [] }).name = macroName.value;
    saveMacros();
  });
  btnRec?.addEventListener('click', () => {
    recording = !recording;
    recLastTs = performance.now();
    const label = btnRec.querySelector('span');
    if (label) label.textContent = recording ? 'Stop' : 'Record';
  });
  document.getElementById('btnMacroClear')?.addEventListener('click', () => {
    macros[activeMacro] = { name: macroName?.value || '', steps: [] };
    saveMacros();
    renderMacro();
  });
  function recordMacroEvent(type, e) {
    if (!recording || state.activeTab !== 'tab-macros') return;
    if (document.activeElement === macroName) return;
    e.preventDefault();
    const now = performance.now();
    const delay = Math.min(5000, Math.round(now - recLastTs));
    recLastTs = now;
    const m = (macros[activeMacro] ||= { name: '', steps: [] });
    if (m.steps.length < 64) {
      m.steps.push({ type, key: e.code, delay });
      saveMacros();
      renderMacro();
    }
  }
  window.addEventListener('keydown', (e) => { if (!e.repeat) recordMacroEvent('down', e); });
  window.addEventListener('keyup', (e) => recordMacroEvent('up', e));
  renderMacro();

  // Playable Snake (mode 914): Input Grabber pad + Arrow/WASD steering + hardware stream
  const snakeScoreEl = document.getElementById('snakeScoreVal');
  const snakeGrabBox = document.getElementById('snakeGrabBox');
  const snakeGrabText = document.getElementById('snakeGrabText');
  const syncSnakeToWorker = ({ snake, food, score }) => {
    if (snakeScoreEl && score != null) snakeScoreEl.textContent = String(score);
    streamWorker?.postMessage({ type: 'snake', snake, food });
  };
  if (state.visualizerDeck) state.visualizerDeck.onSnakeUpdate = syncSnakeToWorker;
  if (state.visualizerBacklight) state.visualizerBacklight.onSnakeUpdate = syncSnakeToWorker;

  snakeGrabBox?.addEventListener('focus', () => {
    if (snakeGrabText) snakeGrabText.textContent = 'Playing — Arrow keys grabbed · Esc to release';
  });
  snakeGrabBox?.addEventListener('blur', () => {
    if (snakeGrabText) snakeGrabText.textContent = 'Click here to grab Arrow keys (↑ ↓ ← →)';
  });
  snakeGrabBox?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { snakeGrabBox.blur(); return; }
    const dirs = {
      ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0],
      w: [0, -1], W: [0, -1], s: [0, 1], S: [0, 1], a: [-1, 0], A: [-1, 0], d: [1, 0], D: [1, 0]
    };
    const d = dirs[e.key];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    state.visualizerDeck?.setSnakeDirection(d[0], d[1]);
    state.visualizerBacklight?.setSnakeDirection(d[0], d[1]);
    streamWorker?.postMessage({ type: 'snakeDir', dx: d[0], dy: d[1] });
  });
  document.getElementById('btnSnakeRestart')?.addEventListener('click', () => {
    state.visualizerDeck?.resetSnake();
    state.visualizerBacklight?.resetSnake();
    streamWorker?.postMessage({ type: 'snakeReset' });
    snakeGrabBox?.focus();
  });

  // Host Bridge live physical keyboard highlights
  const specialTab = document.getElementById('tab-special');
  specialTab?.addEventListener('input', () => updateBridgeStageHighlights());
  specialTab?.addEventListener('change', () => updateBridgeStageHighlights());
  specialTab?.querySelectorAll('.special-grid .surface-card').forEach((card, idx) => {
    const features = ['socd', 'knob', 'repeat', 'mouse', 'swaps', 'audio'];
    card.addEventListener('mouseenter', () => updateBridgeStageHighlights(features[idx]));
    card.addEventListener('mouseleave', () => updateBridgeStageHighlights(null));
  });
}

function clearBridgeStageHighlights() {
  const stage = document.getElementById('keyboardStageDeck');
  if (!stage) return;
  stage.querySelector('.ronin-scene')?.classList.remove('is-bridge-view');
  stage.querySelectorAll('.is-bridge-hi').forEach(el => el.classList.remove('is-bridge-hi'));
}

function updateBridgeStageHighlights(hoverFeature = null) {
  const stage = document.getElementById('keyboardStageDeck');
  if (!stage || state.activeTab !== 'tab-special') return;
  clearBridgeStageHighlights();
  stage.querySelector('.ronin-scene')?.classList.add('is-bridge-view');

  const KEY_NAME_TO_HID = {
    W: 26, A: 4, S: 22, D: 7, Q: 20, E: 8, SPACE: 44,
    LEFT: 80, RIGHT: 79, UP: 82, DOWN: 81,
    CAPS: 57, CAPSLOCK: 57, CTRL: 224, LCTRL: 224, WIN: 227, LWIN: 227, ALT: 226, LALT: 226
  };
  const hiCodes = new Set();

  // SOCD pairs
  if (state.socdEnabled || hoverFeature === 'socd') {
    String(state.socdPairs || 'W,S;A,D;LEFT,RIGHT;UP,DOWN')
      .split(/[;,\s]+/)
      .map(s => s.trim().toUpperCase())
      .forEach(tok => { if (KEY_NAME_TO_HID[tok]) hiCodes.add(KEY_NAME_TO_HID[tok]); });
  }

  // Volume roller knob
  if (hoverFeature === 'knob' || (state.knobMode && state.knobMode !== 'volume') || (state.knobPress && state.knobPress !== 'default')) {
    stage.querySelector('.rk-knob')?.classList.add('is-bridge-hi');
  }

  // Mouse layer keys
  if (state.mouseEnabled || hoverFeature === 'mouse') {
    [26, 4, 22, 7, 80, 79, 82, 81, 20, 8, 44].forEach(c => hiCodes.add(c));
  }

  // Key swaps
  const swap = state.swapPreset || 'none';
  if (swap === 'caps-ctrl') { hiCodes.add(57); hiCodes.add(224); }
  else if (swap === 'alt-win') { hiCodes.add(226); hiCodes.add(227); }
  else if (swap === 'ctrl-alt') { hiCodes.add(224); hiCodes.add(226); }
  else if (hoverFeature === 'swaps') { hiCodes.add(57); hiCodes.add(224); }

  stage.querySelectorAll('.rk[data-code]').forEach(el => {
    if (hiCodes.has(Number(el.dataset.code))) el.classList.add('is-bridge-hi');
  });
}
