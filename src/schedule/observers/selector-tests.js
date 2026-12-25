/**
 * What an attribute change on an ancestor of a canvas can do to its drawables: the selectors of the page read as the classes, ids and attribute tests they apply to
 * elements above their subject, and the check that a change turns one of those tests on or off.
 * Module: schedule (src/schedule/observers/*).
 *
 * A selector's outcome depends on an attribute only through its attribute tests (`[a]`, `[a=v]`, `[a~=v i]`, ...), its classes and its ids. So when no test of the
 * changed attribute gives another result for the old value than for the new one, no selector gives another result for any element, and nothing the drawables show
 * can have changed (flips()). DomLoom's stages write `data-renderer` on the parent of their canvas: `loading` -> `webgpu` turns the tests of rules that hide range thumbs
 * and gauge bars (`[data-renderer=webgpu]`) and the build in flight is drawn again, as natively; a value that no test tells apart from the old one repaints nothing.
 */

import { mapHasPseudos, noteHas } from '../../util/selector-rewrite.js';
import { MARK } from '../../contracts/events.js';

/**
 * @typedef {Object} SelectorPart  what the rules of some scopes test on elements above their subject
 * @property {Set<string>} tokens  classes, ids and attribute names, as `.x`, `#x`, `[x`
 * @property {Map<string, Set<string>>} tests  the attribute tests as written (`[data-x="a" i]`), by attribute name (lower case)
 * @property {string[]} has  the arguments of the :has() pseudo-classes, as written, each once: what an element of the page around the canvas is asked (hasTokens)
 * @property {string[]} hasOn  at the same index, the subject of each argument (noteHas): which elements are asked
 * @property {boolean} siblings  a selector depends on siblings (`+`, `~`, a structural pseudo-class) or has :has(): the clone then carries stubs of the siblings of
 *   the canvas and of its ancestors (snapshot/capture/clone.js), whose changes count too
 */

