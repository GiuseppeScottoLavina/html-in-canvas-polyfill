// One effect host, several uses: its source leaves the canvas and comes back with another size and content, and the canvas itself leaves the document in between, for
// longer than a canvas without a host is remembered. With the whole polyfill installed. Skipped LOUDLY without WebGPU.
import { test, assert, frames, sleep, fixture } from '/test/unit/lib/t.js';
import { install } from '/src/index.js';
import { installEffects } from '/src/effects.js';
import { EVENTS, EXT } from '/src/contracts/events.js';
import { SUSPEND_GRACE_MS } from '/src/api/canvas-registry.js';
import { gpuAvailable } from './lib/rig.mjs';

const GPU = await gpuAvailable();
console.error(`host re-entry tests: WebGPU ${GPU ? 'available' : 'NOT available'}`);
const gtest = (name, fn, timeout = 20000) => (GPU ? test(name, fn, { timeout }) : test.skip(`SKIPPED: no WebGPU - ${name}`, fn));
const CSS = '.holder{position:absolute;left:0;top:0} .page{box-sizing:border-box;background:#fff;font:16px/20px sans-serif;margin:0} canvas.turn > .page{color:rgb(200,0,0)} .page b{color:rgb(0,90,200)}';

/** @param {any} t */
function setup(t) {
  const installed = install();
  t.cleanup(() => installed.uninstall());
  const root = fixture(`<style>${CSS}</style><div id="park"></div><div class="holder" id="here"></div>`);
  return { api: installEffects(), env: window[EXT.INSTALLED_KEY][EXT.EFFECTS_SEAM_KEY].env, root, here: root.querySelector('#here'), park: root.querySelector('#park') };
}

function makePage(w, h, text) {
  const el = document.createElement('div');
  el.className = 'page';
  el.setAttribute('drawable', '');
  size(el, w, h, text);
  return el;
}
function size(el, w, h, text) {
  el.style.cssText = `width:${w}px;height:${h}px`;
  el.innerHTML = `<b>${text}</b> ${'lorem ipsum '.repeat(8)}<button>go</button>`;
}
function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.className = 'turn';
  c.setAttribute('content', 'drawable');
  resize(c, w, h);
  return c;
}
const resize = (c, w, h) => { c.style.cssText = `display:block;width:${w}px;height:${h}px`; };
/** The canvas pixels, read in the task that draws them (a WebGPU canvas reads back blank later). */
const read = (c) => {
  const o = new OffscreenCanvas(c.width, c.height), g = o.getContext('2d', { willReadFrequently: true });
  g.drawImage(c, 0, 0);
  return g.getImageData(0, 0, o.width, o.height);
};
/** The pixels of the first frame with a source after `after`, once nothing follows it for 250 ms. */
function settled(c, act = () => {}) {
  return new Promise((resolve, reject) => {
    let img = null, timer = 0;
    const limit = setTimeout(() => reject(new Error('no frame with a source within 5 s')), 5000);
    const on = (e) => {
      if (e.detail.sourceVersion === null) return;
      img = read(c);
      clearTimeout(timer);
      timer = setTimeout(() => { clearTimeout(limit); c.removeEventListener(EVENTS.EFFECT_FRAME, on); resolve(img); }, 250);
    };
    c.addEventListener(EVENTS.EFFECT_FRAME, on);
    act();
  });
}
const differ = (a, b) => {
  if (a.width !== b.width || a.height !== b.height) return Infinity;
  let n = 0;
  for (let i = 0; i < a.data.length; i += 4) if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2] || a.data[i + 3] !== b.data[i + 3]) n++;
  return n;
};
const inked = (img) => { let n = 0; for (let i = 0; i < img.data.length; i += 4) if (img.data[i + 3] && img.data[i] < 250) n++; return n; };
const OPTS = { interposer: true, maxDpr: 1, alphaMode: 'premultiplied' };

gtest('re-entry with another size and content: the same pixels as a new host, the live element under them, and no old picture in between', async (t) => {
  const { api, here, park } = setup(t);
  const c = makeCanvas(300, 160), page = makePage(300, 160, 'first');
  c.append(page); here.append(c);
  await frames(2);
  const host = await api.createHost(c, page, OPTS);
  t.cleanup(() => host.destroy());
  const first = await settled(c, () => { page.firstChild.textContent = 'first view'; });
  assert.ok(inked(first) > 200, 'the first use shows the page');
  park.append(page);
  await sleep(120);
  resize(c, 420, 240); size(page, 420, 240, 'second, larger view');
  const again = settled(c, () => c.append(page));
  await null; await null;
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(inked(read(c)), 0, 'the picture of the first use is gone before the page is painted');
  const second = await again;
  const link = page.querySelector('button').getBoundingClientRect();
  assert.equal(document.elementFromPoint(link.x + link.width / 2, link.y + link.height / 2), page.querySelector('button'), 'the live button is under its picture');
  const matrix = getComputedStyle(page).transform;

  const c2 = makeCanvas(420, 240), page2 = makePage(420, 240, 'second, larger view');
  here.replaceChildren(c2); c2.append(page2);
  await frames(2);
  const fresh = await api.createHost(c2, page2, OPTS);
  t.cleanup(() => fresh.destroy());
  const reference = await settled(c2, () => { page2.firstChild.textContent = 'x'; page2.firstChild.textContent = 'second, larger view'; });
  assert.ok(inked(reference) > 200);
  assert.equal(differ(second, reference), 0, 'pixels that differ from a new host');
  assert.equal(matrix, getComputedStyle(page2).transform);
});

