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

test('leaving and coming back writes no rule in a style sheet (WebKit restyles the document for each), and the rules left by elements that do not come back are bounded', async (t) => {
  let writes = 0;
  const P = CSSStyleSheet.prototype, { insertRule, deleteRule } = P;
  P.insertRule = function (...args) { writes += 1; return insertRule.apply(this, args); };
  P.deleteRule = function (...args) { writes += 1; return deleteRule.apply(this, args); };
  t.cleanup(() => { P.insertRule = insertRule; P.deleteRule = deleteRule; });
  const i = inst(t);
  const c = await mk(t, i, { wait: false });
  const a = /** @type {HTMLElement} */ (document.getElementById('a'));
  c.onpaint = () => { const g = /** @type {any} */ (c.getContext('2d')); g.clearRect(0, 0, c.width, c.height); for (const el of c.querySelectorAll('[drawable]')) if (el.parentNode === c) g.drawElementImage(el, 20, 10); };
  c.requestPaint();
  await i.whenPainted(c);
  await frames(3);
  const rules = () => document.adoptedStyleSheets.flatMap((s) => [...s.cssRules]).filter((r) => /^\[data-hic-hit=/.test(/** @type {any} */ (r).selectorText ?? '')).length;
  const before = rules();
  assert.ok(before >= 1, 'control: the drawn element has a rule');
  writes = 0;
  for (let k = 0; k < 3; k++) {
    a.remove();
    await frames(3);
    assert.equal(a.hasAttribute('data-hic-hit'), false, 'gone: no rule matches it');
    c.append(a);
    await frames(8);
    assert.equal(a.hasAttribute('data-hic-hit'), true, 'back');
  }
  assert.equal(writes, 0, 'rules written');
  for (let k = 0; k < 8; k++) {
    const el = document.createElement('div');
    el.setAttribute('drawable', '');
    el.textContent = String(k);
    c.append(el);
    await frames(5);
    el.remove();
    await frames(2);
  }
  assert.ok(writes > 0, 'control: new elements write rules');
  assert.ok(rules() <= before + 2, `${rules()} rules, ${before} before`);
});
