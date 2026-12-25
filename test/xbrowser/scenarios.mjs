// The scenarios of G-xbrowser. Each one runs against the polyfill canvas AND the plain-DOM twin of the same fixture in the SAME engine.
// ctx = { s (WdSession), srv, bundle, control, check(name, ok, data, cls), numbers, save(name, img) }
// In the control run the pages are sabotaged (RECORDER ?xbsab=1: drawElementImage draws nothing, drawn children ignore the pointer; unsupported -> supported
// content; uninstall -> a leaked property): every class a scenario declares must then go red.
import { IDENTITY_EXPR, diffIdentity } from '../gates/lib/identity.mjs';
import { KEYS } from '../harness/lib/webdriver.mjs';
import { pixelStats } from '../harness/lib/pixels.mjs';
import { shotRect, rectOf, readCanvas, oracle, regionChanged, shiftTolerantFraction, caretColorOf, BLANK_START, BLANK_STOP, pageErrors, until, sleep } from './lib.mjs';
import { cropImage } from '../harness/lib/pixels.mjs';
import { SCROLLBAR_PROBE_EXPR } from '../harness/lib/env.mjs';
import { COMPOSE_ORACLE } from '../mobile/scenarios.mjs';
import { buildMutant } from '../gates/mutants/build.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PROJECT_ROOT } from '../harness/lib/util.mjs';

