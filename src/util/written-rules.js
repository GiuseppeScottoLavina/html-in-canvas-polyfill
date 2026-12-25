/**
 * The CSS text that a script writes into a sheet through the CSSOM (insertRule, replaceSync...). Such a sheet has no text of its own to read a rule from, and the
 * CSSOM does not give back a shorthand with var() that a later longhand of its rule overrides (capture/css-collector.js, LOSSY). The stylesheet observer notes what
 * is written; the collector asks for it at the first lossy rule. What was written before install() is unknown.
 * Module: util (leaf).
 */

/** @typedef {{fresh: Set<string>, rules: Map<string, string>}} WrittenRules  texts not parsed yet; rules read from the others (cssText -> declarations as written) */

/** @type {WeakMap<CSSStyleSheet, WrittenRules>} */
const byScript = new WeakMap();

/** @param {CSSStyleSheet} sheet @param {string} text @param {boolean} whole  `text` replaces the sheet */
export function noteWritten(sheet, text, whole) {
  if (whole) byScript.delete(sheet);
  if (!text.includes('var(')) return;
  let w = byScript.get(sheet);
  if (!w) byScript.set(sheet, (w = { fresh: new Set(), rules: new Map() }));
  w.fresh.add(text);
}

/**
 * @param {CSSStyleSheet} sheet @param {(text: string) => Iterable<[string, string]>} read  the lossy rules of a text
 * @returns {Map<string, string>|null}  cssText -> the declarations as written
 */
export function writtenRules(sheet, read) {
  const w = byScript.get(sheet);
  if (!w) return null;
  for (const text of w.fresh) for (const [css, body] of read(text)) w.rules.set(css, body);
  w.fresh.clear();
  return w.rules;
}
