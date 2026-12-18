// EffectHost.pause()/resume() with the whole polyfill installed: hosts nested in a drawable of another canvas. What happens inside a paused one never has the outer
// canvas built again, and a resumed one is drawn at the next frame. Skipped LOUDLY without WebGPU.
import { test, assert, frames, sleep, fixture } from '/test/unit/lib/t.js';
import { install } from '/src/index.js';
import { installEffects } from '/src/effects.js';
import { BUS, EVENTS, EXT } from '/src/contracts/events.js';
import { gpuAvailable } from './lib/rig.mjs';

const GPU = await gpuAvailable();
console.error(`host hold tests: WebGPU ${GPU ? 'available' : 'NOT available'}`);
const gtest = (name, fn) => (GPU ? test(name, fn, { timeout: 20000 }) : test.skip(`SKIPPED: no WebGPU - ${name}`, fn));

const nested = (n, color) => `<canvas id="n${n}" content="drawable" style="display:block;width:300px;height:120px">
  <div id="s${n}" drawable style="width:300px;height:120px;background:${color}">
    <input id="i${n}" value="a"><div class="row" id="r${n}">row</div><div id="sc${n}" style="height:30px;overflow:auto"><div style="height:200px">long</div></div>
  </div></canvas>`;

/** An outer 2D canvas whose drawable holds two canvases with an effect host each. */
async function scene(t) {
  const installed = install();
  t.cleanup(() => installed.uninstall());
  const root = fixture(`<style>.row:hover{color:red} input:focus{outline:2px solid red} @keyframes k{from{opacity:.4}to{opacity:1}} .an{animation:k .2s 2}</style>
    <canvas id="out" content="drawable" width="600" height="400" style="display:block;width:600px;height:400px">
    <div id="pg" drawable style="width:600px;height:400px;background:#fff"><p id="p" style="margin:0;height:40px">page</p>${nested(1, 'rgb(0,0,255)')}${nested(2, 'rgb(0,128,0)')}</div></canvas>`);
  const env = window[EXT.INSTALLED_KEY][EXT.EFFECTS_SEAM_KEY].env;
  const out = root.querySelector('#out'), $ = (id) => document.getElementById(id);
  out.onpaint = () => { const c = out.getContext('2d'); c.clearRect(0, 0, 600, 400); c.drawElementImage($('pg'), 0, 0); };
  await frames(4);
  const api = installEffects();
  const hosts = [];
  for (const n of [1, 2]) hosts.push(await api.createHost($(`n${n}`), $(`s${n}`), { interposer: true, maxDpr: 1 }));
  for (const h of hosts) t.cleanup(() => h.destroy());
  const outer = env.registry.get(out);
  const count = { built: 0, damage: [] };
  t.cleanup(env.bus.on(BUS.SOURCE_VERSION, (e) => { if (e.record === outer) count.built++; }));
  t.cleanup(env.bus.on(BUS.DAMAGE, (e) => { if (e.record === outer) count.damage.push(e.cause); }));
  await sleep(400);
  return { env, $, hosts, out, count, pixel: (x, y) => [...out.getContext('2d').getImageData(x, y, 1, 1).data].join() };
}

/** Everything that can happen inside a live stage: each of these had the outer canvas built again. */
async function busy($, n) {
  const s = $(`s${n}`), i = $(`i${n}`), r = $(`r${n}`);
  s.setAttribute('data-x', String(Math.random()));
  r.textContent = `new ${Math.random()}`;
  s.append(document.createElement('b'));
  i.focus();
  i.value = `v${Math.random()}`;
  i.dispatchEvent(new InputEvent('input', { bubbles: true }));
  r.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
  $(`sc${n}`).scrollTop += 20;
  r.classList.toggle('an');
  s.style.background = s.style.background.includes('255, 0, 0') ? 'rgb(0,0,255)' : 'rgb(255,0,0)';
  await frames(1);
}

