// High-performance real-time RGB Lighting Engine & Keystroke Visualizer for EvoFox Ronin 75%
import { COLOR_PALETTE } from './config.js';

function hslToRgb(h, s, l) {
  let r, g, b;
  h = ((h % 360) + 360) % 360;
  if (s === 0) {
    r = g = b = l;
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hue2rgb = (t) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    r = hue2rgb(h / 360 + 1 / 3);
    g = hue2rgb(h / 360);
    b = hue2rgb(h / 360 - 1 / 3);
  }
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.substring(0, 2), 16) || 0,
    parseInt(clean.substring(2, 4), 16) || 0,
    parseInt(clean.substring(4, 6), 16) || 0
  ];
}

export class KeyboardLightingVisualizer {
  constructor(stageEl, keys) {
    this.stageEl = stageEl;
    this.keys = keys;
    this.keyElements = new Map();
    this.isRunning = false;
    this.rafId = null;

    // Lighting parameters
    this.mode = 1; // 1 = Flow
    this.brightness = 5;
    this.speed = 3;
    this.direction = 0;
    this.colorIndex = 7; // Rainbow by default
    this.customColors = {}; // keyIndex -> hex
    this.reactiveBg = 'off'; // 'off' = only reactive keys light; 'dim' = others stay dimly lit
    this.eqMode = 'bottom'; this.eqSensitivity = 1; this.eqColor = 'rainbow'; this.eqBeat = 0.35; this.customColorHex = null; this.audioLevels = null; this.micAnalyser = null;

    // Side strip underglow parameters
    this.boxlightMode = 1;
    this.boxBrightness = 5;
    this.boxSpeed = 3;

    // Keystroke Interactive State (for reactive modes & clicks)
    this.activeRipples = []; // { x, y, startTime, color }
    this.keyPressStates = new Map(); // keyIndex -> { pressTime, releaseTime, isDown }

    // Auto Demo state for hands-free reactive testing
    this.autoDemo = false;
    this.autoDemoInterval = null;

    this._stripL = document.getElementById('stripLeft');
    this._stripR = document.getElementById('stripRight');
    this._haloL = document.getElementById('haloLeft');
    this._haloR = document.getElementById('haloRight');

    this._lastFrame = new Map();
    this._sentDom = new Map();
    this._wasDown = new Set();
    this._sparks = new Map(); // keyIndex -> { startTime, color }
    this._snake = [[7, 3], [6, 3], [5, 3]];
    this._snakeDir = [1, 0];
    this._snakeNextDir = [1, 0];
    this._snakeFood = [11, 2];
    this._snakeLastTick = 0;
    this.onSnakeUpdate = null;
    this._spawnSnakeFood();

    // Game of Life (mode 916) 15x6 grid, Pong (mode 917), Chain Lightning (918), WPM Overdrive (919)
    this._golGrid = new Uint8Array(15 * 6);
    this._seedGol();
    this._golLastTick = 0;
    this._pong = { bx: 7.0, by: 2.5, vx: 0.9, vy: 0.65, p1: 2.5, p2: 2.5, lastTick: 0 };
    this._boltKeys = [];
    this._wpmPresses = [];

    this.refreshKeyElements();
  }

  refreshKeyElements() {
    this.keyElements.clear();
    const domKeys = this.stageEl.querySelectorAll('.key-cap');
    domKeys.forEach(el => {
      const idx = parseInt(el.dataset.index, 10);
      const keyData = this.keys.find(k => k.index === idx);
      if (keyData) {
        this.keyElements.set(idx, { el, data: keyData });
      }
    });
  }

  clearEffects() {
    this.activeRipples = [];
    this.keyPressStates.clear();
  }

  updateParams({ mode, brightness, speed, direction, colorIndex, customColors, boxlightMode, boxBrightness, boxSpeed, reactiveBg, eqMode, eqSensitivity, eqColor, eqBeat, customColorHex }) {
    if (mode !== undefined && mode !== this.mode) {
      this.mode = mode;
      this.clearEffects(); // Clean up previous mode's ripples and timers
    }
    if (brightness !== undefined) this.brightness = brightness;
    if (speed !== undefined) this.speed = speed;
    if (direction !== undefined) this.direction = direction;
    if (colorIndex !== undefined) this.colorIndex = colorIndex;
    if (customColors !== undefined) this.customColors = customColors;
    if (boxlightMode !== undefined) this.boxlightMode = boxlightMode;
    if (boxBrightness !== undefined) this.boxBrightness = boxBrightness;
    if (boxSpeed !== undefined) this.boxSpeed = boxSpeed;
    if (reactiveBg !== undefined) this.reactiveBg = reactiveBg;
    if (eqMode !== undefined) this.eqMode = eqMode;
    if (eqSensitivity !== undefined) this.eqSensitivity = eqSensitivity;
    if (eqColor !== undefined) this.eqColor = eqColor;
    if (eqBeat !== undefined) this.eqBeat = eqBeat;
    if (customColorHex !== undefined) this.customColorHex = customColorHex;
  }

  setAutoDemo(enabled) {
    this.autoDemo = !!enabled;
    if (this.autoDemoInterval) {
      clearInterval(this.autoDemoInterval);
      this.autoDemoInterval = null;
    }
    if (this.autoDemo) {
      this.triggerAutoDemoKey();
      this.autoDemoInterval = setInterval(() => {
        if (this.isRunning && this.autoDemo) {
          this.triggerAutoDemoKey();
        }
      }, 2200);
    }
  }

  triggerAutoDemoKey() {
    const demoIndices = [76, 10, 40, 9, 13, 21, 15]; // Space, G, Enter, F, J, 5, ESC
    const chosenIdx = demoIndices[Math.floor(Math.random() * demoIndices.length)];
    const key = this.keys.find(k => k.index === chosenIdx) || this.keys[35];
    if (key) {
      this.triggerKeyPress(key.index, key.x, key.y);
      setTimeout(() => this.triggerKeyRelease(key.index), 160);
    }
  }

