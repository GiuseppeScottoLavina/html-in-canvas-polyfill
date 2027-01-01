import { test, assert, fixture, frames, microtasks } from '/test/unit/lib/t.js';
import { createRig } from './_dom.js';
import { observeMutations, unchangedAttribute } from '/src/schedule/observers/mutation-observer.js';
import { BUS } from '/src/contracts/events.js';
import { paintInkOf } from '/src/live/measure.js';

const PAGE = '<div drawable id="d1" style="width:200px"><p id="p1">hello</p><div id="box" style="width:50px;height:20px;background:#eee"></div></div><div drawable id="d2"><span id="s">x</span></div>';

test('childList change is structural: whole drawable, cause mutation', async t => {
  const rig = createRig({ html: PAGE });
  t.cleanup(observeMutations(rig.env, rig.record));
  rig.layerEl.querySelector('#d1').append(document.createElement('i'));
  await microtasks();
  assert.equal(rig.sink.damage.length, 1);
  assert.equal(rig.sink.damage[0].cause, 'mutation');
  assert.equal(rig.sink.damage[0].drawable.id, 'd1');
  assert.equal(rig.sink.damage[0].rect, null);
});

test('attribute change: first sight is whole-drawable, then a same-size element gets a local rect', async t => {
  const rig = createRig({ html: PAGE });
  t.cleanup(observeMutations(rig.env, rig.record));
  const box = rig.layerEl.querySelector('#box');
  box.setAttribute('data-x', '1');
  await microtasks();
  assert.equal(rig.sink.damage[0].rect, null, 'first sighting cannot know what moved');
  rig.sink.clear();
  box.style.background = '#f00';
  await microtasks();
  assert.equal(rig.sink.damage.length, 1);
  const r = rig.sink.damage[0].rect;
  assert.ok(r && r.width >= 50 && r.width <= 50 + 48 && r.height >= 20, `local rect ${JSON.stringify(r)}`);
  assert.equal(rig.sink.damage[0].drawable.id, 'd1');
});

test('many changes in a drawable that is damaged whole already: the others are not measured in that batch and nothing remembered of them is believed; they are measured a little later', async t => {
  const cells = Array.from({ length: 40 }, (_, i) => `<i class="c" style="position:absolute;left:${(i % 10) * 30}px;top:${Math.floor(i / 10) * 30}px;width:20px;height:20px"></i>`).join('');
  const rig = createRig({ html: `<div drawable id="d1" style="position:relative;width:400px;height:300px">${cells}</div><div drawable id="d2"><b id="b" style="display:block;width:50px;height:20px"></b></div>` });
  t.cleanup(observeMutations(rig.env, rig.record));
  const all = [...rig.layerEl.querySelectorAll('.c')], b = rig.layerEl.querySelector('#b');
  const change = async (els, f) => { rig.sink.clear(); els.forEach(f); await microtasks(); return rig.sink.damage; };
  const measured = async (els, f) => {
    const real = Element.prototype.getBoundingClientRect; const of = new Set();
    Element.prototype.getBoundingClientRect = function () { of.add(this); return real.call(this); };
    try { await change(els, f); } finally { Element.prototype.getBoundingClientRect = real; }
    return all.filter((e) => of.has(e)).length;
  };
  await change(all.slice(0, 10), (e) => { e.dataset.x = '1'; });
  assert.ok((await change([all[3]], (e) => { e.style.background = 'red'; }))[0].rect, 'the premise: a cell seen before has a rect of its own');
  await change([b], (e) => { e.dataset.x = '1'; });

  assert.equal(await measured(all.slice(20, 30), (e) => { e.dataset.x = '2'; }), 10, 'control: a few are measured');
  assert.ok(await measured(all, (e) => { e.style.transform = 'translate(3px, 200px)'; }) < 15, 'many: until the drawable is damaged whole');
  const [d] = rig.sink.damage;
  assert.deepEqual([rig.sink.damage.length, d.drawable.id, d.rect], [1, 'd1', null]);

  // cell 23 moved unseen: a rect made of the place it had before would leave its picture where it is now
  assert.equal((await change([all[23]], (e) => { e.style.transform = ''; }))[0].rect, null, 'a first sighting again');
  assert.ok((await change([b], (e) => { e.style.background = 'blue'; }))[0].rect, 'the other drawable lost nothing');

  // and one that is measured later has its rect at its next change
  await measured(all, (e) => { e.style.transform = 'translate(6px, 100px)'; });
  await new Promise((ok) => setTimeout(ok, 500));
  const [after] = await change([all[24]], (e) => { e.style.background = 'blue'; });
  assert.ok(after.rect && after.rect.width <= 20 + 2 * 24 + 1, `a rect of its own: ${JSON.stringify(after.rect)}`);
});

