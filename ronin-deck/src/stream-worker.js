/**
 * Stream worker (Ronin Deck): computes preview-effect framebuffers off
 * the main thread so hardware streaming keeps running when the tab is
 * hidden (worker timers are not visibility-throttled like rAF).
 * Port of the visualizer cases for modes 903-909 (29 arrives mapped to 904).
 */
let layout = [], palette = [];
let cfg = { mode: 904, brightness: 5, speed: 3, direction: 0, colorIndex: 7, reactiveBg: 'off', eqMode: 'bottom', eqSensitivity: 1, eqColor: 'rainbow', eqBeat: 0.35, customColor: null };
let fps = 20;
let timer = null;
let pressStates = new Map(); // index -> {pressTime, isDown}
let heat = new Map();        // index -> 0..1
let lastT = 0;
let audioLevels = null;      // Float32Array(24) when a real source is attached
let eqSmooth = new Float32Array(24);
let eqPeak = null, pulseLvl = null;
let beat = 0, beatPrevAvg = null;
let snakeState = { snake: [[7,3],[6,3],[5,3]], dir: [1,0], nextDir: [1,0], food: [11,2], lastTick: 0 };
let sparks = new Map();
let golGrid = new Uint8Array(15 * 6);
let golLastTick = 0;
let pongState = { bx: 7.0, by: 2.5, vx: 0.9, vy: 0.65, p1: 2.5, p2: 2.5, lastTick: 0 };
let boltKeys = [];
let wpmPresses = [];

function seedWorkerGol() {
  golGrid.fill(0);
  const pts = [[2,1],[3,2],[1,3],[2,3],[3,3],[9,1],[10,1],[10,2],[11,2],[10,3],[6,4],[7,4],[8,4]];
  for (const [gx, gy] of pts) golGrid[gy * 15 + gx] = 1;
}
seedWorkerGol();

function stepWorkerGol(t) {
  const interval = Math.max(110, 420 - (cfg.speed ?? 3) * 60);
  if (t - golLastTick < interval) return;
  golLastTick = t;
  const next = new Uint8Array(15 * 6);
  let alive = 0;
  for (let y = 0; y < 6; y++) {
    for (let x = 0; x < 15; x++) {
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          n += golGrid[((y + dy + 6) % 6) * 15 + ((x + dx + 15) % 15)];
        }
      }
      const cur = golGrid[y * 15 + x];
      const v = cur ? (n === 2 || n === 3 ? 1 : 0) : (n === 3 ? 1 : 0);
      next[y * 15 + x] = v;
      alive += v;
    }
  }
  golGrid = next;
  if (alive < 4) seedWorkerGol();
}

function stepWorkerPong(t) {
  const dt = Math.min(0.06, (t - (pongState.lastTick || t)) * 0.001);
  pongState.lastTick = t;
  const spd = 4.2 + (cfg.speed ?? 3) * 1.4;
  pongState.bx += pongState.vx * spd * dt;
  pongState.by += pongState.vy * spd * dt * 0.65;
  if (pongState.by <= 0.2) { pongState.by = 0.2; pongState.vy = Math.abs(pongState.vy); }
  if (pongState.by >= 4.8) { pongState.by = 4.8; pongState.vy = -Math.abs(pongState.vy); }
  pongState.p1 += (pongState.by - pongState.p1) * Math.min(1, dt * 6);
  pongState.p2 += (pongState.by - pongState.p2) * Math.min(1, dt * 5.2);
  if (pongState.bx <= 1.2) { pongState.bx = 1.2; pongState.vx = Math.abs(pongState.vx); }
  if (pongState.bx >= 13.8) { pongState.bx = 13.8; pongState.vx = -Math.abs(pongState.vx); }
}

function spawnWorkerFood() {
  if (!layout.length) return;
  for (let i = 0; i < 40; i++) {
    const k = layout[Math.floor(Math.random() * layout.length)];
    const fx = Math.min(14, Math.max(0, Math.round((k.x / 16.5) * 14)));
    const fy = Math.min(5, Math.max(0, Math.round(k.y)));
    if (!snakeState.snake.some(([sx, sy]) => sx === fx && sy === fy)) { snakeState.food = [fx, fy]; return; }
  }
}

