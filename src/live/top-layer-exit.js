/**
 * A direct child of the canvas that leaves the top layer through a transition of `overlay` (a popover or dialog closed with `transition: overlay 0.3s allow-discrete`).
 * Module: live (src/live/*).
 *
 * The layer style forces position:static on the canvas's direct children, except on those in the top layer (layer-style.js; natively Chromium "Do not force static
 * position on top-layer canvas children"). It knows them by :modal, :popover-open and :fullscreen, which stop matching as soon as the element is closed; but while
 * `overlay` transitions the element stays in the top layer, and natively keeps its own position (WPT top-layer-direct-child, "Popover exit transition"). From the
 * `beforetoggle` that closes such a child until its computed `overlay` is no longer `auto`, it carries MARK.TOP_LAYER_ATTR, which the layer style also exempts.
 */

import { MARK } from '../contracts/events.js';
import { nativeDom } from './drawables.js';

/** @param {string} list @returns {string[]} */
const split = (list) => (list ?? '').split(',').map((s) => s.trim());

/** @param {string} t a CSS time @returns {number} milliseconds */
const ms = (t) => (t.endsWith('ms') ? parseFloat(t) : parseFloat(t) * 1000) || 0;

/**
 * True when closing the element now starts a transition of `overlay`: a transition listed for `overlay` or `all`, with `allow-discrete` (a discrete property does not
 * transition otherwise) and a duration or delay above zero. An engine without `overlay` or `transition-behavior` has none.
 * @param {CSSStyleDeclaration} cs @returns {boolean}
 */
export function transitionsOverlay(cs) {
  if (cs.getPropertyValue('overlay') === '' || cs.getPropertyValue('transition-behavior') === '') return false;
  const props = split(cs.transitionProperty);
  const durations = split(cs.transitionDuration);
  const delays = split(cs.transitionDelay);
  const behaviors = split(cs.getPropertyValue('transition-behavior'));
  for (let i = props.length - 1; i >= 0; i--) {
    if (props[i] !== 'overlay' && props[i] !== 'all') continue;
    // the last entry for a property wins; the other lists repeat to the length of transition-property
    const pick = (/** @type {string[]} */ l) => l[i % l.length];
    return pick(behaviors) === 'allow-discrete' && ms(pick(durations)) + ms(pick(delays)) > 0;
  }
  return false;
}

/**
 * Listen on the layer for the `beforetoggle` of its direct children. Returns the teardown, which also takes the attribute off.
 * @param {Window & typeof globalThis} win @param {HTMLElement} layerEl @returns {() => void}
 */
export function watchTopLayerExits(win, layerEl) {
  // the tree facade answers parentElement with the canvas for a child of the layer
  const nat = nativeDom();
  const inLayer = (/** @type {Element} */ el) => nat.parentNode.call(el) === layerEl;
  /** @type {Set<Element>} */
  const leaving = new Set();
  let frame = 0;
  const poll = () => {
    frame = 0;
    for (const el of leaving) {
      // still in the top layer while `overlay` is `auto` (or open again: then the pseudo-classes exempt it)
      if (inLayer(el) && win.getComputedStyle(el).getPropertyValue('overlay') === 'auto') continue;
      el.removeAttribute(MARK.TOP_LAYER_ATTR);
      leaving.delete(el);
    }
    if (leaving.size) frame = win.requestAnimationFrame(poll);
  };
  /** @param {Event} e */
  const onBeforeToggle = (e) => {
    const el = /** @type {Element} */ (e.target);
    if (!inLayer(el) || /** @type {any} */ (e).newState !== 'closed') return;
    if (!transitionsOverlay(win.getComputedStyle(el))) return;
    el.setAttribute(MARK.TOP_LAYER_ATTR, '');
    leaving.add(el);
    if (!frame) frame = win.requestAnimationFrame(poll);
  };
  layerEl.addEventListener('beforetoggle', onBeforeToggle, true);
  return () => {
    layerEl.removeEventListener('beforetoggle', onBeforeToggle, true);
    if (frame) win.cancelAnimationFrame(frame);
    frame = 0;
    for (const el of leaving) el.removeAttribute(MARK.TOP_LAYER_ATTR);
    leaving.clear();
  };
}
