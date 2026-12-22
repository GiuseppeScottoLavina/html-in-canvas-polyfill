/**
 * The stylesheets the polyfill creates: the layer, geometry and selector-mirror sheets that it adopts, and the scratch sheets that it parses CSS text with
 * (capture/css-collector.js, capture/svg-refs.js). The stylesheet observer (schedule/observers/stylesheet-observer.js) wraps replaceSync and the other CSSOM writes of
 * the page: a write to one of these sheets is the polyfill's own and never invalidates a snapshot. A scratch sheet that was not registered here counted as a change of
 * the page's CSS: every build in flight was thrown away (DomLoom's demo on Chrome without its own HTML-in-Canvas, 3 of 4 first builds at startup).
 * Module: util (leaf).
 */

/** @type {WeakSet<CSSStyleSheet>} */
const owned = new WeakSet();

/** @param {CSSStyleSheet} sheet @returns {CSSStyleSheet} the same sheet, registered as polyfill-owned */
export function markOwnedSheet(sheet) {
  owned.add(sheet);
  return sheet;
}

/** @param {CSSStyleSheet} sheet @returns {boolean} */
export function isOwnedSheet(sheet) {
  return owned.has(sheet);
}

/** @returns {CSSStyleSheet|null} a new constructed sheet that the polyfill owns, null where constructed sheets do not exist */
export function scratchSheet() {
  try {
    return markOwnedSheet(new CSSStyleSheet());
  } catch {
    return null;
  }
}
