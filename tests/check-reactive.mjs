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
  console.log('setup:', await ev(`(() => {
    document.querySelector('.layout-switch-btn[data-layout="deck"]')?.click();
    document.querySelectorAll('.tab-pane.active').forEach(p => p.classList.remove('active'));
    document.getElementById('tab-backlight')?.classList.add('active');
    const sel = document.getElementById('lightModeSelect');
    if (sel) { sel.value = '907'; sel.dispatchEvent(new Event('change', { bubbles: true })); }
    window.scrollTo(0, 0);
    return 'sel=' + sel?.value;
  })()`));
  await sleep(1200);
  console.log('press W (bg off):', await ev(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true })); 'ok'`));
  await sleep(380);
  await shot('/home/hypruser/ronin-software/screenshots/mine/ronin-deck-reactive-off.png');
  console.log('to Dim:', await ev(`(() => { const b = document.querySelector('.reactive-bg-btn[data-bg="dim"]'); if (!b) return 'MISSING'; b.click(); return 'clicked'; })()`));
  await sleep(700);
  console.log('press A (bg dim):', await ev(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyA', bubbles: true })); 'ok'`));
  await sleep(380);
  await shot('/home/hypruser/ronin-software/screenshots/mine/ronin-deck-reactive-dim.png');
  console.log('to Matrix:', await ev(`(() => {
    const sel = document.getElementById('lightModeSelect');
    if (sel) { sel.value = '906'; sel.dispatchEvent(new Event('change', { bubbles: true })); }
    document.querySelector('.reactive-bg-btn[data-bg="off"]')?.click();
    return 'sel=' + sel?.value;
  })()`));
  await sleep(1600);
  await shot('/home/hypruser/ronin-software/screenshots/mine/ronin-deck-matrixrain.png');
  console.log('ERRORS:', errors.length ? errors.join('\n') : '(none)');
  ws.close(); process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
