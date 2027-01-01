// An image that gets a new address keeps the picture it had until the new one can be drawn, and never shows its alt text meanwhile (src/snapshot/capture/image-source.js).
import { test, assert } from '/test/unit/lib/t.js';
import { HicUnsupportedError } from '/src/contracts/errors.js';
import { mount, rasterize } from './_support.mjs';

const css = '.s{width:200px;height:100px;background:#fff;font:40px/50px sans-serif;color:#000}.s img{display:block}';
const ALT = 'MMMMMM';

/** A PNG of one colour, as a blob. @param {string} color @param {number} [w] @param {number} [h] @returns {Promise<Blob>} */
function png(color, w = 100, h = 80) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const x = c.getContext('2d');
  x.fillStyle = color;
  x.fillRect(0, 0, w, h);
  return new Promise((ok, bad) => c.toBlob((b) => (b ? ok(b) : bad(new Error('no blob')))));
}
const blobUrl = async (/** @type {[string, number?, number?]} */ ...a) => URL.createObjectURL(await png(...a));

/** The page itself shows the image. @param {Element} img @param {string} url */
async function show(img, url) {
  const loaded = new Promise((ok) => img.addEventListener('load', ok, { once: true })); // (decode() alone answers for the previous image in Firefox)
  img.setAttribute('src', url);
  await loaded;
}

/** Count the pixels of each colour. @param {CanvasRenderingContext2D} x @returns {Record<string, number>} */
function colours(x) {
  const { data } = x.getImageData(0, 0, x.canvas.width, x.canvas.height);
  const n = { red: 0, green: 0, blue: 0, white: 0, other: 0 };
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = [data[i] > 200, data[i + 1] > 200, data[i + 2] > 200];
    const low = (/** @type {number} */ k) => data[i + k] < 60;
    n[r && g && b ? 'white' : r && low(1) && low(2) ? 'red' : g && low(0) && low(2) ? 'green' : b && low(0) && low(1) ? 'blue' : 'other']++;
  }
  return n;
}

/** Capture the drawable of `m` and count its colours. */
async function shot(m, over = {}) {
  const r = m.capture(m.request(m.layerEl.querySelector('[drawable]'), over));
  await rasterize(r); // (Firefox draws an SVG image inside another one from its second drawing on)
  return { ...colours(await rasterize(r)), complete: r.complete };
}

/** Capture until nothing is pending. */
async function settled(m, over = {}) {
  for (let i = 0; i < 200; i++) {
    const s = await shot(m, over);
    if (s.complete) return s;
    await new Promise((k) => setTimeout(k, 10));
  }
  throw new Error('still pending');
}

const near = (/** @type {number} */ a, /** @type {number} */ b, /** @type {string} */ what) => assert.ok(Math.abs(a - b) <= b * 0.03 + 2, `${what}: ${a}, expected ${b}`);

test('a first picture still on its way is an empty box, without the alt text', async () => {
  const m = mount(`<div class="s" drawable><img alt="${ALT}" style="width:150px;height:80px;background:#0f0"></div>`, { css });
  await show(m.layerEl.querySelector('img'), await blobUrl('#f00'));
  const first = await shot(m);
  assert.equal(first.complete, false, 'control: the picture is not there yet');
  near(first.green, 150 * 80, 'the box');
  assert.equal(first.red + first.other, 0, `no text: ${JSON.stringify(first)}`);
  near((await settled(m)).red, 150 * 80, 'then the picture');
});

test('a new blob: or http address: the previous picture is drawn until the new one is ready', async () => {
  const m = mount(`<div class="s" drawable><img alt="${ALT}" style="width:150px;height:80px"></div>`, { css });
  const img = m.layerEl.querySelector('img');
  await show(img, await blobUrl('#f00'));
  near((await settled(m)).red, 150 * 80, 'the first picture');
  for (const [url, colour, before] of [[await blobUrl('#0f0'), 'green', 'red'], [`/test/vendor/wpt/images/blue.png?${Math.random()}`, 'blue', 'green'], [await blobUrl('#f00'), 'red', 'blue']]) {
    await show(img, url);
    const now = await shot(m);
    assert.equal(now.complete, false, `control: ${url} is not there yet`);
    near(now[before], 150 * 80, `${url}: the previous picture`);
    assert.equal(now.other, 0, `no text: ${JSON.stringify(now)}`);
    near((await settled(m))[colour], 150 * 80, `${url}: the new picture`);
  }
});

test('a new picture of another shape: the box has the new size, the previous picture covers it', async () => {
  const m = mount(`<div class="s" drawable><img alt="${ALT}"></div>`, { css });
  const img = m.layerEl.querySelector('img');
  await show(img, await blobUrl('#f00', 100, 80));
  near((await settled(m)).red, 100 * 80, 'the first picture');
  await show(img, await blobUrl('#0f0', 180, 40));
  const clone = m.capture(m.request(m.layerEl.querySelector('[drawable]')));
  assert.equal(clone.complete, false);
  assert.ok(decodeURIComponent(clone.url).includes('object-fit: cover'), 'not stretched');
  near(colours(await rasterize(clone)).red, 180 * 40, 'the box');
  near((await settled(m)).green, 180 * 40, 'the new picture');
});

