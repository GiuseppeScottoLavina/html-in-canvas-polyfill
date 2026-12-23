// Scroll compositor along x (ScrollPlan.x): the port of a horizontal strip composed from column pages, through the store's own compositor (createScrollCompositor), equals a
// capture at the live offset; right-to-left offsets, sticky elements at both sides, rounded corners, a fractional offset and a snapping strip included. What scrolls along
// both axes or shows a horizontal classic bar keeps the plain path.
import { test, assert, frames, sleep } from '/test/unit/lib/t.js';
import { mount, rasterize, diffFraction } from './_support.mjs';
import { planScrollPages } from '/src/snapshot/capture/scroll-pages.js';
import { createScrollCompositor } from '/src/snapshot/store/scroll-compose.js';

const S = 2, SIZE = { width: 460, height: 260 };
const cards = Array.from({ length: 14 }, (_, i) => `<article style="background:hsl(${(i * 47) % 360} 45% 30%)"><b>Op ${i} fjord</b><p>Relay ${i * 7} amber kelp station</p><i></i></article>`).join('');
const css = '.d{width:440px;height:240px;background:#162033;color:#e8eef7;font:14px/1.35 Arial,sans-serif;box-sizing:border-box;padding:20px}'
  + '.strip{display:flex;gap:14px;width:400px;height:180px;overflow-x:auto;position:relative;background:#101828;scrollbar-width:none;box-sizing:border-box;padding:12px 6px}'
  + 'article{flex:none;width:130px;padding:10px;border:1px solid #5a7bb5}i{display:block;width:40px;height:12px;background:linear-gradient(90deg,#fff,#f40)}'
  + '.pin{position:sticky;z-index:3;flex:none;width:44px;background:#2d4470;border-right:1px solid #9bd}.l{left:0}.r{right:0}';
const page = (/** @type {string} */ inner, attrs = '') => `<div class="d" drawable><div class="strip" ${attrs}>${inner}</div></div>`;

/** The strip shown at `from`, then moved to `to` and composed. @returns the differing share before and after, and the compositor's counters */
async function compose(/** @type {string} */ html, /** @type {string} */ more, /** @type {number} */ from, /** @type {number} */ to) {
  const m = mount(html, { css: css + more, ...SIZE });
  const el = m.layerEl.firstElementChild, strip = m.layerEl.querySelector('.strip');
  strip.scrollLeft = from;
  await frames(2);
  const tile = async () => rasterize(m.capture(m.request(el, { scale: S, prune: true })));
  const view = await tile();
  const geo = { bw: 440, bh: 240, scale: S, reduced: false, ink: { left: 0, top: 0, right: 0, bottom: 0 }, widthPx: view.canvas.width, heightPx: view.canvas.height };
  const entry = { el, surface: view.canvas, geo, version: {}, lost: false, record: { layer: m.layer } };
  /** @type {Array<() => void>} */ const jobs = [];
  const c = createScrollCompositor({
    plan: (s, d) => planScrollPages(document, m.layer, s, d),
    capture: (e, rect, g, scroll) => { const r = m.capture({ ...m.request(el, { scale: g.scale, rect, prune: true }), scroll }); return r.urls ?? r.url; },
    decode: async (url) => { const i = new Image(); i.src = url; await i.decode(); return i; },
    canvas: (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h }),
    schedule: (_e, run) => jobs.push(run),
  });
  const settle = async () => { for (let i = 0; i < 100 && (jobs.length || c.busy(entry)); i++) { for (const j of jobs.splice(0)) j(); await sleep(5); } };
  c.prepare(entry, strip);
  await settle();
  strip.scrollLeft = to;
  await frames(2);
  c.serve(entry, strip);
  await settle();
  const promised = c.serve(entry, strip);
  const want = await tile();
  const before = diffFraction(view, want);
  if (promised) c.step(entry, () => view.canvas);
  return { m, c, entry, strip, tile, view, settle, promised, before, after: diffFraction(view, want), at: strip.scrollLeft, stats: c.stats() };
}

const webkit = /AppleWebKit/.test(navigator.userAgent) && !/Chrome/.test(navigator.userAgent), gecko = /Firefox/.test(navigator.userAgent);
const square = 'article{border-radius:0}';
for (const [name, html, more, from, to] of /** @type {Array<[string, string, string, number, number]>} */ ([
  ['left to right', page(cards), square, 0, 137],
  ['far, back towards the start', page(cards), square, 900, 731],
  ['the far end', page(cards), square, 300, 99999],
  ['a fractional offset', page(cards), square, 0, 150.5],
  ['right to left (negative offsets)', page(cards, 'dir="rtl"'), square, 0, -213],
  ['right to left, a fractional offset', page(cards, 'dir="rtl"'), square, 0, -150.25],
  ['right to left, the far end', page(cards, 'dir="rtl"'), square, -300, -99999],
  ['sticky at the left', page(`<div class="pin l">L</div>${cards}`), square, 40, 333],
  ['sticky at the left and at the right', page(`<div class="pin l">L</div>${cards}<div class="pin r">R</div>`), square, 40, 333],
  ['sticky, right to left', page(`<div class="pin r">R</div>${cards}<div class="pin l">L</div>`, 'dir="rtl"'), square, -40, -333],
  ['a snapping strip (its pages lie between two snap positions)', page(cards), `${square}.strip{scroll-snap-type:x proximity}article{scroll-snap-align:start}`, 0, 300],
  ['a page button above the canvas', page(cards), square, 0, 137],
  ...(gecko ? [] : /** @type {Array<[string, string, string, number, number]>} */ ([['rounded port and cards', page(cards), '.strip{border-radius:18px;border:2px solid #9bd}article{border-radius:9px}', 0, 217]])),
])) test(`composed along x equals the live capture: ${name}`, async (t) => {
  if (name.includes('button')) {
    const over = Object.assign(document.createElement('button'), { textContent: '>', style: 'position:fixed;left:150px;top:60px;width:64px;height:64px;z-index:99999' });
    document.body.append(over); t.cleanup(() => over.remove());
  }
  const r = await compose(html, more, from, to);
  if (gecko && r.at * S % 1) { assert.equal(r.promised, false, 'Gecko: whole surface pixels only'); return; }
  if (webkit && html.includes('pin r')) { assert.equal(r.stats.refusedBy.sticky + r.stats.refusedBy.plan, 1, 'WebKit: an element pinned to the right edge keeps the plain path'); return; }
  assert.ok(r.promised, `composed (${JSON.stringify(r.stats)})`);
  assert.ok(r.before > 0.05, `control: the older view differs (${r.before})`);
  assert.ok(r.after <= (webkit ? 0.002 : 0.001), `at ${r.at}: ${(r.after * 100).toFixed(3)} % differ (before ${(r.before * 100).toFixed(1)} %)`);
});

