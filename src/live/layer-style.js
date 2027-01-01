/**
 * The polyfill stylesheet (adopted, one per TREE SCOPE: document and every shadow root that holds a managed canvas): layer rules, per-canvas anchor rule, hit rule, [drawable] rules, print rule, plus the
 * geometry rules sheet (ADR-F). Load-bearing layer declarations are !important and the element is an unknown tag, so author rules (`.stack > * {margin}`, Tailwind space-y, `div:last-child`) cannot displace it (ADR-A).
 * Module: live (src/live/*).
 */

import { MARK } from '../contracts/events.js';
import { TOP_LAYER_EXCLUDED, createGeometryRules, markOwnedSheet } from './geometry-sheet.js';
import { currentEngine } from '../util/engine.js';

/** @typedef {import('../contracts/types.js').LayerStyleHandle} LayerStyleHandle */
/** @typedef {import('../contracts/types.js').GeometryRules} GeometryRules */

/**
 * The per-canvas rule: the layer's anchor, and the stacking context that a canvas with content="drawable" is natively (WPT
 * canvas-content-drawable-stacking-context, whose reference puts isolation:isolate on the canvas). The rule goes with the canvas, so a canvas that stops
 * being drawable stops being one.
 * @param {number} id @returns {string}
 */
export function anchorRule(id) {
  return `canvas[data-hic-canvas="${id}"]{anchor-name:--hic-${id} !important;isolation:isolate !important}`;
}

/** The value has a new name: Chrome 159 warns about the old one, Firefox 160 knows only that. */
const ANCHOR_VISIBLE = globalThis.CSS?.supports?.('position-visibility', 'anchor-visible') ? 'anchor-visible' : 'anchors-visible';

/** Static rules (ADR-A / ADR-F / ADR-L). The `:host [data-hic-hit]` rule matches only in a shadow root's copy of the sheet: a drawable inside the shadow root of a canvas child
 * (live-layer.js rulesFor) is reached by no selector of the layer's scope, and its host inherits the layer's pointer-events:none; the custom property inherits across. The anchor() fallbacks (0px) matter on WebKit: a layout forced while the anchor is momentarily unresolved (a style write in a ResizeObserver
 * callback) placed the layer at its static position below the canvas, which grew the page by a classic scrollbar and raised 'ResizeObserver loop completed' in the app. The direct children are laid out in the layer's grid cell at their static position, except those in the top layer, which keep their own position and margins as natively (WPT top-layer-direct-child; MARK.TOP_LAYER_ATTR while one leaves it through an `overlay` transition, top-layer-exit.js). An element of the layer in the top layer is shown by the browser, not by the canvas, and takes pointer input as natively (it would inherit the layer's pointer-events:none); zero specificity, so an author's pointer-events on it wins. MARK.NO_CLIP_ATTR: a clip path outside every drawable canvas is ignored (outside-clips.js). Per-layer inline custom values (position-anchor, copied presentation, fixed, clip-path) are written by presentation.js and ancestor-clip.js with setProperty(..., 'important'). The ::after rule generates no box: it is the unitless line-height probe of capture/clone.js on engines without computedStyleMap. */