function stepWorkerSnake(t) {
  const interval = Math.max(110, 340 - (cfg.speed ?? 3) * 45);
  if (!snakeState.lastTick) snakeState.lastTick = t;
  if (t - snakeState.lastTick < interval) return;
  snakeState.lastTick = t;
  snakeState.dir = snakeState.nextDir;
  const [hx, hy] = snakeState.snake[0];
  const nx = hx + snakeState.dir[0], ny = hy + snakeState.dir[1];
  const hitWall = nx < 0 || nx > 14 || ny < 0 || ny > 5;
  const hitSelf = snakeState.snake.some(([sx, sy]) => sx === nx && sy === ny);
  if (hitWall || hitSelf) {
    snakeState.snake = [[7,3],[6,3],[5,3]];
    snakeState.dir = [1,0];
    snakeState.nextDir = [1,0];
    spawnWorkerFood();
  } else {
    snakeState.snake.unshift([nx, ny]);
    if (nx === snakeState.food[0] && ny === snakeState.food[1]) spawnWorkerFood();
    else snakeState.snake.pop();
  }
}

function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360;
  if (s === 0) { const v = Math.round(l * 255); return [v, v, v]; }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t) => { if (t < 0) t += 1; if (t > 1) t -= 1; if (t < 1 / 6) return p + (q - p) * 6 * t; if (t < 1 / 2) return q; if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6; return p; };
  return [Math.round(f(h / 360 + 1 / 3) * 255), Math.round(f(h / 360) * 255), Math.round(f(h / 360 - 1 / 3) * 255)];
}
function baseRgb() {
  if (cfg.colorIndex === 8 && cfg.customColor) {
    const h = String(cfg.customColor).replace('#', '');
    return [parseInt(h.slice(0, 2), 16) || 0, parseInt(h.slice(2, 4), 16) || 0, parseInt(h.slice(4, 6), 16) || 0];
  }
  return cfg.colorIndex >= 0 && cfg.colorIndex < 7 && palette[cfg.colorIndex] ? palette[cfg.colorIndex] : [56, 189, 248];
}

