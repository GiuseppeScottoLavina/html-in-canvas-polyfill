// A drawable INSIDE the open shadow root of a canvas child is eligible for drawing (whatwg/html#11588: a drawable element, not closed-shadow-hidden from the canvas, whose
// nearest canvas ancestor in the flat tree is the canvas), as in Chrome Canary 160: it has its own snapshot, default size and canvas transform, it is listed in
// changedElements, it is hit where it is drawn (document.elementFromPoint retargets to its host; the shadow root's own elementFromPoint names it), and the snapshot of
// its host leaves it out, as it leaves out a nested light-DOM drawable. Inside a CLOSED shadow root it is not eligible (closed-shadow-hidden): drawing it throws.
import { test, assert } from '/test/unit/lib/t.js';
import { install } from '/src/index.js';

const raf = () => new Promise((r) => requestAnimationFrame(r));
const frames = async (/** @type {number} */ n) => { for (let i = 0; i < n; i++) await raf(); };
const RED = '255,0,0,255';
const WHITE = '255,255,255,255';

/** @param {any} t @param {'open'|'closed'} [mode] */
async function setup(t, mode = 'open') {
  const installed = install();
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:0;top:0';
  box.innerHTML = '<canvas id="sd-c" width="200" height="100" content="drawable" style="display:block;width:200px;height:100px">'
    + '<sd-host id="sd-h" drawable style="display:block;width:200px;height:100px;background:white"></sd-host></canvas>';
  document.body.append(box);
  t.cleanup(() => { installed.uninstall(); box.remove(); });
  const canvas = /** @type {HTMLCanvasElement} */ (box.querySelector('#sd-c'));
  const host = /** @type {HTMLElement} */ (box.querySelector('#sd-h'));
  const root = host.attachShadow({ mode });
  root.innerHTML = '<div id="sd-in" drawable style="width:50px;height:20px;background:red">in</div>';
  const inner = /** @type {HTMLElement} */ (root.getElementById('sd-in'));
  /** @type {string[][]} */
  const changed = [];
  canvas.onpaint = (e) => { changed.push([.../** @type {any} */ (e).changedElements].map((el) => el.id)); };
  canvas.requestPaint();
  await installed.whenPainted(canvas);
  await frames(4);
  const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }));
  const r = canvas.getBoundingClientRect();
  /** @param {number} x @param {number} y */
  const px = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data).join(',');
  return { installed, canvas, host, root, inner, ctx, px, changed, at: (/** @type {number} */ x, /** @type {number} */ y) => [r.left + x, r.top + y] };
}

test('a drawable in an open shadow root of a canvas child is eligible: its own snapshot, default size and canvas transform', async (t) => {
  const { canvas, inner, ctx, px } = await setup(t);
  ctx.drawElementImage(inner, 100, 50);
  assert.equal(px(110, 55), RED, 'drawn at (100, 50)');
  const size = /** @type {any} */ (canvas).getElementImageDefaultSize(inner);
  assert.deepEqual([size.width, size.height], [50, 20]);
  const m = /** @type {any} */ (canvas).getElementTransform(inner);
  assert.deepEqual([m.e, m.f], [100, 50]);
});

test('the snapshot of its host leaves it out, as it leaves out a nested light-DOM drawable', async (t) => {
  const { host, ctx, px } = await setup(t);
  ctx.drawElementImage(host, 0, 0);
  assert.equal(px(10, 5), WHITE, 'where the inner drawable lays out, the host shows its own background');
});

test('it is hit where it is drawn, not where it lays out', async (t) => {
  const { host, root, inner, ctx, at } = await setup(t);
  ctx.drawElementImage(inner, 100, 50);
  const [x, y] = at(110, 55);
  assert.equal(root.elementFromPoint(x, y), inner, 'the shadow root names it');
  assert.equal(document.elementFromPoint(x, y), host, 'the document retargets to its host');
  const [lx, ly] = at(10, 5);
  assert.notEqual(root.elementFromPoint(lx, ly), inner, 'not at its layout position');
});

test('a change inside it lists it in changedElements', async (t) => {
  const { inner, changed } = await setup(t);
  const before = changed.length;
  inner.style.background = 'blue';
  for (let i = 0; i < 30 && changed.length === before; i++) await raf();
  assert.ok(changed.slice(before).some((ids) => ids.includes('sd-in')), JSON.stringify(changed.slice(before)));
});

test('a drawable added to the open shadow root later becomes eligible', async (t) => {
  const { canvas, root, ctx, px } = await setup(t);
  const late = document.createElement('div');
  late.id = 'sd-late';
  late.setAttribute('drawable', '');
  late.style.cssText = 'width:40px;height:10px;background:red';
  root.append(late);
  canvas.requestPaint();
  let drawn = 'none';
  for (let i = 0; i < 30 && drawn !== RED; i++) {
    await raf();
    try { ctx.reset(); ctx.drawElementImage(late, 150, 80); drawn = px(155, 85); } catch (e) { drawn = /** @type {Error} */ (e).name; }
  }
  assert.equal(drawn, RED);
});

test('control: inside a closed shadow root it is not eligible (closed-shadow-hidden from the canvas)', async (t) => {
  const { canvas, inner } = await setup(t, 'closed');
  assert.throws(() => /** @type {any} */ (canvas).getContext('2d').drawElementImage(inner, 0, 0), /./);
});
