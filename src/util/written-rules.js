/**
 * The CSS text that a script writes into a sheet through the CSSOM (insertRule, replaceSync...). Such a sheet has no text of its own to read a rule from, and the
 * CSSOM does not give back a shorthand with var() that a later longhand of its rule overrides (capture/css-collector.js, LOSSY). The stylesheet observer notes what
 * is written, on what it made: the whole sheet, or the one rule inserted; the collector asks for it at a lossy rule. What was written before install() is unknown.
 * Module: util (leaf).
 */

/** @typedef {{text: string, map?: Map<string, string[]>}} WrittenText  `map`: the collector's reading of the text, made at the first lossy rule */

/** @type {WeakMap<CSSStyleSheet|CSSRule, WrittenText>} */
const byScript = new WeakMap();

/** @param {CSSStyleSheet|CSSRule|undefined} made  what `text` was written as @param {string} text */
export function noteWritten(made, text) {
  if (made && text.includes('var(')) byScript.set(made, { text });
  else if (made) byScript.delete(made);
}

/** @param {CSSStyleSheet|CSSRule} made @returns {WrittenText|undefined} */
export const writtenAs = (made) => byScript.get(made);
