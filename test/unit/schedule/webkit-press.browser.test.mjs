// Which presses repaint a control in Safari, run in Chrome with WebKit's user agent (only the engine switch is WebKit's; the UA border of a button is `outset` in both).
// With a trusted press in Safari itself: the `press` scenario of G-mobile.
import { test, assert } from '/test/unit/lib/t.js';
import { createRig } from './_dom.js';

const IOS = new URLSearchParams(location.search).get('file')?.includes('ipad');
Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15' });
Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: undefined });
Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: IOS ? 5 : 0 });
const { currentEngine } = await import('/src/util/engine.js');
const { createInteractionTracker } = await import('/src/schedule/observers/interaction-tracker.js');
const { createCapture } = await import('/src/snapshot/capture/capture.js');
const { paintNativeControl } = await import('/src/snapshot/capture/native-controls.js');

/** 'active' damages of one press and release on `html`, a control drawn before `drawn` times (0: never captured). */
function press(t, html, { css = 'nav .x:active{color:red}', draw = true, before = (/** @type {HTMLElement} */ _el) => {} } = {}) {
  const style = document.createElement('style');
  style.textContent = css;
  document.head.append(style);
  const rig = createRig({ html: `<div drawable id="d" style="width:200px">${html}</div>` });
  const tracker = createInteractionTracker(rig.env, createCapture(rig.env));
  tracker.attach(rig.record);
  t.cleanup(() => { tracker.dispose(); style.remove(); });
  const el = /** @type {HTMLElement} */ (rig.layerEl.querySelector('#d > *'));
  if (draw) paintNativeControl(el, /** @type {Element} */ (el.cloneNode(true)));
  before(el);
  el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  return rig.sink.causes().filter((c) => c === 'active').length;
}
const FULL = 'border:0;background:#246;color:#fff';

test('a button drawn with the author\'s CSS alone repaints on no press; one with the system look, or never drawn, does', (t) => {
  assert.deepEqual([currentEngine().engine, currentEngine().os === 'ios'], ['webkit', !!IOS]);
  assert.equal(press(t, `<button style="${FULL}">x</button>`), 0, 'button');
  assert.equal(press(t, `<input type="submit" style="${FULL}">`), 0, 'input');
  assert.equal(press(t, '<button style="appearance:none;border:0">x</button>'), 0, 'appearance:none');
  assert.equal(press(t, '<button>x</button>'), 2, 'the system look: pressed, released');
  assert.equal(press(t, `<button style="${FULL}">x</button>`, { draw: false }), 2, 'no verdict yet');
});

test('a button that differs only by its colours keeps the UA border, which macOS turns from outset to inset while pressed (iPadOS does not)', (t) => {
  assert.equal(press(t, '<button style="background-color:#cde">x</button>'), IOS ? 0 : 2);
});

test('an :active rule that matches repaints a restyled button all the same', (t) => {
  assert.equal(press(t, `<button class="b" style="${FULL}">x</button>`, { css: '.b:active{background:red!important}' }), 2);
});

test('toggles repaint, one without its appearance does not; a slider, also without its appearance (its thumb stays native), only on macOS; a select and a date field only on iPadOS', (t) => {
  for (const type of ['checkbox', 'radio']) assert.equal(press(t, `<input type="${type}">`), 2, type);
  assert.equal(press(t, '<input type="range">'), IOS ? 0 : 2, 'range');
  assert.equal(press(t, '<input type="range" style="appearance:none">'), IOS ? 0 : 2, 'range, appearance:none');
  assert.equal(press(t, '<select><option>x</select>'), IOS ? 2 : 0, 'select');
  assert.equal(press(t, '<input type="date">'), IOS ? 2 : 0, 'date');
  assert.equal(press(t, '<input type="checkbox" style="appearance:none;width:16px;height:16px">'), 0, 'checkbox, appearance:none');
});

test('the verdict follows the control: a button given back its system look repaints again once it is drawn', (t) => {
  assert.equal(press(t, `<button style="${FULL}">x</button>`, { before: (el) => { el.removeAttribute('style'); paintNativeControl(el, /** @type {Element} */ (el.cloneNode(true))); } }), 2);
});

test('a control is drawn pressed only while the tracker holds it: the :active of the mousedown iPadOS sends after a tap draws nothing', (t) => {
  const rig = createRig({ html: '<div drawable id="d"><button>x</button></div>' });
  const el = /** @type {HTMLElement} */ (rig.layerEl.querySelector('button'));
  const real = el.matches.bind(el);
  el.matches = (/** @type {string} */ q) => q === ':active' || real(q);
  const draw = (/** @type {boolean} */ held) => { const c = /** @type {HTMLElement} */ (el.cloneNode(true)); paintNativeControl(el, c, undefined, held); return decodeURIComponent(c.getAttribute('style') ?? ''); };
  const rest = (() => { const m = el.matches; el.matches = real; const s = draw(true); el.matches = m; return s; })();
  assert.equal(draw(false), rest, 'not held');
  assert.notEqual(draw(true), rest, 'held');
  if (IOS) assert.ok(draw(true).includes(',0.75)'), 'at 75 % opacity');
  t.cleanup(() => { rig.layerEl.remove(); });
});
