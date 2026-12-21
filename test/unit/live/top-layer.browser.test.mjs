// Children of the live layer in the top layer (WPT top-layer-direct-child, top-layer-canvas-transform; Chromium 7c6fca4218 and 621bec1446) and clip paths outside every
// drawable canvas (WPT privacy/svg/svg-clip-path-outside-subtree-ignored).
import { test, assert, microtasks, frames, sleep } from '/test/unit/lib/t.js';
import { setup, page, contentRect } from '/test/unit/live/lib.mjs';
import { flushGeometryWrites } from '/src/live/geometry-apply.js';
import { transitionsOverlay } from '/src/live/top-layer-exit.js';
import { MARK } from '/src/contracts/events.js';

const CANVAS = 'display:block;width:300px;height:200px;margin:20px 0 0 30px';

test('a direct child in the top layer keeps its own position and takes pointer input; closed, it is placed in the layer again (control)', async (t) => {
  const { managed } = setup({ t });
  const { canvas } = page('<dialog id="d" style="margin:0;border:0;padding:0;width:50px;height:40px;inset:auto auto auto auto;left:120px;top:90px">x</dialog><div id="p" popover="manual" style="display:block;position:fixed;margin:0;border:0;padding:0;width:20px;height:20px;left:5px;top:5px"></div>', CANVAS);
  managed(canvas);
  const d = /** @type {HTMLDialogElement} */ (canvas.querySelector('#d'));
  const p = /** @type {HTMLElement} */ (canvas.querySelector('#p'));
  t.cleanup(() => { if (d.open) d.close(); if (p.matches(':popover-open')) p.hidePopover(); });
  assert.equal(getComputedStyle(p).position, 'static', 'control: a direct child is placed in the layer');
  d.showModal();
  assert.equal(getComputedStyle(d).position, 'fixed', 'a modal dialog keeps the fixed position of the top layer');
  assert.equal(d.getBoundingClientRect().left, 120);
  assert.equal(getComputedStyle(d).pointerEvents, 'auto', 'and takes pointer input (the layer has none)');
  assert.equal(document.elementFromPoint(130, 100), d);
  d.close();
  p.showPopover();
  assert.equal(getComputedStyle(p).position, 'fixed', 'an open popover keeps its own position');
  p.hidePopover();
  assert.equal(getComputedStyle(p).position, 'static', 'closed without a transition: placed in the layer at once');
});

test('a drawable in the top layer, or inside an element there, keeps no canvas transform; it comes back when it leaves, with the geometry given meanwhile', async (t) => {
  const { managed } = setup({ t });
  const { canvas } = page('<div><div id="p" drawable popover="manual" style="display:block;position:fixed;left:200px;top:150px;width:30px;height:30px;margin:0;border:0;padding:0"></div></div>', CANVAS);
  const r = managed(canvas);
  const p = /** @type {HTMLElement} */ (canvas.querySelector('#p'));
  t.cleanup(() => { if (p.matches(':popover-open')) p.hidePopover(); });
  const o = contentRect(canvas);
  const apply = (x, y) => { r.layer.setHitTestOrder([p]); r.layer.applyGeometry(p, { transform: new DOMMatrix().translate(x, y), clip: null }, null); flushGeometryWrites(); };
  apply(10, 20);
  assert.deepEqual([p.getBoundingClientRect().left, p.getBoundingClientRect().top], [o.x + 10, o.y + 20], 'control: closed, the canvas transform places it');
  p.showPopover();
  assert.deepEqual([p.getBoundingClientRect().left, p.getBoundingClientRect().top], [200, 150], 'open: its top-layer place');
  assert.equal(document.elementFromPoint(210, 160), p, 'and it is hit there');
  apply(40, 50);
  assert.equal(p.getBoundingClientRect().left, 200, 'geometry given while open does not move it');
  p.hidePopover();
  assert.deepEqual([p.getBoundingClientRect().left, p.getBoundingClientRect().top], [o.x + 40, o.y + 50], 'closed: the geometry given meanwhile');
});