function url(ctx, path, params = {}) {
  const u = new URL(path, ctx.srv.url);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  if (ctx.control && params.mode !== 'ref') u.searchParams.set('xbsab', '1');
  return u.href;
}
/** Overlay scrollbars (macOS) appear for ~1 s after a load or a scroll in the plain-DOM twin; the snapshot never shows them. */
const OVERLAY_FADE_MS = 1600;
const center = (r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
const devRect = (r, origin, k, pad = 0) => ({ x: Math.max(0, Math.floor((r.x - origin.x) * k) - pad), y: Math.max(0, Math.floor((r.y - origin.y) * k) - pad), w: Math.ceil(r.width * k) + 2 * pad, h: Math.ceil(r.height * k) + 2 * pad });

function judge(ctx, name, o, cls = 'pixel') {
  ctx.numbers[name] = { fraction: +(o.fraction ?? 1).toFixed(5), shiftTolerant: +(o.shiftTolerant ?? 1).toFixed(5), structural: +(o.structural ?? 1).toFixed(5), countOver16: o.countOver16, maxDiff: o.maxDiff, size: o.size, refSize: o.refSize, surfaceNonBlank: o.surfaceNonBlank, refNonBlank: o.refNonBlank };
  ctx.check(`${name}: canvas vs plain-DOM twin: <= 5 % of pixels over 16 and <= 1 % over 100 (+-1 device row), both non-blank`, o.pass, ctx.numbers[name], cls);
  if (o.box) {
    ctx.numbers[name].box = o.box;
    ctx.check(`${name}: the content bounding box (delta > 16 from the twin's background) matches the twin's, every edge within ${o.box.maxEdge} device px (catches a whole-content shift of any size)`, o.box.edge <= o.box.maxEdge, o.box, cls);
  }
  if (o.diffImage) ctx.save(name + '.diff', o.diffImage);
  if (!o.pass || (o.box && o.box.edge > o.box.maxEdge)) { ctx.save(name + '.surface', o.surface); ctx.save(name + '.ref', o.ref); }
}

async function noErrors(ctx, label) {
  const errs = (await pageErrors(ctx.s)).filter((e) => !/xbsab/.test(e.m));
  ctx.check(`${label}: no page exception or console.error`, errs.length === 0, errs.slice(0, 3), 'surface');
}

async function mode(ctx, label) {
  const m = await ctx.s.evaluate('window.__HIC__ ? (window.__HIC__.error ? "error: " + window.__HIC__.error.message : window.__HIC__.installed.mode) : "no __HIC__"');
  ctx.numbers[`${label}Mode`] = m;
  ctx.check(`${label}: the polyfill installed (mode polyfill)`, m === 'polyfill', { mode: m }, 'surface');
}

/** In-page keydown -> first rendering update whose canvas region differs (commit latency, frame-quantised). */
const LATENCY = (sel, region, n) => `(async () => {
  const c = document.querySelector(${JSON.stringify(sel)}); const t = document.createElement('canvas'); const R = ${JSON.stringify(region)};
  t.width = R.w; t.height = R.h; const x = t.getContext('2d', { willReadFrequently: true });
  const hash = () => { x.clearRect(0, 0, R.w, R.h); x.drawImage(c, R.x, R.y, R.w, R.h, 0, 0, R.w, R.h); const d = x.getImageData(0, 0, R.w, R.h).data; let h = 0; for (let i = 0; i < d.length; i += 16) h = (h * 31 + d[i] + 3 * d[i + 1] + 7 * d[i + 2]) | 0; return h; };
  window.__XB_LAT = { out: [], n: ${n} }; const st = window.__XB_LAT;
  document.addEventListener('keydown', () => { const h0 = hash(); const t0 = performance.now(); const tick = () => { if (hash() !== h0) st.out.push(performance.now() - t0); else if (performance.now() - t0 < 1000) requestAnimationFrame(tick); else st.out.push(-1); }; requestAnimationFrame(tick); }, true);
  return true; })()`;

/** largest distance (device px) between an edge of the canvas content's bounding box and the twin's (explainer) */
const BOX_EDGE = 1;
/** css px of ink overflow the explainer's focused ink check draws around the form (Safari's focus ring reaches 3 px beyond the field, Firefox's 1 px) */
const INK = 8;
/** caret samples after the first focused image, and their spacing: 6 x 150 ms span more than one blink period of both engines */
const CARET_SHOTS = 6, CARET_GAP_MS = 150;
/** largest channel difference between the caret colours (the Safari screenshot is converted from Display P3, a few levels off) */
const CARET_DELTA = 40;
/** @param {string} css an rgb() / rgba() computed colour @returns {number[]} */
const rgbOf = (css) => (css.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);

export async function explainer(ctx) {
  const { s } = ctx; const P = '/test/fixtures/explainer/index.html';
  await s.navigate(url(ctx, P, { mode: 'ref' })); await until(s, 'window.__ready === true');
  const twin = await rectOf(s, '#twin'); const inputR = await rectOf(s, '#name');
  const refRest = (await shotRect(s, twin)).img;
  await s.click(center(inputR).x, center(inputR).y); await sleep(300);
  const refFocused = (await shotRect(s, twin)).img;
  // the caret over more than one blink period (Firefox's WebDriver screenshot draws no caret: there the expected colour is the text colour, measured by an OS screen capture)
  const refCaretShots = [refFocused];
  for (let i = 0; i < CARET_SHOTS; i++) { await sleep(CARET_GAP_MS); refCaretShots.push((await shotRect(s, twin)).img); }
  const twinField = await s.evaluate('(() => { const cs = getComputedStyle(document.getElementById("name")); return { color: cs.color, caret: cs.caretColor }; })()');
  // the focus ring with the drawable's ink overflow: the form unclipped by INK css px, as a source rect reaching INK px beyond its border box draws it
  await s.evaluate(`document.getElementById('twinform').style.clipPath = 'inset(-${INK}px)'`); await sleep(150);
  const refFocusedInk = (await shotRect(s, twin)).img;
  await s.evaluate("document.getElementById('twinform').style.clipPath = 'inset(0)'");
  await s.typeText('hello'); await s.evaluate('document.getElementById("name").blur()'); await sleep(300);
  const refTyped = (await shotRect(s, twin)).img;

  await s.navigate(url(ctx, P, { mode: 'poly', bundle: ctx.bundle }));
  await until(s, '(window.__paints || 0) >= 1').catch(() => null); await sleep(700);
  await mode(ctx, 'explainer');
  const rest = await readCanvas(s, 'canvas');
  judge(ctx, 'explainerRest', oracle(rest, refRest, { maxEdge: BOX_EDGE }));
  const k = rest.width / twin.width; const region = devRect(inputR, twin, k, 2);

  await s.click(center(inputR).x, center(inputR).y); await sleep(250);
  const focus = await s.evaluate('document.activeElement && document.activeElement.id');
  ctx.check('explainer: a trusted click at the drawn input focuses the live input', focus === 'name', { focus }, 'hit');
  // focused, before typing: the caret blinks and the pixel budgets are not compared here, only the position of the content (the twin was focused the same way)
  const focused = oracle(await readCanvas(s, 'canvas'), refFocused, { maxEdge: BOX_EDGE });
  ctx.numbers.explainerFocusedBox = focused.box;
  ctx.check(`explainerFocused: the content bounding box (delta > 16 from the twin's background) matches the twin's, every edge within ${BOX_EDGE} device px (catches a whole-content shift while a control has focus)`, focused.box.edge <= BOX_EDGE, focused.box, 'pixel');
  if (focused.box.edge > BOX_EDGE) { ctx.save('explainerFocused.surface', focused.surface); ctx.save('explainerFocused.ref', focused.ref); }
  // the caret's colour: Safari paints `caret-color: auto` in the system accent (unless an author colour applies), Firefox in the text colour
  const shots = [focused.surface];
  for (let i = 0; i < CARET_SHOTS; i++) { await sleep(CARET_GAP_MS); shots.push(await readCanvas(s, 'canvas')); }
  const caretRect = devRect({ x: inputR.x + 3, y: inputR.y + 4, width: 24, height: inputR.height - 8 }, twin, k);
  const want = caretColorOf(refCaretShots, caretRect) ?? (s.engine === 'firefox' ? { color: rgbOf(twinField.color), frames: 0, pixels: 0, from: 'text colour (no caret in the WebDriver screenshot)' } : null);
  const got = caretColorOf(shots, caretRect);
  const caretDelta = want && got ? Math.max(...got.color.map((v, i) => Math.abs(v - want.color[i]))) : Infinity;
  ctx.numbers.explainerCaret = { canvas: got, twin: want, delta: caretDelta, twinField };
  ctx.check(`explainerFocused: the caret is drawn in the colour the engine paints in the twin (every channel within ${CARET_DELTA})`, caretDelta <= CARET_DELTA, ctx.numbers.explainerCaret, 'pixel');
  if (caretDelta > CARET_DELTA) { ctx.save('explainerCaret.surface', got ? shots.find((img) => caretColorOf([img], caretRect)) : shots[0]); ctx.save('explainerCaret.ref', refCaretShots.find((img) => caretColorOf([img], caretRect)) ?? refCaretShots[0]); }
  // the drawable's ink overflow: a source rect INK css px beyond the form's border box draws the focus ring that overflows it (native: WPT ink-overflow), placed as before
  await s.evaluate(`(() => { const c = document.querySelector('canvas'), f = document.querySelector('canvas form'), x = c.getContext('2d'), o = ${INK}, d = devicePixelRatio, r = f.getBoundingClientRect();
    window.__xbPaint = c.onpaint; c.onpaint = () => { x.reset(); x.drawElementImage(f, -o, -o, r.width + 2 * o, r.height + 2 * o, 100 - o * d, -o * d); }; c.requestPaint(); return true; })()`);
  await sleep(400);
  const ink = oracle(await readCanvas(s, 'canvas'), refFocusedInk, { maxEdge: BOX_EDGE });
  ctx.numbers.explainerFocusedInkBox = ink.box;
  ctx.check(`explainerFocusedInk: drawn with a source rect ${INK} css px beyond the form, the content box (focus ring included) matches the unclipped twin's, every edge within ${BOX_EDGE} device px`, ink.box.edge <= BOX_EDGE, ink.box, 'pixel');
  if (ink.box.edge > BOX_EDGE) { ctx.save('explainerFocusedInk.surface', ink.surface); ctx.save('explainerFocusedInk.ref', ink.ref); }
  await s.evaluate("(() => { const c = document.querySelector('canvas'); c.onpaint = window.__xbPaint; c.requestPaint(); return true; })()"); await sleep(300);
  await s.evaluate(LATENCY('canvas', region, 5));
  await s.typeText('hello', { intervalMs: 120 }); await sleep(600);
  const value = await s.evaluate('document.getElementById("name").value');
  ctx.check('explainer: typed text reaches the live input exactly once per key (no doubled insertion)', value === 'hello', { value }, 'typing');
  const lat = await s.evaluate('window.__XB_LAT.out');
  ctx.numbers.explainerKeyToCanvasMs = lat.map((v) => Math.round(v));
  const typed = await readCanvas(s, 'canvas');
  const changed = regionChanged(rest, typed, region);
  ctx.check('explainer: typing changes the canvas pixels of the input', changed > 8, { countOver16: changed }, 'typing');
  await s.evaluate('document.getElementById("name").blur()'); await sleep(600);
  judge(ctx, 'explainerTyped', oracle(await readCanvas(s, 'canvas'), refTyped, { maxEdge: BOX_EDGE }));
  ctx.numbers.taint = await s.evaluate(TAINT_PROBE, { timeoutMs: 20000 }).catch((e) => ({ error: e.message.slice(0, 300) }));
  const t = ctx.numbers.taint;
  ctx.check('explainer: the canvas stays readable and the WebGL / WebGPU texture paths upload non-blank pixels', !t.error && t.canvasReadable && t.webgl?.nonZero > 0 && (t.webgpu?.nonZero > 0 || t.webgpu?.skipped), t, 'pixel');
  await noErrors(ctx, 'explainer');
}

/** Raw engine behaviour of the data: URL path (informative) + the polyfill texture paths (asserted). Runs on the explainer poly page. */
const TAINT_PROBE = `(async () => {
  const out = {};
  const form = document.querySelector('canvas form'); const dpr = devicePixelRatio;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="background:#f00;width:100px;height:40px">x</div></foreignObject></svg>';
  const img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); await img.decode();
  const c = document.createElement('canvas'); c.width = 100; c.height = 40; const x = c.getContext('2d'); x.drawImage(img, 0, 0);
  try { out.raw2dRed = x.getImageData(50, 20, 1, 1).data[0]; } catch (e) { out.raw2dRed = 'ERR ' + e.name; }
  try { await createImageBitmap(img); out.rawBitmap = 'ok'; } catch (e) { out.rawBitmap = 'ERR ' + e.name; }
  try { const g = document.createElement('canvas').getContext('webgl2'); g.bindTexture(g.TEXTURE_2D, g.createTexture()); g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, img); out.rawWebGL = g.getError() === 0 ? 'ok' : 'glError ' + g.getError(); } catch (e) { out.rawWebGL = 'ERR ' + e.name; }
  try { document.querySelector('canvas').toDataURL(); out.canvasReadable = true; } catch (e) { out.canvasReadable = false; out.canvasErr = e.name; }
  const w = Math.ceil(form.offsetWidth * dpr), h = Math.ceil(form.offsetHeight * dpr); out.size = [w, h];
  try {
    const gc = document.createElement('canvas'); gc.setAttribute('content', 'drawable'); gc.width = 200; gc.height = 100; gc.style.cssText = 'width:100px;height:50px';
    gc.innerHTML = '<div drawable style="width:100px;height:50px;background:#c00;color:#fff">gl</div>'; document.body.appendChild(gc);
    const gl = gc.getContext('webgl2'); const el = gc.firstElementChild;
    await new Promise((ok) => { gc.addEventListener('paint', ok, { once: true }); gc.requestPaint(); setTimeout(ok, 3000); });
    const gw = 200, gh = 100; const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gw, gh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texElementSubImage2D(gl.TEXTURE_2D, 0, 0, 0, el);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const px = new Uint8Array(gw * gh * 4); gl.readPixels(0, 0, gw, gh, gl.RGBA, gl.UNSIGNED_BYTE, px); let n = 0; for (let i = 3; i < px.length; i += 4) n += px[i] ? 1 : 0;
    out.webgl = { nonZero: n, glError: gl.getError() }; gc.remove();
  } catch (e) { out.webgl = { error: String(e) }; }
  try {
    const adapter = navigator.gpu && await navigator.gpu.requestAdapter();
    if (!adapter) out.webgpu = { skipped: 'no adapter' };
    else {
      const device = await adapter.requestDevice();
      const tex = device.createTexture({ size: [w + 4, h + 4], format: 'rgba8unorm', usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
      const ctl = device.createTexture({ size: [8, 8], format: 'rgba8unorm', usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT });
      const red = document.createElement('canvas'); red.width = red.height = 8; red.getContext('2d').fillStyle = '#f00'; red.getContext('2d').fillRect(0, 0, 8, 8);
      device.pushErrorScope('validation');
      device.queue.copyExternalImageToTexture({ source: red }, { texture: ctl }, [8, 8]);
      device.queue.drawElementImageToTexture({ source: form }, { texture: tex });
      const verr = await device.popErrorScope(); out.webgpuValidation = verr ? verr.message.slice(0, 200) : null;
      const bpr = Math.ceil(w * 4 / 256) * 256; const buf = device.createBuffer({ size: bpr * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const enc = device.createCommandEncoder(); enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: bpr }, [w, h]); device.queue.submit([enc.finish()]);
      await buf.mapAsync(GPUMapMode.READ); const px = new Uint8Array(buf.getMappedRange()); let n = 0; for (let y = 0; y < h; y++) for (let i = 3; i < w * 4; i += 4) n += px[y * bpr + i] ? 1 : 0;
      out.webgpu = { nonZero: n };
      const b2 = device.createBuffer({ size: 256 * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }); const e2 = device.createCommandEncoder();
      e2.copyTextureToBuffer({ texture: ctl }, { buffer: b2, bytesPerRow: 256 }, [8, 8]); device.queue.submit([e2.finish()]); await b2.mapAsync(GPUMapMode.READ); out.webgpuRaw2dRed = new Uint8Array(b2.getMappedRange())[0];
    }
  } catch (e) { out.webgpu = { error: String(e).slice(0, 200) }; }
  return out;
})()`;

export async function form(ctx) {
  const { s } = ctx; const P = '/test/fixtures/f1-water-form/index.html';
  await s.navigate(url(ctx, P, { mode: 'ref' })); await until(s, 'window.__HIC_FIXTURE && window.__HIC_FIXTURE.ready'); await sleep(OVERLAY_FADE_MS);
  const surf = await rectOf(s, '#hic-surface'); const R = {}; for (const id of ['name', 'message', 'consent']) R[id] = await rectOf(s, '#' + id);
  const ref = (await shotRect(s, surf)).img;
  await s.navigate(url(ctx, P, { mode: 'poly', bundle: ctx.bundle }));
  await until(s, 'window.__HIC_FIXTURE && (window.__HIC_FIXTURE.ready || window.__HIC_FIXTURE.fatal)', 15000).catch(() => null); await sleep(800);
  await mode(ctx, 'form');
  const rest = await readCanvas(s, '#hic-surface');
  judge(ctx, 'formRest', oracle(rest, ref));
  const k = rest.width / surf.width;
  await s.click(center(R.name).x, center(R.name).y); await sleep(200);
  ctx.check('form: a click on the drawn name field focuses it', (await s.evaluate('document.activeElement && document.activeElement.id')) === 'name', null, 'hit');
  await s.typeText('Ada Lovelace', { intervalMs: 50 });
  await s.click(center(R.message).x, center(R.message).y); await sleep(150);
  await s.typeText('hi there', { intervalMs: 50 });
  const before = await s.evaluate('document.getElementById("consent").checked');
  await s.click(center(R.consent).x, center(R.consent).y); await sleep(700);
  const v = await s.evaluate('({ name: document.getElementById("name").value, message: document.getElementById("message").value, consent: document.getElementById("consent").checked })');
  ctx.numbers.formValues = v;
  ctx.check('form: typed values reach the live fields exactly (no doubled insertion)', v.name.endsWith('Ada Lovelace') && !v.name.includes('AAda') && v.message.endsWith('hi there') && !/hhi|tthere/.test(v.message), v, 'typing');
  ctx.check('form: a click on the drawn checkbox toggles it', v.consent !== before, { before, after: v.consent }, 'hit');
  const after = await readCanvas(s, '#hic-surface');
  const ch = regionChanged(rest, after, devRect(R.name, surf, k, 2));
  ctx.check('form: typing changes the canvas pixels of the name field', ch > 8, { countOver16: ch }, 'typing');
  await noErrors(ctx, 'form');
}

export async function resize(ctx) {
  const { s } = ctx; const P = '/test/fixtures/f3-resize/index.html';
  const shotRef = async () => { await s.navigate(url(ctx, P, { mode: 'ref' })); await until(s, 'window.__HIC_FIXTURE && window.__HIC_FIXTURE.ready'); await sleep(OVERLAY_FADE_MS); const r = await rectOf(s, '#hic-surface'); return { r, img: (await shotRect(s, r)).img, go: await rectOf(s, '.card button') }; };
  await s.setWindowSize(1400, 900); await sleep(400);
  const wide = await shotRef();
  await s.navigate(url(ctx, P, { mode: 'poly', bundle: ctx.bundle }));
  await until(s, 'window.__HIC_FIXTURE && (window.__HIC_FIXTURE.ready || window.__HIC_FIXTURE.fatal)', 15000).catch(() => null); await sleep(800);
  await mode(ctx, 'resize');
  judge(ctx, 'resize1400', oracle(await readCanvas(s, '#hic-surface'), wide.img));
  await s.evaluate(BLANK_START('#hic-surface'));
  const t0 = Date.now();
  for (let i = 1; i <= 12; i++) { await s.setWindowSize(Math.round(1400 - (600 * i) / 12), 900); await sleep(30); }
  const dragMs = Date.now() - t0;
  await sleep(900);
  const blank = await s.evaluate(BLANK_STOP);
  ctx.numbers.resizeDrag = { steps: 12, dragMs, ...blank };
  ctx.check('resize: zero blank canvas frames during and after a 12-step window drag 1400 -> 800 px', blank.seenNonBlank && blank.blank === 0 && blank.frames > 10, ctx.numbers.resizeDrag, 'blank');
  const backing = await s.evaluate('(() => { const c = document.getElementById("hic-surface"); const r = c.getBoundingClientRect(); return { w: c.width, h: c.height, cssW: r.width, dpr: devicePixelRatio }; })()');
  ctx.check('resize: the backing store follows the device-pixel content box', Math.abs(backing.w - Math.round(backing.cssW * backing.dpr)) <= 1, backing, 'surface');
  const narrowPoly = await readCanvas(s, '#hic-surface');
  const narrow = await shotRef();
  judge(ctx, 'resize800', oracle(narrowPoly, narrow.img));
  await s.navigate(url(ctx, P, { mode: 'poly', bundle: ctx.bundle }));
  await until(s, 'window.__HIC_FIXTURE && (window.__HIC_FIXTURE.ready || window.__HIC_FIXTURE.fatal)', 15000).catch(() => null); await sleep(600);
  await s.setWindowSize(1100, 900); await sleep(80); await s.setWindowSize(800, 900); await sleep(120);
  await s.evaluate('(() => { window.__goClicks = 0; document.querySelector(".card button").addEventListener("click", () => window.__goClicks++); return true; })()');
  await s.click(center(narrow.go).x, center(narrow.go).y); await sleep(150);
  const clicks = await s.evaluate('window.__goClicks');
  ctx.check('resize: a click ~120 ms after the last resize lands on the drawn button (first card action)', clicks === 1, { clicks, at: center(narrow.go) }, 'hit');
  await noErrors(ctx, 'resize');
  await s.setWindowSize(1200, 900);
}

export async function scroll(ctx) {
  const { s } = ctx; const P = '/test/fixtures/f2-scroll/index.html';
  await s.navigate(url(ctx, P, { mode: 'poly', bundle: ctx.bundle }));
  await until(s, 'window.__HIC_FIXTURE && (window.__HIC_FIXTURE.ready || window.__HIC_FIXTURE.fatal)', 15000).catch(() => null); await sleep(800);
  await mode(ctx, 'scroll');
  const list = await rectOf(s, '#list'); const surf = await rectOf(s, '#hic-surface');
  const results = [];
  for (const target of [300, 900]) {
    for (let i = 0; i < 8; i++) {
      const top = await s.evaluate('document.getElementById("list").scrollTop');
      if (top >= target) break;
      await s.wheel(center(list).x, center(list).y, 0, Math.min(150, target - top)); await sleep(120);
    }
    await sleep(900);
    const st = await s.evaluate('({ list: document.getElementById("list").scrollTop, page: scrollY })');
    const poly = await readCanvas(s, '#hic-surface');
    results.push({ target, st, poly });
  }
  ctx.numbers.scrollTops = results.map((r) => r.st);
  ctx.check('scroll: a trusted wheel over the drawn list scrolls the live list (scrollTop moves, page does not)', results[1].st.list >= 600 && results[1].st.page === 0, ctx.numbers.scrollTops, 'scroll');
  await noErrors(ctx, 'scroll');
  await s.navigate(url(ctx, P, { mode: 'ref' })); await until(s, 'window.__HIC_FIXTURE && window.__HIC_FIXTURE.ready');
  for (const r of results) {
    await s.evaluate(`document.getElementById("list").scrollTop = ${r.st.list}`); await sleep(OVERLAY_FADE_MS);
    const ref = (await shotRect(s, surf)).img;
    judge(ctx, `scroll${r.target}`, oracle(r.poly, ref));
  }
}

/**
 * Mutants of the readable core for the scrollCompose control (an anchor that drifted fails loudly). grid: the planner vouches for content whose painting a clip edge
 * changes (the rounded badges are composed, and a page edge or the scrollport cuts their corners at other rows than in the settled tile). refusal: the 1x rule is
 * dropped, so a page at another devicePixelRatio is composed too.
 */
export const GECKO_COMPOSE_MUTANTS = {
  grid: [['function clipInvariant(cs) {', 'function clipInvariant(cs) {\n    return true;'], ['GECKO_UNVERIFIED.has(el.localName) ||', '']],
  refusal: [['if (gecko && win.devicePixelRatio !== 1) return null;', '']],
};

/**
 * The scroll compositor on Gecko (Firefox), on the composed-scrolling fixture (its lists hide their bars, `bars=none`: Gecko refuses a classic bar and the CI runner
 * has them). At a devicePixelRatio of 1, with square badges, the square list is composed and every composed frame equals the tile the snapshot settles on at that
 * offset (no pixel over 16); the rounded list is not (Gecko and the canvas antialias a rounded port's arc differently). With the fixture's rounded badges nothing is
 * composed (a clip edge changes how Gecko paints a corner). At another ratio nothing is composed. The control serves mutant cores (GECKO_COMPOSE_MUTANTS) instead of
 * sabotaging the page. Desktop Safari composes on its own grid: G-mobile scrollCompose covers WebKit.
 */
export async function scrollCompose(ctx) {
  const { s } = ctx;
  if (s.engine === 'safari' || s.engine === 'stp') { await scrollComposeWebkitBars(ctx); return; }
  if (s.engine !== 'firefox') { ctx.check('scrollCompose: Gecko and WebKit only (Chromium: G-scroll-cadence)', true, null, 'n/a'); return; }
  const offsets = [100, 131, 400, 437, 800, 851, 20, 61, 1203, 1170];
  /** @param {string} bundle @param {string|null} badges @param {string[]} sels @param {string} tag */
  const run = async (bundle, badges, sels, tag) => {
    const u = new URL('/test/fixtures/mobile/scroll-compose.html', ctx.srv.url);
    u.searchParams.set('iso', '0'); u.searchParams.set('mode', 'poly'); u.searchParams.set('bundle', bundle);
    if (badges) u.searchParams.set('badges', badges);
    // no bar gutter whatever the system's scrollbars
    u.searchParams.set('bars', 'none');
    await s.navigate(u.href);
    await until(s, 'window.__HIC_FIXTURE && (window.__HIC_FIXTURE.ready || window.__HIC_FIXTURE.fatal)', 20000).catch(() => null);
    await sleep(1500);
    // one scroller per call: a WebDriver session's script timeout is 30 s, and one scroller's 10 jumps take about 15
    const parts = [];
    for (const sel of sels) parts.push(await s.evaluate(COMPOSE_ORACLE([sel], offsets), { timeoutMs: 60000 }));
    const r = { ...parts[parts.length - 1], jumps: parts.flatMap((p) => p.jumps) };
    ctx.numbers[`scrollCompose${tag}`] = { ...r, jumps: r.jumps.map((j) => ({ sel: j.sel, t: j.t, live: j.live, composed: j.composed, grid: j.grid, offArc: j.offArc, onArc: j.onArc, max: j.max })) };
    return r;
  };
  const dpr = await s.evaluate('devicePixelRatio');
  const systemGutter = (await s.evaluate(SCROLLBAR_PROBE_EXPR).catch(() => null))?.verticalGutterPx ?? null;
  const composable = dpr === 1;
  ctx.numbers.scrollComposeEnv = { dpr, systemGutter, composable };
  const painted = (/** @type {any} */ r) => r.jumps.every((/** @type {any} */ j) => j.painted !== false && j.ink > 0.5);
  /** @param {any} r @param {string} label */
  const judgeExact = (r, label) => {
    const composed = r.jumps.filter((/** @type {any} */ j) => j.composed);
    const bad = composed.filter((/** @type {any} */ j) => j.grid > 0);
    ctx.check(`scrollCompose ${label}: every composed frame equals the settled tile at its offset (no pixel over 16)`, composed.length > 0 && bad.length === 0, bad.slice(0, 4), 'grid');
  };
  /** @param {any} r @param {string} label */
  const judgeRefused = (r, label) => ctx.check(`scrollCompose ${label}: nothing composed (every jump painted by a build), the canvas non-blank`,
    r.jumps.every((/** @type {any} */ j) => !j.composed) && painted(r), { composed: r.jumps.filter((/** @type {any} */ j) => j.composed).length, scroll: r.scroll }, 'refusal');
  if (!ctx.control) {
    if (composable) {
      const sq = await run(ctx.bundle, 'square', ['#square'], 'Square');
      const n = sq.jumps.filter((/** @type {any} */ j) => j.composed).length;
      ctx.check(`scrollCompose square list, square badges, DPR 1: composed in at least 3 of its ${offsets.length} jumps (composed: ${n}), every jump painted, the canvas non-blank`,
        n >= 3 && painted(sq), { n, scroll: sq.scroll }, 'surface');
      judgeExact(sq, 'square list, square badges');
      judgeRefused(await run(ctx.bundle, 'square', ['#round'], 'RoundPort'), 'rounded list (Gecko and the canvas antialias a rounded port differently)');
      judgeRefused(await run(ctx.bundle, null, ['#square'], 'RoundBadges'), 'square list, rounded badges (a clip edge changes how Gecko paints a corner)');
    } else judgeRefused(await run(ctx.bundle, 'square', ['#square'], 'Square'), `square list, square badges at DPR ${dpr} (Gecko composes only at DPR 1: its SVG images lay out with 1x font metrics and borders)`);
    await noErrors(ctx, 'scrollCompose');
    return;
  }
  const core = '/dist/hic-live-polyfill.iife.js';
  if (!ctx.bundle.split(',').includes(core) || !ctx.files) throw new Error(`scrollCompose control: the bundle list has no ${core} to replace, or the server serves no mutants`);
  const text = readFileSync(ctx.coreFile ?? resolve(PROJECT_ROOT, 'dist/hic-live-polyfill.iife.js'), 'utf8');
  const dir = resolve(PROJECT_ROOT, '.scratch/xbrowser-mutants');
  mkdirSync(dir, { recursive: true });
  for (const [cls, edits] of Object.entries(GECKO_COMPOSE_MUTANTS)) {
    if ((cls === 'grid') !== composable) continue;
    const m = buildMutant(text, { edits });
    if ('drift' in m) throw new Error(`scrollCompose control: mutant ${cls}: ${m.drift}`);
    const file = resolve(dir, `core-${cls}.js`);
    writeFileSync(file, m.text);
    const path = `/__mutant/core-${cls}.js`;
    ctx.files[path] = file;
    const bundle = ctx.bundle.split(',').map((b) => (b === core ? path : b)).join(',');
    if (cls === 'grid') {
      const r = await run(bundle, null, ['#square'], 'MutantGrid');
      judgeExact(r, '(mutant grid: rounded badges composed)');
      judgeRefused(r, '(mutant grid)');
    } else judgeRefused(await run(bundle, 'square', ['#square'], 'MutantRefusal'), '(mutant refusal: composed at another ratio)');
  }
}

/**
 * Mutants for the Safari control of scrollCompose (an anchor that drifted fails loudly), each with the bars it breaks and the bundle it edits. Author-styled bars (core):
 * thumb: the plan moves the thumb by the generic (Chromium) geometry instead of WebKit's, which the clone paints: a composed frame shows the thumb elsewhere than the
 * settled one. refusal: WebKit's author-styled bars are refused again: nothing composes. System bars: systemThumb (core): the plan rounds the knob's offset to the
 * nearest css px where AppKit and the painter round it up (webkitSystemKnob); systemRefusal (core): the system bars are refused again; systemLook (engines): the painter
 * rounds it so, the plan does not: the snapshot's knob leaves the twin's, and the composed frames the settled ones.
 * corners (core): the cover check reads the corner pixels of its tiles again, which Safari on macOS does not draw exactly: every plan is refused and nothing composes
 * (the state of 0.1.0-preview.23 to 1.0.0-rc.7). blind (core, on the overlay case): the cover check passes whatever it reads: the lists compose under the line.
 * systemFill (core): the first cover fill is left as the clone declared it, before the system's bar was painted as a background layer with the list's own colour:
 * the first cover tile shows the page through the list, and both lists are refused (the same releases, with the system's bars).
 * @type {Record<string, {bars: 'styled'|'system'|'overlay', bundle: 'core'|'engines', edits: Array<[string, string]>}>}
 */
export const WEBKIT_BAR_MUTANTS = {
  thumb: { bars: 'styled', bundle: 'core', edits: [['const v = webkitStyledBar(f.gv, f.ch ?? s.clientHeight, s.clientHeight, s.scrollHeight, min);', 'const v = verticalBar(f.gv, s.clientHeight, s.scrollHeight, true, false, min);']] },
  refusal: { bars: 'styled', bundle: 'core', edits: [['if (!f.styled) return webkitSystemBar(win, s, f);', 'if (!f.styled) return webkitSystemBar(win, s, f);\n    return null;']] },
  corners: { bars: 'styled', bundle: 'core', edits: [['...grid ? { grid, softCorners: true } : {}', '...grid ? { grid } : {}']] },
  blind: { bars: 'overlay', bundle: 'core', edits: [['if (!ok) {\n            drop(entry, c);\n            refusal(entry, c.el, "cover");\n            return;\n          }', 'if (false) {\n            drop(entry, c);\n            refusal(entry, c.el, "cover");\n            return;\n          }']] },
  systemThumb: { bars: 'system', bundle: 'core', edits: [['Math.ceil(Math.floor(x * 256) / 256)', 'Math.round(x)']] },
  systemRefusal: { bars: 'system', bundle: 'core', edits: [['if (!f.styled) return webkitSystemBar(win, s, f);', 'if (!f.styled) return null;']] },
  systemLook: { bars: 'system', bundle: 'engines', edits: [['Math.ceil(Math.floor(x * 256) / 256)', 'Math.round(x)']] },
  systemFill: { bars: 'system', bundle: 'core', edits: [['if (fills.length && clone.cover) setCoverFill(clone.cover, fills[0]);', '']] },
};

/**
 * In the page: a momentum-like scroll of one scroller driven from requestAnimationFrame (scrollTop += v, v decaying, down, up, down), after one step and a rest that
 * let the compositor plan it: its scroll steps and how many of them a composition painted.
 * @param {string} sel
 */
const SCRIPTED_SHARE = (sel) => `(async () => {
  const s = document.querySelector(${JSON.stringify(sel)});
  const stats = () => window.__HIC__.installed.report().canvases[0].stats.snapshot.scroll ?? {};
  const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
  s.scrollTop = 1; await wait(1500);
  const c0 = stats().composed ?? 0;
  let steps = 0;
  const t0 = performance.now();
  for (const dir of [1, -1, 1]) {
    await new Promise((ok) => { let v = 30; const f = () => { const t = s.scrollTop; s.scrollTop += v * dir; if (s.scrollTop !== t) steps++; v *= 0.97; if (v < 0.5) return ok(); requestAnimationFrame(f); }; requestAnimationFrame(f); });
  }
  const ms = performance.now() - t0;
  await wait(300);
  return { steps, composed: (stats().composed ?? 0) - c0, refusals: stats().refusals ?? 0, ms: Math.round(ms) };
})()`;

/** The lists of the composed-scrolling fixture, their vertical bar gutters (css px: 0 = overlay bars) */
const LIST_GUTTERS = (sels) => `${JSON.stringify(sels)}.map((q) => { const e = document.querySelector(q); const cs = getComputedStyle(e); return e.offsetWidth - e.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth); })`;
/** The gutter of each list relative to the surface (css px), and its scroll range */
const GUTTER_RECTS = (sels) => `(() => { const c = document.getElementById('hic-surface').getBoundingClientRect(); return ${JSON.stringify(sels)}.map((q) => {
  const e = document.querySelector(q); const cs = getComputedStyle(e); const r = e.getBoundingClientRect(); const br = parseFloat(cs.borderRightWidth), bt = parseFloat(cs.borderTopWidth);
  const g = e.offsetWidth - e.clientWidth - parseFloat(cs.borderLeftWidth) - br;
  return { sel: q, x: r.right - br - g - c.left, y: r.top + bt - c.top, width: g, height: e.clientHeight, max: e.scrollHeight - e.clientHeight }; }); })()`;
/** the offsets (fractions of the scroll range) at which the snapshot's system bar is compared with the twin's at rest */
const TWIN_AT = [0, 0.004, 0.13, 0.37, 0.5, 0.71, 0.93, 1];

/**
 * The lane and the knob of a system bar in a gutter crop, device rows of the lane's middle column: the lane where it is darker than the gutter's first row (the lane is
 * black 5 % over the scroller's background, inset 3 css px from the gutter's ends), the knob where it is darker than half-way between the lane and the knob (black 52 %).
 * @param {{width: number, height: number, data: Uint8Array|Uint8ClampedArray}} img
 * @returns {{lane: number[], knob: number[]}|null}
 */
function barRows(img) {
  const x = Math.floor(img.width / 2);
  const lum = (/** @type {number} */ y) => { const i = (y * img.width + x) * 4; return (img.data[i] + img.data[i + 1] + img.data[i + 2]) / 3; };
  const bg = lum(0);
  const lane = [-1, -1], knob = [-1, -1];
  for (let y = 0; y < img.height; y++) {
    const v = lum(y);
    if (v < bg - 4) { if (lane[0] < 0) lane[0] = y; lane[1] = y; }
    if (v < 185) { if (knob[0] < 0) knob[0] = y; knob[1] = y; }
  }
  return lane[0] < 0 || knob[0] < 0 ? null : { lane, knob };
}

/**
 * The snapshot's system bar against the plain-DOM twin's at rest, both lists at TWIN_AT of their range: the knob's first and last device row relative to the lane's
 * (barRows) are the twin's, the lane is as long and at most 1 device row off (a list at a fractional css position: the snapshot places the whole bar a row away), and
 * at most 2 % of the gutter's pixels differ by more than 100.
 * @param {any} ctx @param {string} bundle @param {string[]} sels
 */
async function systemBarTwin(ctx, bundle, sels) {
  const { s } = ctx;
  const page = async (/** @type {string} */ mode) => {
    const u = new URL('/test/fixtures/mobile/scroll-compose.html', ctx.srv.url);
    u.searchParams.set('iso', '0'); u.searchParams.set('mode', mode);
    if (mode === 'poly') u.searchParams.set('bundle', bundle);
    await s.navigate(u.href);
    await until(s, 'window.__HIC_FIXTURE && (window.__HIC_FIXTURE.ready || window.__HIC_FIXTURE.fatal)', 20000).catch(() => null);
    await sleep(1000);
    return s.evaluate(GUTTER_RECTS(sels));
  };
  const crop = (/** @type {any} */ img, /** @type {any} */ g, /** @type {number} */ k) => cropImage(img, Math.round(g.x * k), Math.round(g.y * k), Math.round(g.width * k), Math.round(g.height * k));
  const gutters = await page('poly');
  const surf = await rectOf(s, '#hic-surface');
  /** @type {Array<{sel: string, top: number, img: any}>} */
  const poly = [];
  for (const at of TWIN_AT) {
    const tops = await s.evaluate(`${JSON.stringify(gutters)}.map((g) => { const e = document.querySelector(g.sel); e.scrollTop = Math.round(g.max * ${at}); return e.scrollTop; })`);
    await sleep(900);
    const img = await readCanvas(s, '#hic-surface');
    const k = img.width / surf.width;
    gutters.forEach((g, i) => poly.push({ sel: g.sel, top: tops[i], img: crop(img, g, k) }));
  }
  const twinGutters = await page('ref');
  const out = [];
  for (const p of poly) {
    const g = twinGutters.find((t) => t.sel === p.sel);
    await s.evaluate(`document.querySelector(${JSON.stringify(p.sel)}).scrollTop = ${p.top}`);
    await sleep(250);
    const shot = await shotRect(s, surf);
    const ref = crop(shot.img, g, shot.scale);
    let over16 = 0, over100 = 0;
    for (let i = 0; i < ref.data.length; i += 4) {
      const d = Math.max(Math.abs(ref.data[i] - p.img.data[i]), Math.abs(ref.data[i + 1] - p.img.data[i + 1]), Math.abs(ref.data[i + 2] - p.img.data[i + 2]));
      if (d > 16) over16++;
      if (d > 100) over100++;
    }
    const n = ref.data.length / 4;
    out.push({ sel: p.sel, top: p.top, canvas: barRows(p.img), twin: barRows(ref), over16: +(over16 / n).toFixed(4), over100: +(over100 / n).toFixed(4), same: p.img.width === ref.width && p.img.height === ref.height });
  }
  return out;
}

/**
 * The scroll compositor on desktop WebKit (Safari) with CLASSIC bars, on the composed-scrolling fixture (one list rounded and opaque, one square and transparent):
 * - author-styled bars (`bars=styled`: an 11 px `::-webkit-scrollbar`, a track colour, a rounded thumb), whose thumb WebKit places on whole css px (webkitStyledBar);
 * - the system's bars, when the system shows classic bars (its gutter decides: 17 px under "Show scroll bars: Always" or with a mouse attached; with overlay bars the
 *   case records itself as not applicable), whose knob AppKit places on whole css px (webkitSystemKnob). The snapshot's knob is first compared with the twin's at rest.
 * Each: both lists composed in at least 3 of 10 jumps, and every composed frame equal to the tile the snapshot settles on at that offset (outside the rounded corners no
 * pixel over 16; on their antialiased arc at most 2 % of the arc pixels, as G-mobile); a scripted scroll of each composes at least half of its steps. The control serves
 * mutant bundles (WEBKIT_BAR_MUTANTS).
 * The overlay case (`overlay=line`, styled bars): a line one css px thin lies across both lists, outside them, with pointer-events: none. The cover check, which on
 * WebKit reads tiles of one pixel per css px, refuses both plans (refusedBy.cover) and no step is composed. Its control is the mutant `blind`.
 */
async function scrollComposeWebkitBars(ctx) {
  const { s } = ctx;
  const sels = ['#square', '#round'];
  const offsets = [100, 131, 400, 437, 800, 851, 20, 61, 1203, 1170];
  /** @param {string} bundle @param {string} tag @param {'styled'|'system'} bars */
  const run = async (bundle, tag, bars) => {
    const u = new URL('/test/fixtures/mobile/scroll-compose.html', ctx.srv.url);
    u.searchParams.set('iso', '0'); u.searchParams.set('mode', 'poly'); u.searchParams.set('bundle', bundle);
    if (bars === 'styled') u.searchParams.set('bars', 'styled');
    await s.navigate(u.href);
    await until(s, 'window.__HIC_FIXTURE && (window.__HIC_FIXTURE.ready || window.__HIC_FIXTURE.fatal)', 20000).catch(() => null);
    await sleep(1500);
    const gutters = await s.evaluate(LIST_GUTTERS(sels));
    const parts = [];
    for (const sel of sels) parts.push(await s.evaluate(COMPOSE_ORACLE([sel], offsets), { timeoutMs: 60000 }));
    const r = { ...parts[parts.length - 1], jumps: parts.flatMap((p) => p.jumps), gutters };
    // a fresh page: the oracle's jumps leave each list planned at its last offset
    await s.navigate(u.href);
    await until(s, 'window.__HIC_FIXTURE && (window.__HIC_FIXTURE.ready || window.__HIC_FIXTURE.fatal)', 20000).catch(() => null);
    await sleep(1000);
    r.share = [];
    for (const sel of sels) r.share.push({ sel, ...(await s.evaluate(SCRIPTED_SHARE(sel), { timeoutMs: 60000 })) });
    if (bars === 'system') r.twin = await systemBarTwin(ctx, bundle, sels);
    ctx.numbers[`scrollCompose${bars === 'styled' ? 'Styled' : 'System'}Bars${tag}`] = { dpr: r.dpr, gutters, share: r.share, twin: r.twin, jumps: r.jumps.map((j) => ({ sel: j.sel, t: j.t, composed: j.composed, grid: j.grid, offArc: j.offArc, onArc: j.onArc, arcPixels: j.arcPixels, max: j.max })) };
    return r;
  };
  /** The overlay case: a scripted scroll of each list under the line, then the compositor's counters. @param {string} bundle @param {string} tag */
  const runOverlay = async (bundle, tag) => {
    const u = new URL('/test/fixtures/mobile/scroll-compose.html', ctx.srv.url);
    u.searchParams.set('iso', '0'); u.searchParams.set('mode', 'poly'); u.searchParams.set('bundle', bundle); u.searchParams.set('bars', 'styled'); u.searchParams.set('overlay', 'line');
    await s.navigate(u.href);
    await until(s, 'window.__HIC_FIXTURE && (window.__HIC_FIXTURE.ready || window.__HIC_FIXTURE.fatal)', 20000).catch(() => null);
    await sleep(1000);
    const share = [];
    for (const sel of sels) share.push({ sel, ...(await s.evaluate(SCRIPTED_SHARE(sel), { timeoutMs: 60000 })) });
    const scroll = await s.evaluate('(() => { const x = window.__HIC__.installed.report().canvases[0].stats.snapshot.scroll ?? {}; return { composed: x.composed ?? 0, plans: x.plans ?? 0, refusedBy: x.refusedBy ?? {} }; })()');
    const line = await s.evaluate('(() => { const r = document.getElementById("line")?.getBoundingClientRect(); return r ? { width: r.width, height: r.height } : null; })()');
    ctx.numbers[`scrollComposeOverlay${tag}`] = { share, scroll, line };
    return { share, scroll, line };
  };
  /** @param {any} r @param {string} label */
  const judgeOverlay = (r, label) => {
    ctx.check(`scrollCompose${label} overlay: under a line one css px thin across both lists no step is composed (${r.share.map((/** @type {any} */ x) => `${x.sel} ${x.composed} of ${x.steps}`).join(', ')}) and both plans are refused for the cover (refusedBy.cover ${r.scroll.refusedBy.cover})`,
      !!r.line && r.line.width > 100 && r.share.every((/** @type {any} */ x) => x.steps > 50 && x.composed === 0) && r.scroll.composed === 0 && r.scroll.refusedBy.cover >= 2, r, 'cover');
  };
  /** @param {any} r @param {string} label @param {'styled'|'system'} bars */
  const judge = (r, label, bars) => {
    const name = bars === 'styled' ? 'styled bars' : 'system bars';
    if (bars === 'styled') ctx.check(`scrollCompose${label}: both lists show the author-styled classic bar (an 11 px gutter: ${r.gutters.join(' / ')})`, r.gutters.every((g) => g === 11), r.gutters, 'environment-bars');
    else ctx.check(`scrollCompose${label}: both lists show the system's classic bar (a 17 px gutter: ${r.gutters.join(' / ')})`, r.gutters.every((g) => g === 17), r.gutters, 'environment-bars');
    const composed = r.jumps.filter((j) => j.composed);
    const per = sels.map((sel) => composed.filter((j) => j.sel === sel).length);
    ctx.check(`scrollCompose${label} ${name}: each list composed at least 3 of its ${offsets.length} jumps (composed: ${per.join(' / ')}), every jump painted, the canvas non-blank`,
      per.every((n) => n >= 3) && r.jumps.every((j) => j.painted !== false && j.ink > 0.5), { per, scroll: r.scroll }, 'surface');
    const bad = composed.filter((j) => j.grid > 0);
    ctx.check(`scrollCompose${label} ${name}: every composed frame equals the settled tile at its offset at DPR ${r.dpr}, the bar included (outside the rounded corners: no pixel over 16)`,
      composed.length > 0 && bad.length === 0, bad.slice(0, 4), 'grid');
    const arc = composed.filter((j) => j.offArc > 0 || j.onArc > 0.02 * j.arcPixels);
    ctx.check(`scrollCompose${label} ${name}: in the rounded corners no pixel over 16 off the antialiased arc, at most 2 % of the arc`, composed.length > 0 && arc.length === 0, arc.slice(0, 4), 'corner');
    ctx.check(`scrollCompose${label} ${name}: a scripted scroll of each list composed at least half of its steps (${r.share.map((x) => `${x.sel} ${x.composed} of ${x.steps}`).join(', ')})`,
      r.share.every((x) => x.steps > 50 && x.composed >= x.steps / 2), r.share, 'share');
    if (bars === 'system') {
      const rel = (/** @type {{lane: number[], knob: number[]}} */ b) => [b.knob[0] - b.lane[0], b.knob[1] - b.lane[0], b.lane[1] - b.lane[0]];
      const off = r.twin.filter((t) => !t.same || !t.canvas || !t.twin || rel(t.canvas).join() !== rel(t.twin).join() || Math.abs(t.canvas.lane[0] - t.twin.lane[0]) > 1 || t.over100 > 0.02);
      ctx.check(`scrollCompose${label} system bars: at rest the snapshot's knob is the twin's at ${TWIN_AT.length} offsets of each list (in the lane: the same first and last device row; the lane within 1 device row; at most 2 % of the gutter over 100)`,
        r.twin.length === TWIN_AT.length * sels.length && off.length === 0, off.slice(0, 4), 'bar-look');
    }
  };
  // the system's bars apply when the system shows classic bars: the twin's gutter (0 with overlay bars)
  const twinUrl = new URL('/test/fixtures/mobile/scroll-compose.html', ctx.srv.url);
  twinUrl.searchParams.set('iso', '0'); twinUrl.searchParams.set('mode', 'ref');
  await s.navigate(twinUrl.href);
  await until(s, 'window.__HIC_FIXTURE && window.__HIC_FIXTURE.ready', 20000).catch(() => null);
  const systemGutters = await s.evaluate(LIST_GUTTERS(sels));
  const system = systemGutters.some((g) => g > 0);
  ctx.numbers.scrollComposeSystemBarsApplicable = { gutters: systemGutters, applicable: system };
  if (!ctx.control) {
    judge(await run(ctx.bundle, '', 'styled'), '', 'styled');
    judgeOverlay(await runOverlay(ctx.bundle, ''), '');
    if (system) judge(await run(ctx.bundle, '', 'system'), '', 'system');
    else ctx.check(`scrollCompose system bars: not applicable, the system shows overlay bars (gutters ${systemGutters.join(' / ')}); set "Show scroll bars: Always" to run it`, true, systemGutters, 'n/a');
    await noErrors(ctx, 'scrollCompose');
    return;
  }
  const files = { core: '/dist/hic-live-polyfill.iife.js', engines: '/dist/hic-live-engines.iife.js' };
  if (!ctx.bundle.split(',').includes(files.core) || !ctx.bundle.split(',').includes(files.engines) || !ctx.files) throw new Error('scrollCompose control: the bundle list has no core or engines bundle to replace, or the server serves no mutants');
  const source = { core: ctx.coreFile ?? resolve(PROJECT_ROOT, 'dist/hic-live-polyfill.iife.js'), engines: ctx.files[files.engines] ?? resolve(PROJECT_ROOT, 'dist/hic-live-engines.iife.js') };
  const dir = resolve(PROJECT_ROOT, '.scratch/xbrowser-mutants');
  mkdirSync(dir, { recursive: true });
  for (const [cls, m] of Object.entries(WEBKIT_BAR_MUTANTS)) {
    if (m.bars === 'system' && !system) continue;
    const built = buildMutant(readFileSync(source[m.bundle], 'utf8'), { edits: m.edits });
    if ('drift' in built) throw new Error(`scrollCompose control: mutant ${cls}: ${built.drift}`);
    const file = resolve(dir, `${m.bundle}-webkit-${cls}.js`);
    writeFileSync(file, built.text);
    const path = `/__mutant/${m.bundle}-webkit-${cls}.js`;
    ctx.files[path] = file;
    const bundle = ctx.bundle.split(',').map((b) => (b === files[m.bundle] ? path : b)).join(',');
    if (m.bars === 'overlay') judgeOverlay(await runOverlay(bundle, `Mutant_${cls}`), ` (mutant ${cls})`);
    else judge(await run(bundle, `Mutant_${cls}`, m.bars), ` (mutant ${cls})`, m.bars);
  }
}

export async function unsupported(ctx) {
  const { s } = ctx;
  const kind = ctx.control ? 'supported' : 'iframe';
  await s.navigate(new URL(`/test/fixtures/unsupported/index.html?iso=0&case=${kind}&bundle=${encodeURIComponent(ctx.bundle)}`, ctx.srv.url).href);
  await until(s, '(window.__paints || 0) >= 1', 10000).catch(() => null); await sleep(900);
  const rep = await s.evaluate('window.__HIC__ && window.__HIC__.installed ? window.__HIC__.installed.report().unsupported.map((u) => [u.feature, u.count]) : null');
  const ev = await s.evaluate('window.__events');
  const logs = (await pageErrors(s)).filter((e) => e.k === 'error' && /hic-live-polyfill/.test(e.m) && e.m.includes('iframe'));
  ctx.numbers.unsupported = { report: rep, events: ev, consoleErrors: logs.length };
  ctx.check('unsupported: an iframe child is reported (report entry, one console.error, hicunsupported event)', !!rep?.some(([f]) => f === 'iframe') && logs.length === 1 && ev?.includes('iframe'), ctx.numbers.unsupported, 'report');
  const canvasImg = await readCanvas(s, '#c');
  ctx.check('unsupported: the canvas still paints (placeholder + supported UI)', pixelStats(canvasImg).nonBlank, null, 'content');
  const r = await rectOf(s, '#name');
  await s.click(center(r).x, center(r).y); await sleep(150); await s.typeText('Z'); await sleep(500);
  ctx.check('unsupported: the sibling input still takes typing', (await s.evaluate('document.getElementById("name").value')) === 'abcZ', null, 'content');
}

export async function uninstall(ctx) {
  const { s } = ctx;
  await s.navigate(new URL(`/test/fixtures/identity/index.html?bundle=${encodeURIComponent(ctx.bundle)}`, ctx.srv.url).href);
  await until(s, 'typeof HicLivePolyfill === "object" && document.readyState === "complete"');
  const IDX = IDENTITY_EXPR.replace("['Reflect', Reflect]", "['Reflect', window.Reflect]");
  const before = await s.evaluate(IDX, { timeoutMs: 60000 });
  // members that return a NEW object on every read with no install at all (Safari 27: PerformanceObserver.supportedEntryTypes, PushManager.supportedContentEncodings) are not identity
  const volatile = new Set(diffIdentity(before, await s.evaluate(IDX, { timeoutMs: 60000 })).map((d) => d.where));
  const real = (list) => list.filter((d) => !volatile.has(d.where));
  const m = await s.evaluate('window.__id.install()');
  await sleep(500);
  const during = await s.evaluate(IDX, { timeoutMs: 60000 });
  await s.evaluate('window.__id.uninstall()');
  if (ctx.control) await s.evaluate('HTMLCanvasElement.prototype.__xbLeak = 1');
  await sleep(300);
  const after = await s.evaluate(IDX, { timeoutMs: 60000 });
  const changed = real(diffIdentity(before, during)).length; const left = real(diffIdentity(before, after));
  ctx.numbers.uninstall = { mode: m, changedByInstall: changed, leftAfterUninstall: left.length, volatileIgnored: [...volatile], first: left.slice(0, 3) };
  ctx.check('uninstall: install patches the platform, uninstall restores every descriptor and the DOM exactly', m === 'polyfill' && changed > 10 && left.length === 0, ctx.numbers.uninstall, 'identity');
}

/** Raw foreignObject decode cost of an F1-sized snapshot in this engine (informative, not asserted). */
export async function decodeTiming(ctx) {
  const { s } = ctx;
  await s.navigate(url(ctx, '/test/fixtures/f1-water-form/index.html', { mode: 'ref' })); await until(s, 'window.__HIC_FIXTURE && window.__HIC_FIXTURE.ready');
  ctx.check('decode: measured (informative)', true, null, 'info');
  ctx.numbers.decode = await s.evaluate(`(async () => {
    const el = document.getElementById('demo-form'); const r = el.getBoundingClientRect(); const css = [...document.styleSheets].map((sh) => { try { return [...sh.cssRules].map((x) => x.cssText).join(''); } catch { return ''; } }).join('');
    const xml = new XMLSerializer().serializeToString(el);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + Math.ceil(r.width) + '" height="' + Math.ceil(r.height) + '"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml"><style>' + css.replace(/[<&]/g, ' ') + '</style>' + xml + '</div></foreignObject></svg>';
    const c = document.createElement('canvas'); c.width = Math.ceil(r.width * 2); c.height = Math.ceil(r.height * 2); const x = c.getContext('2d');
    const ms = [];
    for (let i = 0; i < 15; i++) { const img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.replace('</div></foreignObject>', '<!--' + i + '--></div></foreignObject>')); const t0 = performance.now(); await img.decode(); x.drawImage(img, 0, 0, c.width, c.height); ms.push(performance.now() - t0); }
    ms.sort((a, b) => a - b); return { bytes: svg.length, p50: +ms[7].toFixed(1), p95: +ms[14].toFixed(1), min: +ms[0].toFixed(1) };
  })()`, { timeoutMs: 60000 });
}


/** each var() case of the fixture and the case that has the same look without var() (a hex colour, the shorthand's literal value) */
const CSS_VAR_PAIRS = [['v1', 'v3'], ['v5', 'v3'], ['v6', 'v3'], ['v7', 'v3'], ['v8', 'v9'], ['v11', 'v9'], ['v15', 'v3'], ['v13', 'v13b'], ['v14', 'v14b'], ['v17', 'v3'], ['v18', 'v3']];
/**
 * A shorthand with var() that a later longhand of the same rule partly overrides (`border: solid var(--c); border-width: 0 1.5px 1.5px 0`): Firefox 160 and Safari 27.2
 * serialise such a rule with the shorthand's other longhands empty, as Chrome does, and on 1.0.2 the snapshot drew no border (16-34 px), moved a margin box (800 px)
 * and changed a font (375-411 px). The oracle is the same engine: each var() case through the polyfill equals the same look written without var(), both drawn
 * (test/gates/fixtures/css-var-shorthand, which G-css-var-shorthand compares with Chrome's own implementation).
 */
export async function cssVar(ctx) {
  const { s } = ctx;
  await s.navigate(url(ctx, '/test/gates/fixtures/css-var-shorthand/index.html', { bundle: ctx.bundle }));
  await until(s, `typeof __painted === 'function' && __painted() >= document.querySelectorAll('canvas').length`, 15000);
  await sleep(1500);
  const r = await s.evaluate(`(() => { const px = __px(), ink = __ink(); const d = (a, b) => { let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 16) n++; return n; };
    return { mode: window.__HIC__?.installed?.mode ?? null, labels: __V, pairs: ${JSON.stringify(CSS_VAR_PAIRS)}.map(([a, b]) => ({ a, b, apart: d(px[a], px[b]), inkA: ink[a], inkB: ink[b] })) }; })()`, { timeoutMs: 20000 });
  ctx.numbers.cssVar = r;
  ctx.check('cssVar: the polyfill drew the page (mode polyfill)', r.mode === 'polyfill', r.mode, 'surface');
  for (const p of r.pairs) {
    ctx.check(`cssVar ${p.a} (${r.labels[p.a]}) equals ${p.b} (${r.labels[p.b]}), the same look without var(): ${p.apart} <= 2 px apart, both drawn`, p.apart <= 2 && p.inkA > 0 && p.inkB > 0, p, 'css-var');
  }
  await noErrors(ctx, 'cssVar');
}

/**
 * Pictures of more than 128,000 pixels inside a drawable: an <img>, a nested canvas, a video poster, a same-origin frame. WebKit decodes them after the one paint a snapshot gets,
 * and the first picture stayed without them (seen on an iPad with a nested canvas of 734 x 275; 1.0.7 too). Judged in the last paint, with nothing changing afterwards.
 */
export async function images(ctx) {
  const { s } = ctx;
  await s.navigate(url(ctx, '/test/gates/fixtures/large-images/index.html', { bundle: ctx.bundle }));
  await until(s, 'window.__images?.done', 30000);
  const r = await s.evaluate('({ mode: window.__HIC__?.installed?.mode ?? null, ...window.__images })');
  ctx.numbers.images = r;
  ctx.check('images: the polyfill drew the page (mode polyfill)', r.mode === 'polyfill', r.mode, 'surface');
  for (const [kind, log] of Object.entries(r.log)) {
    const last = log.at(-1);
    ctx.check(`images ${kind}: the picture is in the drawn element`, !!last && last[0] > 150 && last[1] < 90, log.slice(-3), 'image');
  }
  ctx.check('images: no error on the page', r.errors.length === 0, r.errors, 'surface');
  await noErrors(ctx, 'images');
}

/** Pixels with a channel delta > tol OUTSIDE `ex` (device px rect), and the image size; a, b same size. */
/**
 * State that a user changes and that no event of the control itself reports, and looks that the image document gets wrong (test/gates/fixtures/form-state; found by DomLoom
 * on Safari 27.2 and Firefox 160, 2026-12-25). The oracle of the state: a whole rebuild of the form changes nothing. Trusted clicks and keys.
 */
export async function formState(ctx) {
  const { s } = ctx;
  await s.navigate(url(ctx, '/test/gates/fixtures/form-state/index.html', { bundle: ctx.bundle }));
  await until(s, `typeof __painted === 'function' && __painted() >= document.querySelectorAll('canvas').length`, 15000);
  const look = await s.evaluate('__look()');
  const press = async (sel) => { const p = center(await rectOf(s, sel)); await s.click(p.x, p.y); };
  const stale = [];
  for (const round of [1, 2]) {
    await press('#t'); await s.typeText(`round ${round}`); await press('#k');
    for (const id of ['#r2', '#r3']) { await press(id); stale.push({ round, act: `choice of ${id}`, ...(await s.evaluate('__stale()')) }); }
    await press('#go'); stale.push({ round, act: 'reset', ...(await s.evaluate('__stale()')) });
  }
  ctx.numbers.formState = { look, stale };
  ctx.check('formState: the polyfill drew the page (mode polyfill)', look.mode === 'polyfill', look.mode, 'surface');
  ctx.check('formState: the clicks reached the form (a choice moves the mark, the reset button brings the first values back)', stale.every((r) => (r.act === 'reset' ? r.checked.join() === 'r1' && r.text === '' : r.checked.join() === `k,${r.act.slice(-2)}` && r.text === `round ${r.round}`)), stale, 'surface');
  for (const act of ['choice of #r2', 'choice of #r3', 'reset']) {
    const rows = stale.filter((r) => r.act === act);
    ctx.check(`formState: after the ${act} the canvas shows the form as it is (a rebuild changes ${rows.map((r) => r.apart).join(', ')} px)`, rows.every((r) => r.apart === 0 && r.ink > 0), rows, 'state');
  }
  ctx.check('formState: a rule of no specificity (`:where(#links a)`) styles the link: its colour, no underline', look.link.green > 50 && look.link.blue === 0 && look.link.line === 0, look.link, 'look');
  // Safari draws the buttons of such a field in the page too
  if (!s.webkit) for (const [id, n] of Object.entries(look.numbers)) ctx.check(`formState: the number field #${id} (appearance: textfield) has its value, its [type=number] background, the border of its :in-range / :out-of-range rule and no buttons`, n.ink > 20 && n.back > 1000 && n.buttons === 0 && n.range > 100, n, 'look');
  if (!s.webkit) {
    const [drawn, twin] = [(await shotRect(s, await rectOf(s, '#n'))).img, (await shotRect(s, await rectOf(s, '#n2'))).img];
    const off = shiftTolerantFraction(drawn, twin);
    ctx.check(`formState: the drawn number field equals the same field of the page (its number in the page's language, 42,5): ${(off * 100).toFixed(2)} % <= 1 %`, off <= 0.01, off, 'look');
  }
  for (const [k, apart] of Object.entries(look.rules)) ctx.check(`formState: a var() shorthand overridden in part is drawn whole from a sheet ${{ dev: 'of a development server', adopted: 'written by replaceSync', inserted: 'written by insertRule', early: 'written before the polyfill', twice: 'that has the rule twice, with another variable' }[k]} (${apart} px apart)`, apart === 0 && look.litInk > 200, { apart, litInk: look.litInk }, 'look');
  await noErrors(ctx, 'formState');
}

/**
 * The live layer lies on its canvas (test/gates/fixtures/layer-place): at rest, and after the canvas had no width for one layout in the task that changed its content.
 * Firefox 160 left the layer 0 wide there, so everything in it was clipped and every click went to the canvas (found by DomLoom, 2026-12-25), and it anchors to the
 * box before the transform, so the layer of a turned canvas was up to 89 css px off. Control: every layer 30 px off.
 */
export async function place(ctx) {
  const { s } = ctx;
  await s.navigate(url(ctx, '/test/gates/fixtures/layer-place/index.html', { bundle: ctx.bundle }));
  await until(s, `typeof __place === 'function'`, 15000);
  const r = await s.evaluate(`__place(${!!ctx.control})`, { timeoutMs: 30000 });
  ctx.numbers.place = r;
  ctx.check('place: the polyfill drew the page (mode polyfill)', r.mode === 'polyfill' && r.rows.every((x) => x.layer), r.mode, 'surface');
  for (const x of r.rows) {
    ctx.check(`place, ${x.what}: the layer is on the canvas (${x.rest} <= 0.5 css px) and its button takes the pointer`, x.rest <= 0.5 && x.hitAtRest === 'button', x, 'place');
    ctx.check(`place, ${x.what}: so it is after a layout in which the canvas had no width (${x.after} <= 0.5 css px)`, x.after <= 0.5 && x.hitAfter === 'button', x, 'place');
  }
  await noErrors(ctx, 'place');
}

function outsideDiff(a, b, ex, tol = 16) {
  if (a.width !== b.width || a.height !== b.height) return { count: -1, fraction: 1 };
  let n = 0;
  for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) {
    if (x >= ex.x && x < ex.x + ex.w && y >= ex.y && y < ex.y + ex.h) continue;
    const i = (y * a.width + x) * 4;
    if (Math.abs(a.data[i] - b.data[i]) > tol || Math.abs(a.data[i + 1] - b.data[i + 1]) > tol || Math.abs(a.data[i + 2] - b.data[i + 2]) > tol) n++;
  }
  return { count: n, fraction: n / (a.width * a.height) };
}
/** Copy the `ex` rect of `from` into a copy of `img` (the clicked control is judged by the caret check, not by the twin). */
function patched(img, from, ex) {
  const out = { width: img.width, height: img.height, data: Uint8Array.from(img.data) };
  for (let y = Math.max(0, ex.y); y < Math.min(img.height, ex.y + ex.h); y++) for (let x = Math.max(0, ex.x); x < Math.min(img.width, ex.x + ex.w); x++) {
    const i = (y * img.width + x) * 4; for (let k = 0; k < 4; k++) out.data[i + k] = from.data[i + k];
  }
  return out;
}
const hashRegion = (img, r) => { const c = cropImage(img, r.x, r.y, r.w, r.h).data; let h = 0; for (let k = 0; k < c.length; k += 4) h = (h * 31 + c[k] + 3 * c[k + 1] + 7 * c[k + 2]) | 0; return h; };

