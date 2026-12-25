// A script write to a form control's state (range.value, checked, selectedIndex, option.selected, textarea.value, stepUp, valueAsNumber, indeterminate, form.reset())
// repaints the control (observers/control-state.js). That state reflects no attribute, so no MutationObserver record announces it: before the observer a slider set by
// script kept its old thumb wherever no other damage covered it (the CRT gallery's Glow slider showed two thumbs after the Monitor and Arcade presets).
// Oracle: the canvas after the write equals a full rebuild of the drawable (an attribute change on it), and (positive control) the write is visible: the canvas
// before the write differs from that rebuild.
import { test, assert } from '/test/unit/lib/t.js';
import { inst, sleep } from '../api-core/_real.mjs';

const FORM = '<form id="f" drawable style="width:236px;padding:8px;background:#fff;color:#000;font:14px/18px sans-serif;accent-color:#0a6">'
  + '<input id="range" type="range" min="0" max="100" value="70" style="display:block;width:220px;margin:4px 0">'
  + '<input id="text" value="first" style="display:block;width:200px">'
  + '<input id="check" type="checkbox" checked><input id="r1" type="radio" name="g" checked><input id="r2" type="radio" name="g">'
  + '<select id="sel" style="display:block;width:120px"><option>Arcade</option><option>Monitor</option></select>'
  + '<textarea id="ta" rows="2" style="display:block;width:200px">one</textarea>'
  + '<input id="num" type="number" value="5" style="display:block;width:80px"></form>';

/** @param {any} t */
async function rig(t) {
  const i = inst(t);
  const host = document.createElement('div');
  host.innerHTML = `<canvas content="drawable" width="260" height="260" style="width:260px;height:260px">${FORM}</canvas>`;
  document.body.append(host);
  t.cleanup(() => host.remove());
  const c = /** @type {HTMLCanvasElement} */ (host.querySelector('canvas'));
  const ctx = /** @type {any} */ (c.getContext('2d'));
  const form = /** @type {HTMLFormElement} */ (host.querySelector('#f'));
  let paints = 0;
  c.onpaint = () => { paints++; ctx.reset(); ctx.drawElementImage(form, 0, 0); };
  c.requestPaint();
  await i.whenPainted(c);
  /** settled: no paint for 250 ms (bounded: 3 s) */
  const settle = async () => {
    for (let k = 0; k < 30; k++) { const n = paints; await sleep(250); if (n === paints) return; }
  };
  await settle();
  const pixels = () => ctx.getImageData(0, 0, c.width, c.height).data;
  // a tile that cuts a control renders its antialiased edges up to 17 levels off a whole tile (measured: the radio rings beside the checkbox's tile); a stale
  // control differs by far more (a thumb, a check mark, a glyph: over 100 levels), so a pixel counts above 32 levels in a channel
  /** @param {Uint8ClampedArray} a @param {Uint8ClampedArray} b @returns {number} */
  const differing = (a, b) => { let n = 0; for (let k = 0; k < a.length; k += 4) if (Math.abs(a[k] - b[k]) > 32 || Math.abs(a[k + 1] - b[k + 1]) > 32 || Math.abs(a[k + 2] - b[k + 2]) > 32) n++; return n; };
  let serial = 0;
  /** a whole rebuild of the drawable: what the canvas must show */
  const truth = async () => { form.setAttribute('data-truth', String(++serial)); await settle(); return pixels(); };
  await truth();
  const $ = (/** @type {string} */ id) => /** @type {any} */ (form.querySelector(`#${id}`));
  return { $, form, pixels, differing, settle, truth, paints: () => paints };
}

/** @type {Array<[string, (q: (id: string) => any, form: HTMLFormElement) => void]>} */
const WRITES = [
  ['range.value', ($) => { $('range').value = '20'; }],
  ['range.valueAsNumber', ($) => { $('range').valueAsNumber = 95; }],
  ['input.value (text)', ($) => { $('text').value = 'second value'; }],
  ['checkbox.checked', ($) => { $('check').checked = false; }],
  ['checkbox.indeterminate', ($) => { $('check').indeterminate = true; }],
  ['radio.checked (the other radio of the group unchecks)', ($) => { $('r2').checked = true; }],
  ['select.selectedIndex', ($) => { $('sel').selectedIndex = 1; }],
  ['select.value', ($) => { $('sel').value = 'Arcade'; }],
  ['option.selected', ($) => { $('sel').options[1].selected = true; }],
  ['textarea.value', ($) => { $('ta').value = 'two\nlines'; }],
  ['input.stepUp()', ($) => { $('num').stepUp(40); }],
  ['input.setRangeText()', ($) => { $('text').setRangeText('WIDE TEXT', 0, 6); }],
  ['form.reset()', (_, form) => { form.reset(); }],
];

