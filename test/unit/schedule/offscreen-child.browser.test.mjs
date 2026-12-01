// A canvas inside a drawable whose control was transferred to a main-thread OffscreenCanvas (WPT onpaint-offscreen-canvas-invalidation, first subtest): each frame
// the OffscreenCanvas commits fires paint on the outer canvas, and that paint's snapshot shows the committed pixels. Nothing in the page announces a commit, and it
// reaches the placeholder canvas asynchronously, at a later rendering update: schedule/observers/canvas-child-observer.js touches the placeholder at once and the
// snapshot reads the OffscreenCanvas itself (util/offscreen-sources.js). Reading the placeholder three frames later was not enough right after a WebGL page in the
// same tab (the WPT test after onpaint-invalidation-crash, 3 runs of 3). Both a canvas with content="drawable" (as in the WPT test) and a plain one are covered.
import { test, assert } from '/test/unit/lib/t.js';
import { install } from '/src/index.js';
import { offscreenDataUrl, rememberOffscreen2d } from '/src/util/offscreen-sources.js';

const raf = () => new Promise((r) => requestAnimationFrame(r));

/** @param {any} t @param {string} innerAttrs */
async function setup(t, innerAttrs) {
  const installed = install();
  const host = document.createElement('div');
  host.innerHTML = `<canvas id="oc-outer" width="60" height="30" content="drawable"><div drawable id="oc-child" style="width:60px;height:30px">`
    + `<canvas id="oc-inner" width="60" height="30" style="display:block" ${innerAttrs}></canvas></div></canvas>`;
  document.body.append(host);
  t.cleanup(() => { installed.uninstall(); host.remove(); });
  const outer = /** @type {HTMLCanvasElement} */ (host.querySelector('#oc-outer'));
  const child = /** @type {Element} */ (host.querySelector('#oc-child'));
  const ctx = /** @type {CanvasRenderingContext2D} */ (outer.getContext('2d', { willReadFrequently: true }));
  /** @type {number[][]} */
  const paints = [];
  outer.onpaint = () => {
    ctx.clearRect(0, 0, 60, 30);
    ctx.drawElementImage(child, 0, 0);
    paints.push(Array.from(ctx.getImageData(30, 15, 1, 1).data));
  };
  outer.requestPaint();
  await installed.whenPainted(outer);
  for (let i = 0; i < 4; i++) await raf();
  const off = /** @type {HTMLCanvasElement} */ (host.querySelector('#oc-inner')).transferControlToOffscreen();
  const octx = /** @type {OffscreenCanvasRenderingContext2D} */ (off.getContext('2d'));
  /** @param {number[]} rgba @returns {Promise<{pixel: number[]|null, frames: number}>} the pixel of the first paint after the draw (null when none fires within 20 frames) and the frames waited */
  const drawAndWait = async (rgba) => {
    const before = paints.length;
    await new Promise((resolve) => requestAnimationFrame(() => { octx.fillStyle = `rgba(${rgba.join(',')})`; octx.fillRect(0, 0, 60, 30); resolve(undefined); }));
    let frames = 0;
    for (; frames < 20 && paints.length === before; frames++) await raf();
    return { pixel: paints.length > before ? paints[paints.length - 1] : null, frames };
  };
  return { drawAndWait, paints };
}

for (const [name, attrs] of /** @type {const} */ ([['a canvas with content="drawable"', 'content="drawable"'], ['a plain canvas', '']])) {
  test(`${name} transferred to a main-thread OffscreenCanvas: each commit fires paint on the outer canvas, which sees the committed pixels`, async (t) => {
    const { drawAndWait, paints } = await setup(t, attrs);
    for (const [label, rgba] of /** @type {const} */ ([['red', [255, 0, 0, 255]], ['green', [0, 255, 0, 255]]])) {
      const { pixel, frames } = await drawAndWait([...rgba]);
      assert.deepEqual(pixel, [...rgba], label);
      // read from the OffscreenCanvas, the paint does not wait for the commit to reach the placeholder: 2 or 3 frames on Chrome 158 headless, 5 or 6 when it read the placeholder three frames later
      assert.ok(frames <= 4, `${label}: the paint fired ${frames} frames after the draw, at most 4`);
    }
    const n = paints.length;
    for (let i = 0; i < 4; i++) await raf();
    assert.equal(paints.length, n, 'no paint without a new commit');
  });
}

test('the snapshot reads a 2D OffscreenCanvas directly: in the task of the draw it has the new pixels, while its placeholder still shows the previous frame (control)', async () => {
  const placeholder = document.createElement('canvas');
  placeholder.width = 4; placeholder.height = 4;
  const oc = placeholder.transferControlToOffscreen();
  const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (oc.getContext('2d'));
  assert.equal(offscreenDataUrl(placeholder), null, 'not recorded: no direct read');
  rememberOffscreen2d(placeholder, oc);
  ctx.fillStyle = 'rgb(255, 0, 0)';
  ctx.fillRect(0, 0, 4, 4);
  /** @param {string} url @returns {Promise<number[]>} */
  const pixelOf = async (url) => {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = 4; c.height = 4;
    const cx = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d', { willReadFrequently: true }));
    cx.drawImage(img, 0, 0);
    return Array.from(cx.getImageData(2, 2, 1, 1).data);
  };
  const direct = offscreenDataUrl(placeholder);
  const stale = placeholder.toDataURL('image/png'); // the same task: the frame has not reached the placeholder
  assert.ok(direct, 'a data URL');
  assert.deepEqual(await pixelOf(/** @type {string} */ (direct)), [255, 0, 0, 255], 'the OffscreenCanvas holds the red frame');
  assert.ok(JSON.stringify(await pixelOf(stale)) !== JSON.stringify([255, 0, 0, 255]), 'control: the placeholder does not show it yet');
});
