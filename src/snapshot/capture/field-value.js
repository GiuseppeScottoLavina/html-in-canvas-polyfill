/**
 * The value of a field as the clone may carry it.
 * Module: snapshot-capture (src/snapshot/capture/*).
 */

/**
 * Dots that say of a password only how long it is: an engine shows one per character (Chromium) or per UTF-16 unit (Gecko, WebKit), and both counts stay. What is missing
 * in units is put at the end, as joiners (U+034F) of the last dot, so it does not say which characters are the long ones.
 * @param {string} value
 */
const dots = (value) => '\u2022'.repeat([...new Intl.Segmenter().segment(value)].length).padEnd(value.length, '\u034F');

/**
 * Give the clone of an <input> the value the field has now. That of a password field is masked, in the attribute and in the property (importNode() copies what was typed):
 * the clone becomes the text of an image, and the picture shows the same dots.
 * Its `pattern` would then judge the dots: the clone gets one that says what the field says.
 * @param {HTMLInputElement} src @param {Element} clone
 */
export function copyValue(src, clone) {
  const secret = src.type === 'password';
  const pattern = secret && src.hasAttribute('pattern') && (src.validity.patternMismatch ? '(?!)' : '.*');
  const value = secret ? dots(src.value) : src.value;
  if (secret) /** @type {HTMLInputElement} */ (clone).value = value;
  if (clone !== src || clone.hasAttribute('value')) clone.setAttribute('value', value);
  if (pattern) clone.setAttribute('pattern', pattern);
}

/** Mask the value a copied password field brought with it: a stand-in (hidden, out of view, a sibling) gets no value of its own later. @param {Element} copy */
export function maskCopy(copy) {
  if (copy.localName === 'input' && /** @type {HTMLInputElement} */ (copy).type === 'password') copyValue(/** @type {HTMLInputElement} */ (copy), copy);
}
