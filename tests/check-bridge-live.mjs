import { writeFileSync } from 'node:fs';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const errors = [];
async function main() {
  let targets;
  for (let i = 0; i < 30; i++) {
    try { targets = await (await fetch('http://127.0.0.1:9224/json/list')).json(); break; }
    catch { await sleep(400); }
  }
  const page = targets.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pend = new Map();
  const send = (m, p = {}) => new Promise(res => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push('EXC: ' + (m.params.exceptionDetails?.exception?.description || '').slice(0, 250));
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('CONSOLE: ' + m.params.args.map(a => a.value ?? a.description ?? '').join(' ').slice(0, 250));
  };
  const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value;
  const shot = async (file) => { const s = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(file, Buffer.from(s.data, 'base64')); console.log('saved', file); };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: 'http://localhost:3000/' });
  await sleep(6500);
  console.log('open special:', await ev(`document.querySelector('.nav-item[data-tab="tab-special"]')?.click(); 'clicked'`));
  await sleep(2500);
  console.log('initial status:', await ev(`document.getElementById('bridgeStatusText')?.textContent`));
  console.log('ws levels probe:', await ev(`new Promise(res => {
    const out = { got: false, len: 0 };
    try {
      const s = new WebSocket('ws://127.0.0.1:8765');
      const to = setTimeout(() => { out.timeout = true; res(JSON.stringify(out)); }, 3000);
      s.onmessage = (e) => { try { const m = JSON.parse(e.data); out.got = Array.isArray(m.levels); out.len = m.levels?.length || 0; } catch {} clearTimeout(to); res(JSON.stringify(out)); };
      s.onerror = () => { clearTimeout(to); out.err = true; res(JSON.stringify(out)); };
    } catch (e) { out.exc = String(e); res(JSON.stringify(out)); }
  })`));
  console.log('toggle repeat + knob scroll:', await ev(`(() => {
    const sw = document.getElementById('swSpecialRepeat');
    if (sw && !sw.checked) sw.click();
    const knob = document.getElementById('selectSpecialKnobMode');
    if (knob) { knob.value = 'scroll'; knob.dispatchEvent(new Event('change', { bubbles: true })); }
    return 'sw=' + sw?.checked + ' knob=' + knob?.value;
  })()`));
  await sleep(1800);
  console.log('bridge config after UI changes:', await ev(`fetch('http://127.0.0.1:8766/status').then(r => r.json()).then(s => JSON.stringify({ repeat: s.config.repeat, knobMode: s.config.knob.mode, audioRunning: s.audio.running, dryRun: s.dryRun }))`));
  console.log('apply state text:', await ev(`document.getElementById('bridgeApplyState')?.textContent`));
  await shot('/home/hypruser/ronin-software/screenshots/mine/ronin-deck-deck-special-live.png');
  console.log('ERRORS:', errors.length ? errors.join('\n') : '(none)');
  ws.close(); process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