  /**
   * Called when a key is pressed (either clicked with mouse or pressed on physical keyboard)
   */
  triggerKeyPress(keyIndex, x, y) {
    const now = performance.now();
    this.keyPressStates.set(keyIndex, { pressTime: now, isDown: true });
    (this._heat ||= new Map()).set(keyIndex, Math.min(1, (this._heat.get(keyIndex) || 0) + 0.45));

    // Spawn an expanding ripple for reactive modes (Ripple, Laser, Crossfire)
    const color = this.colorIndex === 7 ? hslToRgb((now * 0.2) % 360, 1, 0.5) : this.getBaseColorRgb();
    this.activeRipples.push({
      x: x !== undefined ? x : 8,
      y: y !== undefined ? y : 3,
      keyIndex,
      startTime: now,
      color
    });

    // Limit ripple queue size to preserve 60 FPS
    if (this.activeRipples.length > 10) {
      this.activeRipples.shift();
    }

    // Spawn nearby random key sparks (mode 915)
    if (this.mode === 915 && x !== undefined && y !== undefined) {
      const nearby = this.keys.filter(k => Math.hypot(k.x - x, k.y - y) <= 3.6);
      for (let i = 0; i < 6 && nearby.length; i++) {
        const pick = nearby[Math.floor(Math.random() * nearby.length)];
        const sc = this.colorIndex === 7 ? hslToRgb((now * 0.25 + i * 45) % 360, 1, 0.55) : color;
        this._sparks.set(pick.index, { startTime: now, color: sc });
      }
      this._sparks.set(keyIndex, { startTime: now, color });
    }

    // Seed Game of Life (mode 916) around pressed key
    if (this.mode === 916 && x !== undefined && y !== undefined) {
      const gx = Math.min(14, Math.max(0, Math.round((x / 16.5) * 14)));
      const gy = Math.min(5, Math.max(0, Math.round(y)));
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [-1, 0]]) {
        const nx = (gx + dx + 15) % 15;
        const ny = (gy + dy + 6) % 6;
        this._golGrid[ny * 15 + nx] = 1;
      }
    }

    // Track Chain Lightning (mode 918) & WPM Overdrive (mode 919)
    if (x !== undefined && y !== undefined) {
      this._boltKeys.push({ x, y, t: now, color });
      if (this._boltKeys.length > 4) this._boltKeys.shift();
    }
    this._wpmPresses.push(now);
    if (this._wpmPresses.length > 80) this._wpmPresses.shift();
  }

  _spawnSnakeFood() {
    const cells = this.keys.map(k => [Math.min(14, Math.max(0, Math.round((k.x / 16.5) * 14))), Math.min(5, Math.max(0, Math.round(k.y)))]);
    for (let tries = 0; tries < 50; tries++) {
      const [fx, fy] = cells[Math.floor(Math.random() * cells.length)] || [11, 2];
      if (!this._snake.some(([sx, sy]) => sx === fx && sy === fy)) { this._snakeFood = [fx, fy]; return; }
    }
  }

  _seedGol() {
    this._golGrid.fill(0);
    // Glider + pulsar seed so Game of Life starts immediately active
    const pts = [[2,1],[3,2],[1,3],[2,3],[3,3],[9,1],[10,1],[10,2],[11,2],[10,3],[6,4],[7,4],[8,4]];
    for (const [gx, gy] of pts) this._golGrid[gy * 15 + gx] = 1;
  }

  _stepGol(t) {
    const interval = Math.max(110, 420 - this.speed * 60);
    if (t - this._golLastTick < interval) return;
    this._golLastTick = t;
    const next = new Uint8Array(15 * 6);
    let alive = 0;
    for (let y = 0; y < 6; y++) {
      for (let x = 0; x < 15; x++) {
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            n += this._golGrid[((y + dy + 6) % 6) * 15 + ((x + dx + 15) % 15)];
          }
        }
        const cur = this._golGrid[y * 15 + x];
        const v = cur ? (n === 2 || n === 3 ? 1 : 0) : (n === 3 ? 1 : 0);
        next[y * 15 + x] = v;
        alive += v;
      }
    }
    this._golGrid = next;
    if (alive < 4) this._seedGol();
  }

  _stepPong(t) {
    const dt = Math.min(0.06, (t - (this._pong.lastTick || t)) * 0.001);
    this._pong.lastTick = t;
    const spd = 4.2 + this.speed * 1.4;
    const p = this._pong;
    p.bx += p.vx * spd * dt;
    p.by += p.vy * spd * dt * 0.65;
    if (p.by <= 0.2) { p.by = 0.2; p.vy = Math.abs(p.vy); }
    if (p.by >= 4.8) { p.by = 4.8; p.vy = -Math.abs(p.vy); }
    p.p1 += (p.by - p.p1) * Math.min(1, dt * 6);
    p.p2 += (p.by - p.p2) * Math.min(1, dt * 5.2);
    if (p.bx <= 1.2) { p.bx = 1.2; p.vx = Math.abs(p.vx); p.vy += (Math.random() - 0.5) * 0.3; }
    if (p.bx >= 13.8) { p.bx = 13.8; p.vx = -Math.abs(p.vx); p.vy += (Math.random() - 0.5) * 0.3; }
  }

  resetSnake() {
    this._snake = [[7, 3], [6, 3], [5, 3]];
    this._snakeDir = [1, 0];
    this._snakeNextDir = [1, 0];
    this._snakeLastTick = performance.now();
    this._spawnSnakeFood();
    this.onSnakeUpdate?.({ snake: this._snake, food: this._snakeFood, score: 0 });
  }

  setSnakeDirection(dx, dy) {
    if (dx === -this._snakeDir[0] && dy === -this._snakeDir[1]) return; // no 180° reverse
    this._snakeNextDir = [dx, dy];
  }

  _stepSnake(t) {
    const interval = Math.max(110, 340 - this.speed * 45);
    if (!this._snakeLastTick) this._snakeLastTick = t;
    if (t - this._snakeLastTick < interval) return;
    this._snakeLastTick = t;
    this._snakeDir = this._snakeNextDir;
    const [hx, hy] = this._snake[0];
    const nx = hx + this._snakeDir[0], ny = hy + this._snakeDir[1];
    const hitWall = nx < 0 || nx > 14 || ny < 0 || ny > 5;
    const hitSelf = this._snake.some(([sx, sy]) => sx === nx && sy === ny);
    if (hitWall || hitSelf) {
      this._snake = [[7, 3], [6, 3], [5, 3]];
      this._snakeDir = [1, 0];
      this._snakeNextDir = [1, 0];
      this._spawnSnakeFood();
    } else {
      this._snake.unshift([nx, ny]);
      if (nx === this._snakeFood[0] && ny === this._snakeFood[1]) {
        this._spawnSnakeFood();
      } else {
        this._snake.pop();
      }
    }
    this.onSnakeUpdate?.({ snake: this._snake, food: this._snakeFood, score: Math.max(0, this._snake.length - 3) });
  }

  /**
   * Called when key is released
   */
  triggerKeyRelease(keyIndex) {
    const state = this.keyPressStates.get(keyIndex);
    if (state) {
      state.isDown = false;
      state.releaseTime = performance.now();
    }
  }

  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    const loop = (timestamp) => {
      if (!this.isRunning) return;
      try { this.renderFrame(timestamp); } catch (e) { console.warn('visualizer frame skipped:', e); }
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop() {
    this.isRunning = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.autoDemoInterval) {
      clearInterval(this.autoDemoInterval);
      this.autoDemoInterval = null;
    }
  }

  sampleFrame() { return this._lastFrame || new Map(); }

  getBaseColorRgb() {
    if (this.colorIndex === 8 && this.customColorHex) return hexToRgb(this.customColorHex);
    if (this.colorIndex >= 0 && this.colorIndex < 7) {
      return hexToRgb(COLOR_PALETTE[this.colorIndex].hex);
    }
    return [56, 189, 248]; // Electric cyan fallback
  }

  renderFrame(t) {
    if (this.keyElements.size === 0) {
      this._lastFrame = new Map();
    this._sentDom = new Map();
    this._wasDown = new Set();
    this._sparks = new Map(); // keyIndex -> { startTime, color }
    this._snake = [[7, 3], [6, 3], [5, 3]];
    this._snakeDir = [1, 0];
    this._snakeNextDir = [1, 0];
    this._snakeFood = [11, 2];
    this._snakeLastTick = 0;
    this.onSnakeUpdate = null;
    this._spawnSnakeFood();

    // Game of Life (mode 916) 15x6 grid, Pong (mode 917), Chain Lightning (918), WPM Overdrive (919)
    this._golGrid = new Uint8Array(15 * 6);
    this._seedGol();
    this._golLastTick = 0;
    this._pong = { bx: 7.0, by: 2.5, vx: 0.9, vy: 0.65, p1: 2.5, p2: 2.5, lastTick: 0 };
    this._boltKeys = [];
    this._wpmPresses = [];

    this.refreshKeyElements();
      if (this.keyElements.size === 0) return;
    }

    if (this.stageEl.offsetParent === null) return; // hidden stage: skip render cost
    const bFactor = this.brightness / 5; // 0.2 to 1.0
    const sFactor = 0.4 + this.speed * 0.35; // 0.75 to 2.15
    const isRainbow = this.colorIndex === 7;
    const bgOff = this.reactiveBg === 'off';
    // Audio beat tracking: energy flux drives the beat flash (mode 904).
    let micBins = null;
    if (this.mode === 904) {
      let avg = null;
      if (this.audioLevels?.length) {
        let s = 0; for (const v of this.audioLevels) s += v;
        avg = s / this.audioLevels.length;
      } else if (this.micAnalyser) {
        micBins = this._micBins || (this._micBins = new Uint8Array(64));
        this.micAnalyser.getByteFrequencyData(micBins);
        let s = 0; for (let i = 0; i < 32; i++) s += micBins[i];
        avg = s / 32 / 255;
      }
      if (avg != null) {
        const flux = avg - (this._beatPrevAvg ?? avg);
        this._beatPrevAvg = avg;
        if (flux > 0.03) this._beat = Math.min(1, Math.max(this._beat || 0, flux * 7));
        this._beat = (this._beat || 0) * 0.9;
      }
    }
    const baseRgb = this.getBaseColorRgb();

    // Clean up finished ripples older than 1.8 seconds
    this.activeRipples = this.activeRipples.filter(r => (t - r.startTime) < 1800);
    if (this.mode === 916) this._stepGol(t);
    if (this.mode === 917) this._stepPong(t);
    if (this._heat?.size) {
      const dt = t - (this._lastT || t); this._lastT = t;
      for (const [hk, hv] of this._heat) { const nv = hv - dt * 0.00035; if (nv <= 0) this._heat.delete(hk); else this._heat.set(hk, nv); }
    }

    // (No side strip on the Ronin 75%: the old underglow halo is not drawn.)

    // If lights off (320F firmware: mode 20; original board: mode 21)
    if (this.mode === 21 || this.mode === 20) {
      this.keyElements.forEach(({ el, data }) => {
        el.style.setProperty('--lit', '0');      // backlight off: legends unlit
        (this._lastFrame ||= new Map()).set(data.index, [0, 0, 0, 0]);
      });
      return;
    }

    // Per-Key Custom RGB mode (320F firmware: mode 19; original board: mode 23)
    if (this.mode === 23 || this.mode === 19) {
      this.keyElements.forEach(({ el, data }) => {
        const hex = this.customColors[data.index] || '#000000';   // unpainted = off
        const [r, g, b] = hexToRgb(hex);
        // Shine-through: the LED colour lights the legend and leaks around the cap.
        el.style.setProperty('--glow', `rgb(${r} ${g} ${b})`);
        el.style.setProperty('--lit', bFactor.toFixed(2));
        (this._lastFrame ||= new Map()).set(data.index, [r, g, b, bFactor]);
      });
      return;
    }

    // Dynamic Modes (Continuous vs Key-Reactive)
    if (this.mode === 914) this._stepSnake(t);
    this.keyElements.forEach(({ el, data }) => {
      const x = data.x;
      const y = data.y;
      const idx = data.index;

      let r = 0, g = 0, b = 0;
      let alpha = 0.35;

      // Keystroke state for tactile feedback
      const keyState = this.keyPressStates.get(idx);
      const isPhysicallyDown = keyState && keyState.isDown;
      const timeSincePress = keyState ? (t - keyState.pressTime) : 99999;

      // 320F firmware effect ids (preview semantics matched to each name).
      const xd = (() => { switch (this.direction) {
        case 0: return 16.5 - x;
        case 2: return 8.25 - Math.abs(x - 8.25);
        case 3: return Math.abs(x - 8.25);
        case 4: return y * 3;
        case 5: return (5.5 - y) * 3;
        case 6: { const a = Math.atan2(y - 2.75, x - 8.25); return ((a + Math.PI) / (2 * Math.PI)) * 16.5; }
        case 7: { const a = Math.atan2(y - 2.75, x - 8.25); return (1 - (a + Math.PI) / (2 * Math.PI)) * 16.5; }
        default: return x;
      } })();
      switch (this.mode) {
        case 1: { // Corrugated — diagonal bands roll across
          const v = Math.sin((x + y) * 0.9 - t * 0.004 * sFactor);
          [r, g, b] = isRainbow ? hslToRgb(((x + y) * 24 + t * 0.1 * sFactor) % 360, 1, 0.5) : baseRgb;
          alpha = 0.18 + 0.62 * Math.max(0, v);
          break;
        }
        case 2: { // Cloud — soft light drifts
          const v = Math.sin(x * 0.45 + t * 0.0016 * sFactor) * Math.cos(y * 0.7 - t * 0.0012 * sFactor);
          const inten = (v + 1) / 2;
          [r, g, b] = isRainbow ? hslToRgb((t * 0.03 * sFactor + inten * 80) % 360, 1, 0.5) : baseRgb;
          alpha = 0.16 + 0.5 * inten;
          break;
        }
        case 3: { // Serpentine — snake winds through the rows
          const seq = y * 17 + x;
          const head = (t * 0.02 * sFactor) % 115;
          const dist = Math.abs(seq - head);
          const snake = Math.max(0, 1 - dist / 7);
          [r, g, b] = isRainbow ? hslToRgb((head * 12) % 360, 1, 0.5) : baseRgb;
          alpha = 0.15 + snake * 0.78;
          break;
        }
        case 4: { // Spectrum — whole board cycles hue
          const hue = (t * 0.07 * sFactor) % 360;
          [r, g, b] = hslToRgb(hue, 1, 0.5);
          alpha = 0.5;
          break;
        }
        case 5: { // Breath — slow fade in/out
          const breath = 0.5 + 0.5 * Math.sin(t * 0.003 * sFactor);
          [r, g, b] = isRainbow ? hslToRgb((t * 0.04) % 360, 1, 0.5) : baseRgb;
          alpha = 0.15 + breath * 0.65;
          break;
        }
        case 6: { // Normal — static
          [r, g, b] = isRainbow ? [248, 250, 252] : baseRgb;
          alpha = 0.55;
          break;
        }
        case 7: { // Reaction — flash on press, decays
          [r, g, b] = baseRgb;
          alpha = bgOff ? 0.05 : 0.3;
          if (timeSincePress < 900) {
            const decay = 1 - timeSincePress / 900;
            alpha = 0.35 + decay * 0.65;
            const rip = [...this.activeRipples].reverse().find(rp => rp.keyIndex === idx);
            if (rip) [r, g, b] = rip.color;
            else if (isRainbow) [r, g, b] = hslToRgb((timeSincePress * 0.4) % 360, 1, 0.5);
          }
          break;
        }
        case 8: { // Ripples — expanding rings from pressed keys
          [r, g, b] = isRainbow ? hslToRgb((idx * 35) % 360, 1, 0.5) : baseRgb;
          let activeAlpha = bgOff ? 0.04 : 0.18 + 0.08 * bFactor;
          if (timeSincePress < 1800) activeAlpha = 0.25 + (1 - timeSincePress / 1800) * 0.75;
          for (const rip of this.activeRipples) {
            const elapsedSec = (t - rip.startTime) / 1000;
            const ringRadius = elapsedSec * 12 * sFactor;
            const dist = Math.hypot(x - rip.x, y - rip.y);
            const delta = Math.abs(dist - ringRadius);
            if (delta < 1.8) {
              const waveAlpha = (1 - delta / 1.8) * Math.max(0, 1 - elapsedSec / 1.6) * 0.95;
              if (waveAlpha > activeAlpha) { activeAlpha = waveAlpha; [r, g, b] = rip.color; }
            }
          }
          alpha = activeAlpha;
          break;
        }
        case 9: { // Traverse — band crosses the board
          const pos = ((t * 0.006 * sFactor) % 22) - 3;
          const band = Math.max(0, 1 - Math.abs(xd - pos) / 3);
          [r, g, b] = isRainbow ? hslToRgb((pos * 20 + t * 0.08) % 360, 1, 0.5) : baseRgb;
          alpha = 0.15 + band * 0.75;
          break;
        }
        case 10: { // Stars — twinkle
          const spark = Math.sin(t * 0.003 * sFactor + idx * 11.73);
          const active = spark > 0.45 ? (spark - 0.45) / 0.55 : 0;
          [r, g, b] = isRainbow ? hslToRgb((idx * 37 + t * 0.05) % 360, 1, 0.5) : baseRgb;
          alpha = 0.15 + active * 0.7;
          break;
        }
        case 11: { // Flowers — blooming radial pulse
          const distC = Math.hypot(x - 8, y - 2.5);
          const ang = Math.atan2(y - 2.5, x - 8);
          const bloom = 0.5 + 0.5 * Math.sin(distC * 1.4 - t * 0.005 * sFactor + Math.sin(ang * 3) * 0.7);
          [r, g, b] = isRainbow ? hslToRgb(((ang * 180 / Math.PI) + distC * 22 + t * 0.06 * sFactor) % 360, 1, 0.5) : baseRgb;
          alpha = 0.16 + 0.68 * bloom * bloom;
          break;
        }
        case 12: { // Roll — wave rolls down the rows
          const wavePhase = (t * 0.0035 * sFactor) + (y * 0.85);
          const waveVal = 0.5 + 0.5 * Math.sin(wavePhase);
          [r, g, b] = isRainbow ? hslToRgb((wavePhase * 45) % 360, 1, 0.5) : baseRgb;
          alpha = (0.2 + 0.75 * waveVal) * bFactor;
          break;
        }
        case 13: { // Wave — sine wave across keys
          const wave = Math.sin(xd * 0.7 + t * 0.007 * sFactor);
          const val = (wave + 1) / 2;
          [r, g, b] = isRainbow ? hslToRgb((val * 180 + t * 0.08) % 360, 1, 0.5) : baseRgb;
          alpha = 0.18 + val * 0.65;
          break;
        }
        case 14: { // Cartoon — bold block zones
          const zone = Math.floor(x / 4) + Math.floor(y) * 2;
          [r, g, b] = isRainbow ? hslToRgb((zone * 57 + t * 0.02 * sFactor) % 360, 1, 0.5) : baseRgb;
          alpha = 0.5 + 0.08 * Math.sin(t * 0.002 * sFactor);
          break;
        }
        case 15: { // Rain — droplets fall
          const rain = Math.sin(y * 1.5 - t * 0.01 * sFactor + x * 2.3);
          const drop = Math.max(0, rain);
          [r, g, b] = isRainbow ? hslToRgb((x * 30 + t * 0.05) % 360, 1, 0.5) : baseRgb;
          alpha = 0.16 + drop * 0.7;
          break;
        }
        case 16: { // Scan — fast bright column sweep
          const pos = ((t * 0.01 * sFactor) % 22) - 3;
          const scan = Math.max(0, 1 - Math.abs(xd - pos) / 1.6);
          [r, g, b] = isRainbow ? hslToRgb((pos * 18) % 360, 1, 0.5) : baseRgb;
          alpha = 0.12 + scan * 0.85;
          break;
        }
        case 17: { // Surmount — light climbs from the bottom
          const v = 0.5 + 0.5 * Math.sin((5.5 - y) * 1.1 - t * 0.006 * sFactor);
          [r, g, b] = isRainbow ? hslToRgb(((5.5 - y) * 30 + t * 0.06) % 360, 1, 0.5) : baseRgb;
          alpha = 0.15 + 0.7 * v * v;
          break;
        }
        case 18: { // Speed — fast streaks
          const streak = Math.sin(xd * 1.7 - t * 0.012 * sFactor + y * 0.6);
          const act = Math.max(0, streak);
          [r, g, b] = isRainbow ? hslToRgb((x * 25 + t * 0.12 * sFactor) % 360, 1, 0.5) : baseRgb;
          alpha = 0.15 + 0.78 * act * act;
          break;
        }
        case 29: { // Audio wave — EQ bars
          const bar = Math.sin(x * 1.1 + t * 0.012 * sFactor) * Math.sin(t * 0.0037 * sFactor + x * 0.4);
          const height = (bar + 1) / 2 * 5.5;
          const isLit = (5.5 - y) <= height;
          const hue = ((5.5 - y) * 35 + 180) % 360;
          [r, g, b] = hslToRgb(hue, 1, 0.5);
          alpha = isLit ? 0.85 : (bgOff ? 0 : 0.15);
          break;
        }
        case 30: { // Shadow — lit field with a moving dark band
          const pos = ((t * 0.005 * sFactor) % 22) - 3;
          const inShadow = Math.abs(xd - pos) < 2.2;
          [r, g, b] = isRainbow ? hslToRgb((x * 18 + y * 30) % 360, 1, 0.5) : baseRgb;
          alpha = inShadow ? 0.07 : 0.5;
          break;
        }
        case 903: { // Knight Rider (preview): sweeping dot with trail
          const per = 3400 / Math.max(0.4, sFactor);
          const ph = (t % per) / per;
          const pos = ph < 0.5 ? (ph * 2) * 16.5 : (1 - (ph - 0.5) * 2) * 16.5;
          const d = Math.abs(xd - pos);
          const glow = Math.max(0, 1 - d / 4.5);
          [r, g, b] = isRainbow ? hslToRgb((pos * 22) % 360, 1, 0.5) : baseRgb;
          alpha = (bgOff ? 0.03 : 0.1) + 0.88 * glow * glow;
          break;
        }
        case 904: { // Audio/Mic Wave (preview+stream): EQ bars, shaped by eqMode
          const t01raw = Math.min(1, Math.max(0, x / 16.5));
          // Center mode mirrors the spectrum: bass in the middle, treble to
          // both edges — the board wakes symmetrically from the center.
          const t01 = (this.eqMode === 'center' || this.eqMode === 'centertop') ? Math.abs(t01raw - 0.5) * 2 : t01raw;
          let lvl = null;
          if (this.audioLevels) lvl = this.audioLevels[Math.min(23, Math.floor(t01 * 24))] || 0;
          else if (micBins) lvl = (micBins[Math.min(63, Math.max(1, Math.floor(Math.pow(52, t01))))] || 0) / 255;
          if (lvl == null) {
            const bar = Math.sin(x * 1.1 + t * 0.012 * sFactor) * Math.sin(t * 0.0037 * sFactor + x * 0.4);
            lvl = (bar + 1) / 2;
          }
          lvl = Math.min(1, Math.pow(lvl, 0.6) * (this.eqSensitivity ?? 1)); // compression: treble keeps up with bass
          this._eqSmooth ||= new Float32Array(24);
          const ci = Math.min(23, Math.floor(t01 * 24));
          const prevS = this._eqSmooth[ci] || 0;
          const sm = lvl > prevS ? prevS + (lvl - prevS) * 0.65 : prevS + (lvl - prevS) * 0.16;
          this._eqSmooth[ci] = sm;
          lvl = sm;
          let litAmt;
          if (this.eqMode === 'peaks') {
            this._eqPeak ||= new Float32Array(24);
            const pk = Math.max(lvl, (this._eqPeak[ci] || 0) * 0.985);
            this._eqPeak[ci] = pk;
            const barH = lvl * 5.5, peakH = pk * 5.5;
            const ddPk = (5.5 - y) - peakH;
            litAmt = Math.max(((5.5 - y) <= barH ? 0.75 : 0), Math.exp(-(ddPk * ddPk) / 0.12));
          } else if (this.eqMode === 'pulse') {
            const avgNow = this._beatPrevAvg ?? lvl;
            this._pulseLvl = (this._pulseLvl ?? avgNow) + (avgNow - (this._pulseLvl ?? avgNow)) * 0.25;
            litAmt = this._pulseLvl;
          }
          switch (this.eqMode) {
            case 'top': litAmt = y <= lvl * 5.5 ? 1 : 0; break;
            case 'center': litAmt = (5.5 - y) <= lvl * 5.5 ? 1 : 0; break; // mirrored spectrum, bars rise from bottom (bass = center columns)
            case 'centertop': litAmt = y <= lvl * 5.5 ? 1 : 0; break;
            case 'sides': litAmt = (x <= lvl * 8.25 || x >= 16.5 - lvl * 8.25) ? 1 : 0; break;
            case 'wave': {
              const waveY = 2.75 + Math.sin(x * 0.9 - t * 0.004 * sFactor) * (0.5 + lvl * 1.9);
              const dd = y - waveY;
              litAmt = Math.exp(-(dd * dd) / 1.1) * (0.3 + 0.7 * lvl);
              break;
            }
            case 'bassripple': {
              const distC = Math.hypot((x - 8.25) * 0.65, y - 2.75);
              const beatRad = ((t * 0.012 * sFactor) % 7.5);
              const ring = Math.exp(-Math.pow(distC - beatRad, 2) / 1.4) * (0.35 + (this._beat || 0) * 1.4);
              litAmt = Math.min(1, ring + lvl * 0.45);
              break;
            }
            case 'aurora': {
              const w1 = 2.75 + Math.sin(x * 0.55 + t * 0.003 * sFactor) * (0.8 + lvl * 1.7);
              const w2 = 2.75 + Math.cos(x * 0.4 - t * 0.0025 * sFactor) * (0.7 + lvl * 1.5);
              litAmt = Math.min(1, Math.exp(-Math.pow(y - w1, 2) / 1.3) * 0.75 + Math.exp(-Math.pow(y - w2, 2) / 1.3) * 0.65);
              break;
            }
            case 'vu': {
              const rowNorm = (5.5 - y) / 5.5;
              litAmt = rowNorm <= lvl * 1.05 ? 1 : 0;
              break;
            }
            default: litAmt = (5.5 - y) <= lvl * 5.5 ? 1 : 0;
          }
          if (this.eqMode === 'vu' && this.eqColor !== 'single') {
            const rowNorm = (5.5 - y) / 5.5;
            [r, g, b] = rowNorm > 0.78 ? [255, 45, 45] : rowNorm > 0.5 ? [250, 204, 21] : [34, 197, 94];
          } else if (this.eqColor === 'single') [r, g, b] = baseRgb;
          else if (this.eqColor === 'gradient') [r, g, b] = hslToRgb(210 - lvl * 180, 1, 0.52);
          else [r, g, b] = isRainbow ? hslToRgb(((5.5 - y) * 35 + 180) % 360, 1, 0.5) : baseRgb;
          alpha = Math.min(1, (bgOff ? 0 : 0.13) + litAmt * 0.85 + (this._beat || 0) * (this.eqBeat ?? 0.35) * litAmt);
          break;
        }
        case 905: { // Rainbow Cycle+ (preview): rich diagonal rainbow, breathing
          const hue = ((x * 16 + y * 30) + t * 0.11 * sFactor) % 360;
          [r, g, b] = hslToRgb(hue, 1, 0.52);
          alpha = 0.42 + 0.3 * (0.5 + 0.5 * Math.sin(t * 0.002 * sFactor + x * 0.3 + y * 0.2));
          break;
        }
        case 906: { // Matrix Rain (preview): falling streaks, bright heads, fading trails
          const col = Math.floor(x);
          const speed = 0.006 + ((col * 37) % 10) * 0.0006;
          const head = ((t * speed * sFactor) + (col * 2.39) % 9) % 9;
          const d = (head - y + 9) % 9;
          const bright = d < 2.6 ? 1 - d / 2.6 : 0;
          [r, g, b] = isRainbow ? hslToRgb((y * 36 + t * 0.04) % 360, 1, 0.5) : baseRgb;
          if (!isRainbow && bright > 0.72) { r = Math.min(255, r + 130); g = Math.min(255, g + 130); b = Math.min(255, b + 130); }
          alpha = (bgOff ? 0 : 0.08) + 0.92 * bright * bright * (0.35 + 0.65 * bFactor);
          break;
        }
        case 907: { // Typing Heat (preview): heat builds per press, cools over time
          const heat = this._heat?.get(idx) || 0;
          [r, g, b] = isRainbow ? hslToRgb(240 - heat * 240, 1, 0.5) : baseRgb;
          alpha = (bgOff ? 0 : 0.16) + 0.8 * Math.min(1, heat);
          break;
        }
        case 908: { // Snake (preview): boustrophedon patrol with tapering trail
          const rowIdx = Math.round(y / 1.05);
          const along = rowIdx % 2 === 0 ? x : 16.5 - x;
          const seq = rowIdx * 17 + along;
          const head = (t * 0.03 * sFactor) % 102;
          const distS = Math.abs(seq - head);
          const trail = Math.max(0, 1 - distS / 6);
          [r, g, b] = isRainbow ? hslToRgb((head * 15) % 360, 1, 0.5) : baseRgb;
          alpha = (bgOff ? 0 : 0.12) + 0.88 * trail * trail;
          break;
        }
        case 909: { // Fire (preview): flames lick upward
          const flick = Math.sin(x * 2.3 - t * 0.011 * sFactor + Math.sin(t * 0.003 + x * 0.7) * 2.2) * Math.sin(y * 1.9 - t * 0.013 * sFactor);
          const heatF = Math.max(0, Math.min(1, (y / 5.5) * 0.75 + flick * 0.35)); // hottest at the bottom row
          if (isRainbow || this.colorIndex === 8) [r, g, b] = hslToRgb(heatF * 55, 1, 0.5);
          else [r, g, b] = baseRgb;
          alpha = (bgOff ? 0 : 0.06) + heatF * 0.95;
          break;
        }
        case 911: { // Plasma Aurora: silky multi-octave northern lights
          const p1 = Math.sin(xd * 0.45 + t * 0.0018 * sFactor);
          const p2 = Math.sin(y * 0.7 - t * 0.0014 * sFactor + p1 * 1.2);
          const p3 = Math.cos((xd * 0.3 + y * 0.5) + t * 0.0012 * sFactor);
          const v = (p1 + p2 + p3 + 3) / 6;
          [r, g, b] = isRainbow ? hslToRgb((155 + v * 175 + t * 0.025) % 360, 0.95, 0.52) : baseRgb;
          alpha = 0.2 + 0.78 * Math.pow(v, 1.3);
          break;
        }
        case 912: { // Laser Crosshair (reactive): H + V beams shoot from pressed keys
          let beam = 0, bR = 0, bG = 0, bB = 0;
          for (const rp of this.activeRipples) {
            const age = (t - rp.startTime) * 0.001;
            if (age < 0 || age > 1.0) continue;
            const reach = age * (18 * sFactor);
            const dx = Math.abs(x - rp.x), dy = Math.abs(y - rp.y);
            const onRow = dy < 0.65 ? Math.exp(-Math.pow(dx - reach, 2) / 1.8) : 0;
            const onCol = dx < 0.75 ? Math.exp(-Math.pow(dy * 2.2 - reach, 2) / 1.8) : 0;
            const hit = Math.max(onRow, onCol) * Math.max(0, 1 - age / 1.0);
            if (hit > beam) { beam = hit; [bR, bG, bB] = rp.color; }
          }
          [r, g, b] = beam > 0.03 ? [bR, bG, bB] : baseRgb;
          alpha = (bgOff ? 0 : 0.06) + Math.min(1, beam * 1.25);
          break;
        }
        case 913: { // Meteor Shower: diagonal shooting stars
          const diag = (xd * 0.85 + y * 1.35);
          const head = ((t * 0.011 * sFactor) % 24) - 4;
          const d = (head - (diag % 18) + 18) % 18;
          const star = d < 3.5 ? Math.pow(1 - d / 3.5, 2) : 0;
          [r, g, b] = isRainbow ? hslToRgb((diag * 20 + t * 0.06) % 360, 1, 0.55) : baseRgb;
          if (!isRainbow && star > 0.75) { r = Math.min(255, r + 110); g = Math.min(255, g + 110); b = Math.min(255, b + 110); }
          alpha = (bgOff ? 0.03 : 0.1) + 0.9 * star;
          break;
        }
        case 914: { // Playable Snake: Arrow keys steer green/custom snake to red target
          const gx = Math.min(14, Math.max(0, Math.round((x / 16.5) * 14)));
          const gy = Math.min(5, Math.max(0, Math.round(y)));
          const segIdx = this._snake.findIndex(([sx, sy]) => sx === gx && sy === gy);
          const isFood = this._snakeFood[0] === gx && this._snakeFood[1] === gy;
          if (segIdx === 0) {
            [r, g, b] = isRainbow ? [190, 255, 160] : baseRgb;
            alpha = 1.0;
          } else if (segIdx > 0) {
            [r, g, b] = isRainbow ? [34, 197, 94] : baseRgb;
            alpha = Math.max(0.45, 0.92 - segIdx * 0.04);
          } else if (isFood) {
            const blink = 0.65 + 0.35 * Math.sin(t * 0.012);
            [r, g, b] = [255, 40, 40];
            alpha = blink;
          } else {
            [r, g, b] = [20, 24, 30];
            alpha = bgOff ? 0 : 0.06;
          }
          break;
        }
        case 915: { // Spark Burst (reactive): nearby keys twinkle and fade
          const sp = this._sparks.get(idx);
          const age = sp ? (t - sp.startTime) * 0.001 : 99;
          const glow = age < 1.1 ? Math.pow(1 - age / 1.1, 1.8) : 0;
          if (sp && age >= 1.1) this._sparks.delete(idx);
          [r, g, b] = sp && glow > 0.02 ? sp.color : baseRgb;
          alpha = (bgOff ? 0 : 0.06) + glow * 0.95;
          break;
        }
        case 916: { // Game of Life (interactive): cellular automata seeded by keypresses
          const gx = Math.min(14, Math.max(0, Math.round((x / 16.5) * 14)));
          const gy = Math.min(5, Math.max(0, Math.round(y)));
          const alive = this._golGrid[gy * 15 + gx];
          [r, g, b] = isRainbow ? hslToRgb((gx * 22 + gy * 40 + t * 0.04) % 360, 0.95, 0.54) : baseRgb;
          alpha = alive ? 0.95 : (bgOff ? 0 : 0.06);
          break;
        }
        case 917: { // Pong Match: dual paddles + bouncing ball
          const p = this._pong;
          const dBall = Math.hypot((x - p.bx), (y - p.by) * 1.4);
          const isLeftPad = x < 1.4 && Math.abs(y - p.p1) < 1.15;
          const isRightPad = x > 14.2 && Math.abs(y - p.p2) < 1.15;
          if (dBall < 1.1) {
            [r, g, b] = [255, 255, 255];
            alpha = Math.max(0.2, 1 - dBall * 0.7);
          } else if (isLeftPad || isRightPad) {
            [r, g, b] = isRainbow ? (isLeftPad ? [56, 189, 248] : [244, 63, 94]) : baseRgb;
            alpha = 0.92;
          } else {
            [r, g, b] = baseRgb;
            alpha = bgOff ? 0 : 0.05;
          }
          break;
        }
        case 918: { // Chain Lightning (reactive): electric arc connecting recent keypresses
          let arc = 0, aR = baseRgb[0], aG = baseRgb[1], aB = baseRgb[2];
          const recent = this._boltKeys.filter(k => (t - k.t) < 950);
          for (let i = 1; i < recent.length; i++) {
            const p0 = recent[i - 1], p1 = recent[i];
            const vx = p1.x - p0.x, vy = p1.y - p0.y;
            const len2 = vx * vx + vy * vy || 1;
            const proj = Math.max(0, Math.min(1, ((x - p0.x) * vx + (y - p0.y) * vy) / len2));
            const dist = Math.hypot(x - (p0.x + proj * vx), y - (p0.y + proj * vy));
            const fade = Math.max(0, 1 - (t - p1.t) / 950);
            const hit = Math.exp(-(dist * dist) / 0.55) * fade;
            if (hit > arc) { arc = hit; [aR, aG, aB] = p1.color; }
          }
          [r, g, b] = arc > 0.08 ? [Math.min(255, aR + 80), Math.min(255, aG + 80), Math.min(255, aB + 110)] : baseRgb;
          alpha = (bgOff ? 0 : 0.05) + Math.min(1, arc * 1.2);
          break;
        }
        case 919: { // WPM Overdrive (reactive): color & intensity scale with typing speed
          const cutoff = t - 4000;
          const cnt = this._wpmPresses.filter(ts => ts >= cutoff).length;
          const wpmNorm = Math.min(1, cnt / 22);
          [r, g, b] = hslToRgb(200 - wpmNorm * 195, 1, 0.52);
          const wave = 0.72 + 0.28 * Math.sin(x * 0.6 - t * (0.004 + wpmNorm * 0.012));
          alpha = (bgOff ? 0.04 : 0.14) + (0.25 + 0.75 * wpmNorm) * wave;
          break;
        }
        default: {
          [r, g, b] = isRainbow ? [248, 250, 252] : baseRgb;
          alpha = 0.5;
          break;
        }
      }

      // Tactile physical keypress boost for ALL modes!
      const downNow = isPhysicallyDown || timeSincePress < 150;
      if (downNow) {
        alpha = Math.min(1.0, alpha + 0.5);
        r = Math.min(255, r + 60);
        g = Math.min(255, g + 60);
        b = Math.min(255, b + 60);
        if (!this._wasDown.has(idx)) {
          this._wasDown.add(idx);
          el.style.transform = 'translateY(2px)';
        }
      } else if (this._wasDown.has(idx)) {
        this._wasDown.delete(idx);
        el.style.transform = '';
      }

      // Brightness scales how strongly the LED shows through the cap.
      const lit = Math.min(1, alpha * 1.35) * (0.3 + 0.7 * bFactor);
      const rr = Math.round(r), rg = Math.round(g), rb = Math.round(b);
      const litStr = lit.toFixed(3);
      const prev = this._sentDom.get(idx);
      if (!prev || prev[0] !== rr || prev[1] !== rg || prev[2] !== rb) {
        el.style.setProperty('--glow', `rgb(${rr} ${rg} ${rb})`);
      }
      if (!prev || prev[3] !== litStr) {
        el.style.setProperty('--lit', litStr);
      }
      this._sentDom.set(idx, [rr, rg, rb, litStr]);
      this._lastFrame.set(idx, [r, g, b, lit]);
    });
  }

  renderSideStrips(t, sFactor) {
    // 1. Underglow halo on the main keyboard stage
    const boxFactor = this.boxBrightness / 5;
    const boxSpeedFactor = 0.5 + this.boxSpeed * 0.4;

    // 2. Animate dedicated Side Strip visualizer elements (if present on DOM)
    const stripL = this._stripL;
    const stripR = this._stripR;
    const haloL = this._haloL;
    const haloR = this._haloR;

    let leftGrad = '';
    let rightGrad = '';
    let haloColorL = '';
    let haloColorR = '';

    switch (this.boxlightMode) {
      // Mode 1: Ripple Glow — Smooth pulsing ambient underglow wave
      case 1: {
        const pulse = 0.4 + 0.6 * (0.5 + 0.5 * Math.sin(t * 0.003 * boxSpeedFactor));
        const hueL = (t * 0.1 * boxSpeedFactor) % 360;
        const hueR = (t * 0.1 * boxSpeedFactor + 60) % 360;
        const [rl, gl, bl] = hslToRgb(hueL, 1, 0.5 * boxFactor * pulse);
        const [rr, gr, br] = hslToRgb(hueR, 1, 0.5 * boxFactor * pulse);

        leftGrad = `linear-gradient(180deg, rgba(${rl},${gl},${bl},0.9), rgba(${rl},${gl},${bl},0.4))`;
        rightGrad = `linear-gradient(180deg, rgba(${rr},${gr},${br},0.9), rgba(${rr},${gr},${br},0.4))`;
        haloColorL = `rgba(${rl},${gl},${bl},${0.7 * pulse})`;
        haloColorR = `rgba(${rr},${gr},${br},${0.7 * pulse})`;
        break;
      }

      // Mode 2: Spectrum Loop — Continuous flowing rainbow gradient
      case 2: {
        const h1 = (t * 0.15 * boxSpeedFactor) % 360;
        const h2 = (h1 + 90) % 360;
        const h3 = (h1 + 180) % 360;
        const [r1, g1, b1] = hslToRgb(h1, 1, 0.5 * boxFactor);
        const [r2, g2, b2] = hslToRgb(h2, 1, 0.5 * boxFactor);
        const [r3, g3, b3] = hslToRgb(h3, 1, 0.5 * boxFactor);

        leftGrad = `linear-gradient(180deg, rgb(${r1},${g1},${b1}), rgb(${r2},${g2},${b2}), rgb(${r3},${g3},${b3}))`;
        rightGrad = `linear-gradient(180deg, rgb(${r3},${g3},${b3}), rgb(${r2},${g2},${b2}), rgb(${r1},${g1},${b1}))`;
        haloColorL = `rgb(${r1},${g1},${b1})`;
        haloColorR = `rgb(${r3},${g3},${b3})`;
        break;
      }

      // Mode 3: Dual Chase — Chasing dynamic beam running along side strips
      case 3: {
        const pos = ((t * 0.001 * boxSpeedFactor) % 1) * 100;
        const hue = (t * 0.08 * boxSpeedFactor) % 360;
        const [rc, gc, bc] = hslToRgb(hue, 1, 0.6 * boxFactor);

        leftGrad = `linear-gradient(180deg, #10141d 0%, rgb(${rc},${gc},${bc}) ${pos}%, #10141d 100%)`;
        rightGrad = `linear-gradient(0deg, #10141d 0%, rgb(${rc},${gc},${bc}) ${pos}%, #10141d 100%)`;
        haloColorL = `rgb(${rc},${gc},${bc})`;
        haloColorR = `rgb(${rc},${gc},${bc})`;
        break;
      }

      // Mode 4: Rainbow Pulse — Synchronized pulsing rainbow
      case 4: {
        const pulse = 0.2 + 0.8 * (0.5 + 0.5 * Math.sin(t * 0.004 * boxSpeedFactor));
        const hue = (t * 0.06 * boxSpeedFactor) % 360;
        const [rp, gp, bp] = hslToRgb(hue, 1, 0.5 * boxFactor * pulse);

        leftGrad = `rgb(${rp},${gp},${bp})`;
        rightGrad = `rgb(${rp},${gp},${bp})`;
        haloColorL = `rgba(${rp},${gp},${bp},${pulse})`;
        haloColorR = `rgba(${rp},${gp},${bp},${pulse})`;
        break;
      }

      // Mode 5: Rainbow Steady — Solid multi-color static spectrum
      case 5: {
        leftGrad = `linear-gradient(180deg, #ff0000, #ffa500, #ffff00, #00ff00, #00ffff, #0000ff, #ff00ff)`;
        rightGrad = `linear-gradient(180deg, #ff0000, #ffa500, #ffff00, #00ff00, #00ffff, #0000ff, #ff00ff)`;
        haloColorL = `rgba(16, 168, 253, ${0.7 * boxFactor})`;
        haloColorR = `rgba(255, 0, 128, ${0.7 * boxFactor})`;
        break;
      }

      // Mode 6: Skyward Flash — Energetic upward flashing pulses
      case 6: {
        const flash = Math.pow(Math.abs(Math.sin(t * 0.008 * boxSpeedFactor)), 3);
        const hue = (t * 0.2) % 360;
        const [rf, gf, bf] = hslToRgb(hue, 1, 0.6 * boxFactor * flash);

        leftGrad = `linear-gradient(0deg, rgb(${rf},${gf},${bf}), transparent)`;
        rightGrad = `linear-gradient(0deg, rgb(${rf},${gf},${bf}), transparent)`;
        haloColorL = `rgba(${rf},${gf},${bf},${flash})`;
        haloColorR = `rgba(${rf},${gf},${bf},${flash})`;
        break;
      }

      default: {
        leftGrad = `rgb(16, 168, 253)`;
        rightGrad = `rgb(16, 168, 253)`;
        haloColorL = `rgba(16, 168, 253, 0.5)`;
        haloColorR = `rgba(16, 168, 253, 0.5)`;
        break;
      }
    }

    if (stripL && stripR && haloL && haloR) {
      stripL.style.background = leftGrad;
      stripR.style.background = rightGrad;
      stripL.style.boxShadow = `0 0 15px ${haloColorL}, inset 0 0 6px rgba(255,255,255,0.4)`;
      stripR.style.boxShadow = `0 0 15px ${haloColorR}, inset 0 0 6px rgba(255,255,255,0.4)`;

      haloL.style.background = haloColorL;
      haloR.style.background = haloColorR;
      haloL.style.opacity = `${0.65 * boxFactor}`;
      haloR.style.opacity = `${0.65 * boxFactor}`;
    }

    // Keyboard stage ambient halo
    const hueStageL = (t * 0.12 * sFactor) % 360;
    const hueStageR = (t * 0.12 * sFactor + 180) % 360;
    const [rl, gl, bl] = hslToRgb(hueStageL, 1, 0.5 * boxFactor);
    const [rr, gr, br] = hslToRgb(hueStageR, 1, 0.5 * boxFactor);

    this.stageEl.style.boxShadow = `
      -10px 0 25px rgba(${rl}, ${gl}, ${bl}, 0.45),
      10px 0 25px rgba(${rr}, ${gr}, ${br}, 0.45),
      inset 0 2px 10px rgba(0,0,0,0.8),
      0 8px 30px rgba(0,0,0,0.5)
    `;
  }
}
