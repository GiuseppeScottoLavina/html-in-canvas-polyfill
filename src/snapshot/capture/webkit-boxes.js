/**
 * The boxes and icons of a WebKit picture on the page's pixels.
 * Module: snapshot-capture (src/snapshot/capture/*), engines bundle.
 *
 * WebKit paints each edge of a box on a DEVICE pixel of the document it is in. The document of an SVG image has a device pixel ratio of 1 (see webkit-baseline.js), so in the
 * picture every edge lands on a whole css px and in the page on a device pixel (measured, WebKit 27, DPR 2 and 3, both axes, boxes, borders, images): at DPR 2 a box came out up
 * to half a css px away, or half a css px larger or smaller, and borders of half a css px came out twice as thick.
 *
 * Boxes: their backgrounds, borders and shadows are painted by elements of the polyfill, in one layer per stacking context whose px are the page's device px (every length times
 * DPR, the layer scaled back by as much; the px of the picture where it has fewer, see gridOf), and removed from the boxes themselves, which keep their place in the layout. The layer is painted where the backgrounds of a stacking
 * context are: over its own background, under all of its content, in tree order.
 * Clips (`overflow`): cut to the page's edge by a `clip-path`, from a clip made half a px larger where the picture's falls short of it.
 * Icons and images: moved by the difference with `translate` (an image whose size differs too: with `scale`).
 *
 * Left as they are, with all they contain: what is under a transform or a zoom; what overlaps a box before it (the layer would change which one is on top); parts of tables; boxes
 * with an image from a file, a `border-image` or a background cut to the text; native form controls.
 */

import { appendInlineStyle, setInlineStyle } from './inline-style.js';
import { cssFacts, onLayoutGrid, plain, round } from './webkit-grid.js';
import { webkitShadowStyle } from './webkit-shadow.js';

/**
 * @typedef {Object} BoxEntry  an element of the clone
 * @property {Element} src  the live element
 * @property {Element} clone
 * @property {CSSStyleDeclaration} cs  computed style of `src`
 * @property {number} shift  css px by which the clone shows it lower than the page does (a page of the scroll compositor)
 * @property {number} shiftX
 */

/**
 * @typedef {Object} Box  what is known of an entry (read when asked)
 * @property {BoxEntry} e
 * @property {Box|null} up  the entry it is in
 * @property {Box[]} kids
 * @property {Edges|null} edges
 * @property {boolean|undefined} still  no transform or zoom from it up to the drawable
 * @property {string|null|undefined} look  the declarations that paint it in the layer; null: they cannot be told
 * @property {string} width  its border-width
 * @property {boolean} hidden  in what a tile of the scroll compositor hides (clone.js)
 * @property {boolean|undefined} items  are its children items of a flex or grid container?
 * @property {boolean} decorated  does it paint a background, a border or a shadow?
 * @property {Group|null|undefined} home  the group its content is painted in; null: left as it is; undefined: not asked yet
 * @property {Group|null} own  the group its own background goes to
 * @property {boolean} sorted  were the overlaps of its children looked for?
 * @property {Record<Side, number>|null|undefined} grow  by how much its clip is made larger, css px a side; null: its clip needs nothing; undefined: not asked yet
 * @property {boolean} stuck  its clip cannot be put where the page has it: all in it stays on the grid of the picture
 * @property {boolean} over  overlaps a box before it
 * @property {boolean} under  a box after it overlaps it
 */

/** @typedef {'l'|'t'|'r'|'b'} Side */
/** @typedef {Record<Side, number>} Edges  css px from the drawable's corner */
/** @typedef {{root: Box, boxes: Box[], holder?: Box, from?: Box}} Group  a stacking context, the boxes its layer paints, the element the layer is put in and the one it is placed from */

const LAYER = 'hic-l';
const BOX = 'hic-b';
const is = (/** @type {string} */ tag) => `:is(#${tag},${tag})`;
const none = (/** @type {string} */ tag) => `${is(tag)}::before,${is(tag)}::after{content:none!important}`;
/** the elements of the layer, and the boxes it paints for (three ids: over the page's own `!important`) */
export const BOX_RULE = `${is(LAYER)},${is(BOX)}{all:unset!important;display:block!important;position:absolute!important;box-sizing:border-box!important}`
  + `${is(LAYER)}{width:0!important;height:0!important;z-index:-1!important;transform-origin:0 0!important}${none(LAYER)}${none(BOX)}`
  + '[data-hic-box]:not(#a#a#a){background:none!important;border-color:transparent!important;outline:none!important}';

/** moved as a whole: nothing in them is laid out by the page */
const ICONS = /^(svg|img|canvas|video|picture|progress|meter)$/;
const CONTROLS = /^(input|select|textarea|button)$/;
/** inputs without text */
const MARKS = /^(checkbox|radio|range|color)$/;
/** boxes that are not painted where their rect is, or not by themselves */
const PARTS = /^(table|inline-table|table-(?!cell|caption).*|ruby.*|contents|none)$/;
const CLEAR = /^(transparent|rgba\(0, 0, 0, 0\))$/;
/** an overlap up to this is a border drawn over a border */
const TOUCH = 2;