/**
 * A CLICK into a drawn text field must change nothing outside that field (a reported regression, Safari 27: pieces of the page appeared at the wrong place after a click:
 * WebKit ignored the viewBox origin of damage-cropped tiles), and a type=email field must show a blinking caret (a reported regression, Chrome: no caret, selectionStart is null).
 * Run with the WebGPU water effect ON (intensity 0: the effect output is the source) and on the 2D path. Judged from viewport screenshots (a WebGPU canvas cannot be read back),
 * against the pre-click surface outside the clicked field (+8 css px for the focus ring) and (2D path) against the plain-DOM twin with the field patched out.
 * Control: a misplaced piece is injected after the click (the title moved by 40,30 px) and the drawn children ignore the pointer.
 */
export async function clickEffect(ctx) {
  const { s } = ctx; const P = '/test/fixtures/f1-water-form/index.html';
  await s.navigate(url(ctx, P, { mode: 'ref' })); await until(s, 'window.__HIC_FIXTURE && window.__HIC_FIXTURE.ready'); await sleep(OVERLAY_FADE_MS);
  const surf = await rectOf(s, '#hic-surface'); const em = await rectOf(s, '#email');
  const ref = (await shotRect(s, surf)).img;
  const bundles = [ctx.bundle, '/dist/hic-live-effects.iife.js', '/dist/plugins/water.iife.js'].join(',');
  for (const variant of ['effect', '2d']) {
    const params = variant === 'effect' ? { mode: 'poly', bundle: bundles, painter: 'none' } : { mode: 'poly', bundle: ctx.bundle };
    await s.navigate(url(ctx, P, params));
    await until(s, 'window.__HIC_FIXTURE && (window.__HIC_FIXTURE.ready || window.__HIC_FIXTURE.fatal)', 15000).catch(() => null);
    if (variant === 'effect') {
      ctx.numbers.clickEffectHost = await s.evaluate(`(async () => { try {
        await new Promise((ok) => { const t = setInterval(() => { if (window.HTMLInCanvasEffects && window.HicLivePlugins && window.HicLivePlugins.water) { clearInterval(t); ok(); } }, 50); setTimeout(ok, 8000); });
        const host = await HTMLInCanvasEffects.createHost(document.querySelector('#hic-surface'), document.querySelector('#demo-form'), { maxDpr: 2.5, interposer: true });
        await host.addPlugin(HicLivePlugins.water.plugin, { intensity: 0 }); return 'webgpu'; } catch (e) { return 'error: ' + e.message; } })()`, { timeoutMs: 20000 });
      ctx.check('clickEffect: the WebGPU water host runs over the form', ctx.numbers.clickEffectHost === 'webgpu', { host: ctx.numbers.clickEffectHost }, 'surface');
    }
    await sleep(1200);
    await s.move(surf.x + surf.width - 4, surf.y + surf.height - 4); await sleep(400);
    const k = (await shotRect(s, surf)).scale; const ex = devRect(em, surf, k, Math.ceil(8 * k));
    const pre = (await shotRect(s, surf)).img;
    await s.click(em.x + em.width * 0.45, em.y + em.height / 2);
    if (ctx.control) await s.evaluate('(() => { const h = document.querySelector("#demo-form h1, #demo-form h2, #demo-form .lede"); if (h) h.style.transform = "translate(40px, 30px)"; return !!h; })()');
    await s.move(surf.x + surf.width - 4, surf.y + surf.height - 4); await sleep(1500);
    const focus = await s.evaluate('document.activeElement && document.activeElement.id');
    ctx.check(`clickEffect[${variant}]: a trusted click at the drawn email field focuses it`, focus === 'email', { focus }, 'hit');
    const shots = [];
    for (let i = 0; i < 6; i++) { shots.push((await shotRect(s, surf)).img); await sleep(230); }
    const post = shots[0];
    const out = outsideDiff(pre, post, ex);
    ctx.numbers[`clickEffect_${variant}_outside`] = out;
    // WebKit (Playwright 26.5) before the fix: 4.3 % (2D) and 10.0 % (effect); after: 0.26-0.29 %, the same as two shots with NO click (page settling, sub-pixel text edges)
    const clean = out.count >= 0 && out.fraction <= 0.005;
    ctx.check(`clickEffect[${variant}]: the click changes nothing outside the clicked field (<= 0.5 % of pixels over 16: misplaced tiles, misplaced focus ring)`, clean, out, 'misplaced');
    if (!clean) { ctx.save(`clickEffect-${variant}.pre`, pre); ctx.save(`clickEffect-${variant}.post`, post); }
    // the water shader tints the whole frame even at intensity 0 (measured 8.9 % vs the twin in Firefox): the effect variant is judged against its own pre-click frame only
    if (variant === '2d') judge(ctx, `clickEffect_${variant}_twin`, oracle(post.width === ref.width && post.height === ref.height ? patched(post, ref, ex) : post, ref), 'misplaced');
    const states = new Set(shots.map((im) => hashRegion(im, devRect(em, surf, k, -Math.ceil(3 * k)))));
    ctx.numbers[`clickEffect_${variant}_caretStates`] = states.size;
    ctx.check(`clickEffect[${variant}]: the focused type=email field shows a blinking caret (>= 2 states over 1.4 s)`, states.size >= 2, { distinct: states.size }, 'caret');
    await s.evaluate('document.activeElement && document.activeElement.blur()');
  }
  await noErrors(ctx, 'clickEffect');
}

