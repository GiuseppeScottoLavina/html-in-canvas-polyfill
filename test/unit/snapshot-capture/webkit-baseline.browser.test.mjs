// The text of a WebKit picture on the page's baselines (src/snapshot/capture/webkit-baseline.js). What is moved, and how, is decided from the layout alone, so those tests run in
// every engine with a window that says DPR 2; the last test reads the picture's pixels, on WebKit at a real DPR above 1 (skipped elsewhere).
import { test, assert } from '/test/unit/lib/t.js';
import { baselineError } from '/src/snapshot/capture/webkit-baseline.js';
import { onLayoutGrid } from '/src/snapshot/capture/webkit-grid.js';
import { currentEngine } from '/src/util/engine.js';
import { inst, sleep } from '../api-core/_real.mjs';
import { align as alignCopy } from './_align.mjs';

/** Align a plain copy of `html` and say what became of its text. @param {string} html @param {{css?: string, at?: number}} [o]  `at`: px above the content */
function align(html, o) {
  const r = alignCopy(html, o);
  return { ...r, used: r.css.includes('hic-t'), baseOf: (/** @type {string} */ s) => baseline(r.live(s), r.drawable) };
}

/** The laid-out baseline of the first line of `el`, from a box that sits on it. @param {HTMLElement} el @param {Element} from */
function baseline(el, from) {
  const mark = document.createElement('i');
  mark.style.cssText = 'display:inline-block;width:0;height:0';
  el.prepend(mark);
  const y = mark.getBoundingClientRect().bottom - from.getBoundingClientRect().top;
  mark.remove();
  return onLayoutGrid(y);
}

/** the px above the content that put the first baseline of `html` where the picture and the page differ, by `error` */
function placeAt(/** @type {string} */ html, /** @type {string} */ sel, error = -0.5) {
  for (let at = 0; at < 1; at += 0.125) if (baselineError(align(html, { at }).baseOf(sel), 2) === error) return at;
  throw new Error('no place for it');
}
const lift = (/** @type {HTMLElement} */ el) => el.style.translate;

test('a block that paints nothing is moved itself, by what its baseline is off, and only then', () => {
  const html = '<p style="margin:0">Dry <b>mix</b></p>';
  for (const [error, want] of /** @type {[number, string]} */ ([[-0.5, '0px 0.5px'], [0.5, '0px -0.5px']])) {
    const r = align(html, { at: placeAt(html, 'p', error) });
    assert.equal(lift(r.$('p')), want);
    assert.equal(r.used, false, 'no element added');
  }
  const at = placeAt(html, 'p', 0);
  assert.equal(align(html, { at }).root.innerHTML, html, `on the same grid already: untouched (${at})`);
});

test('a box that paints itself keeps its place: its text alone is moved', () => {
  // (a background from a file: the layer of webkit-boxes.js does not paint it)
  const html = '<div style="background:url(data:,);padding:4.25px 0 0">5 kg</div>';
  const at = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875].find((a) => { const r = align(html, { at: a }); return baselineError(r.baseOf('div'), 2) !== 0 && baselineError(a, 2) !== baselineError(r.baseOf('div'), 2); });
  assert.ok(at !== undefined);
  const r = align(html, { at });
  assert.equal(lift(r.$('div')), '');
  assert.equal(r.$('div > hic-t').textContent, '5 kg');
  assert.ok(lift(r.$('hic-t')));
  assert.equal(r.used, true);
});

test('the bare text of a flex container is moved beside its icon; its lines stay in one item', () => {
  const html = '<div class="btn" style="display:flex;background:rgb(1,2,3)"><span><svg width="10" height="10"></svg></span>Add line</div>';
  const at = placeAt('<p style="margin:0">Add line</p>', 'p');
  const r = align(html, { at });
  assert.equal(r.$('.btn').children.length, 2);
  assert.equal(lift(r.$('.btn > hic-t')), '0px 0.5px');
  const wrapped = '<div class="btn" style="display:flex;line-height:20.5px;width:60px"><span>x</span>Add line two</div>';
  const w = align(wrapped, { at });
  assert.equal(w.$('.btn').children.length, 2, 'one item');
  assert.ok(w.$('.btn > hic-t > hic-t'), 'a line each');
});

test('lines of one text that differ are moved one by one, and none of the text is lost', () => {
  const text = 'A text that goes on for some lines in a narrow column of the page';
  const r = align(`<p style="margin:0;width:120px;line-height:20.5px">${text}</p>`);
  const lines = [...r.root.querySelectorAll('hic-t > hic-t')];
  assert.ok(lines.length > 2, `${lines.length} lines`);
  assert.equal(lines.map((l) => l.textContent).join(''), text);
  assert.ok(new Set(lines.map((l) => lift(/** @type {HTMLElement} */ (l)))).size > 1);
});

