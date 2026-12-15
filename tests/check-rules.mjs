import { writeFileSync } from 'node:fs';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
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
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); } };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate', { url: 'http://localhost:3000/' });
  await sleep(6000);
  const info = await send('Runtime.evaluate', { expression: `(() => {
    const hits = [];
    const walk = (rules, ctx) => { for (const r of rules) { if (r.cssRules) walk(r.cssRules, ctx + ' media=' + (r.conditionText || '')); else if (r.selectorText && r.selectorText.includes('switch:checked::after')) hits.push(ctx + ' :: ' + r.selectorText + ' { transform: ' + r.style.transform + ' }'); } };
    for (const sh of document.styleSheets) { try { walk(sh.cssRules, sh.href?.split('/').pop()); } catch (e) {} }
    const el = document.getElementById('checkLiveSync');
    return JSON.stringify({ rules: hits, matches: el.matches('.switch:checked'), media: matchMedia('(prefers-reduced-motion: reduce)').matches });
  })()`, returnByValue: true });
  console.log('TOGGLES:', JSON.stringify(info?.result?.value));
  ws.close(); process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