const TABLE = (cells = 'td') => `<div drawable id="d1" style="width:500px;height:600px"><p id="above">above</p><div style="height:400px"><table id="tb" style="table-layout:fixed;width:400px"><tbody id="body">${
  Array.from({ length: 12 }, () => `<tr style="height:24px">${`<${cells} style="overflow:hidden"><b class="c">1</b></${cells}>`.repeat(5)}</tr>`).join('')}</tbody></table></div><p id="p">below</p></div>`;

test('a new text in most cells of a table damages the table, which alone is measured; a few cells, or texts that are not in cells, are measured one by one', async t => {
  const rig = createRig({ html: TABLE() });
  t.cleanup(observeMutations(rig.env, rig.record));
  const cells = [...rig.layerEl.querySelectorAll('.c')], body = rig.layerEl.querySelector('#body');
  const real = Element.prototype.getBoundingClientRect;
  const change = async (els, f) => {
    const of = new Set();
    rig.sink.clear();
    els.forEach(f);
    Element.prototype.getBoundingClientRect = function () { of.add(this); return real.call(this); };
    try { await microtasks(); } finally { Element.prototype.getBoundingClientRect = real; }
    return { rects: rig.sink.damage.map((d) => d.rect), measured: cells.filter((c) => of.has(c)).length };
  };
  assert.deepEqual(await change(cells, (c, i) => { c.textContent = i; }), { rects: [null], measured: 0 }, 'the table was never seen: whole drawable');
  const { rects, measured } = await change(cells, (c, i) => { c.textContent = i * 7; });
  const box = rig.layer.frameRect(body);
  assert.equal(measured, 0);
  assert.ok(rects.length === 1 && rects[0].x <= box.x && rects[0].y <= box.y && rects[0].y + rects[0].height >= box.y + box.height && rects[0].height <= box.height + 2 * 24 + 1, `the rows: ${JSON.stringify(rects)} ${JSON.stringify(box)}`);
  assert.equal((await change(cells.slice(0, 8), (c, i) => { c.textContent = i * 3; })).measured, 8, 'control: a few');
  assert.equal((await change(cells, (c) => { c.style.transform = 'translateX(-9px)'; })).measured > 0, true, 'control: a style, which may take them out of the table');

  await new Promise((ok) => setTimeout(ok, 500));
  const [near] = (await change([cells[7]], (c) => { c.textContent = '5'; })).rects;
  assert.ok(near && near.height < 120, `one cell later: it was measured meanwhile (${JSON.stringify(near)})`);
});

test('a new text in many elements that are no cells: each has its own rect (a label may lie out of what is around it)', async t => {
  const rig = createRig({ html: `<div drawable id="d1" style="position:relative;width:500px;height:500px"><div id="axis" style="position:absolute;left:200px;top:300px;height:0">${Array.from({ length: 30 }, (_, i) => `<b class="c" style="position:absolute;left:${-180 + i}px;top:${-i * 9}px">1</b>`).join('')}</div></div>` });
  t.cleanup(observeMutations(rig.env, rig.record));
  const all = [...rig.layerEl.querySelectorAll('.c')];
  for (const v of ['2', '3', '4']) { rig.sink.clear(); for (const c of all) c.textContent = v; await microtasks(); }
  const [{ rect }] = rig.sink.damage;
  assert.ok(rect === null || rect.x <= 20 && rect.y <= 300 - 29 * 9, `covers the labels: ${JSON.stringify(rect)}`);
});

test('a box that changes size is whole-drawable again (siblings may have moved)', async t => {
  const rig = createRig({ html: PAGE });
  t.cleanup(observeMutations(rig.env, rig.record));
  const box = rig.layerEl.querySelector('#box');
  box.style.color = 'red';
  await microtasks();
  rig.sink.clear();
  box.style.height = '60px';
  await microtasks();
  assert.equal(rig.sink.damage[0].rect, null);
});

test('a box that changes position or z-index at the same size is whole-drawable (what it is placed against and what it paints over changed: a scroll plan read them); a box first seen absolute or fixed is too', async t => {
  const rig = createRig({ html: '<div drawable id="d1" style="position:relative;width:200px;height:100px"><div id="pb" style="position:absolute;left:10px;top:10px;width:50px;height:20px"></div><div id="sb" style="width:50px;height:20px"></div></div>' });
  t.cleanup(observeMutations(rig.env, rig.record));
  const pb = rig.layerEl.querySelector('#pb'), sb = rig.layerEl.querySelector('#sb');
  const next = async (el, f) => { rig.sink.clear(); f(el); await microtasks(); return rig.sink.damage[0]?.rect; };
  assert.equal(await next(pb, (e) => { e.dataset.x = '1'; }), null, 'first sighting');
  assert.ok(await next(pb, (e) => { e.style.background = 'red'; }), 'control: a paint change at the same place has a rect');
  assert.equal(await next(pb, (e) => { e.style.position = 'fixed'; }), null, 'absolute to fixed, same size');
  assert.ok(await next(pb, (e) => { e.style.background = 'blue'; }), 'a rect again once seen fixed');
  assert.equal(await next(pb, (e) => { e.style.zIndex = '3'; }), null, 'z-index');
  await next(sb, (e) => { e.dataset.x = '1'; });
  assert.ok(await next(sb, (e) => { e.style.position = 'relative'; }) === null, 'static to relative is a change of position too');
  assert.ok(await next(sb, (e) => { e.style.background = 'red'; }), 'control: then a rect');
});

