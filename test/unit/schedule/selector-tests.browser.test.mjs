// selector-tests.js: an attribute change of an ancestor reaches the drawables only when it turns one of the tests that the rules apply above their subject.
import { test, assert } from '/test/unit/lib/t.js';
import { ancestorTokens, emptyPart, flips, touches } from '/src/schedule/observers/selector-tests.js';

/** @param {string} css  selectors, one per line @returns {import('/src/schedule/observers/selector-tests.js').SelectorPart} */
function partOf(css) {
  const part = emptyPart();
  for (const sel of css.split('\n').filter(Boolean)) ancestorTokens(sel, part.tokens, part.tests);
  return part;
}

/** A MutationRecord of `name` on `el`, whose value is now `now`, that was `old`. @param {Element} el @param {string} name @param {string|null} old @param {string|null} now */
function change(el, name, old, now) {
  if (now === null) el.removeAttribute(name); else el.setAttribute(name, now);
  return /** @type {MutationRecord} */ (/** @type {unknown} */ ({ type: 'attributes', target: el, attributeName: name, attributeNamespace: null, oldValue: old }));
}

test('flips: an attribute test gives another result for the old value than for the new one', () => {
  const el = document.createElement('div');
  const tests = new Set(['[data-renderer=webgpu]']);
  assert.equal(flips(tests, change(el, 'data-renderer', 'loading', 'webgpu')), true);
  assert.equal(flips(tests, change(el, 'data-renderer', 'dom', 'loading')), false, 'neither value is webgpu');
  assert.equal(flips(new Set(['[data-renderer]']), change(el, 'data-renderer', 'dom', 'loading')), false, 'present before and after');
  assert.equal(flips(new Set(['[data-renderer]']), change(el, 'data-renderer', null, 'loading')), true, 'added');
  assert.equal(flips(new Set(['[data-draws~=thumbs]']), change(el, 'data-draws', 'focus', 'focus thumbs')), true);
  assert.equal(flips(new Set(['[data-draws~=thumbs]']), change(el, 'data-draws', 'focus', 'gauges')), false);
  assert.equal(flips(new Set(['[data-x="A" i]']), change(el, 'data-x', 'a', 'b')), true, 'the case flag is applied');
  assert.equal(flips(new Set(['[data-x="A" i]']), change(el, 'data-x', 'a', 'A')), false);
  assert.equal(flips(new Set(['[svg|href]']), change(el, 'href', 'a', 'b')), true, 'a test the browser refuses (an undeclared namespace) counts as a change');
});

test('flips leaves no trace: the probe is detached and the element is not touched', () => {
  const el = document.createElement('div');
  el.setAttribute('data-x', 'b');
  flips(new Set(['[data-x=a]']), /** @type {any} */ ({ type: 'attributes', target: el, attributeName: 'data-x', attributeNamespace: null, oldValue: 'a' }));
  assert.equal(el.getAttribute('data-x'), 'b');
  assert.equal(document.querySelectorAll('[data-x]').length, 0);
});

test('touches: classes and ids by name, attributes by their tests', () => {
  const part = partOf('.stage.live #d\n#main .q\n.wrap[data-renderer=webgpu] .k\n[class*=theme-] .t');
  const el = document.createElement('div');
  assert.equal(touches(part, change(el, 'class', 'stage', 'stage live')), true, 'a class named above a subject');
  assert.equal(touches(part, change(el, 'class', 'stage', 'stage idle')), false, 'a class no rule names; [class*=theme-] gives the same result');
  assert.equal(touches(part, change(el, 'class', 'stage', 'stage theme-dark')), true, 'an attribute test on class');
  assert.equal(touches(part, change(el, 'id', null, 'main')), true);
  assert.equal(touches(part, change(el, 'id', null, 'other')), false);
  assert.equal(touches(part, change(el, 'data-renderer', 'dom', 'loading')), false);
  assert.equal(touches(part, change(el, 'data-renderer', 'loading', 'webgpu')), true);
  assert.equal(touches(part, change(el, 'data-other', null, '1')), false, 'an attribute no rule tests');
});
