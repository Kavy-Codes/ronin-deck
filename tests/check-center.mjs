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
  let id = 0; const pending = new Promise(() => {}); const pend = new Map();
  const send = (m, p = {}) => new Promise(res => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
  void pending;
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); }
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
    document.querySelector('.audio-source-btn[data-src="native"]')?.click();
    const sel = document.getElementById('lightModeSelect');
    if (sel) { sel.value = '904'; sel.dispatchEvent(new Event('change', { bubbles: true })); }
    window.scrollTo(0, 0);
    return 'eq=' + document.querySelector('.eq-mode-btn.on')?.dataset.eq + ' src=' + document.querySelector('.audio-source-btn.on')?.dataset.src;
  })()`));
  await sleep(2800);
  await shot('/home/hypruser/ronin-software/screenshots/mine/ronin-deck-eq-center2.png');
  console.log('to bottom:', await ev(`document.querySelector('.eq-mode-btn[data-eq="bottom"]')?.click(); document.querySelector('.eq-mode-btn.on')?.dataset.eq`));
  await sleep(1800);
  await shot('/home/hypruser/ronin-surftware/screenshots/mine/ronin-deck-eq-bottom.png'.replace('surftware', 'software'));
  console.log('ERRORS:', errors.length ? errors.join('\n') : '(none)');
  ws.close(); process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