test('text change maps to the parent element and its drawable', async t => {
  const rig = createRig({ html: PAGE });
  t.cleanup(observeMutations(rig.env, rig.record));
  rig.layerEl.querySelector('#s').firstChild.data = 'changed';
  await microtasks();
  assert.equal(rig.sink.damage.length, 1);
  assert.equal(rig.sink.damage[0].drawable.id, 'd2');
});

test('polyfill writes are ignored: data-hic-*, aria-owns, generated owns ids, managed nodes; real changes in the same batch still count', async t => {
  const rig = createRig({ html: PAGE });
  t.cleanup(observeMutations(rig.env, rig.record));
  const d1 = rig.layerEl.querySelector('#d1');
  d1.setAttribute('data-hic-hit', 'k1');
  d1.setAttribute('aria-owns', 'x');
  rig.layerEl.setAttribute('style', 'position:relative;width:200px;opacity:0');
  const node = document.createElement('div');
  node.setAttribute('data-hic-node', '');
  d1.append(node);
  d1.querySelector('#p1').id = 'hic-o-1';
  await microtasks();
  assert.equal(rig.sink.damage.length, 0, 'nothing from the polyfill');
  d1.querySelector('#hic-o-1').setAttribute('title', 'real');
  await microtasks();
  assert.equal(rig.sink.damage.length, 1, 'positive control: a real attribute change is seen');
});

test('an attribute written on a node the polyfill manages (the layer of a nested canvas) damages nothing: the outer snapshot leaves that node out; a real change in the same batch still counts', async t => {
  const rig = createRig({ html: '<div drawable id="d1" style="width:200px;height:80px"><p id="p1">outer</p><canvas id="inner" width="100" height="40"></canvas><div id="nested" data-hic-node data-hic-layer style="width:100px;height:40px"><span>inner</span></div></div>' });
  t.cleanup(observeMutations(rig.env, rig.record));
  const nested = rig.layerEl.querySelector('#nested');
  // what the inner canvas's presentation sync writes on its layer (BoilieLab, iPad Pro: once the page had moved into the canvas of a page change)
  nested.style.setProperty('position-anchor', '--hic-9', 'important');
  nested.setAttribute('aria-hidden', 'true');
  await microtasks();
  assert.equal(rig.sink.damage.length, 0, 'main: the whole outer drawable was damaged, and a build of it in flight was thrown away');
  nested.style.setProperty('opacity', '0.5');
  rig.layerEl.querySelector('#p1').setAttribute('title', 'real');
  await microtasks();
  assert.equal(rig.sink.damage.length, 1, 'positive control: the real change beside it is seen');
});

test('an attribute written with the value it had damages nothing (natively nothing is restyled); a change of value, an attribute added or removed, and a value changed and changed back in one batch are seen', async t => {
  const rig = createRig({ html: '<div drawable id="d1" style="width:200px;height:80px"><div id="box" data-draws="focus thumbs" class="a b" style="width:50px;height:20px">x</div></div>' });
  t.cleanup(observeMutations(rig.env, rig.record));
  const box = rig.layerEl.querySelector('#box');
  box.setAttribute('data-draws', 'focus thumbs');
  box.className = 'a b';
  box.setAttribute('style', box.getAttribute('style'));
  await microtasks();
  assert.equal(rig.sink.damage.length, 0, 'three writes of the same values');
  for (const change of [() => box.setAttribute('data-draws', 'focus'), () => box.setAttribute('title', 't'), () => box.removeAttribute('title'), () => { box.className = 'a'; box.className = 'a b'; }]) {
    rig.sink.clear();
    change();
    await microtasks();
    assert.equal(rig.sink.damage.length, 1, `seen: ${change}`);
  }
});

test('unchangedAttribute: only an attribute record whose recorded old value is the current value', () => {
  const el = document.createElement('div');
  el.setAttribute('data-x', 'a');
  el.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', '#r');
  const rec = (/** @type {any} */ o) => /** @type {MutationRecord} */ (/** @type {any} */ ({ type: 'attributes', target: el, attributeNamespace: null, ...o }));
  assert.equal(unchangedAttribute(rec({ attributeName: 'data-x', oldValue: 'a' })), true);
  assert.equal(unchangedAttribute(rec({ attributeName: 'data-x', oldValue: 'b' })), false);
  assert.equal(unchangedAttribute(rec({ attributeName: 'data-x', oldValue: null })), false, 'no old value recorded (or the attribute was absent): kept');
  assert.equal(unchangedAttribute(rec({ attributeName: 'href', attributeNamespace: 'http://www.w3.org/1999/xlink', oldValue: '#r' })), true, 'a namespaced attribute is read in its namespace');
  assert.equal(unchangedAttribute(rec({ attributeName: 'href', oldValue: '#r' })), false, 'not the attribute without a namespace');
  assert.equal(unchangedAttribute(/** @type {any} */ ({ type: 'childList', target: el, oldValue: null })), false);
});

