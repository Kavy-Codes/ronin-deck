/**
 * Ronin Deck protocol engine for the pre-FP EvoFox Ronin TKL (USB 320F:5055).
 *
 * This file replaces the original 1A2C (FP+ batch) engine. The public
 * interface is unchanged (EvoFoxRoninHID with connect / setLightMode /
 * setUserLightAllKeys / setKeyRemap / restoreFactoryDefaults /
 * refreshDeviceStatus / onStatusChange), so the app shell, screens and
 * visualizer needed no structural changes — only config values, the
 * settings fields, and effect numbering.
 *
 * Wire protocol (measured on hardware, fw 1.00):
 *   collection usagePage 0xFF1C usage 0x0092, HID report id 4, 63 data bytes.
 *   request : [phase, arg0, cmd, len, args...]  phase 1=start-comm 2=stop-comm
 *   response: [phase echo, 0, cmd echo, len echo, 0, 0, status 0=ACK FF=NAK, payload...]
 *   cmds: 03 base info, 05/06 func info (56B, profiles @0/0x40/0x80),
 *         07 factory keymap, 08 user keymap, 09 set keymap,
 *         0A get colours, 0B set colours, 0D factory reset, 1B light matrix.
 *   Vendor-app bugs deliberately NOT replicated: colour reads are not primed
 *   (priming shifts the table), colour writes use true 56-byte chunks with
 *   LEN=chunk length and no trailing checksum (vendor 55B+checksum shifts),
 *   effect 19=Custom / 20=Off (vendor layout JSON mislabels them 20/21).
 */
import { DEVICE_CONFIG, KEYBOARD_LAYOUT, COLOR_PALETTE } from './config.js';

const CMD = {
  START: 0x01, STOP: 0x02, BASE_INFO: 0x03, GET_FUNC: 0x05, SET_FUNC: 0x06,
  GET_FACTORY: 0x07, GET_USER: 0x08, SET_USER: 0x09,
  GET_COLORS: 0x0a, SET_COLORS: 0x0b, FACTORY_RESET: 0x0d, LIGHT_MATRIX: 0x1b,
};
const DATA_LEN = 63, CHUNK = 56, KEYMAP_BYTES = 384, COLOR_BYTES = 384;
const u16le = (b, o) => b[o] | (b[o + 1] << 8);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const MOD_BIT = { 224: 0x01, 225: 0x02, 226: 0x04, 227: 0x08, 228: 0x10, 229: 0x20, 230: 0x40, 231: 0x80 };
const MEDIA_TARGET = { // upstream picker codes -> (type, code1, code2) on 320F
  127: [48, 226, 0], 128: [48, 233, 0], 129: [48, 234, 0],
  205: [48, 205, 0], 181: [48, 181, 0], 182: [48, 182, 0],
};

