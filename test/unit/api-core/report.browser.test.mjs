// The console line and the report entry of a caught error (src/api/report.js).
import { test, assert } from '/test/unit/lib/t.js';
import { createReporter, buildReport } from '/src/api/report.js';

/** a reporter with the lines it logs, and the errors of its report */
function rig() {
  /** @type {any[][]} */ const lines = [];
  const reporter = createReporter(/** @type {any} */ ({ console: { error: (/** @type {any[]} */ ...a) => lines.push(a) }, performance, CustomEvent }), /** @type {any} */ ({}));
  const env = /** @type {any} */ ({ reporter, window, registry: { all: () => [] } });
  const native = /** @type {any} */ ({ present: [], missing: [], legacyNames: [], gaps: [] });
  return { reporter, lines, errors: () => buildReport(env, { version: '0', mode: 'polyfill', native }).errors.map((e) => e.message) };
}

/** what `uncapturederror` carries: an object with a message that is not an Error (GPUValidationError where the browser has it) @param {string} message */
function gpuError(message) {
  const G = /** @type {any} */ (globalThis).GPUValidationError;
  return G ? new G(message) : new (class GPUValidationError { get message() { return message; } })();
}

test('a GPU error keeps its class and its text, in the console string and in the report', () => {
  const r = rig();
  const error = gpuError('the copy is larger than the texture');
  assert.ok(!(error instanceof Error));
  r.reporter.caught(error, 'effects:gpu-error');
  assert.equal(r.lines[0][0], '[hic-live-polyfill] internal error in effects:gpu-error: GPUValidationError: the copy is larger than the texture');
  assert.equal(r.lines[0][1], error, 'the object is logged too');
  assert.deepEqual(r.errors(), ['GPUValidationError: the copy is larger than the texture']);
});

test('two different GPU errors are two lines, the same one again is none', () => {
  const r = rig();
  for (const m of ['one', 'two', 'one']) r.reporter.caught(gpuError(m), 'effects:gpu-error');
  assert.equal(r.lines.length, 2);
  assert.equal(r.errors().length, 3);
});

test('errors, errors of another window and thrown values that are no error', () => {
  const r = rig();
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const foreign = new (/** @type {any} */ (frame.contentWindow).TypeError)('far');
  frame.remove();
  for (const e of [new RangeError('near'), foreign, 'text', undefined, null, { message: 5 }]) r.reporter.caught(e, 'x');
  assert.deepEqual(r.errors(), ['RangeError: near', 'TypeError: far', 'Error: text', 'Error: undefined', 'Error: null', 'Error: [object Object]']);
});