test('an <img> in a frame of the page: the same, in the size it has there', async () => {
  const m = mount('<div class="s" drawable><iframe srcdoc="<p>" style="width:200px;height:100px;border:0"></iframe></div>', { css });
  const frame = m.layerEl.querySelector('iframe');
  await new Promise((ok) => { frame.onload = ok; });
  const doc = frame.contentDocument;
  doc.body.innerHTML = `<img alt="${ALT}" style="display:block;width:150px;height:80px">`;
  doc.body.style.cssText = 'margin:0;background:#fff;font:40px/50px sans-serif';
  const img = doc.querySelector('img');
  await show(img, await blobUrl('#f00'));
  const first = await shot(m);
  assert.equal(first.complete, false, 'control: the picture is not there yet');
  assert.equal(first.red + first.other, 0, `no text: ${JSON.stringify(first)}`);
  near((await settled(m)).red, 150 * 80, 'the first picture');
  await show(img, await blobUrl('#0f0'));
  const now = await shot(m);
  assert.equal(now.complete, false, 'control: the new picture is not there yet');
  near(now.red, 150 * 80, 'the previous picture');
  near((await settled(m)).green, 150 * 80, 'the new picture');
});

test('an SVG <image>, in the drawable and in a symbol it uses from elsewhere', async () => {
  const image = '<image width="100" height="80" preserveAspectRatio="none"/>';
  const m = mount(`<div class="s" drawable><svg width="200" height="80" style="display:block">${image}<use href="#swap" x="100"/></svg></div><svg width="0" height="0"><symbol id="swap">${image}</symbol></svg>`, { css });
  const images = m.layerEl.querySelectorAll('image');
  const set = async (/** @type {string} */ colour) => { for (const i of images) i.setAttribute('href', await blobUrl(colour)); };
  await set('#f00');
  near((await settled(m)).red, 200 * 80, 'the first picture');
  await set('#0f0');
  const now = await shot(m);
  assert.equal(now.complete, false, 'control: the new picture is not there yet');
  near(now.red, 200 * 80, 'the previous picture');
  near((await settled(m)).green, 200 * 80, 'the new picture');
});

test('an address that fails, or none: the earlier picture does not come back', async () => {
  const m = mount(`<div class="s" drawable><img alt="${ALT}" style="width:150px;height:80px"></div>`, { css });
  const img = m.layerEl.querySelector('img');
  for (const lose of [() => { img.src = `/no-such-image-${Math.random()}.png`; }, () => { img.removeAttribute('src'); }]) {
    await show(img, await blobUrl('#f00'));
    near((await settled(m)).red, 150 * 80, 'the first picture');
    lose();
    await new Promise((k) => setTimeout(k, 50));
    assert.equal((await settled(m)).red, 0, 'gone');
    await show(img, await blobUrl('#0f0'));
    const now = await shot(m);
    assert.equal(now.complete, false, 'control: the new picture is not there yet');
    assert.equal(now.red + now.green + now.other, 0, `an empty box: ${JSON.stringify(now)}`);
    near((await settled(m)).green, 150 * 80, 'the new picture');
  }
});

test('an image the page may not read back is its box, without the alt text', async () => {
  const m = mount(`<div class="s" drawable><img alt="${ALT}" style="width:150px;height:80px;background:#0f0"></div>`, { css });
  await show(m.layerEl.querySelector('img'), await blobUrl('#f00'));
  const resources = { ...m.resources, peek: () => null, load: () => Promise.reject(new HicUnsupportedError('cross-origin-resource', 'no CORS')) };
  const s = await settled(m, { resources });
  near(s.green, 150 * 80, 'the box');
  assert.equal(s.red + s.other, 0, `no text: ${JSON.stringify(s)}`);
});

test('an address that can no longer be read: the picture the page still shows is drawn', async () => {
  const m = mount(`<div class="s" drawable><img alt="${ALT}" style="width:150px;height:80px"></div>`, { css });
  const box = m.layerEl.querySelector('[drawable]');
  const outside = new Image();
  outside.alt = ALT;
  outside.style.cssText = 'width:150px;height:80px';
  const url = await blobUrl('#f00');
  await show(outside, url);
  URL.revokeObjectURL(url);
  box.replaceChildren(outside);
  near((await settled(m)).red, 150 * 80, 'loaded before it came into the canvas');
  // Revoked in the task that sets it: Chrome does not show such an image at all, Firefox and Safari do.
  const next = await blobUrl('#0f0');
  const over = new Promise((ok) => { outside.onload = () => ok(true); outside.onerror = () => ok(false); });
  outside.src = next;
  URL.revokeObjectURL(next);
  const shown = await over;
  const s = await settled(m);
  assert.equal(s.red, 0, 'the earlier picture is gone');
  if (shown) near(s.green, 150 * 80, 'revoked at once, shown by the page');
  else assert.equal(s.green, 0, 'revoked at once, broken in the page');
});

