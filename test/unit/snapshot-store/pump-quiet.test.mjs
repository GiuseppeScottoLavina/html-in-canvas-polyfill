// PumpResult.quietUntil: set only when the pump started nothing, every drawable with damage waits for a known time and nothing else is in progress, so the
// scheduler may stop its frame loop until then (scheduler.test.mjs, "quiet wait"). The real runPump and DamageTracker with a fake host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPump, createPumpState } from '../../../src/snapshot/store/pump.js';
import { DamageTracker } from '../../../src/snapshot/store/damage.js';

const options = { maxDpr: 2.5, maxSnapshotFps: 60, maxSurfacePixels: 33554432, maxTotalSurfaceBytes: 536870912, inkMargin: 24, interactionFloorFps: 0, nodeBudget: { soft: 350, hard: 3000, absolute: 20000 } };
const BUDGET = { mainThreadMs: 4, mainThreadShare: 0.35, maxInFlight: 2, interaction: false };

/** a canvas with drawables over the hard node budget (built at most every 250 ms), the last build at t=1000, damaged again at t=1010 */
function setup({ busy = () => false, drawables = 1 } = {}) {
  const record = { id: 1, frameCap: 0, state: 'active', contentBox: { width: 100, height: 100, gridScaleX: 1, gridScaleY: 1 }, layer: { element: {}, isLaidOut: () => true, borderBoxSize: () => ({ width: 100, height: 100 }) } };
  const damage = new DamageTracker();
  const entries = Array.from({ length: drawables }, (_, i) => ({
    el: { i, localName: 'div', parentElement: null, matches: () => false }, record, incarnation: 0, surface: {}, geo: null, decoding: 0, costEma: 2, landRate: null, landDev: 0,
    lastNodes: 5000, lastTakeAt: 1000, firstTakeAt: 0, notBefore: 0, refused: false, lost: false, ovSeq: 0,
  }));
  let clock = 1010;
  for (const e of entries) damage.mark(e.el, { x: 0, y: 0, width: 10, height: 10 }, 'mutation', clock);
  let captures = 0;
  const deps = {
    damage, state: createPumpState(), inFlight: new Map(), jobs: new Set(), landed: [],
    host: { entries: () => entries, usedBytes: () => 0, translationOf: () => null, notLaidOut() {}, empty() {}, refuse() {}, reduced() {}, landed() {}, fail: (_j, e) => { throw e; }, ...(busy ? { busy } : {}) },
    capture: () => { captures++; return { url: 'data:image/svg+xml,test' }; },
    decode: () => new Promise(() => {}), resources: {}, interaction: () => ({}), maxPerDrawable: 1,
  };
  const pump = (at = clock, urgent = false) => { clock = at; return runPump({ options, window: { devicePixelRatio: 1 }, now: () => clock }, deps, at, { ...BUDGET, urgent }); };
  return { entries, deps, pump, advance: (ms) => { clock += ms; }, captures: () => captures };
}

test('quietUntil: a drawable held by the node budget (next build at t=1250) and nothing else in progress', () => {
  const t = setup();
  const out = t.pump(1010);
  assert.equal(out.started, 0);
  assert.equal(out.moreWork, true);
  assert.equal(out.nextDueAt, 1250);
  assert.equal(out.quietUntil, 1250);
});

test('quietUntil (control): null while the host is busy or does not say, a build decodes, a result waits to be committed, or a drawable is skipped without a due time', () => {
  /** @type {Array<[string, (t: ReturnType<typeof setup>) => void, object?]>} */
  const cases = [
    ['host busy', () => {}, { busy: () => true }],
    ['host without busy()', () => {}, { busy: null }],
    ['a decode in flight', (t) => { t.deps.jobs.add({}); }],
    ['a split decode not started yet', (t) => { t.entries[1].decoding = 1; }, { drawables: 2 }],
    ['a landed result', (t) => { t.deps.landed.push({ entry: t.entries[0] }); }],
    ['a refused drawable', (t) => { t.entries[1].refused = true; }, { drawables: 2 }],
    ['a drawable that is not laid out', (t) => { const el = t.entries[1].el; const laid = t.entries[0].record.layer.isLaidOut; t.entries[0].record.layer.isLaidOut = (e) => e !== el && laid(e); }, { drawables: 2 }],
  ];
  for (const [name, arrange, o] of cases) {
    const t = setup(o);
    arrange(t);
    const out = t.pump(1010);
    assert.equal(out.moreWork, true, name);
    assert.equal(out.quietUntil, null, name);
  }
});

test('quietUntil (control): null for a wait under 50 ms', () => {
  const t = setup();
  const out = t.pump(1210);
  assert.equal(out.nextDueAt, 1250);
  assert.equal(out.quietUntil, null);
});

test('quietUntil (control): null when a build started, and when nothing is pending', () => {
  const t = setup();
  const out = t.pump(1300);
  assert.equal(out.started, 1);
  assert.equal(out.quietUntil, null);
  assert.equal(t.captures(), 1);
  const idle = t.pump(1400);
  assert.equal(idle.moreWork, false);
  assert.equal(idle.quietUntil, null);
});

