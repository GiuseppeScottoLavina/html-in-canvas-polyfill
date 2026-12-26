/**
 * State-synced clone of one drawable (docs/ARCHITECTURE.md ADR-D.1).
 * Module: snapshot-capture (src/snapshot/capture/*).
 */

import { MARK } from '../../contracts/events.js';
import { inflateRect, intersectRect } from '../../util/rect.js';
import { applyFont, buildDocumentSelectionRects, buildSelectionRects, inputSelectionRect, measureCaret, measuringContext, rangeHighlights } from './caret-overlay.js';
import { rangeRectsIn } from '../../util/selection-rects.js';
import { ancestorShell, canvasAncestors } from './custom-props.js';
import { createTokenCollector, meets, splitCompounds } from './css-shake.js';
import { HAS_ATTR, lostName, parseRules, skipParens, splitSelectorList } from './css-rewrite.js';
import { inlineCssUrls } from './inline-resources.js';
import { hasTokens } from '../../util/selector-rewrite.js';
import { applyScrollState, hasBarGutter, listboxThumb, scrollFacts } from './scroll-emulation.js';
import { appendWithStubs, buildShell, shellFactsOf, shellNeedsBox, siblingStub } from './shells.js';
import {
  LEAF_TAGS, addUnsupported, applyInteractionClasses, cleanAttributes, elementPath, freezeAnimations, inTopLayer, interactionContext, isPending, markPending, syncNodeState, topLayerIn, usedColorScheme,
} from './state-sync.js';
import { placeholderElement } from './placeholder.js';
import { addUseTargets, svgContentMask } from './svg-refs.js';
import { appendInlineStyle, setInlineStyle } from './inline-style.js';
import { compositeOver, createSelectionPainter, solidBackdrop } from './selection-paint.js';
import { currentEngine } from '../../util/engine.js';
import { engineSkins } from './engine-skins.js';
import { shadowRootOf } from '../../util/shadow-roots.js';

/** @typedef {import('../../contracts/types.js').CaptureRequest} CaptureRequest */
/** @typedef {import('../../contracts/types.js').HicEnv} HicEnv */
/** @typedef {import('../../contracts/types.js').Rect} Rect */
/** @typedef {import('../../contracts/types.js').TailMemo} TailMemo */
/** @typedef {import('../../contracts/types.js').UnsupportedEntry} UnsupportedEntry */
/** @typedef {import('./css-shake.js').ShakeTokens} ShakeTokens */
/** @typedef {import('../../contracts/types.js').LostRule} LostRule */

/**
 * @typedef {Object} CloneResult
 * @property {Element} root        the div.hic-root with shells + drawable clone
 * @property {number} nodes        elements of the drawable subtree the full clone stands for (pruned subtrees are counted)
 * @property {UnsupportedEntry[]} unsupported
 * @property {boolean} complete
 * @property {ShakeTokens} tokens
 * @property {{x: number, y: number, width: number, height: number}} frame  the laid-out frame in the drawable's border-box coordinates (border box + ink)
 * @property {{x: number, y: number}|null} layoutOffset  border box of the drawable inside the layer
 * @property {{rect: Rect, color: string}|null} caret
 * @property {string} extraCss     per-capture rules (scroll markers, the selection wrapper) that go after the shaken sheet
 * @property {CSSStyleDeclaration} layerStyle  computed style of the layer element: the source of the custom properties the root inherits
 * @property {Element[]} scrollers  elements of the clone that scroll (CaptureResult.scrollers)
 * @property {HTMLElement|null} cover  the scroller's clone of a cover tile (CaptureRequest.scroll shape 'cover'): its background is the first fill
 */

/** Thrown when the drawable has more nodes than the absolute budget; capture turns it into a placeholder. */
export class BudgetExceeded extends Error {
  /** @param {number} nodes */
  constructor(nodes) { super(`node budget exceeded (${nodes} nodes)`); this.nodes = nodes; }
}

const SKIP = new Set(['script', 'style', 'link', 'noscript', 'template', 'meta', 'title', 'base', 'source', 'track', 'datalist']);
const NO_PRUNE_DISPLAY = /^(inline|contents|none|ruby|table-|inline-)/;
const WINDOW_CHILDREN = 40;
const INHERITED = [
  'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch', 'font-variant', 'font-kerning', 'font-feature-settings', 'font-variation-settings', 'font-optical-sizing',
  'font-size-adjust', 'font-synthesis', 'line-height', 'letter-spacing', 'word-spacing', 'text-align', 'text-align-last', 'text-indent', 'text-transform', 'text-shadow', 'text-rendering',
  'text-wrap', 'white-space', 'word-break', 'overflow-wrap', 'hyphens', 'tab-size', 'direction', 'writing-mode', 'text-orientation', 'quotes', 'list-style', 'accent-color', 'color-scheme',
  'visibility', 'border-collapse', 'border-spacing', 'empty-cells', 'caption-side', 'image-rendering', 'forced-color-adjust', 'print-color-adjust', 'paint-order',
];
// not copied although inherited: computed values that resolved `currentcolor` or `auto` (-webkit-text-fill-color, caret-color, fill, stroke, cursor) would freeze the root's colour for every descendant.
/** The root stands for html and body, whose box properties must not apply to the content. */
const ROOT_NEUTRAL = 'display:block!important;position:relative!important;box-sizing:border-box!important;margin:0!important;border:0!important;min-width:0!important;min-height:0!important;'
  + 'max-width:none!important;max-height:none!important;overflow:hidden!important;background:none!important;box-shadow:none!important;transform:none!important;filter:none!important;'
  + 'opacity:1!important;outline:none!important;float:none!important;inset:auto!important;contain:none!important;aspect-ratio:auto!important;border-radius:0!important;clip-path:none!important;mask:none!important;';

/** @param {number} v @returns {string} */
const n3 = (v) => String(+v.toFixed(3));

/**
 * A length below this many css px reaches the clone to 0.001 px: the CSSOM serialises a length with 6 significant digits (Chromium 155: `height:1024.771px` reads back
 * `1024.77px`), and 0.01 px is more than a LayoutUnit at DPR 2 (1/128 px) and 3 (1/192 px). A taller spacer is written in two parts that are each exact (spacerHeight).
 */
const EXACT_MAX = 1000;

/**
 * PURE. A live length measured from client rects (css px), on the live layout's grid: Blink lays out in LayoutUnits of 1/64 DEVICE pixel (1/(64 dpr) css px), and a client
 * rect is a float, so a difference of two far-off edges (a merged spacer run 5000 px down the page) carries ~0.1 LayoutUnit of noise. A value within 0.2 LayoutUnit of the
 * grid is put on it; anything else (another grid, a scaled layer) is left alone.
 * @param {number} v css px @param {number} dpr @returns {number}
 */
export function onLiveGrid(v, dpr) {
  const g = 64 * (dpr > 0 ? dpr : 1);
  const n = Math.round(v * g);
  return Math.abs(v * g - n) < 0.2 ? n / g : v;
}

/**
 * PURE. A live length (css px) as it is written into the clone so that the engine lays it out at the live length again. The engine converts a length to LayoutUnits by
 * TRUNCATION (Chromium 155: `height:20.078px` lays out as 20.0625 px at DPR 1, 1284/64; 20.079px as 20.078125), so the length is rounded UP: to 0.001 px below
 * EXACT_MAX, where the excess stays under one LayoutUnit at any scale below 15 and the clone gets the live LayoutUnit exactly; above it to the 6 significant digits the
 * CSSOM keeps (0.01 px at 1000-9999: at least the live length, at most 0.01 px more). Rounded to the nearest 0.001 instead (the old n3), a spacer standing for pruned rows
 * came out one LayoutUnit short whenever the rounding went down, and every row after it moved: tiles and scroll compositor pages prune different rows, so the same row
 * landed a device pixel apart between a composed frame and the settled tile (headless Chrome, DPR 2 and 3).
 * @param {number} v css px @returns {string}
 */
export function layoutPx(v) {
  const d = v > 0 ? Math.max(0, Math.min(3, 5 - Math.floor(Math.log10(v)))) : 3;
  const k = 10 ** d;
  return String(Math.ceil(v * k - 1e-6) / k);
}

/**
 * PURE. The declarations that give a spacer the border-box height `h` (css px, on the live grid) to the LayoutUnit, as [property, value] pairs (each `!important`).
 * Below EXACT_MAX: `height`. From EXACT_MAX on, a single length would lose its last digits in the CSSOM, so the height is split into whole thousands of px (exact at any
 * magnitude) and the rest below EXACT_MAX, written as padding of a content box without border (a spacer paints nothing). A spacer of `display: table` is laid out as a
 * block: a table sizes its height as a border box and drops its padding when its borders collapse. A spacer is a size-, layout- and paint-contained, hidden box with a
 * fixed width and height, so a block box takes the place of the table's box. From 0.1.0-preview.9 to 0.1.0-preview.16 a taller box was not replaced by a spacer: it was cloned
 * with all its children, so a long table or section out of view stayed in every tile of a large drawable (F4 at 2,000 elements: every row of its table and form).
 * @param {number} h css px @param {string} [display]  computed display of the element the spacer stands for
 * @returns {Array<[string, string]>}
 */
export function spacerHeight(h, display = 'block') {
  if (!(h >= EXACT_MAX)) return [['height', `${layoutPx(h)}px`]];
  const whole = Math.floor(h / EXACT_MAX) * EXACT_MAX;
  /** @type {Array<[string, string]>} */
  const out = display === 'table' ? [['display', 'block']] : [];
  out.push(['box-sizing', 'content-box'], ['border', '0'], ['padding', `${layoutPx(h - whole)}px 0px 0px`], ['height', `${whole}px`]);
  return out;
}

