// A drawable that leaves its canvas and comes back, drawn by the page itself (2D, the standard API) at the same place: it is hit-testable again.
import { test, assert, frames } from '/test/unit/lib/t.js';
import { inst, mk } from './_real.mjs';

test('2D: an element taken out of the canvas and put back, drawn with the same transform, is hit-testable again', async (t) => {
  const i = inst(t);
  const c = await mk(t, i, { wait: false });
  const a = /** @type {HTMLElement} */ (document.getElementById('a'));
  c.onpaint = () => { const g = /** @type {any} */ (c.getContext('2d')); g.clearRect(0, 0, c.width, c.height); if (a.parentNode === c) g.drawElementImage(a, 20, 10); };
  c.requestPaint();
  await i.whenPainted(c);
  await frames(3);
  const box = c.getBoundingClientRect();
  const at = (x, y) => document.elementFromPoint(box.x + x, box.y + y);
  assert.equal(at(110, 50), a, 'before');
  const matrix = JSON.stringify(c.getElementTransform(a));
  a.remove();
  await frames(3);
  assert.equal(at(110, 50), c, 'gone');
  c.append(a);
  await frames(8);
  assert.equal(at(110, 50), a, 'after');
  assert.equal(JSON.stringify(c.getElementTransform(a)), matrix);
});