test('PumpHost.prepare: work done ahead fills the pump, the build starts in the next one; an urgent pump asks only for a drawable never shown', () => {
  const t = setup();
  t.entries[0].lastNodes = 10;
  const asked = [];
  let left = 1;
  t.deps.host.prepare = (e) => { asked.push(e); return left-- > 0; };
  const out = t.pump(1010);
  assert.deepEqual([out.started, t.captures(), out.moreWork, out.nextDueAt], [0, 0, true, 1010], 'prepared: no build, again at the next frame');
  assert.equal(t.pump(1018).started, 1);
  assert.equal(asked.length, 2);
});

test('in an urgent pump a heavy first build (put off) of a frame or more decodes in a later task; any other first build at once (their decodes would pile up behind the last build, past the cap of the paint gate), as a build with an older picture', () => {
  for (const [version, syncMs, later, putOff] of [[null, 10, 1, true], [null, 10, 0, false], [{}, 10, 0, true], [null, 2, 0, true]]) {
    const t = setup();
    Object.assign(t.entries[0], { version, putOff, lastNodes: 10 });
    const tasks = [];
    t.deps.nextTask = (fn) => tasks.push(fn);
    t.deps.capture = () => { t.advance(syncMs); return { url: 'data:image/svg+xml,test' }; };
    t.pump(1010, true);
    assert.equal(tasks.length, later, `version ${!!version}, ${syncMs} ms, put off ${putOff}`);
    assert.equal(t.deps.jobs.size, later ? 0 : 1);
  }
});

test('PumpHost.heavy: the first build in an urgent pump is put off once; control: an older picture, or a light drawable, is not', () => {
  const run = (version, costEma, heavy) => {
    const t = setup();
    Object.assign(t.entries[0], { version, costEma, lastNodes: 10 });
    t.deps.host.heavy = () => heavy;
    return [t.pump(1010, true).started, t.pump(1018, true).started];
  };
  assert.deepEqual(run(null, null, true), [0, 1], 'the next pump builds it, urgent or not');
  assert.deepEqual(run({}, 2, true)[0], 1);
  assert.deepEqual(run(null, null, false)[0], 1);
});

test('a long frame (an app\'s click handler, the layout after it): builds that were long last time and stand alone all wait for the next frame, once', () => {
  /** the builds started by three pumps, each `frameMs` into its frame; the same drawables are damaged again before the third. `entries`: what the test sets on each drawable */
  const run = (frameMs, { entries = [{}], cause = 'mutation', urgent = false, focus = null, inside = true } = {}) => {
    const t = setup({ drawables: entries.length });
    t.entries.forEach((e, i) => {
      Object.assign(e, { version: {}, lastNodes: 10, syncMs: 12, pacedAt: 500, lastTakeAt: 500, ...entries[i] });
      e.el.contains = () => inside;
      if (cause !== 'mutation') t.deps.damage.mark(e.el, null, cause, 1010);
    });
    t.deps.interaction = () => ({ focus });
    const at = (now) => runPump({ options, window: { devicePixelRatio: 1 }, now: () => now }, t.deps, now, { ...BUDGET, maxInFlight: 9, urgent, frameMs });
    const first = at(1010), second = at(1027);
    for (const e of t.entries) { t.deps.damage.mark(e.el, null, 'mutation', 1030); e.decoding = 0; e.syncMs = 12; }
    return { started: [first.started, second.started, at(1060).started], first };
  };
  const late = run(25, { entries: [{}, { syncMs: 1 }] });
  assert.deepEqual(late.started, [0, 2, 2], 'none of them starts, the light one neither; the next pump builds both, in a long frame too; then they are a stream');
  assert.deepEqual([late.first.moreWork, late.first.nextDueAt, late.first.quietUntil], [true, 1010, null], 'and is asked for at the next frame');
  assert.deepEqual(run(25, { entries: [{ syncMs: 5 }, { syncMs: 5 }] }).started[0], 0, 'heavy together');
  const field = { matches: (s) => s.includes('input'), isContentEditable: false }, button = { matches: () => false, isContentEditable: false };
  for (const [why, more] of [['an input event sent by a script, the focus on a button', { cause: 'input', focus: button }], ['the same, no focus', { cause: 'input' }], ['the focus in a field elsewhere', { cause: 'input', focus: field, inside: false }],
    ['a press built it a moment ago', { entries: [{ lastTakeAt: 990 }] }]]) assert.equal(run(25, more).started[0], 0, `waits: ${why}`);
  for (const [why, frameMs, more] of [
    ['a frame of ordinary length', 15, {}], ['light builds', 25, { entries: [{ syncMs: 3 }] }], ['one of a stream of changes', 25, { entries: [{ pacedAt: 900 }] }],
    ['what is typed in a field', 25, { cause: 'input', focus: field }], ['focus', 25, { cause: 'focus' }], ['a press', 25, { cause: 'active' }], ['an urgent pump', 25, { urgent: true }],
    ['a drawable never shown', 25, { entries: [{ version: null, surface: null, costEma: null, syncMs: undefined }] }],
  ]) assert.ok(run(frameMs, more).started[0] >= 1, `not put off: ${why}`);
});