/**
 * @typedef {Object} Ctx
 * @property {HicEnv} env
 * @property {CaptureRequest} req
 * @property {Document} doc  inert document that owns the clone
 * @property {import('../../contracts/types.js').LiveLayer} layer
 * @property {Element} drawable
 * @property {Set<Element>} drawables
 * @property {UnsupportedEntry[]} unsupported
 * @property {import('./css-shake.js').TokenCollector} tokens
 * @property {import('./state-sync.js').InteractionContext} ix
 * @property {Set<Element>|null} animated
 * @property {import('./scroll-emulation.js').ScrollSink} scroll
 * @property {Rect|null} keep  damage prune region in the drawable frame
 * @property {number} nodes
 * @property {number} absolute
 * @property {boolean} fold  pruned spacer runs may be merged (no selector depends on sibling positions, or `local` says where they do)
 * @property {boolean} trunc  trailing children below the keep region may be left out (fold, and no :has() selector)
 * @property {import('./css-shake.js').Structure|null} local  the CSS has selectors that depend on sibling positions: what a container's children allow there (siblingRules); null = it has none
 * @property {Set<Element>} topLayer  elements of the drawable (in its own tree scope) rendered in the top layer
 * @property {Node} scope  tree scope of the drawable (document or the canvas's shadow root): elements of other scopes are inside shadow trees of the drawable
 * @property {number} shift  css px by which the descendants of CaptureRequest.scroll.el appear moved in the clone (live scrollTop - rendered scrollTop): live rects are shifted by it before a prune test
 * @property {number} shiftX  the same along x (live scrollLeft - rendered scrollLeft)
 * @property {PageSelection|null} selection  the page text selection recoloured inside the clone, or null (no selection here, or it is drawn as overlay rectangles)
 * @property {import('./selection-paint.js').SelectionPainter|null} painter  selection colours of this capture (created on first use)
 * @property {(el: Element, sized?: boolean) => Rect|null} frame  LiveLayer.frameRect of the elements of this drawable, with the drawable-level reads made once (LiveLayer.frameMeasurer)
 * @property {Element[]} scrollers  cloned elements with overflow to scroll (CloneResult.scrollers)
 * @property {HTMLElement|null} cover  CloneResult.cover
 * @property {readonly LostRule[]} lost  CssBundle.lost
 * @property {{runs: import('./webkit-baseline.js').TextRun[], boxes: import('./webkit-boxes.js').BoxEntry[]}|null} lines  what the baselines of a WebKit picture are set from (webkit-baseline.js); null elsewhere
 * @property {Map<string, number>} lostSets  the sets of values written so far (fillLost): declarations -> the token of data-hic-lost
 */

/**
 * @typedef {Object} PageSelection
 * @property {Range} range  the live selection range
 * @property {number} k  client px per drawable css px (a scaled ancestor of the layer)
 * @property {Rect} frame  the drawable's border box in its own frame
 * @property {{range: Range, el: Element}[]} fallback  selected text that is not wrapped: drawn as overlay rectangles
 * @property {boolean} wrapped  at least one wrapper was written (its rule goes into extraCss once)
 * @property {{rects: Rect[], el: Element, background: string, content: number}[]} parts  the wrapped parts in document order (their line fragments in the drawable frame)
 */

/**
 * The INHERITABLE line-height of the layer: a unitless number stays a number. computedStyleMap reports it directly; engines without it (Gecko 155) read the
 * layer's ::after, whose font-size is 200 % (layer-style.js): it is twice the layer's px value only when the line-height is a number.
 * @param {Element} el @param {CSSStyleDeclaration} cs @returns {string}
 */
function lineHeightOf(el, cs) {
  if (el.computedStyleMap) return String(el.computedStyleMap().get('line-height'));
  const own = cs.getPropertyValue('line-height');
  const px = Number.parseFloat(own), size = Number.parseFloat(cs.getPropertyValue('font-size'));
  if (!(px > 0) || !(size > 0) || !own.endsWith('px')) return own;
  const pseudo = Number.parseFloat((el.ownerDocument.defaultView ?? window).getComputedStyle(el, '::after').getPropertyValue('line-height'));
  return Math.abs(pseudo - 2 * px) < 0.02 ? n3(px / size) : own;
}

/** @param {Element} el @param {CSSStyleDeclaration} cs @returns {string} inherited text properties of the layer as an inline style */
function inheritedStyle(el, cs) {
  let s = '';
  for (const p of INHERITED) {
    // a unitless line-height is inherited as a NUMBER (each descendant scales it by its own font-size); getComputedStyle would resolve it to px for the root
    const v = p === 'line-height' ? lineHeightOf(el, cs)
      : p === 'color-scheme' ? usedColorScheme(el.ownerDocument, cs.getPropertyValue(p)) : cs.getPropertyValue(p);
    if (v) s += `${p}:${v};`;
  }
  return s;
}

/** @param {Document} live @param {Element} root */
function copyRootAttributes(live, root) {
  const classes = new Set(['hic-root']);
  for (const host of [live.documentElement, live.body]) {
    if (!host) continue;
    for (const a of Array.from(host.attributes)) {
      if (a.name === 'class') for (const c of a.value.split(/\s+/)) { if (c) classes.add(c); } else if (a.name !== 'style' && a.name !== 'id' && !a.name.startsWith('on')) root.setAttribute(a.name, a.value);
    }
  }
  root.setAttribute('class', [...classes].join(' '));
}

/**
 * The language of a canvas in a shadow tree, for the clone root, as the browser decides it: the shells of the clone stop at the shadow root and the root copies
 * the lang of <html> and <body>, while the browsers differ on what a shadow tree inherits (measured 2026-11-10: Chrome the language of the host and above, as the
 * HTML spec says; Safari only that of <html>; Firefox none). So the candidates found above the host are asked to the canvas itself, nearest first (`:lang()`
 * matches what the browser computes for it), and none matching makes the language unknown. null: the canvas is not in a shadow tree, or a lang inside its own tree
 * decides (a shell carries it).
 * @param {Window} win @param {Element} canvas @returns {string|null}
 */
function shadowLanguageOf(win, canvas) {
  let top = canvas;
  for (let el = /** @type {Element|null} */ (canvas); el; el = el.parentElement) {
    if (el.hasAttribute('lang')) return null;
    top = el;
  }
  const host = /** @type {ShadowRoot} */ (top.getRootNode()).host;
  if (!host) return null;
  for (let el = /** @type {Element|null} */ (host); el; el = el.parentElement ?? /** @type {ShadowRoot} */ (el.getRootNode()).host ?? null) {
    const lang = el.getAttribute('lang');
    if (!lang) continue;
    try { if (canvas.matches(`:lang(${/** @type {Window & typeof globalThis} */ (win).CSS.escape(lang)})`)) return lang; } catch { /* a value :lang() cannot take */ }
  }
  return '';
}

/** @param {Ctx} ctx @param {Element} src @param {string} feature @param {string} message @returns {Element} */
function placeholderFor(ctx, src, feature, message) {
  const size = ctx.layer.borderBoxSize(src) ?? { width: 0, height: 0 };
  const path = elementPath(src);
  return placeholderElement(ctx.doc, { feature, message, path }, size);
}

/**
 * @param {Ctx} ctx @param {Element} src @param {Rect} r @param {string} [display]  computed display of `src` (spacerHeight)
 * @returns {Element} invisible same-size stand-in; keeps tag, id, class and inline style so selectors, margins and
 * grid placement still apply (without its id, a `#bar{grid-column:1/-1}` spacer took one cell and every later grid item moved: a list's column showed the side panel)
 */
function spacerFor(ctx, src, r, display) {
  const sp = ctx.doc.importNode(src, false);
  cleanAttributes(sp);
  sp.setAttribute('data-hic-sp', '');
  const dpr = ctx.env.window.devicePixelRatio;
  const height = spacerHeight(onLiveGrid(r.height, dpr), display).map(([p, v]) => `${p}:${v}!important`).join(';');
  appendInlineStyle(sp, `width:${layoutPx(onLiveGrid(r.width, dpr))}px!important;${height}`);
  ctx.tokens.add(sp);
  return sp;
}

/**
 * @param {Ctx} ctx @param {Element} k @param {Rect|null} window  extra keep region for children of a long scroller @param {CSSStyleDeclaration} cs  computed style of `k`
 * @returns {{r: Rect, cs: CSSStyleDeclaration}|null} set when `k` can be replaced by a spacer
 */
function spacerInfo(ctx, k, window, cs) {
  // the style test first: it is cheaper than the frame rect, and rows of inline content (never spacers) are common in large drawables
  const position = cs.position;
  if (NO_PRUNE_DISPLAY.test(cs.display) || position === 'absolute' || position === 'fixed' || position === 'sticky' || cs.transform !== 'none') return null;
  // a rect without area is never a spacer: the laid-out test is left to its size
  const live = ctx.frame(k, true);
  const r = live && (ctx.shift || ctx.shiftX) ? { x: live.x + ctx.shiftX, y: live.y + ctx.shift, width: live.width, height: live.height } : live;
  if (!r || r.width <= 0 || r.height <= 0) return null;
  if ((!ctx.keep || intersectRect(r, ctx.keep)) && (!window || intersectRect(r, window))) return null;
  if (ctx.ix.focusWithin.has(k) || k.contains(ctx.drawable)) return null;
  return { r, cs };
}

/**
 * A run of adjacent, equally wide block spacers in a block-flow parent becomes one spacer (measured: the SVG shrinks several times). Only where no selector counts the
 * siblings (ctx.fold, and siblingRules for the container): a merged run shifts :nth-child parity and sibling combinators of the rows behind it.
 * @typedef {{el: HTMLElement, tag: string, x: number, y: number, width: number, same?: string}} SpacerRun  `same`: SiblingRules.same of its first child
 */

/** block spacers that may be merged: list items are not, every one counts in the list numbering */
const MERGEABLE = /^(block|flow-root|flex|grid)$/;
/** @param {CSSStyleDeclaration} cs @returns {boolean} the element increments no counter (a merged run would number what follows differently) */
const countsNothing = (cs) => cs.counterIncrement === 'none' || cs.counterIncrement === '';

/**
 * @param {SpacerRun|null} run @param {Element} k @param {{r: Rect, cs: CSSStyleDeclaration}} info @param {number} dpr
 * @returns {boolean} true when `k` was folded into the run
 */
function extendRun(run, k, info, dpr) {
  if (!run || run.tag !== k.localName || !MERGEABLE.test(info.cs.display) || !countsNothing(info.cs)) return false;
  if (Math.abs(info.r.x - run.x) > 0.5 || Math.abs(info.r.width - run.width) > 0.5 || info.r.y < run.y) return false;
  for (const [p, v] of spacerHeight(onLiveGrid(info.r.y + info.r.height - run.y, dpr))) run.el.style.setProperty(p, v, 'important');
  run.el.style.setProperty('margin-bottom', info.cs.marginBottom, 'important');
  return true;
}