/**
 * Form controls: every control of f6-controls (light, dark, accent-color, disabled, indeterminate, classic scroller bars) judged in its OWN region against the plain-DOM
 * twin in the same engine (WebKit draws controls in an SVG image in the legacy look and ignores accent-color; Gecko draws none or a CSS fallback: the clone paints them).
 * Per control: shift-tolerant <= 15 % at delta > 16 (glyph edges of the engine's image text in small text-dense regions: Firefox date fields 9-13 %) and <= 1.5 % at delta > 100 (the legacy look measured
 * 1.6-22 % over 100 on every control whose look differs). Control: the live controls get a red accent and a
 * 6 px border after the capture page loads, so their regions must differ from the twin.
 */
export async function controls(ctx) {
  const { s } = ctx; const P = '/test/fixtures/f6-controls/index.html';
  const RECTS = `[...document.querySelectorAll('[data-ctl]')].map((e) => { const r = e.getBoundingClientRect(); return { id: e.dataset.ctl, x: r.left, y: r.top, width: r.width, height: r.height }; })`;
  await s.navigate(url(ctx, P, { mode: 'ref' })); await until(s, 'window.__HIC_FIXTURE && window.__HIC_FIXTURE.ready'); await sleep(OVERLAY_FADE_MS);
  const surf = await rectOf(s, '#hic-surface'); const rects = await s.evaluate(RECTS);
  const ref = (await shotRect(s, surf)).img;
  await s.navigate(url(ctx, P, { mode: 'poly', bundle: ctx.bundle }));
  await until(s, 'window.__HIC_FIXTURE && (window.__HIC_FIXTURE.ready || window.__HIC_FIXTURE.fatal)', 15000).catch(() => null);
  if (ctx.control) await s.evaluate(`(() => { const st = document.createElement('style'); st.textContent = '[data-ctl] > *, [data-ctl].sc { accent-color: #f00 !important; outline: 6px solid #f0f !important; }'; document.head.appendChild(st); for (const e of document.querySelectorAll('[data-ctl] > *')) e.value = e.value; return true; })()`);
  await sleep(1200);
  await mode(ctx, 'controls');
  const poly = await readCanvas(s, '#hic-surface');
  const k = poly.width / surf.width;
  const bad = []; const per = {};
  for (const r of rects) {
    const d = devRect(r, surf, k, 2);
    const o = oracle(cropImage(poly, d.x, d.y, d.w, d.h), cropImage(ref, d.x, d.y, d.w, d.h), { maxFraction: 0.15, maxStructural: 0.015 });
    per[r.id] = [+(o.shiftTolerant * 100).toFixed(2), +(o.structural * 100).toFixed(2)];
    const ok = o.sizeMatch && o.shiftTolerant <= 0.15 && o.structural <= 0.015;
    if (!ok) bad.push(r.id);
    if (!ok || process.env.XB_SAVE_REGIONS) { ctx.save(`controls-${r.id}.surface`, cropImage(poly, d.x, d.y, d.w, d.h)); ctx.save(`controls-${r.id}.ref`, cropImage(ref, d.x, d.y, d.w, d.h)); }
  }
  ctx.numbers.controls = per;
  ctx.check(`controls: each of ${rects.length} control regions matches the plain-DOM twin (<= 15 % over 16, <= 1.5 % over 100, +-1 device row)`, bad.length === 0 && rects.length > 50, { bad }, 'control-look');
  judge(ctx, 'controlsRest', oracle(poly, ref));
  await noErrors(ctx, 'controls');
}