/** A class, id or attribute name in a selector (CSS escapes kept: they are undone by unescapeIdent). */
const SELECTOR_TOKEN = /([.#])((?:[-\w\u00a0-\uffff]|\\[0-9a-fA-F]{1,6}\s?|\\.)+)|\[\s*(?:[-\w*]*\|)?((?:[-\w\u00a0-\uffff]|\\.)+)/g;
/** The attribute name at the start of an attribute test's text (after `[`). */
const TEST_NAME = /^\s*(?:[-\w*]*\|)?((?:[-\w\u00a0-\uffff]|\\.)+)/;

/** @param {string} s @returns {string} a CSS identifier with its escapes undone */
const unescapeIdent = (s) => s.replace(/\\([0-9a-fA-F]{1,6})\s?|\\(.)/g, (_, hex, ch) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : ch));

/** @returns {SelectorPart} */
export const emptyPart = () => ({ tokens: new Set(), tests: new Map(), has: [], hasOn: [], siblings: false });

/** a sibling combinator, a structural pseudo-class or :has() somewhere in a selector (a `+` inside a string only makes more changes count) */
const SIBLING_SELECTOR = /[+~]|:(?:nth-|first-child|last-child|only-child|first-of-type|last-of-type|only-of-type|empty|has\()/i;

/**
 * PURE. Every token of `text` into `out`, and when `tests` is given every attribute test as written (quotes and brackets inside a value respected).
 * @param {string} text @param {Set<string>} out @param {Map<string, Set<string>>} [tests]
 */
export function takeTokens(text, out, tests) {
  for (const m of text.matchAll(SELECTOR_TOKEN)) out.add(m[1] ? m[1] + unescapeIdent(m[2]) : `[${unescapeIdent(m[3]).toLowerCase()}`);
  if (!tests) return;
  for (let i = text.indexOf('['); i >= 0; i = text.indexOf('[', i + 1)) {
    if (i > 0 && text[i - 1] === '\\') continue;
    let j = i + 1;
    for (let quote = ''; j < text.length; j++) {
      const c = text[j];
      if (c === '\\') j++;
      else if (quote) { if (c === quote) quote = ''; } else if (c === '"' || c === "'") quote = c;
      else if (c === ']') break;
    }
    const name = TEST_NAME.exec(text.slice(i + 1, j))?.[1];
    if (!name) continue;
    const key = unescapeIdent(name).toLowerCase();
    let set = tests.get(key);
    if (!set) tests.set(key, (set = new Set()));
    set.add(text.slice(i, j + 1));
    i = j;
  }
}

/**
 * PURE. The classes (`.x`), ids (`#x`) and attribute names (`[x`) that one selector list can test on an element ABOVE the subject of a selector: everything before the last
 * top-level combinator of each complex selector, and everything inside parentheses (`:is()`, `:not()`, `:has()`, nested selectors) of its last compound. A token only in
 * a subject compound (`.dark { ... }`) styles that element itself, which reaches its descendants through inheritance only (styleSignature).
 * @param {string} selectorText
 * @param {Set<string>} out  tokens as `.x`, `#x`, `[x`
 * @param {Map<string, Set<string>>} [tests]  the attribute tests of the same parts, as written, by attribute name
 */
export function ancestorTokens(selectorText, out, tests) {
  let depth = 0;
  let start = 0;
  /** index of the last top-level combinator of the current complex selector */
  let cut = 0;
  const flush = (/** @type {number} */ end) => {
    takeTokens(selectorText.slice(start, cut), out, tests);
    for (const m of selectorText.slice(cut, end).matchAll(/\((.*)\)/gs)) takeTokens(m[1], out, tests);
  };
  for (let i = 0; i < selectorText.length; i++) {
    const c = selectorText[i];
    if (c === '\\') { i++; continue; }
    if (c === '"' || c === "'") { const close = selectorText.indexOf(c, i + 1); i = close < 0 ? selectorText.length : close; continue; }
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth = Math.max(0, depth - 1);
    else if (depth === 0 && c === ',') { cut = Math.max(cut, start); flush(i); start = i + 1; cut = start; }
    else if (depth === 0 && (c === '>' || c === '+' || c === '~' || /\s/.test(c))) cut = i + 1; // white space before a combinator or a comma only moves the cut early: more tokens, never fewer
  }
  cut = Math.max(cut, start);
  flush(selectorText.length);
}

/**
 * A rule that declares only `view-transition-*` properties (names and classes for a view transition) paints nothing: a page that turns one on with a class on <html>
 * around every transition (DomLoom's page turns) had every canvas built again at the start and at the end of each.
 * @param {any} rule  a CSSStyleRule @returns {boolean}
 */
function paintsNothing(rule) {
  const style = rule.style;
  if (!style?.length || rule.cssRules?.length) return false;
  for (let i = 0; i < style.length; i++) if (!style[i].startsWith('view-transition-')) return false;
  return true;
}

/**
 * The ancestor tests of every style rule reachable from `roots`, or null when a sheet cannot be read (cross-origin without CORS): then every change counts.
 * Nested style rules count the whole selector of their parent; `@scope` preludes count whole.
 * @param {Array<Document|ShadowRoot>} roots
 * @returns {SelectorPart|null}
 */
export function selectorTestsOf(roots) {
  const part = emptyPart();
  /** @param {CSSRuleList} rules @param {boolean} nested */
  const walk = (rules, nested) => {
    for (const rule of Array.from(rules)) {
      const r = /** @type {any} */ (rule);
      if (r.styleSheet) { if (!walkSheet(r.styleSheet)) return false; continue; }
      if (typeof r.selectorText === 'string') {
        if (paintsNothing(r)) continue;
        if (SIBLING_SELECTOR.test(r.selectorText)) {
          part.siblings = true;
          mapHasPseudos(r.selectorText, (arg, subject) => { noteHas(part.has, part.hasOn, arg, subject); return ''; });
        }
        if (r.cssRules?.length || nested) takeTokens(r.selectorText, part.tokens, part.tests);
        ancestorTokens(r.selectorText, part.tokens, part.tests);
        if (r.cssRules?.length && walk(r.cssRules, true) === false) return false;
        continue;
      }
      for (const prelude of [r.start, r.end]) if (typeof prelude === 'string') takeTokens(prelude, part.tokens, part.tests);
      if (r.cssRules && walk(r.cssRules, nested) === false) return false;
    }
    return true;
  };
  /** @param {CSSStyleSheet} sheet @returns {boolean} */
  const walkSheet = (sheet) => {
    let rules;
    try { rules = sheet.cssRules; } catch { return false; }
    return walk(rules, false) !== false;
  };
  for (const root of roots) {
    for (const sheet of [...Array.from(root.styleSheets ?? []), ...Array.from(/** @type {any} */ (root).adoptedStyleSheets ?? [])]) if (!walkSheet(sheet)) return null;
  }
  return part;
}

/** @type {WeakMap<Document, Map<string, Element>>} one detached probe per document and namespace */
const probes = new WeakMap();

/**
 * Does one of `tests` (attribute tests on the attribute `m` changed) give another result for the old value than for the value now? Evaluated on a detached element
 * of the same namespace that no observer of the page can see: an attribute test reads only that element's attribute. A test the browser refuses counts as a change.
 * @param {Set<string>|undefined} tests @param {MutationRecord} m @returns {boolean}
 */
export function flips(tests, m) {
  if (!tests?.size) return false;
  const el = /** @type {Element} */ (m.target);
  const doc = el.ownerDocument;
  const ns = el.namespaceURI ?? '';
  let byNs = probes.get(doc);
  if (!byNs) probes.set(doc, (byNs = new Map()));
  let probe = byNs.get(ns);
  if (!probe) byNs.set(ns, (probe = ns === 'http://www.w3.org/1999/xhtml' ? doc.createElement('div') : doc.createElementNS(ns || null, ns === 'http://www.w3.org/2000/svg' ? 'g' : 'x')));
  const name = m.attributeName ?? '';
  const now = el.getAttributeNS(m.attributeNamespace, name);
  const p = probe;
  /** @param {string|null} value @returns {Array<boolean|null>} */
  const read = (value) => {
    for (const a of Array.from(p.attributes)) p.removeAttributeNode(a);
    if (value !== null) p.setAttributeNS(m.attributeNamespace, name, value);
    return [...tests].map((t) => { try { return p.matches(t); } catch { return null; } });
  };
  const before = read(m.oldValue);
  const after = read(now);
  return before.some((b, i) => b === null || b !== after[i]);
}

/**
 * Can the attribute change `m` change the outcome of a test of `part`? A class or an id added or removed that `part` names; an attribute test of `part` on that attribute
 * that gives another result (flips()), `[class…]` and `[id…]` included.
 * @param {SelectorPart} part @param {MutationRecord} m @returns {boolean}
 */
export function touches(part, m) {
  const el = /** @type {Element} */ (m.target);
  const name = (m.attributeName ?? '').toLowerCase();
  const now = el.getAttributeNS(m.attributeNamespace, m.attributeName ?? '');
  if (name === 'class' && m.attributeNamespace === null) {
    const before = new Set((m.oldValue ?? '').split(/\s+/).filter(Boolean));
    const after = new Set((now ?? '').split(/\s+/).filter(Boolean));
    for (const c of new Set([...before, ...after])) if (before.has(c) !== after.has(c) && part.tokens.has(`.${c}`)) return true;
  } else if (name === 'id' && m.attributeNamespace === null && (part.tokens.has(`#${m.oldValue ?? ''}`) || part.tokens.has(`#${now ?? ''}`))) return true;
  if (!part.tokens.has(`[${name}`)) return false;
  const tests = part.tests.get(name);
  return !tests || flips(tests, m);
}

/** Attributes the polyfill itself writes on author nodes. */
export const OWN_ATTRIBUTE = /^(data-hic-|aria-owns$)/;

/** @param {MutationRecord} m @returns {boolean} an attribute the polyfill writes on author nodes (OWN_ATTRIBUTE, the ids it gives for aria-owns) */
export function ownAttributeWrite(m) {
  const name = m.attributeName ?? '';
  return OWN_ATTRIBUTE.test(name) || (name === 'id' && ((m.oldValue ?? '').startsWith(MARK.OWNS_ID_PREFIX) || /** @type {Element} */ (m.target).id.startsWith(MARK.OWNS_ID_PREFIX)));
}

/**
 * An attribute written with the value it had: nothing to restyle or repaint (natively no style change follows either). DomLoom wrote `data-draws` again at every page
 * change, an ancestor of two canvases whose selectors test it, and both were built again. The MutationObservers here record old values; a record without one is kept.
 * @param {MutationRecord} m @returns {boolean}
 */
export function unchangedAttribute(m) {
  if (m.type !== 'attributes' || m.oldValue === null) return false;
  const el = /** @type {Element} */ (m.target);
  return m.oldValue === el.getAttributeNS(m.attributeNamespace, m.attributeName ?? '');
}