function buildFrame(arg0, cmd, len, args = [], head = 0) {
  const f = new Uint8Array(DATA_LEN);
  f[0] = head & 0xff; f[1] = arg0 & 0xff; f[2] = cmd & 0xff; f[3] = len & 0xff;
  args.forEach((v, i) => { if (4 + i < DATA_LEN) f[4 + i] = v & 0xff; });
  return f;
}
function parseFrame(bytes, cmd) {
  if (!bytes || bytes.length < 8) return null;
  const frame = bytes[0] === 4 ? bytes.subarray(1) : bytes;
  if (frame.length < 7 || frame[2] !== (cmd & 0xff)) return null;
  return { status: frame[6], payload: frame.subarray(7) };
}
function parseFunc(p) {
  return {
    raw: Array.from(p),
    profile: p[0], lightMode: p[1], lightBrightness: p[2], hwSpeed: p[3],
    lightSpeed: Math.max(0, 4 - p[3]), lightDirection: p[4], mixColor: p[5],
    lightR: p[6], lightG: p[7], lightB: p[8],
    customBaseR: p[10], customBaseG: p[11], customBaseB: p[12],
    lightGroup: p[18], keyWasd: p[19], sixKeyNoConflict: p[20], lockWin: p[21],
    reportRate: p[22], hitRate: p[23], hitDelay: p[24],
    lightColor: [p[34], p[33], p[32]],
  };
}
function buildFunc(values, base) {
  const block = new Uint8Array(56);
  if (base) block.set(Array.from(base).slice(0, 56));
  const map = {
    profile: 0, lightMode: 1, lightBrightness: 2, lightDirection: 4, mixColor: 5,
    lightR: 6, lightG: 7, lightB: 8, customBaseR: 10, customBaseG: 11, customBaseB: 12,
    lightGroup: 18, keyWasd: 19, sixKeyNoConflict: 20, lockWin: 21,
    reportRate: 22, hitRate: 23, hitDelay: 24,
  };
  for (const [k, idx] of Object.entries(map)) {
    if (values[k] === undefined) continue;
    const colorish = /^(light[RGB]|customBase)/.test(k);
    block[idx] = clamp(values[k], 0, colorish ? 0xf7 : 0xff) & 0xff;
  }
  if (values.lightSpeed !== undefined) block[3] = (4 - clamp(values.lightSpeed, 0, 4)) & 0xff;
  if (values.lightColor) {
    const [r, g, b] = values.lightColor;
    block[32] = b & 0xff; block[33] = g & 0xff; block[34] = r & 0xff;
  }
  return block;
}
function parseKeymap(bytes) {
  const keys = [];
  for (let i = 0; i < 128; i++)
    keys.push({ index: i, type: bytes[3*i] || 0, code1: bytes[3*i+1] || 0, code2: bytes[3*i+2] || 0 });
  return keys;
}
function serializeKeymap(keys) {
  const b = new Uint8Array(KEYMAP_BYTES);
  for (let i = 0; i < 128; i++) {
    const k = keys[i] || { type: 0, code1: 0, code2: 0 };
    b[3*i] = k.type & 0xff; b[3*i+1] = k.code1 & 0xff; b[3*i+2] = k.code2 & 0xff;
  }
  return b;
}
function effectiveUsage(k) {
  if (k.type !== 32 && k.type !== 18) return null;
  if (k.code2) return k.code2;
  if (k.code1) { const hit = Object.entries(MOD_BIT).find(([, bit]) => bit === k.code1); if (hit) return Number(hit[0]); }
  return null;
}

export class EvoFoxRoninHID {
  constructor(onLog = console.log) {
    this.device = null;
    this.reportId = 4;
    this.reportCount = 63;
    this.isConnected = false;
    this.isOnline = false;
    this.deviceMode = 'Disconnected'; // 'USB' on 320F (config is USB-only)
    this.battery = 100;
    this.isCharging = true; // USB-powered in config mode; no battery readout on this protocol
    this.firmwareVersion = 'Unknown';
    this.actualVid = null;
    this.actualPid = null;
    this.onLog = onLog;
    this.onKeyPress = null; this.onKeyRelease = null; this._prevKeys = null;
    this.onStatusChange = null;
    this._inbox = [];
    this._chain = Promise.resolve();
    this._cache = { func: null, factory: {}, user: {}, colors: null, lightMatrix: null, slotByCode: null, base: null };
    this._remapTimers = {};
    this._remapPending = {};
  }
  log(msg, type = 'info') { if (this.onLog) this.onLog(msg, type); }
  _tauriInvoke() { return globalThis.window?.__TAURI__?.core?.invoke || null; }
  isSupported() { return Boolean(this._tauriInvoke()) || (typeof navigator !== 'undefined' && 'hid' in navigator); }
  _model(pid) { return DEVICE_CONFIG.models.find(m => m.productId === pid) || null; }
  _hasVendorCollection(d) {
    return d && d.collections && d.collections.some(c => c.usagePage === DEVICE_CONFIG.usagePage && c.usage === DEVICE_CONFIG.usage);
  }
  _makeTauriDevice(info) {
    const invoke = this._tauriInvoke();
    const dev = {
      vendorId: info.vendorId,
      productId: info.productId,
      productName: info.productName || 'EvoFox Ronin TKL',
      opened: true,
      _isTauri: true,
      collections: [{ usagePage: DEVICE_CONFIG.usagePage, usage: DEVICE_CONFIG.usage, outputReports: [{ reportId: 4, items: [{ reportCount: 63 }] }] }],
      open: async () => { dev.opened = true; },
      close: async () => { await invoke('hid_disconnect'); dev.opened = false; },
      sendReport: async (_rid, frame) => { await invoke('hid_send_report', { data: Array.from(frame) }); },
    };
    return dev;
  }

  async getAuthorizedDevices() {
    const invoke = this._tauriInvoke();
    if (invoke) {
      try {
        const info = await invoke('hid_connect');
        return [this._makeTauriDevice(info)];
      } catch { return []; }
    }
    if (!this.isSupported()) return [];
    try {
      const devices = await navigator.hid.getDevices();
      return devices.filter(d => d.vendorId === DEVICE_CONFIG.vendorId && this._model(d.productId) && this._hasVendorCollection(d));
    } catch (err) { this.log(`Error reading authorized devices: ${err.message}`, 'error'); return []; }
  }

