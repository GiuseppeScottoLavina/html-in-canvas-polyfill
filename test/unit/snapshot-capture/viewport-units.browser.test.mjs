// Viewport units outside the sheets: in the image of a snapshot they resolve against the image, not the window. The rules of the sheets were converted already
// (css-rewrite.js rewriteViewportUnits); a custom property (written on the clone root as its computed value, which keeps the unit), an inline style and the length
// attributes of an SVG element were not: with a 600 px canvas in a 1280 px window a `margin-left: var(--g)` of 4vw was drawn at 26 px instead of 51.
import { test, assert } from '/test/unit/lib/t.js';
import { mount, rasterize } from './_support.mjs';
import { createCssCollector } from '/src/snapshot/capture/css-collector.js';

const BAR = 'height:12px;width:20px;background:#f00';
const SVG = (/** @type {string} */ rect) => `<svg width="300" height="12"><rect ${rect} width="20" height="12" fill="#f00"/></svg>`;
/** one bar per row; the first is the control: a rule of a sheet */
const ROWS = {
  'sheet rule': '<i class="rule"></i>',
  'custom property': '<i style="margin-left:var(--g)"></i>',
  'custom property in max()': '<i style="margin-left:var(--n)"></i>',
  'custom property in clamp()': '<i style="margin-left:var(--c)"></i>',
  'calc() of a custom property': '<i style="margin-left:calc(var(--g) * 2)"></i>',
  'custom property of the element itself': '<i style="--l:6vw;margin-left:var(--l)"></i>',
  'inline vw': '<i style="margin-left:4vw"></i>',
  'inline vh': '<i style="margin-left:3vh"></i>',
  'inline vmin': '<i style="margin-left:5vmin"></i>',
  'inline dvw': '<i style="margin-left:4dvw"></i>',
  'rem and vw in a clamp() of :root': '<i style="margin-left:var(--side)"></i>',
  'rem and dvh in an inline min()': '<i style="margin-left:min(11.5rem,32dvh)"></i>',
  'svg attribute x': SVG('x="4vw"'),
  'svg inline style': SVG('style="x:4vw"'),
  'svg width': '<svg class="w" width="8vw" height="12"><rect width="100%" height="12" fill="#f00"/></svg>',
};
const CSS = `:root{--g:4vw;--side:clamp(1rem,4vw,4rem);--c:clamp(1px,5vw,900px);--n:max(var(--g),1px)}.d{position:relative;width:500px;height:${Object.keys(ROWS).length * 20}px;background:#fff}`
  + `.d>*{display:block;height:20px}i{display:block;${BAR}}.rule{margin-left:4vw}svg{display:block}`;

test('a bar moved by vw, vh, vmin or dvw is drawn where the page has it: custom property, inline style, SVG attribute', async () => {
  const m = mount(`<div class="d" drawable>${Object.values(ROWS).map((h) => `<div>${h}</div>`).join('')}</div>`, { css: CSS });
  const d = /** @type {Element} */ (m.layerEl.firstElementChild);
  const x = await rasterize(m.capture(m.request(d)));
  const { data, width } = x.getImageData(0, 0, x.canvas.width, x.canvas.height);
  const box = d.getBoundingClientRect();
  const wrong = [];
  Object.keys(ROWS).forEach((name, i) => {
    const bar = /** @type {Element} */ (d.children[i].querySelector('i,rect'));
    const live = bar.getBoundingClientRect();
    let from = -1, to = -1;
    for (let at = 0; at < width; at++) {
      const k = ((i * 20 + 6) * width + at) * 4;
      if (data[k] > 200 && data[k + 1] < 128 && data[k + 2] < 128) { if (from < 0) from = at; to = at + 1; }
    }
    if (Math.abs(from - (live.left - box.left)) > 1 || Math.abs(to - (live.right - box.left)) > 1) wrong.push(`${name}: page ${(live.left - box.left).toFixed(1)}-${(live.right - box.left).toFixed(1)}, drawn ${from}-${to}`);
  });
  assert.ok(Math.abs(innerWidth - 500) > 100, 'the premise: the window is not as wide as the drawable');
  assert.deepEqual(wrong, []);
});

