// G-page-turn: a page that goes into a canvas with an effect host for a page change and comes back as plain HTML, with a live stage (another host) inside it, as an app
// built on the effects turns its pages. WebGPU, headed. Fixture: test/gates/fixtures/regress/page-host.html.
//   first    `livefirst`: the page moved into the canvas stays on screen and under the pointer in every frame until the canvas draws it, and is hidden in the task
//            of that first picture (no empty frame, no double picture); the same at the second use
//   quiet    while the page is in the canvas nothing that the page does not show builds it again: 20 frames of changes inside a paused inner host, and a class on
//            <html> whose only rule sets view-transition-name (what a page gives itself around a view transition)
//   resume   the inner host resumed: the picture of the page follows, with the last change made during the pause (its colour in the canvas)
//   reuse    the page leaves, changes its colour, its height and the place of its button, and comes back into the same canvas with the same host: the same layer, the
//            new colour in the canvas and, in the frames before (its decode is held for 150 ms), no older picture, and a trusted click reaches the button where it is drawn now.
//            No rule is inserted or deleted for the trip: in WebKit each one restyles the whole document
//   input    a plugin that displaces the page, then another trip: until the first picture of the new visit the host maps nothing, so that a press reaches what `livefirst` shows
// Positive control: no `livefirst`, the inner host not paused, a class whose rule paints, the page not changed, and no second trip: every class goes red.
import { runGate, H } from './lib/gate.mjs';
import { openRegress } from './lib/regress.mjs';
import { compositorShot } from './lib/pixel.mjs';

const near = (a, b, d = 4) => a.every((v, k) => Math.abs(v - b[k]) <= d);

runGate('G-page-turn', async (ctx) => {
  const page = await ctx.page();
  const errors0 = page.errors().length;
  await openRegress({ ...ctx, bundle: ctx.effectsBundle }, page, 'page-host.html', ctx.control ? { control: 1 } : {});
  await page.evaluate('window.__start()');
  await H.sleep(400);
  const pixel = async (x, y) => { const { img } = await compositorShot(page, '#stage > canvas'); const k = img.width / 400, i = (Math.round(y * k) * img.width + Math.round(x * k)) * 4; return [img.data[i], img.data[i + 1], img.data[i + 2]]; };

  const first = await page.evaluate('window.__in()');
  const shown = (r) => r.drawn && r.before.length === 1 && r.before[0] === '1' && r.atDraw === '0';
  ctx.check('first: the page stays on screen in every frame until the canvas draws it, and is hidden in the task that does', shown(first), first, 'first');
  ctx.check('first: and under the pointer', first.hit === 'go', first, 'first');
  await H.sleep(700);
  const rest = await pixel(390, 290);
  ctx.check('first: the canvas shows the page', near(rest, [243, 243, 248]), { rest }, 'surface');

  const swap = await page.evaluate('window.__quiet("swap")');
  ctx.check('quiet: a class whose only rule sets view-transition-name builds nothing', swap.after === swap.before, swap, 'quiet');
  const inner = await page.evaluate('window.__quiet("inner")');
  ctx.check('quiet: 20 frames of changes inside a paused inner host build nothing', inner.after === inner.before, inner, 'quiet');
  const resumed = await page.evaluate('window.__resumeInner()');
  const innerPx = await pixel(150, 85);
  ctx.check('resume: the page is built again, with the inner canvas as it is now', resumed > inner.after && near(innerPx, [20, 60, 220], 12), { resumed, inner, innerPx }, 'resume');

  const rules0 = await page.evaluate('window.__ruleWrites');
  await page.evaluate('window.__out()');
  await H.sleep(300);
  if (!ctx.control) await page.evaluate('window.__change()');
  await page.evaluate('window.__slowDecode()');
  const again = await page.evaluate('window.__in()');
  ctx.check('reuse: the same layer, and the page on screen until its first picture', again.layer === first.layer && shown(again), { first, again }, 'first');
  ctx.check('reuse: a frame of the host before that picture shows nothing, not the picture of the last visit', again.early.length > 0 && !again.early.some((v) => near(v, [243, 243, 248])), again, 'reuse');
  const rules = (await page.evaluate('window.__ruleWrites')) - rules0;
  ctx.check('reuse: no rule is inserted into or deleted from a style sheet (control: the first use inserted some)', rules === 0 && rules0 > 0, { rules, rules0 }, 'reuse');
  const colour = await pixel(390, 250);
  ctx.check('reuse: the first picture is the page as it is now', near(colour, [20, 160, 90]), { colour }, 'reuse');
  // the host fits the page (now 400 x 260) to the canvas (400 x 300): the button is drawn lower than it is laid out
  const at = await page.evaluate('(() => { const r = document.querySelector("#stage > canvas").getBoundingClientRect(); return { x: r.x + 250, y: r.y + 160 * 300 / 260 }; })()');
  const under = await page.evaluate(`(() => { const e = document.elementFromPoint(${at.x}, ${at.y}), r = document.getElementById('go').getBoundingClientRect(); return { top: e?.id || e?.localName, button: [r.x, r.y, r.width, r.height] }; })()`);
  await page.mouseMove(at.x, at.y);
  for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
  await H.sleep(200);
  const clicks = await page.evaluate('window.__clicks');
  ctx.check('reuse: a trusted click reaches the button where it is drawn now', clicks === 1, { clicks, at, under }, 'reuse');

  const shifted = await page.evaluate('window.__shift()');
  const away = await page.evaluate('window.__away()');
  ctx.check('input: a kept host maps no point with the picture of the last visit', shifted === 150 && away === 50, { shifted, away }, 'input');

  const errs = [...page.errors({ includeWarnings: false }).slice(errors0), ...(await page.evaluate('window.__errors'))];
  ctx.check('no page error', errs.length === 0, errs.slice(0, 3), 'surface');
  return { numbers: { first, swap, inner, innerPx, again, colour } };
}, { controlClasses: ['first', 'quiet', 'reuse', 'input'] });
