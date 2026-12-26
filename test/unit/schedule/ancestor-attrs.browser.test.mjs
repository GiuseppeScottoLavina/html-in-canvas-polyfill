// A class / data-theme / custom-property change on the canvas or on an ANCESTOR of it must repaint the tile (the clone carries shells of those ancestors).
import { test, assert } from '/test/unit/lib/t.js';
import { inst, sleep } from '../api-core/_real.mjs';

const canvasOf = (/** @type {HTMLElement} */ w) => /** @type {HTMLCanvasElement} */ (w.querySelector('canvas'));
const CASES = /** @type {Array<[string, string, (w: HTMLElement) => void, (w: HTMLElement) => void]>} */ ([
  ['class on the wrapper', '.wrap.on #d{background:rgb(0,0,255)}', (w) => w.classList.add('on'), (w) => w.classList.remove('on')],
  ['class on body', 'body.on #d{background:rgb(0,0,255)}', () => document.body.classList.add('on'), () => document.body.classList.remove('on')],
  ['class on html', 'html.on #d{background:rgb(0,0,255)}', () => document.documentElement.classList.add('on'), () => document.documentElement.classList.remove('on')],
  ['data-theme on html', 'html[data-theme="dark"] #d{background:rgb(0,0,255)}', () => document.documentElement.setAttribute('data-theme', 'dark'), () => document.documentElement.removeAttribute('data-theme')],
  ['inline custom property on the wrapper', '#d{background:var(--c, rgb(255,0,0))}', (w) => w.style.setProperty('--c', 'rgb(0,0,255)'), (w) => w.style.removeProperty('--c')],
  ['inline custom property on body', '#d{background:var(--c, rgb(255,0,0))}', () => document.body.style.setProperty('--c', 'rgb(0,0,255)'), () => document.body.style.removeProperty('--c')],
  ['lang attribute on the wrapper', '.wrap[lang="xx"] #d{background:rgb(0,0,255)}', (w) => w.setAttribute('lang', 'xx'), (w) => w.removeAttribute('lang')],
  ['class on the canvas', 'canvas.on #d{background:rgb(0,0,255)}', (w) => canvasOf(w).classList.add('on'), (w) => canvasOf(w).classList.remove('on')],
  ['an attribute that a rule tests on the canvas', 'canvas[data-mode=b] #d{background:rgb(0,0,255)}', (w) => { canvasOf(w).dataset.mode = 'b'; }, (w) => { canvasOf(w).dataset.mode = 'c'; }],
  ['the colour of the canvas (its own class)', 'canvas{color:rgb(255,0,0)}canvas.on{color:rgb(0,0,255)}#d{background:currentColor}', (w) => canvasOf(w).classList.add('on'), (w) => canvasOf(w).classList.remove('on')],
  ['inline custom property on the canvas', '#d{background:var(--c, rgb(255,0,0))}', (w) => canvasOf(w).style.setProperty('--c', 'rgb(0,0,255)'), (w) => canvasOf(w).style.removeProperty('--c')],
]);

for (const [name, css, on, off] of CASES) {
  test(`ancestor attributes: ${name} repaints the tile`, async t => {
    const i = inst(t);
    const style = document.createElement('style');
    style.textContent = `#d{background:rgb(255,0,0)}${css}`;
    document.head.append(style);
    const wrap = document.createElement('div');
    wrap.className = 'wrap';
    wrap.innerHTML = '<div><canvas content="drawable" width="200" height="100" style="display:block;width:200px;height:100px"><div id="d" drawable style="width:200px;height:100px"></div></canvas></div>';
    document.body.append(wrap);
    t.cleanup(() => { off(wrap); style.remove(); wrap.remove(); });
    const c = /** @type {HTMLCanvasElement} */ (wrap.querySelector('canvas'));
    const d = wrap.querySelector('#d');
    c.onpaint = () => /** @type {any} */ (c.getContext('2d')).drawElementImage(d, 0, 0);
    c.requestPaint();
    await i.whenPainted(c);
    await sleep(500);
    const px = () => Array.from(/** @type {CanvasRenderingContext2D} */ (c.getContext('2d')).getImageData(100, 50, 1, 1).data.slice(0, 3));
    assert.deepEqual(px(), [255, 0, 0], 'precondition: red tile');
    on(wrap);
    await sleep(800);
    assert.deepEqual(px(), [0, 0, 255], 'the tile follows the ancestor change');
    off(wrap);
    await sleep(800);
    assert.deepEqual(px(), [255, 0, 0], 'and follows it back');
  });
}

