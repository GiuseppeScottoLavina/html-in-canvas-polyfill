/**
 * The live layers of the canvases that are on hold (Scheduler.hold: a paused effect host). A canvas nested in a drawable of another canvas shows in the outer
 * snapshot as its bitmap, never as its live content, and on hold that bitmap does not change: nothing that happens inside its layer (a mutation, focus, hover,
 * typing, a scroll, an animation) can change the outer picture. Every observer maps its target to a drawable through LiveLayer.nearestDrawable, which asks here.
 * Module: util (leaf).
 */

/** @type {Set<Element>} */
const held = new Set();

/** @param {Element} layerEl @param {boolean} on */
export function setLayerHeld(layerEl, on) {
  if (on) held.add(layerEl); else held.delete(layerEl);
}

/**
 * Does `node` lie in the layer of a canvas on hold that is itself inside `layerEl`? The layer asked about does not count: a canvas on hold keeps track of its own changes.
 * @param {Node|null} node @param {Element} layerEl @returns {boolean}
 */
export function inHeldLayer(node, layerEl) {
  if (!held.size) return false;
  const parentOf = /** @type {(this: Node) => Node|null} */ (/** @type {PropertyDescriptor} */ (Object.getOwnPropertyDescriptor(Node.prototype, 'parentNode')).get);
  for (let cur = node; cur && cur !== layerEl;) {
    if (held.has(/** @type {Element} */ (cur))) return true;
    // the platform getter: the tree facade reports the canvas as the parent of a relocated child
    cur = parentOf.call(cur) ?? /** @type {ShadowRoot} */ (cur).host ?? null;
  }
  return false;
}

/**
 * Does `list` match `drawable`, or an element inside it that no layer on hold contains? null when no layer inside it is on hold (the caller then asks its own, cached, question).
 * @param {Element} drawable @param {Element} layerEl  the layer that holds it @param {string} list  a selector list, '' matches nothing @returns {boolean|null}
 */
export function matchesOutsideHeld(drawable, layerEl, list) {
  if (![...held].some((l) => l !== layerEl && drawable.contains(l))) return null;
  return !!list && (drawable.matches(list) || [...drawable.querySelectorAll(list)].some((el) => !inHeldLayer(el, layerEl)));
}
