import { test, assert } from '/test/unit/lib/t.js';
import { createCaretPatch } from '/src/snapshot/store/caret-patch.js';
import { allocateSurface } from '/src/snapshot/store/surfaces.js';
import { allPixels, fill, pixel, RGBA, samePixels } from './helpers.mjs';

/** A surface with a non-uniform pattern so a wrong restore cannot pass by accident. */
function patterned() {
  const s = allocateSurface(60, 40);
  const ctx = s.getContext('2d');
  for (let x = 0; x < 60; x += 4) { ctx.fillStyle = `rgb(${x * 4},${255 - x * 4},${(x * 7) % 256})`; ctx.fillRect(x, 0, 4, 40); }
  return s;
}
const rect = { x: 20, y: 10, width: 2, height: 16 };

test('show paints the caret colour over the rect only; hide restores the surface bit-exact', () => {
  const s = patterned();
  const before = allPixels(s);
  const p = createCaretPatch();
  assert.equal(p.visible(), false);
  p.show(s, rect, 'rgb(255,0,0)');
  assert.equal(p.visible(), true);
  assert.deepEqual(pixel(s, 20, 12), RGBA.red);
  assert.deepEqual(pixel(s, 21, 25), RGBA.red);
  assert.ok(!samePixels(before, allPixels(s)));
  assert.deepEqual(pixel(s, 19, 12), [...before.slice((12 * 60 + 19) * 4, (12 * 60 + 19) * 4 + 4)], 'outside the rect is untouched');
  p.hide(s);
  assert.equal(p.visible(), false);
  assert.ok(samePixels(before, allPixels(s)), 'restored exactly');
});

test('hide when hidden is a no-op; show twice restores the first save before saving again', () => {
  const s = patterned();
  const before = allPixels(s);
  const p = createCaretPatch();
  p.hide(s);
  assert.ok(samePixels(before, allPixels(s)));
  p.show(s, rect, 'rgb(255,0,0)');
  p.show(s, { x: 40, y: 5, width: 2, height: 10 }, 'rgb(0,0,255)');
  assert.deepEqual(pixel(s, 20, 12), [...before.slice((12 * 60 + 20) * 4, (12 * 60 + 20) * 4 + 4)], 'first caret rect was restored');
  assert.deepEqual(pixel(s, 40, 8), RGBA.blue);
  p.hide(s);
  assert.ok(samePixels(before, allPixels(s)));
});

test('a rect that reaches past the surface is clipped, not an error', () => {
  const s = patterned();
  const before = allPixels(s);
  const p = createCaretPatch();
  p.show(s, { x: 58, y: 36, width: 10, height: 10 }, 'rgb(255,0,0)');
  assert.deepEqual(pixel(s, 59, 39), RGBA.red);
  p.hide(s);
  assert.ok(samePixels(before, allPixels(s)));
  p.show(s, { x: 100, y: 100, width: 2, height: 2 }, 'rgb(255,0,0)');
  assert.equal(p.visible(), false, 'nothing to paint outside the surface');
});

test('tileLanded: a tile covering the rect forgets the saved pixels; a partial overlap does not', () => {
  const s = patterned();
  const p = createCaretPatch();
  p.show(s, rect, 'rgb(255,0,0)');
  p.tileLanded({ x: 0, y: 0, width: 21, height: 40 });
  assert.equal(p.visible(), true, 'partial cover keeps the state');
  p.tileLanded({ x: 0, y: 0, width: 60, height: 40 });
  assert.equal(p.visible(), false, 'full cover forgets');
  // After a tile repainted the area (caret-free), hide must not paste the stale saved pixels back.
  fill(s, 'lime');
  p.hide(s);
  assert.deepEqual(pixel(s, 20, 12), RGBA.lime);
});

test('a lost context makes show/hide silent no-ops', () => {
  const s = patterned();
  const p = createCaretPatch();
  p.show(s, rect, 'rgb(255,0,0)');
  const ctx = s.getContext('2d');
  ctx.isContextLost = () => true;
  p.hide(s);
  assert.equal(p.visible(), false);
  delete ctx.isContextLost;
});

test('hide puts back transparent pixels too (copy, not source-over)', () => {
  const s = allocateSurface(60, 40);
  const ctx = s.getContext('2d');
  ctx.fillStyle = 'rgb(0,255,0)';
  ctx.fillRect(0, 0, 20, 40);
  const p = createCaretPatch();
  p.show(s, { x: 10, y: 5, width: 20, height: 10 }, 'rgb(255,0,0)');
  p.hide(s);
  assert.deepEqual(pixel(s, 25, 8), [0, 0, 0, 0], 'the transparent part is transparent again');
  assert.deepEqual(pixel(s, 12, 8), RGBA.lime);
});

