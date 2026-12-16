// Rules that name the canvas as an ancestor, edited through the CSSOM, with the real install: the live layer (the mirrored sheet, live/selector-bridge.js) and the picture
// (the snapshot's style text, snapshot/capture/css-collector.js) change together, at once for an edit the stylesheet observer sees, at the next change it sees for the other.
import { test, assert } from '/test/unit/lib/t.js';
import { inst, mk, sleep } from './_real.mjs';

const RED = [200, 0, 0], GREEN = [0, 150, 0], BLUE = [0, 0, 200];
const rgb = (/** @type {number[]} */ c) => `rgb(${c.join(', ')})`;

/** A painted canvas whose only child gets its colour from a rule that names the canvas. @param {any} t @param {string} css */
async function scene(t, css) {
  const style = document.createElement('style');
  style.textContent = css;
  document.head.append(style);
  t.cleanup(() => style.remove());
  const i = inst(t);
  const c = await mk(t, i, { inner: '<div drawable style="width:100px;height:50px"><i class="q" style="display:block;width:100px;height:50px"></i></div>' });
  const child = /** @type {Element} */ (c.firstElementChild);
  const q = /** @type {Element} */ (c.querySelector('.q'));
  c.onpaint = () => { const ctx = /** @type {any} */ (c.getContext('2d')); ctx.reset(); ctx.drawElementImage(child, 0, 0); };
  const state = () => ({ live: getComputedStyle(q).backgroundColor, drawn: rgb([.../** @type {any} */ (c.getContext('2d')).getImageData(20, 20, 1, 1).data].slice(0, 3)) });
  /** @param {number[]} color waits until both have it (3 s), then returns both */
  const reach = async (color) => {
    for (let n = 0; n < 60 && !(state().live === rgb(color) && state().drawn === rgb(color)); n++) { c.requestPaint(); await sleep(50); }
    return state();
  };
  return { c, rule: /** @type {any} */ (/** @type {CSSStyleSheet} */ (style.sheet).cssRules[0]), state, reach };
}
const both = (/** @type {number[]} */ c) => ({ live: rgb(c), drawn: rgb(c) });

test('rule.selectorText and rule.style = text reach the live layer and the picture', async (t) => {
  const s = await scene(t, `canvas.no .q{background:${rgb(RED)}}canvas .q{background:${rgb(BLUE)}}`);
  assert.deepEqual(await s.reach(BLUE), both(BLUE), 'the start');
  s.rule.selectorText = 'canvas:not(#x) .q';
  assert.deepEqual(await s.reach(RED), both(RED), 'another selector');
  s.rule.style = `background:${rgb(GREEN)}`;
  assert.deepEqual(await s.reach(GREEN), both(GREEN), 'another declaration block');
});

test('rule.style.backgroundColor = x cannot be seen: a resize of the canvas leaves layer and picture together on the old colour, the next stylesheet change brings both to the new one', async (t) => {
  const s = await scene(t, `canvas .q{background-color:${rgb(RED)}}`);
  assert.deepEqual(await s.reach(RED), both(RED), 'the start');
  s.rule.style.backgroundColor = rgb(GREEN);
  s.c.width = 220;
  s.c.style.width = '230px';
  for (let n = 0; n < 6; n++) { s.c.requestPaint(); await sleep(50); }
  const { live, drawn } = s.state();
  assert.equal(live, drawn, 'the live layer and the picture agree');
  s.rule.style.setProperty('--seen', '1');
  assert.deepEqual(await s.reach(GREEN), both(GREEN), 'a change the observer sees brings the edit with it');
});
