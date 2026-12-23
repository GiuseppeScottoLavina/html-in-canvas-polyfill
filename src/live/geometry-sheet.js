/**
 * Rule-based geometry writes: one CSSStyleRule per drawn element in a polyfill-owned adopted sheet (docs/ARCHITECTURE.md ADR-F).
 * Module: live (src/live/*).
 */

/** @typedef {import('../contracts/types.js').GeometryRules} GeometryRules */

import { isOwnedSheet, markOwnedSheet } from '../util/owned-sheets.js';

/** Every sheet the polyfill creates (layer, geometry, selector mirror, scratch sheets): observers and the CSS collector skip them (util/owned-sheets.js). */
export { isOwnedSheet, markOwnedSheet };

const KEY_PATTERN = /^[A-Za-z0-9_-]+$/;

/**
 * The selector suffix of a geometry rule: it matches no element in the top layer (a modal dialog, an open popover, a fullscreen element), nor one inside such an element
 * of a live layer. Natively such a drawable keeps no canvas transform or clip: getBoundingClientRect() and hit testing give its top-layer place, and the transform comes
 * back when it leaves (WPT top-layer-canvas-transform; Chromium "Disallow canvas drawing associations for top-layer elements"). The pseudo-classes sit in :is(), which
 * forgives one the engine does not know (:popover-open before Firefox 125 and Safari 17): in :not() alone that would make the rule invalid.
 */
export const TOP_LAYER_EXCLUDED = ':not(:is(:modal, :popover-open, :fullscreen), hic-layer[data-hic-layer] :is(:modal, :popover-open, :fullscreen) *)';

/** The platform's attachShadow: the layer's own root is not one of the page's, so root-scope.js must not record it. */
const attachShadow = globalThis.Element?.prototype.attachShadow;

/**
 * WebKit: the geometry rules of a layer's own children, in a sheet of the layer's shadow root (`::slotted()`), out of the document's style scope. WebKit restyles the whole
 * document for one rule inserted into or written in a sheet of the document, and with one `@font-face` in the page it resolves every font again too: 20 ms per write for a
 * page of 819 elements, Safari on an iPad Pro, a dropped frame each time a drawable was drawn first, resized or scaled. A sheet of the shadow root costs 0 ms.
 * `!important` in the inner scope wins over the page's own, so the rules are at least as strong as those of the document's sheet.
 * @param {HTMLElement} layerEl  a <hic-layer> without a shadow root
 * @returns {GeometryRules}
 */
export function createSlottedRules(layerEl) {
  const root = attachShadow.call(layerEl, { mode: 'closed' });
  root.append(layerEl.ownerDocument.createElement('slot'));
  const sheet = new (/** @type {typeof globalThis} */ (layerEl.ownerDocument.defaultView ?? globalThis)).CSSStyleSheet();
  const rules = createGeometryRules(sheet, 'data-hic-hit', ':not(:is(:modal, :popover-open, :fullscreen)))', '::slotted(');
  root.adoptedStyleSheets = [sheet];
  return rules;
}

/**
 * set() inserts the rule on first use and later only calls rule.style.setProperty(name, value, 'important') for the declarations that changed (no sheet re-parse, no style attribute, no cssText pollution, no CSP style-src issue).
 * remove() deletes the rule. owns(sheet) is how the stylesheet observer and the CSS collector skip the polyfill's own sheets.
 * @param {CSSStyleSheet} sheet  constructed sheet already adopted into the root
 * @param {string} [attr]  the attribute whose value selects a rule (default data-hic-hit; the scroll synchronisation of scroll-sync.js uses its own)
 * @param {string} [suffix]  appended to every rule's selector (the hit rules: TOP_LAYER_EXCLUDED)
 * @param {string} [prefix]  put before every rule's selector
 * @returns {GeometryRules}
 */
export function createGeometryRules(sheet, attr = 'data-hic-hit', suffix = '', prefix = '') {
  markOwnedSheet(sheet);
  /** @type {Map<string, {rule: CSSStyleRule, written: Map<string, string>}>} */
  const rules = new Map();

  /** @param {string} key */
  function insert(key) {
    if (!KEY_PATTERN.test(key)) throw new TypeError(`invalid geometry key "${key}"`);
    const index = sheet.insertRule(`${prefix}[${attr}="${key}"]${suffix}{}`, sheet.cssRules.length);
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
    owns: (candidate) => isOwnedSheet(candidate),
  };
}
