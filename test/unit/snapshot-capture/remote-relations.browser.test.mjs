// A drawable whose style depends on an element outside the canvas and outside its ancestors, through :has() or a sibling combinator (~, +). The snapshot is a clone
// of the drawable under empty shells of its ancestors (snapshot/capture), so a rule that needs another part of the page has nothing to match in the clone: the canvas
// shows the drawable without that rule, while the page (and a native implementation, which paints the real element) applies it. Found 2026-12-22 during the startup
// drops work. The "control" tests use relations that stay inside the clone and must pass; the others describe the open defect and fail until it is fixed.
import { test, assert, sleep } from '/test/unit/lib/t.js';
import { inst } from '../api-core/_real.mjs';
import { hasTokens } from '/src/util/selector-rewrite.js';

const RED = '255,0,0';
const BLUE = '0,0,255';
const CANVAS = '<canvas content="drawable" width="200" height="100" style="display:block;width:200px;height:100px"><div id="d" drawable style="width:200px;height:100px"><i class="x"></i></div></canvas>';

/**
 * Page CSS `css` (#d is red unless a rule says otherwise) and markup `around`, in which `@CANVAS@` stands for the canvas; returns what each paint drew at the centre.
 * @param {any} t @param {string} css @param {string} around
 */
async function scene(t, css, around) {
  const i = inst(t);
  const style = document.createElement('style');
  style.textContent = `#d{background:rgb(255,0,0)}${css}`;
  document.head.append(style);
  const box = document.createElement('div');
  box.innerHTML = around.replace('@CANVAS@', CANVAS);
  t.cleanup(() => { style.remove(); box.remove(); });
  document.body.append(box);
  const c = /** @type {HTMLCanvasElement} */ (box.querySelector('canvas'));
  const d = /** @type {HTMLElement} */ (box.querySelector('#d'));
  /** @type {string[]} */
  const painted = [];
  c.onpaint = () => {
    const ctx = /** @type {any} */ (c.getContext('2d'));
    ctx.clearRect(0, 0, 200, 100);
    ctx.drawElementImage(d, 0, 0);
    painted.push(Array.from(/** @type {Uint8ClampedArray} */ (ctx.getImageData(100, 50, 1, 1).data.slice(0, 3))).join());
  };
  c.requestPaint();
  await i.whenPainted(c);
  await sleep(300);
  return { box, d, painted, page: () => getComputedStyle(d).backgroundColor };
}

test('control: :has() that looks inside the drawable is drawn', async (t) => {
  const s = await scene(t, '#d:has(.x){background:rgb(0,0,255)}', '<div class="stage">@CANVAS@</div>');
  assert.equal(s.page(), 'rgb(0, 0, 255)', 'the page applies the rule');
  assert.equal(s.painted.at(-1), BLUE);
});

test('control: a class on an ancestor of the canvas is drawn', async (t) => {
  const s = await scene(t, '.stage.on #d{background:rgb(0,0,255)}', '<div class="stage on">@CANVAS@</div>');
  assert.equal(s.painted.at(-1), BLUE);
});

test('defect: body:has(#k:checked) #d (a checkbox elsewhere on the page) is drawn at the first paint', async (t) => {
  const s = await scene(t, 'body:has(#k:checked) #d{background:rgb(0,0,255)}', '<input type="checkbox" id="k" checked><div class="stage">@CANVAS@</div>');
  assert.equal(s.page(), 'rgb(0, 0, 255)', 'the page applies the rule');
  assert.equal(s.painted.at(-1), BLUE, 'the canvas applies it too');
});

test('defect: a general sibling of an ancestor (#k:checked ~ .stage #d) is drawn at the first paint', async (t) => {
  const s = await scene(t, '#k:checked ~ .stage #d{background:rgb(0,0,255)}', '<input type="checkbox" id="k" checked><div class="stage">@CANVAS@</div>');
  assert.equal(s.page(), 'rgb(0, 0, 255)');
  assert.equal(s.painted.at(-1), BLUE);
});

test('defect: an adjacent sibling of an ancestor (.panel.open + .stage #d) is drawn at the first paint', async (t) => {
  const s = await scene(t, '.panel.open + .stage #d{background:rgb(0,0,255)}', '<div class="panel open"></div><div class="stage">@CANVAS@</div>');
  assert.equal(s.page(), 'rgb(0, 0, 255)');
  assert.equal(s.painted.at(-1), BLUE);
});

test('defect: an ancestor that :has() a sibling of the canvas (.stage:has(> .bar.on) #d) is drawn at the first paint', async (t) => {
  const s = await scene(t, '.stage:has(> .bar.on) #d{background:rgb(0,0,255)}', '<div class="stage"><div class="bar on"></div>@CANVAS@</div>');
  assert.equal(s.page(), 'rgb(0, 0, 255)');
  assert.equal(s.painted.at(-1), BLUE);
});

