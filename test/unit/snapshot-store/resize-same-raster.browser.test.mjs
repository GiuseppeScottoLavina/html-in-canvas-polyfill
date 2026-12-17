// A canvas whose bitmap changes size while its css box stays and the raster scale of its drawables stays (surfaces.js sameRaster) builds nothing again: a WebGPU effect
// host sizes a new 300x150 canvas to its css box, and at a raster scale held to 1 the 'resize' damage of that change threw away the page's first picture and built the
// same one again (BoilieLab on an iPad Pro, every page change). The real install; the store's tile counter is install-wide, so each test has one canvas.
import { test, assert } from '/test/unit/lib/t.js';
import { inst, sleep } from '../api-core/_real.mjs';

/** @param {any} t @param {any} i @returns {Promise<{c: HTMLCanvasElement, tiles: () => number, px: () => number[]}>} */
async function page(t, i) {
  const host = document.createElement('div');
  // a 200x100 css box with a 100x50 bitmap: the grid scale 0.5 asks for raster 1 (chooseScale holds it to at least 1)
  host.innerHTML = '<canvas content="drawable" width="100" height="50" style="display:block;width:200px;height:100px"><div id="d" drawable style="width:200px;height:100px;background:rgb(0,0,255)">text</div></canvas>';
  document.body.append(host);
  t.cleanup(() => host.remove());
  const c = /** @type {HTMLCanvasElement} */ (host.firstElementChild);
  const d = /** @type {Element} */ (c.firstElementChild);
  c.onpaint = () => { const x = /** @type {any} */ (c.getContext('2d')); x.reset(); x.drawElementImage(d, 0, 0, c.width, c.height); };
  c.requestPaint();
  await i.whenPainted(c);
  await sleep(400);
  const tiles = () => /** @type {any} */ (i.report().canvases[0].stats.snapshot).tiles;
  const px = () => Array.from(/** @type {CanvasRenderingContext2D} */ (c.getContext('2d')).getImageData(Math.floor(c.width * 0.75), Math.floor(c.height / 2), 1, 1).data.slice(0, 3));
  return { c, tiles, px };
}

test('resize, same raster: a bitmap sized to the css box at a raster scale that stays 1 builds no tile, and the canvas still shows the drawable', async (t) => {
  const i = inst(t);
  const { c, tiles, px } = await page(t, i);
  const t0 = tiles();
  c.width = 200; c.height = 100;
  await sleep(600);
  assert.equal(tiles(), t0, `main: the drawable was built again (tiles ${t0} -> ${tiles()})`);
  assert.deepEqual(px(), [0, 0, 255], 'the paint after the size change draws the kept tile');
});

test('resize (control): a bitmap at twice the css box asks for raster 2 and builds the drawable again', async (t) => {
  const i = inst(t);
  const { c, tiles, px } = await page(t, i);
  const t0 = tiles();
  c.width = 400; c.height = 200;
  await sleep(600);
  assert.ok(tiles() > t0, `tiles ${t0} -> ${tiles()}`);
  assert.deepEqual(px(), [0, 0, 255]);
});