gtest(`the canvas stays out of the document for longer than ${SUSPEND_GRACE_MS} ms: the host, its layer and the mirrored selectors are the same when it comes back`, async (t) => {
  const { api, env, here, park } = setup(t);
  const c = makeCanvas(300, 160), page = makePage(300, 160, 'one');
  const lone = makeCanvas(50, 50); // control: without a host the record goes
  here.append(c, lone); c.append(page);
  await frames(2);
  const host = await api.createHost(c, page, OPTS);
  await settled(c, () => { page.firstChild.textContent = 'two'; });
  const record = env.registry.get(c), layer = record.layer.element;
  assert.ok(env.registry.get(lone));
  park.append(page); c.remove(); lone.remove();
  await sleep(SUSPEND_GRACE_MS + 400);
  assert.equal(env.registry.get(lone), undefined, 'control: a canvas without a host is forgotten');
  assert.equal(env.registry.get(c), record, 'the record of the host is kept');
  let sheets = 0;
  const replace = CSSStyleSheet.prototype.replaceSync;
  CSSStyleSheet.prototype.replaceSync = function (text) { sheets++; return replace.call(this, text); };
  t.cleanup(() => { CSSStyleSheet.prototype.replaceSync = replace; });
  size(page, 300, 160, 'three');
  const img = await settled(c, () => { here.append(c); c.append(page); });
  assert.ok(inked(img) > 200, 'drawn again');
  assert.equal(record.layer.element, layer);
  assert.equal(getComputedStyle(page).color, 'rgb(200, 0, 0)', 'canvas.turn > .page still matches');
  assert.equal(sheets, 0, 'no stylesheet was written again');
  // the same, with the source left in the canvas
  c.remove();
  await sleep(SUSPEND_GRACE_MS + 400);
  assert.equal(env.store.has(page), false, 'its snapshot was dropped: the memory of a canvas that does not come back');
  const back = await settled(c, () => here.append(c));
  assert.equal(differ(back, img), 0);
  c.remove();
  await frames(2);
  host.destroy();
  await sleep(SUSPEND_GRACE_MS + 400);
  assert.equal(env.registry.get(c), undefined, 'and goes after the host');
}, 40000);

gtest('50 re-entries leave no texture, listener, record or rule behind', async (t) => {
  const { api, env, here, park } = setup(t);
  let textures = 0, listeners = 0;
  const { createTexture } = GPUDevice.prototype, { destroy } = GPUTexture.prototype, { addEventListener: add, removeEventListener: remove } = EventTarget.prototype;
  GPUDevice.prototype.createTexture = function (d) { textures++; return createTexture.call(this, d); };
  GPUTexture.prototype.destroy = function () { textures--; return destroy.call(this); };
  EventTarget.prototype.addEventListener = function (...a) { if (!a[2]?.once && !a[2]?.signal) listeners++; return add.apply(this, a); };
  EventTarget.prototype.removeEventListener = function (...a) { listeners--; return remove.apply(this, a); };
  t.cleanup(() => { GPUDevice.prototype.createTexture = createTexture; GPUTexture.prototype.destroy = destroy; EventTarget.prototype.addEventListener = add; EventTarget.prototype.removeEventListener = remove; });
  const c = makeCanvas(300, 160), page = makePage(300, 160, 'n');
  here.append(c); c.append(page);
  await frames(2);
  const host = await api.createHost(c, page, OPTS);
  t.cleanup(() => host.destroy());
  const turn = async (i) => {
    const w = 300 + (i % 3) * 20;
    const shown = new Promise((r) => { const on = (e) => { if (e.detail.sourceVersion !== null) { c.removeEventListener(EVENTS.EFFECT_FRAME, on); r(); } }; c.addEventListener(EVENTS.EFFECT_FRAME, on); });
    resize(c, w, 160); size(page, w, 160, `turn ${i}`);
    if (!c.isConnected) here.append(c);
    if (page.parentNode !== c) c.append(page);
    await shown;
    park.append(page);
    if (i % 2) c.remove();
    await frames(1);
  };
  const state = () => ({ textures, listeners, records: env.registry.all().length, sheets: document.adoptedStyleSheets.map((s) => s.cssRules.length).join(), images: env.store.stats().surfaces });
  for (let i = 0; i < 6; i++) await turn(i);
  await sleep(300);
  const before = state();
  for (let i = 6; i < 56; i++) await turn(i);
  await sleep(300);
  assert.deepEqual(state(), before);
}, 40000);

gtest('a host created in the task that puts its canvas into the page, and the source into the canvas, draws like any other', async (t) => {
  const installed = install();
  t.cleanup(() => installed.uninstall());
  const root = fixture('<div id="at"></div><section id="pg" style="width:200px;height:100px;background:rgb(0,128,0)">page</section>');
  const api = installEffects();
  await frames(2);
  const page = root.querySelector('#pg'), c = document.createElement('canvas');
  c.setAttribute('content', 'drawable');
  c.width = 200; c.height = 100;
  c.style.cssText = 'display:block;width:200px;height:100px';
  page.setAttribute('drawable', '');
  root.querySelector('#at').append(c);
  c.append(page);
  const host = await api.createHost(c, page, { maxDpr: 1 });
  t.cleanup(() => host.destroy());
  let shown = null;
  c.addEventListener(EVENTS.EFFECT_FRAME, (e) => { shown = e.detail.sourceVersion; });
  for (let i = 0; i < 60 && !shown; i++) await frames(1);
  assert.ok(shown, 'drawn');
  // not as over a browser's own HTML-in-Canvas (it needs the GPU bundle, has no pause of the canvas and no snapshots to share)
  host.pause();
  assert.equal(window[EXT.INSTALLED_KEY][EXT.EFFECTS_SEAM_KEY].env.registry.get(c).holds, 1, 'the host knows the canvas of the polyfill');
});