test('adding and removing drawables emits DRAWABLES_CHANGED with the diff; the nested parent is damaged', async t => {
  const rig = createRig({ html: PAGE });
  const events = [];
  rig.bus.on(BUS.DRAWABLES_CHANGED, e => events.push(e));
  t.cleanup(observeMutations(rig.env, rig.record));
  const added = document.createElement('div');
  added.setAttribute('drawable', '');
  rig.layerEl.append(added);
  await microtasks();
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].added, [added]);
  assert.deepEqual(events[0].removed, []);
  const nested = document.createElement('div');
  nested.setAttribute('drawable', '');
  rig.layerEl.querySelector('#d1').append(nested);
  await microtasks();
  rig.sink.clear();
  nested.remove();
  await microtasks();
  assert.deepEqual(events.at(-1).removed, [nested]);
  assert.equal(rig.sink.damage.some(d => d.drawable.id === 'd1' && d.rect === null), true, 'the ancestor drawable is damaged so changedElements can list it');
});

test('the drawable attribute toggled on an element recomputes the set', async t => {
  const rig = createRig({ html: '<div id="a"><b id="b">x</b></div>' });
  const events = [];
  rig.bus.on(BUS.DRAWABLES_CHANGED, e => events.push(e));
  t.cleanup(observeMutations(rig.env, rig.record));
  rig.layerEl.querySelector('#a').setAttribute('drawable', '');
  await microtasks();
  assert.equal(events.length, 1);
  assert.equal(events[0].added[0].id, 'a');
});

test('disposer disconnects', async t => {
  const rig = createRig({ html: PAGE });
  const stop = observeMutations(rig.env, rig.record);
  stop();
  rig.layerEl.querySelector('#d1').append(document.createElement('i'));
  await frames(1);
  assert.equal(rig.sink.damage.length, 0);
});

test('a mutation outside every drawable can move a drawable: the geometry offsets are re-measured once per batch; changes inside a drawable do not touch layout', async t => {
  const rig = createRig({ html: '<div id="gap" style="height:0"></div><div drawable id="only"><p id="p1">hello</p><div id="box" style="width:50px;height:20px"></div></div>' });
  t.cleanup(observeMutations(rig.env, rig.record));
  rig.layerEl.querySelector('#p1').textContent = 'typing';
  rig.layerEl.querySelector('#p1').firstChild.data = 'typing more';
  rig.layerEl.querySelector('#box').style.background = '#f00';
  await microtasks();
  assert.equal(rig.layer.revalidations, 0, 'text and style inside the only drawable: no re-measure (typing must stay cheap)');
  const gap = rig.layerEl.querySelector('#gap');
  gap.style.height = '40px';
  gap.setAttribute('data-x', '1');
  await microtasks();
  assert.equal(rig.layer.revalidations, 1, 'a sibling of the drawables changed size: one re-measure for the whole batch');
  rig.layerEl.insertBefore(document.createElement('div'), rig.layerEl.firstChild);
  await microtasks();
  assert.equal(rig.layer.revalidations, 2, 'content inserted before the drawables');
});

test('a drawable that restyles ITSELF (margin, position) can move: re-measured', async t => {
  const rig = createRig({ html: PAGE });
  t.cleanup(observeMutations(rig.env, rig.record));
  rig.layerEl.querySelector('#d1').style.marginLeft = '30px';
  await microtasks();
  assert.equal(rig.layer.revalidations, 1);
});

test('a structural change inside one of SEVERAL drawables can move the next one: re-measured; a text edit is not structural', async t => {
  const rig = createRig({ html: PAGE });
  t.cleanup(observeMutations(rig.env, rig.record));
  rig.layerEl.querySelector('#p1').firstChild.data = 'edited';
  await microtasks();
  assert.equal(rig.layer.revalidations, 0);
  rig.layerEl.querySelector('#d1').append(document.createElement('i'));
  await microtasks();
  assert.equal(rig.layer.revalidations, 1);
});

test('mutations inside an open shadow root of a drawable (also one attached later) damage the whole drawable (X-13)', async t => {
  const rig = createRig({ html: PAGE });
  const sr = rig.layerEl.querySelector('#box').attachShadow({ mode: 'open' });
  sr.innerHTML = '<b id="in">a</b>';
  t.cleanup(observeMutations(rig.env, rig.record));
  sr.querySelector('#in').textContent = 'b';
  await microtasks();
  assert.equal(rig.sink.damage.length, 1, 'a MutationObserver does not cross the shadow boundary by itself');
  assert.equal(rig.sink.damage[0].drawable.id, 'd1');
  assert.equal(rig.sink.damage[0].rect, null);
  rig.sink.clear();
  const host2 = document.createElement('span');
  rig.layerEl.querySelector('#s').append(host2);
  const sr2 = host2.attachShadow({ mode: 'open' });
  await microtasks();
  rig.sink.clear();
  sr2.append(document.createElement('i'));
  await microtasks();
  assert.equal(rig.sink.damage.length, 1);
  assert.equal(rig.sink.damage[0].drawable.id, 'd2');
});

