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
  const shot = async (file) => { const s = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(file, Buffer.from(s.data, 'base64')); console.log('saved', file); };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Storage.clearDataForOrigin', { origin: 'http://localhost:3000', storageTypes: 'local_storage' }).catch(() => {});
  await send('Page.navigate', { url: 'http://localhost:3000/' });
  await sleep(6500);
  console.log('deck default probe:', await ev(`(() => {
    const titleArea = document.querySelector('.header-title-area');
    return JSON.stringify({
      layout: document.documentElement.dataset.layout,
      deckBtn: document.querySelector('.layout-switch-btn[data-layout="deck"]')?.textContent?.trim(),
      titleVisible: titleArea ? getComputedStyle(titleArea).display : 'missing',
      railSpecial: !!document.querySelector('.nav-item[data-tab="tab-special"]')
    });
  })()`));
  console.log('open special:', await ev(`document.querySelector('.nav-item[data-tab="tab-special"]')?.click(); 'clicked'`));
  await sleep(1800);
  console.log('special probe:', await ev(`(() => {
    const stage = document.getElementById('deckStageWrap');
    const cmd = document.getElementById('bridgeCommand')?.textContent;
    const knob = document.getElementById('selectSpecialKnobMode');
    if (knob) { knob.value = 'scroll'; knob.dispatchEvent(new Event('change', { bubbles: true })); }
    return JSON.stringify({
      active: document.getElementById('tab-special')?.classList.contains('active'),
      stageDisplay: stage ? getComputedStyle(stage).display : 'missing',
      bridgeText: document.getElementById('bridgeStatusText')?.textContent,
      cmdAfterKnob: document.getElementById('bridgeCommand')?.textContent,
      cmdBefore: cmd
    });
  })()`));
  await shot('/home/hypruser/ronin-software/screenshots/mine/ronin-deck-deck-special.png');
  console.log('open settings:', await ev(`document.querySelector('.nav-item[data-tab="tab-settings"]')?.click(); 'clicked'`));
  await sleep(1200);
  console.log('settings probe:', await ev(`(() => {
    const stage = document.getElementById('deckStageWrap');
    return JSON.stringify({
      active: document.getElementById('tab-settings')?.classList.contains('active'),
      stageDisplay: stage ? getComputedStyle(stage).display : 'missing',
      openSpecialBtn: !!document.getElementById('btnOpenSpecial')
    });
  })()`));
  await shot('/home/hypruser/ronin-software/screenshots/mine/ronin-deck-deck-settings.png');
  console.log('ERRORS:', errors.length ? errors.join('\n') : '(none)');
  ws.close(); process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