/** properties that make a stacking context, and the values of them that do not (`container-type` makes none: measured, WebKit 27.2) @type {[string, RegExp][]} */
const RARE_EFFECTS = [['mix-blend-mode', /^(normal|)$/], ['isolation', /^(auto|)$/], ['clip-path', /^(none|)$/], ['mask', /^(none|)$/], ['backdrop-filter', /^(none|)$/], ['perspective', /^(none|)$/], ['transform-style', /^(flat|)$/],
  ['will-change', /^(?!.*(transform|opacity|filter|perspective|translate|rotate|scale|z-index|position|contain))/], ['contain', /^(?!.*(layout|paint|strict|content))/], ['content-visibility', /^(visible|)$/]];

const CORNERS = ['corner-top-left-shape', 'corner-top-right-shape', 'corner-bottom-right-shape', 'corner-bottom-left-shape'];

/** @type {[Side, 'left'|'top'|'right'|'bottom'][]} */
const SIDES = [['l', 'left'], ['t', 'top'], ['r', 'right'], ['b', 'bottom']];

const n = (/** @type {string} */ v) => Number.parseFloat(v) || 0;
const px = (/** @type {number} */ v) => `${Math.round(v * 1e4) / 1e4}px`;

/**
 * PURE. The px per css px that the edges of the picture are put on: the page's, or the picture's where it has fewer (an edge between two of its px would be a pale line of both
 * sides), or 1 where they are not a whole number.
 * @param {number} dpr @param {number} raster  px of the picture per css px @returns {number}
 */
export const gridOf = (dpr, raster) => (raster > dpr - 1e-3 ? dpr : Math.max(1, Math.floor(raster + 1e-3)));

/** PURE. The lengths of a computed value in px of the layer. @param {string} v @param {number} grid  px of the layer per css px @returns {string} */
export const scaled = (v, grid) => v.replace(/(?<![\d.])(-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?)px/g, (_, /** @type {string} */ d) => `${Math.round(Number(d) * grid * 1e3) / 1e3}px`);

/** PURE. The inset shadows of a computed `box-shadow`, or the others. @param {string} v @param {boolean} inset @returns {string} */
const shadows = (v, inset) => v.split(/,\s*(?![^(]*\))/).filter((s) => /\binset\b/.test(s) === inset).join(', ') || 'none';

/** The px a classic scrollbar takes on a side; the clone has them in its padding (scroll-state). @param {Element} src @param {CSSStyleDeclaration} cs @param {string} side @returns {number} */
function gutter(src, cs, side) {
  if ((side !== 'right' && side !== 'bottom') || (cs.overflowX === 'visible' && cs.overflowY === 'visible')) return 0;
  const el = /** @type {HTMLElement} */ (src);
  const g = side === 'right' ? el.offsetWidth - el.clientWidth - n(cs.borderLeftWidth) - n(cs.borderRightWidth) : el.offsetHeight - el.clientHeight - n(cs.borderTopWidth) - n(cs.borderBottomWidth);
  return g > 2 ? Math.round(g) : 0;
}

/** PURE. The corners of the padding box, as the end of an `inset()`; '' where it has none (or they are in percent). @param {CSSStyleDeclaration} cs @returns {string} */
function corners(cs) {
  const at = /** @type {const} */ ([['TopLeft', 'Left', 'Top'], ['TopRight', 'Right', 'Top'], ['BottomRight', 'Right', 'Bottom'], ['BottomLeft', 'Left', 'Bottom']]);
  const all = at.map(([corner, x, y]) => {
    const [h, v = h] = cs[`border${corner}Radius`].split(' ');
    return /%/.test(h + v) ? [NaN, NaN] : [Math.max(0, n(h) - n(cs[`border${x}Width`])), Math.max(0, n(v) - n(cs[`border${y}Width`]))];
  });
  return all.some(([h, v]) => h + v > 0) && !all.some(([h]) => Number.isNaN(h)) ? ` round ${all.map(([h]) => px(h)).join(' ')} / ${all.map(([, v]) => px(v)).join(' ')}` : '';
}