function computeFrame(t) {
  const bFactor = cfg.brightness / 5;
  const sFactor = 0.4 + cfg.speed * 0.35;
  const isRainbow = cfg.colorIndex === 7;
  const base = baseRgb();
  const bgOff = cfg.reactiveBg === 'off';
  // hear decay
  if (heat.size) {
    const dt = t - (lastT || t);
    for (const [k, v] of heat) { const nv = v - dt * 0.00035; if (nv <= 0) heat.delete(k); else heat.set(k, nv); }
  }
  lastT = t;
  // beat from audio levels
  if (cfg.mode === 904 && audioLevels) {
    let s = 0; for (const v of audioLevels) s += v;
    const avg = s / audioLevels.length;
    const flux = avg - (beatPrevAvg ?? avg);
    beatPrevAvg = avg;
    if (flux > 0.03) beat = Math.min(1, Math.max(beat, flux * 7));
    beat *= 0.9;
  }
  if (cfg.mode === 914) stepWorkerSnake(t);
  if (cfg.mode === 916) stepWorkerGol(t);
  if (cfg.mode === 917) stepWorkerPong(t);
  const samples = [];
  for (const k of layout) {
    const x = k.x, y = k.y, idx = k.index;
    const xd = (() => { switch (cfg.direction) {
      case 0: return 16.5 - x;
      case 2: return 8.25 - Math.abs(x - 8.25);
      case 3: return Math.abs(x - 8.25);
      case 4: return y * 3;
      case 5: return (5.5 - y) * 3;
      case 6: { const a = Math.atan2(y - 2.75, x - 8.25); return ((a + Math.PI) / (2 * Math.PI)) * 16.5; }
      case 7: { const a = Math.atan2(y - 2.75, x - 8.25); return (1 - (a + Math.PI) / (2 * Math.PI)) * 16.5; }
      default: return x;
    } })();
    let r = 0, g = 0, b = 0, alpha = 0.14;
    const st = pressStates.get(idx);
    const since = st ? (t - st.pressTime) : 99999;
    switch (cfg.mode) {
      case 903: {
        const per = 3400 / Math.max(0.4, sFactor);
        const ph = (t % per) / per;
        const pos = ph < 0.5 ? (ph * 2) * 16.5 : (1 - (ph - 0.5) * 2) * 16.5;
        const d = Math.abs(xd - pos);
        const glow = Math.max(0, 1 - d / 4.5);
        [r, g, b] = isRainbow ? hslToRgb((pos * 22) % 360, 1, 0.5) : base;
        alpha = (bgOff ? 0.03 : 0.1) + 0.88 * glow * glow;
        break;
      }
      case 904: {
        const t01raw = Math.min(1, Math.max(0, x / 16.5));
        const sym = (cfg.eqMode === 'center' || cfg.eqMode === 'centertop' || cfg.eqMode === 'vu' || cfg.eqMode === 'peaks');
        const t01 = sym ? Math.abs(t01raw - 0.5) * 2 : t01raw;
        const ci = Math.min(23, Math.floor(t01 * 24));
        let lvl = audioLevels ? (audioLevels[ci] || 0) : null;
        if (lvl == null) {
          const bar = Math.sin(x * 1.1 + t * 0.012 * sFactor) * Math.sin(t * 0.0037 * sFactor + x * 0.4);
          lvl = (bar + 1) / 2;
        }
        lvl = Math.min(1, Math.pow(lvl, 1.05) * (cfg.eqSensitivity ?? 1));
        let litAmt;
        if (cfg.eqMode === 'peaks') {
          eqPeak ||= new Float32Array(24);
          const pk = Math.max(lvl, (eqPeak[ci] || 0) * 0.992);
          eqPeak[ci] = pk;
          const barH = lvl * 5.5, peakH = pk * 5.5;
          const rowUp = 5.5 - y;
          const ddPk = rowUp - peakH;
          litAmt = Math.max(Math.max(0, Math.min(1, barH - rowUp + 0.65)) * 0.8, Math.exp(-(ddPk * ddPk) / 0.14));
        } else if (cfg.eqMode === 'pulse') {
          const avgNow = beatPrevAvg ?? lvl;
          pulseLvl = (pulseLvl ?? avgNow) + (avgNow - (pulseLvl ?? avgNow)) * 0.25;
          litAmt = pulseLvl;
        }
        switch (cfg.eqMode) {
          case 'top': litAmt = Math.max(0, Math.min(1, lvl * 5.5 - y + 0.65)); break;
          case 'center': litAmt = Math.max(0, Math.min(1, lvl * 5.5 - (5.5 - y) + 0.65)); break;
          case 'centertop': litAmt = Math.max(0, Math.min(1, lvl * 5.5 - y + 0.65)); break;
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
            const ring = Math.exp(-Math.pow(distC - beatRad, 2) / 1.4) * (0.35 + beat * 1.4);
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
            const rowUp = 5.5 - y;
            litAmt = Math.max(0, Math.min(1, lvl * 5.6 - rowUp + 0.65));
            break;
          }
          case 'peaks': break;
          case 'pulse': break;
          default: litAmt = Math.max(0, Math.min(1, lvl * 5.5 - (5.5 - y) + 0.65));
        }
        if (cfg.eqMode === 'vu' && cfg.eqColor !== 'single') {
          const rowNorm = (5.5 - y) / 5.5;
          [r, g, b] = rowNorm > 0.78 ? [255, 45, 45] : rowNorm > 0.5 ? [250, 204, 21] : [34, 197, 94];
        } else if (cfg.eqColor === 'single') [r, g, b] = base;
        else if (cfg.eqColor === 'gradient') [r, g, b] = hslToRgb(210 - lvl * 180, 1, 0.52);
        else [r, g, b] = isRainbow ? hslToRgb(((5.5 - y) * 35 + 180) % 360, 1, 0.5) : base;
        alpha = Math.min(1, (bgOff ? 0 : 0.13) + litAmt * 0.85 + beat * (cfg.eqBeat ?? 0.35) * litAmt);
        break;
      }
      case 905: {
        const hue = ((x * 16 + y * 30) + t * 0.11 * sFactor) % 360;
        [r, g, b] = hslToRgb(hue, 1, 0.52);
        alpha = 0.42 + 0.3 * (0.5 + 0.5 * Math.sin(t * 0.002 * sFactor + x * 0.3 + y * 0.2));
        break;
      }
      case 906: {
        const col = Math.floor(x);
        const speed = 0.006 + ((col * 37) % 10) * 0.0006;
        const head = ((t * speed * sFactor) + (col * 2.39) % 9) % 9;
        const d = (head - y + 9) % 9;
        const bright = d < 2.6 ? 1 - d / 2.6 : 0;
        [r, g, b] = isRainbow ? hslToRgb((y * 36 + t * 0.04) % 360, 1, 0.5) : base;
        if (!isRainbow && bright > 0.72) { r = Math.min(255, r + 130); g = Math.min(255, g + 130); b = Math.min(255, b + 130); }
        alpha = (bgOff ? 0 : 0.08) + 0.92 * bright * bright * (0.35 + 0.65 * bFactor);
        break;
      }
      case 907: {
        const h = heat.get(idx) || 0;
        [r, g, b] = isRainbow ? hslToRgb(240 - h * 240, 1, 0.5) : base;
        alpha = (bgOff ? 0 : 0.16) + 0.8 * Math.min(1, h);
        break;
      }
      case 908: {
        const rowIdx = Math.round(y / 1.05);
        const along = rowIdx % 2 === 0 ? x : 16.5 - x;
        const seq = rowIdx * 17 + along;
        const head = (t * 0.03 * sFactor) % 102;
        const distS = Math.abs(seq - head);
        const trail = Math.max(0, 1 - distS / 6);
        [r, g, b] = isRainbow ? hslToRgb((head * 15) % 360, 1, 0.5) : base;
        alpha = (bgOff ? 0 : 0.12) + 0.88 * trail * trail;
        break;
      }
      case 909: {
        const flick = Math.sin(x * 2.3 - t * 0.011 * sFactor + Math.sin(t * 0.003 + x * 0.7) * 2.2) * Math.sin(y * 1.9 - t * 0.013 * sFactor);
        const heatF = Math.max(0, Math.min(1, (y / 5.5) * 0.75 + flick * 0.35));
        if (isRainbow || cfg.colorIndex === 8) [r, g, b] = hslToRgb(heatF * 55, 1, 0.5);
        else [r, g, b] = base;
        alpha = (bgOff ? 0 : 0.06) + heatF * 0.95;
        break;
      }
      case 911: {
        const p1 = Math.sin(xd * 0.45 + t * 0.0018 * sFactor);
        const p2 = Math.sin(y * 0.7 - t * 0.0014 * sFactor + p1 * 1.2);
        const p3 = Math.cos((xd * 0.3 + y * 0.5) + t * 0.0012 * sFactor);
        const v = (p1 + p2 + p3 + 3) / 6;
        [r, g, b] = isRainbow ? hslToRgb((155 + v * 175 + t * 0.025) % 360, 0.95, 0.52) : base;
        alpha = 0.2 + 0.78 * Math.pow(v, 1.3);
        break;
      }
      case 912: {
        let beam = 0;
        for (const [pIdx, pst] of pressStates) {
          const age = (t - pst.pressTime) * 0.001;
          if (age < 0 || age > 1.0) continue;
          const pk = layout.find(l => l.index === pIdx);
          if (!pk) continue;
          const reach = age * (18 * sFactor);
          const dx = Math.abs(x - pk.x), dy = Math.abs(y - pk.y);
          const onRow = dy < 0.65 ? Math.exp(-Math.pow(dx - reach, 2) / 1.8) : 0;
          const onCol = dx < 0.75 ? Math.exp(-Math.pow(dy * 2.2 - reach, 2) / 1.8) : 0;
          const hit = Math.max(onRow, onCol) * Math.max(0, 1 - age / 1.0);
          if (hit > beam) beam = hit;
        }
        [r, g, b] = isRainbow ? hslToRgb((t * 0.08 + x * 12) % 360, 1, 0.52) : base;
        alpha = (bgOff ? 0 : 0.06) + Math.min(1, beam * 1.25);
        break;
      }
      case 913: {
        const diag = (xd * 0.85 + y * 1.35);
        const head = ((t * 0.011 * sFactor) % 24) - 4;
        const d = (head - (diag % 18) + 18) % 18;
        const star = d < 3.5 ? Math.pow(1 - d / 3.5, 2) : 0;
        [r, g, b] = isRainbow ? hslToRgb((diag * 20 + t * 0.06) % 360, 1, 0.55) : base;
        alpha = (bgOff ? 0.03 : 0.1) + 0.9 * star;
        break;
      }
      case 914: {
        const gx = Math.min(14, Math.max(0, Math.round((x / 16.5) * 14)));
        const gy = Math.min(5, Math.max(0, Math.round(y)));
        const segIdx = snakeState.snake.findIndex(([sx, sy]) => sx === gx && sy === gy);
        const isFood = snakeState.food[0] === gx && snakeState.food[1] === gy;
        if (segIdx === 0) { [r, g, b] = isRainbow ? [190, 255, 160] : base; alpha = 1.0; }
        else if (segIdx > 0) { [r, g, b] = isRainbow ? [34, 197, 94] : base; alpha = Math.max(0.45, 0.92 - segIdx * 0.04); }
        else if (isFood) { [r, g, b] = [255, 40, 40]; alpha = 0.65 + 0.35 * Math.sin(t * 0.012); }
        else { [r, g, b] = [20, 24, 30]; alpha = bgOff ? 0 : 0.06; }
        break;
      }
      case 915: {
        const sp = sparks.get(idx);
        const age = sp ? (t - sp) * 0.001 : 99;
        const glow = age < 1.1 ? Math.pow(1 - age / 1.1, 1.8) : 0;
        if (sp && age >= 1.1) sparks.delete(idx);
        [r, g, b] = base;
        alpha = (bgOff ? 0 : 0.06) + glow * 0.95;
        break;
      }
      case 916: {
        const gx = Math.min(14, Math.max(0, Math.round((x / 16.5) * 14)));
        const gy = Math.min(5, Math.max(0, Math.round(y)));
        const alive = golGrid[gy * 15 + gx];
        [r, g, b] = isRainbow ? hslToRgb((gx * 22 + gy * 40 + t * 0.04) % 360, 0.95, 0.54) : base;
        alpha = alive ? 0.95 : (bgOff ? 0 : 0.06);
        break;
      }
      case 917: {
        const p = pongState;
        const dBall = Math.hypot((x - p.bx), (y - p.by) * 1.4);
        const isLeftPad = x < 1.4 && Math.abs(y - p.p1) < 1.15;
        const isRightPad = x > 14.2 && Math.abs(y - p.p2) < 1.15;
        if (dBall < 1.1) { [r, g, b] = [255, 255, 255]; alpha = Math.max(0.2, 1 - dBall * 0.7); }
        else if (isLeftPad || isRightPad) { [r, g, b] = isRainbow ? (isLeftPad ? [56, 189, 248] : [244, 63, 94]) : base; alpha = 0.92; }
        else { [r, g, b] = base; alpha = bgOff ? 0 : 0.05; }
        break;
      }
      case 918: {
        let arc = 0;
        const recent = boltKeys.filter(k => (t - k.t) < 950);
        for (let i = 1; i < recent.length; i++) {
          const p0 = recent[i - 1], p1 = recent[i];
          const vx = p1.x - p0.x, vy = p1.y - p0.y;
          const len2 = vx * vx + vy * vy || 1;
          const proj = Math.max(0, Math.min(1, ((x - p0.x) * vx + (y - p0.y) * vy) / len2));
          const dist = Math.hypot(x - (p0.x + proj * vx), y - (p0.y + proj * vy));
          const fade = Math.max(0, 1 - (t - p1.t) / 950);
          const hit = Math.exp(-(dist * dist) / 0.55) * fade;
          if (hit > arc) arc = hit;
        }
        const bc = isRainbow ? hslToRgb((t * 0.1 + x * 18) % 360, 1, 0.55) : base;
        [r, g, b] = arc > 0.08 ? [Math.min(255, bc[0] + 80), Math.min(255, bc[1] + 80), Math.min(255, bc[2] + 110)] : base;
        alpha = (bgOff ? 0 : 0.05) + Math.min(1, arc * 1.2);
        break;
      }
      case 919: {
        const cutoff = t - 4000;
        const cnt = wpmPresses.filter(ts => ts >= cutoff).length;
        const wpmNorm = Math.min(1, cnt / 22);
        [r, g, b] = hslToRgb(200 - wpmNorm * 195, 1, 0.52);
        const wave = 0.72 + 0.28 * Math.sin(x * 0.6 - t * (0.004 + wpmNorm * 0.012));
        alpha = (bgOff ? 0.04 : 0.14) + (0.25 + 0.75 * wpmNorm) * wave;
        break;
      }
      default: [r, g, b] = base; alpha = 0.5;
    }
    if (st?.isDown || since < 150) { alpha = Math.min(1, alpha + 0.5); }
    const lit = Math.min(1, alpha * 1.35) * (0.3 + 0.7 * bFactor);
    if (lit > 0.01) samples.push({ index: idx, r, g, b, lit });
  }
  return samples;
}