// a resize is bounded by the nearest unchanged ancestor, and text replaced through textContent is not structural
const APP = '<div drawable id="app" style="width:400px"><header id="hd" style="display:flex;justify-content:space-between;align-items:center;height:40px"><h1 id="t" style="margin:0;font:20px Arial">Title</h1><nav>menu</nav></header>'
  + '<main id="mn" style="height:600px;background:#eee"></main></div>';

test('a heading that changes width inside a fixed-size header damages the header, not the drawable (after the chain was seen once)', async t => {
  const rig = createRig({ html: APP });
  t.cleanup(observeMutations(rig.env, rig.record));
  const h1 = rig.layerEl.querySelector('#t');
  h1.textContent = 'Title one';
  await microtasks();
  assert.equal(rig.sink.damage[0].rect, null, 'first sighting: nothing recorded yet, whole drawable');
  rig.sink.clear();
  h1.textContent = 'A much longer title now';
  await microtasks();
  assert.equal(rig.sink.damage.length, 1);
  const r = rig.sink.damage[0].rect;
  const hd = rig.layerEl.querySelector('#hd').getBoundingClientRect();
  assert.ok(r, 'bounded by the header');
  assert.ok(r.height <= hd.height + 2 * 24 + 1 && r.width <= hd.width + 2 * 24 + 1, `header-sized rect ${JSON.stringify(r)}`);
  assert.ok(r.y + r.height < 200, 'the main area below is not damaged');
});

// A counter that changes width in a fixed-size row of a large drawable: once the row's children were seen, the damage is the children that moved, not the drawable
const ROW = (extra = '') => '<div drawable id="d" style="width:400px;height:600px;display:flex;flex-wrap:wrap;align-content:flex-start;justify-content:center">'
  + '<span id="label" style="font:20px Arial">score</span><span id="n" style="font:64px Georgia">1</span><span id="pts" style="font:20px Arial">pts</span>'
  + `<div id="filler" style="width:100%;font:9px Arial">${'<span>cell </span>'.repeat(300)}</div>${extra}</div>`;

/** @param {any} rig @param {Element} n @param {string[]} values the last value's damage is returned */
async function damageAfter(rig, n, values) {
  for (const v of values) { rig.sink.clear(); n.firstChild.data = v; await microtasks(); }
  return rig.sink.damage;
}

test('a counter that changes width in a fixed-size drawable row damages the row (the children that moved), not the whole drawable', async t => {
  const rig = createRig({ html: ROW() });
  t.cleanup(observeMutations(rig.env, rig.record));
  const n = rig.layerEl.querySelector('#n');
  const first = await damageAfter(rig, n, ['22']);
  assert.equal(first[0].rect, null, 'first sighting: the children were never measured, whole drawable');
  const [d] = await damageAfter(rig, n, ['333', '4444']);
  assert.ok(d.rect, 'bounded by the children of the unchanged drawable');
  const label = rig.layer.frameRect(rig.layerEl.querySelector('#label'));
  const filler = rig.layer.frameRect(rig.layerEl.querySelector('#filler'));
  assert.ok(d.rect.x <= label.x && d.rect.x + d.rect.width >= label.x + label.width, `covers the label that moved: ${JSON.stringify(d.rect)} vs ${JSON.stringify(label)}`);
  assert.ok(d.rect.y + d.rect.height <= filler.y + 24 + 0.01, `stops at the ink margin above the filler that did not move: ${JSON.stringify(d.rect)} vs ${JSON.stringify(filler)}`);
});

test('row damage falls back to the whole drawable: text or generated content of the unchanged parent, a display:contents child, a child never measured', async t => {
  const cases = {
    'text of the parent': ROW('tail text'),
    'generated content': ROW('<style>#d::after{content:"!"}</style>'),
    'display: contents child': ROW('<div style="display:contents"><b>x</b></div>'),
  };
  for (const [name, html] of Object.entries(cases)) {
    const rig = createRig({ html });
    const off = observeMutations(rig.env, rig.record);
    const n = rig.layerEl.querySelector('#n');
    const [d] = await damageAfter(rig, n, ['22', '333', '4444']);
    off();
    assert.equal(d.rect, null, `${name}: whole drawable`);
  }
  const rig = createRig({ html: ROW() });
  t.cleanup(observeMutations(rig.env, rig.record));
  const n = rig.layerEl.querySelector('#n');
  await damageAfter(rig, n, ['22', '333']);
  const late = document.createElement('span');
  late.textContent = 'late';
  rig.layerEl.querySelector('#d').insertBefore(late, rig.layerEl.querySelector('#filler'));
  await microtasks();
  const [d] = await damageAfter(rig, n, ['4444']);
  assert.equal(d.rect, null, 'a child that appeared since the last measurement: whole drawable');
});