test('a script write to a control\'s state repaints it: the canvas equals a full rebuild after each write', async (t) => {
  const r = await rig(t);
  /** @type {string[]} */
  const stale = [];
  /** @type {string[]} */
  const invisible = [];
  for (const [name, write] of WRITES) {
    const before = r.pixels();
    write(r.$, r.form);
    await r.settle();
    const after = r.pixels();
    const want = await r.truth();
    if (r.differing(before, want) < 20) invisible.push(name);
    const off = r.differing(after, want);
    if (off > 0) stale.push(`${name}: ${off} px`);
  }
  assert.ok(invisible.length === 0, `positive control: every write changes the picture (else the comparison proves nothing); unchanged: ${invisible.join('; ')}`);
  assert.ok(stale.length === 0, `the canvas shows each write without any other damage; stale: ${stale.join('; ')}`);
}, { timeout: 60000 });

/** A form taller than a tile, so that a control repaints only by a damage of its own; `wrap`: how the form and the canvas lie. @param {any} t @param {'inside'|'around'|'shadow'} wrap */
async function tall(t, wrap) {
  const i = inst(t);
  const controls = '<input id="k" type="checkbox" style="top:10px"><input id="r1" type="radio" name="g" checked style="top:250px"><input id="r2" type="radio" name="g" style="top:500px"><button id="go" type="reset" style="top:750px">Reset</button>';
  const css = '<style>.box{position:relative;width:200px;height:800px;background:#fff}.box>*{position:absolute;left:10px;margin:0}input{appearance:none;width:24px;height:24px;border:2px solid #333}input:checked{background:#06c}</style>';
  const canvas = (/** @type {string} */ html) => `<canvas content="drawable" width="200" height="800" style="width:200px;height:800px">${html}</canvas>`;
  const host = document.createElement('div');
  host.innerHTML = wrap === 'around' ? `${css}<form>${canvas(`<div class="box" drawable>${controls}</div>`)}</form>`
    : wrap === 'inside' ? css + canvas(`<form class="box" drawable>${controls}</form>`) : canvas('<div id="shadow" drawable style="width:200px;height:800px"></div>');
  if (wrap === 'shadow') /** @type {Element} */ (host.querySelector('#shadow')).attachShadow({ mode: 'open' }).innerHTML = `${css}<form class="box">${controls}</form>`;
  document.body.append(host);
  t.cleanup(() => host.remove());
  const c = /** @type {HTMLCanvasElement} */ (host.querySelector('canvas'));
  const ctx = /** @type {any} */ (c.getContext('2d'));
  const drawable = /** @type {Element} */ (c.firstElementChild);
  let paints = 0;
  c.onpaint = () => { paints++; ctx.reset(); ctx.drawElementImage(drawable, 0, 0); };
  c.requestPaint();
  await i.whenPainted(c);
  const settle = async () => { for (let k = 0; k < 30; k++) { const n = paints; await sleep(200); if (n === paints) return; } };
  await settle();
  const root = /** @type {ParentNode} */ (wrap === 'shadow' ? drawable.shadowRoot : host);
  const $ = (/** @type {string} */ id) => /** @type {any} */ (root.querySelector(`#${id}`));
  /** is the mark of a control drawn (its centre)? */
  const marked = (/** @type {string} */ id) => { const y = parseInt($(id).style.top, 10) + 14; const [r, , b] = ctx.getImageData(24, y, 1, 1).data; return b > 150 && r < 100; };
  return { $, settle, marks: () => ['k', 'r1', 'r2'].filter(marked).join(), paints: () => paints };
}

for (const wrap of /** @type {const} */ (['inside', 'around', 'shadow'])) {
  test(`a radio switched off by a choice and a form cleared by its reset button are drawn again (the form ${wrap === 'inside' ? 'is drawn' : wrap === 'around' ? 'lies around the canvas' : 'lies in a shadow tree'})`, async (t) => {
    const r = await tall(t, wrap);
    assert.equal(r.marks(), 'r1');
    r.$('r2').click();
    await r.settle();
    assert.equal(r.marks(), 'r2', 'the first radio lost its mark');
    r.$('k').click();
    await r.settle();
    assert.equal(r.marks(), 'k,r2');
    r.$('go').click();
    await r.settle();
    assert.equal(r.$('r1').checked, true, 'the form is reset');
    assert.equal(r.marks(), 'r1', 'and drawn so');
  }, { timeout: 20000 });
}

test('a write that leaves the state as it was repaints nothing (no paint event)', async (t) => {
  const r = await rig(t);
  const n = r.paints();
  r.$('range').value = '70';
  r.$('check').checked = true;
  r.$('sel').selectedIndex = 0;
  r.$('text').value = 'first';
  await sleep(400);
  assert.equal(r.paints(), n, 'no paint after writes of the current state');
  r.$('range').value = '10';
  await r.settle();
  assert.ok(r.paints() > n, 'positive control: a write that changes the state paints');
}, { timeout: 20000 });
