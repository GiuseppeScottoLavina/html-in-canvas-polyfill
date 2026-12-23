// The WebKit paths of the live layer's stylesheets (geometry in ::slotted() rules of the layer's own shadow root, one adopted sheet per canvas that comes), run in Chrome:
// every platform feature they use exists here, only the engine switch is WebKit's. The user agent is replaced before the modules load, and each test file has its own page.
import { test, assert } from '/test/unit/lib/t.js';

const chrome = navigator.userAgent;
Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15' });
Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: undefined });
const { currentEngine } = await import('/src/util/engine.js');
const { BUS } = await import('/src/contracts/events.js');
const { page, rect, setup } = await import('./lib.mjs');
const { installSelectorBridge } = await import('/src/live/selector-bridge.js');

const at = (/** @type {any} */ r, /** @type {Element} */ el, /** @type {DOMMatrix} */ m) => {
  r.layer.setHitTestOrder([...new Set([...(r.order ?? []), el])]);
  r.order = [...new Set([...(r.order ?? []), el])];
  r.layer.applyGeometry(el, { transform: m, clip: null }, null);
};
const near = (/** @type {number} */ a, /** @type {number} */ b, /** @type {string} */ what) => assert.ok(Math.abs(a - b) < 0.5, `${what}: ${a} is not ${b}`);
const tick = () => new Promise((ok) => setTimeout(ok, 30));
const move = (/** @type {number} */ x, /** @type {number} */ y, k = 2) => new DOMMatrix([k, 0, 0, k, x, y]);

test('the engine switch is on, and the geometry of a child is written in no sheet of the document', async (t) => {
  assert.equal(currentEngine().engine, 'webkit', chrome);
  const { managed } = setup({ t });
  const { root, canvas } = page('<div id="d" style="width:40px;height:20px">x</div>');
  const r = managed(canvas), d = /** @type {HTMLElement} */ (root.querySelector('#d'));
  const rules = () => document.adoptedStyleSheets.flatMap((s) => [...s.cssRules]).map((c) => c.cssText).filter((c) => /^\[data-hic-hit/.test(c));
  const before = rules().length;
  at(r, d, move(100, 50));
  const c = canvas.getBoundingClientRect(), b = rect(d);
  near(b.x - c.x, 100, 'x'); near(b.y - c.y, 50, 'y'); near(b.width, 80, 'width');
  assert.equal(rules().length, before);
  assert.equal(r.layer.element.shadowRoot, null, 'the root is closed');
});

test('a rule that changes is replaced, not written in (WebKit draws a slotted element with the old value of a rule written in place); the same geometry writes nothing', (t) => {
  const { managed } = setup({ t });
  const { root, canvas } = page('<div id="d" style="width:40px;height:20px">x</div>');
  const r = managed(canvas), d = /** @type {HTMLElement} */ (root.querySelector('#d'));
  const S = CSSStyleSheet.prototype, D = CSSStyleDeclaration.prototype, { insertRule } = S, { setProperty } = D;
  let inserted = 0, written = 0;
  S.insertRule = function (/** @type {any[]} */ ...a) { inserted++; return insertRule.apply(this, a); };
  D.setProperty = function (/** @type {any[]} */ ...a) { if (this.parentRule) written++; return setProperty.apply(this, a); };
  t.cleanup(() => { S.insertRule = insertRule; D.setProperty = setProperty; });
  const c = canvas.getBoundingClientRect();
  for (const x of [10, 50, 90]) {
    at(r, d, move(x, 5));
    near(rect(d).x - c.x, x, 'x');
    const n = inserted;
    at(r, d, move(x, 5));
    assert.equal(inserted, n, 'the same geometry');
  }
  assert.ok(inserted >= 3);
  assert.equal(written, 0);
});

test("the page's own !important does not win over the geometry", (t) => {
  const { managed } = setup({ t });
  const { root, canvas } = page('<style>#d{transform:none !important}</style><div id="d" style="width:40px;height:20px">x</div>');
  const r = managed(canvas), d = /** @type {HTMLElement} */ (root.querySelector('#d'));
  at(r, d, move(60, 30));
  near(rect(d).width, 80, 'width');
});

test('a child with a slot attribute has a box, whether it is there at the mount, comes later or gets the attribute later', async (t) => {
  const { managed } = setup({ t });
  const { root, canvas } = page('<div id="d" slot="x" style="width:40px;height:20px">x</div><div id="e" style="width:40px;height:20px">x</div>');
  const r = managed(canvas), d = /** @type {HTMLElement} */ (root.querySelector('#d')), e = /** @type {HTMLElement} */ (root.querySelector('#e'));
  near(rect(d).width, 40, 'at the mount');
  at(r, d, move(60, 30));
  near(rect(d).width, 80, 'with geometry');
  const late = document.createElement('div');
  late.slot = 'y';
  late.style.cssText = 'width:30px;height:20px';
  canvas.append(late);
  await tick();
  near(rect(late).width, 30, 'later');
  e.slot = 'z';
  await tick();
  near(rect(e).width, 40, 'the attribute later');
});

test('a drawable that moves from a child of the layer to a deeper place, and back, keeps its geometry', async (t) => {
  const { managed } = setup({ t });
  const { root, canvas } = page('<div id="d" drawable style="width:40px;height:20px">x</div><div id="box" style="width:200px;height:100px"></div>');
  const r = managed(canvas), d = /** @type {HTMLElement} */ (root.querySelector('#d')), box = /** @type {HTMLElement} */ (root.querySelector('#box'));
  at(r, d, move(100, 50));
  const c = canvas.getBoundingClientRect();
  for (const parent of [box, canvas, box]) {
    parent.append(d);
    await tick();
    assert.ok(r.layer.drawableElements().includes(d));
    near(rect(d).x - c.x, 100, `x in ${parent.localName}`); near(rect(d).width, 80, `width in ${parent.localName}`);
  }
});

test('a modal child keeps its own place, and takes the geometry again when it closes', (t) => {
  const { managed } = setup({ t });
  const { root, canvas } = page('<dialog id="d" style="width:40px;height:20px;padding:0;border:0">x</dialog>');
  const r = managed(canvas), d = /** @type {HTMLDialogElement} */ (root.querySelector('#d'));
  d.show();
  at(r, d, move(100, 50));
  near(rect(d).width, 80, 'open in the canvas');
  d.close(); d.showModal();
  near(rect(d).width, 40, 'modal');
  d.close(); d.show();
  near(rect(d).width, 80, 'in the canvas again');
});

test('canvases that come and go leave no sheet behind, the sheets of the page keep their place, and the DOM comes back', (t) => {
  const { managed } = setup({ t });
  const own = [new CSSStyleSheet(), new CSSStyleSheet()];
  const before = [...document.adoptedStyleSheets];
  document.adoptedStyleSheets.push(own[0]);
  t.cleanup(() => { document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => !own.includes(s)); });
  const keep = managed(page('<p>a</p>').canvas);
  document.adoptedStyleSheets.push(own[1]);
  const steady = document.adoptedStyleSheets.length;
  for (let i = 0; i < 20; i++) {
    const { root, canvas } = page('<div id="d">x</div>');
    const html = root.innerHTML;
    const r = managed(canvas);
    assert.equal(getComputedStyle(canvas).isolation, 'isolate', 'the anchor rule of the canvas');
    at(r, /** @type {Element} */ (root.querySelector('#d')), move(10, 10));
    r.layer.unmount();
    assert.equal(root.innerHTML, html);
    assert.equal(document.adoptedStyleSheets.length, steady);
  }
  assert.ok(document.adoptedStyleSheets.indexOf(own[0]) < document.adoptedStyleSheets.indexOf(own[1]));
  keep.layer.unmount();
  assert.deepEqual([...document.adoptedStyleSheets], [...before, ...own]);
});