  async requestConnection() {
    const invoke = this._tauriInvoke();
    if (invoke) {
      this.log('Connecting to EvoFox Ronin TKL (320F:5055) via native HID...');
      const info = await invoke('hid_connect');
      return await this.connect(this._makeTauriDevice(info));
    }
    if (!this.isSupported()) throw new Error('WebHID is not supported in this browser. Please use Google Chrome, Chromium, Microsoft Edge, or Opera.');
    const filters = DEVICE_CONFIG.models.map(m => ({
      vendorId: DEVICE_CONFIG.vendorId, productId: m.productId,
      usagePage: DEVICE_CONFIG.usagePage, usage: DEVICE_CONFIG.usage,
    }));
    this.log('Requesting EvoFox Ronin TKL (320F:5055) access from browser...');
    const devices = await navigator.hid.requestDevice({ filters });
    if (!devices || devices.length === 0) throw new Error('No device was selected.');
    return await this.connect(devices[0]);
  }

  async connect(hidDevice) {
    if (!hidDevice) throw new Error('Invalid HID device handle');
    const model = this._model(hidDevice.productId);
    if (hidDevice.vendorId !== DEVICE_CONFIG.vendorId || !model) {
      this.log(`Hardware identity verification failed: VID 0x${(hidDevice.vendorId||0).toString(16)}, PID 0x${(hidDevice.productId||0).toString(16)} is not the 320F Ronin TKL variant this Ronin Deck drives.`, 'error');
      throw new Error('INCOMPATIBLE_DEVICE');
    }
    if (!this._hasVendorCollection(hidDevice)) {
      const authorized = await navigator.hid.getDevices();
      const vendorEndpoint = authorized.find(d => d.vendorId === hidDevice.vendorId && d.productId === hidDevice.productId && this._hasVendorCollection(d));
      if (vendorEndpoint) { hidDevice = vendorEndpoint; this.log('Auto-redirected to the vendor config endpoint (FF1C/0092).', 'info'); }
      else throw new Error('Please select the config interface (FF1C) in the prompt, and make sure the keyboard is in USB mode (Fn + 5). In Bluetooth mode the config collection does not exist.');
    }
    this.device = hidDevice;
    // Report id/count from the vendor collection (expected: 4 / 63).
    this.reportId = 4; this.reportCount = 63;
    for (const c of this.device.collections || []) {
      if (c.usagePage === DEVICE_CONFIG.usagePage && c.usage === DEVICE_CONFIG.usage && c.outputReports?.length) {
        const out = c.outputReports[0];
        if (out.reportId !== undefined) this.reportId = out.reportId;
        const item = out.items?.find(i => i.reportCount);
        if (item) this.reportCount = item.reportCount;
        break;
      }
    }
    if (!this.device.opened) { this.log(`Opening HID connection to ${hidDevice.productName || 'EvoFox Ronin TKL'}...`); await this.device.open(); }
    this.device.oninputreport = (event) => this._handleInputReport(event);
    this.isConnected = true;
    this.deviceMode = 'USB';
    this.isOnline = true;
    this.actualVid = hidDevice.vendorId; this.actualPid = hidDevice.productId;
    this.log(`Connected to ${hidDevice.productName || 'EvoFox Ronin TKL'} in USB config mode (report ${this.reportId})`, 'success');
    await this._preload();
    await this.refreshDeviceStatus();
    return this;
  }

  async disconnect() {
    for (const layer of Object.keys(this._remapTimers || {})) clearTimeout(this._remapTimers[layer]);
    this.isConnected = false; this.isOnline = false; this.deviceMode = 'Disconnected';
    if (this.device && this.device.opened) { try { await this.device.close(); } catch (e) { console.warn('Error closing HID device:', e); } }
    this.device = null;
    this._cache = { func: null, factory: {}, user: {}, colors: null, lightMatrix: null, slotByCode: null, base: null };
    this._streamPrev = null;
    this.log('Disconnected from EvoFox Ronin TKL.');
  }