test('when the header itself grows, the damage climbs to the drawable (whole), since everything below may have moved', async t => {
  const rig = createRig({ html: APP.replace('height:40px', 'min-height:40px') });
  t.cleanup(observeMutations(rig.env, rig.record));
  const h1 = rig.layerEl.querySelector('#t');
  h1.textContent = 'Title one';
  await microtasks();
  rig.sink.clear();
  h1.style.fontSize = '60px';
  await microtasks();
  assert.equal(rig.sink.damage[0].rect, null);
});

test('textContent of a text-only element is a local change (no drawable can appear); an element child is still structural', async t => {
  const rig = createRig({ html: APP });
  t.cleanup(observeMutations(rig.env, rig.record));
  const nav = rig.layerEl.querySelector('nav');
  nav.textContent = 'menu!';
  await microtasks();
  rig.sink.clear();
  nav.textContent = 'menu?';
  await microtasks();
  assert.ok(rig.sink.damage[0].rect, `local: ${JSON.stringify(rig.sink.damage[0].rect)}`);
  rig.sink.clear();
  nav.append(document.createElement('b'));
  await microtasks();
  assert.equal(rig.sink.damage[0].rect, null, 'an element was added: structural, whole drawable');
});

// Regression (ghost digits): a counter whose text carries a shadow beyond the ink margin left the old digits' shadow on the surface, because the damage rect was the
// span's box + inkMargin only. The rect must also cover the ink the element paints outside its box (text-shadow, box-shadow, outline: LiveLayer.paintInk).
const SHADOWED = '<div drawable id="d1" style="width:400px;height:160px;font:48px sans-serif;text-shadow:120px 30px 0 red"><span id="n">0</span></div>';

test('paintInkOf measures text-shadow, box-shadow and outline beyond the border box', () => {
  const root = fixture('<div id="a" style="text-shadow:120px -10px 4px red">x</div><div id="b" style="box-shadow:0 0 0 30px red;outline:2px solid;outline-offset:40px">y</div><div id="c">z</div>');
  const a = paintInkOf(root.querySelector('#a'));
  assert.ok(a.right >= 126 && a.left === 0 && a.top >= 16 && a.bottom === 0, JSON.stringify(a));
  const b = paintInkOf(root.querySelector('#b'));
  assert.ok(b.left >= 42 && b.right >= 42 && b.top >= 42 && b.bottom >= 42, JSON.stringify(b));
  assert.deepEqual(paintInkOf(root.querySelector('#c')), { left: 0, top: 0, right: 0, bottom: 0 });
});

test('text change under a text-shadow: the damage rect covers the shadow of the old and new text, not only box + ink margin', async t => {
  const rig = createRig({ html: SHADOWED });
  rig.layer.paintInk = paintInkOf;
  t.cleanup(observeMutations(rig.env, rig.record));
  const n = rig.layerEl.querySelector('#n');
  n.firstChild.data = '1';
  await microtasks();
  rig.sink.clear();
  n.firstChild.data = '2';
  await microtasks();
  const r = rig.sink.damage[0].rect;
  const box = rig.layer.frameRect(n);
  assert.ok(r, 'a same-size text change stays local');
  assert.ok(r.x + r.width >= box.x + box.width + 120 && r.y + r.height >= box.y + box.height + 30, `rect ${JSON.stringify(r)} must reach the shadow of box ${JSON.stringify(box)}`);
  assert.ok(r.x <= box.x - 24 && r.y <= box.y - 24, 'and still keeps the ink margin on the other sides');
});

test('own(): a box-shadow that a state change removes is still covered (the previous ink is part of the rect)', async () => {
  const rig = createRig({ html: '<div drawable id="d1" style="width:400px;height:200px"><button id="b" style="margin:60px;background:white;box-shadow:0 0 0 50px blue">ok</button></div>' });
  rig.layer.paintInk = paintInkOf;
  const { getRectMemory } = await import('/src/schedule/observers/damage-rect.js');
  const memory = getRectMemory(rig.env);
  const b = rig.layerEl.querySelector('#b');
  memory.own(rig.layer, b);
  b.style.boxShadow = 'none';
  const r = memory.own(rig.layer, b);
  const box = rig.layer.frameRect(b);
  assert.ok(r.x <= box.x - 50 && r.x + r.width >= box.x + box.width + 50, `rect ${JSON.stringify(r)} keeps the removed shadow of ${JSON.stringify(box)}`);
  const again = memory.own(rig.layer, b);
  assert.ok(again.x === box.x - 24 && again.width === box.width + 48, `without ink it is box + ink margin again: ${JSON.stringify(again)}`);
});