export const LAYER_CSS = `
hic-layer[data-hic-layer]{position:absolute !important;box-sizing:border-box !important;margin:0 !important;border:0 solid transparent;display:grid !important;grid-template:100% / 100% !important;align-items:start !important;opacity:0 !important;
  pointer-events:none !important;overflow:clip !important;contain:layout !important;overflow-anchor:none !important;isolation:isolate !important;
  top:anchor(top, 0px) !important;left:anchor(left, 0px) !important;width:anchor-size(width, 0px) !important;height:anchor-size(height, 0px) !important;position-visibility:${ANCHOR_VISIBLE}}
hic-layer[data-hic-layer]::after{content:none !important;font-size:200% !important}
hic-layer[data-hic-layer] [data-hic-hit]{pointer-events:var(--hic-pointer-events, auto)}
:host [data-hic-hit]{pointer-events:var(--hic-pointer-events, auto)}
hic-layer[data-hic-layer] [drawable]{isolation:isolate !important;contain:layout}
hic-layer[data-hic-layer] [data-hic-no-clip]{clip-path:none !important}
:where(hic-layer[data-hic-layer] > :not(:is(:modal, :popover-open, :fullscreen, [data-hic-top-layer]))){position:static !important;grid-area:1 / 1 !important;margin:0 !important;justify-self:start !important;align-self:start !important}
hic-layer[data-hic-shown] > *{pointer-events:var(--hic-pointer-events, auto)}
:where(hic-layer[data-hic-layer] :is(:modal, :popover-open, :fullscreen)){pointer-events:var(--hic-pointer-events, auto)}
@media print{hic-layer[data-hic-layer]{display:none !important}}
`;

/**
 * Gecko (Firefox 155) builds no display items for an opacity:0 subtree, so its async scrolling never finds the live scrollers: a trusted wheel over the
 * canvas reached the live row (event target right) and scrolled nothing (G-xbrowser). 0.001 rounds to 0 in 8-bit compositing (0.255 of a level) and keeps
 * the layer in the hit-test tree. Not feature-detectable without a trusted wheel, hence the engine switch; Chromium keeps opacity:0.
 */
export const GECKO_LAYER_OPACITY = '0.001';

/**
 * Gecko (Firefox 160) does not lay a box out again when only the anchor that its anchor() and anchor-size() name changed: a canvas that was 0 wide for one layout after a change of its
 * content left the layer 0 wide for good, with everything in it clipped and every click on the canvas. (Where the layout of the container has to be done again too, it followed.) A box with
 * `auto` insets is laid out every time, and `position-area:center` puts it on the anchor without any; the size, and its 0px while there is no anchor, stay those of the rule above.
 */
const GECKO_PLACE = 'position-area:center !important;top:auto !important;left:auto !important';

/** @returns {string} the opacity of the live layer on the running engine (presentation.js pins it inline too) */
export function layerOpacity() {
  return currentEngine().engine === 'gecko' ? GECKO_LAYER_OPACITY : '0';
}

/** @returns {string} the layer sheet text for the running engine */
export function layerCss() {
  const opacity = layerOpacity();
  return opacity === '0' ? LAYER_CSS : `${LAYER_CSS}hic-layer[data-hic-layer]{opacity:${opacity} !important;${GECKO_PLACE}}\n`;
}

/**
 * @typedef {Object} RootStyle  shared state of one tree scope
 * @property {number} count live handles
 * @property {CSSStyleSheet} layerSheet
 * @property {CSSStyleSheet} geometrySheet
 * @property {GeometryRules} rules
 * @property {GeometryRules} scroll  rules of the scroll synchronisation (scroll-sync.js), in the geometry sheet
 * @property {Map<number, () => void>} anchors  per canvas: removes its anchor rule
 * @property {Map<number, CSSStyleSheet>} gone  WebKit: the anchor sheets of canvases that are gone (MAX_GONE)
 */

/**
 * WebKit restyles the whole document for a sheet taken out of it: 45 ms on an iPad Pro for a page of 1,200 elements, five seconds after the page was left, in the middle of whatever moves
 * by then. The rule of a canvas that is gone matches nothing, so its sheet stays until this many wait; the next canvas that comes takes their place in one write.
 */
export const MAX_GONE = 32;

/** @type {WeakMap<Document|ShadowRoot, RootStyle>} */
const perRoot = new WeakMap();

/** @param {Document|ShadowRoot} root @returns {typeof globalThis} */
function windowOf(root) {
  const doc = root.nodeType === 9 ? /** @type {Document} */ (root) : /** @type {ShadowRoot} */ (root).host.ownerDocument;
  return /** @type {typeof globalThis} */ (/** @type {unknown} */ (doc.defaultView ?? globalThis));
}