const F6 = '/test/fixtures/f6-controls/index.html';
const F6_RECTS = `[...document.querySelectorAll('[data-ctl]')].map((e) => { const r = e.getBoundingClientRect(); return { id: e.dataset.ctl, x: r.left, y: r.top, width: r.width, height: r.height }; })`;

/** A poly page for a TARGETED positive control: no blanket sabotage; in the control run the listed events never reach the page (RECORDER xbblock). */
function controlUrl(ctx, path, params, block) {
  const u = new URL(path, ctx.srv.url);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  if (ctx.control && block) u.searchParams.set('xbblock', block);
  return u.href;
}

/** One f6 region of the canvas vs the same region of the twin, with the controls thresholds; failures (or every crop with XB_SAVE_REGIONS) saved. */
function regionVerdict(ctx, label, poly, ref, d) {
  const o = oracle(cropImage(poly, d.x, d.y, d.w, d.h), cropImage(ref, d.x, d.y, d.w, d.h), { maxFraction: 0.15, maxStructural: 0.015 });
  const ok = o.sizeMatch && o.shiftTolerant <= 0.15 && o.structural <= 0.015;
  if (!ok || process.env.XB_SAVE_REGIONS) { ctx.save(`${label}.surface`, cropImage(poly, d.x, d.y, d.w, d.h)); ctx.save(`${label}.ref`, cropImage(ref, d.x, d.y, d.w, d.h)); }
  return { ok, n: [+(o.shiftTolerant * 100).toFixed(2), +(o.structural * 100).toFixed(2)] };
}