test('defect: body:has() of an element deep inside another part of the page (no stub holds it) is drawn at the first paint', async (t) => {
  const s = await scene(t, 'body:has(header .k.on) #d{background:rgb(0,0,255)}', '<header><nav><span class="k on"></span></nav></header><div class="stage">@CANVAS@</div>');
  assert.equal(s.page(), 'rgb(0, 0, 255)');
  assert.equal(s.painted.at(-1), BLUE);
});

test('the :has() answered by the page keeps its specificity: a later rule of the same specificity still wins, in the page and in the canvas', async (t) => {
  // .w:has(.k) #d and .w.v #d are both (1,2,0): the later one wins; a marker that added specificity would make the :has() rule win in the canvas
  const s = await scene(t, '.w:has(.k) #d{background:rgb(0,0,255)}.w.v #d{background:rgb(0,255,0)}', '<div class="w v"><header><i class="k"></i></header><div class="stage">@CANVAS@</div></div>');
  assert.equal(s.page(), 'rgb(0, 255, 0)');
  assert.equal(s.painted.at(-1), '0,255,0');
});

test('defect: checking the remote checkbox after the first paint (a click: input and change events) repaints the canvas with the new style, without requestPaint', async (t) => {
  // setting .checked from script fires no event and no mutation: nothing tells the polyfill (a known limit)
  const s = await scene(t, 'body:has(#k:checked) #d{background:rgb(0,0,255)}', '<header><label><input type="checkbox" id="k"></label></header><div class="stage">@CANVAS@</div>');
  assert.equal(s.painted.at(-1), RED, 'unchecked: red, as on the page');
  /** @type {HTMLInputElement} */ (s.box.querySelector('#k')).click();
  await sleep(600);
  assert.equal(s.page(), 'rgb(0, 0, 255)');
  assert.equal(s.painted.at(-1), BLUE, 'the change outside the canvas reached it');
});

test('a class toggled deep in another part of the page that a :has() of an ancestor tests repaints the canvas', async (t) => {
  const s = await scene(t, 'body:has(nav .k.on) #d{background:rgb(0,0,255)}', '<header><nav><span class="k"></span></nav></header><div class="stage">@CANVAS@</div>');
  assert.equal(s.painted.at(-1), RED);
  /** @type {HTMLElement} */ (s.box.querySelector('.k')).classList.add('on');
  await sleep(600);
  assert.equal(s.painted.at(-1), BLUE);
});

test('a sibling of an ancestor that a sibling selector tests, changed after the first paint, repaints the canvas', async (t) => {
  const s = await scene(t, '.panel.open + .stage #d{background:rgb(0,0,255)}', '<div class="panel"></div><div class="stage">@CANVAS@</div>');
  assert.equal(s.painted.at(-1), RED);
  /** @type {HTMLElement} */ (s.box.querySelector('.panel')).classList.add('open');
  await sleep(600);
  assert.equal(s.painted.at(-1), BLUE);
});

test('control: a change elsewhere on the page that no :has() and no sibling selector can see builds nothing again', async (t) => {
  const s = await scene(t, 'body:has(nav .k.on) #d{background:rgb(0,0,255)}.panel.open + .stage #d{color:rgb(1,2,3)}', '<header><nav><span class="k"></span><b class="other"></b></nav></header><div class="panel"></div><div class="stage">@CANVAS@</div>');
  const before = s.painted.length;
  /** @type {HTMLElement} */ (s.box.querySelector('.other')).classList.add('on');
  /** @type {HTMLElement} */ (s.box.querySelector('.panel')).dataset.x = '1';
  await sleep(600);
  assert.equal(s.painted.length, before, 'no paint after the change');
});

test('hasTokens answers each argument as :has() does, and skips an element its subject does not select', async (t) => {
  const box = document.createElement('div');
  box.innerHTML = '<section class="a"><p class="s"><b class="k"></b></p><i class="n"></i><u></u></section>';
  document.body.append(box);
  t.cleanup(() => box.remove());
  const sec = /** @type {Element} */ (box.querySelector('section')), p = /** @type {Element} */ (box.querySelector('p'));
  // `.a .k`: the .a must be inside the element too (a plain querySelector would find it outside); `:scope` arguments, lists and sibling arguments go through :has()
  const args = ['.k', '.a .k', '.s .k', '> .s', '> .k', '~ .n', '+ .n', '+ u', '.x, .k', ':scope > .s', 'b:not(.k)'];
  for (const el of [sec, p]) {
    const want = args.map((a, i) => (el.matches(`:has(${a})`) ? `h${i}` : '')).filter(Boolean).join(' ');
    assert.equal(hasTokens(el, args), want, el.tagName);
  }
  assert.equal(hasTokens(p, ['.k', '.k'], ['section', 'p.s']), 'h1', 'the first argument is not asked of a <p>');
  assert.equal(hasTokens(p, ['.k'], ['p..s']), 'h0', 'a subject the browser refuses filters nothing');
});