/** @param {Ctx} ctx @param {Element} src @param {CSSStyleDeclaration} [known]  computed style of `src`, when the caller has it @returns {Element|null} */
function cloneElement(ctx, src, known) {
  const ln = src.localName;
  if (src.hasAttribute(MARK.NODE_ATTR)) return null;
  // top-layer elements of the drawable's own tree were found by one query per capture; an element of a shadow tree is asked directly
  const scoped = src.getRootNode() === ctx.scope;
  // script/style/link/template never render but they count for :nth-child and sibling combinators: an attribute-only display:none stand-in keeps the indices
  if (SKIP.has(ln) || (scoped ? ctx.topLayer.has(src) : inTopLayer(src))) return siblingStub(ctx.doc, src);
  const html = /** @type {HTMLElement} */ (src);
  // the inline style is read only where there is one (the attribute reflects every CSSOM write): reading `style` builds a declaration object per element
  if (html.hidden || (src.hasAttribute('style') && html.style?.display === 'none')) {
    const stub = ctx.doc.importNode(src, false);
    cleanAttributes(stub);
    setInlineStyle(stub, 'display:none!important');
    ctx.nodes++;
    return stub;
  }
  let clone = ctx.doc.importNode(src, false);
  cleanAttributes(clone);
  // one computed-style object per element, shared with the state sync (WebKit's shadow rewrite, the engines bundle's control skins)
  const cs = known ?? ctx.env.window.getComputedStyle(src);
  const ok = syncNodeState(ctx.env, src, clone, ctx.req, ctx.unsupported, cs);
  ctx.nodes++;
  if (ok === false) {
    const e = ctx.unsupported[ctx.unsupported.length - 1];
    return placeholderFor(ctx, src, e.feature, e.message);
  }
  const replaced = ok !== true;
  if (replaced) clone = /** @type {Element} */ (ok);
  if (ctx.lost.length) fillLost(ctx, src, clone, cs);
  applyInteractionClasses(src, clone, ctx.ix);
  if (!replaced && (!scoped || styledByShadow(src))) inlineComputed(src, clone, cs);
  if (src.namespaceURI === 'http://www.w3.org/2000/svg') svgContentMask(src, clone, cs, ctx.req.resources);
  // Chromium's SVG image renderer skips the backdrop-filter of an element that paints nothing of its own (measured, 157: an invert over the drawable's background
  // left it as it was); a transparent background layer paints nothing and is enough. The drawable's own backdrop-filter is applied by the draw.
  if (src !== ctx.drawable && (cs.backdropFilter ?? 'none') !== 'none' && cs.backgroundImage === 'none') appendInlineStyle(clone, 'background-image:linear-gradient(#0000,#0000)!important');
  // backdrop of the optimistic text overlay (text-overlay.js): the field without its text
  if (src === ctx.req.hideText) appendInlineStyle(clone, 'color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important');
  // a page of the scroll compositor: pinned (sticky) elements are drawn from their own tile
  if (ctx.req.scroll?.hide.includes(src)) {
    appendInlineStyle(clone, 'visibility:hidden!important');
    clone.setAttribute('data-hic-hide', '');
  }
  // a rounded scroller: square corners (the compositor clips to the rounded port itself), or its backdrop (the content hidden)
  if (ctx.req.scroll?.el === src && ctx.req.scroll.shape === 'square') appendInlineStyle(clone, 'border-radius:0!important');
  if (ctx.req.scroll?.el === src && (ctx.req.scroll.shape === 'backdrop' || ctx.req.scroll.shape === 'cover')) clone.setAttribute('data-hic-hide', '');
  // the compositor's cover check: the scroller's background in one colour (anything else on its port is painted by something else)
  if (ctx.req.scroll?.el === src && ctx.req.scroll.shape === 'cover') { appendInlineStyle(clone, `background:${ctx.req.scroll.fills?.[0]}!important`); ctx.cover = /** @type {HTMLElement} */ (clone); }
  if (ctx.animated?.has(src)) freezeAnimations(src, /** @type {HTMLElement} */ (clone));
  ctx.tokens.add(clone);
  if (ctx.lines && (ln === 'svg' || src.namespaceURI !== 'http://www.w3.org/2000/svg')) ctx.lines.boxes.push({ src, clone, cs, shift: ctx.shift, shiftX: ctx.shiftX });
  if (!replaced && !LEAF_TAGS.has(ln)) cloneChildren(ctx, src, clone, cs);
  maybeScroll(ctx, src, clone, cs);
  return clone;
}

/** form controls whose text or options scroll inside them whatever their computed overflow says */
const OWN_SCROLLERS = new Set(['input', 'textarea', 'select']);

/** @param {Ctx} ctx @param {Element} src @param {Element} clone @param {CSSStyleDeclaration} cs  computed style of `src` */
function maybeScroll(ctx, src, clone, cs) {
  const over = ctx.req.scroll?.el === src ? ctx.req.scroll : null;
  // overflow visible on both axes: not a scroll container, so its scroll offsets are 0 and nothing of it is scrollable (scrollFacts would answer null). The computed style
  // is a cheaper read than the four scroll metrics, and it is the answer for most elements.
  if (!over && cs.overflowX === 'visible' && cs.overflowY === 'visible' && !OWN_SCROLLERS.has(src.localName)) return;
  if (!(src.scrollTop || src.scrollLeft || src.scrollHeight > src.clientHeight || src.scrollWidth > src.clientWidth) && !hasBarGutter(src, cs)) return;
  // a candidate of the scroll compositor's planning ahead (store.scrollWarm); the reads are the ones just made
  if (!over && !OWN_SCROLLERS.has(src.localName) && ((/^(auto|scroll)$/.test(cs.overflowY) && src.scrollHeight > src.clientHeight + 1) || (/^(auto|scroll)$/.test(cs.overflowX) && src.scrollWidth > src.clientWidth + 1))) ctx.scrollers.push(src);
  const live = scrollFacts(src, cs);
  const f = over ? { ...(live ?? { sL: src.scrollLeft, gv: 0, gh: 0, scrollableY: true, scrollableX: false, styled: false }), ...(over.x ? { sL: over.top, sT: src.scrollTop } : { sT: over.top }) } : live;
  if (src.localName === 'select') listboxThumb(src, /** @type {HTMLElement} */ (clone), cs, f?.sT ?? src.scrollTop);
  if (!f) return;
  const res = applyScrollState(ctx.env, src, /** @type {HTMLElement} */ (clone), ctx.req, ctx.scroll, f);
  if (res.pending) markPending(ctx.unsupported);
  for (const x of res.failed) addUnsupported(ctx.unsupported, src, x.error.feature, x.error.message, x.error.hint);
}

/** @param {Ctx} ctx @param {Element} src @param {Element} clone @param {CSSStyleDeclaration} cs  computed style of `src` */
function cloneChildren(ctx, src, clone, cs) {
  if (ctx.nodes > ctx.absolute) throw new BudgetExceeded(ctx.nodes);
  /** @type {Rect|null} */
  let window = null;
  const over = ctx.req.scroll?.el === src ? ctx.req.scroll : null;
  if (src.childElementCount > WINDOW_CHILDREN && src.scrollHeight + src.scrollWidth > src.clientHeight + src.clientWidth) {
    const r = ctx.frame(src);
    if (r) window = inflateRect({ x: r.x + (over ? 0 : ctx.shiftX), y: r.y + (over ? 0 : ctx.shift), width: r.width, height: r.height }, Math.max(r.width, r.height) * 0.6);
  }
  // a page of the scroll compositor renders `src` at another offset: its descendants appear moved by the difference
  const { shift, shiftX } = ctx;
  if (over?.x) ctx.shiftX = src.scrollLeft - over.top;
  else if (over) ctx.shift = src.scrollTop - over.top;
  try {
    cloneChildList(ctx, src, clone, window, cs);
  } finally {
    ctx.shift = shift;
    ctx.shiftX = shiftX;
  }
}

/**
 * @typedef {Object} SiblingRules  what the selectors that count siblings (Structure) allow among the children of one container
 * @property {boolean} fold  spacer runs may be merged here
 * @property {((el: Element) => string)|null} same  with `fold`: only children with the same value are merged into one run (the sibling combinators that reach this
 *   container tell them apart); null = any
 * @property {boolean} trunc  trailing children may be left out here
 * @property {Element|null} last  the last element child: never merged into a run (it stays the :last-child, and the container never comes down to one child)
 */

/**
 * A container's children against the selectors that count siblings. A selector reaches the container when its children, taken together, have every type, id and
 * class the selector's compounds need (Need admits more than the compound matches, so no container a selector does reach is missed), and the container has what the
 * compound before a child combinator needs.
 *  - :nth-child(), :nth-of-type(): no run is merged (the index of what follows would change); trailing children may be left out (nothing before them counts them).
 *  - :nth-last-child(), :nth-last-of-type(), :last-of-type, :only-of-type: neither.
 *  - `+`, `~` between compounds of type, id and class selectors: a run is merged of children that are the same to each of them (both or neither meet its left
 *    compound, both or neither its right one): the run's first spacer then stands for every one of them, before and after it. Other compounds (an attribute,
 *    a state, :first-child): no run. Trailing children may be left out.
 * A container with a shadow root, or a slot, keeps every child: its flattened children are not the siblings a selector sees.
 * @param {import('./css-shake.js').Structure} st @param {Element} src @param {Node[]} kids
 * @returns {SiblingRules}
 */
function siblingRules(st, src, kids) {
  /** @type {Element|null} */
  let last = null;
  for (let i = kids.length; i-- && !last;) if (kids[i].nodeType === 1) last = /** @type {Element} */ (kids[i]);
  if (shadowRootOf(src) || src.localName === 'slot') return { fold: false, same: null, trunc: false, last };
  const tags = new Set(), classes = new Set(), ids = new Set();
  let seen = '';
  for (const k of kids) {
    if (k.nodeType !== 1) continue;
    const el = /** @type {Element} */ (k);
    tags.add(el.localName.toLowerCase());
    if (el.id) ids.add(el.id);
    const cls = el.getAttribute('class');
    if (cls && cls !== seen) { seen = cls; for (const c of cls.split(/\s+/)) if (c) classes.add(c); }
  }
  /** @param {import('./css-shake.js').Need} n */
  const among = (n) => (n.tag === null || tags.has(n.tag)) && (n.id === null || ids.has(n.id)) && n.classes.every((c) => classes.has(c));
  /** @param {import('./css-shake.js').Anchor} a */
  const reaches = (a) => among(a.child) && (!a.prev || among(a.prev)) && (!a.parent || meets(a.parent, src));
  const back = st.back.some(reaches);
  let fold = !back && !st.nth.some(reaches);
  /** @type {import('./css-shake.js').Need[]} */
  const tell = [];
  if (fold) {
    for (const a of st.sibling) {
      if (!reaches(a)) continue;
      if (!a.exact) { fold = false; break; }
      tell.push(/** @type {import('./css-shake.js').Need} */ (a.prev), a.child);
    }
  }
  const same = fold && tell.length ? (/** @type {Element} */ el) => { let key = ''; for (const n of tell) key += meets(n, el) ? '1' : '0'; return key; } : null;
  return { fold, same, trunc: !back, last };
}

