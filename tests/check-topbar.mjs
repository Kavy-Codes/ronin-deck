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
  console.log('topbar probe:', await ev(`(() => {
    const bar = document.querySelector('.header-telemetry-bar');
    const inBar = (sel) => !!bar?.querySelector(sel);
    return JSON.stringify({
      layout: document.documentElement.dataset.layout,
      inBar: { accent: inBar('#accentPicker'), kb: inBar('.kbtheme-btn'), layoutSw: inBar('[data-layout]'), readCfg: inBar('#btnReadConfig'), chip: inBar('#socdChip') },
      inSettings: {
        accent: !!document.querySelector('#appearanceCard #accentPicker'),
        kb: !!document.querySelector('#appearanceCard .kbtheme-btn'),
        layoutSw: !!document.querySelector('#appearanceCard [data-layout="deck"]'),
        readCfg: !!document.querySelector('#appearanceCard #btnReadConfig'),
        chip: !!document.querySelector('#socdCard #socdChip'),
        connectStillInBar: !!bar?.querySelector('#btnConnect'),
        guideStillInBar: !!bar?.querySelector('#btnOpenTroubleshoot')
      }
    });
  })()`));
  console.log('force settings + switch layout:', await ev(`(() => {
    document.querySelectorAll('.tab-pane.active').forEach(p => p.classList.remove('active'));
    document.getElementById('tab-settings')?.classList.add('active');
    document.querySelector('#appearanceCard [data-layout="sidebar"]')?.click();
    const afterSidebar = document.documentElement.dataset.layout;
    document.querySelector('#appearanceCard [data-layout="deck"]')?.click();
    const afterDeck = document.documentElement.dataset.layout;
    document.querySelector('#appearanceCard .kbtheme-btn[data-kb="black"]')?.click();
    const kb = document.documentElement.dataset.kbtheme;
    document.querySelector('#appearanceCard .kbtheme-btn[data-kb="white"]')?.click();
    const preset = document.querySelector('#appearanceCard .accent-preset[data-color="#6d9bff"]');
    preset?.click();
    const accentVar = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    return JSON.stringify({ afterSidebar, afterDeck, kb, accentVar, readCfgVisible: getComputedStyle(document.getElementById('btnReadConfig')).display });
  })()`));
  await sleep(600);
  await shot('/home/hypruser/ronin-software/screenshots/mine/ronin-deck-deck-settings-appearance.png');
  console.log('ERRORS:', errors.length ? errors.join('\n') : '(none)');
  ws.close(); process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