for (const dir of ['ltr', 'rtl']) test(`a card changed on one page is not composed until a tile repairs it, the others are (${dir})`, async () => {
  const k = dir === 'rtl' ? -1 : 1;
  const r = await compose(page(cards, `dir="${dir}"`), square, 0, 100 * k);
  if (gecko) return; // a change inside the content drops the plan there
  const card = /** @type {HTMLElement} */ (r.strip.children[1]);
  card.style.background = '#fff';
  await frames(1);
  r.c.damaged(r.entry, r.m.layer.frameRect(card), 'mutation');
  assert.equal(r.c.serve(r.entry, r.strip), false, 'the changed card is on screen: no composition');
  // the tile that shows the change
  const seq = r.c.seq(), fresh = await r.tile(), px = { x: 0, y: 0, width: fresh.canvas.width, height: fresh.canvas.height };
  r.view.save(); r.view.globalCompositeOperation = 'copy'; r.view.drawImage(fresh.canvas, 0, 0); r.view.restore();
  r.c.tileLanded(r.entry, px, r.strip.scrollLeft, r.strip, seq, r.view.canvas);
  r.strip.scrollLeft = 60 * k;
  await frames(2);
  await r.settle();
  assert.equal(r.c.serve(r.entry, r.strip), true, `repaired (${JSON.stringify(r.c.stats())})`);
  assert.ok(r.c.stats().patched > 0, 'from the tile, not by new pages');
  r.c.step(r.entry, () => r.view.canvas);
  const diff = diffFraction(r.view, await r.tile());
  assert.ok(diff <= 0.002, `${(diff * 100).toFixed(3)} % differ after the repair`);
});

test('no plan along x for what the pages cannot reproduce: both axes, a scrolled cross axis; a vertical list keeps its own plan', async () => {
  const plan = async (/** @type {string} */ more, /** @type {string} */ inner = cards) => {
    const m = mount(page(inner), { css: css + square + more, ...SIZE });
    await frames(2);
    const strip = m.layerEl.querySelector('.strip');
    return planScrollPages(document, m.layer, strip, m.layerEl.firstElementChild);
  };
  const ok = await plan('');
  assert.ok(ok?.x && ok.maxTop > 1000 && ok.minTop === undefined, 'control: the strip is planned along x');
  assert.equal(await plan('article{height:300px}'), null, 'scrolls along both axes');
  assert.equal(await plan('.strip{overflow-x:hidden}'), null, 'not a user scroller along x');
  const y = await plan('.strip{display:block;overflow:auto}article{width:auto}');
  assert.ok(y && !y.x && y.maxTop > 0, 'a vertical list is planned along y');
});

test('a box over the port: one of the page above the canvas is looked through, one of the drawable is not, also for a list inside a shadow root', async (t) => {
  const over = (/** @type {Element} */ parent) => { const b = Object.assign(document.createElement('div'), { style: 'position:fixed;left:150px;top:60px;width:64px;height:64px;z-index:9;background:red' }); parent.append(b); return b; };
  const m = mount(`<div class="d" drawable><div id="host"></div></div>`, { css, ...SIZE });
  const el = /** @type {HTMLElement} */ (m.layerEl.firstElementChild), root = m.layerEl.querySelector('#host').attachShadow({ mode: 'open' });
  root.innerHTML = `<style>.list{width:400px;height:180px;overflow-y:auto;scrollbar-width:none;background:#101828}p{height:40px}</style><div class="list">${'<p>row</p>'.repeat(30)}</div><section></section>`;
  const list = root.querySelector('.list');
  m.layer.nearestDrawable = () => el;
  m.layer.frameRect = (/** @type {Element} */ e) => { const d = el.getBoundingClientRect(), r = e.getBoundingClientRect(); return { x: r.left - d.left, y: r.top - d.top, width: r.width, height: r.height }; };
  await frames(2);
  const plan = () => planScrollPages(document, m.layer, list, el);
  assert.ok(plan(), 'control: planned inside a shadow root');
  const page = over(document.body);
  t.cleanup(() => page.remove());
  assert.ok(plan(), 'a box of the page above the canvas');
  const own = over(root.querySelector('section'));
  assert.equal(plan(), null, 'a box of the drawable over the list, under the box of the page');
  page.remove();
  assert.equal(plan(), null, 'the same box alone');
  own.remove();
});