test('no element is added where a selector that counts siblings would see it', () => {
  const html = '<div class="btn" style="display:flex"><span>i</span>Add line</div>';
  const at = placeAt('<p style="margin:0">Add line</p>', 'p');
  const added = (/** @type {string} */ css) => !!align(html, { at, css }).$('.btn > hic-t');
  assert.ok(added(''));
  assert.ok(!added('.btn span:last-child{color:rgb(1,1,1)}'));
  assert.ok(added('.other span:last-child{color:rgb(1,1,1)}'), 'another place');
  assert.ok(added('.btn .x + span{color:rgb(1,1,1)}'), 'nothing it could come between');
});

test('left as they are: under a transform, under a positioned box, an inline box of another kind beside the text', () => {
  const p = '<p style="margin:0">Dry mix</p>';
  const at = placeAt(p, 'p');
  assert.ok(!align(p, { at }).same, 'control');
  assert.ok(align(`<div style="transform:translateY(0.3px)">${p}</div>`, { at }).same);
  assert.ok(!align(`<div style="transform:translateY(0)">${p}</div>`, { at }).same, 'a transform that does nothing');
  assert.ok(align(`<div class="head" style="position:absolute;top:0;left:0;width:50px;height:50px"></div>${p}`, { at }).same);
  assert.ok(!align(`${p}<div class="head" style="position:absolute;top:0;left:0;width:50px;height:50px"></div>`, { at }).same, 'one that follows covers it anyway');
  const mixed = align('<p style="margin:0">Dry <img width="4" height="4"> mix</p>', { at });
  assert.ok(!mixed.used && !lift(mixed.$('p')), 'the image is moved by itself, the text is not');
});

const onWebKit = currentEngine().engine === 'webkit' && devicePixelRatio !== 1 ? test : test.skip;
/**
 * Lines of text at every fraction of a px, drawn at `grid` px per css px; each line with its baseline and the picture's rows around it.
 * @param {any} t @param {number} grid
 */
async function drawnLines(t, grid) {
  inst(t);
  const styles = ['font-size:28px;line-height:33.6px', 'font-size:15px;line-height:22.5px', 'font-size:13px;line-height:19.3px', 'font-size:12px;line-height:16.2px;background:rgb(0,0,0)', 'font-size:14px;line-height:21.7px;display:flex'];
  const rows = [...styles, ...styles, ...styles];
  const host = document.createElement('div');
  host.innerHTML = `<canvas content="drawable" width="${100 * grid}" height="${400 * grid}" style="width:100px;height:400px;display:block"><div drawable style="width:100px;height:400px;background:rgb(0,0,0);color:rgb(255,255,255);font-family:Arial">${rows.map((s) => `<div class="l" style="${s}">HHH</div>`).join('')}</div></canvas>`;
  document.body.append(host);
  t.cleanup(() => host.remove());
  const c = /** @type {any} */ (host.querySelector('canvas'));
  const el = /** @type {HTMLElement} */ (host.querySelector('[drawable]'));
  const ctx = c.getContext('2d', { willReadFrequently: true });
  c.onpaint = () => { ctx.reset(); ctx.drawElementImage(el, 0, 0); };
  c.requestPaint();
  await sleep(400);
  return Array.from(/** @type {NodeListOf<HTMLElement>} */ (el.querySelectorAll('.l')), (line) => {
    const flex = getComputedStyle(line).display === 'flex';
    if (flex) line.style.display = 'block';
    const base = baseline(line, el);
    if (flex) line.style.display = 'flex';
    /** the brightest px of a row of the picture */
    const row = (/** @type {number} */ y) => ctx.getImageData(0, y, 40 * grid / 2, 1).data.reduce((/** @type {number} */ m, /** @type {number} */ v, /** @type {number} */ i) => (i % 4 ? m : Math.max(m, v)), 0);
    return { name: `${line.getAttribute('style')} at ${base}`, base, row, error: baselineError(base, devicePixelRatio) };
  });
}

// the letters H end on the baseline: the last white row is the one above it
onWebKit('WebKit above DPR 1: every line of the picture is on the baseline of the page', async (/** @type {any} */ t) => {
  const D = devicePixelRatio;
  const lines = await drawnLines(t, D);
  for (const { name, base, row } of lines) {
    const y = Math.floor(base * D + 0.5);
    assert.ok(row(y - 1) > 200 && row(y) < 40, `${name}: ${row(y - 1)} above the baseline, ${row(y)} under it`);
  }
  assert.ok(lines.filter((l) => l.error).length > 3);
});

onWebKit('WebKit above DPR 1, a picture of 1 px per css px: a baseline between two of its px is painted there, not on the nearest', async (/** @type {any} */ t) => {
  const lines = await drawnLines(t, 1);
  for (const { name, base, row, error } of lines) {
    // the row the baseline crosses is half covered; a line with its baseline between two rows covers all of one and none of the next
    const y = Math.floor(base + 0.5) - (error > 0 ? 1 : 0);
    assert.ok(row(y - 1) > 200 && row(y + 1) < 40 && (error ? row(y) > 80 && row(y) < 180 : row(y) < 40), `${name}: ${row(y - 1)}, ${row(y)}, ${row(y + 1)}`);
  }
  assert.ok(lines.filter((l) => l.error).length > 3);
});