const ptr = (actions) => [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }];
const mv = (p) => ({ type: 'pointerMove', duration: 0, origin: 'viewport', x: Math.round(p.x), y: Math.round(p.y) });

/**
 * The interaction states of the f6 controls, per region vs the twin driven by the SAME trusted input: hover (pointer over the control), pressed (button held down, read while
 * held, released away from the control so nothing toggles) and focus (a click into a text field). Firefox draws hover/pressed in its widget colours (measured live);
 * Safari draws its pressed look. Control: the pointer/focus events never reach the polyfill (xbblock), so the snapshot keeps the idle look while the live control changes.
 */
const STATES = { 'L-btn': ['hover', 'press'], 'L-cb-off': ['hover', 'press'], 'L-cb-on': ['hover', 'press'], 'L-rd-off': ['hover', 'press'], 'L-rg': ['hover', 'press'], 'L-sel': ['hover'],
  'L-submit': ['hover', 'press'], 'L-color': ['hover'], 'L-txt': ['hover', 'focus'], 'L-lb': ['hover'], 'D-btn': ['hover', 'press'], 'D-cb-on': ['hover', 'press'], 'D-rg': ['hover', 'press'],
  'D-sel': ['hover'], 'D-txt': ['hover', 'focus'], 'LA-cb-on': ['hover', 'press'], 'LA-rg': ['hover', 'press'] };
