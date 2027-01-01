/**
 * The picture of an image element: its address read through the resource cache, and what is drawn until that address is ready. Natively an <img> or an SVG <image> that gets a
 * new address keeps the picture it has until the new one has loaded (HTML "update the image data": the new request is pending, the old one stays the current one), and an image
 * that shows nothing yet is an empty box. Here the picture is fetched once more, so for some frames the capture has no picture for an image the page already shows: the previous
 * one is drawn then. Without a `src` the engines would write the alt text into the box, which natively only a broken image gets.
 * Module: snapshot-capture (src/snapshot/capture/*).
 */

import { resolveResource } from './inline-resources.js';
import { appendInlineStyle } from './inline-style.js';

/** @typedef {import('../../contracts/types.js').ResourceCache} ResourceCache */
/** @typedef {ReturnType<typeof resolveResource> & {url: string|null, abs: string, box: string}} Picture  what to draw (`url`, the content of the address `abs`; null: nothing), and the box it had when it was ready */

/** A data: URL that cannot be decoded: an <img> showing it is drawn as a broken image. */
const BROKEN_IMAGE = 'data:image/png;base64,AAAA';
/** One transparent pixel: the box of an image without a picture, and without its alt text. */
const BLANK_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

/** @type {WeakMap<Element, {abs: string, box: string}>} the last address drawn for an element, and the size of its box then */
const drawn = new WeakMap();

/** An address that cannot be read is pending as long as the <img> is loading it: its picture can be copied then. @param {ResourceCache} cache @param {string} abs @param {Element} el */
function read(cache, abs, el) {
  const img = el.localName === 'img' ? /** @type {HTMLImageElement} */ (el) : undefined;
  const r = resolveResource(cache, abs, abs.endsWith('.svg') ? 'svg' : 'image', img);
  return r.state === 'failed' && img && !img.complete && r.error.feature === 'resource-fetch-failed' ? /** @type {const} */ ({ state: 'pending' }) : r;
}

/**
 * resolveResource() for the address of an image element; while it is pending, `url` is the picture the element had before (null when it had none, or it is no longer cached).
 * @param {ResourceCache} cache @param {Element} el  live element @param {string} abs @param {string} [box]
 * @returns {Picture}
 */
export function resolvePicture(cache, el, abs, box = '') {
  const r = read(cache, abs, el);
  if (r.state === 'ready') drawn.set(el, { abs, box });
  else if (r.state === 'failed') drawn.delete(el);
  const last = drawn.get(el) ?? { abs: '', box: '' };
  return /** @type {Picture} */ ({ ...r, ...last, url: last.abs ? cache.peek(last.abs) : null });
}

/** @param {{width: string, height: string}} cs @returns {string} the used size as an inline declaration */
export const usedSize = ({ width, height }) => `width:${width}!important;height:${height}!important;`;

/**
 * Give the clone of an <img> its picture and its used size.
 * @param {ResourceCache} cache @param {HTMLImageElement} src @param {Element} clone @param {import('../../contracts/types.js').AnimatedImages} [animated]
 * @returns {Picture|null} null: no address
 */
export function syncPicture(cache, src, clone, animated) {
  for (const name of ['srcset', 'sizes', 'loading']) clone.removeAttribute(name);
  const address = src.currentSrc || src.src;
  if (!address) {
    drawn.delete(src);
    return null;
  }
  const cs = (src.ownerDocument.defaultView ?? window).getComputedStyle(src);
  const box = usedSize(cs);
  const r = resolvePicture(cache, src, address, box);
  appendInlineStyle(clone, box);
  // The platform draws a broken <img> as the broken-image icon in its box (WPT broken-image): an undecodable data: URL gives the same picture. Cross-origin without CORS: it draws
  // the box (border, background) without the picture (WPT privacy/html-images-ignored, picture-images-ignored).
  const url = r.url && (animated?.frameUrl(src, r.abs, r.url) ?? r.url); // the frame due of an animated image
  if (r.state === 'failed' && r.error.feature === 'resource-fetch-failed') clone.setAttribute('src', BROKEN_IMAGE);
  else if (url || cs.width !== 'auto') clone.setAttribute('src', url || BLANK_IMAGE);
  else clone.removeAttribute('src'); // no box of its own: the page itself shows the alt text of a broken image, as a line of text
  // the box already has the size of the new picture: the previous one covers it, not stretched
  if (r.state === 'pending' && url && r.box !== box && cs.objectFit === 'fill') appendInlineStyle(clone, 'object-fit:cover!important;');
  return r;
}

/**
 * An <img> got a new address, or has loaded: is the picture on screen still the right one? It is until the new one has loaded in the page and is read here, unless its box changed;
 * then nothing is built for it: the load, or the resource cache once the picture is there (or cannot be read), brings the damage. A build meanwhile would draw the previous picture
 * once more and delay the new one. The reading starts in the load event itself, before the page's own handler (many pages revoke an object URL there), or with the address in the
 * engines that name it as the current one at once; a first picture from the network is read when it is drawn.
 * @param {ResourceCache} cache @param {HTMLImageElement} img @param {boolean} loaded  false: its `src` attribute changed
 * @returns {boolean}
 */
export function pictureWaits(cache, img, loaded) {
  const last = drawn.get(img);
  const address = loaded ? img.currentSrc || img.src : img.src;
  if (!address || (!last && (!loaded || /^http/.test(address)))) return false;
  const coming = loaded || img.currentSrc === address ? read(cache, address, img).state === 'pending' : cache.peek(address) === null;
  if (!last || cache.peek(last.abs) === null || !(coming || (loaded && last.abs === address))) return false; // (the new picture itself may be on screen when the page's own has loaded)
  return !loaded || last.box === usedSize((img.ownerDocument.defaultView ?? window).getComputedStyle(img));
}