test('a same-origin frame inside a drawable: a change in its document and a (re)load damage the drawable that contains it (WPT onpaint-iframe); a cross-origin frame is not observed', async t => {
  const rig = createRig({ html: '<div drawable id="d1"><iframe id="f" srcdoc="<p id=x>a</p>"></iframe></div><div drawable id="d2"><span>x</span></div>' });
  const frame = /** @type {HTMLIFrameElement} */ (rig.layerEl.querySelector('#f'));
  for (let i = 0; i < 100 && frame.contentDocument?.getElementById('x') == null; i++) await frames(1);
  t.cleanup(observeMutations(rig.env, rig.record));
  /** @type {Document} */ (frame.contentDocument).getElementById('x').textContent = 'b';
  await microtasks();
  assert.deepEqual(rig.sink.damage.map((d) => [d.cause, d.drawable.id, d.rect]), [['mutation', 'd1', null]], 'a change inside the frame document');
  rig.sink.clear();
  const loaded = new Promise((ok) => frame.addEventListener('load', ok, { once: true }));
  frame.srcdoc = '<p id=y>c</p>';
  await loaded;
  await microtasks();
  assert.ok(rig.sink.damage.some((d) => d.drawable.id === 'd1'), 'the reload damages it');
  rig.sink.clear();
  /** @type {Document} */ (frame.contentDocument).getElementById('y').textContent = 'd';
  await microtasks();
  assert.deepEqual(rig.sink.damage.map((d) => d.drawable.id), ['d1'], 'the NEW document is observed');
});

test('an <img> that finishes loading damages its drawable (a <picture> source chosen after the snapshot, WPT privacy/picture-images-ignored); control: a load outside every drawable damages nothing', async t => {
  const rig = createRig({ html: '<div drawable id="d1"><picture><source srcset="/test/unit/snapshot-capture/assets/red.svg"><img id="p" width="40" height="20"></picture></div><img id="out" width="4" height="4">' });
  t.cleanup(observeMutations(rig.env, rig.record));
  const loaded = new Promise((ok) => rig.layerEl.querySelector('#p').addEventListener('load', ok, { once: true }));
  await loaded;
  await microtasks();
  assert.deepEqual(rig.sink.damage.map((d) => [d.cause, d.drawable.id]), [['mutation', 'd1']]);
  rig.sink.clear();
  const out = rig.layerEl.querySelector('#out');
  const outLoaded = new Promise((ok) => out.addEventListener('load', ok, { once: true }));
  out.src = '/test/unit/snapshot-capture/assets/red.svg';
  await outLoaded;
  await microtasks();
  assert.equal(rig.sink.damage.length, 0, 'not in a drawable');
});

test('an <img> whose picture on screen is still the right one (env.pictureWaits) damages nothing: not with its new src, nor when it has loaded; a failed load and any other change do', async t => {
  const rig = createRig({ html: '<div drawable id="d1"><img id="p" width="40" height="20"></div>' });
  const img = rig.layerEl.querySelector('#p');
  /** @type {Array<[string, boolean]>} */
  const asked = [];
  let waits = true;
  rig.env.pictureWaits = (/** @type {Element} */ el, /** @type {boolean} */ loaded) => { asked.push([el.id, loaded]); return waits; };
  t.cleanup(observeMutations(rig.env, rig.record));
  /** @param {string} src @param {string} type */
  const load = async (src, type) => { const done = new Promise((ok) => img.addEventListener(type, ok, { once: true })); img.src = src; await done; await microtasks(); };
  await load('/test/unit/snapshot-capture/assets/red.svg?a', 'load');
  assert.deepEqual(asked, [['p', false], ['p', true]]);
  assert.equal(rig.sink.damage.length, 0, 'the picture on screen is still the right one');
  await load('/test/unit/no-such-image.png', 'error');
  assert.deepEqual(rig.sink.damage.map((d) => [d.cause, d.drawable.id]), [['mutation', 'd1']], 'the broken image is drawn');
  rig.sink.clear();
  img.alt = 'x';
  await microtasks();
  assert.equal(rig.sink.damage.length, 1, 'another attribute');
  rig.sink.clear();
  waits = false;
  await load('/test/unit/snapshot-capture/assets/red.svg?b', 'load');
  assert.equal(rig.sink.damage.length, 2, 'the new address and the load');
  rig.sink.clear();
  await load('/test/unit/no-such-image.png?2', 'error');
  assert.equal(rig.sink.damage.length, 1, 'the new address alone: the failure was announced by it');
});

test('an <img> in the document of a frame damages the drawable of the frame when it has loaded (Firefox names the new address only then), unless its picture is still the right one', async t => {
  const rig = createRig({ html: '<div drawable id="d1"><iframe srcdoc="<img width=40 height=20>"></iframe></div>' });
  const frame = rig.layerEl.querySelector('iframe');
  await new Promise((ok) => { frame.onload = ok; });
  let waits = false;
  rig.env.pictureWaits = () => waits;
  t.cleanup(observeMutations(rig.env, rig.record));
  const img = frame.contentDocument.querySelector('img');
  const load = async (/** @type {string} */ src) => {
    img.src = src;
    await frames(1); // the change of the attribute, announced by the mutation of the frame's document
    rig.sink.clear();
    if (!img.complete) await new Promise((ok) => img.addEventListener('load', ok, { once: true }));
    await microtasks();
  };
  await load('/test/unit/snapshot-capture/assets/red.svg?delay=150');
  assert.deepEqual(rig.sink.damage.map((d) => [d.cause, d.drawable.id]), [['mutation', 'd1']]);
  waits = true;
  await load('/test/unit/snapshot-capture/assets/red.svg?delay=150&2');
  assert.equal(rig.sink.damage.length, 0);
});