/** @param {CSSStyleDeclaration} cs @returns {boolean} */
const opaque = (cs) => /^(rgb\(|#)/.test(cs.backgroundColor) && !cs.backgroundColor.includes('/');

/** Does the clone lose a shadow of this box that the layer can paint? (webkit-shadow.js) @param {CSSStyleDeclaration} cs @returns {boolean} */
function losesShadow(cs) {
  if (cs.boxShadow === 'none' || cs.position !== 'static' || cs.filter !== 'none' || !opaque(cs)) return false;
  const as = (/** @type {string} */ position) => webkitShadowStyle({ boxShadow: cs.boxShadow, outlineStyle: cs.outlineStyle, filter: 'none', position });
  return as('static') !== as('absolute');
}

/**
 * The declarations that paint the box of `cs` in the layer, or null when they cannot be told.
 * @param {CSSStyleDeclaration} cs @param {number} grid @param {string} width  its border-width @param {Set<string>} used  rareProperties of the page
 * @param {boolean} exact  is a px of the layer a px of the picture? @returns {string|null}
 */
function decoration(cs, grid, width, used, exact) {
  let out = '';
  const outline = cs.outlineStyle;
  // (`auto`: the ring of the system, which does not scale)
  if (outline === 'auto' || (used.has('border-image') && cs.borderImageSource !== 'none')) return null;
  const color = cs.backgroundColor;
  if (!CLEAR.test(color)) out += `background-color:${color}!important;`;
  if (cs.backgroundImage !== 'none') {
    if (/url\(|image-set|cross-fade|element\(|paint\(/.test(cs.backgroundImage) || /fixed|local/.test(cs.backgroundAttachment) || /content/.test(cs.backgroundOrigin)) return null;
    for (const p of ['background-image', 'background-size', 'background-position', 'background-repeat', 'background-origin', ...(used.has('background-blend-mode') ? ['background-blend-mode'] : [])]) out += `${p}:${scaled(cs.getPropertyValue(p), grid)}!important;`;
  }
  if (used.has('background-clip') || used.has('background')) {
    const clip = cs.backgroundClip;
    if (/text|content/.test(clip)) return null;
    if (clip !== 'border-box') out += `background-clip:${clip}!important;`;
  }
  if (/[1-9]/.test(width)) out += `border-width:${scaled(width, grid)}!important;border-style:${cs.borderStyle}!important;border-color:${cs.borderColor}!important;`;
  const radius = cs.borderRadius;
  if (/[1-9]/.test(radius)) out += `border-radius:${scaled(radius, grid)}!important;${used.has('corner-shape') ? CORNERS.map((c) => `${c}:${cs.getPropertyValue(c)}!important;`).join('') : ''}`;
  if (cs.boxShadow !== 'none') {
    const boxShadow = scaled(exact ? cs.boxShadow : shadows(cs.boxShadow, false), grid);
    // (the shadow is painted as that of what the box paints: right only where it is opaque; elsewhere as the clone has it)
    out += webkitShadowStyle({ boxShadow, outlineStyle: outline, filter: 'none', position: opaque(cs) ? 'absolute' : cs.position }) || (boxShadow === 'none' ? '' : `box-shadow:${boxShadow}!important;`);
  }
  if (outline !== 'none') out += `outline:${scaled(cs.outlineWidth, grid)} ${outline} ${cs.outlineColor}!important;outline-offset:${scaled(cs.outlineOffset, grid)}!important;`;
  return out;
}

/**
 * Put the boxes and icons of a finished clone on the page's device pixels. Reads the live layout only, writes the clone only.
 * @param {Object} o
 * @param {import('./webkit-baseline.js').BaselineRequest} o.req
 * @param {{x: number, y: number}} o.scale  client px per css px (a canvas may show its drawable wider or taller than it is)
 * @param {DOMRect} o.box  the drawable's client rect
 * @param {(parent: Element) => boolean} o.mayAdd
 * @returns {{css: string, bare: Set<Element>, fixed: Set<Element>, moved: Set<Element>, still: (el: Element) => boolean, under: (el: Element) => boolean}} `css`: the rules the clone needs; live elements: `bare`
 *   whose box the layer paints; `fixed` whose clone holds a layer (it must not be moved); `moved` icons; `still`: is it under no transform or zoom? `under`: would `el` be painted over a box that covers it, if it were moved?
 */
export function alignBoxes({ req, scale, box, mayAdd }) {
  const { win, drawable, doc } = req;
  const grid = gridOf(win.devicePixelRatio, req.raster);
  // (WebKit paints no inset shadow under a scale: they stay on the box where the layer has one)
  const exact = Math.abs(req.raster - grid) < 1e-3;
  /** @type {Map<Element, Box>} by clone */
  const byClone = new Map();
  /** @type {Map<Element, Box>} by live element */
  const byLive = new Map();
  /** @type {Box[]} */
  const all = [];
  /** @type {Box[]} positioned elements and flex or grid items with a z-index */
  const layered = [];
  let inline = '';
  for (const e of req.boxes) {
    // (in a closed <details>, or under `content-visibility: hidden`: it has a rect and is not painted)
    if (e.src !== drawable && e.cs.display !== 'contents' && !e.src.checkVisibility()) continue;
    const style = e.src.getAttribute('style');
    if (style) inline += `;${style}`;
    let p = e.clone.parentElement;
    while (p && !byClone.has(p)) p = p.parentElement;
    const up = p ? /** @type {Box} */ (byClone.get(p)) : null;
    /** @type {Box} */
    const b = { e, up, hidden: !!req.held && !!up && (up.hidden || up.e.clone.hasAttribute('data-hic-hide')), items: undefined, kids: [], edges: null, still: undefined, look: undefined, width: '', decorated: false, home: undefined, own: null, grow: undefined, stuck: false, sorted: false, over: false, under: false };
    up?.kids.push(b);
    byClone.set(e.clone, b);
    byLive.set(e.src, b);
    all.push(b);
    // (without a position only the items of a flex or grid container have a z-index)
    if (e.cs.position !== 'static' || (up && (up.items ??= /(flex|grid)$/.test(up.e.cs.display)) && e.cs.zIndex !== 'auto')) layered.push(b);
  }
  const top = byLive.get(drawable);
  const result = { css: '', bare: new Set(), fixed: new Set(), moved: new Set(), still: (/** @type {Element} */ el) => { const b = byLive.get(el); return !!b && still(b); }, under: (/** @type {Element} */ el) => { const b = byLive.get(el); return !!b && covered(b); } };
  if (!top) return result;
  const { used, negative, inherits } = cssFacts(req.css, inline);
  if (used.has('content-visibility')) {
    for (const { e: { cs, src, clone } } of all) {
      if (cs.contentVisibility !== 'auto') continue;
      // nothing is near the screen in the document of an SVG image, and WebKit would leave the content out; what the page itself has not laid out yet keeps the size it has there
      const r = src.getBoundingClientRect();
      const size = src.firstElementChild?.checkVisibility({ contentVisibilityAuto: true }) ? '' : `box-sizing:border-box!important;width:${px(r.width / scale.x)}!important;height:${px(r.height / scale.y)}!important`;
      appendInlineStyle(clone, `content-visibility:visible!important;contain:layout paint style!important;${size}`);
    }
  }
  const zMayBeNegative = negative || layered.some((b) => n(b.e.cs.zIndex) < 0);
  // (painted in tree order with what is moved)
  const floating = layered.filter((o) => /^(absolute|fixed|sticky)$/.test(o.e.cs.position) && !(n(o.e.cs.zIndex) > 0));

  /** @param {Box} b @returns {Edges} */
  const edgesOf = (b) => {
    if (!b.edges) {
      const r = b.e.src.getBoundingClientRect();
      const x = (/** @type {number} */ v) => onLayoutGrid((v - box.left) / scale.x) + b.e.shiftX;
      const y = (/** @type {number} */ v) => onLayoutGrid((v - box.top) / scale.y) + b.e.shift;
      b.edges = { l: x(r.left), t: y(r.top), r: x(r.right), b: y(r.bottom) };
    }
    return b.edges;
  };
  /** where an edge is to be painted, and where the picture would paint it */
  const live = (/** @type {number} */ v) => round(v, grid);
  const drawnX = (/** @type {number} */ v) => round(v + req.left, 1) - req.left;
  const drawnY = (/** @type {number} */ v) => round(v + req.top, 1) - req.top;
  const off = (/** @type {number} */ a, /** @type {number} */ b) => Math.abs(a - b) > 1e-3;
  const wrong = (/** @type {Edges} */ e) => off(live(e.l), drawnX(e.l)) || off(live(e.r), drawnX(e.r)) || off(live(e.t), drawnY(e.t)) || off(live(e.b), drawnY(e.b));
  const meet = (/** @type {Edges} */ a, /** @type {Edges} */ b, by = 0) => a.l < b.r - by && a.r > b.l + by && a.t < b.b - by && a.b > b.t + by;
  const within = (/** @type {Box|null} */ b, /** @type {Box} */ a) => { for (; b; b = b.up) if (b === a) return true; return false; };
  const before = (/** @type {Box} */ a, /** @type {Box} */ b) => !!(a.e.src.compareDocumentPosition(b.e.src) & 4);
  const flows = (/** @type {CSSStyleDeclaration} */ cs) => !/^(absolute|fixed|sticky)$/.test(cs.position) && cs.display !== 'none';

  /** Look for the children of `p` that overlap one before them. @param {Box} p */
  const sort = (p) => {
    if (p.sorted) return;
    p.sorted = true;
    if (p.kids.length < 2) return;
    /** @type {Box[]} */
    const seen = [];
    let low = -Infinity;
    // (items are painted by their `order`)
    for (const k of used.has('order') ? [...p.kids].sort((a, b) => n(a.e.cs.order) - n(b.e.cs.order)) : p.kids) {
      if (!flows(k.e.cs)) continue;
      const a = edgesOf(k);
      if (a.r <= a.l || a.b <= a.t) continue;
      if (a.t < low - TOUCH && k.e.cs.float === 'none') {
        for (const s of seen) if (s.e.cs.float === 'none' && meet(a, edgesOf(s), TOUCH)) { k.over = true; s.under = true; }
      }
      low = Math.max(low, a.b);
      seen.push(k);
    }
  };
  /** Does something of the page come between `b` and the elements painted with it: a later box over it, or a positioned one before it? @param {Box} b @returns {boolean} */
  const crossed = (b) => {
    for (let k = b; k.up && k !== top; k = k.up) {
      sort(k.up);
      if (k.under) return true;
    }
    return floating.some((o) => meet(edgesOf(o), edgesOf(b)) && !within(b, o) && before(o, b));
  };
  /** Would `b`, painted with the positioned elements, come out over a box that covers it now? (What is positioned, or in such an element, is painted with them already.) @param {Box} b @returns {boolean} */
  const covered = (b) => {
    for (let k = b; k.up && k !== top && k.e.cs.position === 'static'; k = k.up) {
      sort(k.up);
      if (k.under) return true;
    }
    return floating.some((o) => meet(edgesOf(o), edgesOf(b)) && !within(b, o) && before(o, b) && !raised(b, o));
  };
  /** Is `b` in a positioned element that does not hold `o`? @param {Box} b @param {Box} o @returns {boolean} */
  const raised = (b, o) => { for (let k = /** @type {Box|null} */ (b); k && k !== top && !within(o, k); k = k.up) if (k.e.cs.position !== 'static') return true; return false; };
  /** @param {Box} b @returns {boolean} */
  const still = (b) => (b.still ??= b === top || (plain(b.e.cs, used) && !!b.up && still(b.up)));
  const lookOf = (/** @type {Box} */ b) => (b.look === undefined ? (b.look = decoration(b.e.cs, grid, b.width, used, exact)) : b.look);
  /** @param {CSSStyleDeclaration} cs @returns {boolean} is it painted as one with its content? */
  const effect = (cs) => cs.opacity !== '1' || cs.filter !== 'none' || cs.transform !== 'none' || RARE_EFFECTS.some(([name, idle]) => used.has(name) && !idle.test(cs.getPropertyValue(name === 'mask' ? 'mask-image' : name)));

  /** Is it cut in pieces by the columns it is in? @param {Box} b @returns {boolean} */
  const broken = (b) => (b.e.cs.display === 'inline' || used.has('columns')) && b.e.src.getClientRects().length > 1;

  /**
   * Can the clone of `b` be the stacking context and the containing block of a layer? It is made one where it is not.
   * @param {Box} b @returns {boolean}
   */
  const rootable = (b) => {
    const { cs } = b.e;
    // (a fieldset places what is positioned in it from below its legend)
    if (PARTS.test(cs.display) || cs.display === 'inline' || b.e.src.localName === 'fieldset' || broken(b) || (used.has('content-visibility') && cs.contentVisibility === 'hidden')) return false;
    if (cs.position === 'static') {
      // the containing block of what is positioned in it must not change
      for (const o of layered) {
        if (o === b || !/^(absolute|fixed)$/.test(o.e.cs.position) || !within(o, b)) continue;
        let k = o.up;
        while (k && k !== b && k.e.cs.position === 'static') k = k.up;
        if (k === b) return false;
      }
    }
    if (/^(fixed|sticky)$/.test(cs.position) || cs.zIndex !== 'auto' || effect(cs)) return true;
    // what has a z-index in it is compared with the elements around `b` no more
    const a = edgesOf(b);
    if (layered.some((o) => o !== b && o.e.cs.zIndex !== 'auto' && within(o, b)) && layered.some((o) => !within(o, b) && !within(b, o) && meet(edgesOf(o), a))) return false;
    return !covered(b);
  };
  /** (a layer is as visible as the element it is in) @param {Box} b @returns {Group|null} */
  const group = (b) => (b.e.cs.visibility === 'visible' && rootable(b) ? { root: b, boxes: [] } : null);

  /** Is `b` the containing block of `o`? (What is sticky keeps its place: it stops at the padding.) @param {Box} o @param {Box} b @returns {boolean} */
  const placedIn = (o, b) => {
    let k = o.e.cs.position === 'absolute' && o !== b ? o.up : null;
    while (k && k !== b && k.e.cs.position === 'static') k = k.up;
    return k === b;
  };
  /** (`overflow: clip` may cut one axis only) @param {CSSStyleDeclaration} cs @param {Side} s */
  const cuts = (cs, s) => (s === 'l' || s === 'r' ? cs.overflowX : cs.overflowY) !== 'visible';
  /** by how much the clip of the picture is larger than the page's on a side of `b` (negative: smaller), when `b` paints no border itself @param {Box} b @param {Side} s @param {string} side */
  const excess = (b, s, side) => {
    const w = n(b.e.cs.getPropertyValue(`border-${side}-width`)), v = edgesOf(b)[s];
    return (s === 'l' || s === 't' ? 1 : -1) * (live(v) - (s === 'l' || s === 'r' ? drawnX : drawnY)(v)) + (w % 1);
  };
  /** Does something painted in `b` cross its clip on side `s`, or end at it? @param {Box} b @param {Side} s @param {string} side @returns {boolean} */
  const reaches = (b, s, side) => {
    const e = edgesOf(b), sign = s === 'l' || s === 't' ? 1 : -1;
    const at = live(e[s]) + sign * n(b.e.cs.getPropertyValue(`border-${side}-width`));
    for (let i = all.indexOf(b) + 1; i < all.length && within(all[i], b); i++) {
      const k = all[i];
      if (!k.decorated && !ICONS.test(k.e.src.localName)) continue;
      const a = edgesOf(k);
      if (a.r > a.l && a.b > a.t && meet(a, e) && sign * (live(a[s]) - at) < 1e-3) return true;
    }
    return false;
  };
  /**
   * Can the clip of `b` be put where the page has it (or is nothing cut there)? Sets `grow`.
   * @param {Box} b @returns {boolean}
   */
  const clipFits = (b) => {
    if (b.grow !== undefined) return !b.stuck;
    b.grow = null;
    if (b === top || b.e.src === req.held || b.hidden) return true;
    const { cs, src } = b.e;
    const cut = SIDES.filter(([s, side]) => cuts(cs, s) && off(excess(b, s, side), 0) && reaches(b, s, side));
    if (!cut.length) return true;
    const grow = { l: 0, t: 0, r: 0, b: 0 };
    for (const [s, side] of cut) if (excess(b, s, side) < 0) grow[s] = 0.5;
    const grows = grow.l + grow.t + grow.r + grow.b > 0;
    b.stuck = (b.decorated && !b.own) || (used.has('clip-path') && cs.clipPath !== 'none') || (used.has('corner-shape') && CORNERS.some((c) => !/^(round|superellipse\(1\)|)$/.test(cs.getPropertyValue(c)))) || CONTROLS.test(src.localName) || (grows && (cs.display.startsWith('table') || margins(b, grow) === null));
    if (!b.stuck) b.grow = grow;
    return !b.stuck;
  };
  /**
   * The declarations that keep the outer size and place of `b` when it grows: less margin. In a block flow a margin collapses with its neighbour's, and less of it may change
   * nothing: there the other margin gives way and the box is moved. Null: neither would do.
   * @param {Box} b @param {Record<Side, number>} grow @returns {string|null}
   */
  const margins = (b, grow) => {
    const { cs } = b.e;
    if (cs.position === 'sticky') return null;
    const m = (/** @type {string} */ side) => n(cs.getPropertyValue(`margin-${side}`));
    let out = '';
    if (grow.l) out += `margin-left:${m('left') - grow.l}px!important;`;
    if (grow.r) out += `margin-right:${m('right') - grow.r}px!important;`;
    const collapses = flows(cs) && cs.float === 'none' && !/^inline/.test(cs.display) && !/(flex|grid)$/.test(b.up?.e.cs.display ?? '');
    let up = grow.t, down = grow.b;
    if (collapses && ((up && m('top') > 0) || (down && m('bottom') > 0))) {
      // both on the side whose margin is 0
      if ((m('top') > 0 && m('bottom') > 0) || (cs.top === 'auto' && cs.bottom !== 'auto')) return null;
      const by = (cs.position === 'relative' ? n(cs.top) : 0) + (m('top') > 0 ? -up : down);
      out += `position:relative!important;top:${by}px!important;bottom:auto!important;`;
      [up, down] = m('top') > 0 ? [0, up + down] : [up + down, 0];
    }
    if (up) out += `margin-top:${m('top') - up}px!important;`;
    if (down) out += `margin-bottom:${m('bottom') - down}px!important;`;
    return out;
  };

  /** The group the content of `b` is painted in; decides where its own box is painted, too. @param {Box} b @returns {Group|null} */
  const homeOf = (b) => {
    if (b.home !== undefined) return b.home;
    if (b === top) return (b.home = b.e.cs.visibility === 'visible' ? { root: b, boxes: [] } : null);
    const around = b.up ? homeOf(b.up) : null;
    const { cs, src } = b.e;
    // (a reflection shows what is in the element only)
    if (!still(b) || (used.has('box-reflect') && cs.getPropertyValue('-webkit-box-reflect') !== 'none')) return (b.home = null);
    const own = cs.position === 'absolute' || cs.position === 'fixed' || cs.position === 'sticky' || cs.zIndex !== 'auto' || cs.float !== 'none' || effect(cs);
    const clips = cs.overflowX !== 'visible' || cs.overflowY !== 'visible';
    const paintable = b.decorated && !PARTS.test(cs.display) && src !== req.held && !broken(b)
      && !(cs.display.startsWith('table') && (cs.borderCollapse === 'collapse' || (used.has('empty-cells') && cs.emptyCells === 'hide'))) && !(CONTROLS.test(src.localName) && /url\(|appearance: none !/.test(b.e.clone.getAttribute('style') ?? '')) && src.localName !== 'fieldset';
    if (own) {
      b.home = around || cs.position !== 'static' ? group(b) : null;
      // a box with a z-index of -1 in it is over its background and would be under the layer; a clip cuts the layer at the border
      if (paintable && b.home && !(clips && (/[1-9]/.test(b.width) || cs.boxShadow !== 'none')) && !(zMayBeNegative && ['::before', '::after'].some((p) => win.getComputedStyle(src, p).zIndex !== 'auto'))
        && !(zMayBeNegative && layered.some((o) => n(o.e.cs.zIndex) < 0 && within(o, b))) && lookOf(b) !== null) b.own = b.home;
      if (clips && b.home && !clipFits(b)) b.home = b.own = null;
      return b.home;
    }
    if (!around) return (b.home = null);
    if (b.up) sort(b.up);
    // it overlaps a box before it: the two would change places
    if (b.over || (cs.position === 'relative' && crossed(b))) return (b.home = null);
    if (paintable && lookOf(b) !== null) b.own = around;
    const home = clips || (b.decorated && !b.own) ? group(b) : around;
    if (clips && home && !clipFits(b)) return (b.home = b.own = null);
    return (b.home = home);
  };

  /** does the picture paint it wrong wherever it is? @param {Box} b @returns {boolean} */
  const rough = (b) => /\.\d/.test((b.width ||= b.e.cs.borderWidth)) || losesShadow(b.e.cs);
  // (the whole px of the picture are where the edges go: nothing else is to be done)
  if (grid === 1 && !all.some(rough)) return result;
  for (const b of all) {
    const { cs, src } = b.e;
    if (b === top || b.hidden || src.localName === 'svg' || cs.visibility !== 'visible') continue;
    b.width ||= cs.borderWidth;
    b.decorated = /[1-9]/.test(b.width) || !CLEAR.test(cs.backgroundColor) || cs.backgroundImage !== 'none' || cs.boxShadow !== 'none';
  }
  /** @type {Box[]} */
  const icons = [];
  /** @type {Set<Group>} */
  const groups = new Set();
  /** @type {Set<Box>} */
  const wanted = new Set();
  /** Paint `b` in the layer, and what is behind it there @param {Box} b @returns {boolean} can it be? */
  const want = (b) => {
    const e = edgesOf(b);
    if (e.r <= e.l || e.b <= e.t) return true;
    homeOf(b);
    if (!b.own) return false;
    for (let k = /** @type {Box|null} */ (b); k; k = k.up) {
      if (k.own === b.own) wanted.add(k);
      if (k === b.own.root) break;
    }
    groups.add(b.own);
    return true;
  };
  for (let i = all.length - 1; i >= 0; i--) {
    const b = all[i];
    const { cs, src } = b.e;
    if (b === top || cs.visibility !== 'visible') continue;
    if (ICONS.test(src.localName) || (src.localName === 'input' && MARKS.test(/** @type {HTMLInputElement} */ (src).type))) {
      icons.push(b);
      b.home = null;
      // (the clips around it)
      if (b.up && grid !== 1 && wrong(edgesOf(b))) homeOf(b.up);
      continue;
    }
    // (the parents come later: a box painted in the layer needs what is behind it there too)
    if (b.decorated && !wanted.has(b) && (rough(b) || (grid !== 1 && wrong(edgesOf(b))))) want(b);
  }
  // what a box inherits from one that paints nothing any more
  if (inherits && wanted.size) {
    for (const b of all) {
      if (!b.decorated || !b.up || wanted.has(b) || !wanted.has(b.up) || want(b)) continue;
      const { cs } = b.e;
      appendInlineStyle(b.e.clone, `background-color:${cs.backgroundColor}!important;background-image:${cs.backgroundImage}!important;border-color:${cs.borderColor}!important`);
    }
  }

  /** @type {Map<string, string[]>} the elements of the layers by what they paint */
  const looks = new Map();
  let places = '', count = 0;
  for (const b of all) if (wanted.has(b)) /** @type {Group} */ (b.own).boxes.push(b);
  /** how wide the clone's border is: what is not a whole number of px is added to the padding, where it can be */
  const borderOf = (/** @type {Box} */ b, /** @type {string} */ side) => { const w = n(b.e.cs.getPropertyValue(`border-${side}-width`)); return wanted.has(b) || w >= 1 ? Math.floor(w) : Math.ceil(w); };
  /** by how much the clip of `b` is larger on a side @param {Box} b @param {Side} s */
  const grown = (b, s) => (b.grow && clipped.has(b) ? b.grow[s] : 0);
  for (const g of groups) {
    // the layer is the last child of the stacking context, or of a box with nothing but text in it where a selector would see that
    const { root } = g;
    const holder = mayAdd(root.e.clone) ? root : g.boxes.find((b) => b !== root && !zMayBeNegative && !b.e.clone.childElementCount && b.e.clone.hasChildNodes() && !CONTROLS.test(b.e.src.localName) && b.e.cs.display !== 'inline');
    let from = holder ?? root;
    while (from !== root && from.e.cs.position === 'static' && from.up) from = from.up;
    if (holder && from.e.src.localName !== 'fieldset') { g.holder = holder; g.from = from; continue; }
    for (const b of g.boxes) wanted.delete(b);
    groups.delete(g);
  }
  /** @type {Set<Box>} the boxes whose clip is put where the page has it */
  const clipped = new Set();
  for (const b of all) if (b.grow && b.home?.root === b && (!b.decorated || wanted.has(b))) clipped.add(b);
  for (const b of clipped) {
    const { cs, src, clone } = b.e;
    const e = edgesOf(b), grow = /** @type {Record<Side, number>} */ (b.grow);
    const wide = e.r - e.l + grow.l + grow.r, high = e.b - e.t + grow.t + grow.b;
    // (the box a clip-path is measured from has its corner and its size rounded, each by itself; below 0: past it, up to the clip of the overflow)
    const x = drawnX(e.l - grow.l), y = drawnY(e.t - grow.t);
    const border = (/** @type {string} */ side) => n(cs.getPropertyValue(`border-${side}-width`));
    const at = { t: live(e.t) + border('top') - y, r: x + round(wide, 1) - live(e.r) + border('right'), b: y + round(high, 1) - live(e.b) + border('bottom'), l: live(e.l) + border('left') - x };
    const all4 = cuts(cs, 'l') && cuts(cs, 't');
    let own = `clip-path:inset(${/** @type {Side[]} */ (['t', 'r', 'b', 'l']).map((s) => (cuts(cs, s) ? px(at[s]) : '-99999px')).join(' ')}${all4 ? corners(cs) : ''})!important;`;
    if (grow.l + grow.t + grow.r + grow.b > 0) {
      own += `box-sizing:border-box!important;flex:none!important;width:${wide}px!important;height:${high}px!important;`
        + `min-width:0!important;min-height:0!important;max-width:none!important;max-height:none!important;${margins(b, grow)}`;
      for (const o of layered) {
        const { cs: oc, clone: at } = o.e;
        if (placedIn(o, b)) appendInlineStyle(at, `${SIDES.map(([s, side]) => `${side}:${n(oc[side]) + grow[s]}px!important;`).join('')}width:${oc.width}!important;height:${oc.height}!important;`);
      }
    }
    appendInlineStyle(clone, own);
    result.fixed.add(src);
  }
  for (const b of all) {
    if (!clipped.has(b) && !(wanted.has(b) && /\.\d/.test(b.width))) continue;
    const { cs, src, clone } = b.e;
    let own = '';
    for (const [s, side] of SIDES) {
      const w = n(cs.getPropertyValue(`border-${side}-width`));
      const more = (wanted.has(b) ? w % 1 : 0) + grown(b, s);
      if (!more) continue;
      if (w % 1) own += `border-${side}-width:${Math.floor(w)}px!important;`;
      own += `padding-${side}:${n(cs.getPropertyValue(`padding-${side}`)) + more + gutter(src, cs, side)}px!important;`;
    }
    if (own) appendInlineStyle(clone, own);
  }
  for (const g of groups) {
    const { root } = g;
    const holder = /** @type {Box} */ (g.holder), from = /** @type {Box} */ (g.from);
    const at = edgesOf(from);
    const inner = g.boxes.find((b) => b !== root) ?? root;
    const x = at.l - grown(from, 'l') + borderOf(from, 'left') - (from === root ? root.e.src.scrollLeft - (inner.e.shiftX - root.e.shiftX) : 0);
    const y = at.t - grown(from, 't') + borderOf(from, 'top') - (from === root ? root.e.src.scrollTop - (inner.e.shift - root.e.shift) : 0);
    // the corner of the layer, on a whole px of the picture
    const left = drawnX(x), upper = drawnY(y);
    const layer = doc.createElement(LAYER);
    setInlineStyle(layer, `left:${px(left - x)}!important;top:${px(upper - y)}!important;transform:scale(${1 / grid})!important`);
    for (const b of g.boxes) {
      const { cs, clone, src } = b.e;
      const look = /** @type {string} */ (lookOf(b));
      // (rules by id, not inline styles: the page would parse each of those)
      const id = `${BOX}-${count++}`, same = looks.get(look);
      if (same) same.push(`#${id}`); else looks.set(look, [`#${id}`]);
      const e = edgesOf(b);
      const el = doc.createElement(BOX);
      el.id = id;
      const whole = (/** @type {number} */ v) => Math.round(v * grid * 1e3) / 1e3;
      places += `#${id}{left:${whole(live(e.l) - left)}px!important;top:${whole(live(e.t) - upper)}px!important;width:${whole(live(e.r) - live(e.l))}px!important;height:${whole(live(e.b) - live(e.t))}px!important}`;
      layer.appendChild(el);
      let own = '';
      if (cs.boxShadow !== 'none') own += `box-shadow:${exact ? 'none' : shadows(cs.boxShadow, true)}!important;outline:none!important;${cs.filter === 'none' ? 'filter:none!important;' : ''}`;
      if (/!\s*important/.test(clone.getAttribute('style') ?? '')) own += 'background:none!important;border-color:transparent!important;outline:none!important;';
      if (own) appendInlineStyle(clone, own);
      clone.setAttribute('data-hic-box', '');
      result.bare.add(src);
    }
    const { cs } = root.e;
    const make = root === top ? '' : `${cs.position === 'static' ? 'position:relative!important;' : ''}isolation:isolate!important`;
    if (make) appendInlineStyle(root.e.clone, make);
    holder.e.clone.appendChild(layer);
    result.fixed.add(holder.e.src);
    result.fixed.add(root.e.src);
  }
  if (result.bare.size) result.css = `${BOX_RULE}${[...looks].map(([look, ids]) => `${ids.join()}{${look}}`).join('')}${places}`;

  const stuck = (/** @type {Box|null} */ b) => { for (; b; b = b.up) if (b.stuck) return true; return false; };
  for (const b of grid === 1 ? [] : icons) {
    const { src, clone } = b.e;
    const e = edgesOf(b);
    if (e.r <= e.l || e.b <= e.t) continue;
    let x = live(e.l) - drawnX(e.l), y = live(e.t) - drawnY(e.t);
    let size = '';
    if (src.localName !== 'svg' && !CONTROLS.test(src.localName)) {
      const w = (live(e.r) - live(e.l)) / (drawnX(e.r) - drawnX(e.l)), h = (live(e.b) - live(e.t)) / (drawnY(e.b) - drawnY(e.t));
      if ((Math.abs(w - 1) > 1e-4 || Math.abs(h - 1) > 1e-4) && Number.isFinite(w * h) && w * h > 0) size = `transform-origin:0 0!important;scale:${w.toFixed(5)} ${h.toFixed(5)}!important;`;
    }
    if (Math.abs(x) < 1e-3) x = 0;
    if (Math.abs(y) < 1e-3) y = 0;
    if (!x && !y && !size) continue;
    if (!still(b) || stuck(b) || covered(b)) continue;
    appendInlineStyle(clone, `translate:${px(x)} ${px(y)}!important;${size}`);
    result.moved.add(src);
  }
  return result;
}