export async function interaction(ctx) {
  const { s } = ctx;
  const BLOCK = 'pointerover,pointerout,pointerenter,pointerleave,mouseover,mouseout,pointerdown,mousedown,pointerup,mouseup,focusin,focusout,focus,blur';
  const drive = async (rect, origin, st, read) => {
    const c = { x: origin.x + rect.x + rect.width / 2, y: origin.y + rect.y + rect.height / 2 }, away = { x: origin.x + 500, y: origin.y + 735 };
    await s.actions(ptr([mv(away)])); await sleep(250);
    if (st === 'hover') { await s.actions(ptr([mv(c)])); await sleep(400); return read(); }
    if (st === 'focus') { await s.click(c.x, c.y); await sleep(400); const img = await read(); await s.evaluate('document.activeElement && document.activeElement.blur(), true'); return img; }
    await s.cmd('POST', '/actions', { actions: ptr([mv(c), { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 50 }]) }); await sleep(400);
    const img = await read();
    await s.cmd('POST', '/actions', { actions: ptr([mv(away), { type: 'pointerUp', button: 0 }]) }); await s.cmd('DELETE', '/actions');
    return img;
  };
  await s.navigate(url(ctx, F6, { mode: 'ref' })); await until(s, 'window.__HIC_FIXTURE && window.__HIC_FIXTURE.ready'); await sleep(OVERLAY_FADE_MS);
  const surf = await rectOf(s, '#hic-surface');
  const rects = (await s.evaluate(F6_RECTS)).filter((r) => STATES[r.id]).map((r) => ({ ...r, x: r.x - surf.x, y: r.y - surf.y }));
  const refs = {};
  for (const r of rects) for (const st of STATES[r.id]) refs[`${r.id}:${st}`] = await drive(r, surf, st, async () => (await shotRect(s, surf)).img);
  await s.navigate(controlUrl(ctx, F6, { mode: 'poly', bundle: ctx.bundle }, BLOCK));
  await until(s, 'window.__HIC_FIXTURE && (window.__HIC_FIXTURE.ready || window.__HIC_FIXTURE.fatal)', 15000).catch(() => null); await sleep(1200);
  await mode(ctx, 'interaction');
  const psurf = await rectOf(s, '#hic-surface');
  const bad = []; const per = {};
  let k = 0;
  for (const r of rects) for (const st of STATES[r.id]) {
    const poly = await drive(r, psurf, st, () => readCanvas(s, '#hic-surface'));
    k = poly.width / surf.width;
    const v = regionVerdict(ctx, `interaction-${r.id}-${st}`, poly, refs[`${r.id}:${st}`], devRect({ ...r, x: r.x + surf.x, y: r.y + surf.y }, surf, k, 2));
    per[`${r.id}:${st}`] = v.n;
    if (!v.ok) bad.push(`${r.id}:${st}`);
  }
  ctx.numbers.interaction = per;
  ctx.check(`interaction: ${Object.keys(per).length} hover / pressed / focus states match the twin under the same trusted input (<= 15 % over 16, <= 1.5 % over 100 per region)`, bad.length === 0 && Object.keys(per).length > 25, { bad }, 'interaction-look');
  await noErrors(ctx, 'interaction');
}

/**
 * The window loses activation (a popup window of the same browser becomes key; the test window stays visible): macOS WebKit draws its controls in the inactive look, and the
 * snapshot must follow (window blur/focus); when the window is key again the active look comes back. Every f6 region vs the twin in the same window state.
 * Control: blur/focus never reach the polyfill (xbblock), so the snapshot keeps the active look (Safari); Firefox has no inactive look, so its control also gives the live
 * controls a red accent once the window is inactive.
 */
export async function inactive(ctx) {
  const { s } = ctx;
  const OPEN = `(() => { const b = document.createElement('button'); b.id = 'xb-pop'; b.textContent = 'popup'; b.style.cssText = 'position:fixed;right:4px;bottom:4px;z-index:99';
    b.onclick = () => { window.__xbPop = window.open('about:blank', 'xbpop', 'popup,width=320,height=240,left=40,top=40'); }; document.body.appendChild(b); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`;
  const deactivate = async () => {
    const at = await s.evaluate(OPEN); await s.click(at.x, at.y);
    for (let i = 0; i < 30 && (await s.evaluate('document.hasFocus()')); i++) await sleep(100);
    await sleep(700);
    return !(await s.evaluate('document.hasFocus()'));
  };
  const reactivate = async (h) => {
    await s.evaluate('window.__xbPop && window.__xbPop.close(), true'); await sleep(300);
    try { await s.cmd('POST', '/window', { handle: h }); } catch { /* single window */ }
    for (let i = 0; i < 30 && !(await s.evaluate('document.hasFocus()')); i++) await sleep(100);
    await sleep(900);
  };
  const handle = await s.cmd('GET', '/window');
  await s.navigate(url(ctx, F6, { mode: 'ref' })); await until(s, 'window.__HIC_FIXTURE && window.__HIC_FIXTURE.ready'); await sleep(OVERLAY_FADE_MS);
  const surf = await rectOf(s, '#hic-surface'); const rects = await s.evaluate(F6_RECTS);
  const refActive = (await shotRect(s, surf)).img;
  const refInactiveOk = await deactivate();
  const refInactive = (await shotRect(s, surf)).img;
  await reactivate(handle);
  await s.navigate(controlUrl(ctx, F6, { mode: 'poly', bundle: ctx.bundle }, 'focus,blur'));
  await until(s, 'window.__HIC_FIXTURE && (window.__HIC_FIXTURE.ready || window.__HIC_FIXTURE.fatal)', 15000).catch(() => null); await sleep(1200);
  await mode(ctx, 'inactive');
  const polyInactiveOk = await deactivate();
  ctx.check('inactive: a popup window took the activation from the test window (document.hasFocus() false on both pages)', refInactiveOk && polyInactiveOk, { refInactiveOk, polyInactiveOk }, 'surface');
  if (ctx.control && !s.webkit) { await s.evaluate(`(() => { const st = document.createElement('style'); st.textContent = '[data-ctl] > * { accent-color: #f00 !important; outline: 6px solid #f0f !important; }'; document.head.appendChild(st); return true; })()`); await sleep(800); }
  const polyInactive = await readCanvas(s, '#hic-surface');
  await reactivate(handle);
  const polyActive = await readCanvas(s, '#hic-surface');
  const k = polyInactive.width / surf.width;
  for (const [phase, poly, ref] of [['inactive', polyInactive, refInactive], ['active', polyActive, refActive]]) {
    const bad = []; const per = {};
    for (const r of rects) { const v = regionVerdict(ctx, `inactive-${phase}-${r.id}`, poly, ref, devRect(r, surf, k, 2)); per[r.id] = v.n; if (!v.ok) bad.push(r.id); }
    ctx.numbers[`inactive_${phase}`] = per;
    ctx.check(`inactive: window ${phase === 'inactive' ? 'NOT key' : 'key again'}: each of ${rects.length} control regions matches the twin in the same window state`, bad.length === 0 && rects.length > 50, { bad }, phase === 'inactive' ? 'inactive-look' : 'control-look');
  }
  await noErrors(ctx, 'inactive');
}

/** What the engine exposes natively, read on a page WITHOUT the polyfill (the polyfill's own pure probe, src/api/native-detect.js). */
export const NATIVE_SURFACE = `import('/src/api/native-detect.js').then((m) => { const native = m.probeNative(window); const gate = m.browserGate(window);
  return { native, gate, decision: m.decideMode(native, gate, { mode: 'auto', forcePolyfill: false }) }; })`;

/** The native-flag pages load the optional bridge before the core (docs/BUNDLES.md): a legacy native build is bridged, a current one is used as found. */
const NATIVE_BUNDLE = '/dist/hic-live-native-bridge.iife.js,/dist/hic-live-polyfill.iife.js';
const nativeMode = (s) => s.evaluate('window.__HIC__ ? (window.__HIC__.error ? "error: " + window.__HIC__.error.message : window.__HIC__.installed.mode) : "no __HIC__"');
const stepsAside = (m) => m === 'native' || m === 'native-bridged';