/** a container whose children are laid out one under the other, their vertical margins collapsing */
const BLOCK_FLOW = /^(block|list-item|flow-root)$/;
const num = (/** @type {string} */ v) => Number.parseFloat(v) || 0;

/**
 * The margin of `el` at its top (or bottom) edge joined with those of the descendants that collapsed through it. A first (last) in-flow block-level child whose
 * border edge lies on its parent's has its margin outside the parent, joined with the parent's own: the largest positive one plus the most negative one. The
 * edges tell (no reading of what stops a margin: a border, a padding, a formatting context of its own, clearance all leave the child's edge off the parent's
 * unless its margin is zero). A spacer has no descendants, so it is given this margin itself.
 * @param {Ctx} ctx @param {Element} el @param {boolean} top
 * @returns {number} css px
 */
function throughMargin(ctx, el, top) {
  const win = ctx.env.window;
  let pos = 0, neg = 0;
  /** @type {Element|null} */
  let cur = el;
  let r = ctx.frame(el, true);
  for (let depth = 0; cur && r && depth < 16; depth++) {
    const m = num(top ? win.getComputedStyle(cur).marginTop : win.getComputedStyle(cur).marginBottom);
    if (m > pos) pos = m; else if (m < neg) neg = m;
    /** @type {Element|null} */
    let child = top ? cur.firstElementChild : cur.lastElementChild;
    /** @type {CSSStyleDeclaration|null} */
    let cs = null;
    for (; child; child = top ? child.nextElementSibling : child.previousElementSibling) {
      cs = win.getComputedStyle(child);
      if (cs.display !== 'none' && cs.position !== 'absolute' && cs.position !== 'fixed' && cs.float === 'none') break;
    }
    if (!child || !cs || NO_PRUNE_DISPLAY.test(cs.display)) break;
    /** @type {Rect|null} */
    const cr = ctx.frame(child, true);
    if (!cr || Math.abs(top ? cr.y - r.y : cr.y + cr.height - r.y - r.height) > 0.01) break;
    cur = child;
    r = cr;
  }
  return pos + neg;
}

/** @param {HTMLElement} sp @param {'margin-top'|'margin-bottom'} side @param {number} v css px @param {number} dpr */
const setMargin = (sp, side, v, dpr) => sp.style.setProperty(side, `${layoutPx(onLiveGrid(v, dpr))}px`, 'important');

/** @param {Ctx} ctx @param {Element} src @param {Element} clone @param {Rect|null} window @param {CSSStyleDeclaration} srcStyle  computed style of `src` */
function cloneChildList(ctx, src, clone, window, srcStyle) {
  /** @type {SpacerRun|null} */
  let run = null;
  const prune = !!(ctx.keep || window);
  const blockParent = ctx.fold && prune && /^(block|list-item|flow-root|flex|grid)$/.test(srcStyle.display);
  const kids = flatChildren(src);
  /** @type {SiblingRules|null} read when a run could be merged or the tail left out, in a clone whose CSS counts siblings */
  let rules = null;
  const rulesOf = () => (rules ??= siblingRules(/** @type {import('./css-shake.js').Structure} */ (ctx.local), src, kids));
  const cut = ctx.trunc && ctx.keep && !window && kids.length > TRUNC_MIN_CHILDREN && (!ctx.local || rulesOf().trunc) ? truncation(ctx, src, kids) : null;
  const end = cut ? cut.index : kids.length;
  // A pruned child's descendants are gone, and with them the margins that collapsed through it: a group whose first row has a top margin stood that margin lower
  // than its spacer does, and everything after it with it (measured: a 10 px margin, a tile 10 px off). In a block flow the live boxes say what the gap was: a
  // spacer takes as its top margin the live gap to the box before it when that is more than its own margin (the gap is the larger of the two margins that
  // meet there, so the gap as one of them gives the gap), the spacer before a kept child takes the gap as its bottom margin, and a spacer that is the first or
  // the last child takes the margin that reached its edge (throughMargin). Margins that overlap (a gap under the spacer's own margin) are left as they are.
  const flow = prune && BLOCK_FLOW.test(srcStyle.display) && srcStyle.writingMode === 'horizontal-tb';
  const dpr = ctx.env.window.devicePixelRatio;
  /**
   * @type {{live: Element, bottom: number|null, sp: HTMLElement|null, cs: CSSStyleDeclaration|null}|null} the in-flow block-level child before this one: its live
   * bottom edge (read when asked) and, for a spacer, its element and the computed style its bottom margin is read from (only where a gap asks for it: rows that
   * touch cost no style read)
   */
  let above = null;
  let inFlow = 0;
  const bottomOf = (/** @type {NonNullable<typeof above>} */ a) => (a.bottom ??= (() => { const r = ctx.frame(a.live, true); return r ? r.y + r.height : NaN; })());
  for (let i = 0; i < end; i++) {
    const k = kids[i];
    if (k.nodeType === 3) {
      const text = /** @type {Text} */ (k).data;
      if (/\S/.test(text)) { run = null; above = null; inFlow++; }
      if (ctx.selection && appendSelectedText(ctx, src, /** @type {Text} */ (k), clone)) continue;
      const copy = clone.appendChild(ctx.doc.createTextNode(text));
      if (ctx.lines && /\S/.test(text)) ctx.lines.runs.push({ node: /** @type {Text} */ (k), src, cs: srcStyle, text: copy, shift: ctx.shift });
      continue;
    }
    if (k.nodeType !== 1) continue;
    const el = /** @type {Element} */ (k);
    if (ctx.drawables.has(el)) {
      run = null;
      above = null;
      inFlow++;
      const size = ctx.layer.borderBoxSize(el);
      if (size) {
        const sp = spacerFor(ctx, el, { x: 0, y: 0, width: size.width, height: size.height });
        sp.setAttribute('class', `${sp.getAttribute('class') ?? ''} ${MARK.CLS_NESTED}`.trim());
        clone.appendChild(sp);
        ctx.nodes += 1;
      }
      continue;
    }
    const cs = prune && !SKIP.has(el.localName) ? ctx.env.window.getComputedStyle(el) : undefined;
    const info = cs ? spacerInfo(ctx, el, window, cs) : null;
    if (info) {
      ctx.nodes += 1 + el.getElementsByTagName('*').length;
      // with selectors that count siblings: only where they allow it, never the last child, and only what is the same to the sibling combinators as the run's first
      /** @type {SiblingRules|null} */
      const local = ctx.local && run ? rulesOf() : null;
      // (a spacer is a block-level box in the flow, or it would not be one: spacerInfo)
      const top = info.r.y - ctx.shift, bottom = top + info.r.height;
      if (blockParent && (!local || (local.fold && el !== local.last && (!local.same || local.same(el) === run?.same))) && extendRun(run, el, info, dpr)) {
        if (above) { above.live = el; above.bottom = bottom; above.cs = info.cs; }
        continue;
      }
      const sp = /** @type {HTMLElement} */ (spacerFor(ctx, el, info.r, info.cs.display));
      clone.appendChild(sp);
      if (flow) {
        const gap = above ? top - bottomOf(above) : inFlow ? NaN : throughMargin(ctx, el, true);
        // (more than both margins that meet there as the clone has them: its own, and that of the box above, a spacer's or a kept child's own)
        if (gap > 0.01 && gap > num(info.cs.marginTop) + 0.01 && (!above || gap > num((above.cs ?? ctx.env.window.getComputedStyle(above.live)).marginBottom) + 0.01)) setMargin(sp, 'margin-top', gap, dpr);
        above = { live: el, bottom, sp, cs: info.cs };
        inFlow++;
      }
      run = blockParent && MERGEABLE.test(info.cs.display) && countsNothing(info.cs) ? { el: sp, tag: el.localName, x: info.r.x, y: info.r.y, width: info.r.width } : null;
      if (run && ctx.local) { const r = rulesOf(); if (!r.fold) run = null; else if (r.same) run.same = r.same(el); }
      continue;
    }
    run = null;
    if (flow && cs) {
      // out of the flow, or no box: the boxes around it meet as if it were not there; a box that is not block-level starts a line
      const out = cs.display === 'none' || cs.position === 'absolute' || cs.position === 'fixed' || cs.float !== 'none';
      if (!out) {
        if (NO_PRUNE_DISPLAY.test(cs.display)) above = null;
        else {
          if (above?.sp && above.cs) { const r = ctx.frame(el, true); const gap = r ? r.y - bottomOf(above) : NaN; if (gap > 0.01 && gap > num(above.cs.marginBottom) + 0.01 && gap > num(cs.marginTop) + 0.01) setMargin(above.sp, 'margin-bottom', gap, dpr); }
          above = { live: el, bottom: null, sp: null, cs: null };
        }
        inFlow++;
      }
    } else above = null;
    const c = cloneElement(ctx, el, cs);
    if (c) clone.appendChild(c);
  }
  // a spacer that is the last child: the margin that reached its bottom edge through its descendants
  if (flow && !cut && above?.sp && above.cs) { const through = throughMargin(ctx, above.live, false); if (through > 0.01 && through > num(above.cs.marginBottom) + 0.01) setMargin(above.sp, 'margin-bottom', through, dpr); }
  if (!cut) return;
  // with selectors that count siblings: a hidden stand-in of the first child left out follows the kept ones, so that the last of them is not the :last-child and
  // one alone not the :only-child (it paints nothing and takes no room)
  if (ctx.local) {
    const stub = ctx.doc.importNode(/** @type {Element} */ (kids[cut.index]), false);
    cleanAttributes(stub);
    setInlineStyle(stub, 'display:none!important');
    clone.appendChild(stub);
  }
  appendInlineStyle(clone, cut.pin);
  // the left-out children still count for the node budget, as pruned spacers do
  for (let i = cut.index; i < kids.length; i++) if (kids[i].nodeType === 1) ctx.nodes += 1 + /** @type {Element} */ (kids[i]).getElementsByTagName('*').length;
}

/** a container needs more children than this before its trailing ones are worth measuring for truncation */
const TRUNC_MIN_CHILDREN = 8;
const FLOW = /^(block|flow-root|list-item)$/;
/** element children tried after the first one below the keep region, looking for one that starts a line */
const LINE_START_TRIES = 64;
/** boxes inspected on the cut's line */
const UNIFORM_LINE_MAX = 200;

