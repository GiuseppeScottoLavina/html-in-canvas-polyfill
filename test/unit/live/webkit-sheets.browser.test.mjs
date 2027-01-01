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
const { MAX_GONE } = await import('/src/live/layer-style.js');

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

/** Counts the writes that make WebKit restyle the whole document: a list assigned to the document, a sheet in use written again, a rule inserted into or deleted from one. */
function countWrites(/** @type {any} */ t) {
  const S = CSSStyleSheet.prototype, own = { replaceSync: S.replaceSync, insertRule: S.insertRule, deleteRule: S.deleteRule };
  const list = /** @type {PropertyDescriptor} */ (Object.getOwnPropertyDescriptor(Document.prototype, 'adoptedStyleSheets'));
  const seen = { writes: 0 };
  for (const name of /** @type {const} */ (['replaceSync', 'insertRule', 'deleteRule'])) {
    S[name] = /** @type {any} */ (function (/** @type {any} */ ...a) { if (document.adoptedStyleSheets.includes(this)) seen.writes++; return /** @type {any} */ (own[name]).apply(this, a); });
  }
  Object.defineProperty(document, 'adoptedStyleSheets', { configurable: true, get: () => list.get?.call(document), set(v) { seen.writes++; list.set?.call(document, v); } });
  t.cleanup(() => { Object.assign(S, own); delete (/** @type {any} */ (document).adoptedStyleSheets); });
  return seen;
}

test('canvases that go write in no sheet of the document; what they leave is bounded, the sheets of the page keep their place, and the uninstall takes everything', (t) => {
  const { env, managed } = setup({ t });
  const own = [new CSSStyleSheet(), new CSSStyleSheet()];
  const before = [...document.adoptedStyleSheets];
  document.adoptedStyleSheets.push(own[0]);
  t.cleanup(() => { document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => !own.includes(s)); });
  const keep = managed(page('<p>a</p>').canvas);
  document.adoptedStyleSheets.push(own[1]);
  const steady = document.adoptedStyleSheets.length;
  const seen = countWrites(t);
  let most = 0, whole = 0;
  for (let i = 0; i < 2 * MAX_GONE + 10; i++) {
    const { root, canvas } = page('<div id="d">x</div>');
    const html = root.innerHTML;
    seen.writes = 0;
    const r = managed(canvas);
    whole += seen.writes;
    assert.equal(getComputedStyle(canvas).isolation, 'isolate', 'the anchor rule of the canvas');
    at(r, /** @type {Element} */ (root.querySelector('#d')), move(10, 10));
    seen.writes = 0;
    r.layer.unmount();
    assert.equal(seen.writes, 0, `canvas ${i} went`);
    assert.equal(getComputedStyle(canvas).isolation, 'auto', 'its rule matches nothing');
    assert.equal(root.innerHTML, html);
    most = Math.max(most, document.adoptedStyleSheets.length - steady);
  }
  assert.equal(most, MAX_GONE);
  assert.equal(whole, 2, 'one whole write each time MAX_GONE are waiting');
  assert.ok(document.adoptedStyleSheets.indexOf(own[0]) < document.adoptedStyleSheets.indexOf(own[1]));
  seen.writes = 0;
  keep.layer.unmount();
  assert.equal(seen.writes, 0, 'the last one');
  env.roots.dispose();
  assert.deepEqual([...document.adoptedStyleSheets], [...before, ...own]);
});

test('a canvas that is unmounted and mounted again finds its anchor rule', (t) => {
  const { managed } = setup({ t });
  const { canvas } = page('<p>a</p>');
  const r = managed(canvas), sheets = document.adoptedStyleSheets.length;
  const seen = countWrites(t);
  for (let i = 0; i < 3; i++) {
    r.layer.unmount();
    r.layer.mount();
    assert.equal(getComputedStyle(canvas).isolation, 'isolate');
  }
  assert.equal(document.adoptedStyleSheets.length, sheets);
  assert.equal(seen.writes, 0);
});