let _lastSig = null;
function tick() {
  try {
    const samples = computeFrame(performance.now());
    const sig = samples.map(s => s.index + ':' + Math.round(s.lit * 40) + ':' + s.r + ',' + s.g + ',' + s.b).join('|');
    if (sig === _lastSig) return; // unchanged frame: no postMessage, no HID traffic
    _lastSig = sig;
    postMessage({ type: 'frame', samples });
  } catch (e) { /* keep ticking */ }
}
function restartTimer() {
  if (timer) clearInterval(timer);
  timer = setInterval(tick, Math.max(10, Math.round(1000 / Math.max(5, Math.min(60, fps || 20)))));
}

self.onmessage = (e) => {
  const m = e.data || {};
  switch (m.type) {
    case 'init':
      layout = m.layout || [];
      palette = m.palette || [];
      break;
    case 'config':
      if (m.cfg) cfg = { ...cfg, ...m.cfg };
      if (m.fps) { fps = m.fps; if (timer) restartTimer(); }
      break;
    case 'press': {
      const now = performance.now();
      pressStates.set(m.index, { pressTime: now, isDown: true });
      heat.set(m.index, Math.min(1, (heat.get(m.index) || 0) + 0.45));
      if (cfg.mode === 915 && m.x !== undefined) {
        const near = layout.filter(l => Math.hypot(l.x - m.x, l.y - m.y) <= 3.6);
        for (let i = 0; i < 6 && near.length; i++) sparks.set(near[Math.floor(Math.random() * near.length)].index, now);
        sparks.set(m.index, now);
      }
      if (cfg.mode === 916 && m.x !== undefined && m.y !== undefined) {
        const gx = Math.min(14, Math.max(0, Math.round((m.x / 16.5) * 14)));
        const gy = Math.min(5, Math.max(0, Math.round(m.y)));
        for (const [dx, dy] of [[0,0],[1,0],[0,1],[-1,0]]) golGrid[((gy + dy + 6) % 6) * 15 + ((gx + dx + 15) % 15)] = 1;
      }
      if (m.x !== undefined && m.y !== undefined) {
        boltKeys.push({ x: m.x, y: m.y, t: now });
        if (boltKeys.length > 4) boltKeys.shift();
      }
      wpmPresses.push(now);
      if (wpmPresses.length > 80) wpmPresses.shift();
      if (timer) tick();
      break;
    }
    case 'snakeDir':
      if (m.dx !== -snakeState.dir[0] || m.dy !== -snakeState.dir[1]) snakeState.nextDir = [m.dx, m.dy];
      break;
    case 'snakeReset':
      snakeState = { snake: [[7,3],[6,3],[5,3]], dir: [1,0], nextDir: [1,0], food: [11,2], lastTick: performance.now() };
      spawnWorkerFood();
      break;
    case 'snake':
      if (m.snake && m.food) { snakeState.snake = m.snake; snakeState.food = m.food; }
      break;
    case 'release': {
      const s = pressStates.get(m.index);
      if (s) { s.isDown = false; s.releaseTime = performance.now(); }
      break;
    }
    case 'levels':
      audioLevels = m.buckets ? Float32Array.from(m.buckets) : null;
      break;
    case 'start':
      _lastSig = null;
      if (m.fps) fps = m.fps;
      restartTimer();
      tick();
      break;
    case 'stop':
      if (timer) { clearInterval(timer); timer = null; }
      break;
  }
};
