// A build in flight is thrown away (SnapshotStats.dropped) only for a change that can alter what the drawable shows. Reported on DomLoom's demo (Chrome without its own
// HTML-in-Canvas, 4 stages): 4-5 first builds dropped at startup, each first picture later. Three of them were the polyfill's own doing: the CSS collector parses
// `var()` shorthands with a scratch sheet, whose replaceSync the stylesheet observer took for a change of the page's CSS. The others came from `data-renderer` written
// on the parent of each canvas (loading -> webgpu), which DomLoom's rules test: those are real restyles (range thumbs and gauge bars hidden), drawn again as natively.
// Each test changes the page while the first build of the canvas is in flight: the change is made where the polyfill hands the built tile to an image to decode.
import { test, assert } from '/test/unit/lib/t.js';
import { inst, sleep } from '../api-core/_real.mjs';

const RED = '255,0,0';
const BLUE = '0,0,255';

/**
 * A canvas in `div.stage[data-renderer=loading]`, a `span#status` beside the stage (outside the canvas and above none of it), page CSS `css`; `change` runs once, inside
 * the first `img.src = 'data:…'` of the polyfill (the first tile, built and not decoded yet).
 * @param {any} t @param {string} css @param {((scene: {stage: HTMLElement, status: HTMLElement}) => void)|null} change
 */
async function startup(t, css, change) {
  const i = inst(t);
  const style = document.createElement('style');
  style.textContent = `#d{background:rgb(255,0,0)}${css}`;
  document.head.append(style);
  const status = document.createElement('span');
  status.id = 'status';
  status.className = 'status';
  const stage = document.createElement('div');
  stage.className = 'stage';
  stage.setAttribute('data-renderer', 'loading');
  stage.innerHTML = '<canvas content="drawable" width="200" height="100" style="display:block;width:200px;height:100px"><div id="d" drawable style="width:200px;height:100px"></div></canvas>';
  const src = /** @type {PropertyDescriptor} */ (Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src'));
  let inFlight = false;
  Object.defineProperty(HTMLImageElement.prototype, 'src', {
    ...src,
    set(/** @type {string} */ v) {
      if (!inFlight && typeof v === 'string' && v.startsWith('data:')) { inFlight = true; change?.({ stage, status }); }
      /** @type {any} */ (src.set).call(this, v);
    },
  });
  t.cleanup(() => { Object.defineProperty(HTMLImageElement.prototype, 'src', src); style.remove(); status.remove(); stage.remove(); });
  document.body.append(status, stage);
  const c = /** @type {HTMLCanvasElement} */ (stage.querySelector('canvas'));
  const d = /** @type {Element} */ (stage.querySelector('#d'));
  /** @type {string[]} the colour each paint drew */
  const painted = [];
  c.onpaint = () => {
    const ctx = /** @type {any} */ (c.getContext('2d'));
    ctx.clearRect(0, 0, 200, 100);
    ctx.drawElementImage(d, 0, 0);
    painted.push(Array.from(/** @type {Uint8ClampedArray} */ (ctx.getImageData(100, 50, 1, 1).data.slice(0, 3))).join());
  };
  c.requestPaint();
  await i.whenPainted(c);
  await sleep(600);
  assert.ok(inFlight, 'the change was made while the first build was in flight');
  const s = /** @type {any} */ (i.report().canvases[0].stats.snapshot);
  return { painted, dropped: s.dropped, drops: s.drops ?? [], commits: s.commits };
}

test('the polyfill\'s own scratch sheet (a var() shorthand that the CSSOM cannot serialise) drops no build', async (t) => {
  const r = await startup(t, '#d{border:solid var(--c,rgb(0,0,0));border-width:0 1px}', null);
  assert.equal(r.dropped, 0, `drops: ${JSON.stringify(r.drops)}`);
  assert.equal(r.commits, 1);
});

test('an attribute changed outside the canvas and above none of it, tested by no rule that applies to the drawable, drops no build', async (t) => {
  const r = await startup(t, '.status[data-state=webgpu]::before{content:"on"}', ({ status }) => status.setAttribute('data-state', 'webgpu'));
  assert.equal(r.dropped, 0, `drops: ${JSON.stringify(r.drops)}`);
  assert.deepEqual(r.painted, [RED]);
});

test('an attribute of the canvas\'s parent that a selector tests, changed to a value whose tests give the same result, drops no build', async (t) => {
  // [data-renderer=webgpu] is false for `loading` and for `dom`; [data-renderer] is true for both
  const css = '.stage[data-renderer=webgpu] #d{background:rgb(0,0,255)}.stage[data-renderer] #d{color:rgb(1,2,3)}';
  const r = await startup(t, css, ({ stage }) => stage.setAttribute('data-renderer', 'dom'));
  assert.equal(r.dropped, 0, `drops: ${JSON.stringify(r.drops)}`);
  assert.deepEqual(r.painted, [RED]);
});

test('an attribute of the canvas\'s parent that turns a selector of the drawable drops the build in flight: the first picture shows the new style, never the old one', async (t) => {
  const r = await startup(t, '.stage[data-renderer=webgpu] #d{background:rgb(0,0,255)}', ({ stage }) => stage.setAttribute('data-renderer', 'webgpu'));
  assert.equal(r.dropped, 1);
  assert.deepEqual(r.painted, [BLUE], 'every paint shows the restyled drawable');
  assert.deepEqual(r.drops.map((/** @type {any} */ d) => [d.reason, d.cause, d.via, d.target, d.attribute]), [['superseded', 'mutation', 'ancestor', 'div.stage', 'data-renderer']], 'the drop log names the change');
});

test('a class toggled on the canvas\'s parent: dropped only when a selector names that class above the subject', async (t) => {
  const r = await startup(t, '.stage.live #d{background:rgb(0,0,255)}', ({ stage }) => stage.classList.add('idle'));
  assert.equal(r.dropped, 0, `an unnamed class: ${JSON.stringify(r.drops)}`);
  assert.deepEqual(r.painted, [RED]);
});
