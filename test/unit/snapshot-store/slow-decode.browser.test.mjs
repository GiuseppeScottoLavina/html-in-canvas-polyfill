// A decode that takes seconds is a wait, not work: it does not stop the builds of the other drawables for its time / mainThreadShare, and once it is stuck a newer change
// of its own drawable is built past it. The older result is refused when it lands, and maxInFlight holds. A controlled clock and decoder, real tiles.
import { test, assert } from '/test/unit/lib/t.js';
import { makeRig, RGBA, until } from './helpers.mjs';

/** @param {any} t @param {object} [cfg] */
async function slow(t, cfg) {
  const rig = await makeRig(t, cfg);
  const now = rig.env.now;
  let ahead = 0;
  rig.env.now = () => now() + ahead;
  return Object.assign(rig, {
    budget: { mainThreadMs: 1000, mainThreadShare: 0.35, maxInFlight: 2, interaction: false },
    skip: (/** @type {number} */ ms) => { ahead += ms; },
    pumpNow: (/** @type {object} */ more = {}) => rig.store.pump(rig.env.now(), { ...rig.budget, ...more }),
  });
}

test('a decode of 2.5 s holds the next builds back for a fifth of a second, not for seven seconds; synchronous work is charged in full', async (t) => {
  const rig = await slow(t);
  const a = rig.add('a', 60, 40), b = rig.add('b', 60, 40);
  await rig.build(a);
  await rig.build(b);
  rig.skip(1000);
  rig.deferDecode = true;
  rig.store.markDamage(a, null, 'input');
  assert.equal(rig.pumpNow().started, 1);
  rig.skip(2500);
  await rig.release();
  rig.store.commitLanded();
  rig.store.markDamage(b, null, 'input');
  rig.pumpNow(); // the bucket is refilled for the time that passed, then holds what the decode was charged
  rig.skip(250);
  const { started } = rig.pumpNow();
  assert.ok(started === 1 || rig.pending.length === 1, 'b is built within 250 ms');

  // control: the same wait as main-thread work is charged whole
  const busy = await slow(t, { virtualBusy: true });
  const c = busy.add('c', 60, 40);
  await busy.build(c);
  busy.skip(1000);
  busy.script.push({ busyMs: 400 });
  busy.store.markDamage(c, null, 'input');
  assert.equal(busy.pumpNow().started, 1);
  await until(() => busy.store.hasLanded());
  busy.store.commitLanded();
  busy.store.markDamage(c, null, 'input');
  busy.skip(600);
  assert.equal(busy.pumpNow().started, 0, '400 ms of work at a share of 0.35 keep the bucket empty for longer than 600 ms');
});

test('a stuck decode: one newer build passes it after 600 ms, the older result is refused when it lands', async (t) => {
  const rig = await slow(t);
  const a = rig.add('a', 60, 40);
  await rig.build(a);
  rig.skip(1000);
  rig.deferDecode = true;
  rig.color = 'blue';
  rig.store.markDamage(a, null, 'input');
  assert.equal(rig.pumpNow().started, 1);
  rig.color = 'lime';
  rig.store.markDamage(a, null, 'input');
  rig.skip(400);
  assert.equal(rig.pumpNow().started, 0, 'a decode of 400 ms is waited for');
  rig.skip(300);
  assert.equal(rig.pumpNow({ maxInFlight: 1 }).started, 0, 'maxInFlight holds');
  assert.equal(rig.pumpNow().started, 1, 'after 600 ms the newer change is built');
  rig.color = 'black';
  rig.store.markDamage(a, null, 'input');
  rig.skip(3000);
  assert.equal(rig.pumpNow({ maxInFlight: 8 }).started, 0, 'one build may pass, not two');
  await rig.release(1);
  rig.store.commitLanded();
  assert.deepEqual(rig.css(a, 10, 10), RGBA.lime, 'the newer change shows');
  await rig.release(0);
  rig.store.commitLanded();
  assert.deepEqual(rig.css(a, 10, 10), RGBA.lime, 'the older one is refused');
});