test('a direct child that leaves the top layer through an `overlay` transition keeps its position until the transition ends; control: transitionsOverlay reads the lists', async (t) => {
  const { managed } = setup({ t });
  const { canvas } = page('<div id="p" popover="manual" style="transition:overlay 0.15s allow-discrete, display 0.15s allow-discrete"></div>', CANVAS);
  managed(canvas);
  const p = /** @type {HTMLElement} */ (canvas.querySelector('#p'));
  t.cleanup(() => { if (p.matches(':popover-open')) p.hidePopover(); });
  p.showPopover();
  p.hidePopover();
  assert.equal(getComputedStyle(p).overlay, 'auto', 'still in the top layer');
  assert.equal(getComputedStyle(p).position, 'fixed', 'its own position, not the static one of the layer');
  assert.ok(p.hasAttribute(MARK.TOP_LAYER_ATTR));
  await sleep(300);
  await frames(2);
  assert.equal(p.hasAttribute(MARK.TOP_LAYER_ATTR), false, 'the mark goes when the transition ends');
  assert.equal(getComputedStyle(p).position, 'static');
  const cs = (/** @type {Record<string, string>} */ o) => /** @type {any} */ ({ ...o, getPropertyValue: (/** @type {string} */ n) => o[n] ?? '' });
  const base = { overlay: 'none', 'transition-behavior': 'allow-discrete', transitionDuration: '0.2s', transitionDelay: '0s' };
  assert.equal(transitionsOverlay(cs({ ...base, transitionProperty: 'all' })), true);
  assert.equal(transitionsOverlay(cs({ ...base, transitionProperty: 'opacity, overlay', transitionDuration: '0.2s, 0s' })), false, 'a zero duration for overlay');
  assert.equal(transitionsOverlay(cs({ ...base, transitionProperty: 'overlay', 'transition-behavior': 'normal' })), false, 'without allow-discrete a discrete property does not transition');
  assert.equal(transitionsOverlay(cs({ ...base, overlay: '', transitionProperty: 'overlay' })), false, 'an engine without overlay');
});

test('an element of the layer whose clip path lies outside every drawable canvas is not clipped in the page; moved into the canvas, the clip path applies (control)', async (t) => {
  const { managed } = setup({ t });
  const outside = '<svg id="defs" width="0" height="0" style="position:absolute"><clipPath id="tl-clip" clipPathUnits="userSpaceOnUse"><rect width="10" height="10"/></clipPath></svg>';
  const { canvas } = page('<svg id="s" width="100" height="100" style="display:block;pointer-events:auto"><rect id="r" width="100" height="100" clip-path="url(#tl-clip)"/></svg>', CANVAS, outside);
  // pointer-events: Chrome's checkEnclosure() answers false for an element hit testing skips, as one of the layer is until it is drawn. The facade answers parentNode with the canvas for its children: a canvas without content=drawable would not count as one
  canvas.setAttribute('content', 'drawable');
  const r = managed(canvas);
  const rect = /** @type {SVGRectElement} */ (canvas.querySelector('#r'));
  const svg = /** @type {SVGSVGElement} */ (canvas.querySelector('#s'));
  const box = svg.createSVGRect();
  box.width = 20; box.height = 20;
  assert.ok(rect.hasAttribute(MARK.NO_CLIP_ATTR));
  assert.equal(getComputedStyle(rect).clipPath, 'none');
  assert.equal(svg.checkEnclosure(rect, box), false, 'its visual rect is the whole rect');
  r.layer.element.prepend(/** @type {Element} */ (document.getElementById('defs')));
  await microtasks();
  assert.equal(rect.hasAttribute(MARK.NO_CLIP_ATTR), false);
  assert.equal(svg.checkEnclosure(rect, box), true, 'control: inside the canvas the clip path clips');
});
