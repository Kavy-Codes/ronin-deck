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
  let id = 0; const pend = new Map();
  const send = (m, p = {}) => new Promise(res => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
  const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value;
  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate', { url: 'http://localhost:3000/' });
  await sleep(6500);
  console.log(await ev(`(() => {
    const b = document.querySelector('.nav-item[data-tab="tab-backlight"]');
    const span = b.querySelector('.nav-icon');
    const svg = span.querySelector('svg');
    const cs = (el) => { const c = getComputedStyle(el); return { display: c.display, justify: c.justifyContent, align: c.alignItems, textAlign: c.textAlign, w: c.width, padL: c.paddingLeft, marginL: c.marginLeft }; };
    const spans = [...b.childNodes].map(n => n.nodeType === 1 ? n.tagName + '.' + (n.className.baseVal ?? n.className ?? '') : 'text');
    return JSON.stringify({
      btn: cs(b), span: cs(span), svgParent: svg?.parentElement?.tagName + '.' + svg?.parentElement?.className,
      svgRect: svg ? [svg.getBoundingClientRect().left, svg.getBoundingClientRect().width] : null,
      spanRect: [span.getBoundingClientRect().left, span.getBoundingClientRect().width],
      btnRect: [b.getBoundingClientRect().left, b.getBoundingClientRect().width],
      children: spans,
      spanHTML: span.innerHTML.slice(0, 120)
    }, null, 1);
  })()`));
  ws.close(); process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