/**
 * Trailing children of a large flow container that lie entirely below the keep region (a damage-pruned tile) are left out of the clone: in a block or inline flow,
 * content never moves the content before it, so the kept lines lay out as they do live, and the container keeps its live size through a min-height (and, as a row flex
 * item, a pinned width) so nothing around it moves. A row of 1,000 inline cells under a changed counter is no longer cloned, serialised and laid out for every change.
 * Only where nothing can depend on the dropped content: `trunc` (no selector counts siblings, no :has()); a block / flow-root / list-item container that is not a scroll
 * container, in horizontal flow, without columns, justification, a styled last line, balanced / pretty wrapping, line clamping, text-overflow, ::after content or reversed
 * numbering; its parent a block flow (or a row flex container when its width is not auto); no focus inside. The cut must start a line (the content before it ends above it)
 * and everything from it on lies below the keep region (one Range rect). Positioned descendants of the dropped children are not followed, as for pruned spacers.
 * @param {Ctx} ctx @param {Element} src @param {Node[]} kids @returns {{index: number, pin: string}|null}
 */
function truncation(ctx, src, kids) {
  if (shadowRootOf(src) || src.localName === 'slot' || ctx.ix.focusWithin.has(src)) return null;
  const win = ctx.env.window;
  const cs = win.getComputedStyle(src);
  if (!FLOW.test(cs.display) || cs.writingMode !== 'horizontal-tb' || cs.columnCount !== 'auto' || cs.columnWidth !== 'auto') return null;
  if (!/^(visible|clip)$/.test(cs.overflowX) || !/^(visible|clip)$/.test(cs.overflowY) || cs.textOverflow !== 'clip') return null;
  if (cs.textAlign === 'justify' || cs.textAlignLast !== 'auto' || !/^(auto|stable|)$/.test(cs.getPropertyValue('text-wrap-style'))) return null;
  if (!/^(none|)$/.test(cs.getPropertyValue('-webkit-line-clamp')) || /reversed\(/.test(cs.counterReset) || (src.localName === 'ol' && /** @type {HTMLOListElement} */ (src).reversed)) return null;
  const after = win.getComputedStyle(src, '::after').content;
  if (after && after !== 'none' && after !== 'normal') return null;
  let rowItem = false;
  if (src !== ctx.drawable) {
    const parent = src.parentElement;
    const ps = parent ? win.getComputedStyle(parent) : null;
    if (!ps) return null;
    if (/^(inline-)?flex$/.test(ps.display) && /^row/.test(ps.flexDirection)) {
      const width = /** @type {any} */ (src).computedStyleMap?.().get('width');
      if (!width || String(width) === 'auto') return null;
      rowItem = true;
    } else if (!FLOW.test(ps.display)) return null;
  }
  // the first element child whose frame top (live rect shifted like a pruned spacer's) is below the keep region (flow order is top-down), then the checks that make the cut safe
  const bottom = /** @type {Rect} */ (ctx.keep).y + /** @type {Rect} */ (ctx.keep).height;
  const below = (/** @type {Element} */ el) => { const r = ctx.frame(el); return !!r && r.y + ctx.shift >= bottom; };
  /** @type {number[]} */
  const els = [];
  for (let i = 0; i < kids.length; i++) if (kids[i].nodeType === 1) els.push(i);
  let lo = 0, hi = els.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (below(/** @type {Element} */ (kids[els[mid]]))) hi = mid; else lo = mid + 1;
  }
  if (lo >= els.length || lo === 0) return null;
  // the kept lines must lay out as they do live: the cut starts a line (the content before it ends above it), or the content before it ends on the cut's line and
  // that line is uniform (every box on it has the same top, bottom, line-height and vertical-align, and no bare text), so what is left of it keeps its baseline
  const range = src.ownerDocument.createRange();
  let index = -1;
  let top = 0;
  for (let e = lo, tries = 0; e < els.length && tries < LINE_START_TRIES; e++, tries++) {
    const at = els[e];
    let p = at - 1;
    while (p >= 0 && kids[p].nodeType !== 1 && !(kids[p].nodeType === 3 && /\S/.test(/** @type {Text} */ (kids[p]).data))) p--;
    if (p < 0) return null;
    range.selectNode(/** @type {Node} */ (kids[p]));
    const rects = range.getClientRects();
    const tail = rects[rects.length - 1];
    if (!tail) return null;
    const r = /** @type {Element} */ (kids[at]).getBoundingClientRect();
    if (tail.bottom <= r.top + 0.5 || (Math.abs(tail.top - r.top) < 0.5 && Math.abs(tail.bottom - r.bottom) < 0.5 && uniformLine(win, kids, p, at, r))) { index = at; top = r.top; break; }
  }
  if (index < 0) return null;
  const first = /** @type {Element} */ (kids[index]);
  if (ctx.drawables.has(first)) return null;
  // everything from `first` on (descendants' boxes included) starts no higher than `first` itself
  if (!tailClear(ctx, src, kids, index, range, top)) return null;
  for (let i = index; i < kids.length; i++) if (kids[i].nodeType === 1 && ctx.ix.focusWithin.has(/** @type {Element} */ (kids[i]))) return null;
  const size = ctx.layer.borderBoxSize(src);
  if (!size) return null;
  const n = (/** @type {string} */ v) => parseFloat(v) || 0;
  const content = cs.boxSizing !== 'border-box';
  const h = size.height - (content ? n(cs.paddingTop) + n(cs.paddingBottom) + n(cs.borderTopWidth) + n(cs.borderBottomWidth) : 0);
  const w = size.width - (content ? n(cs.paddingLeft) + n(cs.paddingRight) + n(cs.borderLeftWidth) + n(cs.borderRightWidth) : 0);
  const dpr = win.devicePixelRatio;
  const ph = layoutPx(onLiveGrid(h, dpr)), pw = layoutPx(onLiveGrid(w, dpr));
  const pin = `min-height:${ph}px!important;` + (rowItem ? `width:${pw}px!important;min-width:${pw}px!important;flex:0 0 auto!important;` : '');
  return { index, pin };
}

/** children per measured block of a TailMemo: one Range rect per block (a Range rect per child cost 30 times more than one over the whole tail) */
const TAIL_BLOCK = 64;

/**
 * Does everything from kids[index] on (descendants' boxes included) start no higher than kids[index] itself (its top `top`, viewport px)? One Range rect over the tail. The page
 * builds of the scroll compositor ask it of one container at many cut points while its layout does not change: with the request's `scroll.memo` the tail is measured once, in
 * blocks of TAIL_BLOCK children from the last one (the union of the blocks' Range rects is the tail's Range rect; tops are kept relative to the container, which a scroll
 * moves with its content), and each later cut measures only the rest of its own block. The memo is used only while the cut child and the last one sit where they were
 * measured relative to the container (else it is measured again); the compositor empties it on every change it is told of.
 * @param {Ctx} ctx @param {Element} src @param {Node[]} kids @param {number} index @param {Range} range @param {number} top @returns {boolean}
 */
function tailClear(ctx, src, kids, index, range, top) {
  const memo = ctx.req.scroll?.memo;
  const last = kids.length - 1;
  if (!memo) {
    range.setStartBefore(kids[index]);
    range.setEndAfter(kids[last]);
    return range.getBoundingClientRect().top >= top - 0.5;
  }
  const at = src.getBoundingClientRect().top;
  /** relative top of the content of kids[a..b] (Infinity: no box with an area, which the engine leaves out of a Range rect) */
  const span = (/** @type {number} */ a, /** @type {number} */ b) => {
    range.setStartBefore(kids[a]);
    range.setEndAfter(kids[b]);
    const r = range.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? r.top - at : Infinity;
  };
  // (relative tops in float css px: a scroll by a fractional offset may round their difference by far less than 0.01)
  const moved = (/** @type {TailMemo} */ m, /** @type {number} */ i) => !Number.isNaN(m.rel[i]) && !(Math.abs(m.rel[i] - (/** @type {Element} */ (kids[i]).getBoundingClientRect().top - at)) < 0.01);
  let m = memo.get(src);
  if (!m || m.kids.length !== kids.length || m.kids[index] !== kids[index] || m.kids[last] !== kids[last] || moved(m, index) || moved(m, last)) {
    const rel = new Float64Array(kids.length).fill(NaN);
    for (const i of [index, last]) rel[i] = /** @type {Element} */ (kids[i]).getBoundingClientRect().top - at;
    m = { kids, rel, below: new Float64Array(Math.ceil(kids.length / TAIL_BLOCK) + 1).fill(Infinity), from: Math.ceil(kids.length / TAIL_BLOCK) };
    memo.set(src, m);
  }
  if (Number.isNaN(m.rel[index])) m.rel[index] = /** @type {Element} */ (kids[index]).getBoundingClientRect().top - at;
  const k = Math.floor(index / TAIL_BLOCK);
  // below[b]: the lowest relative top of the content from block b to the end
  for (let b = m.from - 1; b > k; b--) m.below[b] = Math.min(span(b * TAIL_BLOCK, Math.min(last, (b + 1) * TAIL_BLOCK - 1)), m.below[b + 1]);
  m.from = Math.min(m.from, k + 1);
  const low = Math.min(span(index, Math.min(last, (k + 1) * TAIL_BLOCK - 1)), m.below[k + 1]);
  // no box at all: the engine's Range rect is at the viewport origin, as without the memo
  return (low === Infinity ? -at : low) >= top - at - 0.5;
}

/**
 * Is the line that starts (for the cut) at kids[at] made only of boxes like the one before it: the same top and bottom as `r`, the same line-height and vertical-align as kids[p],
 * no bare text? Then leaving out the boxes after kids[p] does not move what is left of the line.
 * @param {Window} win @param {Node[]} kids @param {number} p @param {number} at @param {DOMRect} r @returns {boolean}
 */
function uniformLine(win, kids, p, at, r) {
  const ref = kids[p].nodeType === 1 ? win.getComputedStyle(/** @type {Element} */ (kids[p])) : null;
  if (!ref) return false;
  for (let j = at, n = 0; j < kids.length; j++, n++) {
    if (n > UNIFORM_LINE_MAX) return false;
    const k = kids[j];
    if (k.nodeType === 3) { if (/\S/.test(/** @type {Text} */ (k).data)) return false; continue; }
    if (k.nodeType !== 1) continue;
    const f = /** @type {Element} */ (k).getClientRects()[0];
    if (!f) continue;
    if (f.top > r.top + 0.5) return true;
    if (Math.abs(f.top - r.top) > 0.5 || Math.abs(f.bottom - r.bottom) > 0.5) return false;
    const cs = win.getComputedStyle(/** @type {Element} */ (k));
    if (cs.lineHeight !== ref.lineHeight || cs.verticalAlign !== ref.verticalAlign || cs.display !== ref.display) return false;
  }
  return true;
}

