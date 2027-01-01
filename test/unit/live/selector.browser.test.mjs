import { test, assert, fixture, frames, microtasks } from '/test/unit/lib/t.js';
import { setup, page } from '/test/unit/live/lib.mjs';
import { BUS } from '/src/contracts/events.js';
import { installSelectorBridge, buildMirroredCss } from '/src/live/selector-bridge.js';

const KIDS = '<p class="x" id="p">hello</p><p class="y" id="q">there</p>';

function scene() {
  return page(KIDS, 'display:block;width:100px;height:50px', '<div class="stack" id="stack">', '</div>');
}

test('before install nothing is found; after install canvas-ancestor selectors reach relocated children', async (t) => {
  const s = setup({ t });
  const { canvas, root } = scene();
  s.managed(canvas);
  assert.equal(document.querySelector('canvas .x'), null, 'baseline: the browser cannot see through the layer');
  const off = installSelectorBridge(s.env, s.ledger);
  t.cleanup(off);
  const p = canvas.querySelector('#p');
  assert.equal(document.querySelector('canvas .x'), p);
  assert.equal(document.querySelector('.stack canvas > .x'), p);
  assert.equal(root.querySelector('canvas.c-none .x'), null);
  assert.equal(document.querySelectorAll('canvas p').length, 2);
  assert.equal(root.querySelectorAll('canvas p').item(1).id, 'q');
  assert.equal(document.querySelectorAll('.x').length, 1, 'selectors without a canvas ancestor are untouched');
  assert.ok(document.querySelectorAll('.x') instanceof NodeList, 'native NodeList when nothing was added');
  assert.equal(document.querySelector('.stack').querySelector('canvas .x'), p, 'element scoped query');
  assert.equal(p.matches('canvas .x'), true);
  assert.equal(p.matches('canvas .y'), false);
  assert.equal(p.matches('.x'), true);
  assert.equal(p.closest('canvas'), canvas);
  assert.equal(p.closest('.stack'), document.getElementById('stack'));
  assert.equal(p.closest('canvas.chart'), null, 'canvas without that class does not match');
  assert.equal(p.closest('.stack canvas'), canvas, 'compound selector whose subject is the canvas');
  assert.equal(document.querySelector('canvas'), canvas, 'queries for the canvas itself never return the layer');
  assert.equal(document.querySelectorAll('canvas').length, 1);
});

test('results are deduplicated and in document order when native and rewritten matches mix', async (t) => {
  const s = setup({ t });
  const { canvas, root } = scene();
  s.managed(canvas);
  root.insertAdjacentHTML('afterbegin', '<section><p class="x" id="first"></p></section>');
  root.insertAdjacentHTML('beforeend', '<section><p class="x" id="last"></p></section>');
  const off = installSelectorBridge(s.env, s.ledger);
  t.cleanup(off);
  const ids = [...document.querySelectorAll('.x, canvas p')].map((e) => e.id);
  assert.deepEqual(ids, ['first', 'p', 'q', 'last']);
  assert.equal(new Set(ids).size, ids.length, 'no duplicates');
  assert.equal(document.querySelector('canvas p, #last')?.id, 'p', 'first in document order wins');
});

