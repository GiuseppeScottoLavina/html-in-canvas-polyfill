/**
 * Clip paths outside every drawable canvas, referred to from the live layer.
 * Module: live (src/live/*).
 *
 * Natively a clip path that lies outside every canvas with content=drawable is ignored by the elements of a canvas subtree (Chromium 50ef8bc2b8, Canary 162): it clips
 * neither the drawing nor the element in the page, so hit testing and SVGSVGElement.checkEnclosure() / checkIntersection() see it unclipped (WPT
 * privacy/svg/svg-clip-path-outside-subtree-ignored). The snapshot leaves such a clip path out (snapshot/capture/svg-refs.js); here the live element that refers to it
 * carries MARK.NO_CLIP_ATTR, which the layer style turns into `clip-path: none`. Only references written on the element (the `clip-path` attribute, its style attribute)
 * are seen: a stylesheet rule's `clip-path: url(#id)` is not. Run again whenever the tree below the layer changes, which is also when a resource enters or leaves it.
 */

import { MARK } from '../contracts/events.js';
import { inDrawableCanvas } from '../util/canvas-scope.js';

/** a reference by fragment in a clip-path attribute or a style attribute's clip-path */
const CLIP_REF = /clip-path\s*:\s*url\(\s*(["']?)#((?<=["']#)[^"')\s]+|[^"'()\s]+)\1\s*\)|^\s*url\(\s*(["']?)#((?<=["']#)[^"')\s]+|[^"'()\s]+)\3\s*\)/;
const CANDIDATES = '[clip-path*="#"], [style*="clip-path"]';

/** @param {Element} el @returns {string|null} the id the element's own clip-path refers to */
function clipRef(el) {
  const attr = el.getAttribute('clip-path');
  const m = (attr && CLIP_REF.exec(attr)) || CLIP_REF.exec(el.getAttribute('style') ?? '');
  return m ? m[2] ?? m[4] ?? null : null;
}

/**
 * Mark the elements of the layer whose clip path lies outside every drawable canvas, and unmark the others. Returns the marked set, to be passed back next time.
 * @param {HTMLElement} layerEl @param {Set<Element>} marked @param {boolean} [clear]  unmark every element (the layer unmounts) @returns {Set<Element>}
 */
export function syncOutsideClips(layerEl, marked, clear = false) {
  /** @type {Set<Element>} */
  const next = new Set();
  for (const el of clear ? [] : Array.from(layerEl.querySelectorAll(CANDIDATES))) {
    const id = clipRef(el);
    if (!id) continue;
    const scope = /** @type {Document|ShadowRoot} */ (el.getRootNode());
    const target = typeof scope.getElementById === 'function' ? scope.getElementById(id) : null;
    if (!target || target.localName !== 'clipPath' || inDrawableCanvas(target)) continue;
    next.add(el);
    if (!el.hasAttribute(MARK.NO_CLIP_ATTR)) el.setAttribute(MARK.NO_CLIP_ATTR, '');
  }
  for (const el of marked) if (!next.has(el)) el.removeAttribute(MARK.NO_CLIP_ATTR);
  return next;
}