test('a popover shown and hidden (no attribute changes) damages the drawable that contains it on each toggle (WPT privacy/popover-show-hide-background-image-ignored); control: a <details> toggle is announced by its open attribute alone, and a popover outside every drawable damages nothing', async t => {
  const rig = createRig({ html: '<div drawable id="d1" style="width:60px;height:40px"><div id="pop" popover="manual" style="display:block!important;position:static!important">x</div><details id="det"><summary>s</summary>t</details></div><div id="out" popover="manual">o</div>' });
  t.cleanup(observeMutations(rig.env, rig.record));
  const pop = rig.layerEl.querySelector('#pop');
  const toggled = (el) => new Promise((ok) => el.addEventListener('toggle', ok, { once: true }));
  let next = toggled(pop);
  pop.showPopover();
  await next;
  await microtasks();
  assert.deepEqual(rig.sink.damage.map((d) => [d.cause, d.drawable.id, d.rect]), [['mutation', 'd1', null]], 'shown: the whole drawable');
  rig.sink.clear();
  next = toggled(pop);
  pop.hidePopover();
  await next;
  await microtasks();
  assert.deepEqual(rig.sink.damage.map((d) => d.drawable.id), ['d1'], 'hidden: repainted again');
  rig.sink.clear();
  const det = rig.layerEl.querySelector('#det');
  next = toggled(det);
  det.open = true;
  await next;
  await microtasks();
  assert.equal(rig.sink.damage.length, 1, 'details: the attribute mutation only, not a second damage from its toggle event');
  rig.sink.clear();
  const out = rig.layerEl.querySelector('#out');
  next = toggled(out);
  out.showPopover();
  await next;
  await microtasks();
  out.hidePopover();
  assert.equal(rig.sink.damage.length, 0, 'not in a drawable');
});

test('a popover inside an open shadow root of a drawable damages that drawable when toggled, and stops doing so once unobserved (toggle is not composed: it never reaches the light tree); control: a light-tree listener does not see it', async t => {
  const rig = createRig({ html: '<div drawable id="d1" style="width:60px;height:40px"><span id="host"></span></div>' });
  const sr = rig.layerEl.querySelector('#host').attachShadow({ mode: 'open' });
  sr.innerHTML = '<div id="pop" popover="manual">x</div>';
  let lightSaw = 0;
  const light = () => { lightSaw++; };
  rig.layerEl.addEventListener('toggle', light, true);
  t.cleanup(() => rig.layerEl.removeEventListener('toggle', light, true));
  const stop = observeMutations(rig.env, rig.record);
  const pop = sr.querySelector('#pop');
  const toggled = () => new Promise((ok) => pop.addEventListener('toggle', ok, { once: true }));
  let next = toggled();
  pop.showPopover();
  await next;
  await microtasks();
  assert.equal(lightSaw, 0, 'control: the toggle event does not leave the shadow tree');
  assert.deepEqual(rig.sink.damage.map((d) => [d.drawable.id, d.rect]), [['d1', null]], 'shown: the drawable of the shadow host');
  rig.sink.clear();
  stop();
  next = toggled();
  pop.hidePopover();
  await next;
  await microtasks();
  assert.equal(rig.sink.damage.length, 0, 'unobserved: nothing');
});

test('an SVG resource outside every drawable that changes, or a subtree holding one that is added or removed, repaints every drawable of the canvas (a drawable draws the resources of its canvas by reference); control: other changes outside the drawables paint nothing', async t => {
  const defs = '<svg id="defs" width="0" height="0"><linearGradient id="g"><stop id="stop" stop-color="red"/></linearGradient><g id="plain"><rect/></g></svg>';
  const rig = createRig({ html: defs + PAGE });
  t.cleanup(observeMutations(rig.env, rig.record));
  const ids = () => rig.sink.damage.map((d) => d.drawable.id).sort().join();
  rig.layerEl.querySelector('#plain rect').setAttribute('width', '5');
  const extra = document.createElement('div');
  rig.layerEl.append(extra);
  await microtasks();
  assert.equal(ids(), '', 'control: an SVG element that is no resource, and a plain element, outside the drawables');
  rig.layerEl.querySelector('#stop').setAttribute('stop-color', 'green');
  await microtasks();
  assert.equal(ids(), 'd1,d2', 'a gradient stop changed');
  rig.sink.clear();
  rig.layerEl.querySelector('#defs').remove();
  await microtasks();
  assert.equal(ids(), 'd1,d2', 'the subtree holding the gradient left the canvas');
});
