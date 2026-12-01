/**
 * The main-thread OffscreenCanvas behind a placeholder canvas, for the snapshot to read its pixels directly. A frame drawn on an OffscreenCanvas reaches its
 * placeholder asynchronously, at a later rendering update, so a snapshot that read the placeholder could show the previous frame: right after a WebGL page in the
 * same tab even three frames were not enough (WPT onpaint-offscreen-canvas-invalidation after onpaint-invalidation-crash, headless Chrome 158, 3 runs of 3).
 * The OffscreenCanvas itself holds the drawn pixels at once. Only one that drew with a 2D context is recorded (schedule/observers/canvas-child-observer.js):
 * the drawing buffer of a WebGL one may already be cleared once it presented.
 * Module: util (leaf).
 */

/** @type {WeakMap<HTMLCanvasElement, WeakRef<OffscreenCanvas>>} placeholder -> the OffscreenCanvas that drew on it with a 2D context */
const sources = new WeakMap();

/** @param {HTMLCanvasElement} placeholder @param {OffscreenCanvas} oc  a main-thread OffscreenCanvas transferred from placeholder that drew with a 2D context */
export function rememberOffscreen2d(placeholder, oc) {
  sources.set(placeholder, new WeakRef(oc));
}

/**
 * A data URL of the pixels the OffscreenCanvas behind this placeholder holds now, or null: no such OffscreenCanvas, or one that cannot be read here
 * (transferred on to a worker, empty). A tainted one throws the SecurityError of toDataURL, as the placeholder would.
 * @param {HTMLCanvasElement} placeholder
 * @returns {string|null}
 */
export function offscreenDataUrl(placeholder) {
  const oc = sources.get(placeholder)?.deref();
  if (!oc || !oc.width || !oc.height) return null;
  const copy = placeholder.ownerDocument.createElement('canvas');
  copy.width = oc.width;
  copy.height = oc.height;
  const ctx = copy.getContext('2d');
  if (!ctx) return null;
  try { ctx.drawImage(oc, 0, 0); } catch { return null; } // detached (transferred on): read the placeholder instead
  return copy.toDataURL('image/png');
}
