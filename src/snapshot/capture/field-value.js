/**
 * The value of a field as the clone may carry it.
 * Module: snapshot-capture (src/snapshot/capture/*).
 */

/** What is part of the character before it, or of a pair: an engine shows one dot per character (Chromium) or per UTF-16 unit (Gecko, WebKit), and both counts must stay. */
const LETTERS = /[^\p{M}\p{Cf}\p{RI}\p{EMod}]/gu;

/**
 * Give the clone of an <input> the value the field has now. That of a password field is masked: the clone becomes the text of an image, and the picture shows the same dots.
 * Its `pattern` would then judge the dots: the clone gets one that says what the field says.
 * @param {HTMLInputElement} src @param {Element} clone
 */
export function copyValue(src, clone) {
  const secret = src.type === 'password';
  clone.setAttribute('value', secret ? src.value.replace(LETTERS, (c) => (c.length > 1 ? '\u{1F512}' : '\u2022')) : src.value);
  if (secret && src.hasAttribute('pattern')) clone.setAttribute('pattern', src.validity.patternMismatch ? '(?!)' : '.*');
}