test('reading not allowed (connect-src): an image still loading keeps its empty box, its picture is copied when the page has it, also after an interrupted load', async () => {
  const m = mount(`<div class="s" drawable><img alt="${ALT}" style="width:150px;height:80px;background:#0f0"></div>`, { css });
  const img = m.layerEl.querySelector('img');
  const slow = `/test/vendor/wpt/images/blue.png?delay=300&${Math.random()}`;
  const quick = await blobUrl('#f00');
  const real = window.fetch;
  let reads = 0;
  window.fetch = () => { reads++; return Promise.reject(new TypeError('not allowed')); };
  try {
    const loaded = show(img, slow);
    await shot(m); // the address is asked for, and cannot be read
    await new Promise((k) => setTimeout(k, 50));
    const now = await shot(m);
    assert.equal(now.complete, false, 'still pending');
    near(now.green, 150 * 80, 'the box');
    assert.equal(now.other, 0, `no text: ${JSON.stringify(now)}`);
    await show(img, quick); // before the slow one is there
    near((await settled(m)).red, 150 * 80, 'another picture');
    await show(img, slow);
    await loaded;
    near((await settled(m)).blue, 150 * 80, 'the slow picture');
    assert.ok(reads >= 2 && reads <= 5, `a few reads, not one for each capture: ${reads}`);
  } finally {
    window.fetch = real;
  }
});

test('a picture copied from the page: a large one has at most 4 million pixels, in its own shape', async () => {
  const m = mount(`<div class="s" drawable><img alt="${ALT}" style="width:150px;height:80px"></div>`, { css });
  const img = m.layerEl.querySelector('img');
  const url = await blobUrl('#f00', 4000, 3000);
  await show(img, url);
  URL.revokeObjectURL(url);
  near((await settled(m)).red, 150 * 80, 'the picture');
  const copy = new Image();
  copy.src = m.resources.peek(img.currentSrc);
  await copy.decode();
  near(copy.naturalWidth, 2309, 'width');
  near(copy.naturalHeight, 1732, 'height');
  assert.ok(copy.naturalWidth * copy.naturalHeight <= 4_010_000, 'its size');
});

test('a picture from another origin is never copied from the page', async () => {
  const cross = new URL('/test/vendor/wpt/images/blue.png', location.href);
  cross.hostname = location.hostname === 'localhost' ? '127.0.0.1' : 'localhost';
  const m = mount(`<div class="s" drawable><img alt="${ALT}" style="width:150px;height:80px;background:#0f0"></div>`, { css });
  const img = m.layerEl.querySelector('img');
  // (reached by a same-origin address: the polyfill knows only that reading it failed, and the browser refuses the copy)
  for (const address of [`${cross}?corp=cross-origin`, `/test/vendor/wpt/images/blue.png?redirect=${encodeURIComponent(`${cross}?corp=cross-origin`)}`]) {
    await show(img, address);
    assert.ok(img.naturalWidth > 0, 'control: the page shows it');
    assert.equal((await settled(m)).blue, 0, address);
    await assert.rejects(m.resources.load(img.currentSrc, 'image', img), HicUnsupportedError);
  }
});

test('nothing is built for a new address while the picture on screen is still the right one', async () => {
  const m = mount(`<div class="s" drawable><img alt="${ALT}" style="width:150px;height:80px"></div>`, { css });
  const img = m.layerEl.querySelector('img');
  const waits = (/** @type {boolean} */ loaded) => m.capture.pictureWaits(img, loaded);
  /** @param {string} url @param {() => unknown} [act] */
  const swap = async (url, act) => { const loaded = new Promise((ok) => img.addEventListener('load', ok, { once: true })); img.src = url; act?.(); await loaded; };
  await swap(await blobUrl('#f00'), () => assert.equal(waits(false), false, 'no picture yet'));
  assert.equal(waits(true), false, 'nor when the first one has loaded');
  near((await settled(m, { resources: m.capture.resources })).red, 150 * 80, 'the first picture');
  await swap(await blobUrl('#0f0'), () => assert.equal(waits(false), true, 'the page still shows the first one'));
  // (an engine that names the new address at once has started reading it then: the picture may be here already)
  if (m.capture.resources.peek(img.currentSrc) === null) assert.equal(waits(true), true, 'loaded, not read yet: the box is the same');
  img.style.width = '120px';
  assert.equal(waits(true), false, 'another box: the drawable is built with the previous picture');
  img.style.width = '150px';
  near((await settled(m, { resources: m.capture.resources })).green, 150 * 80, 'the new picture');
  assert.equal(waits(true), true, 'the new picture is on screen: its load changes nothing');
  await swap(`data:image/png;base64,${btoa(String.fromCharCode(...new Uint8Array(await (await png('#00f')).arrayBuffer())))}`, () => assert.equal(waits(false), false, 'a data: address needs no reading'));
  img.removeAttribute('src');
  assert.equal(waits(false), false, 'no address: built without the picture');
});