test('the css mirror styles relocated children like the canvas ancestors would, with the original specificity', async (t) => {
  const s = setup({ t });
  const { canvas } = scene();
  canvas.className = 'chart';
  const style = document.createElement('style');
  style.textContent = `
    .x { color: rgb(9, 9, 9); }
    canvas.chart .x { color: rgb(1, 2, 3); }
    canvas.chart .y { color: rgb(4, 5, 6); }
    .chart.b .y { color: rgb(7, 7, 7); }
    @media (min-width: 1px) { canvas .y { background-color: rgb(10, 20, 30); } }
    @media print { canvas .y { background-color: rgb(1, 1, 1); } }
    canvas.other .x { color: rgb(200, 0, 0); }
    canvas .y { outline-color: rgb(200, 0, 0); }
    body .y { outline-color: rgb(1, 1, 1); }
    .y.y { outline-color: rgb(0, 128, 0); }`;
  document.head.append(style);
  t.cleanup(() => style.remove());
  const r = s.managed(canvas);
  const off = installSelectorBridge(s.env, s.ledger);
  t.cleanup(off);
  s.bus.emit('canvas:mounted', { record: r });
  await microtasks();
  const p = canvas.querySelector('#p');
  const q = canvas.querySelector('#q');
  assert.equal(getComputedStyle(p).color, 'rgb(1, 2, 3)', 'mirrored rule beats the plain .x rule by specificity');
  assert.equal(getComputedStyle(q).color, 'rgb(4, 5, 6)');
  assert.equal(getComputedStyle(q).backgroundColor, 'rgb(10, 20, 30)', 'media wrapper kept');
  assert.equal(getComputedStyle(q).outlineColor, 'rgb(0, 128, 0)', '`canvas .y` (0,1,1) loses to `.y.y` (0,2,0), as it does without the polyfill');
  const css = buildMirroredCss([style.sheet], canvas, 'hic-layer[data-hic-layer="9"]');
  assert.ok(/@media print\s*\{:where\(hic-layer\[data-hic-layer="9"\]\):not\(hic-pad\) \.y/.test(css), `media rules keep their wrapper: ${css}`);
});

test('mirrored rules follow canvas attribute changes and stylesheet damage', async (t) => {
  const s = setup({ t });
  const { canvas } = scene();
  canvas.className = 'chart';
  const style = document.createElement('style');
  style.textContent = 'canvas.chart .x { color: rgb(1, 2, 3); } canvas.other .x { color: rgb(200, 0, 0); }';
  document.head.append(style);
  t.cleanup(() => style.remove());
  const r = s.managed(canvas);
  const off = installSelectorBridge(s.env, s.ledger);
  t.cleanup(off);
  s.bus.emit('canvas:mounted', { record: r });
  await microtasks();
  const p = canvas.querySelector('#p');
  assert.equal(getComputedStyle(p).color, 'rgb(1, 2, 3)');
  canvas.className = 'other';
  await microtasks();
  await microtasks();
  assert.equal(getComputedStyle(p).color, 'rgb(200, 0, 0)');
  style.textContent += ' canvas.other .x { color: rgb(0, 100, 0); }';
  s.bus.emit('damage', { cause: 'stylesheet' });
  await microtasks();
  assert.equal(getComputedStyle(p).color, 'rgb(0, 100, 0)');
  r.layer.unmount();
  s.bus.emit('canvas:unmounting', { record: r });
  await microtasks();
  await microtasks();
  off();
  s.env.roots.dispose();
  assert.equal(document.adoptedStyleSheets.length, 0, 'no sheet is left after the uninstall');
});

/** Counts the writes of the mirrored sheet and the reads of the page's rules while `run` goes on. */
async function mirrorWork(/** @type {() => void} */ run) {
  const proto = CSSStyleSheet.prototype;
  const replaceSync = proto.replaceSync;
  const rules = /** @type {PropertyDescriptor} */ (Object.getOwnPropertyDescriptor(proto, 'cssRules'));
  const work = { writes: 0, reads: 0 };
  proto.replaceSync = function (css) { work.writes++; return replaceSync.call(this, css); };
  Object.defineProperty(proto, 'cssRules', { ...rules, get() { work.reads++; return rules.get?.call(this); } });
  try {
    run();
    await microtasks();
    await microtasks();
  } finally {
    proto.replaceSync = replaceSync;
    Object.defineProperty(proto, 'cssRules', rules);
  }
  return work;
}

test('a resize or a style write on the canvas leaves the mirrored sheet alone, unless a selector reads that attribute', async (t) => {
  const s = setup({ t });
  const { canvas } = scene();
  const style = document.createElement('style');
  style.textContent = 'canvas .x { color: rgb(1, 2, 3); } canvas[data-mode="b"] .x { color: rgb(4, 5, 6); } canvas .x[height] { color: rgb(9, 9, 9); }';
  document.head.append(style);
  t.cleanup(() => style.remove());
  const r = s.managed(canvas);
  t.cleanup(installSelectorBridge(s.env, s.ledger));
  s.bus.emit('canvas:mounted', { record: r });
  await microtasks();
  const color = () => getComputedStyle(/** @type {Element} */ (canvas.querySelector('#p'))).color;
  const resize = () => { canvas.width = 640; canvas.height = 320; canvas.style.width = '120px'; canvas.setAttribute('framecap', '30'); };

  assert.deepEqual(await mirrorWork(resize), { writes: 0, reads: 0 }, 'no rule read, no sheet written');
  assert.equal(color(), 'rgb(1, 2, 3)');

  const real = await mirrorWork(() => { canvas.dataset.mode = 'b'; });
  assert.equal(real.writes, 1, 'control: an attribute that a selector reads is mirrored');
  assert.equal(color(), 'rgb(4, 5, 6)');
  const same = await mirrorWork(() => { canvas.title = 'a tip'; });
  assert.ok(same.reads > 0, 'any other attribute is checked');
  assert.equal(same.writes, 0, 'the same text is not written again');

  for (const [selector, write] of /** @type {Array<[string, () => void]>} */ ([
    ['canvas[width="700"] .x', () => { canvas.width = 700; }],
    [':is(div, canvas[ HEIGHT = "400" ]) > .x', () => { canvas.height = 400; }],
    ['canvas[style*="77px"] .x:last-child, canvas[style*="77px"] .x', () => { canvas.style.width = '77px'; }],
    // forms that the attribute-name reader must not miss: a namespace prefix, an escape (the CSSOM gives the name unescaped), a string that looks like a selector, a name alone
    ['canvas[*|width="710"] .x', () => { canvas.width = 710; }],
    ['canvas[|height="410"] .x', () => { canvas.height = 410; }],
    ['canvas[\\77 idth="720"] .x', () => { canvas.width = 720; }],
    ['canvas:not([data-n="a]|[b="])[height|="420"] .x', () => { canvas.height = 420; }],
    ['canvas:not([framecap]) .x', () => { canvas.removeAttribute('framecap'); }],
    ['canvas:not(:has([data-n])):not(.a, [width="720"]) > .x', () => { canvas.width = 740; }],
  ])) {
    style.textContent = `canvas .x { color: rgb(1, 2, 3); } ${selector} { color: rgb(7, 8, 9); }`;
    s.bus.emit('damage', { cause: 'stylesheet' });
    await microtasks();
    assert.equal(color(), 'rgb(1, 2, 3)', `${selector}: before`);
    write();
    await microtasks();
    await microtasks();
    assert.equal(color(), 'rgb(7, 8, 9)', `${selector}: after the write`);
  }
});

test('a canvas that comes back has its mirrored rules', async (t) => {
  const s = setup({ t });
  const { canvas } = scene();
  const style = document.createElement('style');
  style.textContent = 'canvas .x { color: rgb(1, 2, 3); }';
  document.head.append(style);
  t.cleanup(() => style.remove());
  const r = s.managed(canvas);
  const off = installSelectorBridge(s.env, s.ledger);
  t.cleanup(off);
  let sheets = -1;
  for (let i = 0; i < 2; i++) {
    if (i) r.layer.mount();
    s.bus.emit('canvas:mounted', { record: r });
    await microtasks();
    assert.equal(getComputedStyle(/** @type {Element} */ (canvas.querySelector('#p'))).color, 'rgb(1, 2, 3)', `mount ${i + 1}`);
    r.layer.unmount();
    s.bus.emit('canvas:unmounting', { record: r });
    await microtasks();
    await microtasks();
    if (i) assert.equal(document.adoptedStyleSheets.length, sheets, 'the same sheets, whatever the number of times');
    sheets = document.adoptedStyleSheets.length;
  }
  off();
  s.env.roots.dispose();
  assert.equal(document.adoptedStyleSheets.length, 0);
});

test('remover stops the wrappers; modes queries, css and off', async (t) => {
  for (const mode of ['off', 'queries', 'css']) {
    const s = setup({ t, options: { selectorBridge: mode } });
    const { canvas, root } = scene();
    const style = document.createElement('style');
    style.textContent = 'canvas .x { color: rgb(3, 3, 3); }';
    document.head.append(style);
    const r = s.managed(canvas);
    const off = installSelectorBridge(s.env, s.ledger);
    s.bus.emit('canvas:mounted', { record: r });
    await microtasks();
    const found = document.querySelector('canvas .x') !== null;
    const styled = getComputedStyle(canvas.querySelector('#p')).color === 'rgb(3, 3, 3)';
    assert.equal(found, mode === 'queries', `${mode}: queries`);
    assert.equal(styled, mode === 'css', `${mode}: css`);
    off();
    await microtasks();
    assert.equal(document.querySelector('canvas .x'), null, `${mode}: after the remover`);
    assert.equal(getComputedStyle(canvas.querySelector('#p')).color === 'rgb(3, 3, 3)', false);
    style.remove();
    root.remove();
    r.layer.dispose();
  }
  assert.ok(frames);
});

test('a canvas that comes, goes or changes a class has its own rules made again, not those of the other canvases; a rule inserted by script reaches all at the next change', async (t) => {
  const s = setup({ t });
  const style = document.createElement('style');
  style.textContent = 'canvas.a > .x{color:rgb(1,0,0)} canvas.b > .x{color:rgb(2,0,0)} canvas.c > .x{color:rgb(3,0,0)}';
  document.head.append(style);
  const { matches } = Element.prototype;
  const tested = new Set();
  Element.prototype.matches = function spy(sel) { if (this.localName === 'canvas') tested.add(this); return matches.call(this, sel); };
  t.cleanup(() => { Element.prototype.matches = matches; style.remove(); });
  const [a, b, c] = [1, 2, 3].map(() => page('<p class="x">hi</p>', 'display:block;width:100px;height:50px').canvas);
  a.className = 'a'; b.className = 'b'; c.className = 'c';
  const color = (canvas) => getComputedStyle(s.env.registry.get(canvas).layer.element.querySelector('.x')).color;
  s.managed(a); s.managed(b);
  const off = installSelectorBridge(s.env, s.ledger);
  t.cleanup(off);
  await microtasks(); await frames(1);
  assert.deepEqual([color(a), color(b)], ['rgb(1, 0, 0)', 'rgb(2, 0, 0)']);
  tested.clear();
  s.bus.emit(BUS.CANVAS_MOUNTED, { record: s.managed(c) });
  await frames(1);
  assert.equal(color(c), 'rgb(3, 0, 0)');
  assert.deepEqual([tested.has(a), tested.has(b), tested.has(c)], [false, false, true], 'mounted: its own only');
  tested.clear();
  a.className = 'c';
  await frames(1);
  assert.equal(color(a), 'rgb(3, 0, 0)');
  assert.deepEqual([tested.has(a), tested.has(b), tested.has(c)], [true, false, false], 'a class: its own only');
  style.sheet.insertRule('canvas.b > .x{color:rgb(9,0,0)}', 3);
  a.className = 'a';
  await frames(1);
  assert.equal(color(b), 'rgb(9, 0, 0)', 'a rule inserted by script');
});

// ---------------------------------------------------------------------------------------------- :scope
/** #box > canvas > #child, with a second canvas-less twin of the same shape (`div` in place of the canvas): what the browser answers there is what must come out here. */
function scopeScene(t) {
  const s = setup({ t });
  const root = fixture('<div id="box" class="card"><canvas id="cv" class="cv" content="drawable" style="display:block;width:100px;height:50px"><div id="child" class="x" drawable><b id="deep">Hi</b></div></canvas></div>');
  const twin = fixture('<div id="box2" class="card"><div id="cv2" class="cv"><div id="child2" class="x"><b id="deep2">Hi</b></div></div></div>');
  const canvas = /** @type {HTMLCanvasElement} */ (root.querySelector('#cv'));
  const r = s.managed(canvas);
  const off = installSelectorBridge(s.env, s.ledger);
  t.cleanup(off);
  return { s, r, canvas, root, twin, $: (/** @type {string} */ id) => /** @type {Element} */ (document.getElementById(id)) };
}

test(':scope in a query is the node it is called on, not the canvas: the answers of the same tree without a canvas', async (t) => {
  const { $ } = scopeScene(t);
  assert.equal($('box').querySelector(':scope > #child'), null);
  assert.equal($('box').querySelector(':scope > .cv > #child'), $('child'));
  assert.equal($('box').querySelector(':scope > canvas > #child'), $('child'));
  assert.equal($('cv').querySelector(':scope > #child'), $('child'), 'the canvas is the scope');
  assert.equal($('cv').querySelector('.cv:scope > #child'), $('child'));
  const lists = [':scope > .x', ':scope .x', ':scope > .cv > .x', ':scope > .cv .x', ':is(:scope) > .x', ':is(:scope) .x', ':not(:scope) > .x', ':not(:scope) > .cv > .x', ':where(.cv:not(:scope)) > .x', ':is(:scope, .cv) > .x',
    ':is(:scope > .cv) > .x', ':is(.nope :scope > .cv) > .x', ':is(:scope.card > .cv) .x', ':scope > .x > b', '.cv:scope > .x', '.cv[title=":scope"] > .x', '.cv:not([title=":scope"]) > .x', ':SCOPE > .x', ':scope > .cv > .x, :scope > b'];
  const ids = (/** @type {Iterable<Element>} */ found) => [...found].map((e) => e.id.replace('2', ''));
  for (const from of ['box', 'cv', 'child', 'deep']) {
    for (const list of lists) {
      assert.deepEqual(ids($(from).querySelectorAll(list)), ids($(`${from}2`).querySelectorAll(list)), `#${from}.querySelectorAll('${list}')`);
      assert.equal($(from).querySelector(list)?.id ?? null, $(`${from}2`).querySelector(list)?.id.replace('2', '') ?? null, `#${from}.querySelector('${list}')`);
      if (from === 'cv') continue; // what the canvas itself answers to matches() and closest() is the browser's own
      assert.equal($(from).matches(list), $(`${from}2`).matches(list), `#${from}.matches('${list}')`);
      assert.equal($(from).closest(list)?.id ?? null, $(`${from}2`).closest(list)?.id.replace('2', '') ?? null, `#${from}.closest('${list}')`);
    }
  }
  for (const list of [':scope', ':not(:scope)', '.cv > :scope', '.cv :scope', '.card:has(:scope)', ':scope > .x', '.x:scope']) {
    for (const from of ['child', 'deep']) {
      assert.equal($(from).matches(list), $(`${from}2`).matches(list), `#${from}.matches('${list}')`);
      assert.equal($(from).closest(list)?.id ?? null, $(`${from}2`).closest(list)?.id.replace('2', '') ?? null, `#${from}.closest('${list}')`);
    }
  }
  // the document: :scope is the root element
  assert.equal(document.querySelector(':scope > #child'), null);
  assert.equal(document.querySelector(':scope > body .cv > #child'), $('child'));
  assert.equal(document.querySelector(':is(:scope .cv) > #child'), $('child'));
});

test('one compound below :scope is never rewritten for a node that is not a canvas, and always for a canvas: the answers stay those of the tree without one', async (t) => {
  const { $ } = scopeScene(t);
  const ids = (/** @type {Iterable<Element>} */ found) => [...found].map((e) => e.id.replace('2', ''));
  const lists = [':scope .cv', ':scope > .cv', ':scope b', ':scope > b', ':scope>.x', ' :scope  >  .x', ':Scope .x.x', ':scope [id]', ':scope > .x:not(.y)'];
  for (const from of ['box', 'cv', 'child', 'deep']) {
    for (const list of lists) assert.deepEqual(ids($(from).querySelectorAll(list)), ids($(`${from}2`).querySelectorAll(list)), `#${from}.querySelectorAll('${list}')`);
  }
});

test('the same selector asked from two places gets two answers: none is kept for the other', async (t) => {
  const { $ } = scopeScene(t);
  const list = ':is(:scope > .cv) > .x';
  for (let i = 0; i < 2; i++) {
    assert.equal($('box').querySelector(list), $('child'));
    assert.equal(/** @type {Element} */ ($('box').parentElement).querySelector(list), null);
    assert.equal($('child').matches(list), false);
  }
});

test(':scope in a stylesheet: the root element outside @scope, the scoping root inside; never the canvas by itself', async (t) => {
  const { s, r, $ } = scopeScene(t);
  const style = document.createElement('style');
  style.textContent = `
    :scope > .x { color: rgb(200, 0, 0); }
    :scope .cv > .x { background-color: rgb(0, 100, 0); }
    :is(:scope) > .x { outline-color: rgb(200, 0, 0); }
    @scope (.card) {
      :scope > .x { border-top-color: rgb(200, 0, 0); }
      :scope > .cv > .x { border-left-color: rgb(0, 100, 0); }
      @scope (:scope > .cv) { :scope > .x { border-right-color: rgb(1, 2, 3); } }
    }`;
  document.head.append(style);
  t.cleanup(() => style.remove());
  s.bus.emit('canvas:mounted', { record: r });
  await microtasks();
  const [mine, plain] = [getComputedStyle($('child')), getComputedStyle($('child2'))];
  for (const p of ['color', 'backgroundColor', 'outlineColor', 'borderTopColor', 'borderLeftColor']) assert.equal(mine[p], plain[p], p);
  assert.equal(mine.backgroundColor, 'rgb(0, 100, 0)', 'control: the rules that reach through the canvas do');
  assert.equal(mine.borderLeftColor, 'rgb(0, 100, 0)');
});