test('text that only looks like a viewport unit is left alone: class names, strings, urls, an HTML width attribute', () => {
  const m = mount('<div class="d" drawable><p class="w-[4vw]" title="4vw" style="--s:\'4vw\';--i:x4vw">4vw</p><img width="4vw" height="8" alt=""><svg class="h-[3vh]" aria-label="3vh" width="10" height="10"></svg></div>', { css: CSS });
  const svg = decodeURIComponent(m.capture(m.request(/** @type {Element} */ (m.layerEl.firstElementChild))).url);
  for (const kept of ['class="w-[4vw]"', 'title="4vw"', '--i:', 'x4vw', '>4vw<', 'width="4vw"', 'class="h-[3vh]"', 'aria-label="3vh"']) assert.ok(svg.includes(kept), `${kept} is kept`);
  assert.ok(/--s:\s?(?:'|&quot;|")4vw/.test(svg), 'the string is kept');
});

test('the units are what the browser says they are, not innerWidth and innerHeight: vh does not follow the address bar of a phone', () => {
  const m = mount('<div class="d" drawable>x</div>', {});
  const c = createCssCollector(m.env);
  const px = (/** @type {string} */ height) => { const e = document.createElement('div'); e.style.cssText = `display:none;height:${height}`; document.body.append(e); const h = parseFloat(getComputedStyle(e).height); e.remove(); return h; };
  const v = c.viewport();
  assert.deepEqual([v.height, v.s?.height, v.d?.height], [px('100vh'), px('100svh'), px('100dvh')]);
  assert.equal(c.viewport(), v, 'measured once per window size');
  assert.equal(document.querySelector('hic-units'), null, 'the probe is gone');
});

const nonce = () => Math.random().toString(36).slice(2);
const pause = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/** an iframe (its size is the window of its page) with the polyfill and the canvases of `body`; every paint of `#<id>` is counted in `paints` */
async function framed(t, css, body) {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;left:0;top:0;border:0;width:1000px;height:400px';
  frame.srcdoc = `<!doctype html><style>body{margin:0}canvas{display:block;width:300px;height:60px}canvas>div{width:300px;height:60px;background:#fff}i{display:block;${BAR};margin-bottom:8px}${css}</style>${body}`
    + '<script type="module">import { install } from "/src/index.js"; const i = install(); window.paints = {}; const all = [...document.querySelectorAll("canvas")];'
    + 'for (const c of all) { paints[c.id] = 0; const x = c.getContext("2d"); c.onpaint = () => { paints[c.id]++; x.reset(); x.drawElementImage(c.querySelector("[drawable]"), 0, 0); }; }'
    + 'window.ready = Promise.all(all.map((c) => i.whenPainted(c))).then(() => true);</script>';
  document.body.append(frame);
  t.cleanup(() => frame.remove());
  const win = /** @type {any} */ (frame.contentWindow);
  for (let k = 0; k < 300 && !win.ready; k++) await pause(10);
  assert.equal(await win.ready, true);
  await pause(300);
  return { frame, win, settle: () => pause(600) };
}

/** x of the red bar in each row of a canvas: [on the page, drawn] @param {any} win @param {string} id */
function bars(win, id) {
  const c = win.document.getElementById(id);
  return [...c.querySelectorAll('i')].map((e, i) => {
    const row = c.getContext('2d').getImageData(0, i * 20 + 6, 300, 1).data;
    let at = 0;
    while (at < 300 && !(row[at * 4] > 200 && row[at * 4 + 1] < 128)) at++;
    return [Math.round(e.getBoundingClientRect().left), at];
  });
}

test('a window resize that leaves the canvas as it was draws it again where vw, a custom property or @media moved something', async (t) => {
  const { frame, win, settle } = await framed(t, ':root{--g:4vw}.a{margin-left:5vw}.m{margin-left:30px}@media (max-width:800px){.m{margin-left:90px}}',
    `<canvas id="c" width="300" height="60" content="drawable"><div drawable title="${nonce()}"><i class="a"></i><i style="margin-left:var(--g)"></i><i class="m"></i></div></canvas>`);
  assert.deepEqual(bars(win, 'c'), [[50, 50], [40, 40], [30, 30]]);
  frame.style.width = '700px';
  await settle();
  assert.deepEqual(bars(win, 'c'), [[35, 35], [28, 28], [90, 90]]);
  frame.style.width = '1000px';
  await settle();
  assert.deepEqual(bars(win, 'c'), [[50, 50], [40, 40], [30, 30]]);
});

test('a window that changes only its height, as when the address bar of a phone comes and goes: a page that uses the height is drawn again, one that does not is left alone', async (t) => {
  const one = (/** @type {string} */ id, /** @type {string} */ left) => `<canvas id="${id}" width="300" height="60" content="drawable"><div drawable title="${nonce()}"><i style="margin-left:${left}"></i></div></canvas>`;
  const css = '@media (min-width:500px){i{color:red}}';
  const [idle, tall, query] = await Promise.all([framed(t, css, one('c', '4vw') + one('fixed', '25px')), framed(t, css, one('c', '10vh')), framed(t, '@media (max-height:350px){i{margin-left:70px!important}}', one('c', '20px'))]);
  const before = { ...idle.win.paints };
  for (const f of [idle, tall, query]) f.frame.style.height = '300px';
  await idle.settle();
  assert.deepEqual([bars(idle.win, 'c'), bars(tall.win, 'c'), bars(query.win, 'c')], [[[40, 40]], [[30, 30]], [[70, 70]]]);
  assert.deepEqual({ ...idle.win.paints }, before);
});