gtest('two paused hosts: 60 frames of changes inside them build the outer canvas zero times (control: not paused, they build it)', async (t) => {
  const { $, hosts, count } = await scene(t);
  for (const h of hosts) h.pause();
  assert.ok(hosts.every((h) => h.paused && h.stats().paused));
  await sleep(200);
  count.built = 0; count.damage.length = 0;
  const before = hosts.map((h) => h.stats().frames);
  for (let f = 0; f < 60; f++) await busy($, (f % 2) + 1);
  await sleep(200);
  assert.deepEqual([count.built, count.damage.length], [0, 0], `builds, damage (${[...new Set(count.damage)]})`);
  assert.deepEqual(hosts.map((h) => h.stats().frames), before, 'the paused hosts rendered nothing');
  // a change of the page around them still builds it
  $('p').textContent = 'changed';
  await sleep(300);
  assert.ok(count.built > 0, 'a change outside the paused canvases is built');
  for (const h of hosts) h.resume();
  await sleep(300);
  count.built = 0;
  for (let f = 0; f < 10; f++) await busy($, 1);
  await sleep(200);
  assert.ok(count.built > 0, 'control: the same changes in a host that is not paused build the outer canvas');
});

gtest('a resumed host renders in the next frame, shows what changed meanwhile, and the outer picture follows', async (t) => {
  const { $, hosts, count, pixel } = await scene(t);
  const [h] = hosts;
  h.pause(); h.pause();
  $('s1').style.background = 'rgb(255,0,0)';
  await sleep(200);
  $('p').textContent = 'x'; // the outer canvas is built during the pause: it shows the last frame, blue
  await sleep(300);
  assert.equal(pixel(250, 150), '0,0,255,255', 'the outer picture shows the last frame of the paused canvas');
  let seen = 0;
  $('n1').addEventListener(EVENTS.EFFECT_FRAME, () => seen++);
  count.built = 0;
  h.resume(); h.resume();
  assert.equal(h.paused, false);
  await frames(2); // the next frame, then the one that proves it ran
  assert.ok(seen >= 1, 'rendered in the next frame');
  await sleep(500);
  assert.equal(pixel(250, 150), '255,0,0,255', 'the outer picture shows the change made during the pause');
  const n = count.built;
  assert.ok(n >= 1 && n <= 3, `the outer canvas was built ${n} times for the resume`);
  await sleep(300);
  assert.equal(count.built, n, 'and is still again');
});

gtest('destroy() of a paused host releases the canvas: its snapshots and the outer canvas go on', async (t) => {
  const { env, $, hosts, count } = await scene(t);
  hosts[0].pause();
  const record = env.registry.get($('n1'));
  assert.equal(record.holds, 1);
  hosts[0].destroy();
  assert.equal(record.holds, 0);
  hosts[0].resume(); hosts[0].pause();
  assert.equal(record.holds, 0, 'a destroyed host holds nothing');
  await sleep(100);
  count.built = 0;
  $('r1').textContent = 'again';
  await sleep(300);
  assert.ok(count.built > 0);
});

gtest('the picture of a paused canvas is made once, in steps, at the size the snapshot around it shows; a finer snapshot has it made again', async (t) => {
  const { env, $, hosts } = await scene(t);
  const c = $('n1'), { still } = (hosts[0].pause(), env.registry.get(c));
  const size = async (url) => { const i = new Image(); i.src = url; await i.decode(); const g = new OffscreenCanvas(i.naturalWidth, i.naturalHeight).getContext('2d'); g.drawImage(i, 0, 0); return [i.naturalWidth, i.naturalHeight, [...g.getImageData(i.naturalWidth - 4, 4, 1, 1).data].join()]; };
  const half = 0.5 * c.width / 300;
  let encoded = 0;
  const { toDataURL } = HTMLCanvasElement.prototype;
  HTMLCanvasElement.prototype.toDataURL = function spy(...a) { encoded++; return toDataURL.apply(this, a); };
  t.cleanup(() => { HTMLCanvasElement.prototype.toDataURL = toDataURL; });
  assert.equal(still.ready(half), false);
  assert.equal(still.step(half), true);
  assert.deepEqual([encoded, still.ready(half)], [0, false], 'read, not encoded yet');
  still.step(half);
  assert.deepEqual([encoded, still.ready(half), still.ready(half * 2)], [1, true, false]);
  assert.deepEqual(await size(still.take()), [c.width / 2, c.height / 2, '0,0,255,255']);
  still.step(half * 2);
  assert.deepEqual([encoded, still.ready(half * 2)], [2, true], 'the whole bitmap takes one step');
  assert.deepEqual(await size(still.take()), [c.width, c.height, '0,0,255,255']);
  assert.equal(encoded, 2, 'and is kept');
});
