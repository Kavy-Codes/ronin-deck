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
  const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true }))?.result?.value;
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: 'http://localhost:3000/' });
  await sleep(6500);
  console.log('audio visibility + socd chip:', await ev(`(() => {
    const vis = (id) => { const e = document.getElementById(id); return e ? !e.hidden : 'missing'; };
    const sel = document.getElementById('lightModeSelect');
    const at = (m) => { if (sel) { sel.value = String(m); sel.dispatchEvent(new Event('change', { bubbles: true })); }
      return 'audioSrc=' + vis('fieldAudioSource') + ' eq=' + vis('fieldEq') + ' dir=' + vis('fieldDirection'); };
    const before = at(6);
    const audioMode = at(904);
    const backNormal = at(6);
    document.querySelectorAll('.tab-pane.active').forEach(p => p.classList.remove('active'));
    document.getElementById('tab-settings')?.classList.add('active');
    const chk = document.getElementById('checkSocdReminder');
    if (chk) { chk.checked = true; chk.dispatchEvent(new Event('change', { bubbles: true })); }
    const chip = document.getElementById('socdChip');
    return JSON.stringify({ before, audioMode, backNormal, socdChipHidden: chip?.hidden, footer: document.querySelector('.app-footer-credit')?.textContent?.trim() });
  })()`));
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync('/home/hypruser/ronin-software/screenshots/mine/ronin-deck-socd-settings.png', Buffer.from(shot.data, 'base64'));
  console.log('saved settings shot');
  console.log('ERRORS:', errors.length ? errors.join('\n') : '(none)');
  ws.close(); process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