test('meets(): where the shown caret lies against a rect (none when hidden); tileLanded forgets it only when the rect covers it', () => {
  const s = patterned();
  const p = createCaretPatch();
  assert.equal(p.meets({ x: 0, y: 0, width: 60, height: 40 }), 'none', 'hidden');
  p.show(s, rect, 'rgb(255,0,0)');
  assert.equal(p.meets({ x: 0, y: 0, width: 60, height: 40 }), 'inside');
  assert.equal(p.meets({ x: 20, y: 10, width: 2, height: 16 }), 'inside', 'the rect itself');
  assert.equal(p.meets({ x: 0, y: 20, width: 60, height: 20 }), 'partly', 'across the edge');
  assert.equal(p.meets({ x: 22, y: 0, width: 38, height: 40 }), 'none', 'beside it (edges touch)');
  assert.equal(p.meets({ x: 0, y: 26, width: 60, height: 14 }), 'none', 'below it');
  p.tileLanded({ x: 0, y: 20, width: 60, height: 20 });
  assert.equal(p.visible(), true, 'a rect across it does not forget it');
  p.tileLanded({ x: 10, y: 0, width: 20, height: 40 });
  assert.equal(p.visible(), false, 'a rect over it does');
});

test('keep: the pixels under the caret come from the tile, along its whole line, until something else is drawn there', () => {
  const s = patterned();
  const tile = patterned(); // drawn 1:1 at 0,0: what the surface shows
  const before = allPixels(s);
  const p = createCaretPatch();
  const pads = [];
  const { drawImage } = OffscreenCanvasRenderingContext2D.prototype;
  OffscreenCanvasRenderingContext2D.prototype.drawImage = function (img, ...a) { if (img === s) pads.push(a); return drawImage.call(this, img, ...a); };
  try {
    p.keep(tile, { x: 0, y: 0, width: 60, height: 40 }, rect);
    for (const x of [20, 26, 41]) {
      p.show(s, { ...rect, x }, 'rgb(255,0,0)');
      assert.deepEqual(pixel(s, x, 12), RGBA.red);
      p.hide(s);
      assert.ok(samePixels(before, allPixels(s)), `restored exactly at ${x}`);
    }
    assert.equal(pads.length, 0, 'the surface was never read');
    p.tileLanded({ x: 0, y: 30, width: 60, height: 10 }); // a tile elsewhere: still good
    p.show(s, rect, 'rgb(255,0,0)'); p.hide(s);
    assert.equal(pads.length, 0);
    p.tileLanded({ x: 0, y: 0, width: Infinity, height: Infinity }); // painted over by something that is no tile
    p.show(s, rect, 'rgb(255,0,0)'); p.hide(s);
    assert.equal(pads.length, 1, 'read from the surface again');
    assert.ok(samePixels(before, allPixels(s)));
  } finally {
    OffscreenCanvasRenderingContext2D.prototype.drawImage = drawImage;
  }
});

test('keep: a caret shown from the kept line is lifted right, also after something else was drawn on that line', () => {
  for (const paint of [(p, s) => { const c = s.getContext('2d'); c.fillStyle = 'blue'; c.fillRect(40, 0, 20, 40); p.tileLanded({ x: 40, y: 0, width: 20, height: 40 }); }, () => {}]) {
    const s = patterned();
    const p = createCaretPatch();
    p.keep(patterned(), { x: 0, y: 0, width: 60, height: 40 }, rect);
    p.show(s, rect, 'rgb(255,0,0)');
    const clean = patterned();
    paint(p, s);
    paint({ tileLanded() {} }, clean); // the same drawing without a caret
    p.hide(s);
    assert.ok(samePixels(allPixels(clean), allPixels(s)), 'the pixels under the caret, not those at the start of the line');
    p.show(s, { ...rect, x: 44 }, 'rgb(255,0,0)');
    p.hide(s);
    assert.ok(samePixels(allPixels(clean), allPixels(s)), 'and the new pixels further along the line');
  }
});

test('keep: a tile over another line replaces the pixels kept for the line the caret left; holds() tells which are kept', () => {
  const s = patterned();
  const before = allPixels(s);
  const p = createCaretPatch();
  p.keep(patterned(), { x: 0, y: 0, width: 60, height: 40 }, { x: 20, y: 2, width: 2, height: 8 });
  assert.deepEqual([p.holds({ x: 40, y: 2, width: 2, height: 8 }), p.holds(rect)], [true, false]);
  p.keep(patterned(), { x: 0, y: 0, width: 60, height: 40 }, rect);
  assert.deepEqual([p.holds({ x: 40, y: 2, width: 2, height: 8 }), p.holds(rect)], [false, true]);
  p.show(s, rect, 'rgb(255,0,0)');
  p.hide(s);
  assert.ok(samePixels(before, allPixels(s)));
});
