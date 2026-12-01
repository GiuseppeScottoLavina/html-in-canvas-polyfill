// A drawable custom element that renders a shadow tree: the snapshot shows the shadow tree (not the light children it does not slot), and a change inside it repaints,
// for an open and a CLOSED root alike (native Chrome 158 does both). Element.shadowRoot is null for a closed root: the polyfill keeps the roots it saw attached
// (util/shadow-roots.js). A root attached after the canvas was mounted mutates nothing observed: it is picked up from the root scope (BUS.ROOT_ADDED).
// The light child is blue, the shadow content red, then lime; the pixel read is inside both boxes.
import { test, assert } from '/test/unit/lib/t.js';
import { install } from '/src/index.js';

const raf = () => new Promise((r) => requestAnimationFrame(r));

/** @param {any} t */
async function setup(t) {
  const installed = install();
  const box = document.createElement('div');
  box.innerHTML = '<canvas id="sc-c" width="100" height="40" content="drawable"><sc-host id="sc-h" drawable style="display:block;width:100px;height:40px">'
    + '<div style="width:50px;height:20px;background:blue"></div></sc-host></canvas>';
  document.body.append(box);
  t.cleanup(() => { installed.uninstall(); box.remove(); });
  const canvas = /** @type {HTMLCanvasElement} */ (box.querySelector('#sc-c'));
  const host = /** @type {HTMLElement} */ (box.querySelector('#sc-h'));
  const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }));
  let paints = 0;
  canvas.onpaint = () => { paints++; ctx.reset(); ctx.drawElementImage(host, 0, 0); };
  /** @returns {string} the pixel at (10, 10) */
  const px = () => Array.from(ctx.getImageData(10, 10, 1, 1).data).join(',');
  /** wait until the pixel is `want` (or 30 frames) @param {string} want */
  const until = async (want) => { for (let i = 0; i < 30 && px() !== want; i++) await raf(); return px(); };
  return { installed, canvas, host, px, until, paints: () => paints };
}

const BLUE = '0,0,255,255';
const RED = '255,0,0,255';
const LIME = '0,255,0,255';

for (const mode of /** @type {const} */ (['open', 'closed'])) {
  test(`a ${mode} shadow root: the snapshot shows the shadow tree, and a change inside it repaints`, async (t) => {
    const { installed, canvas, host, until } = await setup(t);
    const root = host.attachShadow({ mode });
    root.innerHTML = '<div id="in" style="width:50px;height:20px;background:red"></div>';
    canvas.requestPaint();
    await installed.whenPainted(canvas);
    assert.equal(await until(RED), RED, 'the shadow content, not the light child');
    /** @type {HTMLElement} */ (root.getElementById('in')).style.background = 'lime';
    assert.equal(await until(LIME), LIME, 'repainted after the change inside the root');
  });

  test(`a ${mode} shadow root attached after the canvas was painted repaints it with the shadow tree`, async (t) => {
    const { installed, canvas, host, until } = await setup(t);
    canvas.requestPaint();
    await installed.whenPainted(canvas);
    assert.equal(await until(BLUE), BLUE, 'before: the light child');
    const root = host.attachShadow({ mode });
    root.innerHTML = '<div id="in" style="width:50px;height:20px;background:red"></div>';
    assert.equal(await until(RED), RED, 'after: the shadow content');
    /** @type {HTMLElement} */ (root.getElementById('in')).style.background = 'lime';
    assert.equal(await until(LIME), LIME);
  });
}
