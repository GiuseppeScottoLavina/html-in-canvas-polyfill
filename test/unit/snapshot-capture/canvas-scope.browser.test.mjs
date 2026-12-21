// Where an SVG resource lies relative to the drawable canvases: the flat tree decides (WPT privacy/svg/svg-*-slot-assigned).
import { test, assert, fixture } from '/test/unit/lib/t.js';
import { inDrawableCanvas } from '/src/util/canvas-scope.js';

test('a resource slotted into a drawable canvas is inside it, slotted out of it is outside; control: a plain light child and an element in a plain canvas', () => {
  const root = fixture('<div id="host"><svg id="res" width="0" height="0"><clipPath id="c"/></svg></div><canvas><svg><clipPath id="plain"/></svg></canvas><canvas content="drawable"><svg><clipPath id="light"/></svg></canvas>');
  const host = /** @type {HTMLElement} */ (root.querySelector('#host'));
  const shadow = host.attachShadow({ mode: 'open', slotAssignment: 'manual' });
  shadow.innerHTML = '<slot id="out"></slot><canvas content="drawable"><slot id="in"></slot></canvas>';
  const res = /** @type {Element} */ (root.querySelector('#res'));
  const clip = /** @type {Element} */ (root.querySelector('#c'));
  /** @type {HTMLSlotElement} */ (shadow.getElementById('out')).assign(res);
  assert.equal(inDrawableCanvas(clip), false, 'slotted outside the canvas');
  /** @type {HTMLSlotElement} */ (shadow.getElementById('in')).assign(res);
  assert.equal(inDrawableCanvas(clip), true, 'slotted into the canvas');
  assert.equal(inDrawableCanvas(/** @type {Element} */ (root.querySelector('#light'))), true, 'control: a light child of a drawable canvas');
  assert.equal(inDrawableCanvas(/** @type {Element} */ (root.querySelector('#plain'))), false, 'control: a plain canvas');
});
