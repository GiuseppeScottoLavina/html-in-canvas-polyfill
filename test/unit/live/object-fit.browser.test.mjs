// A canvas shows its bitmap in the rectangle that object-fit and object-position give, and drawing maps through it as in Chrome (WPT css-object-fit-* and
// hit-test/elementsFromPoint-object-fit-*): the default size of a drawn element is its css size times the bitmap pixels per css px of that rectangle, and the
// element is hit where the rectangle shows it. Here a 300x300 bitmap in a 300x400 box: under contain the rectangle is 300x300 with 50 px bands above and below;
// under the default fill it is the whole box (the bitmap stretched by 4/3 vertically), which is also the control: the old mapping.
import { test, assert } from '/test/unit/lib/t.js';
import { install } from '/src/index.js';

/** @param {any} t @param {string} fit */
async function setup(t, fit) {
  const installed = install();
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:0;top:0';
  host.innerHTML = `<canvas width="300" height="300" content="drawable" style="display:block;width:300px;height:400px;object-fit:${fit}">`
    + '<div id="of-child" drawable style="width:200px;height:20px;background:green"></div></canvas>';
  document.body.append(host);
  t.cleanup(() => { installed.uninstall(); host.remove(); });
  const canvas = /** @type {HTMLCanvasElement} */ (host.querySelector('canvas'));
  const child = /** @type {HTMLElement} */ (host.querySelector('#of-child'));
  canvas.requestPaint();
  await installed.whenPainted(canvas);
  const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
  const r = canvas.getBoundingClientRect();
  /** @param {number} x @param {number} y css px from the canvas's top left @returns {string} the id (or tag) of the element hit there */
  const hit = (x, y) => { const el = document.elementFromPoint(r.left + x, r.top + y); return el ? el.id || el.localName : 'nothing'; };
  return { canvas, child, ctx, hit };
}

const frames = async (n) => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)); };

test('object-fit:contain: the default size is 1:1 and the drawn element is hit 50 px down, in the rectangle that shows the bitmap', async (t) => {
  const { canvas, child, ctx, hit } = await setup(t, 'contain');
  const size = /** @type {any} */ (canvas).getElementImageDefaultSize(child);
  assert.deepEqual([Math.round(size.width), Math.round(size.height)], [200, 20]);
  ctx.drawElementImage(child, 10, 0);
  assert.equal(hit(15, 55), 'of-child', 'drawn at bitmap (10, 0): css (10, 50)');
  assert.notEqual(hit(15, 5), 'of-child', 'not in the band above the bitmap');
  // Canary 160: the matrix of a draw carries the rectangle's origin (e = 10, f = 50)
  const m = /** @type {any} */ (canvas).getElementTransform(child);
  assert.deepEqual([m.e, m.f].map((v) => +v.toFixed(3)), [10, 50]);
});

test('a matrix given to updateElementGeometry is stored and applied as given, without the rectangle\'s origin', async (t) => {
  const { canvas, child, hit } = await setup(t, 'contain');
  /** @type {any} */ (canvas).updateElementGeometry(child, { canvasTransform: new DOMMatrix().translate(10, 0) });
  const m = /** @type {any} */ (canvas).getElementTransform(child);
  assert.deepEqual([m.e, m.f], [10, 0]);
  assert.equal(hit(15, 5), 'of-child', 'at css (10, 0), as Canary 160 places it');
});

test('object-position moves the rectangle: the hit area follows at the next draw, not before (as natively: the draw stored the old origin)', async (t) => {
  const { canvas, child, ctx, hit } = await setup(t, 'contain');
  ctx.drawElementImage(child, 10, 0);
  assert.equal(hit(15, 55), 'of-child');
  canvas.style.objectPosition = '0 0';
  await frames(10);
  assert.equal(hit(15, 55), 'of-child', 'no new draw: the stored matrix keeps the old origin');
  ctx.drawElementImage(child, 10, 0);
  assert.equal(hit(15, 5), 'of-child', 'the new draw stores the new origin: the top of the box');
  assert.notEqual(hit(15, 55), 'of-child');
});

test('control: object-fit:fill, the whole box: the bitmap is stretched by 4/3 vertically and starts at the top', async (t) => {
  const { canvas, child, ctx, hit } = await setup(t, 'fill');
  const size = /** @type {any} */ (canvas).getElementImageDefaultSize(child);
  assert.deepEqual([Math.round(size.width), Math.round(size.height)], [200, 15]);
  ctx.drawElementImage(child, 10, 0);
  assert.equal(hit(15, 5), 'of-child');
  assert.notEqual(hit(15, 55), 'of-child');
});
