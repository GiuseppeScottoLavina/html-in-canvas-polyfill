// The boxes and icons of a WebKit picture on the page's pixels (src/snapshot/capture/webkit-boxes.js). What is painted where is decided from the layout alone, so those tests run in
// every engine with a window that says DPR 2; the last tests read the picture's pixels, on WebKit at a real DPR above 1 (skipped elsewhere).
import { test, assert } from '/test/unit/lib/t.js';
import { onLayoutGrid, round } from '/src/snapshot/capture/webkit-grid.js';
import { currentEngine } from '/src/util/engine.js';
import { inst, sleep } from '../api-core/_real.mjs';
import { align } from './_align.mjs';

const RED = 'background:rgb(255,0,0);';
const px = (/** @type {string} */ v) => Number.parseFloat(v) || 0;

/** the place that the rules of a clone give to an element of a layer @param {ReturnType<typeof align>} r @param {string} id */
const rule = (r, id) => /** @type {Record<string, string>} */ (Object.fromEntries((new RegExp(`#${id}\\{(left:[^}]*)\\}`).exec(r.css)?.[1] ?? '').replace(/!important/g, '').split(';').map((d) => d.split(':'))));
/** The boxes the layers of a clone paint, as edges in css px from the drawable (the root of each layer has no border, and is the drawable or placed in it). @param {ReturnType<typeof align>} r */
function painted(r) {
  return [...r.root.querySelectorAll('hic-l')].flatMap((layer) => {
    const parent = /** @type {Element} */ (layer.parentElement);
    const from = parent === r.root ? r.drawable : /** @type {Element} */ (r.drawable.querySelector(`.${parent.className}`));
    const o = r.drawable.getBoundingClientRect(), f = from.getBoundingClientRect();
    const s = /** @type {HTMLElement} */ (layer).style;
    const x = onLayoutGrid(f.left - o.left) + px(s.left), y = onLayoutGrid(f.top - o.top) + px(s.top);
    return [...layer.children].map(({ id }) => rule(r, id)).map((b) => ({ l: x + px(b.left) / 2, t: y + px(b.top) / 2, r: x + (px(b.left) + px(b.width)) / 2, b: y + (px(b.top) + px(b.height)) / 2 }));
  });
}
/** where the page paints the edges of an element */
function onPage(/** @type {ReturnType<typeof align>} */ r, /** @type {string} */ sel) {
  const o = r.drawable.getBoundingClientRect(), e = r.live(sel).getBoundingClientRect();
  const at = (/** @type {number} */ v) => round(onLayoutGrid(v), 2);
  return { l: at(e.left - o.left), t: at(e.top - o.top), r: at(e.right - o.left), b: at(e.bottom - o.top) };
}
const layers = (/** @type {ReturnType<typeof align>} */ r) => r.root.querySelectorAll('hic-l').length;

