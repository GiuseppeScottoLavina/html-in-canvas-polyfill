/**
 * A short name for an element in diagnostics (the drop log): `tag#id.class.class`, at most 80 characters. Names only, never a value or a text.
 * Module: util (leaf).
 */

/** @param {Element|null|undefined} el @returns {string} */
export function describeElement(el) {
  if (!el || el.nodeType !== 1) return '';
  const classes = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
  return `${el.localName}${el.id ? `#${el.id}` : ''}${classes.map((c) => `.${c}`).join('')}`.slice(0, 80);
}
