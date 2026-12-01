// A canvas with content="drawable" is a stacking context (WPT canvas-content-drawable-stacking-context, whose reference is the same page with
// isolation:isolate on the canvas). Native (Chrome 158) paints such a canvas over a positioned element that comes before it in the tree, as it paints any
// stacking context in the positioned layer; a canvas that is not drawable stays in the block layer, under that element. Hit testing follows paint order,
// so elementFromPoint tells the two apart without a screenshot.
import { test, assert } from '/test/unit/lib/t.js';
import { install } from '/src/index.js';

const PAGE = (content) => `<div style="position:relative;width:100px;height:100px;background:red"></div>`
  + `<canvas width="100" height="100"${content ? ` content="${content}"` : ''} style="display:block;margin-top:-100px;background:green"></canvas>`;

/** @param {any} t @param {string|null} content */
async function setup(t, content) {
  const installed = install();
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:0;top:0;width:100px;height:100px';
  host.innerHTML = PAGE(content);
  document.body.append(host);
  t.cleanup(() => { installed.uninstall(); host.remove(); });
  const canvas = /** @type {HTMLCanvasElement} */ (host.querySelector('canvas'));
  if (content === 'drawable') { canvas.requestPaint(); await installed.whenPainted(canvas); }
  const r = canvas.getBoundingClientRect();
  const top = () => document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return { canvas, div: host.firstElementChild, top };
}

test('a canvas with content="drawable" is a stacking context: it is painted and hit over an earlier positioned element', async (t) => {
  const { canvas, top } = await setup(t, 'drawable');
  assert.equal(top(), canvas, 'the canvas is on top');
  assert.equal(getComputedStyle(canvas).isolation, 'isolate');
});

test('control: a canvas without content="drawable" is not one, and stays under the positioned element', async (t) => {
  const { canvas, div, top } = await setup(t, null);
  assert.equal(getComputedStyle(canvas).isolation, 'auto');
  assert.equal(top(), div, 'the positioned element is on top');
});

test('a canvas that stops being drawable stops being a stacking context', async (t) => {
  const { canvas, div, top } = await setup(t, 'drawable');
  assert.equal(top(), canvas, 'drawable: on top');
  canvas.setAttribute('content', 'fallback');
  for (let i = 0; i < 10 && getComputedStyle(canvas).isolation !== 'auto'; i++) await new Promise((r) => requestAnimationFrame(r));
  assert.equal(getComputedStyle(canvas).isolation, 'auto');
  assert.equal(top(), div);
});