// The state of a control outside the canvas, changed with no event of its own: a radio switched off by another of its group, a form reset by its button.
for (const [name, css] of /** @type {Array<[string, string]>} */ ([
  ['a sibling of an ancestor', '#s1:checked ~ .box #d{background:rgb(0,0,255)}'],
  ['the argument of a :has()', '.wrap:has(#s1:checked) #d{background:rgb(0,0,255)}'],
])) {
  test(`ancestor state: ${name} follows a radio switched off by another, and a reset`, async (t) => {
    const i = inst(t);
    const wrap = document.createElement('form');
    wrap.className = 'wrap';
    wrap.innerHTML = `<style>#d{background:rgb(255,0,0)}${css}</style><input id="s1" type="radio" name="s" checked><p><input id="s2" type="radio" name="s"><button type="reset">Reset</button></p>`
      + '<div class="box"><canvas content="drawable" width="200" height="100" style="display:block;width:200px;height:100px"><div id="d" drawable style="width:200px;height:100px"></div></canvas></div>';
    document.body.append(wrap);
    t.cleanup(() => wrap.remove());
    const c = /** @type {HTMLCanvasElement} */ (wrap.querySelector('canvas'));
    c.onpaint = () => /** @type {any} */ (c.getContext('2d')).drawElementImage(wrap.querySelector('#d'), 0, 0);
    c.requestPaint();
    await i.whenPainted(c);
    await sleep(500);
    const px = () => Array.from(/** @type {CanvasRenderingContext2D} */ (c.getContext('2d')).getImageData(100, 50, 1, 1).data.slice(0, 3));
    assert.deepEqual(px(), [0, 0, 255], 'precondition: the first radio is on');
    /** @type {HTMLElement} */ (wrap.querySelector('#s2')).click();
    await sleep(600);
    assert.deepEqual(px(), [255, 0, 0], 'the first radio is off');
    /** @type {HTMLElement} */ (wrap.querySelector('button')).click();
    await sleep(600);
    assert.deepEqual(px(), [0, 0, 255], 'the reset turned it on again');
  });
}

// WPT onpaint 'canvas ancestor changes': a change that restyles only the ancestor paints nothing in the canvas, and natively fires no paint event. The control (same
// page, a rule that reaches the drawable through inheritance) must fire one.
for (const [name, css, reaches] of /** @type {Array<[string, string, boolean]>} */ ([
  ['a class that restyles only the wrapper (its own background)', '.wrap.on{background:rgb(0,128,0)}', false],
  ['an attribute nothing tests', '', false],
  ['control: a class whose rule sets an inherited property of the wrapper (color)', '.wrap.on{color:rgb(0,0,255)}', true],
  ['control: a class tested above the drawable', '.wrap.on #d{outline:1px solid red}', true],
])) {
  test(`ancestor attributes: ${name} ${reaches ? 'fires a paint' : 'fires no paint'}`, async (t) => {
    const i = inst(t);
    const style = document.createElement('style');
    style.textContent = `#d{background:rgb(255,0,0)}${css}`;
    document.head.append(style);
    const wrap = document.createElement('div');
    wrap.className = 'wrap';
    wrap.innerHTML = '<canvas content="drawable" width="200" height="100" style="display:block;width:200px;height:100px"><div id="d" drawable style="width:200px;height:100px">text</div></canvas>';
    document.body.append(wrap);
    t.cleanup(() => { style.remove(); wrap.remove(); });
    const c = /** @type {HTMLCanvasElement} */ (wrap.querySelector('canvas'));
    let paints = 0;
    c.onpaint = () => { paints++; /** @type {any} */ (c.getContext('2d')).drawElementImage(wrap.querySelector('#d'), 0, 0); };
    c.requestPaint();
    await i.whenPainted(c);
    await sleep(400);
    paints = 0;
    if (css) wrap.classList.add('on'); else wrap.setAttribute('data-unused', '1');
    await sleep(400);
    assert.equal(paints, reaches ? 1 : 0);
  });
}

