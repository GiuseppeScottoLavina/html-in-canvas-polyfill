/**
 * Ancestor-dependent state of the clone: the custom properties the page defines ABOVE the canvas, the attribute-only shell chain that stands for those ancestors, and the
 * viewport units that the clone carries outside its sheets.
 * Module: snapshot-capture (src/snapshot/capture/*).
 */

import { cleanAttributes } from './state-sync.js';
import { rewriteViewportUnits } from './css-rewrite.js';
import { setInlineStyle } from './inline-style.js';

const VAR_REF = /var\(\s*(--[^\s,)]+)/g;
/** Attributes that could make the image document fetch something; a link keeps its href (`:any-link` rules, the UA link colour). */
const LOADING_ATTRS = ['src', 'srcset', 'poster', 'data', 'action', 'formaction', 'ping', 'background'];

/**
 * PURE. Adds the custom property names that `var()` references in `text` to `into`.
 * @param {string} text
 * @param {Set<string>} into
 */
export function collectVarNames(text, into) {
  if (!text.includes('var(')) return;
  for (const m of text.matchAll(VAR_REF)) into.add(m[1]);
}

/**
 * Ancestors of the canvas from the outermost to the canvas parent. html and body are not part of it: the clone root stands for both.
 * @param {Element} canvas
 * @param {Document} live
 * @returns {Element[]}
 */
export function canvasAncestors(canvas, live) {
  /** @type {Element[]} */
  const out = [];
  for (let cur = canvas.parentElement; cur && cur !== live.body && cur !== live.documentElement; cur = cur.parentElement) out.push(cur);
  return out.reverse();
}

/**
 * A <canvas> ancestor (the outer canvas of a nested one) cannot stay a canvas in the clone: its children are fallback content that is not rendered (WPT nested-content-drawable-canvas drew nothing).
 * @param {Document} doc @param {Element} source @returns {Element}
 */
function standInForCanvas(doc, source) {
  const stand = doc.createElement('hic-canvas');
  for (const a of Array.from(source.attributes)) if (a.name !== 'style') stand.setAttribute(a.name, a.value); // (the shell drops the style; set here, it is a CSP violation)
  return stand;
}

/**
 * An attribute-only `display:contents` stand-in of an ancestor of the canvas: it carries tag, class, id and attributes so selectors written for the ancestor chain
 * (`.app.theme-dark .card`, `main > .content .x`, `[data-mode=dark] .y`) match, and it paints nothing and zooms nothing. Its own inline style is dropped: the custom properties and the inherited
 * text properties of the whole chain reach the clone root as computed values (inheritCustomProperties, clone.js).
 * @param {Document} doc  inert document
 * @param {Element} source  the live ancestor
 * @returns {Element}
 */
export function ancestorShell(doc, source) {
  const shell = source.localName === 'canvas' ? standInForCanvas(doc, source) : doc.importNode(source, false);
  cleanAttributes(shell);
  for (const name of LOADING_ATTRS) shell.removeAttribute(name);
  shell.removeAttribute('style');
  shell.setAttribute('data-hic-shell', '');
  // zoom:1 like the root (svg-builder.js): a `zoom` of an ancestor is already in the canvas's css px the tile is planned in, it must not scale the clone a second time
  setInlineStyle(shell, 'display:contents!important;zoom:1!important');
  return shell;
}

/**
 * Give the clone root the computed value of every custom property the clone refers to: whatever an ancestor, a rule that cannot be matched in the clone (`:has()`, sibling
 * combinators) or a registered property resolved for the layer is then seen by the clone through ordinary inheritance. Empty values (not defined above the canvas) are skipped.
 * @param {Element} root  clone root
 * @param {CSSStyleDeclaration} layerStyle  computed style of the layer element (the position of the canvas in the live tree)
 * @param {Iterable<string>} names
 */
export function inheritCustomProperties(root, layerStyle, names) {
  const style = /** @type {HTMLElement} */ (root).style;
  for (const name of names) {
    const value = layerStyle.getPropertyValue(name).trim();
    if (value) style.setProperty(name, value);
  }
}

/** the attributes of an SVG element that take a CSS length (the others keep their text: a class may be named `w-[4vw]`) */
const SVG_LENGTH = /^(?:[xyr]|[cdr][xy]|[xy][12]|width|height|font-size|stroke-width|stroke-dash.+)$/;

/**
 * Viewport units outside the sheets (rewriteViewportUnits does those): the inline styles of the clone, where the custom properties its root inherits are written too, and
 * the length attributes of SVG elements. In the image they resolve against the image. An HTML `width="4vw"` is 4 px by the parsing rules of HTML and stays.
 * @param {Element} root  finished clone
 * @param {import('./css-rewrite.js').ViewportBoxes} viewport
 */
export function inlineViewportUnits(root, viewport) {
  for (const el of [root, ...root.querySelectorAll('[style],svg,svg *')]) {
    for (const { name, value } of Array.from(el.attributes)) {
      if (name !== 'style' && !(SVG_LENGTH.test(name) && 'ownerSVGElement' in el)) continue;
      const px = rewriteViewportUnits(value, viewport);
      if (px === value) continue;
      if (name === 'style') setInlineStyle(el, px);
      else el.setAttribute(name, px);
    }
  }
}
