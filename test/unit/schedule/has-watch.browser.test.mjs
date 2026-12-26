// The :has() answers of the page around the canvases (has-watch.js): how many are asked per change, by how many canvases, and that no turned answer is missed.
import { test, assert } from '/test/unit/lib/t.js';
import { createRig } from './_dom.js';
import { observeMutations } from '/src/schedule/observers/mutation-observer.js';
import { readsState } from '/src/schedule/observers/has-watch.js';
import { selectorTestsOf } from '/src/schedule/observers/selector-tests.js';
import { hasTokens } from '/src/util/selector-rewrite.js';
import { BUS } from '/src/contracts/events.js';

const settle = () => new Promise((ok) => setTimeout(ok, 0));

/** `n` canvases of one install, side by side in one ancestor chain. @param {any} t @param {string} css @param {number} n @param {string} [around] */
function page(t, css, n, around = '') {
  const style = document.createElement('style');
  style.textContent = css;
  document.head.append(style);
  const rig = createRig({ html: '<div drawable></div>' });
  const box = document.createElement('div');
  box.innerHTML = around;
  rig.root.append(box);
  const records = [rig.record];
  const list = document.createElement('div');
  list.className = 'list';
  rig.root.append(list);
  for (let i = 1; i < n; i++) {
    const canvas = document.createElement('canvas');
    const layer = document.createElement('div');
    layer.innerHTML = '<div drawable></div>';
    const stage = document.createElement('div');
    stage.append(canvas, layer);
    rig.root.append(stage);
    records.push({ ...rig.record, id: 1000 + i, canvas, layer: { ...rig.layer, element: layer, drawableElements: () => [layer.firstElementChild] } });
  }
  const stops = records.map((r) => observeMutations(rig.env, r));
  t.cleanup(() => { for (const s of stops) s(); style.remove(); });
  rig.sink.clear();
  return { ...rig, box, records };
}

/** The :has() questions asked while `fn` runs and settles, as `argument` -> elements. @param {() => void} fn */
async function questions(fn) {
  const asked = /** @type {Array<[Element, string]>} */ ([]);
  const { querySelector, matches } = Element.prototype;
  Element.prototype.querySelector = function (s) { if (s.startsWith(':scope ')) asked.push([this, s.slice(7)]); return querySelector.call(this, s); };
  Element.prototype.matches = function (s) { if (s.startsWith(':has(')) asked.push([this, s.slice(5, -1)]); return matches.call(this, s); };
  try { fn(); await settle(); await settle(); } finally { Object.assign(Element.prototype, { querySelector, matches }); }
  return asked;
}

test('readsState: a pseudo-class that no attribute or element decides alone', () => {
  for (const a of ['.a', '> .b:not([x=":checked"])', '~ li:nth-child(2 of .k)', ':is(.a, #b) + u:last-child', '.x\\:focus', ':scope > i']) assert.equal(readsState(a), false, a);
  for (const a of [':checked', '> input:not(:disabled)', 'a:hover', ':is(.a, :focus-visible)', 'p:empty', 'dialog:open']) assert.equal(readsState(a), true, a);
});

test('one change with ten canvases asks each element each argument once, and only the arguments that the change can turn', async (t) => {
  const css = '.w:has(.k.on) i{color:red}body:has(.other) i{color:red}body:has(#c:checked) i{color:red}';
  const p = page(t, css, 10, '<b class="k"></b><input type="checkbox" id="c">');
  const k = /** @type {HTMLElement} */ (p.box.querySelector('.k')), c = /** @type {HTMLInputElement} */ (p.box.querySelector('#c'));
  /** @param {Array<[Element, string]>} asked */
  const twice = (asked) => asked.length - new Set(asked.map(([el, a]) => { if (!el.id) el.id = `q${Math.random()}`.replace('.', ''); return `${el.id} ${a}`; })).size;

  let asked = await questions(() => { k.setAttribute('aria-valuenow', '3'); k.dataset.x = '1'; });
  assert.deepEqual([...new Set(asked.map((q) => q[1]))], ['#c:checked'], 'an attribute no argument tests: only the state is asked');
  assert.equal(asked.length, 1, 'of <body>, once for the ten canvases');
  assert.equal(p.sink.damage.length, 0);

  document.body.classList.add('w');
  t.cleanup(() => document.body.classList.remove('w'));
  await settle(); await settle();
  p.sink.clear();
  asked = await questions(() => k.classList.add('on'));
  assert.ok(!asked.some((q) => q[1] === '.other'), 'an argument that the class cannot turn is not asked');
  assert.equal(twice(asked), 0, 'no question twice');
  assert.equal(p.sink.damage.length, 10, 'and each of the ten canvases is damaged once');

  p.sink.clear();
  asked = await questions(() => c.click());
  assert.deepEqual([...new Set(asked.map((q) => q[1]))], ['#c:checked'], 'an event: the states alone');
  assert.equal(p.sink.damage.length, 10);

  p.sink.clear();
  asked = await questions(() => p.box.append(Object.assign(document.createElement('u'), { className: 'other' })));
  assert.equal(new Set(asked.map((q) => q[1])).size, 3, 'an element inserted: every argument');
  assert.equal(twice(asked), 0);
  assert.equal(p.sink.damage.length, 10);
});

