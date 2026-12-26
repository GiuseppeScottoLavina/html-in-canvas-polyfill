// The pure parts of src/snapshot/capture/webkit-baseline.js: how far the picture paints a line from where the page does, and which elements a selector that counts siblings reaches.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRules, skipParens, splitSelectorList } from '../../../src/snapshot/capture/css-rewrite.js';
import { splitCompounds } from '../../../src/snapshot/capture/css-shake.js';
import { baselineError, countingAnchors, shiftStyle } from '../../../src/snapshot/capture/webkit-baseline.js';
import { onLayoutGrid } from '../../../src/snapshot/capture/webkit-grid.js';

test('baselineError: the picture rounds to a css px, the page to a device px (WebKit 27, DPR 2 and 3, measured)', () => {
  // [baseline, DPR 2, DPR 3]
  for (const [base, two, three] of [[44, 0, 0], [44.17, 0, -0.3333], [44.24, 0, -0.3333], [44.25, -0.5, -0.3333], [44.49, -0.5, -0.3333], [44.5, 0.5, 0.3333], [44.73, 0.5, 0.3333], [44.75, 0, 0.3333], [44.9, 0, 0]]) {
    assert.equal(baselineError(base, 2), two, `${base} at DPR 2`);
    assert.equal(baselineError(base, 3), three, `${base} at DPR 3`);
    assert.equal(baselineError(base, 1), 0, `${base} at DPR 1`);
  }
  assert.equal(baselineError(44.3, 2, 24), -0.5, 'whole ink above the drawable changes nothing');
  assert.equal(baselineError(44.3, 2, 0.5), 0, 'half a px of it does');
});

test('onLayoutGrid: truncated to 1/64 px, float noise under a whole step forgiven', () => {
  assert.equal(onLayoutGrid(44.5605), 44.546875);
  assert.equal(onLayoutGrid(36.90625), 36.90625);
  assert.equal(onLayoutGrid(36.9061), 36.90625);
});

test('shiftStyle: turned by nothing visible where the shift is not a whole number of px of the picture, which WebKit would round', () => {
  assert.equal(shiftStyle(0.5, 2), 'translate:0 -0.5px!important;');
  assert.equal(shiftStyle(-0.3333, 3), 'translate:0 0.3333px!important;');
  assert.equal(shiftStyle(0.5, 1), 'translate:0 -0.5px!important;rotate:.001deg!important;');
  assert.equal(shiftStyle(-0.3333, 2), 'translate:0 0.3333px!important;rotate:.001deg!important;');
});

test('countingAnchors: what counts siblings, without what counts, below its ancestors', () => {
  const read = { parseRules, skipParens, splitCompounds, splitSelectorList };
  const of = (/** @type {string} */ css) => countingAnchors(css, read)?.map((a) => a.replace(/\s+/g, ' '));
  assert.deepEqual(of('.plain{x:y} p::first-letter{x:y} [title~="a"]{x:y}'), []);
  assert.deepEqual(of('.brand > span:last-child > b{x:y}'), ['.brand > span']);
  assert.deepEqual(of('.a > :not(:last-child){x:y}'), ['.a > *']);
  assert.deepEqual(of('tr:nth-child(2n + 1) td::before{x:y}'), ['tr']);
  assert.deepEqual(of(':where(.x) :where(nav li:not(:last-child))::after{x:y}'), ['nav li']);
  assert.deepEqual(of(':where(td:first-child, th):hover{x:y}'), [':is(td):hover']);
  assert.deepEqual(of('.k .a + .b{x:y}'), ['.k .a + .b'], 'broken only where it matches now');
  assert.deepEqual(of('.k > * + .b{x:y}'), ['.k > .b'], 'the added element could be the first');
  assert.deepEqual(of('@media (min-width: 1px){@layer x{ul > li:only-child{x:y}}}'), ['ul > li']);
  assert.equal(countingAnchors('.a{ & b:last-child{x:y} }', read), null, 'nested: not read');
});