test('the mirrored rules: a canvas that comes adds a sheet, one that goes writes nothing, those that are gone leave with the next whole write', async (t) => {
  const s = setup({ t });
  const style = document.createElement('style');
  style.textContent = 'canvas .m{color:rgb(1,2,3)} canvas.k .m{color:rgb(4,5,6)}';
  document.head.append(style);
  t.cleanup(() => style.remove());
  const off = installSelectorBridge(s.env, s.ledger);
  t.cleanup(off);
  const seen = countWrites(t);
  const canvases = /** @type {any[]} */ ([]);
  const color = (/** @type {number} */ i) => getComputedStyle(/** @type {Element} */ (canvases[i].root.querySelector('.m'))).color;
  const mirrors = () => document.adoptedStyleSheets.filter((sheet) => [...sheet.cssRules].some((r) => /\.m\b/.test(r.cssText)));
  const ids = () => new Set(mirrors().flatMap((sheet) => [...sheet.cssRules]).flatMap((r) => r.cssText.match(/data-hic-layer="(\d+)"/)?.[1] ?? []));
  const come = async (/** @type {string} */ name) => {
    const p = page('<p class="m">x</p>');
    p.canvas.className = name;
    const r = s.managed(p.canvas);
    canvases.push({ ...p, r });
    s.bus.emit(BUS.CANVAS_MOUNTED, { record: r });
    await tick();
  };
  const go = async (/** @type {number} */ i) => {
    s.bus.emit(BUS.CANVAS_UNMOUNTING, { record: canvases[i].r });
    canvases[i].r.layer.unmount();
    s.records.splice(s.records.indexOf(canvases[i].r), 1);
    await tick();
  };
  await come('');
  assert.equal(seen.writes, 1, 'the sheets of the document, with the first canvas');
  seen.writes = 0;
  for (const name of ['k', '']) await come(name);
  assert.deepEqual([color(0), color(1), color(2)], ['rgb(1, 2, 3)', 'rgb(4, 5, 6)', 'rgb(1, 2, 3)']);
  assert.equal(mirrors().length, 3);
  await go(0);
  assert.deepEqual([color(1), color(2)], ['rgb(4, 5, 6)', 'rgb(1, 2, 3)']);
  await come('k');
  assert.deepEqual([color(1), color(2), color(3)], ['rgb(4, 5, 6)', 'rgb(1, 2, 3)', 'rgb(4, 5, 6)']);
  assert.equal(mirrors().length, 4);
  assert.equal(seen.writes, 0, 'no sheet in use was written again, none was taken out');
  canvases[2].canvas.className = 'k';
  await tick();
  assert.deepEqual([color(1), color(2), color(3)], ['rgb(4, 5, 6)', 'rgb(4, 5, 6)', 'rgb(4, 5, 6)'], 'a class that changes');
  assert.equal(mirrors().length, 1);
  assert.deepEqual(ids(), new Set([1, 2, 3].map((i) => String(canvases[i].r.id))), 'the rules of the canvas that is gone went with that write');
  for (const i of [1, 2, 3]) await go(i);
  off();
  s.env.roots.dispose();
  assert.equal(mirrors().length, 0);
});

test('the mirrored rules of canvases that are gone do not pile up', async (t) => {
  const s = setup({ t });
  const style = document.createElement('style');
  style.textContent = Array.from({ length: 300 }, (_, i) => `canvas .m${i}{color:rgb(1,2,${i % 255})}`).join('');
  document.head.append(style);
  t.cleanup(() => style.remove());
  t.cleanup(installSelectorBridge(s.env, s.ledger));
  let most = 0, last = 0, whole = 0;
  for (let i = 0; i < 24; i++) {
    const { canvas } = page('<p class="m7">x</p>');
    const r = s.managed(canvas);
    s.bus.emit(BUS.CANVAS_MOUNTED, { record: r });
    await tick();
    assert.equal(getComputedStyle(/** @type {Element} */ (canvas.querySelector('.m7'))).color, 'rgb(1, 2, 7)');
    const rules = document.adoptedStyleSheets.flatMap((sheet) => [...sheet.cssRules]).filter((x) => /\.m\d/.test(x.cssText)).length;
    if (rules < last) whole++;
    most = Math.max(most, rules);
    last = rules;
    s.bus.emit(BUS.CANVAS_UNMOUNTING, { record: r });
    r.layer.unmount();
    s.records.splice(s.records.indexOf(r), 1);
    await tick();
  }
  assert.ok(whole >= 2 && most >= 600 && most < 300 * 12, `${whole} whole writes, at most ${most} rules for the 300 of one canvas`);
});

for (const [what, back] of /** @type {const} */ ([['the same canvas mounted again', true], ['a new canvas', false]])) {
  test(`the page assigns a list of its own while no canvas is mounted: ${what} has its layer, its anchor and its mirrored rules`, async (t) => {
    const s = setup({ t });
    const style = document.createElement('style');
    style.textContent = 'canvas .m{color:rgb(1,2,3)}';
    document.head.append(style);
    t.cleanup(() => style.remove());
    t.cleanup(installSelectorBridge(s.env, s.ledger));
    const first = page('<p class="m" drawable>x</p>');
    const r = s.managed(first.canvas);
    s.bus.emit(BUS.CANVAS_MOUNTED, { record: r });
    await tick();
    s.bus.emit(BUS.CANVAS_UNMOUNTING, { record: r });
    r.layer.unmount();
    await tick();
    const theme = new CSSStyleSheet();
    document.adoptedStyleSheets = [theme];
    const next = back ? first : page('<p class="m" drawable>x</p>');
    const n = back ? r : s.managed(next.canvas);
    if (back) r.layer.mount();
    s.bus.emit(BUS.CANVAS_MOUNTED, { record: n });
    await tick();
    assert.equal(getComputedStyle(/** @type {Element} */ (next.root.querySelector('.m'))).isolation, 'isolate', 'the rules of the layer');
    assert.equal(getComputedStyle(next.canvas).isolation, 'isolate', 'the anchor');
    assert.equal(getComputedStyle(/** @type {Element} */ (next.root.querySelector('.m'))).color, 'rgb(1, 2, 3)', 'the mirrored rules');
    const list = [...document.adoptedStyleSheets];
    assert.equal(list[0], theme);
    assert.equal(new Set(list).size, list.length, 'no sheet twice');
  });
}