test('an element that leaves beside an ancestor of ten canvases: their new answers are read together, each question once, and asked again once after the change', async (t) => {
  const p = page(t, '.w:has(.k.on) i{color:red}body:has(.other) i{color:red}', 10, '<b class="k"></b>');
  const banner = document.createElement('p');
  p.root.append(banner);
  p.env.bus.emit(BUS.TREE_CHANGED, {});
  await settle(); await settle();
  const asked = await questions(() => { banner.remove(); p.env.bus.emit(BUS.TREE_CHANGED, {}); });
  /** @type {Map<Element, Map<string, number>>} */
  const times = new Map();
  for (const [el, a] of asked) { const of = times.get(el) ?? new Map(); times.set(el, of.set(a, (of.get(a) ?? 0) + 1)); }
  assert.ok(asked.length > 0, 'the premise: something is asked');
  assert.equal(Math.max(...[...times.values()].flatMap((of) => [...of.values()])), 2);
});

test('a change inside one canvas is asked for the others, not for that one', async (t) => {
  const p = page(t, 'body:has(.k.on) i{color:red}', 3);
  const inside = /** @type {Element} */ (p.records[1].layer.element.firstElementChild);
  inside.className = 'k on';
  await settle(); await settle();
  const by = p.sink.damage.filter((d) => d.drawable === null).map((d) => d.record.id);
  assert.deepEqual(by.sort(), [p.records[0].id, p.records[2].id].sort());
});

test('a canvas suspended while an answer turned reads it again at the next occasion', async (t) => {
  const p = page(t, 'body:has(.k.on) i{color:red}', 1, '<b class="k"></b>');
  const k = /** @type {HTMLElement} */ (p.box.querySelector('.k'));
  p.record.state = 'suspended';
  k.classList.add('on');
  await settle(); await settle();
  assert.equal(p.sink.damage.length, 0);
  p.record.state = 'active';
  k.dataset.any = '1';
  await settle(); await settle();
  assert.equal(p.sink.damage.length, 1);
});

test('random changes of the page: the canvas is damaged whenever an answer of the elements around it changed', async (t) => {
  const css = ['.w:has(.a.b)', 'body:has([data-x="1" i])', '.p:has(> .a)', '.w:has(#r)', 'body:has(.a ~ .c)', 'div:has(+ .c)', 'body:has(u:not(.b):last-child)', 'body:has([aria-current=step])', '.w:has(:checked)', 'section:has(.b)',
    'body:has(:is(.c, [data-x^="2"]) > .a)', 'div:has(input:disabled)'].map((s) => `${s} i{color:red}`).join('');
  const p = page(t, css, 2, '<section class="p"><u class="a"></u><input type="checkbox"></section><b></b>');
  document.body.classList.add('w');
  t.cleanup(() => { document.body.className = ''; });
  await settle(); await settle();
  let seed = 7;
  const rnd = (/** @type {number} */ n) => (seed = (seed * 48271) % 2147483647) % n;
  const part = /** @type {any} */ (selectorTestsOf([document]));
  const chain = [];
  for (let el = p.canvas; el; el = el.parentElement) { chain.push(el, ...Array.from(el.parentElement?.children ?? [])); }
  const around = [...new Set(chain)].filter((el) => !el.hasAttribute('data-hic-node'));
  const truth = () => around.map((el) => hasTokens(el, part.has, part.hasOn)).join('|');
  let before = truth(), turned = 0;
  for (let step = 0; step < 600; step++) {
    p.sink.clear();
    const all = Array.from(p.box.querySelectorAll('section, div, u, b, input'));
    const el = /** @type {any} */ (all[rnd(all.length)]);
    let what = '';
    switch (rnd(8)) {
      case 0: case 1: { const c = 'abcp'[rnd(4)]; el.classList.toggle(c); what = `class ${c}`; break; }
      case 2: { const v = ['1', '2', '21', 'q'][rnd(4)]; if (rnd(3)) el.setAttribute('data-x', v); else el.removeAttribute('data-x'); what = `data-x ${v}`; break; }
      case 3: if (el.id) el.removeAttribute('id'); else if (!document.getElementById('r')) el.id = 'r'; what = 'id'; break;
      case 4: el.toggleAttribute('aria-current'); if (el.hasAttribute('aria-current')) el.setAttribute('aria-current', rnd(2) ? 'step' : 'page'); what = 'aria-current'; break;
      case 5: if (all.length < 6) { const n = document.createElement('u'); n.className = ['', 'a', 'c'][rnd(3)]; el.after(n); } else if (el.localName === 'u') el.remove(); what = 'tree'; break;
      case 6: if (el.localName === 'input') el.click(); what = 'click'; break;
      default: el.toggleAttribute('disabled'); what = 'disabled';
    }
    await settle();
    const now = truth();
    const hit = p.sink.damage.some((d) => d.record === p.record && d.drawable === null);
    if (now !== before) { turned++; assert.ok(hit, `step ${step} (${what} on <${el.localName}>): an answer changed and the canvas was not damaged`); }
    before = now;
  }
  assert.ok(turned > 60, `the run turned answers often enough to mean something (${turned})`);
});
