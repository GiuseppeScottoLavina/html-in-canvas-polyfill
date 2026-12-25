// The caret of a field that just got the focus, in Safari: it comes with the tile that brings the pixels under it, never by reading the surface (the next upload to the
// GPU waited 22 to 31 ms for that read on an iPad Pro); when no tile comes, it is shown all the same. Run in Chrome with WebKit's user agent.
import { test, assert } from '/test/unit/lib/t.js';
import { makeRig, RGBA, until } from './helpers.mjs';

Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15' });
Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: undefined });
const { currentEngine } = await import('/src/util/engine.js');

const CARET = { rect: { x: 10, y: 10, width: 1, height: 16 }, color: 'rgb(0,0,255)' };

/** A drawable with a focused field and its first tile drawn; `reads` counts the surface reads into another canvas. @param {any} t */
async function field(t) {
  let caretVisible = true;
  let focus = null;
  const rig = await makeRig(t, { caretOf: () => CARET, frameRect: () => ({ x: 5, y: 8, width: 60, height: 20 }), interaction: { snapshot: () => ({ hover: new Set(), active: new Set(), focus, focusVisible: false, caretVisible }) } });
  rig.record.layer.nearestDrawable = () => a;
  rig.env.scheduler = { damage: (/** @type {any} */ _r, /** @type {any} */ cause, /** @type {any} */ el, /** @type {any} */ rect) => rig.store.markDamage(el, rect, cause) };
  const a = rig.add('a', 80, 40);
  const input = document.createElement('input');
  a.append(input);
  await rig.build(a);
  const reads = /** @type {any[]} */ ([]);
  const protos = [OffscreenCanvasRenderingContext2D.prototype, CanvasRenderingContext2D.prototype];
  const natives = protos.map((p) => p.drawImage);
  protos.forEach((p, i) => { p.drawImage = /** @type {any} */ (function (/** @type {any} */ img, /** @type {any[]} */ ...r) { if (img === rig.store.version(a)?.surface) reads.push(r); return /** @type {any} */ (natives[i]).call(this, img, ...r); }); });
  t.cleanup(() => protos.forEach((p, i) => { p.drawImage = natives[i]; }));
  const focusIt = () => { focus = input; input.focus({ preventScroll: true }); rig.store.caretNow(a, input); };
  return { rig, a, reads, focusIt, blink: (/** @type {boolean} */ on) => { caretVisible = on; rig.store.markDamage(a, null, 'caret'); return rig.store.commitLanded(); }, at: () => rig.css(a, 10, 14) };
}

test('the first focus never reads the surface: the caret comes with the tile of the focus, and blinks from its pixels', async (t) => {
  assert.equal(currentEngine().engine, 'webkit');
  const { rig, a, reads, focusIt, blink, at } = await field(t);
  focusIt();
  rig.store.markDamage(a, { x: 0, y: 0, width: 80, height: 40 }, 'focus');
  rig.store.commitLanded();
  assert.deepEqual(at(), RGBA.red, 'not yet');
  rig.script.push({ caret: CARET, color: 'lime' });
  rig.pump();
  await until(() => rig.store.hasLanded(), 3000, 'the tile');
  rig.store.commitLanded();
  assert.deepEqual(at(), RGBA.blue, 'with the tile');
  blink(false);
  assert.deepEqual(at(), RGBA.lime, 'lifted: the pixels of the new tile');
  blink(true);
  assert.deepEqual(at(), RGBA.blue);
  assert.equal(reads.length, 0, 'the surface was never read');
  assert.equal(rig.reports.caught.length, 0);
});

test('a tile that is late or never lands: the caret is shown after 100 ms, read from the surface', async (t) => {
  const { rig, a, reads, focusIt, blink, at } = await field(t);
  rig.deferDecode = true;
  focusIt();
  rig.store.markDamage(a, null, 'focus');
  rig.pump();
  const t0 = performance.now();
  rig.store.commitLanded();
  assert.equal(reads.length, 0);
  await until(() => rig.store.hasLanded(), 2000, 'the store asks for a commit by itself');
  assert.ok(performance.now() - t0 >= 95, `waited for the tile first (${performance.now() - t0} ms)`);
  rig.store.commitLanded();
  assert.deepEqual(at(), RGBA.blue);
  assert.equal(reads.length, 1);
  blink(false);
  assert.deepEqual(at(), RGBA.red, 'and lifted right');
});

test('no tile on its way (nothing pending): the caret is shown at once', async (t) => {
  const { rig, reads, focusIt, at } = await field(t);
  focusIt();
  rig.store.commitLanded();
  assert.deepEqual(at(), RGBA.blue);
  assert.equal(reads.length, 1);
});

test('the focus left before the tile came: no caret appears later', async (t) => {
  const { rig, a, focusIt, at } = await field(t);
  rig.deferDecode = true;
  focusIt();
  rig.store.markDamage(a, null, 'focus');
  rig.pump();
  rig.store.commitLanded();
  rig.store.caretNow(a, null);
  rig.store.commitLanded();
  await new Promise((ok) => setTimeout(ok, 150));
  rig.store.commitLanded();
  assert.deepEqual(at(), RGBA.red);
});
