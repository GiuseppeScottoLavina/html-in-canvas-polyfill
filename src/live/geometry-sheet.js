/**
 * Rule-based geometry writes: one CSSStyleRule per drawn element in a polyfill-owned adopted sheet (docs/ARCHITECTURE.md ADR-F).
 * Module: live (src/live/*).
 */

/** @typedef {import('../contracts/types.js').GeometryRules} GeometryRules */

/** Every sheet the polyfill creates (layer, geometry, selector mirror): observers and the CSS collector skip them. */
const ownedSheets = new WeakSet();

/** @param {CSSStyleSheet} sheet @returns {CSSStyleSheet} the same sheet, registered as polyfill-owned */
export function markOwnedSheet(sheet) {
  ownedSheets.add(sheet);
  return sheet;
}

/** @param {CSSStyleSheet} sheet @returns {boolean} */
export function isOwnedSheet(sheet) {
  return ownedSheets.has(sheet);
}

const KEY_PATTERN = /^[A-Za-z0-9_-]+$/;

/**
 * The selector suffix of a geometry rule: it matches no element in the top layer (a modal dialog, an open popover, a fullscreen element), nor one inside such an element
 * of a live layer. Natively such a drawable keeps no canvas transform or clip: getBoundingClientRect() and hit testing give its top-layer place, and the transform comes
 * back when it leaves (WPT top-layer-canvas-transform; Chromium "Disallow canvas drawing associations for top-layer elements"). The pseudo-classes sit in :is(), which
 * forgives one the engine does not know (:popover-open before Firefox 125 and Safari 17): in :not() alone that would make the rule invalid.
 */
export const TOP_LAYER_EXCLUDED = ':not(:is(:modal, :popover-open, :fullscreen), hic-layer[data-hic-layer] :is(:modal, :popover-open, :fullscreen) *)';

/**
 * set() inserts the rule on first use and later only calls rule.style.setProperty(name, value, 'important') for the declarations that changed (no sheet re-parse, no style attribute, no cssText pollution, no CSP style-src issue).
 * remove() deletes the rule. owns(sheet) is how the stylesheet observer and the CSS collector skip the polyfill's own sheets.
 * @param {CSSStyleSheet} sheet  constructed sheet already adopted into the root
 * @param {string} [attr]  the attribute whose value selects a rule (default data-hic-hit; the scroll synchronisation of scroll-sync.js uses its own)
 * @param {string} [suffix]  appended to every rule's selector (the hit rules: TOP_LAYER_EXCLUDED)
 * @returns {GeometryRules}
 */
export function createGeometryRules(sheet, attr = 'data-hic-hit', suffix = '') {
  markOwnedSheet(sheet);
  /** @type {Map<string, {rule: CSSStyleRule, written: Map<string, string>}>} */
  const rules = new Map();

  /** @param {string} key */
  function insert(key) {
    if (!KEY_PATTERN.test(key)) throw new TypeError(`invalid geometry key "${key}"`);
    const index = sheet.insertRule(`[${attr}="${key}"]${suffix}{}`, sheet.cssRules.length);
    const entry = { rule: /** @type {CSSStyleRule} */ (sheet.cssRules[index]), written: new Map() };
    rules.set(key, entry);
    return entry;
  }

  return {
    set(key, declarations) {
      const entry = rules.get(key) ?? insert(key);
      const style = entry.rule.style;
      for (const [name, value] of Object.entries(declarations)) {
        if (entry.written.get(name) === value) continue;
        style.setProperty(name, value, 'important');
        entry.written.set(name, value);
      }
      for (const name of [...entry.written.keys()]) {
        if (name in declarations) continue;
        style.removeProperty(name);
        entry.written.delete(name);
      }
    },
    remove(key) {
      const entry = rules.get(key);
      if (!entry) return;
      rules.delete(key);
      const list = sheet.cssRules;
      for (let i = 0; i < list.length; i++) {
        if (list[i] === entry.rule) { sheet.deleteRule(i); return; }
      }
    },
    owns: (candidate) => ownedSheets.has(candidate),
  };
}