  _handleInputReport(event) {
    if (event.reportId === 1) { this._hkBitmap(event.data); return; }
    if (event.reportId === 0) { this._hkBoot(event.data); return; }
    if (event.reportId !== undefined && event.reportId !== this.reportId) return;
    const data = new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength);
    this._inbox.push(data);
  }

  /* -------- low-level request (serialized; whole conversations stay atomic) -------- */
  _request(arg0, cmd, len, args = [], head = 0) {
    const run = async () => {
      if (!this.device || !this.device.opened) throw new Error('Device is not connected');
      const frame = buildFrame(arg0, cmd, len, args, head);
      if (this.device._isTauri) {
        const invoke = this._tauriInvoke();
        const res = await invoke('hid_request', { data: Array.from(frame), timeoutMs: 450 });
        const parsed = parseFrame(new Uint8Array(res), cmd);
        if (!parsed) throw new Error(`Invalid response (cmd 0x${cmd.toString(16)}).`);
        if (parsed.status === 0xff) throw new Error(`Keyboard NAK on cmd 0x${cmd.toString(16)} — frame rejected. Is the keyboard in USB mode (Fn + 5)?`);
        if (parsed.status !== 0) throw new Error(`Unexpected status 0x${parsed.status.toString(16)} (cmd 0x${cmd.toString(16)})`);
        return parsed.payload;
      }
      this._inbox.length = 0;
      await this.device.sendReport(this.reportId, frame);
      const deadline = Date.now() + 1500;
      while (Date.now() < deadline) {
        const msg = this._inbox.shift();
        if (!msg) { await new Promise(r => setTimeout(r, 5)); continue; }
        const parsed = parseFrame(msg, cmd);
        if (!parsed) continue;
        if (parsed.status === 0xff) throw new Error(`Keyboard NAK on cmd 0x${cmd.toString(16)} — frame rejected. Is the keyboard in USB mode (Fn + 5)?`);
        if (parsed.status !== 0) throw new Error(`Unexpected status 0x${parsed.status.toString(16)} (cmd 0x${cmd.toString(16)})`);
        return parsed.payload;
      }
      throw new Error(`No response from keyboard (cmd 0x${cmd.toString(16)}). Check USB mode (Fn + 5) and cable.`);
    };
    const p = this._chain.then(run, run);
    this._chain = p.catch(() => {});
    return p;
  }
  // NKRO keyboard report (id 1): 15-byte bitmap, usage = bit + 4.
  // Boot-protocol keyboard report (interface 0, no report id): fallback
  // press source if NKRO reports are not delivered. Suppressed while NKRO
  // traffic is recent so the same press never fires twice.
  _hkBoot(dataView) {
    let bytes = new Uint8Array(dataView.buffer, dataView.byteOffset, dataView.byteLength);
    if (bytes.length === 9 && bytes[0] === 0) bytes = bytes.subarray(1);
    if (bytes.length < 8) return;
    if (this._lastNkroAt && Date.now() - this._lastNkroAt < 800) return;
    const codes = new Set();
    for (let i = 2; i < 8; i++) if (bytes[i] > 3) codes.add(bytes[i]);
    const prev = this._prevBoot || new Set();
    for (const c of codes) if (!prev.has(c)) this.onKeyPress?.(c);
    for (const c of prev) if (!codes.has(c)) this.onKeyRelease?.(c);
    this._prevBoot = codes;
  }
  _hkBitmap(dataView) {
    let bytes = new Uint8Array(dataView.buffer, dataView.byteOffset, dataView.byteLength);
    if (bytes.length === 16 && bytes[0] === 1) bytes = bytes.subarray(1);
    if (bytes.length < 15) return;
    this._lastNkroAt = Date.now();
    const prev = this._prevKeys || new Uint8Array(15);
    for (let i = 0; i < 15; i++) {
      const pressed = bytes[i] & ~prev[i], released = prev[i] & ~bytes[i];
      for (let b = 0; b < 8; b++) {
        if (pressed & (1 << b)) this.onKeyPress?.(4 + i * 8 + b);
        if (released & (1 << b)) this.onKeyRelease?.(4 + i * 8 + b);
      }
    }
    this._prevKeys = Uint8Array.from(bytes.subarray(0, 15));
  }

  async _startStop(headCmd) { await this._request(0, headCmd, 0, [], headCmd); }
  async _readChunks(cmd, total, arg0For = () => 0) {
    const out = [];
    for (let off = 0; off < total; off += CHUNK) {
      const len = Math.min(CHUNK, total - off);
      const payload = await this._request(arg0For(), cmd, len, [off & 0xff, (off >> 8) & 0xff, 0]);
      out.push(...payload);
    }
    return Uint8Array.from(out.slice(0, total));
  }

  /* -------- preload / caches -------- */
  async _preload() {
    try {
      const basePayload = await this._request(0, CMD.BASE_INFO, 34);
      if (basePayload.length >= 32) {
        this._cache.base = {
          vendorId: u16le(basePayload, 21), productId: u16le(basePayload, 23),
          firmwareVer: u16le(basePayload, 25),
        };
        const v = this._cache.base.firmwareVer;
        this.firmwareVersion = `${v >> 8}.${String(v & 0xff).padStart(2, '0')}`;
        this.actualVid = this._cache.base.vendorId; this.actualPid = this._cache.base.productId;
      }
      this._cache.func = parseFunc(await this._request(0, CMD.GET_FUNC, 56, [0, 0, 0]));
      for (const layer of [0, 1]) {
        this._cache.factory[layer] = parseKeymap(await this._readChunks(CMD.GET_FACTORY, KEYMAP_BYTES, () => layer));
        this._cache.user[layer] = parseKeymap(await this._readChunks(CMD.GET_USER, KEYMAP_BYTES, () => layer));
      }
      this._cache.lightMatrix = Array.from(await this._readChunks(CMD.LIGHT_MATRIX, 128));
      this._buildSlotMap();
      this.log(`Preloaded 320F state: FW ${this.firmwareVersion}, effect ${this._cache.func.lightMode}, user keymaps L0/L1.`, 'success');
    } catch (e) {
      this.log(`Preload failed: ${e.message}`, 'error');
      throw new Error(`Could not talk to the keyboard in USB config mode. Switch it to wired (Fn + 5) and reconnect. (${e.message})`);
    }
  }
  _buildSlotMap() {
    const map = new Map(); let fnSlot = null;
    (this._cache.factory[0] || []).forEach((k, slot) => {
      const u = effectiveUsage(k);
      if (u != null && !map.has(u)) map.set(u, slot);
      if (fnSlot === null && (k.type === 31 || k.type === 160)) fnSlot = slot;
    });
    this._cache.slotByCode = map; this._cache.fnSlot = fnSlot;
  }
  _slotForCode(code) {
    if (code === 223 || code === 174) return this._cache.fnSlot;
    return this._cache.slotByCode?.get(code) ?? null;
  }
  async _ensureColors() {
    if (!this._cache.colors) this._cache.colors = Array.from(await this._readChunks(CMD.GET_COLORS, COLOR_BYTES));
    if (!this._cache.lightMatrix) this._cache.lightMatrix = Array.from(await this._readChunks(CMD.LIGHT_MATRIX, 128));
  }

  async refreshDeviceStatus() {
    if (!this.isConnected) return { battery: this.battery, isCharging: this.isCharging, mode: this.deviceMode, isOnline: this.isOnline, firmwareVersion: this.firmwareVersion };
    try {
      const basePayload = await this._request(0, CMD.BASE_INFO, 34);
      if (basePayload.length >= 32) {
        const v = u16le(basePayload, 25);
        this.firmwareVersion = `${v >> 8}.${String(v & 0xff).padStart(2, '0')}`;
        this.actualVid = u16le(basePayload, 21); this.actualPid = u16le(basePayload, 23);
      }
      if (!this._cache.func) this._cache.func = parseFunc(await this._request(0, CMD.GET_FUNC, 56, [0, 0, 0]));
    } catch (e) { this.log(`Status poll failed: ${e.message}`, 'warning'); }
    this.battery = 100; this.isCharging = true; // USB-powered; protocol has no battery readout.
    const settings = this._cache.func ? {
      lockWin: this._cache.func.lockWin, keyWasd: this._cache.func.keyWasd,
      sixKeyNoConflict: this._cache.func.sixKeyNoConflict,
      reportRate: this._cache.func.reportRate, hitRate: this._cache.func.hitRate, hitDelay: this._cache.func.hitDelay,
    } : null;
    const status = { isOnline: this.isOnline, deviceMode: this.deviceMode, battery: this.battery, isCharging: this.isCharging, firmwareVersion: this.firmwareVersion, settings };
    if (this.onStatusChange) this.onStatusChange(status);
    return { battery: this.battery, isCharging: this.isCharging, mode: this.deviceMode, isOnline: this.isOnline, firmwareVersion: this.firmwareVersion };
  }

  /* -------- lighting (same signature as the original engine) -------- */
  async _writeFunc(values) {
    // Fresh read every write: picks up onboard changes (Fn+Del power state,
    // Fn+\ effect cycles) instead of rewriting a stale cached snapshot.
    try { this._cache.func = parseFunc(await this._request(0, CMD.GET_FUNC, 56, [0, 0, 0])); } catch {}
    if (!this._cache.func) this._cache.func = parseFunc(await this._request(0, CMD.GET_FUNC, 56, [0, 0, 0]));
    const block = buildFunc(values, this._cache.func.raw);
    if (block[9] === 0) block[9] = 6; // heal poisoned stageFlag (sparse third-party writes zero it -> dark board)
    await this._startStop(CMD.START);
    await this._request(0, CMD.SET_FUNC, 56, [0, 0, 0, ...block]);
    await this._startStop(CMD.STOP);
    this._cache.func = parseFunc(block);
  }
  async setLightMode({ mode, brightness = 5, speed = 3, direction, colorIndex = 7, colorindex, customColor }) {
    if (mode >= 900) { this.log(`Effect ${mode} is preview-only in this app — not written to hardware.`); return true; }
    if (mode === 29) { this.log('Firmware Audio wave (29) is inert on this revision — routed to the Mic Wave stream instead.'); return true; }
    const ci = colorindex !== undefined ? colorindex : colorIndex;
    const values = {
      lightMode: mode,
      lightBrightness: clamp((brightness ?? 5) - 1, 0, 4),
      lightSpeed: clamp((speed ?? 3) - 1, 0, 4),
    };
    if (direction !== undefined && direction !== 255) values.lightDirection = direction; // 255 = unset: preserve board byte
    if (ci === 7) values.mixColor = 1;
    else if (ci === 8 && /^#[0-9a-f]{6}$/i.test(customColor || '')) {
      const h = customColor.replace('#', '');
      const r = parseInt(h.slice(0, 2), 16) || 0, g = parseInt(h.slice(2, 4), 16) || 0, b = parseInt(h.slice(4, 6), 16) || 0;
      values.mixColor = 0; values.lightR = r; values.lightG = g; values.lightB = b;
      values.lightColor = [r, g, b];
    }
    else {
      const pal = COLOR_PALETTE[ci] || COLOR_PALETTE[7];
      const hex = (pal.hex || '#ffffff').replace('#', '');
      const r = parseInt(hex.slice(0, 2), 16) || 0, g = parseInt(hex.slice(2, 4), 16) || 0, b = parseInt(hex.slice(4, 6), 16) || 0;
      values.mixColor = 0; values.lightR = r; values.lightG = g; values.lightB = b;
      values.lightColor = [r, g, b];
    }
    this.log(`Applying lighting mode ${mode} (brightness ${values.lightBrightness}, speed ${values.lightSpeed}, colour ${ci})`);
    await this._writeFunc(values);
    return true;
  }
  async setLightBoxMode() {
    this.log('Side-strip lighting is not exposed by the 320F firmware — ignored in this Ronin Deck.', 'warning');
    return true;
  }

  /* -------- per-key colours: app index -> slot -> light-matrix colour idx -------- */
  async setUserLightAllKeys(keyColors) {
    if (!keyColors?.length) return;
    await this._ensureColors();
    const table = Uint8Array.from(this._cache.colors);
    let applied = 0, unmapped = 0;
    for (const item of keyColors) {
      const key = KEYBOARD_LAYOUT.find(k => k.index === item.index);
      if (!key) continue;
      const slot = this._slotForCode(key.code);
      const ci = slot != null ? this._cache.lightMatrix[slot] : 0xff;
      if (ci == null || ci === 0xff) { unmapped++; continue; }
      const hex = String(item.color || '#000000').replace('#', '');
      table[ci*3] = parseInt(hex.slice(0,2), 16) || 0;
      table[ci*3+1] = parseInt(hex.slice(2,4), 16) || 0;
      table[ci*3+2] = parseInt(hex.slice(4,6), 16) || 0;
      applied++;
    }
    this.log(`Uploading per-key colours: ${applied} keys mapped, ${unmapped} keys have no colour slot on this firmware.`);
    await this._startStop(CMD.START);
    for (let off = 0; off < COLOR_BYTES; off += CHUNK) {
      const chunk = table.subarray(off, off + CHUNK);
      await this._request(0, CMD.SET_COLORS, chunk.length, [off & 0xff, (off >> 8) & 0xff, 0, ...chunk]);
    }
    await this._startStop(CMD.STOP);
    this._cache.colors = Array.from(table);
    this._streamPrev = Uint8Array.from(table);
    // Per-key colours are only visible in Custom mode (19) on this firmware.
    await this._writeFunc({ lightMode: 19 });
    this.log('Per-key colours saved to keyboard (Custom mode 19).', 'success');
  }

  /* -------- live preview streaming (preview-only effects -> hardware) -------- */
  async streamFrameFromSamples(samples) {
    await this._ensureColors();
    const byIndex = new Map(samples.map(s => [s.index, s]));
    const table = new Uint8Array(COLOR_BYTES);
    for (const k of KEYBOARD_LAYOUT) {
      const s = byIndex.get(k.index);
      if (!s) continue;
      const slot = this._slotForCode(k.code);
      const ci = slot != null ? this._cache.lightMatrix[slot] : 0xff;
      if (ci == null || ci === 0xff) continue;
      const f = Math.max(0, Math.min(1, s.lit ?? 1));
      table[ci*3] = Math.min(247, Math.round(s.r * f));
      table[ci*3+1] = Math.min(247, Math.round(s.g * f));
      table[ci*3+2] = Math.min(247, Math.round(s.b * f));
    }
    // Diff: only changed 56-byte chunks go on the wire.
    const prev = this._streamPrev;
    const changed = [];
    for (let off = 0; off < COLOR_BYTES; off += CHUNK) {
      const chunk = table.subarray(off, off + CHUNK);
      if (!prev || chunk.some((v, i) => v !== prev[off + i])) changed.push(off);
    }
    if (!changed.length) return;
    // Pipelined: sendReport resolves on USB transfer (not app ACK); the
    // device processes frames sequentially. Measured ~7x faster than
    // ACK-waited writes (14ms vs 108ms per full frame on fw 1.00).
    if (this.device._isTauri) {
      const invoke = this._tauriInvoke();
      const frames = [Array.from(buildFrame(0, CMD.START, 0, [], 1))];
      for (const off of changed) {
        const chunk = table.subarray(off, off + CHUNK);
        frames.push(Array.from(buildFrame(0, CMD.SET_COLORS, chunk.length, [off & 0xff, (off >> 8) & 0xff, 0, ...chunk])));
      }
      frames.push(Array.from(buildFrame(0, CMD.STOP, 0, [], 2)));
      await invoke('hid_send_pipelined', { frames });
    } else {
      const send = (frame) => this.device.sendReport(this.reportId, frame);
      await send(buildFrame(0, CMD.START, 0, [], 1));
      for (const off of changed) {
        const chunk = table.subarray(off, off + CHUNK);
        await send(buildFrame(0, CMD.SET_COLORS, chunk.length, [off & 0xff, (off >> 8) & 0xff, 0, ...chunk]));
      }
      await send(buildFrame(0, CMD.STOP, 0, [], 2));
    }
    this._inbox.length = 0;
    this._streamPrev = table;
    this._cache.colors = Array.from(table);
  }

  /* -------- remapping: single-key changes, coalesced layer writes -------- */
  _entryForTarget(sourceCode, targetCode, layer) {
    if (targetCode === sourceCode) {
      const f = this._cache.factory[layer];
      const slot = this._slotForCode(sourceCode);
      if (f && slot != null) return { ...f[slot] };
    }
    if (MEDIA_TARGET[targetCode]) { const [type, c1, c2] = MEDIA_TARGET[targetCode]; return { type, code1: c1, code2: c2 }; }
    if (MOD_BIT[targetCode] !== undefined) return { type: 32, code1: MOD_BIT[targetCode], code2: 0 };
    if (targetCode === 223 || targetCode === 174) return { type: 31, code1: 1, code2: 0 };
    if (targetCode >= 1101 && targetCode <= 1105) return { type: 16, code1: [1, 2, 4, 8, 16][targetCode - 1101], code2: 0 }; // mouse
    if (targetCode >= 2001 && targetCode < 2100) return { type: 80, code1: targetCode - 2000, code2: 0 }; // lighting/advanced
    if (targetCode >= 3001 && targetCode <= 3008) return { type: 80, code1: targetCode - 3000, code2: 0 }; // Fn/To layers
    if (targetCode === 3100) return { type: 31, code1: 1, code2: 0 }; // Fn hold
    return { type: 32, code1: 0, code2: targetCode };
  }
  async setKeyRemap(layer, sourceKeyCode, targetKeyCode) {
    if (!this._cache.user[layer]) {
      this._cache.user[layer] = parseKeymap(await this._readChunks(CMD.GET_USER, KEYMAP_BYTES, () => layer));
      if (!this._cache.factory[layer]) this._cache.factory[layer] = parseKeymap(await this._readChunks(CMD.GET_FACTORY, KEYMAP_BYTES, () => layer));
      this._buildSlotMap();
    }
    const slot = this._slotForCode(sourceKeyCode);
    if (slot == null) { const m = `No keymap slot found for HID code ${sourceKeyCode} on this board.`; this.log(m, 'error'); throw new Error(m); }
    this._cache.user[layer][slot] = this._entryForTarget(sourceKeyCode, targetKeyCode, layer);
    this.log(`Remapping layer ${layer} slot ${slot} (HID ${sourceKeyCode}) -> ${targetKeyCode}`);
    return new Promise((resolve, reject) => {
      (this._remapPending[layer] ||= []).push({ resolve, reject });
      clearTimeout(this._remapTimers[layer]);
      this._remapTimers[layer] = setTimeout(async () => {
        const pending = this._remapPending[layer] || []; this._remapPending[layer] = [];
        try {
          const bytes = serializeKeymap(this._cache.user[layer]);
          await this._startStop(CMD.START);
          for (let off = 0; off < KEYMAP_BYTES; off += CHUNK) {
            const chunk = bytes.subarray(off, off + CHUNK);
            await this._request(0, CMD.SET_USER, chunk.length, [off & 0xff, (off >> 8) & 0xff, layer, ...chunk]);
          }
          await this._startStop(CMD.STOP);
          pending.forEach(p => p.resolve(true));
        } catch (e) {
          try { this._cache.user[layer] = parseKeymap(await this._readChunks(CMD.GET_USER, KEYMAP_BYTES, () => layer)); } catch {}
          pending.forEach(p => p.reject(e));
        }
      }, 220);
    });
  }

  /* -------- settings (320F real fields; replaces sleep/response/fn-mode) -------- */
  async getSettings() {
    if (!this._cache.func) this._cache.func = parseFunc(await this._request(0, CMD.GET_FUNC, 56, [0, 0, 0]));
    const f = this._cache.func;
    return { lockWin: f.lockWin, keyWasd: f.keyWasd, sixKeyNoConflict: f.sixKeyNoConflict, reportRate: f.reportRate, hitRate: f.hitRate, hitDelay: f.hitDelay };
  }
  async setSettings(s) {
    const values = {};
    if (s.lockWin !== undefined) values.lockWin = s.lockWin ? 1 : 0;
    if (s.keyWasd !== undefined) values.keyWasd = s.keyWasd ? 1 : 0;
    if (s.sixKeyNoConflict !== undefined) values.sixKeyNoConflict = s.sixKeyNoConflict;
    if (s.reportRate !== undefined) values.reportRate = s.reportRate;
    if (s.hitRate !== undefined) values.hitRate = s.hitRate;
    if (s.hitDelay !== undefined) values.hitDelay = s.hitDelay;
    await this._writeFunc(values);
    return true;
  }
  // Compatibility stubs for the original settings UI (stubbed out in app.js).
  async setSleepLevel() { this.log('Sleep timer is not exposed by the 320F firmware — ignored.', 'warning'); return true; }
  async setResponseLevel() { this.log('Key response level is not exposed by the 320F firmware — use Hit rate/delay in Device Settings.', 'warning'); return true; }
  async setFnLayerMode() { this.log('Fn layer mode is not exposed by the 320F firmware — ignored.', 'warning'); return true; }

  async restoreFactoryDefaults() {
    this.log('Sending factory reset (cmd 0x0D) to EvoFox Ronin TKL...', 'warn');
    await this._startStop(CMD.START);
    await this._request(0, CMD.FACTORY_RESET, 0);
    await this._startStop(CMD.STOP);
    await new Promise(r => setTimeout(r, 250));
    this._cache = { func: null, factory: {}, user: {}, colors: null, lightMatrix: null, slotByCode: null, base: null };
    await this._preload();
    await this.refreshDeviceStatus();
    this.log('Factory defaults restored.', 'success');
    return true;
  }

  // Compatibility shim (unused by the app shell): sends one raw data frame.
  async sendRawPacket(buffer65, expectReply = false, timeoutMs = 1500) {
    if (!this.device || !this.device.opened) throw new Error('Device is not connected');
    const frame = Uint8Array.from(Buffer.from(buffer65.slice(1)).slice(0, DATA_LEN));
    const padded = new Uint8Array(DATA_LEN); padded.set(frame);
    await this.device.sendReport(this.reportId, padded);
    if (!expectReply) return true;
    return new Promise((resolve) => {
      const t0 = Date.now();
      const tick = () => {
        const msg = this._inbox.shift();
        if (msg) return resolve(msg);
        if (Date.now() - t0 > timeoutMs) return resolve(null);
        setTimeout(tick, 10);
      };
      tick();
    });
  }
  createBasePacket() { throw new Error('createBasePacket is part of the 1A2C protocol and is disabled in this 320F build.'); }
  async delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
}