test('a box between two css px is painted by the layer on the device px of the page, and no more by itself', () => {
  const r = align(`<div class="a" style="${RED}margin-left:10.25px;width:40.5px;height:20.25px"></div><div class="b" style="${RED}width:33.3px;height:9px"></div>`, { at: 3.5 });
  assert.equal(layers(r), 1);
  assert.equal(r.root.lastElementChild?.localName, 'hic-l');
  assert.deepEqual(painted(r), [onPage(r, '.a'), onPage(r, '.b')]);
  for (const s of ['.a', '.b']) assert.ok(r.$(s).hasAttribute('data-hic-box'));
  assert.ok(/\[data-hic-box\]:not\(#a#a#a\)\{background:none!important/.test(r.css));
  assert.ok(/background-color:rgb\(255, 0, 0\)!important/.test(r.css));
});

test('a canvas that shows its drawable a little taller than it is moves no edge sideways, nor one that shows it wider up or down', () => {
  const html = `<div class="a" style="${RED}margin-left:250.25px;width:40.5px;height:20.25px"></div>`;
  const plain = rule(align(html, { at: 200.5 }), 'hic-b-0');
  assert.ok(plain.left);
  for (const stretch of ['scale(1, 1.01)', 'scale(1.01, 1)']) {
    const r = align(html, { at: 200.5, stretch });
    assert.deepEqual(rule(r, 'hic-b-0'), plain, stretch);
  }
});

test('nothing is added or changed where the two grids agree', () => {
  assert.ok(align(`<div style="${RED}border:1px solid;margin:3px 10px;width:40px;height:20px"><svg width="10" height="10" style="display:block"></svg></div>`).same);
  assert.ok(align('<div style="margin-left:.5px">no box</div>', { at: 4 }).css === '', 'no box, no layer');
});

test('a border of half a px is painted half a px wide; the content keeps its place', () => {
  const r = align('<div class="a" style="border:0.5px solid rgb(1,2,3);padding:4px;width:40px;height:20px"></div>', { at: 2 });
  if (getComputedStyle(r.live('.a')).borderTopWidth !== '0.5px') return; // (at DPR 1 the engine makes it 1 px)
  assert.ok(/border-width:1px!important/.test(r.css), 'one px of the layer');
  const a = r.$('.a');
  assert.equal(a.style.borderTopWidth, '0px');
  assert.equal(a.style.paddingTop, '4.5px');
});

test('a picture with fewer px than the page: its edges stay on its own px, and a border of half a px still takes no more room than on the page', () => {
  assert.ok(align(`<div class="a" style="${RED}margin-left:.5px;width:40px;height:20.5px"></div>`, { at: 3.5, raster: 1 }).same);
  const r = align('<div class="a" style="border:0.5px solid rgb(1,2,3);padding:4px;width:40px;height:20px"></div>', { at: 2, raster: 1 });
  if (getComputedStyle(r.live('.a')).borderTopWidth === '0.5px') assert.equal(r.$('.a').style.paddingTop, '4.5px');
});

test('an opaque box in the flow has its blurred shadow painted by the layer, wherever it is; one that is not opaque is left alone', () => {
  const box = (/** @type {string} */ color) => align(`<div class="a" style="background:${color};box-shadow:0 2px 6px rgb(0,0,0);width:40px;height:20px"></div>`);
  assert.ok(/filter:drop-shadow\(rgb\(0, 0, 0\) 0px 4px 6px\)/.test(box('rgb(255,0,0)').css), box('rgb(255,0,0)').css);
  assert.ok(box('rgba(255,0,0,.5)').same);
});

test('a box that overlaps one before it stays as it is: the layer would change which is on top', () => {
  const r = align(`<div class="a" style="${RED}width:40px;height:20.5px"></div><div class="b" style="${RED}margin-top:-10px;width:40px;height:20px"></div>`);
  assert.ok(!r.$('.b').hasAttribute('data-hic-box'));
  const touching = align(`<div class="a" style="${RED}width:40px;height:20.5px"></div><div class="b" style="${RED}margin-top:-1px;width:40px;height:20px"></div>`);
  assert.ok(touching.$('.b').hasAttribute('data-hic-box'), 'by the width of a border: it can');
});

test('an element with an effect or a clip has a layer of its own, inside it', () => {
  for (const style of ['opacity:.5', 'overflow:hidden']) {
    const r = align(`<div class="g" style="${style};margin-top:1.5px"><div class="a" style="${RED}margin-left:.5px;width:40px;height:20px"></div></div>`);
    assert.equal(r.$('.g > hic-l > hic-b') !== null, true, style);
    assert.deepEqual(painted(r), [onPage(r, '.a')], style);
    assert.equal(r.$('.g').style.isolation, 'isolate', 'the layer is over its background and under its content');
  }
});

test('an element is not made a containing block where that would move what is positioned in it', () => {
  const inner = `<div class="a" style="${RED}margin-left:.5px;width:40px;height:20px"></div>`;
  const r = align(`<div class="g" style="opacity:.5;margin-top:1.5px">${inner}<i style="position:absolute;top:0;right:0">x</i></div>`);
  assert.equal(r.$('.g').style.position, '');
  assert.equal(layers(r), 0);
  assert.equal(layers(align(`<div class="g" style="opacity:.5;margin-top:1.5px">${inner}<i style="position:relative;top:0">x</i></div>`)), 1);
});

test('no layer where a selector that counts siblings would see it; one inside a box of text instead', () => {
  const css = '#dr > :last-child{margin-bottom:0}';
  const box = `<div class="a" style="${RED}margin-left:.5px;width:80px">`;
  assert.equal(layers(align(`${box}<b></b></div>`, { css })), 0);
  const r = align(`${box}5 kg</div>`, { css });
  assert.ok(r.$('.a > hic-l'));
  assert.deepEqual([...r.root.children].map((e) => e.localName), ['div'], 'the drawable has the children it had');
});

test('left to the box: an image from a file, a border-image, a background cut to the text, the ring of the system', () => {
  for (const [style, css] of [['background:url(data:,) red'], ['border:1px solid;border-image:linear-gradient(red,blue) 1'], ['outline:auto;background:red'], ['', '.a{background:linear-gradient(red,blue);-webkit-background-clip:text;background-clip:text}']]) {
    const r = align(`<div class="a" style="margin-left:.5px;width:40px;height:20px;${style}"></div>`, { css });
    assert.equal(layers(r), 0, style || css);
    assert.ok(!r.$('.a').hasAttribute('data-hic-box'), style || css);
  }
});

test('an icon is moved, an image whose size differs is stretched too; not under a transform, nor under what covers it', () => {
  const svg = '<svg width="10" height="10" style="display:block;margin-left:.5px"></svg>';
  assert.equal(align(svg).$('svg').style.translate, '-0.5px');
  assert.equal(align(`<div style="transform:translateX(.25px)">${svg}</div>`).$('svg').style.translate, '');
  assert.equal(align(`<div style="position:absolute;left:0;top:0;width:50px;height:50px"></div>${svg}`).$('svg').style.translate, '');
  const img = align('<img width="10" height="10" style="display:block;width:10.5px;height:10px">').$('img');
  assert.equal(img.style.scale, '0.95455 1', '10.5 px on the page, 11 in the picture');
});

/** a clip with something red at its top edge */
const clip = (/** @type {string} */ style, inner = `<div class="a" style="${RED}height:9px"></div>`) => `<div class="g" style="overflow:hidden;height:30px;${style}">${inner}</div>`;

test('a clip is put on the device px of the page: cut back where it is larger in the picture, made half a px larger first where it is smaller', () => {
  // the page paints 3.25 at 3.5 and 3.5 at 3.5; the picture at 3 and at 4
  const large = align(clip(''), { at: 3.25 }).$('.g').style;
  // (33.25: at 33.5 on the page, and the picture measures from 3 + 30)
  assert.equal(large.clipPath, 'inset(0.5px 0px -0.5px)');
  assert.equal(large.paddingTop, '');
  const small = align(clip('padding:2px 0 0 1px;border-bottom:1px solid'), { at: 3.5 });
  assert.equal(small.$('.g').style.clipPath, '');
  assert.equal(small.$('.g').style.paddingTop, '2px', 'nothing painted reaches that edge');
  const grown = align(clip('margin-left:4px'), { at: 3.5 }).$('.g').style;
  assert.equal(grown.paddingTop, '0.5px');
  assert.equal(grown.marginTop, '-0.5px');
  assert.equal(grown.height, '30.5px');
  assert.ok(/^inset\(0\.5px /.test(grown.clipPath), grown.clipPath);
});

test('what is placed by the edges of a clip that grew keeps its place and its size', () => {
  const r = align(clip('position:relative', `<div class="a" style="${RED}position:absolute;inset:0"></div><i class="i" style="position:absolute;right:1px;bottom:2px;width:5px;height:5px"></i>`), { at: 3.5 });
  const a = r.$('.a').style, i = r.$('.i').style;
  assert.deepEqual([a.top, a.bottom, a.width, a.height], ['0.5px', '0px', '300px', '30px']);
  assert.deepEqual([i.top, i.right, i.width], ['23.5px', '1px', '5px']);
});

test('a clip that cannot grow stays on the grid of the picture with all it holds: no line between a border and what touches it', () => {
  // (both its margins collapse with those of its neighbours: less of them may move nothing)
  const between = `<p style="margin:0 0 9px">a</p>${clip('margin:4px 0;border:1px solid rgb(0,255,0)')}<p style="margin:9px 0">b</p>`;
  const r = align(between, { at: 3.5 });
  assert.equal(layers(r), 0);
  assert.equal(r.$('.g').style.clipPath, '');
  assert.ok(align(`<div style="display:flex;flex-direction:column">${between}</div>`, { at: 3.5 }).$('.g').style.clipPath, 'control: in a flex container no margin collapses');
});

test('what a tile of the scroll compositor hides is not painted by a layer', () => {
  const box = `<div class="a" style="${RED}margin-left:.5px;width:40px;height:20px"></div>`;
  assert.equal(layers(align(`<div class="g" style="overflow:hidden">${box}</div>`)), 1, 'control');
  const r = align(`<div class="g" data-hic-hide style="overflow:hidden">${box}</div>`, { held: '.g' });
  assert.equal(layers(r), 0);
  assert.ok(!r.$('.a').hasAttribute('data-hic-box'));
});

test('a visible box in a hidden stacking context is left to paint itself: the layer would be hidden too', () => {
  const box = `<div class="a" style="${RED}visibility:visible;margin-left:.5px;width:40px;height:20px"></div>`;
  assert.equal(layers(align(`<div class="g" style="opacity:.5;visibility:hidden">${box}</div>`)), 0);
  assert.equal(layers(align(`<div class="g" style="visibility:hidden">${box}</div>`)), 1, 'painted in the layer of the drawable');
  assert.equal(layers(align(box, { style: 'visibility:hidden' })), 0);
});

test('inset shadows stay on the box where a px of the layer is not one of the picture: WebKit paints none under a scale', () => {
  const html = `<div class="a" style="${RED}box-shadow:inset 0 1px 0 0 rgb(1,2,3);margin-left:.5px;width:40px;height:20px"></div>`;
  assert.ok(/box-shadow:rgb\(1, 2, 3\) 0px 2px 0px 0px inset!important/.test(align(html).css));
  assert.equal(align(html).$('.a').style.boxShadow, 'none');
  const one = align(html, { raster: 3 });
  assert.equal(layers(one), 1);
  assert.ok(!one.css.includes('inset'));
  assert.ok(/inset/.test(one.$('.a').style.boxShadow));
});

test('what the page skips is not painted, though it has a rect: a closed <details>, content-visibility: hidden', () => {
  const box = (/** @type {string} */ name) => `<div class="${name}" style="${RED}margin-left:.5px;width:40px;height:20.5px"></div>`;
  for (const [open, close] of [['<details><summary>t</summary>', '</details>'], ['<div style="content-visibility:hidden">', '</div>']]) {
    const r = align(`${open}${box('a')}${close}${box('b')}`);
    assert.deepEqual(painted(r), [onPage(r, '.b')], open);
    assert.ok(!r.$('.a').hasAttribute('data-hic-box'), open);
  }
  assert.equal(painted(align(`<details open><summary>t</summary>${box('a')}</details>${box('b')}`)).length, 2, 'control: an open one');
});

test('content-visibility: auto is drawn, in the size it has on the page: nothing is near the screen in an SVG image', () => {
  const r = align('<p style="margin:0">y</p><div class="g" style="content-visibility:auto;contain-intrinsic-size:50px 31px"><b>x</b></div>');
  const { contentVisibility, contain, height } = r.$('.g').style;
  assert.equal(contentVisibility, 'visible');
  assert.ok(contain === 'content' || (/layout/.test(contain) && /paint/.test(contain)), contain);
  assert.equal(height, `${r.live('.g').getBoundingClientRect().height}px`, 'not laid out by the page yet');
  assert.equal(align('<div class="g"><b>x</b></div>').$('.g').style.contentVisibility, '');
});

test('overflow: clip on one axis cuts nothing on the other', () => {
  const tall = `<div class="a" style="${RED}height:50.5px;margin-left:-9px;width:500px"></div>`;
  /** the insets of its clip: top, right, bottom, left; '-' where it cuts nothing @param {string} style */
  const cut = (style) => {
    const v = /^inset\((.*?)( round .*)?\)$/.exec(align(`<div class="g" style="${style};margin-left:.25px;height:20.25px">${tall}</div>`, { at: 3.25 }).$('.g').style.clipPath)?.[1].split(' ') ?? [];
    return [0, 1, 2, 3].map((i) => ((v[i] ?? v[i - 2] ?? v[0]) === '-99999px' ? '-' : 'cut')).join(' ');
  };
  assert.equal(cut('overflow-x:clip'), '- cut - cut');
  assert.equal(cut('overflow-y:clip'), 'cut - cut -');
  assert.equal(cut('overflow:clip'), 'cut cut cut cut');
});

test('the clip-path of the page is never replaced', () => {
  const css = '.g{clip-path:circle(9px at 20px 10px)}';
  assert.equal(align(clip(''), { at: 3.25, css }).$('.g').style.clipPath, '');
  assert.ok(align(clip(''), { at: 3.25 }).$('.g').style.clipPath, 'control');
});

test('a query container is no stacking context: what is in it keeps its place among the boxes around it', () => {
  const html = (/** @type {string} */ style) => `<div class="g" style="${style};margin-top:1.5px"><i style="position:absolute;z-index:2;left:0;top:0;width:60px;height:60px"></i><div class="a" style="${RED}margin-left:.5px;width:40px;height:20px"></div></div>`
    + '<div style="position:relative;z-index:1;margin-top:-6px;height:20px"></div>';
  const css = '.g{container-type:inline-size}';
  assert.equal(align(html('position:relative'), { css }).$('.g').style.isolation, '');
  assert.equal(align(html('opacity:.5;position:relative'), { css }).$('.g').style.isolation, 'isolate', 'control');
});

test('left to the box: a background that scrolls with the content, empty cells that hide, what columns cut in pieces, a reflection', () => {
  const css = '.r{-webkit-box-reflect:below 2px}.t{empty-cells:hide}.c{columns:2}.l{background-attachment:local}';
  const size = 'margin-left:.5px;width:40px;height:20.5px';
  /** @type {[string, string][]} */
  const cases = [
    ['local', `<div class="a l" style="${size};overflow:auto;background:linear-gradient(red,blue);background-attachment:local"></div>`],
    ['empty cell', `<table class="t" style="border-spacing:1.5px"><tr><td class="a" style="${RED}width:9px;height:9px"></td></tr></table>`],
    ['columns', `<div class="c" style="height:30px;column-fill:auto"><div class="a" style="${RED}height:45.5px"></div></div>`],
  ];
  if (CSS.supports('-webkit-box-reflect', 'below 2px')) cases.push(['reflection', `<div class="a r" style="${RED}${size}"></div>`]);
  for (const [name, html] of cases) assert.ok(!align(html, { css }).$('.a').hasAttribute('data-hic-box'), name);
  assert.ok(align(`<div class="a" style="${RED}${size}"></div>`, { css }).$('.a').hasAttribute('data-hic-box'), 'control');
});

test('the layer blends the backgrounds of a box and shapes its corners as the box does', () => {
  const css = '.a{background-blend-mode:screen;corner-shape:bevel}';
  const r = align('<div class="a" style="background-image:linear-gradient(red,blue);background-color:rgb(0,0,255);border-radius:4px;margin-left:.5px;width:40px;height:20px"></div>', { css });
  assert.ok(/background-blend-mode:screen!important/.test(r.css));
  if (CSS.supports('corner-shape', 'bevel')) assert.ok(/corner-top-left-shape:(bevel|superellipse\(0\))!important/.test(r.css), r.css);
});

test('the items of a flex container overlap by their order', () => {
  const css = '.b{order:-1}';
  const r = align(`<div style="display:flex;flex-direction:column"><div class="a" style="${RED}margin-top:-9px;width:40px;height:20.5px"></div><div class="b" style="${RED}width:40px;height:20.5px"></div></div>`, { css, at: 9 });
  assert.ok(!r.$('.a').hasAttribute('data-hic-box'), 'laid out and painted after the other');
  assert.ok(r.$('.b').hasAttribute('data-hic-box'));
});

const onWebKit = currentEngine().engine === 'webkit' && devicePixelRatio !== 1 ? test : test.skip;
/** Draw `html` on black, 100 x 200 css px, at the DPR; gives the px of the picture. @param {any} t @param {string} html */
async function draw(t, html) {
  inst(t);
  const D = devicePixelRatio;
  const host = document.createElement('div');
  host.innerHTML = `<canvas content="drawable" width="${100 * D}" height="${200 * D}" style="width:100px;height:200px;display:block"><div drawable style="width:100px;height:200px;background:rgb(0,0,0);position:relative">${html}</div></canvas>`;
  document.body.append(host);
  t.cleanup(() => host.remove());
  const c = /** @type {any} */ (host.querySelector('canvas')), el = /** @type {HTMLElement} */ (host.querySelector('[drawable]'));
  const ctx = c.getContext('2d', { willReadFrequently: true });
  c.onpaint = () => { ctx.reset(); ctx.drawElementImage(el, 0, 0); };
  c.requestPaint();
  await sleep(400);
  const { data, width } = ctx.getImageData(0, 0, c.width, c.height);
  return { el, red: (/** @type {number} */ x, /** @type {number} */ y) => data[(y * width + x) * 4] };
}
/** the device px an element covers on the page */
function covers(/** @type {Element} */ el, /** @type {Element} */ drawable) {
  const o = drawable.getBoundingClientRect(), e = el.getBoundingClientRect(), D = devicePixelRatio;
  const at = (/** @type {number} */ v) => Math.floor(onLayoutGrid(v) * D + 0.5);
  return { l: at(e.left - o.left), t: at(e.top - o.top), r: at(e.right - o.left), b: at(e.bottom - o.top) };
}

onWebKit('WebKit above DPR 1: boxes, borders and icons cover the device px they cover on the page', async (/** @type {any} */ t) => {
  const steps = [0, 0.1, 0.25, 0.3, 0.5, 0.7, 0.75, 0.9];
  const mark = (/** @type {string} */ kind, /** @type {number} */ s) => ({
    box: `<div class="m" style="${RED}margin:0 0 3.3px ${5 + s}px;width:${20 + s}px;height:${4 + s}px"></div>`,
    border: `<div class="m" style="border:2px solid rgb(255,0,0);background:rgb(255,0,0);margin:0 0 3.3px ${5 + s}px;width:${20 + s}px;height:${4 + s}px"></div>`,
    icon: `<svg class="m" width="20" height="5" style="display:block;margin:0 0 3.3px ${5 + s}px"><path fill="rgb(255,0,0)" d="M0 0h20v5H0z"/></svg>`,
  })[kind];
  for (const kind of ['box', 'border', 'icon']) {
    const { el, red } = await draw(t, steps.map((s) => mark(kind, s)).join(''));
    for (const m of el.querySelectorAll('.m')) {
      const c = covers(m, el), D = devicePixelRatio;
      if (kind === 'icon') { c.r = c.l + 20 * D; c.b = c.t + 5 * D; }
      const x = c.l + 8, y = (c.t + c.b) >> 1;
      const name = `${kind} ${m.getAttribute('style')}`;
      assert.deepEqual([red(c.l - 1, y), red(c.l, y), red(c.r - 1, y), red(c.r, y)].map((v) => v > 127), [false, true, true, false], `${name}: left and right`);
      assert.deepEqual([red(x, c.t - 1), red(x, c.t), red(x, c.b - 1), red(x, c.b)].map((v) => v > 127), [false, true, true, false], `${name}: top and bottom`);
    }
  }
});

onWebKit('WebKit above DPR 1: what fills a clip ends where the clip ends on the page, on every side', async (/** @type {any} */ t) => {
  const steps = [0, 0.1, 0.25, 0.3, 0.5, 0.7, 0.75, 0.9];
  for (const border of ['', 'border:1px solid rgb(0,0,255);']) {
    const { el, red } = await draw(t, steps.map((s) => `<div class="m" style="overflow:hidden;background:rgb(0,255,0);${border}margin:0 0 3.3px ${5 + s}px;width:${20 + s}px;height:${9 + s}px"><div style="${RED}margin:-9px;height:50px"></div></div>`).join(''));
    for (const m of el.querySelectorAll('.m')) {
      const c = covers(m, el), w = border ? devicePixelRatio : 0, y = (c.t + c.b) >> 1, x = (c.l + c.r) >> 1;
      const name = m.getAttribute('style') ?? '';
      assert.deepEqual([red(c.l + w - 1, y), red(c.l + w, y), red(c.r - w - 1, y), red(c.r - w, y)].map((v) => v > 127), [false, true, true, false], `${name}: left and right`);
      assert.deepEqual([red(x, c.t + w - 1), red(x, c.t + w), red(x, c.b - w - 1), red(x, c.b - w)].map((v) => v > 127), [false, true, true, false], `${name}: top and bottom`);
    }
  }
});

onWebKit('WebKit above DPR 1: a border of one device px is one device px thick', async (/** @type {any} */ t) => {
  const D = devicePixelRatio;
  const { el, red } = await draw(t, `<div class="m" style="border:${1 / D}px solid rgb(255,0,0);margin:4.3px 0 0 5px;width:30px;height:20px"></div>`);
  const c = covers(/** @type {Element} */ (el.querySelector('.m')), el);
  assert.deepEqual([c.t - 1, c.t, c.t + 1].map((y) => red(c.l + 20, y) > 127), [false, true, false]);
});

onWebKit('WebKit above DPR 1: nothing of a closed <details> is drawn, and overflow-x: clip cuts nothing below', async (/** @type {any} */ t) => {
  const D = devicePixelRatio;
  const { red } = await draw(t, `<details style="height:20.5px;overflow:visible"><summary style="color:rgb(0,0,0);font-size:9px;height:20px">t</summary><div style="border:1px solid rgb(255,0,0);${RED}height:20.5px"></div></details>
    <div style="position:absolute;left:5.5px;top:80.25px;width:40px;height:20.25px;overflow-x:clip"><div style="${RED}height:60px;width:90px"></div></div>`);
  for (let y = 10; y < 75; y++) assert.ok(red(60 * D, y * D) < 9, `closed: css px ${y}`);
  assert.ok(red(20 * D, 120 * D) > 127, 'below the box that clips sideways');
  assert.ok(red(60 * D, 90 * D) < 9, 'and beside it');
});
