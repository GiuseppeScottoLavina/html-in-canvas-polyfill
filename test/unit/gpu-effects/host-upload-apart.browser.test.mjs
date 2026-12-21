// A slow upload of the whole source is a frame's work by itself: the render comes in the next frame, and never later (effect-host.js uploadApart). Skipped LOUDLY without WebGPU.
import { test, assert } from '/test/unit/lib/t.js';
import { EVENTS } from '/src/contracts/events.js';
import { createEffectHost } from '/src/effects/effect-host.js';
import { gpuAvailable, makeRig } from './lib/rig.mjs';

const GPU = await gpuAvailable();
console.error(`host upload tests: WebGPU ${GPU ? 'available' : 'NOT available'}`);
const gtest = (name, fn) => (GPU ? test(name, fn, { timeout: 20000 }) : test.skip(`SKIPPED: no WebGPU - ${name}`, fn));

/** A host whose clock moves by `uploadMs` at every upload; `frames` collects the source version of every rendered frame. */
async function scene(t, uploadMs) {
  const rig = makeRig({ paint: (g, w, h) => { g.fillStyle = 'rgb(0,128,0)'; g.fillRect(0, 0, w, h); } });
  let skew = 0;
  rig.env.now = () => 100 + skew;
  const { copyExternalImageToTexture } = GPUQueue.prototype;
  GPUQueue.prototype.copyExternalImageToTexture = function copy(...a) { skew += uploadMs; return copyExternalImageToTexture.apply(this, a); };
  t.cleanup(() => { GPUQueue.prototype.copyExternalImageToTexture = copyExternalImageToTexture; });
  const host = await createEffectHost(rig.env, rig.deps, rig.canvas, rig.source, { maxDpr: 1 });
  t.cleanup(() => host.destroy());
  const shown = [];
  rig.canvas.addEventListener(EVENTS.EFFECT_FRAME, (e) => shown.push(e.detail.sourceVersion));
  return { rig, host, shown, dirty: { x: 0, y: 0, width: 40, height: 40 } };
}

gtest('a slow whole upload is rendered in the next frame, also when that frame is not due under the frame cap; the frame that uploads asks for it', async (t) => {
  const { rig, host, shown } = await scene(t, 6);
  const a = rig.commit();
  assert.equal(rig.tick(), true, 'another frame is asked for');
  assert.deepEqual([shown.length, host.stats().uploads], [0, 1], 'uploaded, not rendered');
  rig.tick(performance.now(), false);
  assert.deepEqual(shown, [a.id]);
  assert.equal(rig.tick(), false, 'and the loop sleeps');
  assert.equal(shown.length, 1);
  const b = rig.commit();
  rig.tick(); rig.tick();
  assert.deepEqual(shown, [a.id, b.id], 'the same for a later picture');
});

gtest('a source that is new at every frame is rendered every second frame at least, always the newest; a dirty part and a quick upload are rendered at once', async (t) => {
  const { rig, shown, dirty } = await scene(t, 6);
  let v;
  for (let i = 0; i < 8; i++) { v = rig.commit(); rig.tick(); }
  assert.equal(shown.length, 4);
  assert.equal(shown[3], v.id);
  const part = rig.commit(dirty);
  rig.tick();
  assert.equal(shown.at(-1), part.id, 'a partial update (typing) never waits');
  const quick = await scene(t, 1);
  const q = quick.rig.commit();
  quick.rig.tick();
  assert.deepEqual(quick.shown, [q.id], 'control: an upload under the limit');
});

for (const height of [48, 390]) gtest(`slow upload retains bitmap until draw at height ${height}`, async (t) => {
  const { rig, host, shown } = await scene(t, 9);
  rig.commit();
  rig.tick();
  rig.tick();
  rig.record.contentBox.height = height;
  rig.canvas.style.height = height + 'px';
  const version = rig.commit();
  rig.tick();
  assert.deepEqual([rig.canvas.height, shown.length], [320, 1]);
  host.pause();
  rig.tick();
  assert.equal(rig.canvas.height, 320);
  host.resume();
  rig.tick();
  assert.deepEqual([rig.canvas.height, shown.at(-1)], [height, version.id]);
  assert.equal(rig.geometry.calls.at(-1)[1].canvasTransform.d, height / 320);
});

gtest('no upload without a source and the latest resize wins during a deferred upload', async (t) => {
  const { rig, host, shown } = await scene(t, 12);
  rig.tick();
  assert.equal(host.stats().uploads, 0);
  rig.commit();
  rig.tick();
  rig.tick();
  rig.record.contentBox.height = 390;
  rig.commit();
  rig.tick();
  assert.equal(rig.canvas.height, 320);
  rig.record.contentBox.height = 48;
  const latest = rig.commit();
  rig.tick(150, false, 30);
  assert.deepEqual([rig.canvas.height, shown.at(-1), host.stats().uploads], [48, latest.id, 3]);
  assert.equal(rig.tick(), false);
});
