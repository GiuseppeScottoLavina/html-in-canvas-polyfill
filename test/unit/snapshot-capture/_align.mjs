// Shared by the browser tests of webkit-baseline.js and webkit-boxes.js: a plain copy of some HTML put on the page's grid, as at the end of a WebKit capture.
import { fixture } from '/test/unit/lib/t.js';
import { alignPicture } from '/src/snapshot/capture/webkit-baseline.js';
import { parseRules, skipParens, splitSelectorList } from '/src/snapshot/capture/css-rewrite.js';
import { splitCompounds } from '/src/snapshot/capture/css-shake.js';
import { measuringContext } from '/src/snapshot/capture/caret-overlay.js';
import { currentEngine } from '/src/util/engine.js';

// the other engines keep the proportion of a text's ascent and descent in the font's box, not in the em box as WebKit does
if (currentEngine().engine !== 'webkit') {
  const metrics = /** @type {CanvasRenderingContext2D} */ (measuringContext(document));
  const measure = metrics.measureText.bind(metrics);
  metrics.measureText = (text) => { const m = measure(text); return /** @type {any} */ ({ emHeightAscent: Math.round(m.fontBoundingBoxAscent), emHeightDescent: Math.round(m.fontBoundingBoxDescent) }); };
}

/**
 * Align a plain copy of `html`, in a drawable 300 px wide, for a window that says DPR 2.
 * @param {string} html @param {{css?: string, at?: number, raster?: number, style?: string, stretch?: string, held?: string}} [o]  `at`: px above the content; `style`: more of the drawable; `stretch`: the transform its canvas gives it; `held`: the scroller the compositor paints
 */
export function align(html, o = {}) {
  const win = /** @type {any} */ ({ document, devicePixelRatio: 2, getComputedStyle: (/** @type {Element} */ e, /** @type {string} */ p) => getComputedStyle(e, p) });
  const host = fixture(`<style>${o.css ?? ''}</style><div id="dr" style="position:relative;font:16px/20px Arial;width:300px;padding-top:${o.at ?? 0}px;${o.style ?? ''}">${html}</div>`);
  const drawable = /** @type {HTMLElement} */ (host.querySelector('#dr'));
  const { width, height } = drawable.getBoundingClientRect();
  drawable.style.transform = o.stretch ?? '';
  const doc = document.implementation.createHTMLDocument('');
  const root = doc.body.appendChild(doc.importNode(drawable, true));
  const copies = [root, ...root.querySelectorAll('*')];
  const boxes = [drawable, ...drawable.querySelectorAll('*')].map((src, i) => ({ src, clone: copies[i], cs: getComputedStyle(src), shift: 0, shiftX: 0 })).filter((b) => !b.src.parentElement?.closest('svg'));
  /** @type {any[]} */
  const runs = [];
  const live = document.createTreeWalker(drawable, NodeFilter.SHOW_TEXT), copy = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = live.nextNode(), c = copy.nextNode(); n && c; n = live.nextNode(), c = copy.nextNode()) {
    if (/\S/.test(/** @type {Text} */ (n).data)) runs.push({ node: n, src: n.parentElement, cs: getComputedStyle(/** @type {Element} */ (n.parentElement)), text: c, shift: 0 });
  }
  const before = root.outerHTML;
  const css = alignPicture({ runs, boxes, held: o.held ? drawable.querySelector(o.held) : null, left: 0, drawable, width, height, top: 0, raster: o.raster ?? 2, doc, win, css: o.css ?? '', read: { parseRules, skipParens, splitCompounds, splitSelectorList } });
  return { root, drawable, css, same: root.outerHTML === before && !css, $: (/** @type {string} */ s) => /** @type {HTMLElement} */ (root.querySelector(s)), live: (/** @type {string} */ s) => /** @type {HTMLElement} */ (drawable.querySelector(s)) };
}
