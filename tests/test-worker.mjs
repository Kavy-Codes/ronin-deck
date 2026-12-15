// Worker test: Typing Heat (907) — press lights the key, cools back down, in Node vm.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { KEYBOARD_LAYOUT, COLOR_PALETTE } from './testmod/config.js';

const frames = [];
const selfObj = {};
const sandbox = {
  self: selfObj,
  postMessage: (m) => frames.push({ at: performance.now(), msg: m }),
  setInterval, clearInterval, performance, console,
};
vm.createContext(sandbox);
vm.runInContext(readFileSync(new URL('../ronin-deck/src/stream-worker.js', import.meta.url), 'utf8'), sandbox);

const rgb = (hex) => { const h = hex.replace('#', ''); return [parseInt(h.slice(0,2),16)||0, parseInt(h.slice(2,4),16)||0, parseInt(h.slice(4,6),16)||0]; };
const send = (data) => selfObj.onmessage({ data });

send({ type: 'init', layout: KEYBOARD_LAYOUT.map(k => ({ index: k.index, x: k.x, y: k.y })), palette: COLOR_PALETTE.slice(0, 7).map(c => rgb(c.hex)) });
send({ type: 'config', cfg: { mode: 907, brightness: 5, speed: 3, direction: 255, colorIndex: 0, reactiveBg: 'off', eqMode: 'bottom', eqSensitivity: 1, eqColor: 'rainbow', eqBeat: 0.35, customColor: null }, fps: 100 });
send({ type: 'start', fps: 100 });

const wKey = KEYBOARD_LAYOUT.find(k => k.code === 26);
const bsKey = KEYBOARD_LAYOUT.find(k => k.code === 49);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
await sleep(60);
const t0 = performance.now();
send({ type: 'press', index: wKey.index, x: wKey.x, y: wKey.y });
await sleep(50);
send({ type: 'release', index: wKey.index });

const litAt = (set, idx) => { const s = set.samples?.find(s => s.index === idx); return s ? s.lit : 0; };
let earlyW = null, earlyBs = null, lateW = null, lastRel = 0;
const deadline = Date.now() + 4000;
while (Date.now() < deadline) {
  await sleep(40);
  for (const f of frames.splice(0)) {
    if (f.msg.type !== 'frame') continue;
    const rel = f.at - t0;
    lastRel = rel;
    if (rel > 80 && rel < 300 && earlyW == null) { earlyW = litAt(f.msg, wKey.index); earlyBs = litAt(f.msg, bsKey.index); }
    if (rel > 1800 && lateW == null) lateW = litAt(f.msg, wKey.index);
  }
  if (earlyW != null && lateW != null) break;
}
// Worker only posts changed frames: once heat hits zero the frame goes
// stable-dark and posting stops — silence after 1s+ means cooled.
if (lateW == null && lastRel > 1000 && lastRel < 1750) lateW = 0;
send({ type: 'stop' });

let pass = 0, fail = 0;
const check = (n, c, x = '') => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, x); } };
check('heat: W lit shortly after press', earlyW > 0.15, `earlyW=${earlyW}`);
check('heat: untouched far key stays dark', (earlyBs ?? 1) < 0.05, `earlyBs=${earlyBs}`);
check('heat: W cools back down', (lateW ?? 1) < 0.05, `lateW=${lateW}`);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