/**
 * Children of `src` in the flat tree: a shadow host renders its (open) shadow root's children instead of its own; a <slot> of a shadow tree renders its flattened assigned nodes
 * (or its fallback content). The slot element itself is kept: in the clone it is a light-DOM <slot>, `display: contents` by default, which renders the children it is given.
 * @param {Element} src @returns {Node[]}
 */
function flatChildren(src) {
  const shadow = shadowRootOf(src);
  if (shadow) return childList(shadow);
  if (src.localName === 'slot' && src.getRootNode() instanceof ShadowRoot) {
    const assigned = /** @type {HTMLSlotElement} */ (src).assignedNodes({ flatten: true });
    if (assigned.length) return assigned;
  }
  return childList(src);
}

/** @param {Node} parent @returns {Node[]} its child nodes (a sibling walk: cheaper than copying the live NodeList) */
function childList(parent) {
  const out = [];
  for (let n = parent.firstChild; n; n = n.nextSibling) out.push(n);
  return out;
}

/**
 * Elements of a shadow tree inside a drawable, their hosts and the light-DOM elements slotted into them are styled by rules the clone does not carry (shadow-scoped sheets, `:host`, `::slotted`),
 * while document rules that natively stop at the shadow boundary would reach the flattened clone. Such an element carries its full computed style inline (!important), which is exact for its own box;
 * the pseudo-elements of a shadow tree (`::before`/`::after` from a shadow sheet) are not reproduced.
 * The tree-scope test (an element of another scope than the drawable) is made by the caller.
 * @param {Element} src @returns {boolean}
 */
function styledByShadow(src) {
  return !!shadowRootOf(src) || !!(/** @type {HTMLElement} */ (src).assignedSlot);
}

/** @param {Element} src @param {Element} clone @param {CSSStyleDeclaration} cs  computed style of `src` */
function inlineComputed(src, clone, cs) {
  let text = '';
  for (let i = 0; i < cs.length; i++) {
    const name = cs[i];
    if (name.startsWith('--') || name === 'transition' || name.startsWith('transition-') || name.startsWith('animation')) continue;
    const value = cs.getPropertyValue(name);
    if (value) text += `${name}:${value}!important;`;
  }
  appendInlineStyle(clone, text);
}

/**
 * The values that the CSSOM left out of a rule nobody has the text of (css-rewrite.js carryLost): what the live element has. A line-height in px is given as the number
 * it is of the font size: the shorthand that carried it (`font: 14px/1.5 x`) nearly always has a number, which a child with another font size scales.
 * @param {Ctx} ctx @param {Element} src @param {Element} node @param {CSSStyleDeclaration} [known]  computed style of `src`
 */
function fillLost(ctx, src, node, known) {
  let ids = '';
  for (const rule of ctx.lost) {
    try { if (!src.matches(rule.on)) continue; } catch { continue; }
    const cs = rule.pseudo || !known ? ctx.env.window.getComputedStyle(src, rule.pseudo ? `::${rule.pseudo}` : null) : known;
    let text = '';
    for (const prop of rule.props) {
      const value = cs.getPropertyValue(prop);
      text += `${lostName(rule, prop)}:${prop === 'line-height' && value.endsWith('px') ? Number.parseFloat(value) / Number.parseFloat(cs.fontSize) : value};`;
    }
    // one rule per set of values: written on every element they made its markup several times longer
    let id = ctx.lostSets.get(text);
    if (id === undefined) {
      ctx.lostSets.set(text, (id = ctx.lostSets.size));
      const r = inlineCssUrls(text, ctx.env.document.baseURI, ctx.req.resources);
      if (r.pending.length) markPending(ctx.unsupported);
      ctx.scroll.rules.push(`[data-hic-lost~="${id}"]{${r.css}}`);
    }
    ids += ` ${id}`;
  }
  if (ids) node.setAttribute('data-hic-lost', ids.trim());
}

/** hasTokens answers within one task: the drawables built in one pump share the page around them, which does not change while they are built */
let answers = /** @type {WeakMap<Element, {has: readonly string[], tokens: string}>|null} */ (null);
/** @param {Element} el @param {readonly string[]} has @param {readonly string[]} on @returns {string} */
function answersOf(el, has, on) {
  if (!answers) { answers = new WeakMap(); queueMicrotask(() => { answers = null; }); }
  const hit = answers.get(el);
  if (hit && hit.has === has) return hit.tokens;
  const tokens = hasTokens(el, has, on);
  answers.set(el, { has, tokens });
  return tokens;
}

/**
 * Logical ancestors of the drawable, innermost first, up to (excluding) the canvas / the layer.
 * @param {Element} el @param {Element} canvas @param {Element} layerEl
 * @returns {Element[]}
 */
function ancestorsOf(el, canvas, layerEl) {
  const out = [];
  let cur = el.parentElement;
  for (; cur && cur !== canvas && cur !== layerEl; cur = cur.parentElement) out.push(cur);
  if (cur) return out;
  // a drawable slotted into a slot of the canvas (the canvas lives in a shadow tree): its ancestors in the flat tree, through the slots it is assigned to
  out.length = 0;
  for (cur = el.assignedSlot ?? el.parentElement; cur && cur !== canvas && cur !== layerEl; cur = cur.assignedSlot ?? cur.parentElement) out.push(cur);
  return cur ? out : [];
}

/**
 * Shells for logical ancestors from shells.js (display:contents, or a real measured box for container-type/contain/overflow/transform/filter ancestors, plus attribute-only display:none sibling stubs), forced size on the drawable clone,
 * nested drawables as spacers (a nested managed canvas appears as a plain canvas bitmap, its layer is skipped through MARK.NODE_ATTR), node budget pruning (req.prune), scroll emulation, state classes from req.interaction.
 * Does NOT paint the caret (caret-overlay.measureCaret feeds CaptureResult.caret). Collects ShakeTokens (css-shake.js) while cloning.
 * @param {HicEnv} env
 * @param {CaptureRequest} req
 * @param {Document} doc  inert document that owns the clone (no custom element upgrades, no resource loads)
 * @param {boolean} [fold]  pruned spacer runs may be merged: the page CSS has no sibling-position selectors, or `local` ties them to containers
 * @param {boolean} [trunc]  trailing children below a pruned tile may be left out: `fold` and no :has() selector
 * @param {import('./css-shake.js').Structure|null} [local]  the page CSS has selectors that depend on sibling positions: where (Ctx.local)
 * @param {boolean} [wrapSelection]  the page CSS has no :has() selector: selected page text may be wrapped in the clone (an extra inline element changes no :has() answer)
 * @param {{css?: string, has: readonly string[], hasOn?: readonly string[], lost?: readonly LostRule[], stubs: boolean}} [context]  what the clone needs of the page around the canvas: `has` the :has() arguments
 *   of the CSS (CssBundle.has, their subjects in `hasOn`), answered by the live element for the root, every shell, every stub and the drawable (HAS_ATTR); `stubs` the CSS has selectors that depend on siblings or :has(), so
 *   the ancestors of the canvas, and the canvas, get stubs of their siblings too (`#t:checked ~ .stage .x`, `.panel.open + .stage .x`)
 * @returns {CloneResult}
 */
