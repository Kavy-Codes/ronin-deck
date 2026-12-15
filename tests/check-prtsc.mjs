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
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: 'http://localhost:3000/' });
  await sleep(6500);
  await ev(`document.querySelector('.nav-item[data-tab="tab-special"]')?.click()`);
  await sleep(2000);
  console.log('status:', await ev(`document.getElementById('bridgeStatusText')?.textContent`));
  console.log('set prtsc:', await ev(`(() => {
    const press = document.getElementById('selectSpecialKnobPress');
    const knob = document.getElementById('selectSpecialKnobMode');
    const has = press ? [...press.options].some(o => o.value === 'prtsc') : false;
    if (press) { press.value = 'prtsc'; press.dispatchEvent(new Event('change', { bubbles: true })); }
    if (knob) { knob.value = 'scroll'; knob.dispatchEvent(new Event('change', { bubbles: true })); }
    return JSON.stringify({ hasPrtscOption: has, press: press?.value, audioCardHasSwitch: !!document.getElementById('swSpecialAudio') });
  })()`));
  await sleep(1800);
  console.log('bridge knob after UI:', await ev(`fetch('http://127.0.0.1:8766/status').then(r => r.json()).then(s => JSON.stringify({ knob: s.config.knob, hasAudio: 'audio' in s.config }))`));
  console.log('ERRORS:', errors.length ? errors.join('\n') : '(none)');
  ws.close(); process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