test('the mirrored rules: a canvas that comes adds a sheet and rewrites none, one that goes leaves one sheet with the rules of the others, the last one none', async (t) => {
  const s = setup({ t });
  const style = document.createElement('style');
  style.textContent = 'canvas .m{color:rgb(1,2,3)} canvas.k .m{color:rgb(4,5,6)}';
  document.head.append(style);
  t.cleanup(() => style.remove());
  t.cleanup(installSelectorBridge(s.env, s.ledger));
  const base = document.adoptedStyleSheets.length;
  const { replaceSync } = CSSStyleSheet.prototype;
  /** @type {CSSStyleSheet[]} */
  const rewritten = [];
  CSSStyleSheet.prototype.replaceSync = function (text) { if (document.adoptedStyleSheets.includes(this)) rewritten.push(this); return replaceSync.call(this, text); };
  t.cleanup(() => { CSSStyleSheet.prototype.replaceSync = replaceSync; });
  const canvases = [];
  const color = (/** @type {number} */ i) => getComputedStyle(/** @type {Element} */ (canvases[i].root.querySelector('.m'))).color;
  const mirrors = () => document.adoptedStyleSheets.filter((sheet) => [...sheet.cssRules].some((r) => /\.m\b/.test(r.cssText)));
  for (let i = 0; i < 3; i++) {
    const p = page('<p class="m">x</p>');
    if (i === 1) p.canvas.className = 'k';
    canvases.push({ ...p, r: s.managed(p.canvas) });
    s.bus.emit(BUS.CANVAS_MOUNTED, { record: canvases[i].r });
    await tick();
  }
  assert.deepEqual([color(0), color(1), color(2)], ['rgb(1, 2, 3)', 'rgb(4, 5, 6)', 'rgb(1, 2, 3)']);
  assert.equal(mirrors().length, 3);
  assert.equal(rewritten.length, 0, 'no sheet in use was written again');
  const go = async (/** @type {number} */ i) => {
    s.bus.emit(BUS.CANVAS_UNMOUNTING, { record: canvases[i].r });
    canvases[i].r.layer.unmount();
    s.records.splice(s.records.indexOf(canvases[i].r), 1);
    await tick();
  };
  await go(0);
  assert.deepEqual([color(1), color(2)], ['rgb(4, 5, 6)', 'rgb(1, 2, 3)']);
  assert.equal(mirrors().length, 1);
  await go(1);
  await go(2);
  assert.equal(document.adoptedStyleSheets.length, base);
});
