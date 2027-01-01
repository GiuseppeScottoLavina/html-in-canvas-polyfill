// An element that was seen changing once, was then moved by something else (its scroller, what is above it, a sibling that closed) and now moves by itself: its picture must leave the
// place where it was last drawn, not only the place where it was last measured (schedule/observers/damage-rect.js). Real install; each canvas is compared with the same canvas drawn whole.
import { test, assert } from '/test/unit/lib/t.js';
import { inst, sleep } from './_real.mjs';

const SIDE = 300;
/** @param {string} id @param {string} color @param {string} [more] */
const box = (id, color, more = '') => `<div id="${id}" style="width:60px;height:30px;background:${color};${more}"></div>`;

/** @param {any} t @param {string} inner */
async function scene(t, inner) {
  const i = inst(t, { maxDpr: 1, forcePolyfill: true });
  const host = document.createElement('div');
  host.innerHTML = `<canvas content="drawable" width="${SIDE}" height="${SIDE}" style="display:block;width:${SIDE}px;height:${SIDE}px"><div drawable style="position:relative;width:${SIDE}px;height:${SIDE}px;background:white;overflow:hidden">${inner}</div></canvas>`;
  document.body.append(host);
  t.cleanup(() => host.remove());
  const canvas = /** @type {HTMLCanvasElement} */ (host.querySelector('canvas'));
  const d = /** @type {HTMLElement} */ (host.querySelector('[drawable]'));
  const ctx = /** @type {any} */ (canvas.getContext('2d'));
  canvas.onpaint = () => { ctx.reset(); ctx.drawElementImage(d, 0, 0); };
  canvas.requestPaint();
  await i.whenPainted(canvas);
  await sleep(200);
  const pixels = () => ctx.getImageData(0, 0, SIDE, SIDE).data;
  return {
    $: (/** @type {string} */ id) => /** @type {HTMLElement} */ (host.querySelector(`#${id}`)),
    red: () => { const p = pixels(); let n = 0; for (let k = 0; k < p.length; k += 4) if (p[k] > 200 && p[k + 1] < 60 && p[k + 2] < 60) n++; return n; },
    /** pixels that change when the drawable is drawn whole */
    async wrong() {
      await sleep(400);
      const a = pixels();
      d.append(document.createElement('i'));
      await sleep(400);
      const b = pixels();
      let n = 0;
      for (let k = 0; k < a.length; k += 4) if (Math.max(Math.abs(a[k] - b[k]), Math.abs(a[k + 1] - b[k + 1]), Math.abs(a[k + 2] - b[k + 2])) > 16) n++;
      return n;
    },
  };
}

test('a row that scrolled with its list and is then moved leaves no picture behind', async (t) => {
  const s = await scene(t, `<div id="l" style="height:200px;overflow:auto;scrollbar-width:none">${box('a', 'white', 'height:200px')}${box('b', 'red')}${box('z', 'white', 'height:600px')}</div>`);
  s.$('b').dataset.x = '1';
  await sleep(200);
  s.$('l').scrollTop = 150;
  await sleep(400);
  assert.equal(s.red(), 1800, 'the premise: drawn where the scroll took it');
  s.$('b').style.transform = 'translateY(120px)';
  assert.equal(await s.wrong(), 0);
  assert.equal(s.red(), 1800);
});

test('an element pushed down by what grew above it and then moved leaves no picture behind', async (t) => {
  const s = await scene(t, `${box('a', 'blue')}<div>${box('b', 'red')}</div>`);
  s.$('b').dataset.x = '1';
  await sleep(200);
  s.$('a').style.height = '150px';
  await sleep(400);
  assert.equal(s.red(), 1800);
  s.$('b').style.transform = 'translateY(-100px)';
  assert.equal(await s.wrong(), 0);
  assert.equal(s.red(), 1800);
});

test('an element pushed in its own parent by a sibling, then moved, leaves no picture behind', async (t) => {
  const s = await scene(t, `<div>${box('a', 'blue')}${box('b', 'red')}</div>`);
  s.$('b').dataset.x = '1';
  await sleep(200);
  s.$('a').style.height = '200px';
  await sleep(400);
  s.$('b').style.transform = 'translateY(-150px)';
  assert.equal(await s.wrong(), 0);
  assert.equal(s.red(), 1800);
});

test('a button under a panel that grows with what is added to it and is then set back to its height: the place it had meanwhile is cleared', async (t) => {
  const s = await scene(t, `<div style="height:280px">${box('a', 'blue', 'height:auto;min-height:30px')}${box('b', 'red', 'margin-top:70px')}</div>`);
  s.$('a').dataset.x = s.$('b').dataset.x = '1';
  await sleep(200);
  s.$('a').innerHTML = '<div style="height:150px"></div>';
  await sleep(400);
  assert.equal(s.red(), 1800);
  s.$('a').style.cssText += ';height:30px;overflow:hidden';
  assert.equal(await s.wrong(), 0);
  assert.equal(s.red(), 1800);
});

test('control: an element moved only by its own change', async (t) => {
  const s = await scene(t, `${box('a', 'blue')}<div>${box('b', 'red')}</div>`);
  s.$('b').dataset.x = '1';
  await sleep(200);
  s.$('b').style.transform = 'translate(150px, 150px)';
  assert.equal(await s.wrong(), 0);
  assert.equal(s.red(), 1800);
});
