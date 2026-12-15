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
  let id = 0; const pending = new Map();
  const send = (m, p = {}) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push('EXC: ' + (m.params.exceptionDetails?.exception?.description || '').slice(0, 250));
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('CONSOLE: ' + m.params.args.map(a => a.value ?? a.description ?? '').join(' ').slice(0, 250));
  };
  const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true }))?.result?.value;
  const shot = async (file) => { const s = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(file, Buffer.from(s.data, 'base64')); console.log('saved', file); };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: 'http://localhost:3000/' });
  await sleep(6500);
  console.log('to Deck + lighting:', await ev(`(() => {
    document.querySelector('.layout-switch-btn[data-layout="deck"]')?.click();
    document.querySelectorAll('.tab-pane.active').forEach(p => p.classList.remove('active'));
    document.getElementById('tab-backlight')?.classList.add('active');
    document.querySelectorAll('.nav-item.active').forEach(n => n.classList.remove('active'));
    document.querySelector('.nav-item[data-tab="tab-backlight"]')?.classList.add('active');
    const sel = document.getElementById('lightModeSelect');
    if (sel) { sel.value = '907'; sel.dispatchEvent(new Event('change', { bubbles: true })); }
    return 'sel=' + sel?.value + ' pinned=' + getComputedStyle(document.getElementById('deckStageWrap')).display;
  })()`));
  await sleep(1400);
  console.log('type W:', await ev(`(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true }));
    return 'dispatched';
  })()`));
  await sleep(380);
  await shot('/home/hypruser/ronin-software/screenshots/mine/ronin-deck-urx-typingheat.png');
  console.log('to Mic Wave:', await ev(`(() => {
    const sel = document.getElementById('lightModeSelect');
    if (sel) { sel.value = '904'; sel.dispatchEvent(new Event('change', { bubbles: true })); }
    return 'sel=' + sel?.value;
  })()`));
  await sleep(2200);
  await shot('/home/hypruser/ronin-software/screenshots/mine/ronin-deck-urx-micwave.png');
  console.log('ERRORS:', errors.length ? errors.join('\n') : '(none)');
  ws.close(); process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
