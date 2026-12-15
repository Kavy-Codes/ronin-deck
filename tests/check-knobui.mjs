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
  console.log('knob picker probe:', await ev(`(() => {
    const sel = document.getElementById('lightModeSelect');
    const modeIds = sel ? [...sel.options].map(o => o.value) : [];
    const fire = (id, v) => { const e = document.getElementById(id); if (!e) return 'missing:' + id; e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); return 'ok'; };
    fire('selectSocdMode', 'neutral');
    fire('selectKnobMode', 'scroll');
    fire('selectKnobPress', 'chord');
    const cmd1 = document.getElementById('socdCommand')?.textContent;
    fire('selectKnobMode', 'custom');
    const upVis = !document.getElementById('fieldKnobUp').hidden;
    const cmd2 = document.getElementById('socdCommand')?.textContent;
    return JSON.stringify({
      has901: modeIds.includes('901'), has902: modeIds.includes('902'), has907: modeIds.includes('907'), has9: modeIds.includes('9'),
      cmd1, upVis, cmd2
    });
  })()`));
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync('/home/hypruser/ronin-software/screenshots/mine/ronin-deck-knob-settings.png', Buffer.from(shot.data, 'base64'));
  console.log('saved settings shot');
  console.log('ERRORS:', errors.length ? errors.join('\n') : '(none)');
  ws.close(); process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