// The same for the canvas: an app moves, clips or fades its canvas in every frame of an animation.
for (const [name, write, reaches] of /** @type {Array<[string, (c: HTMLCanvasElement) => void, boolean]>} */ ([
  ['an inline style that places, clips and fades the canvas', (c) => Object.assign(c.style, { transform: 'translateX(3px)', clipPath: 'inset(0 0 4px)', opacity: '0.9', objectFit: 'cover' }), false],
  ['a class nothing tests', (c) => c.classList.add('unused'), false],
  ['control: an inline colour', (c) => { c.style.color = 'rgb(0,0,255)'; }, true],
])) {
  test(`canvas attributes: ${name} ${reaches ? 'fires a paint' : 'fires no paint'}`, async (t) => {
    const i = inst(t);
    const wrap = document.createElement('div');
    wrap.innerHTML = '<canvas content="drawable" width="200" height="100" style="display:block;width:200px;height:100px"><div id="d" drawable style="width:200px;height:100px">text</div></canvas>';
    document.body.append(wrap);
    t.cleanup(() => wrap.remove());
    const c = canvasOf(wrap);
    let paints = 0;
    c.onpaint = () => { paints++; /** @type {any} */ (c.getContext('2d')).drawElementImage(wrap.querySelector('#d'), 0, 0); };
    c.requestPaint();
    await i.whenPainted(c);
    await sleep(400);
    paints = 0;
    write(c);
    await sleep(400);
    assert.equal(paints, reaches ? 1 : 0);
  });
}

// DomLoom wrote `data-draws` again, with the same value, on an ancestor of two canvases whose selectors test it (BoilieLab, iPad Pro): both were built again at
// every page change. Natively a write of the same value restyles nothing. The control writes another value.
for (const [name, value, expected] of /** @type {Array<[string, string, boolean]>} */ ([
  ['an attribute that a selector tests, written with the value it had,', 'a b', false],
  ['control: the same attribute written with another value', 'a', true],
])) {
  test(`ancestor attributes: ${name} ${expected ? 'builds and fires a paint' : 'builds nothing and fires no paint'}`, async (t) => {
    const i = inst(t);
    const style = document.createElement('style');
    style.textContent = '#d{background:rgb(255,0,0)} .wrap[data-draws~=b] #d{background:rgb(0,0,255)}';
    document.head.append(style);
    const wrap = document.createElement('div');
    wrap.className = 'wrap';
    wrap.setAttribute('data-draws', 'a b');
    wrap.innerHTML = '<canvas content="drawable" width="200" height="100" style="display:block;width:200px;height:100px"><div id="d" drawable style="width:200px;height:100px">text</div></canvas>';
    document.body.append(wrap);
    t.cleanup(() => { style.remove(); wrap.remove(); });
    const c = /** @type {HTMLCanvasElement} */ (wrap.querySelector('canvas'));
    const d = wrap.querySelector('#d');
    let paints = 0;
    c.onpaint = () => { paints++; /** @type {any} */ (c.getContext('2d')).drawElementImage(d, 0, 0); };
    c.requestPaint();
    await i.whenPainted(c);
    await sleep(500);
    const tiles = () => /** @type {any} */ (i.report().canvases[0].stats.snapshot).tiles;
    const p0 = paints, t0 = tiles();
    wrap.setAttribute('data-draws', value);
    await sleep(600);
    assert.equal(tiles() > t0, expected, `tiles ${t0} -> ${tiles()}`);
    assert.equal(paints > p0, expected, `paints ${p0} -> ${paints}`);
  });
}

test('ancestor attributes: a class whose rules only set view-transition-* repaints nothing; next to a rule that paints, or in one with another property, it does', async t => {
  const i = inst(t);
  const style = document.createElement('style');
  style.textContent = 'html.swap .vt{view-transition-name:page}html.swap .vt2{view-transition-name:a;view-transition-class:b}html.mixed #d{view-transition-name:x;color:rgb(1,2,3)}';
  document.head.append(style);
  const c = document.createElement('canvas');
  c.setAttribute('content', 'drawable');
  c.innerHTML = '<div id="d" drawable style="width:100px;height:50px">x</div>';
  document.body.append(c);
  const html = document.documentElement;
  t.cleanup(() => { html.classList.remove('swap', 'mixed'); style.remove(); c.remove(); });
  let paints = 0;
  c.onpaint = () => { paints++; /** @type {any} */ (c.getContext('2d')).drawElementImage(c.firstElementChild, 0, 0); };
  c.requestPaint();
  await i.whenPainted(c);
  await sleep(500);
  const before = paints;
  html.classList.add('swap');
  await sleep(400);
  html.classList.remove('swap');
  await sleep(400);
  assert.equal(paints, before, 'only view-transition-*: no paint');
  html.classList.add('mixed');
  await sleep(500);
  assert.ok(paints > before, 'a rule that also sets a color: painted');
});
