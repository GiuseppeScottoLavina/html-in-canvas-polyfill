// The `livefirst` attribute of a canvas: what enters it stays visible and interactive as plain HTML until the canvas draws it, and both change in the same frame.
import { test, assert, frames, sleep, fixture } from '/test/unit/lib/t.js';
import { install } from '/src/index.js';
import { installEffects } from '/src/effects.js';
import { EVENTS, EXT } from '/src/contracts/events.js';
import { gpuAvailable } from './lib/rig.mjs';

const GPU = await gpuAvailable();
console.error(`live-first tests: WebGPU ${GPU ? 'available' : 'NOT available'}`);
const gtest = (name, fn) => (GPU ? test(name, fn, { timeout: 20000 }) : test.skip(`SKIPPED: no WebGPU - ${name}`, fn));

function setup(t, { attr = true, w = 320, h = 200 } = {}) {
  const installed = install();
  t.cleanup(() => installed.uninstall());
  const root = fixture(`<div style="position:relative;width:${w}px;height:${h}px"><canvas id="c" content="drawable" ${attr ? 'livefirst' : ''} width="${w}" height="${h}" style="position:absolute;inset:0;width:${w}px;height:${h}px"></canvas></div><div id="park"><section id="pg" drawable style="width:${w}px;height:${h}px;background:rgb(0,160,0)"><button id="b" style="width:120px;height:40px">press</button></section></div>`);
  const $ = (id) => root.querySelector(`#${id}`);
  const env = window[EXT.INSTALLED_KEY][EXT.EFFECTS_SEAM_KEY].env;
  return { $, env, c: $('c'), pg: $('pg'), b: $('b'), park: $('park'), layer: () => env.registry.get($('c')).layer.element };
}
const shown = (el) => getComputedStyle(el).opacity;
const hit = (b) => { const r = b.getBoundingClientRect(); return document.elementFromPoint(r.x + 20, r.y + 20); };

gtest('an effect host: shown and clickable from the move to the first picture, hidden in the task that draws it; again at every re-entry', async (t) => {
  const { c, pg, b, park, layer } = setup(t);
  await frames(2);
  assert.equal(shown(layer()), '0', 'an empty canvas shows nothing');
  const log = [];
  c.addEventListener(EVENTS.EFFECT_FRAME, (e) => log.push([e.detail.sourceVersion !== null, shown(layer())]));
  let clicks = 0;
  b.addEventListener('click', () => clicks++);
  let host = null;
  for (let use = 0; use < 3; use++) {
    log.length = 0;
    c.append(pg);
    await null;
    assert.equal(shown(layer()), '1', `use ${use}: shown in the task of the move`);
    assert.equal(hit(b), b, 'and under the pointer');
    hit(b).click();
    if (!host) {
      await frames(6);
      assert.equal(shown(layer()), '1', 'no host yet: still shown, however long it takes');
      host = await installEffects().createHost(c, pg, { interposer: true, maxDpr: 1 });
      t.cleanup(() => host.destroy());
    }
    for (let i = 0; i < 120 && !log.some(([drawn]) => drawn); i++) await frames(1);
    assert.ok(log.some(([drawn]) => drawn), 'drawn');
    assert.deepEqual(log.filter(([drawn, o]) => o !== (drawn ? '0' : '1')), [], 'shown exactly in the frames without the picture');
    assert.equal(hit(b), b, 'the drawn element is under the pointer');
    park.append(pg);
    await frames(2);
    assert.equal(shown(layer()), '0');
  }
  assert.equal(clicks, 3);
});

test('a page that draws by itself (2D): shown until drawElementImage; a nested attribute change or a resize meanwhile does not hide it', async (t) => {
  const { c, pg, b, layer } = setup(t);
  await frames(2);
  let go = false;
  c.onpaint = () => { const g = c.getContext('2d'); g.clearRect(0, 0, c.width, c.height); if (go) g.drawElementImage(pg, 0, 0); };
  c.append(pg);
  await sleep(150);
  c.style.width = '310px'; c.style.opacity = '0.99'; c.setAttribute('lang', 'it');
  await sleep(150);
  assert.equal(shown(layer()), '1', 'painted, but the element was not drawn');
  assert.equal(hit(b), b);
  go = true; c.requestPaint();
  await frames(4);
  assert.equal(shown(layer()), '0');
  assert.equal(layer().hasAttribute('data-hic-shown'), false);
  assert.equal(hit(b), b);
});

test('control: without the attribute nothing is shown, as before', async (t) => {
  const { c, pg, layer } = setup(t, { attr: false });
  await frames(2);
  c.append(pg);
  await null;
  assert.equal(shown(layer()), '0');
  await frames(4);
  assert.equal(shown(layer()), '0');
});