export function cloneDrawable(env, req, doc, fold = false, trunc = false, wrapSelection = false, local = null, context = { has: [], stubs: false }) {
  const layer = req.record.layer;
  if (!layer) throw new Error('the canvas has no live layer');
  const el = req.element;
  const size = layer.borderBoxSize(el);
  if (!size) throw new Error('the drawable has no border box');
  const live = env.document;
  const win = env.window;
  const layerCs = win.getComputedStyle(layer.element);
  const ink = req.ink;
  const frame = { x: 0 - ink.left, y: 0 - ink.top, width: size.width + ink.left + ink.right, height: size.height + ink.top + ink.bottom };
  /** @type {Ctx} */
  const ctx = {
    env, req, doc, layer, drawable: el, drawables: new Set(layer.drawableElements()), unsupported: [], tokens: createTokenCollector(), ix: interactionContext(req.interaction, layer.element),
    animated: null, scroll: { rules: [], nextId: 0 }, keep: req.prune && req.rect ? inflateRect(req.rect, env.options.inkMargin) : null, nodes: 0, absolute: env.options.nodeBudget.absolute, fold, trunc: fold && trunc, local, scope: el.getRootNode(), topLayer: topLayerIn(el),
    shift: 0, shiftX: 0, selection: null, painter: null, frame: layer.frameMeasurer(el), scrollers: [], cover: null, lost: context.lost ?? [], lostSets: new Map(), lines: null,
  };
  ctx.selection = pageSelectionIn(ctx, el, size, wrapSelection);
  // only where the picture rounds a baseline to another grid than the page (webkit-baseline.js)
  const align = currentEngine().engine === 'webkit' && win.devicePixelRatio !== 1 ? engineSkins()?.alignPicture : undefined;
  if (align) ctx.lines = { runs: [], boxes: [] };
  if (req.scroll?.hide.length || req.scroll?.shape === 'backdrop' || req.scroll?.shape === 'cover') ctx.scroll.rules.push('[data-hic-hide] *{visibility:hidden!important}');
  // the scroll compositor's classic-bar tiles: the track without its thumb, or the thumb alone on a transparent backdrop
  if (req.scroll?.bars === 'track') ctx.scroll.rules.push('[data-hic-bar=thumb]{visibility:hidden!important}');
  // (scoped to the clone root: a hidden svg / foreignObject would paint nothing at all)
  if (req.scroll?.bars === 'thumb') ctx.scroll.rules.push(`.${MARK.CLS_ROOT},.${MARK.CLS_ROOT} *{visibility:hidden!important}[data-hic-bar=thumb]{visibility:visible!important}`);
  const animations = live.getAnimations ? live.getAnimations() : [];
  if (animations.length) ctx.animated = new Set(animations.map((a) => /** @type {KeyframeEffect|null} */ (a.effect)).filter((e) => e && !e.pseudoElement).map((e) => /** @type {Element} */ (e?.target)));

  const has = context.has;
  const on = context.hasOn ?? [];
  /** @param {Element} source @param {Element} node */
  const mark = (source, node) => {
    const tokens = has.length ? answersOf(source, has, on) : '';
    if (tokens) node.setAttribute(HAS_ATTR, tokens);
  };
  /** @param {Element} source @param {Element} node @param {Element} parent */
  const place = (source, node, parent) => {
    const above = source.parentElement;
    if (!context.stubs || !above) { parent.appendChild(node); return 0; }
    return appendWithStubs(doc, parent, source, node, above, mark);
  };
  const root = doc.createElement('div');
  copyRootAttributes(live, root);
  // html and body are one root in the clone (rewriteRootSelectors)
  const rootTokens = has.length ? [...new Set(`${answersOf(live.documentElement, has, on)} ${live.body ? answersOf(live.body, has, on) : ''}`.split(' ').filter(Boolean))].join(' ') : '';
  if (rootTokens) root.setAttribute(HAS_ATTR, rootTokens);
  const lang = shadowLanguageOf(win, req.record.canvas);
  if (lang !== null) root.setAttribute('lang', lang);
  setInlineStyle(root, `${inheritedStyle(layer.element, layerCs)}${ROOT_NEUTRAL}width:${n3(frame.width)}px!important;height:${n3(frame.height)}px!important;padding:${n3(ink.top)}px 0 0 ${n3(ink.left)}px!important`);
  ctx.tokens.add(root);

  const canvas = req.record.canvas;
  const canvasShell = buildShell(doc, canvas, false, null, true);
  applyInteractionClasses(canvas, canvasShell, ctx.ix);
  mark(canvas, canvasShell);
  fillLost(ctx, canvas, canvasShell);
  ctx.tokens.add(canvasShell);
  /** @type {Element} */
  let outer = root;
  for (const above of canvasAncestors(canvas, live)) {
    const shell = ancestorShell(doc, above);
    mark(above, shell);
    fillLost(ctx, above, shell);
    ctx.tokens.add(shell);
    ctx.nodes += place(above, shell, outer) + 1;
    outer = shell;
  }
  ctx.nodes += place(canvas, canvasShell, outer);

  const dRect = layer.borderBoxRectInLayer(el);
  const chain = ancestorsOf(el, canvas, layer.element).reverse();
  let parent = canvasShell;
  let prevBox = null;
  for (const a of chain) {
    const cs = win.getComputedStyle(a);
    const aRect = shellNeedsBox(shellFactsOf(cs)) ? layer.borderBoxRectInLayer(a) : null;
    let box = null;
    if (aRect && dRect) {
      const left = prevBox ? aRect.x - prevBox.rect.x - prevBox.border.left : aRect.x - dRect.x + ink.left;
      const top = prevBox ? aRect.y - prevBox.rect.y - prevBox.border.top : aRect.y - dRect.y + ink.top;
      box = { width: n3(aRect.width), height: n3(aRect.height), left, top };
    }
    const shell = buildShell(doc, a, !!box, box && { width: +box.width, height: +box.height, left: +n3(box.left), top: +n3(box.top) });
    applyInteractionClasses(a, shell, ctx.ix);
    mark(a, shell);
    fillLost(ctx, a, shell, cs);
    ctx.tokens.add(shell);
    ctx.nodes += appendWithStubs(doc, parent, a, shell, /** @type {Element} */ (a.parentElement), mark) + 1;
    parent = shell;
    if (aRect) prevBox = { rect: aRect, border: { left: parseFloat(cs.borderLeftWidth) || 0, top: parseFloat(cs.borderTopWidth) || 0 } };
  }

  let dClone = cloneElement(ctx, el) ?? placeholderFor(ctx, el, 'node-budget', 'drawable skipped');
  mark(el, dClone);
  const left = prevBox && dRect ? dRect.x - prevBox.rect.x - prevBox.border.left : ink.left;
  const top = prevBox && dRect ? dRect.y - prevBox.rect.y - prevBox.border.top : ink.top;
  appendInlineStyle(dClone, `position:absolute!important;left:${n3(left)}px!important;top:${n3(top)}px!important;right:auto!important;bottom:auto!important;margin:0!important;float:none!important;box-sizing:border-box!important;`
    + `width:${n3(size.width)}px!important;height:${n3(size.height)}px!important;min-width:0!important;min-height:0!important;max-width:none!important;max-height:none!important;`
    + 'contain:layout!important;isolation:isolate!important');
  const dParent = el.parentElement;
  ctx.nodes += dParent ? appendWithStubs(doc, parent, el, dClone, dParent, mark) : (parent.appendChild(dClone), 0);

  if (align && ctx.lines) {
    const rule = align({ ...ctx.lines, drawable: el, width: size.width, height: size.height, top: ink.top, left: ink.left, held: req.scroll?.el ?? null, raster: req.scale, doc, win, css: context.css ?? '', read: { parseRules, skipParens, splitCompounds, splitSelectorList } });
    if (rule) ctx.scroll.rules.push(rule);
  }
  const uses = addUseTargets(live, root, req.resources, (u) => ctx.tokens.add(u));
  ctx.nodes += uses.added;
  if (uses.pending) markPending(ctx.unsupported);
  const sizeTotal = el.getElementsByTagName('*').length + 1;
  const caret = addSelectionAndCaret(ctx, root, size, ink);
  return {
    root, nodes: Math.max(ctx.nodes, sizeTotal), unsupported: ctx.unsupported, complete: !isPending(ctx.unsupported), tokens: ctx.tokens.finish(), frame,
    layoutOffset: dRect ? { x: dRect.x, y: dRect.y } : null, caret, extraCss: ctx.scroll.rules.join('') + uses.css, layerStyle: layerCs, scrollers: ctx.scrollers, cover: ctx.cover,
  };
}

/**
 * Selection highlights go into the tile (inside a zero-size container at the border-box origin); the caret is only measured.
 * @param {Ctx} ctx @param {Element} root @param {{width: number, height: number}} size @param {{left: number, top: number}} ink
 * @returns {{rect: Rect, color: string}|null}
 */
function addSelectionAndCaret(ctx, root, size, ink) {
  const live = ctx.env.document;
  const focus = ctx.req.interaction.focus;
  const box0 = { x: 0, y: 0, width: size.width, height: size.height };
  const rects = ctx.selection
    ? [...ctx.selection.fallback.flatMap((f) => rangeHighlights(live, f.range, ctx.drawable, box0, f.el)), ...lineBreakMarks(ctx, ctx.selection)]
    : buildDocumentSelectionRects(live, ctx.drawable, box0);
  /** @type {{rect: Rect, color: string}|null} */
  let caret = null;
  if (focus && ctx.layer.nearestDrawable(focus) === ctx.drawable) {
    const fr = ctx.layer.frameRect(focus);
    if (fr) {
      rects.push(...fieldSelection(ctx, focus, fr));
      caret = measureCaret(live, focus, fr);
    }
  }
  rects.push(...areaFocusRings(ctx));
  if (rects.length) {
    const box = ctx.doc.createElement('div');
    setInlineStyle(box, `position:absolute;left:${n3(ink.left)}px;top:${n3(ink.top)}px;width:0;height:0;overflow:visible`);
    for (const r of rects) box.appendChild(ctx.doc.adoptNode(r));
    root.appendChild(box);
  }
  return caret;
}

/**
 * The focus ring of a focused image-map <area>: the engine paints the area's outline over every <img> that uses its map (the <map> may lie outside the canvas), with the
 * area's computed outline, which never reflects :visited (WPT privacy/visited-link/image-map-area-visited-color-ignored). A rect, circle or default area is drawn as a box
 * of its shape with that outline; a polygon is not drawn (an outline follows the box, not a clip path).
 * @param {Ctx} ctx @returns {Element[]}
 */
