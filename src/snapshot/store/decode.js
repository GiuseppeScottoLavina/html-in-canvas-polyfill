/**
 * Image decode of the data: URL (async, or at once when the engine loaded it in the building task), the atomic bounded tile commit and image release.
 * Module: snapshot-store (src/snapshot/store/*).
 */

import { typeError } from '../../contracts/errors.js';

/** A decode that never settles would hold the pipeline (depth 1) forever. */
const DECODE_TIMEOUT_MS = 4000;

/** @type {WeakSet<HTMLImageElement>} images that were completely available in the microtask after `src` was set */
const atOnce = new WeakSet();

/**
 * The image was completely available in the microtask after its `src` was set, so it landed inside the task (and microtask checkpoint) that built it.
 * Chromium loads a data: SVG image whose document has no subresource still to fetch at once (the HTML "update the image data" steps run in a microtask; measured: complete and
 * drawn with the same pixels as after decode()), while `decode()` resolves in a later task. The scheduler may then fire the paint in that same task instead of a frame later.
 * @param {HTMLImageElement} img
 * @returns {boolean}
 */
export function decodedAtOnce(img) {
  return atOnce.has(img);
}

/**
 * new Image(); decoding=async; src=url; then, when the image is already completely available one microtask later, that image; else await decode().
 * Rejects on a broken image or after `timeoutMs` (the pump reports it and keeps the previous version).
 * Only data: URLs are accepted: a blob: URL would taint every sink the surface is later copied to.
 * @param {string} url
 * @param {{timeoutMs?: number, create?: () => HTMLImageElement}} [opts]  `create` lets tests substitute the image
 * @returns {Promise<HTMLImageElement>}
 */
export async function decodeDataUrl(url, opts = {}) {
  if (typeof url !== 'string' || !url.startsWith('data:')) throw typeError('decodeDataUrl accepts data: URLs only (blob: URLs taint the surface)');
  const img = opts.create ? opts.create() : new Image();
  img.decoding = 'async';
  img.src = url;
  await null;
  // completely available (loaded, with its subresources) and not broken: what decode() would resolve with, without waiting for its task
  if (img.complete && img.naturalWidth > 0) {
    atOnce.add(img);
    return img;
  }
  /** @type {ReturnType<typeof setTimeout>|undefined} */
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`image decode timed out after ${opts.timeoutMs ?? DECODE_TIMEOUT_MS} ms`)), opts.timeoutMs ?? DECODE_TIMEOUT_MS);
  });
  try {
    await Promise.race([img.decode(), timeout]);
  } catch (err) {
    releaseImage(img);
    throw xmlChecked(url, err);
  } finally {
    clearTimeout(timer);
  }
  return img;
}

/** Where the engines put the parser's error; an element of the page with that name is deeper. */
const PARSER_ERROR = 'parsererror:root, :root > parsererror, :root > body > parsererror';

/**
 * A rejected decode, with whether the SVG text was well-formed XML. WebKit rejects an SVG image that is not with the same `EncodingError: Loading error.` as a
 * failed load (measured on iPadOS 27.2: an unclosed or mismatched tag, an undefined entity, a root that is not <svg>; a 20 MB SVG and 300 concurrent decodes loaded,
 * a source change says 'Aborted by source change.'), so the error names the parser's first error and the generated markup around it: what a field report needs.
 * @param {string} url @param {any} err @returns {any}
 */
export function xmlChecked(url, err) {
  if (!err || typeof err.message !== 'string' || typeof DOMParser !== 'function') return err;
  const svg = decodeURIComponent(url.slice(url.indexOf(',') + 1));
  const text = new DOMParser().parseFromString(svg, 'image/svg+xml').querySelector(PARSER_ERROR)?.textContent ?? '';
  if (!text) return err;
  const m = /line (\d+) at column (\d+): ([^\n]*?)(?:Below is a rendering|\n|$)/.exec(text);
  const at = m ? svg.split('\n').slice(0, +m[1] - 1).reduce((n, l) => n + l.length + 1, 0) + +m[2] - 1 : -1;
  // what the user typed or reads there does not go to a log: of the markup the tag names stay, everything else becomes x
  const shown = at < 0 ? '' : svg.replace(/(<\/?[a-z][\w:-]*)|[^\s<>/="&;]/gi, (_, tag) => tag ?? 'x').slice(Math.max(0, at - 80), at + 40);
  const out = new Error(`${err.message} The SVG is not well-formed XML (${svg.length} chars): ${m ? `${m[3].trim()} at ${at}: ${JSON.stringify(shown)}` : text.trim().split('\n')[0]}`, { cause: err });
  out.name = err.name;
  return out;
}

/**
 * ATOMIC bounded commit of one decoded tile: guard `img.complete && img.naturalWidth > 0`, then save(); beginPath(); rect(crop); clip(); globalCompositeOperation = 'copy'; drawImage(tile); restore().
 * Replaces ONLY the clipped rect (transparent tile pixels replace the old ones as clearRect+draw did) and a throwing/empty drawImage leaves the previous pixels intact (measured: clear-then-draw left alpha 0; clip+copy kept 200,0,0,255).
 * An unbounded copy here was a missing clip. Returns false (surface untouched) when the guard or drawImage fails; the caller reports once and re-damages the crop.
 * @param {HTMLCanvasElement|OffscreenCanvas} surface
 * @param {HTMLImageElement} img
 * @param {{x: number, y: number, width: number, height: number}} cropPx  whole surface pixels
 * @returns {boolean}
 */
export function drawTileAtomic(surface, img, cropPx) {
  if (!(img.complete && img.naturalWidth > 0)) return false;
  const ctx = surface.getContext('2d');
  if (!ctx || ctx.isContextLost?.()) return false;
  ctx.save();
  try {
    ctx.beginPath();
    ctx.rect(cropPx.x, cropPx.y, cropPx.width, cropPx.height);
    ctx.clip();
    ctx.globalCompositeOperation = 'copy';
    ctx.drawImage(img, cropPx.x, cropPx.y, cropPx.width, cropPx.height);
    return true;
  } catch {
    return false;
  } finally {
    ctx.restore();
  }
}

/**
 * img.src = "" to free the decoded bitmap.
 * @param {HTMLImageElement} img
 */
export function releaseImage(img) {
  img.src = '';
}
