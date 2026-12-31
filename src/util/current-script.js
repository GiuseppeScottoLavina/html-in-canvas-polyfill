/**
 * The <script> that is running. Read with the platform's getter: an `<img name="currentScript">` anywhere in the page takes the place of the property on `document`
 * (named elements come before it), and its `src` would name the bundles the loader downloads.
 * Module: util.
 * @returns {HTMLScriptElement|null} null outside a classic script, and where there is no document
 */
export function currentScript() {
  if (typeof document === 'undefined') return null;
  return Object.getOwnPropertyDescriptor(Document.prototype, 'currentScript')?.get?.call(document) ?? null;
}