function areaFocusRings(ctx) {
  const area = ctx.env.document.activeElement;
  if (!area || area.localName !== 'area') return [];
  const map = area.closest('map');
  const name = map && (map.getAttribute('name') || map.id);
  if (!name) return [];
  const cs = ctx.env.window.getComputedStyle(area);
  const width = parseFloat(cs.outlineWidth) || 0;
  if (cs.outlineStyle === 'none' || width <= 0) return [];
  const shape = (area.getAttribute('shape') ?? 'rect').toLowerCase();
  const c = (area.getAttribute('coords') ?? '').split(/[\s,]+/).filter(Boolean).map(Number);
  /** @type {Element[]} */
  const out = [];
  for (const img of ctx.drawable.querySelectorAll('img[usemap]')) {
    if (img.getAttribute('usemap')?.replace(/^#/, '') !== name || ctx.layer.nearestDrawable(img) !== ctx.drawable) continue;
    const fr = ctx.layer.frameRect(img);
    if (!fr) continue;
    const ics = ctx.env.window.getComputedStyle(img);
    const x0 = fr.x + (parseFloat(ics.borderLeftWidth) || 0) + (parseFloat(ics.paddingLeft) || 0);
    const y0 = fr.y + (parseFloat(ics.borderTopWidth) || 0) + (parseFloat(ics.paddingTop) || 0);
    let box;
    if (shape === 'default') box = { x: x0, y: y0, w: img.clientWidth - (parseFloat(ics.paddingLeft) || 0) - (parseFloat(ics.paddingRight) || 0), h: img.clientHeight - (parseFloat(ics.paddingTop) || 0) - (parseFloat(ics.paddingBottom) || 0), round: false };
    else if ((shape === 'circle' || shape === 'circ') && c.length >= 3) box = { x: x0 + c[0] - c[2], y: y0 + c[1] - c[2], w: 2 * c[2], h: 2 * c[2], round: true };
    else if ((shape === 'rect' || shape === 'rectangle') && c.length >= 4) box = { x: x0 + Math.min(c[0], c[2]), y: y0 + Math.min(c[1], c[3]), w: Math.abs(c[2] - c[0]), h: Math.abs(c[3] - c[1]), round: false };
    if (!box || !(box.w > 0 && box.h > 0)) continue;
    const ring = ctx.doc.createElement('div');
    setInlineStyle(ring, `position:absolute;pointer-events:none;z-index:50;left:${n3(box.x)}px;top:${n3(box.y)}px;width:${n3(box.w)}px;height:${n3(box.h)}px;`
      + `${box.round ? 'border-radius:50%;' : ''}outline:${cs.outlineStyle} ${cs.outlineWidth} ${cs.outlineColor};outline-offset:${cs.outlineOffset}`);
    out.push(ring);
  }
  return out;
}

/** @param {Ctx} ctx @returns {import('./selection-paint.js').SelectionPainter} */
const painterOf = (ctx) => (ctx.painter ??= createSelectionPainter(ctx.env.document));

/** the selected text's wrapper and its rule: every author rule that could reach the element is reset, its pseudo-elements are suppressed */
const SEL_TAG = 'hic-sel';
const SEL_RULE = `:is(#${SEL_TAG},${SEL_TAG}){all:unset!important;unicode-bidi:normal!important}:is(#${SEL_TAG},${SEL_TAG})::before,:is(#${SEL_TAG},${SEL_TAG})::after{content:none!important}`;
/** parents whose text sits in an inline formatting context: an inline wrapper there changes no box (in a flex or grid container it would split an anonymous item) */
const WRAP_DISPLAY = /^(block|inline|inline-block|list-item|flow-root|table-cell|table-caption)$/;

/**
 * The page text selection when it is recoloured inside the clone: Chromium (the engine whose selection painting was measured, util/engine.js), a non-collapsed
 * selection that reaches the drawable, page CSS without :has().
 * @param {Ctx} ctx @param {Element} el the drawable @param {{width: number, height: number}} size @param {boolean} allowed
 * @returns {PageSelection|null}
 */
function pageSelectionIn(ctx, el, size, allowed) {
  if (!allowed || currentEngine().engine !== 'chromium') return null;
  const sel = ctx.env.document.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  if (!range.intersectsNode(el)) return null;
  const w = el.getBoundingClientRect().width;
  return { range, k: w > 0 && size.width > 0 ? w / size.width : 1, fallback: [], wrapped: false, parts: [], frame: { x: 0, y: 0, width: size.width, height: size.height } };
}

/**
 * Vertical padding that stretches an inline box over the content area of a text run (`content` css px tall) to where the engine's selection highlight reaches
 * (measured, Chrome 155 on macOS and Linux): over a line box taller than the text, the line box, whose leading the engine splits with the upper half rounded down to
 * a whole px (a fractional top padding would move the glyphs by one px, measured); over a shorter one, the content area. `1lh` is the used line-height, the font's
 * normal line spacing (line gap included) for line-height normal, which no script API reports.
 * @param {number} content
 * @returns {string}
 */
function lineBoxPadding(content) {
  const lead = `(1lh - ${n3(content)}px)`;
  const top = `round(down,calc(${lead} / 2),1px)`;
  return `padding-top:max(0px,${top})!important;padding-bottom:max(0px,calc(${lead} - ${top}))!important;`;
}

/**
 * Append the text node `k`, a child of `src`, with its selected part wrapped in an inline element that paints the selection as the engine does: its background is the
 * selection background (a translucent Highlight composites over the real backdrop, gradients included), the glyphs on it are the selection foreground (or their own
 * colour), at the positions of the same layout, and the background reaches as far as the engine's (lineBoxPadding). A wrapper is written only where it cannot change
 * a selector's answer or a box: no sibling-position selector in the page CSS or no element sibling, and a parent in an inline formatting context. Otherwise the part
 * becomes an overlay rectangle (PageSelection.fallback).
 * @param {Ctx} ctx @param {Element} src @param {Text} k @param {Element} clone
 * @returns {boolean} the node was appended
 */
function appendSelectedText(ctx, src, k, clone) {
  const sel = /** @type {PageSelection} */ (ctx.selection);
  const { range } = sel;
  if (!range.intersectsNode(k)) return false;
  const s = range.startContainer === k ? range.startOffset : 0;
  const e = range.endContainer === k ? range.endOffset : k.length;
  const parent = k.parentElement;
  if (s >= e || !parent) return false;
  const cs = ctx.env.window.getComputedStyle(parent);
  if (cs.userSelect === 'none') return false;
  const part = ctx.env.document.createRange();
  part.setStart(k, s);
  part.setEnd(k, e);
  const client = part.getClientRects();
  const boxes = Array.from(client).filter((r) => r.width >= 0.5 && r.height >= 0.5);
  if (!boxes.length) return false; // collapsed white space: nothing is painted
  if (parent !== src || !WRAP_DISPLAY.test(cs.display) || ((!ctx.fold || ctx.local) && parent.childElementCount > 0)) {
    sel.fallback.push({ range: part, el: parent });
    return false;
  }
  const paint = painterOf(ctx).paint(parent);
  const doc = ctx.doc;
  const text = k.data;
  if (s > 0) clone.appendChild(doc.createTextNode(text.slice(0, s)));
  const w = doc.createElement(SEL_TAG);
  w.appendChild(doc.createTextNode(text.slice(s, e)));
  const fg = paint.foreground ? `color:${paint.foreground}!important;-webkit-text-fill-color:${paint.foreground}!important;` : '';
  // an author ::selection rule's decoration and shadow are painted with the selected glyphs (WPT privacy/selection-alone-with-decorations-painted)
  const deco = (paint.decoration && paint.decoration !== 'none' ? `text-decoration:${paint.decoration}!important;` : '') + (paint.shadow && paint.shadow !== 'none' ? `text-shadow:${paint.shadow}!important;` : '');
  setInlineStyle(w, `background-color:${paint.background}!important;${lineBoxPadding(boxes[0].height / sel.k)}${fg}${deco}`);
  clone.appendChild(w);
  if (e < text.length) clone.appendChild(doc.createTextNode(text.slice(e)));
  ctx.nodes++;
  if (cs.direction === 'ltr') sel.parts.push({ rects: rangeRectsIn(part, ctx.drawable, sel.frame, client), el: parent, background: paint.background, content: boxes[0].height / sel.k });
  if (!sel.wrapped) {
    sel.wrapped = true;
    ctx.scroll.rules.push(SEL_RULE);
  }
  return true;
}

/**
 * The engine marks a line break inside the selection: where the selected text goes on on a later line, a space-wide highlight follows the last glyph of the line
 * (measured, Chrome 155 on macOS and Linux), as tall as the highlight of the text. Drawn as overlay rectangles: nothing is painted there. Left-to-right text only.
 * @param {Ctx} ctx @param {PageSelection} sel
 * @returns {Element[]}
 */
function lineBreakMarks(ctx, sel) {
  const frags = sel.parts.flatMap((p) => p.rects.map((r) => ({ r, p })));
  /** @type {Element[]} */
  const out = [];
  const measure = measuringContext(ctx.env.document);
  for (let i = 0; i + 1 < frags.length && measure; i++) {
    const { r, p } = frags[i];
    if (frags[i + 1].r.y < r.y + r.height / 2) continue;
    const cs = ctx.env.window.getComputedStyle(p.el);
    applyFont(measure, cs);
    const space = measure.measureText(' ').width;
    const mark = ctx.doc.createElement('div');
    setInlineStyle(mark, `position:absolute;pointer-events:none;z-index:50;left:${n3(r.x + r.width)}px;width:${n3(space)}px;background:${p.background};`
      + `${lineMetrics(cs)}top:calc(${n3(r.y)}px - max(0px,round(down,calc((1lh - ${n3(p.content)}px) / 2),1px)));height:max(${n3(p.content)}px,1lh)`);
    out.push(mark);
  }
  return out;
}

/** @param {CSSStyleDeclaration} cs @returns {string} the font and line-height of `cs`: an overlay box with them resolves `1lh` to the same line box */
const lineMetrics = (cs) => `font-family:${cs.fontFamily};font-size:${cs.fontSize};font-style:${cs.fontStyle};font-weight:${cs.fontWeight};font-stretch:${cs.fontStretch};line-height:${cs.lineHeight};`;

/** a copy of a text field that paints nothing but its glyphs */
const GLYPHS_ONLY = 'position:absolute!important;right:auto!important;bottom:auto!important;margin:0!important;float:none!important;transform:none!important;translate:none!important;'
  + 'rotate:none!important;scale:none!important;background:none!important;border-color:transparent!important;border-image:none!important;box-shadow:none!important;outline:none!important;'
  + 'appearance:none!important;-webkit-appearance:none!important;caret-color:transparent!important;pointer-events:none!important;z-index:51!important;';

/**
 * The selection of the focused single-line text field. Chromium: the selection background as an opaque rectangle over the field's glyphs (the selection colour composited
 * over a solid backdrop; translucent over any other backdrop), then the selected glyphs again in the selection foreground: a copy of the field that carries its full
 * computed style, its value and scroll and paints nothing but the text, clipped to the selection rectangle. The engine lays the copy out like the field, so the glyphs land
 * where the field's glyphs are (the engine clips the selected glyphs to the same rectangle). Other engines, and a field the copy cannot reproduce (scaled, replaced
 * by the clone): the selection colour over the glyphs (caret-overlay.js selectionLook).
 * @param {Ctx} ctx @param {Element} focus @param {Rect} fr  the field's border box in the drawable frame
 * @returns {Element[]}
 */
function fieldSelection(ctx, focus, fr) {
  const live = ctx.env.document;
  if (currentEngine().engine !== 'chromium') return buildSelectionRects(live, focus, fr);
  const rect = inputSelectionRect(live, focus, fr);
  if (!rect) return [];
  const cs = ctx.env.window.getComputedStyle(focus);
  // the inner editor is one line box (1lh: the used line-height, line gap included for normal) centred in the content box
  const top = fr.y + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.paddingTop) || 0);
  const centred = `calc(${n3(top)}px + (${n3(focus.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0))}px - 1lh) / 2)`;
  const paint = painterOf(ctx).paint(focus);
  const glyphs = glyphCopy(ctx, /** @type {HTMLInputElement} */ (focus), fr, rect, centred, paint.foreground);
  if (!glyphs) return buildSelectionRects(live, focus, fr);
  const under = solidBackdrop(ctx.env.window, focus);
  const bg = (under && compositeOver(under, paint.background)) ?? paint.background;
  const back = ctx.doc.createElement('div');
  setInlineStyle(back, `position:absolute;pointer-events:none;z-index:50;left:${n3(rect.x)}px;top:${centred};width:${n3(rect.width)}px;height:1lh;background:${bg};`
    + lineMetrics(cs));
  return [back, glyphs];
}

/**
 * @param {Ctx} ctx @param {HTMLInputElement} src @param {Rect} fr @param {Rect} rect the selection rectangle (horizontal extent) @param {string} lineTop  CSS length: the top of the
 * inner editor's line box in the drawable frame @param {string|null} color  the glyph colour (null: their own)
 * @returns {Element|null}
 */
function glyphCopy(ctx, src, fr, rect, lineTop, color) {
  if (Math.abs(fr.width - src.offsetWidth) > 0.5 || Math.abs(fr.height - src.offsetHeight) > 0.5) return null;
  const copy = ctx.doc.importNode(src, false);
  cleanAttributes(copy);
  inlineComputed(src, copy, ctx.env.window.getComputedStyle(src));
  if (syncNodeState(ctx.env, src, copy, ctx.req, []) !== true) return null;
  // clipped to the selection: its x extent and the line box (the copy has the field's line-height, so 1lh is the same there)
  const y = `calc(${lineTop} - ${n3(fr.y)}px)`;
  const clip = `${y} ${n3(fr.x + fr.width - rect.x - rect.width)}px calc(${n3(fr.height)}px - ${y} - 1lh) ${n3(rect.x - fr.x)}px`;
  appendInlineStyle(copy, `${GLYPHS_ONLY}left:${n3(fr.x)}px!important;top:${n3(fr.y)}px!important;clip-path:inset(${clip})!important;`
    + (color ? `color:${color}!important;-webkit-text-fill-color:${color}!important;` : ''));
  return copy;
}