/** @param {Document|ShadowRoot} root @returns {RootStyle} */
function acquire(root) {
  let state = perRoot.get(root);
  // the page may have assigned a list of its own while there was no canvas
  if (!state || (!state.count && !root.adoptedStyleSheets.includes(state.layerSheet))) {
    const CSSSheet = windowOf(root).CSSStyleSheet;
    const layerSheet = markOwnedSheet(new CSSSheet());
    layerSheet.replaceSync(layerCss());
    const geometrySheet = new CSSSheet();
    state = { count: 0, layerSheet, geometrySheet, rules: createGeometryRules(geometrySheet, MARK.HIT_ATTR, TOP_LAYER_EXCLUDED), scroll: createGeometryRules(geometrySheet, MARK.SCROLL_ATTR), anchors: new Map(), gone: new Map() };
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, layerSheet, geometrySheet];
    perRoot.set(root, state);
  }
  state.count++;
  return state;
}

/**
 * Take the sheets of a root without canvases out of it. The document keeps its own until the root scope is disposed: the next canvas needs them again, and taking them out restyles the page.
 * @param {Document|ShadowRoot} root
 */
export function dropLayerStyle(root) {
  const state = perRoot.get(root);
  if (!state || state.count > 0) return;
  const mine = new Set([state.layerSheet, state.geometrySheet, ...state.gone.values()]);
  root.adoptedStyleSheets = root.adoptedStyleSheets.filter((s) => !mine.has(s));
  perRoot.delete(root);
}

/** @param {RootStyle} state @param {CSSRule} rule */
function deleteRule(state, rule) {
  const list = state.layerSheet.cssRules;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === rule) { state.layerSheet.deleteRule(i); return; }
  }
}

/**
 * Install LAYER_CSS (+ per-canvas anchor rules as records come and go) and the geometry sheet into `root` (adoptedStyleSheets); reference counted per root. The last dispose takes them out of a
 * shadow root; those of the document stay until dropLayerStyle.
 * @param {Document|ShadowRoot} root
 * @returns {LayerStyleHandle}
 */
export function installLayerStyle(root) {
  const state = acquire(root);
  /** @type {Set<number>} */
  const mine = new Set();
  let disposed = false;

  /** @param {number} id */
  function remove(id) {
    if (!mine.delete(id)) return;
    state.anchors.get(id)?.();
    state.anchors.delete(id);
  }

  return {
    add(id) {
      if (disposed || mine.has(id)) return;
      mine.add(id);
      const sheet = state.layerSheet;
      if (currentEngine().engine === 'webkit') {
        // a sheet pushed at the end of the list restyles what it matches; a rule inserted into one restyles the whole document (geometry-sheet.js createSlottedRules)
        const { gone } = state;
        const own = gone.get(id) ?? markOwnedSheet(new (windowOf(root).CSSStyleSheet)());
        state.anchors.set(id, () => { gone.set(id, own); });
        if (gone.delete(id) && root.adoptedStyleSheets.includes(own)) return; // the canvas is back, its sheet never left
        own.replaceSync(anchorRule(id));
        if (gone.size < MAX_GONE) { root.adoptedStyleSheets.push(own); return; }
        const old = new Set(gone.values());
        gone.clear();
        root.adoptedStyleSheets = [...root.adoptedStyleSheets.filter((s) => !old.has(s)), own];
        return;
      }
      const rule = sheet.cssRules[sheet.insertRule(anchorRule(id), sheet.cssRules.length)];
      state.anchors.set(id, () => deleteRule(state, rule));
    },
    remove,
    geometry: state.rules,
    scroll: state.scroll,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const id of [...mine]) remove(id);
      state.count--;
      if (root.nodeType !== 9) dropLayerStyle(root);
    },
  };
}
