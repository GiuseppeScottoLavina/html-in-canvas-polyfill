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

// ---------------------------------------------------------------------------------------------- input at a re-entry
/** Two buttons 200 px apart on a page of 400 x 120, and a plugin that shows the page `shift` px to the left: the pixel at x is the page's x + shift. */
async function shifted(t, { livefirst = true, more = '' } = {}) {
  const { api, env, here, park } = setup(t);
  const c = makeCanvas(400, 120), page = document.createElement('div');
  if (livefirst) c.setAttribute('livefirst', '');
  page.className = 'page';
  page.setAttribute('drawable', '');
  page.style.cssText = 'position:relative;width:400px;height:120px';
  page.innerHTML = '<button id="a" style="position:absolute;left:20px;top:40px;width:80px;height:40px">A</button><button id="b" style="position:absolute;left:220px;top:40px;width:80px;height:40px">B</button>' + more;
  const state = { shift: 200, clicks: [], frames: 0 };
  const onClick = (e) => state.clicks.push(e.target.id || e.target.localName);
  document.addEventListener('click', onClick, true); // not on the window: what the page adds there before the host runs ahead of the click guard
  t.cleanup(() => document.removeEventListener('click', onClick, true));
  const def = api.definePlugin({ type: 'shift', apiVersion: 2, version: 1, create: () => ({
    spatial: true,
    render(f) { f.encoder.beginRenderPass({ colorAttachments: [{ view: f.destinationView, loadOp: 'clear', storeOp: 'store' }] }).end(); },
    captureInputMapper() { const s = state.shift; return (p) => ({ x: p.x + s, y: p.y }); },
  }) });
  c.addEventListener(EVENTS.EFFECT_FRAME, () => state.frames++);
  here.append(c); c.append(page);
  await frames(2);
  const host = await api.createHost(c, page, OPTS);
  t.cleanup(() => host.destroy());
  await settled(c, () => { void host.addPlugin(def, {}); page.style.color = 'rgb(1, 2, 3)'; });
  return {
    api, env, host, c, page, state, here, park,
    at: (x) => host.mapPoint({ x, y: 60 })?.x,
    fire(type, x) {
      const r = c.getBoundingClientRect(), init = { bubbles: true, cancelable: true, composed: true, clientX: r.left + x, clientY: r.top + 60 };
      const el = document.elementFromPoint(init.clientX, init.clientY);
      el.dispatchEvent(type === 'click' ? new MouseEvent(type, { ...init, detail: 1 }) : new PointerEvent(type, { ...init, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1 }));
      return el;
    },
    /** what a press of the mouse clicks: the browser sends its own click to the element it hit */
    click(x) { state.clicks.length = 0; for (const type of ['pointerdown', 'pointerup', 'click']) this.fire(type, x); return [...state.clicks]; },
    async away() { host.pause(); park.append(page); c.remove(); await sleep(120); },
    back() { here.append(c); c.append(page); host.resume(); },
  };
}

gtest('input at a re-entry: no map of the last visit, for mapPoint, and for a press, until the first frame with the new picture', async (t) => {
  const s = await shifted(t);
  assert.equal(s.at(60), 260, 'the first visit shows B at A');
  assert.deepEqual(s.click(60), ['b'], 'and a press there clicks it');
  await s.away();
  s.state.shift = 0;
  const frame = s.state.frames;
  s.back();
  await null; await null;
  assert.equal(s.state.frames, frame, 'no frame yet');
  assert.equal(s.at(60), 60);
  assert.deepEqual(s.click(60), ['a'], 'the HTML that livefirst shows gets its own click, once');
  assert.deepEqual(s.click(260), ['b']);
  await settled(s.c, () => { s.page.style.color = 'rgb(3, 2, 1)'; });
  assert.equal(s.at(60), 60);
  assert.deepEqual(s.click(60), ['a']);
});

gtest('a frame without the new picture maps nothing: what is under the pointer is the HTML where it lies; the frame with the picture maps again', async (t) => {
  const s = await shifted(t, { more: `<div style="position:absolute;top:100px;height:20px;overflow:hidden">${'<i>x</i> '.repeat(1200)}</div>` }); // a picture that takes more than a frame
  s.park.append(s.page); // the canvas stays, its host runs
  await sleep(120);
  const seen = [];
  s.c.addEventListener(EVENTS.EFFECT_FRAME, (e) => queueMicrotask(() => seen.push([e.detail.sourceVersion !== null, s.at(60), s.click(60).join()])));
  s.c.append(s.page);
  for (let i = 0; i < 200 && !seen.some(([picture]) => picture); i++) await frames(1);
  const blank = seen.filter(([picture]) => !picture), drawn = seen.filter(([picture]) => picture);
  assert.ok(blank.length > 0, 'control: frames were presented before the picture');
  assert.deepEqual(blank.filter(([, x, clicked]) => x !== 60 || clicked !== 'a'), []);
  assert.ok(drawn.length > 0);
  assert.deepEqual(drawn.filter(([, x, clicked]) => x !== 260 || clicked !== 'b'), []);
});

gtest('a press that began before the re-entry ends in nothing: no click, neither where it was shown nor where the browser hit', async (t) => {
  const s = await shifted(t);
  assert.equal(s.fire('pointerdown', 60).id, 'a', 'the browser hits A, the picture shows B');
  await s.away();
  s.back();
  await null; await null;
  s.state.clicks.length = 0;
  s.fire('pointerup', 60); s.fire('click', 60);
  assert.deepEqual(s.state.clicks, [], 'neither A, nor B of the last visit');
  assert.deepEqual(s.click(60), ['a'], 'the next press is a press like any other');
});

gtest('without livefirst nothing is shown before the first picture, and a re-entry clicks what a new host would', async (t) => {
  const s = await shifted(t, { livefirst: false });
  await s.away();
  s.back();
  await null; await null;
  const again = s.click(60);
  s.host.destroy();
  const s2 = { c: makeCanvas(400, 120) };
  const copy = /** @type {HTMLElement} */ (s.page.cloneNode(true));
  s.here.replaceChildren(s2.c); s2.c.append(copy);
  await null; await null;
  const r = s2.c.getBoundingClientRect();
  const fresh = document.elementFromPoint(r.left + 60, r.top + 60);
  assert.deepEqual(again, [fresh.id || fresh.localName]);
});

gtest('a canvas taken out and back with its source inside starts over too; pause() and resume() with the source in place keep the map', async (t) => {
  const s = await shifted(t);
  s.host.pause();
  s.state.shift = 0;
  assert.equal(s.at(60), 260, 'paused: the canvas shows its last frame');
  assert.deepEqual(s.click(60), ['b']);
  const frame = s.state.frames;
  s.host.resume();
  assert.equal(s.state.frames, frame);
  assert.equal(s.at(60), 260, 'resumed, not yet drawn: still that frame');
  assert.deepEqual(s.click(60), ['b']);
  s.state.shift = 200;
  await settled(s.c, () => { s.page.style.color = 'rgb(5, 5, 5)'; });
  // the content attribute off and on: unmounted and mounted again (HostRuntime.remounted)
  s.c.removeAttribute('content');
  await frames(2);
  s.c.setAttribute('content', 'drawable');
  await null; await null;
  assert.equal(s.at(60), 60, 'mounted again: no picture, no map');
});