/**
 * Native flag on (Safari Technology Preview with Debug > WebKit Internal Features > HTML-in-Canvas): install() never refuses the usable native and never throws,
 * with or without the bridge bundle; without it a legacy build is used as found (mode native, one warning, no error).
 */
export async function nativeSurface(ctx) {
  const { s } = ctx; const P = '/test/fixtures/explainer/index.html';
  ctx.numbers.nativeSurface = {};
  for (const [label, bundle, want] of [['core only', '/dist/hic-live-polyfill.iife.js', ['native']], ['bridge + core', NATIVE_BUNDLE, ['native', 'native-bridged']]]) {
    await s.navigate(url(ctx, P, { mode: 'poly', bundle })); await until(s, 'document.readyState === "complete"'); await sleep(600);
    const m = await nativeMode(s);
    const r = await s.evaluate('window.__HIC__ && window.__HIC__.installed ? { kind: window.__HIC__.installed.native.kind, probe: window.__HIC__.installed.native.probe, errors: window.__HIC__.installed.report().errors.length } : null');
    ctx.numbers.nativeSurface[label] = { mode: m, ...r };
    ctx.check(`native surface, ${label}: install steps aside without throwing (mode ${want.join(' or ')})`, want.includes(m) && r?.errors === 0, ctx.numbers.nativeSurface[label], 'surface');
    await noErrors(ctx, `native surface, ${label}`);
  }
}

/**
 * The WICG explainer example on the native implementation through the bridge: drawn natively (canvas backing store vs the plain-DOM twin, same oracle as the
 * polyfill scenarios), typing into its field repaints the canvas (the bridge requests the paints the build does not fire on its own).
 * The click is not asserted: the example draws the form 100 grid px right of its layout box and a legacy build without geometry methods keeps hit testing
 * at the layout box (docs/SUPPORT-MATRIX.md); where the drawn field is hit is recorded.
 */
export async function nativeExplainer(ctx) {
  const { s } = ctx; const P = '/test/fixtures/explainer/index.html';
  await s.navigate(url(ctx, P, { mode: 'ref' })); await until(s, 'window.__ready === true');
  const twin = await rectOf(s, '#twin'); const inputR = await rectOf(s, '#name');
  const refRest = (await shotRect(s, twin)).img;
  await s.navigate(url(ctx, P, { mode: 'poly', bundle: NATIVE_BUNDLE }));
  await until(s, '(window.__paints || 0) >= 1').catch(() => null); await sleep(800);
  const m = await nativeMode(s); ctx.numbers.nativeExplainerMode = m;
  ctx.check('native explainer: install steps aside (mode native or native-bridged)', stepsAside(m), { mode: m }, 'surface');
  const rest = await readCanvas(s, 'canvas');
  judge(ctx, 'nativeExplainerRest', oracle(rest, refRest));
  const k = rest.width / twin.width; const region = devRect(inputR, twin, k, 2);
  ctx.numbers.nativeExplainerHitAtDrawn = await s.evaluate(`(() => { const e = document.elementFromPoint(${center(inputR).x}, ${center(inputR).y}); return e && (e.id || e.localName); })()`);
  await s.evaluate('document.getElementById("name").focus()');
  if ((await s.evaluate('document.activeElement && document.activeElement.id')) === 'name') await s.typeText('hello', { intervalMs: 120 });
  await sleep(700);
  const value = await s.evaluate('document.getElementById("name").value');
  const typed = await readCanvas(s, 'canvas');
  const changed = regionChanged(rest, typed, region);
  ctx.numbers.nativeExplainerTyping = { value, countOver16: changed };
  ctx.check('native explainer: typing reaches the field once per key and the native canvas repaints its pixels', value === 'hello' && changed > 8, ctx.numbers.nativeExplainerTyping, 'typing');
  await noErrors(ctx, 'native explainer');
}

/**
 * The published contact form (examples/form) on the native implementation: it draws the form at its layout box, so a legacy build that keeps hit testing at the
 * layout box hits the drawn controls. Non-blank native pixels, trusted clicks focus and toggle the drawn controls, typing reaches the fields and repaints the
 * native canvas where the field is drawn. (The rich F1 fixture is not compared with its twin here: Safari Technology Preview 254 leaves most of it undrawn,
 * a native rendering limit recorded in docs/SUPPORT-MATRIX.md.)
 */
export async function nativeForm(ctx) {
  const { s } = ctx;
  await s.navigate(url(ctx, '/examples/form/index.html', { xbbridge: 1 }));
  await until(s, 'document.readyState === "complete"'); await sleep(1500);
  const m = await nativeMode(s); ctx.numbers.nativeFormMode = m;
  ctx.check('native form: install steps aside (mode native or native-bridged)', stepsAside(m), { mode: m }, 'surface');
  const box = await s.evaluate('(() => { const c = document.getElementById("stage"); const r = c.getBoundingClientRect(); return { x: r.left + c.clientLeft, y: r.top + c.clientTop, width: c.clientWidth, height: c.clientHeight }; })()');
  const R = {}; for (const id of ['name', 'email', 'message', 'consent']) R[id] = await rectOf(s, '#' + id);
  const rest = await readCanvas(s, '#stage');
  ctx.numbers.nativeFormRest = { nonDominant: +pixelStats(rest).nonDominantFraction.toFixed(4) };
  ctx.check('native form: the form is drawn natively (non-blank canvas)', pixelStats(rest).nonBlank, ctx.numbers.nativeFormRest, 'pixel');
  const k = rest.width / box.width;
  await s.click(center(R.name).x, center(R.name).y); await sleep(200);
  const focused = (await s.evaluate('document.activeElement && document.activeElement.id')) === 'name';
  ctx.check('native form: a trusted click on the drawn name field focuses it', focused, null, 'hit');
  if (focused) await s.typeText('Ada Lovelace', { intervalMs: 50 });
  // the textarea is not hit-testable at its layout box on Safari Technology Preview 254 (elementFromPoint answers the canvas; native, docs/SUPPORT-MATRIX.md): recorded
  ctx.numbers.nativeFormTextareaHit = await s.evaluate(`(() => { const e = document.elementFromPoint(${center(R.message).x}, ${center(R.message).y}); return e && (e.id || e.localName); })()`);
  await s.click(center(R.email).x, center(R.email).y); await sleep(150);
  if ((await s.evaluate('document.activeElement && document.activeElement.id')) === 'email') await s.typeText('ada@example.com', { intervalMs: 50 });
  const before = await s.evaluate('document.getElementById("consent").checked');
  await s.click(center(R.consent).x, center(R.consent).y); await sleep(700);
  const v = await s.evaluate('({ name: document.getElementById("name").value, email: document.getElementById("email").value, consent: document.getElementById("consent").checked })');
  ctx.numbers.nativeFormValues = v;
  ctx.check('native form: typed values reach the live fields exactly (no doubled insertion)', v.name === 'Ada Lovelace' && v.email === 'ada@example.com', v, 'typing');
  ctx.check('native form: a trusted click on the drawn checkbox toggles it', v.consent !== before, { before, after: v.consent }, 'hit');
  const after = await readCanvas(s, '#stage');
  const ch = regionChanged(rest, after, devRect(R.name, box, k, 2));
  ctx.numbers.nativeFormNameRegion = ch;
  ctx.check('native form: typing repaints the native canvas where the name field is drawn', ch > 8, { countOver16: ch }, 'typing');
  await noErrors(ctx, 'native form');
}

/** install() over the native implementation patches only through its ledger: uninstall restores every descriptor and the DOM (the mirrored layoutsubtree included). */
export async function nativeUninstall(ctx) {
  const { s } = ctx;
  await s.navigate(new URL(`/test/fixtures/identity/index.html?bundle=${encodeURIComponent(NATIVE_BUNDLE)}`, ctx.srv.url).href);
  await until(s, 'typeof HicLivePolyfill === "object" && document.readyState === "complete"');
  const IDX = IDENTITY_EXPR.replace("['Reflect', Reflect]", "['Reflect', window.Reflect]");
  const before = await s.evaluate(IDX, { timeoutMs: 60000 });
  const volatile = new Set(diffIdentity(before, await s.evaluate(IDX, { timeoutMs: 60000 })).map((d) => d.where));
  const real = (list) => list.filter((d) => !volatile.has(d.where));
  const m = await s.evaluate('window.__id.install()');
  await sleep(500);
  const during = await s.evaluate(IDX, { timeoutMs: 60000 });
  await s.evaluate('window.__id.uninstall()');
  if (ctx.control) await s.evaluate('HTMLCanvasElement.prototype.__xbLeak = 1');
  await sleep(300);
  const after = await s.evaluate(IDX, { timeoutMs: 60000 });
  const changed = real(diffIdentity(before, during)).length; const left = real(diffIdentity(before, after));
  ctx.numbers.nativeUninstall = { mode: m, changedByInstall: changed, leftAfterUninstall: left.length, first: left.slice(0, 3) };
  ctx.check('native uninstall: the bridge patches the platform, uninstall restores every descriptor and the DOM exactly', stepsAside(m) && (m === 'native' || changed > 3) && left.length === 0, ctx.numbers.nativeUninstall, 'identity');
}

/**
 * The published examples on the native implementation: every one installs without throwing, steps aside (mode native or native-bridged; the bridge bundle
 * is loaded through ?xbbridge=1), draws a non-blank canvas natively and logs no error.
 */
export async function nativeExamples(ctx) {
  const { s } = ctx;
  for (const ex of ['basic', 'form', 'scroll-and-resize', 'effect-plugin']) {
    await s.navigate(url(ctx, `/examples/${ex}/index.html`, { xbbridge: 1 }));
    await until(s, 'document.readyState === "complete"'); await sleep(1500);
    const m = await nativeMode(s);
    const img = await readCanvas(s, 'canvas[content="drawable"]').catch((e) => ({ error: String(e) }));
    const nonBlank = !img.error && pixelStats(img).nonBlank;
    ctx.numbers[`native_${ex}`] = { mode: m, nonBlank, nonDominant: img.error ? null : +pixelStats(img).nonDominantFraction.toFixed(4) };
    ctx.check(`native ${ex}: install steps aside without throwing (mode native or native-bridged)`, stepsAside(m), { mode: m }, 'surface');
    // scroll-and-resize: Safari Technology Preview 254 draws its tall app element on the first paint after the update that rendered it and blank on every later
    // draw until the element is repainted (measured on a page without the polyfill, docs/SUPPORT-MATRIX.md); recorded, not asserted, on that build only
    const knownNativeDefect = ex === 'scroll-and-resize' && /Technology Preview/.test(s.version) && /^27\./.test(s.caps.browserVersion ?? '');
    if (!knownNativeDefect) ctx.check(`native ${ex}: the canvas is drawn natively (non-blank)`, nonBlank, img.error ?? null, 'pixel');
    await noErrors(ctx, `native ${ex}`);
  }
}

/** Run instead of SCENARIOS on an engine whose native implementation is usable. */
export const NATIVE_SCENARIOS = { nativeSurface, nativeExplainer, nativeForm, nativeUninstall, nativeExamples };

export const SCENARIOS = { explainer, form, clickEffect, controls, interaction, inactive, resize, scroll, scrollCompose, unsupported, uninstall, decodeTiming, cssVar, images, formState, place };
/** classes each scenario's control must turn red; scrollCompose: on Safari (styled bars, a `share` check) the composed frames, the composed share and the cover check under an overlay (`cover`), with the system's classic bars also the knob against the twin (`bar-look`), on Firefox the composition classes only where the real run composed (DPR 1, overlay bars), else the refusal */
export const CONTROL_CLASSES = { explainer: ['pixel', 'hit', 'typing'], form: ['pixel', 'hit', 'typing'], clickEffect: ['hit', 'misplaced'], controls: ['control-look'], interaction: ['interaction-look'], inactive: ['inactive-look'], resize: ['pixel', 'blank', 'hit'], scroll: ['pixel', 'scroll'], scrollCompose: (row) => (row.checks.some((c) => c.cls === 'share') ? ['grid', 'share', 'cover', ...(row.checks.some((c) => c.cls === 'bar-look') ? ['bar-look'] : [])] : row.checks.some((c) => c.cls === 'grid') ? ['grid', 'refusal'] : ['refusal']), unsupported: ['report'], uninstall: ['identity'], decodeTiming: [], cssVar: ['css-var'], images: ['image'], formState: ['state', 'look'], place: ['place'], nativeSurface: [], nativeExplainer: ['pixel', 'typing'], nativeForm: ['pixel', 'hit', 'typing'], nativeUninstall: ['identity'], nativeExamples: ['pixel'] };
export { KEYS };
