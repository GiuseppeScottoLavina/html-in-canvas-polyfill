// runPump and the first build of a drawable (never built: its canvas cannot paint before that build lands). Such a canvas goes before the canvases with older damage,
// and one first build per pump may start on credit while the cost bucket owes less than one bucket. Found on an iPad Pro in BoilieLab: a page change creates a canvas
// for the page, and its first build waited 130-390 ms behind builds of other canvases that had spent the bucket.
// The real runPump, CostBudget and DamageTracker, a controlled clock. One pump per test, from a bucket level set by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CostBudget, runPump, createPumpState } from '../../../src/snapshot/store/pump.js';
import { DamageTracker } from '../../../src/snapshot/store/damage.js';

const options = { maxDpr: 2.5, maxSnapshotFps: 60, maxSurfacePixels: 33554432, maxTotalSurfaceBytes: 536870912, inkMargin: 24, interactionFloorFps: 0, nodeBudget: { soft: 350, hard: 3000, absolute: 20000 } };
const BUDGET = { mainThreadMs: 4, mainThreadShare: 0.35, maxInFlight: 2, interaction: false };
/** one bucket at the default share: 0.35 x 60 ms */
const CAP = 21;
let ids = 0;

/** a canvas with `n` drawables; warm ones have a measured cost (`cost` ms), new ones none (costEma null: their first build) */
function canvas(name, n, cost) {
  const record = {
    id: ++ids, name, frameCap: 0, state: 'active',
    contentBox: { width: 100, height: 100, gridScaleX: 1, gridScaleY: 1 },
    layer: { element: {}, isLaidOut: () => true, borderBoxSize: () => ({ width: 100, height: 100 }) },
  };
  return Array.from({ length: n }, (_, i) => ({
    el: { name: `${name}${i}`, localName: 'div', parentElement: null, matches: () => false }, record, incarnation: 0, surface: cost === null ? null : {}, geo: null,
    decoding: 0, costEma: cost, landRate: null, landDev: 0, lastNodes: 1, lastTakeAt: 0, firstTakeAt: 0, notBefore: 0, refused: false, lost: false, ovSeq: 0,
  }));
}

/**
 * One pump at t = 1000 with the bucket at `level` (no refill: its clock is the pump's). `damaged` gives each drawable's damage time (older = smaller).
 * Returns the builds in start order with their Job fields, and the PumpResult.
 */
function pumpOnce(entries, { level, damaged = () => 900, budget = BUDGET } = {}) {
  const now = 1000;
  const damage = new DamageTracker();
  for (const e of entries) damage.mark(e.el, null, 'mutation', damaged(e));
  const state = createPumpState();
  state.bucket.started = true; state.bucket.last = now; state.bucket.level = level;
  /** @type {string[]} */ const order = [];
  const deps = {
    damage, state, inFlight: new Map(), jobs: new Set(), landed: [],
    host: { entries: () => entries, usedBytes: () => 0, translationOf: () => null, notLaidOut() {}, empty() {}, refuse() {}, reduced() {}, landed() {}, fail: (_j, error) => { throw error; } },
    capture: (request) => { order.push(request.element.name); return { url: 'data:image/svg+xml,test' }; },
    decode: () => new Promise(() => {}), resources: {}, interaction: () => ({}), maxPerDrawable: 1,
  };
  const out = runPump({ options, window: { devicePixelRatio: 1 }, now: () => now }, deps, now, budget);
  const jobs = [...deps.jobs].map((j) => ({ el: j.entry.el.name, first: j.first, borrowed: j.borrowed, estCost: j.estCost }));
  return { order, jobs, out, level: state.bucket.level };
}

test('CostBudget.canBorrow: a first build may borrow while the bucket owes less than one bucket (share x 60 ms)', () => {
  const b = new CostBudget();
  b.refill(0, 0.35);
  assert.equal(b.level, CAP);
  for (const [level, ok] of [[5, true], [0, true], [-1, true], [-20.9, true], [-CAP, false], [-40, false]]) {
    b.level = level;
    assert.equal(b.canBorrow(0.35), ok, `level ${level}`);
  }
});

test('first build: with the bucket spent by other canvases (and owing less than one bucket), the first build of a new canvas starts on credit and is marked borrowed', () => {
  const page = canvas('page', 1, null);
  const { order, jobs, out } = pumpOnce(page, { level: -14 });
  assert.deepEqual(order, ['page0'], 'main: it waited 40 ms for the refill, and longer behind the builds of other canvases');
  assert.deepEqual(jobs, [{ el: 'page0', first: true, borrowed: true, estCost: 3 }]);
  assert.equal(out.started, 1);
});

test('first build: no credit once the bucket owes a whole bucket, so a stream of new drawables cannot take more than its share', () => {
  const page = canvas('page', 1, null);
  const { order, out } = pumpOnce(page, { level: -CAP - 1 });
  assert.deepEqual(order, []);
  assert.ok(out.moreWork && Math.abs(out.nextDueAt - (1000 + (CAP + 1) / 0.35)) < 1e-6, `waits for the refill: next due ${out.nextDueAt}`);
});

test('first build: one build on credit per pump (three new drawables, bucket spent: one starts, the others wait for the refill)', () => {
  const page = canvas('page', 3, null);
  const { order, jobs } = pumpOnce(page, { level: -2 });
  assert.equal(order.length, 1);
  assert.equal(jobs[0].borrowed, true);
});

test('first build (control): a build of a drawable built before never borrows; a first build that finds the bucket full is not marked borrowed', () => {
  assert.deepEqual(pumpOnce(canvas('warm', 1, 8), { level: -2 }).order, [], 'a warm drawable waits for the refill as before');
  const full = pumpOnce(canvas('page', 1, null), { level: 10 });
  assert.deepEqual(full.jobs.map((j) => j.borrowed), [false]);
});

test('first build: the canvas with a drawable never built goes before a canvas with older damage, so it finds the bucket before the other spends it', () => {
  const other = canvas('other', 1, 30);
  const page = canvas('page', 1, null);
  // the other canvas's damage is older (an animation, or a change of the same task made before the page canvas was created)
  const { order } = pumpOnce([...other, ...page], { level: 2, damaged: (e) => (e.el.name.startsWith('other') ? 100 : 900) });
  assert.deepEqual(order, ['page0'], 'main: the other canvas built first (30 ms charged) and the page waited for the refill');
});

test('first build (control): an input pump still serves the canvas with input damage first', () => {
  const other = canvas('other', 1, 30);
  const page = canvas('page', 1, null);
  const now = 1000;
  const damage = new DamageTracker();
  damage.mark(other[0].el, null, 'active', 900);
  damage.mark(page[0].el, null, 'forced', 950);
  const state = createPumpState();
  state.bucket.started = true; state.bucket.last = now; state.bucket.level = 2;
  const order = [];
  const all = [...other, ...page];
  const deps = {
    damage, state, inFlight: new Map(), jobs: new Set(), landed: [],
    host: { entries: () => all, usedBytes: () => 0, translationOf: () => null, notLaidOut() {}, empty() {}, refuse() {}, reduced() {}, landed() {}, fail: (_j, error) => { throw error; } },
    capture: (request) => { order.push(request.element.name); return { url: 'data:image/svg+xml,test' }; },
    decode: () => new Promise(() => {}), resources: {}, interaction: () => ({}), maxPerDrawable: 1,
  };
  runPump({ options, window: { devicePixelRatio: 1 }, now: () => now }, deps, now, { ...BUDGET, urgent: true });
  assert.equal(order[0], 'other0');
});
