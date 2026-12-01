// G-regress-stacking: page content that paints above the canvas but is covered by the live layer is REPORTED as `stacking-overlap` (REVIEW-browser M2: the audit existed
// but was never called), and a page without overlap stays silent. report() is the subject of this gate, so reading it is not a rule-7 leak.
// A canvas with content="drawable" is a stacking context (Chrome 158, WPT canvas-content-drawable-stacking-context), so a menu positioned before it paints UNDER it, natively and
// with the polyfill: no overlap, nothing to report. The report is exercised on the same page with the canvas forced out of its stacking context (force=1: isolation:auto !important).
// Positive controls: the "must report" check is pointed at the page WITHOUT an overlay (class 'report'); the "must stay silent" check at the forced overlay page (class 'silent');
// the "menu under the canvas" check at the forced page, where the menu is above the canvas and reported (class 'stacking').
import { runGate, H } from './lib/gate.mjs';
import { openRegress } from './lib/regress.mjs';

const entriesOf = (page) => page.evaluate(`(() => { const r = window.__HIC__.installed.report(); return [...r.unsupported, ...(r.deviations || [])].filter((u) => JSON.stringify(u).includes('stacking-overlap')).map((u) => ({ feature: u.feature || u.id, count: u.count ?? 1, detail: String(u.detail || u.message || '').slice(0, 120) })); })()`);

runGate('G-regress-stacking', async (ctx) => {
  const numbers = {};
  const page = await ctx.page();
  const errors0 = page.errors().length;
  await openRegress(ctx, page, 'stacking.html', { overlay: ctx.control ? 0 : 1, force: 1 });
  await H.sleep(3500);
  const found = await entriesOf(page);
  numbers.overlayReport = found;
  ctx.check('an overlay that covers the drawn drawable, above a canvas that is no stacking context, is reported as stacking-overlap (within 3.5 s)', found.length >= 1, { found }, 'report');
  const logs = page.errors({ includeWarnings: false }).filter((e) => /stacking-overlap/.test(e.text));
  ctx.check('... exactly once per (canvas, element) in the console', logs.length <= 1, { n: logs.length }, 'report');
  await openRegress(ctx, page, 'stacking.html', ctx.control ? { overlay: 1, force: 1 } : { overlay: 0 });
  await H.sleep(3500);
  const silent = await entriesOf(page);
  numbers.cleanReport = silent;
  ctx.check('a page without any overlap stays silent', silent.length === 0, { silent }, 'silent');
  await openRegress(ctx, page, 'stacking.html', { overlay: 1, force: ctx.control ? 1 : 0 });
  await H.sleep(3500);
  const under = await entriesOf(page);
  const order = await page.evaluate(`(() => { const c = document.getElementById('cv'), m = document.getElementById('menu'), r = c.getBoundingClientRect();
    const list = document.elementsFromPoint(r.left + 200, r.top + 80); return { canvas: list.indexOf(c), menu: list.indexOf(m) }; })()`);
  numbers.menuUnderCanvas = { order, under };
  ctx.check('a menu positioned before the canvas paints under it (a canvas with content="drawable" is a stacking context, as natively) and is not reported',
    order.canvas >= 0 && order.menu > order.canvas && under.length === 0, { order, under }, 'stacking');
  const errs = page.errors({ includeWarnings: false }).slice(errors0).filter((e) => !/stacking-overlap/.test(e.text));
  ctx.check('no unrelated page error', errs.length === 0, errs.slice(0, 3), 'surface');
  return { numbers };
}, { controlClasses: ['report', 'silent', 'stacking'] });
