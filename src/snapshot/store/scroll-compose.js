/**
 * Scroll compositor, store side. A scroll step of an eligible scroller (snapshot/capture/scroll-pages.js) is shown in the very next rendering update without a build:
 * the scrollport of the retained surface is composed from cached PAGES (the port rendered at other offsets, pinned sticky elements hidden) shifted by whole surface
 * pixels, then every pinned element is drawn from its own tile at its live position. A rounded scrollport is composed inside its rounded clip, over a BACKDROP tile
 * (the scroller without its content), from pages and pins rendered with square corners. Pages are built ahead in the post-frame pump (side builds), from the moment
 * the scroller is seen (the pointer over it, or its first scroll event), or, on a touch-first device, while the page is quiet (prepare `early`: a finger's first
 * contact is its gesture). The snapshot stays the authority: a tile always lands when the scrolling stops.
 *
 * Validity, per scroller: damage that does not reach into the scroller's content box (a counter elsewhere in the drawable) leaves its pages as they are; damage
 * inside the content box (a :hover row, a row updated by script) marks that part of every page captured before it DIRTY, and a pinned element it reaches is rendered
 * again; damage that has no rect or covers the whole scroller (on Gecko, any damage inside the content) drops the cache. A dirty part is never composed: the step
 * falls back to the plain path, whose tile repairs the pages (its pixels are copied into them), and a page that stays dirty where it is needed is rebuilt. Damage
 * inside the visible port is checked for an obstruction (an element outside the scroller over the port, which a page must not carry) before the next composition,
 * and a pinned element the damage reaches against the pin requirements (a header that turned translucent). Before its first composition the port is checked in
 * pixels (ScrollPlan.cover, vet): rendered without the scroller's content, nothing but the scroller's background may show there. Everything the plan cannot vouch
 * for keeps the plain path. Past an end of the scroll range (Safari's rubber band) the rows beyond the content are a BLANK page: the scroller without its content.
 * Module: snapshot-store (src/snapshot/store/*).
 */

import { intersectRect } from '../../util/rect.js';
import { subtractRects } from './damage.js';

/** @typedef {import('../../contracts/types.js').Rect} Rect */
/** @typedef {import('../../contracts/types.js').ScrollPlan} ScrollPlan */
/** @typedef {import('./pump.js').Entry} Entry */
/** @typedef {import('./pump.js').Geometry} Geometry */
/** @typedef {HTMLCanvasElement|OffscreenCanvas} Surface */
/** @typedef {{el: Element, top: number, x?: boolean, hide: Element[], bars?: 'track'|'thumb', shape?: 'square'|'backdrop'|'cover', fills?: string[], memo?: Map<Element, import('../../contracts/types.js').TailMemo>}} PageRequest */

/** pages kept per scroller (each one scrollport of surface pixels) */
const MAX_PAGES = 4;
/** scrollers with a cache per drawable */
const MAX_SCROLLERS = 2;
/** a refused scroller is planned again only after newer damage or a move on screen, and at most this often (a scan of its subtree, a hit-test grid) */
const REPLAN_MS = 1000;
/** consecutive steps a needed page may stay dirty before it is rebuilt instead of waiting for a tile to repair it */
const MAX_MISSES = 2;
/** damage rects inside a scroller kept while its plan is being made (more: the plan is made again) */
const MAX_PENDING_RECTS = 16;
/** pixels of the cover checks read and tested per post-frame job (scroll-compose.js vet: about 1 ms each, headless Chrome 156): one band, of one tile or across them */
const VET_PIXELS = 1 << 18;
/**
 * a read of ONE pixel of a cover tile, in a later task than the tile's first read and with nothing drawn since, that takes longer than this: the read costs by the
 * call, not by the pixel. Safari 27.0.1 on macOS waits for its GPU process in every getImageData that follows a drawing or comes in a later task (a 716 x 860 px
 * tile: 40 to 50 ms whatever the rect, for each band of 366 rows as for one pixel, and 0.2 ms for a second read in the same task; Chrome 156 and Safari on an iPad:
 * under 0.3 ms for such a pixel, 1 to 3 ms a band). Such a tile is read whole, in one task. Not the first read of a tile, which also waits for its picture to be
 * drawn in every browser, and not a band, which allocates a megabyte: both crossed 5 ms on a busy machine in Chrome, once each in a full run of the unit tests
 */
const VET_SLOW_MS = 5;
/** pages a scroller planned ahead gets at once (prepare `early`): the one under its port and the next, enough for the first steps of a gesture; the others prefetch wants follow one by one (more) */
const AHEAD_PAGES = 2;

/**
 * @typedef {Object} Page
 * @property {number} top  scroll offset the page was rendered at (whole surface pixels): scrollTop, or scrollLeft for a plan along x (ScrollPlan.x)
 * @property {Surface|null} pad  null while it is being built
 * @property {number|null} seq  damage sequence number when its capture read the DOM (null: not captured yet)
 * @property {boolean} [blank]  no content: the rows past an end of the scroll range (prefetch)
 * @property {Rect[]} dirty  stale parts, CONTENT pixels (across the scroll axis: surface px; along it: surface px from the scroll origin, i.e. port row + round(offset * scale))
 * @property {number[]} dirtySeq  the damage sequence number of each dirty rect
 * @property {number} misses  steps in a row that needed a dirty part of this page
 * @property {boolean} [extra]  planned ahead after the first AHEAD_PAGES (more): a finger landing gives up this page only, not the cache
 */

/**
 * @typedef {Object} Pending  a plan being made (prepare): what changed in the drawable since its first step (damaged), for the install
 * @property {boolean} stale  damage an installed plan would not survive (no rect, or one that covers the scroller): the rules were read before it
 * @property {Rect[]} rects  damage that reached into the scroller (frame css): checked for an obstruction at the install; a Gecko plan (ScrollPlan.whole) is made again
 */

/**
 * @typedef {Object} Cache  one scroller of one drawable
 * @property {Element} el
 * @property {Geometry} geo
 * @property {ScrollPlan} plan
 * @property {Rect} portPx  the scrollport in surface pixels (snapped)
 * @property {Rect} vetPx  the scrollport in the pixels of a cover tile (install: one pixel per cell of ScrollPlan.grid, else the surface's)
 * @property {Page[]} pages
 * @property {Map<Element, {pad: Surface|null, w: number, h: number}>} pins
 * @property {{track: {pad: Surface|null, px: Rect}, thumb: {pad: Surface|null, px: Rect, top: number}}|null} bar  classic bar tiles: the track (thumb hidden) and the thumb alone, captured at offset `top`
 * @property {{pad: Surface|null, px: Rect}|null} backdrop  a rounded scroller: its padding box (port and classic bar) without the content (border, background, what is behind the corners)
 * @property {Rect[]} corners  a rounded scroller: the corner squares of its padding box, surface px (the curve and its antialiasing lie inside them)
 * @property {number|null} shown  scrollTop the surface's scrollport shows (null = not known to be one offset)
 * @property {boolean} queued  a composition was promised to the next commit
 * @property {number} last  previous live scrollTop seen (direction of the next page)
 * @property {Rect[]} unverified  damage rects that reach into the visible port (frame css) not yet checked for an obstruction
 * @property {Set<Element>} recheck  pinned elements changed since the last composition: checked against the pin requirements before the next (ScrollPlan.pinnable)
 * @property {Rect[]} relayer  changes inside the content since the last composition, for a pin of z-index auto or 0: checked before the next (ScrollPlan.unlayered)
 * @property {number} vet  checks of ScrollPlan.cover not passed yet (their tile building, or read in part): no composition until they have
 * @property {Check[]} checks  the cover checks whose tile landed and whose first band was read, in the order their tiles landed: the next post-frame job reads on
 * @property {boolean} vetting  a post-frame job reads the next band of `checks`
 * @property {Map<Element, import('../../contracts/types.js').TailMemo>} memo  layout the page builds measured once (CaptureRequest.scroll.memo); emptied by every change of the content
 * @property {boolean} early  planned ahead and not scrolled yet: its builds queued before a finger landed stop (yieldToInput)
 * @property {number} used  when it was planned or last served a step (shed: the least recently used give way first)
 */

/** @typedef {{pad: Surface|null, seq?: number|null, check?: (pad: Surface) => void}} Slot  where a side build keeps its tile (a page, a pinned element, a bar, a backdrop), or what checks it */

/**
 * @typedef {Object} Check  a cover check under way (vet)
 * @property {Surface} pad  its tile
 * @property {{x: number, y: number}} at  the port in the tile (tile px)
 * @property {number} w  the port's size, tile px
 * @property {number} h
 * @property {Rect[]} skip  what is left out, in the port's pixels: the corner squares of a rounded port, the tile's own corner pixels (ScrollPlan.softCorners)
 * @property {number[]|null} want  r, g, b of the cover colour, or null: the colour (and alpha) of the port's centre (read with the first band)
 * @property {number} y  the next row of the port to read
 */

/**
 * @typedef {Object} ComposeDeps
 * @property {(scroller: Element, drawable: Element) => ScrollPlan|null|Iterator<void, ScrollPlan|null, void>} plan  a plan, or the steps that produce it (one post-frame task each)
 * @property {(scroller: Element) => 'sticky'|null} [why]  the planner's reason for its last refusal of a scroller, when it names one
 * @property {(entry: Entry, rectCss: Rect, geo: Geometry, scroll: PageRequest) => string|string[]|null} capture  data: URL of a crop (of a cover request, one per fill), null on failure
 * @property {(url: string) => Promise<HTMLImageElement>} decode
 * @property {(w: number, h: number) => Surface} canvas
 * @property {(entry: Entry, run: () => void, first?: boolean) => void} schedule  queue a side build for the post-frame pump (`first`: before those already queued)
 * @property {() => number} [now]
 * @property {() => number} [room]  bytes of options.maxTotalSurfaceBytes still free (every retained surface and every planned page or tile counted)
 * @property {(entry: Entry) => void} [over]  a page or a scroller's tiles did not fit `room` (reported once)
 */

/**
 * css rect of the drawable frame -> whole surface pixels, each edge snapped as the image snaps it: to the nearest surface pixel (an image laid out at device scale), or,
 * with `grid` (ScrollPlan.grid, css px), to the nearest multiple of the grid in the image's layout coordinates (frame + ink) and then scaled (WebKit lays the image out
 * at css scale and snaps every box edge to whole css px before its transform scales it).
 * @param {Rect} r @param {Geometry} geo @param {number} [grid]
 * @returns {Rect}
 */
export function snapPx(r, geo, grid) {
  const s = geo.scale;
  if (grid) {
    const g = (/** @type {number} */ v) => Math.round(v / grid) * grid * s;
    const gx = g(r.x + geo.ink.left), gy = g(r.y + geo.ink.top);
    return { x: gx, y: gy, width: g(r.x + r.width + geo.ink.left) - gx, height: g(r.y + r.height + geo.ink.top) - gy };
  }
  const x0 = edge((r.x + geo.ink.left) * s);
  const y0 = edge((r.y + geo.ink.top) * s);
  return { x: x0, y: y0, width: edge((r.x + r.width + geo.ink.left) * s) - x0, height: edge((r.y + r.height + geo.ink.top) * s) - y0 };
}

/**
 * PURE. A surface coordinate snapped as the image snaps a box edge: put on its LayoutUnit grid (1/64 px) first, then to the nearest pixel, a half up. A live rect reads
 * back in single precision, a hair off the grid: the content edge of a list column 400.4 css px wide at DPR 1.25 came out at 549.49999 surface px, where the engine
 * has 549.5 and snaps it to 550, so the port of every page and composed frame was one device column narrower than the settled tile (that column kept older pixels).
 * @param {number} v surface px @returns {number}
 */
const edge = (v) => Math.round(Math.round(v * 64) / 64);

/** @param {Rect} r @param {Geometry} geo @param {number} [grid] see snapPx @returns {Rect} css rect of the drawable frame -> surface pixels, rounded out (to the grid) */
const outPx = (r, geo, grid) => {
  const s = geo.scale;
  if (grid) {
    const x0 = Math.floor((r.x + geo.ink.left) / grid) * grid * s, y0 = Math.floor((r.y + geo.ink.top) / grid) * grid * s;
    return { x: x0, y: y0, width: Math.ceil((r.x + r.width + geo.ink.left) / grid) * grid * s - x0, height: Math.ceil((r.y + r.height + geo.ink.top) / grid) * grid * s - y0 };
  }
  const x0 = Math.floor((r.x + geo.ink.left) * s);
  const y0 = Math.floor((r.y + geo.ink.top) * s);
  return { x: x0, y: y0, width: Math.ceil((r.x + r.width + geo.ink.left) * s) - x0, height: Math.ceil((r.y + r.height + geo.ink.top) * s) - y0 };
};

/**
 * PURE. The surface row of scroll offset `top`: the offset the image renders, in surface pixels. Without a grid, the nearest surface pixel (Chromium renders a
 * fractional offset); with one, the nearest multiple of the grid (WebKit renders a scroll offset at whole css px: a page asked at 133.333 shows 133, one at 133.5
 * shows 134, measured in Mobile Safari 26.4 at DPR 3).
 * @param {number} top css px @param {number} s scale @param {number} [grid] css px
 * @returns {number}
 */
export function rowOf(top, s, grid) {
  return grid ? away(top / grid) * grid * s : away(top * s);
}

/** nearest whole number, a half away from 0: an offset of a right-to-left scroller is negative, and the engines round it as its mirror image @param {number} v */
const away = (v) => Math.sign(v) * Math.round(Math.abs(v));

/** the part of the port `R` from `at` on, `len` px long, along the scroll axis @param {boolean|undefined} x @param {Rect} R @param {number} at @param {number} len @returns {Rect} */
const strip = (x, R, at, len) => (x ? { x: at, y: R.y, width: len, height: R.height } : { x: R.x, y: at, width: R.width, height: len });

/** `r` moved by `d` along the scroll axis @param {boolean|undefined} x @param {Rect} r @param {number} d @returns {Rect} */
const moved = (x, r, d) => (x ? { ...r, x: r.x + d } : { ...r, y: r.y + d });

/**
 * PURE. Is scroll offset `top` a whole number of surface pixels (ScrollPlan.whole)? Gecko renders a scroll offset at its exact value (app units of 1/60 css px) and then
 * snaps each box edge to surface pixels on its own (Firefox 157, a 1 px line 22 css px below the port: at scale 3 an offset of 133 puts it on surface row 66, 133.2 on
 * row 65, 133.6 on 64), so a page is a whole-pixel shift of the image at another offset only when both offsets are whole surface pixels.
 * @param {number} top css px @param {number} s scale @returns {boolean}
 */
export function wholeRow(top, s) {
  return Math.abs(top * s - Math.round(top * s)) < 1e-6;
}

/** @param {Rect} px @param {Geometry} geo @returns {Rect} surface pixels -> css rect of the drawable frame */
const toCss = (px, geo) => ({ x: px.x / geo.scale - geo.ink.left, y: px.y / geo.scale - geo.ink.top, width: px.width / geo.scale, height: px.height / geo.scale });

/** @param {Rect} a @param {Rect} b */
const sameRect = (a, b) => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5;

/** @param {Rect} r @returns {number} */
const area = (r) => r.width * r.height;

/** @param {Rect} a @param {Rect} b */
const meets = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

/** @param {Rect} outer @param {Rect} inner */
const holds = (outer, inner) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;

/** @param {ScrollPlan} plan @returns {Rect} the scroller's padding box: the port and a classic vertical bar's gutter */
const paddingBox = (plan) => (plan.bar ? { ...plan.port, width: plan.port.width + plan.bar.gutter.width } : plan.port);

/** @param {Geometry} a @param {Geometry} b */
const sameGeo = (a, b) => a.scale === b.scale && a.widthPx === b.widthPx && a.heightPx === b.heightPx && a.ink.left === b.ink.left && a.ink.top === b.ink.top;

/** @param {Element} el @param {boolean} [x] ScrollPlan.x @returns {number} the live offset along the scroll axis */
const topOf = (el, x) => (x ? el.scrollLeft : el.scrollTop);

/** @param {Element} el @returns {string} the scroller's box in the viewport ('' for the fake scrollers of the unit tests, which have none) */
const placeOf = (el) => {
  if (typeof el.getBoundingClientRect !== 'function') return '';
  const r = el.getBoundingClientRect();
  return `${r.left},${r.top},${r.width},${r.height}`;
};

/**
 * PURE. Does a set of pages cover the scrollport at `top`? Rows are surface pixels; a page at `p` shows port row j at view row j + rowOf(p) - rowOf(top).
 * @param {number[]} tops @param {number} top @param {number} rows port height in surface pixels @param {number} s @param {number} [grid] see rowOf
 * @returns {boolean}
 */
export function covers(tops, top, rows, s, grid) {
  const base = rowOf(top, s, grid);
  const spans = tops.map((p) => rowOf(p, s, grid) - base).map((off) => [Math.max(0, off), Math.min(rows, off + rows)]).filter(([a, b]) => b > a).sort((u, v) => u[0] - v[0]);
  let reach = 0;
  for (const [a, b] of spans) {
    if (a > reach) return false;
    reach = Math.max(reach, b);
  }
  return reach >= rows;
}

/**
 * PURE. The corner squares of a rounded port (surface px, one pixel of antialiasing margin), clipped to the port.
 * @param {Rect} portPx @param {NonNullable<ScrollPlan['round']>} round inner radii, css px @param {number} s
 * @returns {Rect[]}
 */
export function cornerSquares(portPx, round, s) {
  const { x, y, width: w, height: h } = portPx;
  const size = (/** @type {{x: number, y: number}} */ r) => ({ w: Math.min(w, Math.ceil(r.x * s) + 1), h: Math.min(h, Math.ceil(r.y * s) + 1) });
  const tl = size(round.tl), tr = size(round.tr), br = size(round.br), bl = size(round.bl);
  return [
    { x, y, width: tl.w, height: tl.h }, { x: x + w - tr.w, y, width: tr.w, height: tr.h },
    { x: x + w - br.w, y: y + h - br.h, width: br.w, height: br.h }, { x, y: y + h - bl.h, width: bl.w, height: bl.h },
  ].filter((r) => r.width > 1 && r.height > 1);
}

/**
 * PURE. ScrollPlan.cover's test of a port's pixels (`data`: RGBA, `width` x `height`): every pixel is `want` (r, g, b and opaque, or r, g, b, a), or, with no
 * `want`, every pixel is the same. The pixels inside `skip` (rects in the same pixels: the corner squares of a rounded port, where what lies behind the corner shows) are left out.
 * @param {Uint8ClampedArray} data @param {number} width @param {number} height @param {number[]|null} want @param {Rect[]} skip @returns {boolean}
 */
export function vetPixels(data, width, height, want, skip) {
  const px = new Uint32Array(data.buffer, data.byteOffset, width * height);
  const out = (/** @type {number} */ i) => { const x = i % width, y = (i - x) / width; return skip.some((q) => x >= q.x && x < q.x + q.width && y >= q.y && y < q.y + q.height); };
  let ref = want ? new Uint32Array(new Uint8ClampedArray(want.length === 4 ? want : [...want, 255]).buffer)[0] : undefined;
  for (let i = 0; ref === undefined && i < px.length; i++) if (!out(i)) ref = px[i];
  for (let i = 0; i < px.length; i++) if (px[i] !== ref && !out(i)) return false;
  return true;
}

/** Bytes of a cache's pages and tiles: those decoded (`held`), or every one planned. @param {Cache} c @param {boolean} held @returns {number} */
function cacheBytes(c, held) {
  let n = 0;
  const add = (/** @type {Surface|null} */ pad, /** @type {number} */ px) => { n += held ? (pad ? pad.width * pad.height : 0) : px; };
  for (const p of c.pages) add(p.pad, area(c.portPx));
  for (const p of c.pins.values()) add(p.pad, p.w * p.h);
  if (c.bar) { add(c.bar.track.pad, area(c.bar.track.px)); add(c.bar.thumb.pad, area(c.bar.thumb.px)); }
  if (c.backdrop) add(c.backdrop.pad, area(c.backdrop.px));
  // the cover checks' tiles, held until they are read (vet: one per cover colour, and the backdrop of a scroller that is not opaque; a rounded scroller's backdrop
  // is one of them, counted above)
  if (!held) n += Math.min(c.vet, (c.plan.cover?.length ?? 0) + (c.backdrop || c.plan.opaque ? 0 : 1)) * area(c.vetPx);
  // (decoded: those whose bands wait to be read)
  else for (const k of c.checks) if (k.pad !== c.backdrop?.pad) n += k.pad.width * k.pad.height;
  return n * 4;
}

/**
 * Why the planner had no plan for `el`, as far as the compositor can tell after the fact: focus or a non-collapsed selection inside the scroller (two of the rules
 * of scroll-pages.js planSteps; another rule may also have refused it), else 'sticky' when the planner names a sticky element it cannot pin, else 'plan' (its other
 * rules). Read on a refusal only, never per step.
 * @param {Element} el @param {ComposeDeps['why']} why @returns {'focus'|'selection'|'sticky'|'plan'}
 */
function noPlan(el, why) {
  // the focused element of the scroller's own tree (inside a shadow root, the document's is its host)
  const doc = el.ownerDocument, active = /** @type {Document|ShadowRoot|undefined} */ (el.getRootNode?.())?.activeElement ?? doc?.activeElement, sel = doc?.getSelection();
  return active && active !== el && el.contains(active) ? 'focus' : sel?.rangeCount && !sel.isCollapsed && sel.getRangeAt(0).intersectsNode(el) ? 'selection' : why?.(el) ?? 'plan';
}

/** @param {ComposeDeps} deps */
export function createScrollCompositor(deps) {
  const now = deps.now ?? (() => performance.now());
  /** @type {WeakMap<Entry, Map<Element, Cache>>} */
  const caches = new WeakMap();
  /** @type {WeakMap<Entry, Map<Element, {at: number, seq: number, place: string}>>} scrollers without a plan: planned again after newer damage or a move, at most every REPLAN_MS */
  const refused = new WeakMap();
  /** @type {WeakMap<Entry, Map<Element, Pending>>} scrollers of a drawable whose plan waits for the pump or is being made in steps */
  const planning = new WeakMap();
  /** @type {WeakMap<Entry, number>} side builds in flight per drawable */
  const inFlight = new WeakMap();
  /** @type {WeakSet<Element>} scrollers planned ahead (prepare `ahead`) and not scrolled since: not planned ahead again, whatever drops their cache */
  const ahead = new WeakSet();
  /** input epoch: a finger landing (yieldToInput) stops the builds of what is planned ahead */
  let epoch = 0;
  /** damage sequence: pages, dirty parts and tiles are ordered by it */
  let seq = 0;
  /** a read costs by the call in this browser (VET_SLOW_MS), and whether that was asked yet: once, at the first later band of a tile (vet) */
  let slowRead = false, probed = false;
  /** diagnostics (SnapshotStats.scroll) */
  const counters = { plans: 0, refusals: 0, pages: 0, pins: 0, failed: 0, composed: 0, fallbacks: 0, dropped: 0, droppedGeometry: 0, kept: 0, dirtied: 0, patched: 0, dirtyMisses: 0, obstructed: 0, budget: 0, stale: 0 };
  /** `refusals` by reason (SnapshotStats.scroll.refusedBy): they add up to it */
  const refusedBy = { plan: 0, focus: 0, selection: 0, scale: 0, shape: 0, budget: 0, pinned: 0, sticky: 0, cover: 0 };
  const room = deps.room ?? (() => Infinity);

  /** Does `bytes` more fit the surface budget? Counted and reported when not. @param {Entry} entry @param {number} bytes @returns {boolean} */
  const fits = (entry, bytes) => {
    if (bytes <= room()) return true;
    counters.budget++;
    deps.over?.(entry);
    return false;
  };

  /** @param {Entry} entry @returns {Map<Element, Cache>} */
  const mapOf = (entry) => {
    let m = caches.get(entry);
    if (!m) caches.set(entry, (m = new Map()));
    return m;
  };

  /** @param {Entry} entry @param {number} d */
  const track = (entry, d) => inFlight.set(entry, (inFlight.get(entry) ?? 0) + d);

  /**
   * Build a crop and keep it as pixels in `slot.pad` if the cache is still the current one when it lands. A cover request (`scroll.fills`) builds one tile per fill,
   * one slot each, from one capture; their decodes run side by side.
   * @param {Entry} entry @param {Cache} cache @param {Rect} px @param {PageRequest} scroll @param {Slot|Slot[]} slot
   */
  function build(entry, cache, px, scroll, slot, geo = cache.geo) {
    const at = epoch;
    const slots = Array.isArray(slot) ? slot : [slot];
    deps.schedule(entry, () => {
      if (mapOf(entry).get(cache.el) !== cache) return;
      if (cache.early && at !== epoch) {
        const page = /** @type {Page} */ (slots[0]);
        // the pages before an extra one are built: the gesture has them, and the next rest goes on (prepare)
        if (page.extra) cache.pages.splice(cache.pages.indexOf(page), 1);
        else { ahead.delete(cache.el); drop(entry, cache); }
        return;
      }
      if ('seq' in slots[0]) slots[0].seq = seq;
      const got = deps.capture(entry, toCss(px, geo), geo, scroll);
      if (!got) { counters.failed++; drop(entry, cache); return; }
      const urls = Array.isArray(got) ? got : [got];
      // fewer tiles than fills (the scroller was not cloned): not vouched for
      if (urls.length < slots.length) { drop(entry, cache); refusal(entry, cache.el, 'cover'); return; }
      if ('seq' in slots[0]) counters.pages++; else counters.pins += slots.length;
      slots.forEach((s, i) => {
        track(entry, 1);
        deps.decode(urls[i]).then((img) => {
          if (mapOf(entry).get(cache.el) === cache) {
            const pad = deps.canvas(px.width, px.height);
            /** @type {CanvasRenderingContext2D} */ (pad.getContext('2d')).drawImage(img, 0, 0, px.width, px.height);
            s.pad = pad;
            s.check?.(pad);
          }
          img.src = '';
        }, () => drop(entry, cache)).finally(() => track(entry, -1));
      });
      if ('seq' in slots[0]) more(entry, cache);
    });
  }

  /**
   * The next page prefetch wants of a scroller planned ahead whose pages so far are all built, one per job, so that a finger landing waits for one build at most. Without
   * them the first scroll event asked for the third page, a build inside the gesture (about 30 ms in Safari on an iPad: one frame lost in every first drag). Only when
   * a scroller of the same size would still find room for its first pages: these are a comfort, and never the reason another scroller is refused or a budget is reported.
   * @param {Entry} entry @param {Cache} cache @returns {boolean} a page was queued
   */
  function more(entry, cache) {
    if (!cache.early || cache.pages.length >= MAX_PAGES || cache.pages.some((p) => p.seq === null) || (1 + AHEAD_PAGES) * area(cache.portPx) * 4 > room()) return false;
    const had = cache.pages.length;
    prefetch(entry, cache, topOf(cache.el, cache.plan.x), 1, true);
    return cache.pages.length > had;
  }

  /** @param {Entry} entry @param {Cache} cache */
  function drop(entry, cache) {
    const m = mapOf(entry);
    if (m.get(cache.el) === cache) m.delete(cache.el);
  }

  /** @param {Cache} c @param {number} top @returns {boolean} past an end of the scroll range; by more than the rounding of the scroll metrics */
  const beyond = (c, top) => top < (c.plan.minTop ?? 0) - 1 || top > c.plan.maxTop + 1;

  /** @param {Cache} c @returns {boolean} the live scroller still has the layout the plan read (fake scrollers of the unit tests have none to check) */
  function sameLayout(c) {
    const h = /** @type {HTMLElement} */ (c.el);
    if (typeof h.scrollHeight !== 'number') return true;
    const client = c.plan.client ?? c.plan.port;
    return Math.abs((c.plan.x ? h.scrollWidth : h.scrollHeight) - c.plan.scrollHeight) < 0.5 && Math.abs(h.clientHeight - client.height) < 0.5 && Math.abs(h.clientWidth - client.width) < 0.5;
  }

  /**
   * A refusal of `el` still stands: too recent, or neither damage nor a move since. The plan reads the page as well as the drawable (the whole port must lie in the
   * viewport, nothing outside the scroller over it): a list that was below the fold when its scrolling began and was then brought into view by a page scroll, which
   * damages no drawable, stayed refused for good.
   * @param {Entry} entry @param {Element} el @returns {boolean}
   */
  function stillRefused(entry, el) {
    const no = refused.get(entry)?.get(el);
    if (!no) return false;
    if (now() - no.at < REPLAN_MS) return true;
    return no.seq === seq && placeOf(el) === no.place;
  }

  /** No plan for `el` (planned again after newer damage or a move, at most every REPLAN_MS). @param {Entry} entry @param {Element} el @param {keyof typeof refusedBy} why @returns {null} */
  function refusal(entry, el, why) {
    counters.refusals++;
    refusedBy[why]++;
    hold(entry, el);
    return null;
  }

  /** `el` is planned again only after newer damage or a move, at most every REPLAN_MS (as after a refusal). @param {Entry} entry @param {Element} el */
  function hold(entry, el) {
    let r = refused.get(entry);
    if (!r) refused.set(entry, (r = new Map()));
    r.set(el, { at: now(), seq, place: placeOf(el) });
  }

  /**
   * ScrollPlan.cover, on a tile that landed: the port in it (at `at`, tile px; the corner squares of a rounded port left out) is every pixel `want` (r, g, b, opaque), or,
   * with no `want`, every pixel the colour (and alpha) of its centre. Read in bands of VET_PIXELS (a 2116 x 2000 px port took 15 ms read and tested at once, headless
   * Chrome 156): the first band of a tile when it lands, then one band per post-frame job, ahead of the other side builds (no page is composed before every check
   * passed). A job's band goes on into the next tile's rows when one tile's rest is shorter: the second cover colour costs its pixels, not a job per partial band
   * (about one 60 Hz frame each in Safari on an iPad, where the pump runs one side job per frame while the scroller still takes the plain path). Passed: one check
   * fewer before the first composition. Failed: something else paints on the port, so every page would carry it along (an element outside the scroller, or what
   * shows through it): the plan is refused.
   * @param {Entry} entry @param {Cache} c @param {Check} [landed]  a tile that just landed: its first band (the others wait in `c.checks`)
   */
  function vet(entry, c, landed) {
    if (mapOf(entry).get(c.el) !== c) return;
    // where a read is slow (VET_SLOW_MS, once known), a tile that landed waits for the post-frame pump as the bands do: three tiles landing in one frame were read in that frame
    if (landed && slowRead) c.checks.push(landed);
    else {
      const list = landed ? [landed] : c.checks;
      let left = VET_PIXELS;
      while (list.length && (left === VET_PIXELS || left >= list[0].w)) {
        const k = list[0];
        let h = slowRead ? k.h - k.y : Math.min(k.h - k.y, Math.max(1, Math.floor(left / k.w)));
        let ok = false;
        try {
          const ctx = /** @type {CanvasRenderingContext2D} */ (k.pad.getContext('2d'));
          // the first later band of a tile: one pixel, timed, once (VET_SLOW_MS)
          if (k.y && !probed) {
            probed = true;
            const t0 = now();
            ctx.getImageData(k.at.x, k.at.y, 1, 1);
            slowRead = now() - t0 > VET_SLOW_MS;
          }
          // where a read is slow: the rest of the tile now, in this task (a second read costs no second wait there), and nothing more in this job
          if (slowRead) { h = k.h - k.y; left = 0; }
          k.want ??= [...ctx.getImageData(k.at.x + (k.w >> 1), k.at.y + (k.h >> 1), 1, 1).data];
          const d = ctx.getImageData(k.at.x, k.at.y + k.y, k.w, h).data;
          ok = vetPixels(d, k.w, h, /** @type {number[]} */ (k.want), k.skip.map((q) => ({ x: q.x, y: q.y - k.y, width: q.width, height: q.height })));
        } catch { /* not read back: not vouched for */ }
        if (!ok) { drop(entry, c); refusal(entry, c.el, 'cover'); return; }
        k.y += h;
        left -= h * k.w;
        if (k.y >= k.h) { list.shift(); c.vet--; }
      }
      if (landed && landed.y < landed.h) c.checks.push(landed);
    }
    if (!c.checks.length || c.vetting) return;
    c.vetting = true;
    deps.schedule(entry, () => { c.vetting = false; vet(entry, c); }, true);
  }

  /** @param {Entry} entry @param {Element} el @param {ScrollPlan|null} plan @param {boolean} early  see Cache.early @returns {Cache|null} */
  function install(entry, el, plan, early) {
    const m = mapOf(entry);
    m.delete(el);
    const geo = /** @type {Geometry} */ (entry.geo);
    const refuse = (/** @type {keyof typeof refusedBy} */ why) => refusal(entry, el, why);
    if (!plan) return refuse(noPlan(el, deps.why));
    refused.get(entry)?.delete(el);
    const grid = plan.grid;
    // a grid that is not a whole number of surface pixels (WebKit with a reduced or fractional scale) cannot be shifted by whole pixels
    if (grid && !Number.isInteger(grid * geo.scale)) return refuse('scale');
    // Gecko (ScrollPlan.whole) at a scale that is not a whole number: not verified (a page offset n / scale css px reaches the image in app units of 1/60 css px)
    if (plan.whole && !Number.isInteger(geo.scale)) return refuse('scale');
    const portPx = snapPx(plan.port, geo, grid);
    if (portPx.width <= 0 || portPx.height <= 0) return null;
    const x = plan.x, live = topOf(el, x);
    const round = plan.round ?? null;
    // a rounded port on a grid (WebKit) is composed source-over (compose()): exact over opaque pages only
    if (round && grid && !plan.opaque) return refuse('shape');
    // Gecko: its own rounded clip and the canvas's clip antialias the arc differently (Firefox 157, an opaque port at a fractional position: up to 26 levels on 6 of
    // its 168 arc pixels, more than the 2 % of the arc accepted on Chromium and WebKit)
    if (round && plan.whole) return refuse('shape');
    const shape = round ? /** @type {const} */ ('square') : undefined;
    const padPx = snapPx(paddingBox(plan), geo, grid);
    // The cover tiles on a grid (WebKit): one pixel per grid cell, whatever the scale of the surface. WebKit lays the image out at css scale, snaps every box edge to
    // whole css px and scales the result with a transform (snapPx), so a tile at scale 1 holds the same boxes as one at the surface's scale, and what paints over
    // the port at one paints over it at the other: the same check on a quarter of the pixels at a scale of 2, a ninth at 3. Chromium and Gecko lay the image out at
    // the surface's scale (a box under one css px may round away at another scale): their tiles keep it
    const vgeo = grid && geo.scale * grid > 1 ? { ...geo, scale: 1 / grid } : geo;
    const vetPx = vgeo === geo ? portPx : snapPx(plan.port, vgeo, grid);
    /**
     * The corner pixels of a tile `tw` x `th` that lie in its port (`at`, `w` x `h`), in the port's pixels; none without ScrollPlan.softCorners.
     * @param {number} tw @param {number} th @param {{x: number, y: number}} at @param {number} w @param {number} h @returns {Rect[]}
     */
    const soft = (tw, th, at, w, h) => (plan.softCorners ? [[0, 0], [tw - 1, 0], [0, th - 1], [tw - 1, th - 1]] : [])
      .map(([x, y]) => ({ x: x - at.x, y: y - at.y, width: 1, height: 1 })).filter((q) => q.x >= 0 && q.y >= 0 && q.x < w && q.y < h);
    // what the scroller needs to compose a step: two pages (one covers the port at its own offset only), its pinned elements, its bar and backdrop tiles
    // the cover checks' tiles (vet: one per cover colour, and a backdrop) are held until they are read
    let need = AHEAD_PAGES * area(portPx) + (plan.cover ? plan.cover.length + (plan.opaque || round ? 0 : 1) : 0) * area(vetPx) + (round ? area(padPx) : 0);
    if (plan.bar) need += 2 * area(snapPx(plan.bar.gutter, geo, grid));
    for (const p of plan.pinned) { const r = entry.record.layer?.frameRect(p); if (r) need += area(snapPx(r, geo, grid)); }
    if (!fits(entry, need * 4)) return refuse('budget');
    /** @type {Cache} */
    const cache = {
      el, geo, plan, portPx, vetPx, pages: [], pins: new Map(), bar: null, backdrop: round ? { pad: null, px: padPx } : null, corners: round ? cornerSquares(padPx, round, geo.scale) : [],
      shown: null, queued: false, last: live, unverified: [], recheck: new Set(), relayer: [], vet: 0, checks: [], vetting: false, memo: new Map(), early, used: now(),
    };
    if (plan.cover) {
      // first of all: the port with the scroller's content hidden and its background in each cover colour shows only that colour (nothing paints over the scroller
      // there: an overlay of one of the colours shows on the other); a scroller that is not opaque also shows, without its content, one colour through it (its own
      // backdrop tile when it is rounded)
      // (the cover tiles from one capture, decoded side by side: a capture each cost a post-frame job, about one 60 Hz frame in Safari on an iPad, before the first composition)
      cache.vet = plan.cover.length + (plan.opaque ? 0 : 1);
      const skip = [
        ...(round ? cornerSquares(vgeo === geo ? padPx : snapPx(paddingBox(plan), vgeo, grid), round, vgeo.scale).map((q) => ({ x: q.x - vetPx.x, y: q.y - vetPx.y, width: q.width, height: q.height })) : []),
        ...soft(vetPx.width, vetPx.height, { x: 0, y: 0 }, vetPx.width, vetPx.height),
      ];
      /** @param {number[]|null} want @returns {Slot} the tile of one check, not kept once it is read */
      const tile = (want) => { const t = { pad: /** @type {Surface|null} */ (null), check: (/** @type {Surface} */ pad) => { t.pad = null; vet(entry, cache, { pad, at: { x: 0, y: 0 }, w: vetPx.width, h: vetPx.height, skip, want, y: 0 }); } }; return t; };
      build(entry, cache, vetPx, { el, top: live, x, hide: [], shape: 'cover', fills: plan.cover.map((want) => `rgb(${want.join(',')})`) }, plan.cover.map(tile), vgeo);
      if (!plan.opaque && !round) build(entry, cache, vetPx, { el, top: live, x, hide: [], shape: 'backdrop' }, tile(null), vgeo);
    }
    if (plan.bar) {
      const b = plan.bar;
      const trackPx = snapPx(b.gutter, geo, grid);
      const thumbPx = snapPx({ x: b.gutter.x + b.thumbX, y: b.gutter.y + b.thumbY(live), width: b.thumbW, height: b.thumbH }, geo, grid);
      cache.bar = { track: { pad: null, px: trackPx }, thumb: { pad: null, px: thumbPx, top: live } };
      build(entry, cache, trackPx, { el, top: live, hide: [], bars: 'track', shape }, cache.bar.track);
      build(entry, cache, thumbPx, { el, top: live, hide: [], bars: 'thumb', shape }, cache.bar.thumb);
    }
    if (cache.backdrop) {
      const b = cache.backdrop;
      if (plan.cover && !plan.opaque) {
        const at = { x: portPx.x - padPx.x, y: portPx.y - padPx.y };
        const skip = [...cache.corners.map((q) => ({ x: q.x - portPx.x, y: q.y - portPx.y, width: q.width, height: q.height })), ...soft(padPx.width, padPx.height, at, portPx.width, portPx.height)];
        Object.assign(b, { check: (/** @type {Surface} */ pad) => vet(entry, cache, { pad, at, w: portPx.width, h: portPx.height, skip, want: null, y: 0 }) });
      }
      build(entry, cache, padPx, { el, top: live, x, hide: [], shape: 'backdrop' }, b);
    }
    for (const p of plan.pinned) {
      const r = entry.record.layer?.frameRect(p);
      if (!r) return null;
      const px = snapPx(r, geo, grid);
      const port = portPx;
      // one device pixel of slack at each edge: the pinned box and the port are snapped each on its own (a 398.4 px header at DPR 1.25 came out 499 px wide in a
      // 498 px port); compose() clips every pinned tile to the port
      if (px.x < port.x - 1 || px.y < port.y - 1 || px.x + px.width > port.x + port.width + 1 || px.y + px.height > port.y + port.height + 1) return refuse('pinned');
      const slot = { pad: /** @type {Surface|null} */ (null), w: px.width, h: px.height };
      cache.pins.set(p, slot);
      build(entry, cache, px, { el, top: live, x, hide: [], shape }, slot);
    }
    if (m.size >= MAX_SCROLLERS) m.delete(/** @type {Element} */ (m.keys().next().value));
    m.set(el, cache);
    return cache;
  }

  /**
   * Pages on a grid of one port height (page k renders the port at k * P, the first one at minTop, the last one at maxTop): the pages under the port at `top`, one more in the scrolling direction
   * and half a port behind, nearest first. At most MAX_PAGES are kept; the farthest from `top` is evicted.
   * @param {Entry} entry @param {Cache} cache @param {number} top @param {number} [most]  new pages at most (the nearest)
   * @param {boolean} [extra]  Page.extra
   */
  function prefetch(entry, cache, top, most = MAX_PAGES, extra = false) {
    const s = cache.geo.scale;
    const { x, minTop = 0, maxTop } = cache.plan;
    const P = (x ? cache.portPx.width : cache.portPx.height) / s;
    const dir = top >= cache.last ? 1 : -1;
    cache.last = top;
    const grid = cache.plan.grid;
    // an offset the image renders exactly: a whole surface pixel, or a multiple of the grid (rowOf)
    const at = (/** @type {number} */ k) => { const t = Math.min(maxTop, Math.max(minTop, k * P)); return grid ? Math.round(t / grid) * grid : Math.round(t * s) / s; };
    const lo = Math.floor((top - (dir > 0 ? P / 2 : P)) / P);
    const hi = Math.floor((top + P + (dir > 0 ? P : P / 2)) / P);
    const want = [];
    for (let k = lo; k <= hi; k++) want.push(at(k));
    // the rubber band of Safari: an offset past an end, which no page covers and no clone can scroll to (each step was a build). One page of the scroller without its
    // content, beyond the end. Not beside a classic bar, whose thumb Safari shrinks there
    const end = !beyond(cache, top) || cache.plan.bar ? null : top > maxTop ? at(Infinity) + P : at(-Infinity) - P;
    if (end !== null) want.push(end);
    want.sort((a, b) => Math.abs(a - top) - Math.abs(b - top));
    for (const t of [...new Set(want)]) {
      if (cache.pages.some((p) => p.top === t)) continue;
      if (most-- <= 0) break;
      // at MAX_PAGES, or when one more page does not fit the surface budget, a page farther from `top` makes room
      let full = cache.pages.length >= MAX_PAGES;
      if (!full && !fits(entry, area(cache.portPx) * 4)) { if (!cache.pages.length) break; full = true; }
      if (full) {
        let far = 0;
        for (let i = 1; i < cache.pages.length; i++) if (Math.abs(cache.pages[i].top - top) > Math.abs(cache.pages[far].top - top)) far = i;
        if (Math.abs(cache.pages[far].top - top) <= Math.abs(t - top)) continue;
        cache.pages.splice(far, 1);
      }
      const blank = t === end;
      /** @type {Page} */
      const page = { top: t, pad: null, seq: null, blank, dirty: [], dirtySeq: [], misses: 0, extra };
      cache.pages.push(page);
      build(entry, cache, cache.portPx, blank ? { el: cache.el, top: top > maxTop ? maxTop : minTop, x, hide: [], shape: 'backdrop' }
        : { el: cache.el, top: t, x, hide: cache.plan.pinned, shape: cache.backdrop ? 'square' : undefined, memo: cache.memo }, page);
    }
  }

  /**
   * The pages that compose the port at `top`, farthest first (nearer pages are drawn over them), or null when the clean, decoded pages do not cover it. A page that
   * is needed and dirty is left out; one that stayed so for MAX_MISSES steps is dropped (the next prefetch rebuilds it).
   * @param {Cache} c @param {number} top @param {boolean} count  count the misses (a real step, not a readiness probe)
   * @returns {Page[]|null}
   */
  function usable(c, top, count) {
    if (c.vet) return null;
    for (const pin of c.pins.values()) if (!pin.pad) return null;
    if (c.bar && (!c.bar.track.pad || !c.bar.thumb.pad)) return null;
    if (c.backdrop && !c.backdrop.pad) return null;
    const s = c.geo.scale;
    if (c.plan.whole && !wholeRow(top, s)) return null;
    const { grid, x } = c.plan;
    const R = c.portPx, len = x ? R.width : R.height;
    const base = rowOf(top, s, grid);
    /** @type {Page[]} */
    const clean = [];
    for (const p of [...c.pages]) {
      if (!p.pad) continue;
      const off = rowOf(p.top, s, grid) - base;
      const y0 = Math.max(0, off), y1 = Math.min(len, off + len);
      if (y1 <= y0) continue;
      const need = strip(x, R, base + y0, y1 - y0);
      if (p.dirty.some((d) => meets(d, need))) {
        if (count && ++p.misses > MAX_MISSES) { c.pages.splice(c.pages.indexOf(p), 1); counters.dirtyMisses++; }
        continue;
      }
      if (count) p.misses = 0;
      clean.push(p);
    }
    if (!covers(clean.map((p) => p.top), top, len, s, grid)) return null;
    return clean.sort((a, b) => Math.abs(b.top - top) - Math.abs(a.top - top));
  }

  /**
   * Damage inside the visible port could be an element outside the scroller drawn over it (a page would carry it along); the plan's `clear` says. A pinned element
   * that changed must still be a pin (ScrollPlan.pinnable: a header that turned translucent would be drawn from its tile over pages that hide what shows through it):
   * else the plan is stale and dropped (the next scroll plans it again, and the planner refuses it). A plan without them (unit tests) trusts the change.
   * @param {Entry} entry @param {Cache} c @returns {boolean} no obstruction
   */
  function verified(entry, c) {
    if (c.recheck.size) {
      const lost = !!c.plan.pinnable && [...c.recheck].some((p) => !c.plan.pinnable?.(p));
      c.recheck.clear();
      if (lost) { counters.stale++; drop(entry, c); return false; }
    }
    // a pin of z-index auto or 0 lies under a later row that now has a layer of its own (a :hover transform): its tile would hide that row
    if (c.relayer.length && !c.plan.unlayered?.(c.relayer.splice(0))) { counters.stale++; drop(entry, c); return false; }
    if (!c.unverified.length) return true;
    const rects = c.unverified.splice(0);
    if (!c.plan.clear || c.plan.clear(rects)) return true;
    counters.obstructed++;
    drop(entry, c);
    // planned again at most every REPLAN_MS: a change that keeps coming (rows under a resting pointer) would otherwise plan it and build its pages at every step
    hold(entry, c.el);
    return false;
  }

  return {
    /**
     * A scroll event of `scroller` (inside the drawable of `entry`): prefetch; true when the next commit can show the live offset by composition (the caller then
     * skips the build and asks for the exact tile once the scrolling stops). A scroller without a plan is planned in the next post-frame pump.
     * @param {Entry} entry @param {Element} scroller @returns {boolean}
     */
    serve(entry, scroller) {
      if (!entry.surface || !entry.geo || !entry.version || entry.lost) return false;
      ahead.delete(scroller);
      const known = mapOf(entry).get(scroller);
      if (!known || !sameGeo(known.geo, entry.geo) || !sameLayout(known)) { this.prepare(entry, scroller); return false; }
      known.early = false;
      known.used = now();
      const top = topOf(scroller, known.plan.x);
      prefetch(entry, known, top);
      if (!usable(known, top, false)) return false;
      known.queued = true;
      return true;
    },

    /**
     * `scroller` was seen (the pointer is over it, or it scrolled, or its scrolling settled): plan it and build its first pages in the post-frame pump (side builds,
     * never inside a frame), so its next scroll steps can be composed. `early`: planned AHEAD, before anything showed it will scroll (store.scrollWarm): only
     * AHEAD_PAGES pages at first, the others one by one (more), and once until it is scrolled. Returns true when a plan or a page was queued.
     * @param {Entry} entry @param {Element} scroller @param {boolean} [early]
     * @returns {boolean}
     */
    prepare(entry, scroller, early = false) {
      if (!entry.surface || !entry.geo || entry.lost) return false;
      const known = mapOf(entry).get(scroller);
      if (known && sameGeo(known.geo, entry.geo) && sameLayout(known)) return early && more(entry, known);
      if (early && ahead.has(scroller)) return false;
      let set = planning.get(entry);
      if (!set) planning.set(entry, (set = new Map()));
      if (set.has(scroller) || stillRefused(entry, scroller)) return false;
      // no plan (a scan of the scroller) when two pages of its client box do not fit the surface budget
      const h = /** @type {HTMLElement} */ (scroller);
      if (h.clientWidth > 0 && !fits(entry, AHEAD_PAGES * Math.ceil(h.clientWidth * entry.geo.scale) * Math.ceil(h.clientHeight * entry.geo.scale) * 4)) return false;
      /** @type {Pending} */
      const pending = { stale: false, rects: [] };
      set.set(scroller, pending);
      if (early) ahead.add(scroller);
      const at = epoch;
      let again = 1;
      counters.plans++;
      /** @param {Iterator<void, ScrollPlan|null, void>|null} steps */
      const step = (steps) => deps.schedule(entry, () => {
        if (!entry.surface || !entry.geo || entry.lost || scroller.isConnected === false || (early && at !== epoch)) { set.delete(scroller); ahead.delete(scroller); return; }
        if (!steps) { pending.stale = false; pending.rects = []; }
        const got = steps ?? deps.plan(scroller, entry.el);
        /** @type {ScrollPlan|null} */
        let plan;
        if (got && typeof (/** @type {any} */ (got).next) === 'function') {
          const it = /** @type {Iterator<void, ScrollPlan|null, void>} */ (got);
          const r = it.next();
          if (!r.done) { step(it); return; }
          plan = r.value;
        } else plan = /** @type {ScrollPlan|null} */ (got);
        // a change between two steps that an installed plan would not survive (damaged): the rules were read before it (a child that became fixed). Planned again at
        // once, from the start; a second such change leaves the scroller to the refusal path (planned again after REPLAN_MS): content that keeps changing is not scanned forever
        if (plan && (pending.stale || (plan.whole && pending.rects.length))) {
          counters.stale++;
          if (again-- > 0) { step(null); return; }
          plan = null;
        }
        set.delete(scroller);
        const c = install(entry, scroller, plan, early);
        // damage inside the port while the hit-test grid was being made: checked for an obstruction before the first composition, as after the install (verified)
        // and a pinned element it reached against the pin requirements (the planner read them before it)
        if (c) for (const r of pending.rects) {
          if (meets(r, c.plan.port)) c.unverified.push(r);
          if (c.plan.unlayered) c.relayer.push(r);
          for (const p of c.pins.keys()) { const pr = entry.record.layer?.frameRect(p); if (pr && meets(pr, r)) c.recheck.add(p); }
        }
        if (c) prefetch(entry, c, topOf(scroller, c.plan.x), early ? AHEAD_PAGES : MAX_PAGES);
      });
      step(null);
      return true;
    },

    /**
     * A finger landed: what is planned ahead and still building stops (planned again at the next rest). Its gesture follows within a few frames, and a page build
     * running then delays its first step (headless Chrome at 6x CPU throttling: +4 to +27 ms when a gesture began while the page was planning ahead).
     */
    yieldToInput() { epoch++; },

    /** @param {Entry} entry @returns {boolean} a composition waits for the next commit */
    queued(entry) {
      for (const c of caches.get(entry)?.values() ?? []) if (c.queued) return true;
      return false;
    },

    /** @param {Entry} entry @returns {boolean} side builds of the drawable are decoding */
    busy: (entry) => (inFlight.get(entry) ?? 0) > 0,

    /** @returns {number} the damage sequence number (a build records it: its tile shows every change up to it) */
    seq: () => seq,

    /**
     * Bytes of the drawable's pages and tiles: those decoded (`held`), or every one planned, still building or not (what the budget counts).
     * @param {Entry} entry @param {boolean} held @returns {number}
     */
    bytes(entry, held) {
      let n = 0;
      for (const c of caches.get(entry)?.values() ?? []) n += cacheBytes(c, held);
      return n;
    },

    /**
     * A drawable surface needs `need` bytes: the caches of `list` are dropped, the least recently used first, until that many are freed. Returns the frames of the dropped
     * scrollers whose port does not show their live offset (a composition was promised, or a tile drew another offset): the caller damages them, so the plain path serves them.
     * @param {Iterable<Entry>} list @param {number} need @returns {Array<[Entry, Rect]>}
     */
    shed(list, need) {
      /** @type {Array<[Entry, Cache]>} */
      const all = [];
      for (const entry of list) for (const c of caches.get(entry)?.values() ?? []) all.push([entry, c]);
      all.sort((a, b) => a[1].used - b[1].used);
      /** @type {Array<[Entry, Rect]>} */
      const owed = [];
      for (const [entry, c] of all) {
        if (need <= 0) break;
        need -= cacheBytes(c, false);
        counters.budget++;
        if (c.queued || (c.shown !== null && c.shown !== topOf(c.el, c.plan.x))) owed.push([entry, c.plan.frame]);
        drop(entry, c);
      }
      return owed;
    },

    /**
     * Damage of the drawable (any cause but a caret blink): what it means for each composed scroller. See the file comment.
     * @param {Entry} entry @param {Rect|null} rect @param {string} cause
     */
    damaged(entry, rect, cause) {
      const m = caches.get(entry);
      const n = ++seq;
      for (const [el, p] of planning.get(entry) ?? []) {
        if (p.stale) continue;
        const frame = entry.record.layer?.frameRect(el) ?? null;
        if (cause === 'scroll' && rect && frame && sameRect(frame, rect)) continue;
        if (!rect || !frame || holds(rect, frame) || p.rects.length >= MAX_PENDING_RECTS) p.stale = true;
        else if (meets(rect, frame)) p.rects.push(rect);
      }
      for (const c of [...(m?.values() ?? [])]) {
        // its own scrolling (a step that was not composed)
        if (cause === 'scroll' && rect && sameRect(c.plan.frame, rect)) continue;
        // no rect, or one that covers the whole scroller: the scroller itself (or an ancestor) changed, every page may be stale
        if (!rect || holds(rect, c.plan.frame)) { counters.dropped++; drop(entry, c); continue; }
        const { x, minTop = 0, scrollHeight } = c.plan;
        const top = topOf(c.el, x);
        const P = c.plan.port;
        const content = intersectRect(rect, strip(x, P, (x ? P.x : P.y) - top + minTop, Math.max(scrollHeight, x ? P.width : P.height)));
        // pages hold scrollport pixels only: a change that reaches none of the content (a counter beside the list) leaves them as they are
        if (!content) { counters.kept++; continue; }
        // Gecko (ScrollPlan.whole): the plan vouched for the styles of the content when it was made (scroll-pages.js clipInvariant); a change inside it may bring
        // a rounded corner or a transform, so the scroller is planned again instead of repairing its pages: after newer damage or a move and at most every REPLAN_MS, as
        // after a refusal (rows changing under a resting pointer would otherwise re-plan it and rebuild its pages at every step)
        if (c.plan.whole) {
          counters.dropped++;
          drop(entry, c);
          hold(entry, c.el);
          continue;
        }
        // inside the content box: CONTENT pixels of the change, for every page that read the DOM before it (damage rects carry an ink margin; the part outside
        // the content box is none of the pages' business, the scroller clips its content to the port)
        c.memo.clear();
        const px = outPx(content, c.geo, c.plan.grid);
        const d = moved(x, px, rowOf(top, c.geo.scale, c.plan.grid) - (x ? c.portPx.x : c.portPx.y));
        for (const p of c.pages) if (p.seq !== null) { p.dirty.push(d); p.dirtySeq.push(n); }
        if (meets(rect, P)) c.unverified.push(rect);
        if (c.plan.unlayered) c.relayer.push(rect);
        // a pinned element the change reaches is rendered again (no composition until its tile is back), and checked against the pin requirements
        for (const [el, pin] of c.pins) {
          const r = entry.record.layer?.frameRect(el);
          if (r && meets(r, rect)) { c.recheck.add(el); pin.pad = null; build(entry, c, snapPx(r, c.geo, c.plan.grid), { el: c.el, top, x, hide: [], shape: c.backdrop ? 'square' : undefined }, pin); }
        }
        counters.dirtied++;
      }
    },

    /**
     * A tile was drawn into `surface`: it shows the scrollport at the offset the build read (`top`, null when unknown) if it covers the port, else the port is mixed.
     * Its pixels are exact for every change before its build (`tileSeq`): they repair the dirty parts of the pages they cover (pinned elements and rounded corners
     * excepted: a page has neither).
     * @param {Entry} entry @param {Rect} cropPx @param {number|null} top @param {Element|null} scroller @param {number|null} tileSeq @param {Surface|null} surface
     */
    tileLanded(entry, cropPx, top, scroller, tileSeq, surface) {
      for (const c of caches.get(entry)?.values() ?? []) {
        const p = c.portPx;
        const inside = cropPx.x <= p.x && cropPx.y <= p.y && cropPx.x + cropPx.width >= p.x + p.width && cropPx.y + cropPx.height >= p.y + p.height;
        const touches = cropPx.x < p.x + p.width && cropPx.x + cropPx.width > p.x && cropPx.y < p.y + p.height && cropPx.y + cropPx.height > p.y;
        // built past an end of the scroll range: the clone cannot scroll there, so the tile shows another offset than the one it read
        const past = scroller === c.el && top !== null && beyond(c, top);
        if (inside) c.shown = past ? null : scroller === c.el ? top : topOf(c.el, c.plan.x);
        else if (touches) c.shown = null;
        if (scroller === c.el && top !== null && tileSeq !== null && surface && touches && !past) repair(entry, c, cropPx, top, tileSeq, surface);
      }
    },

    /**
     * Compose every cached scroller whose port does not show its live offset (promised, or a tile drew another offset). Returns the css rects written, and the frames of
     * the scrollers that were promised but cannot be composed (the caller damages them: the plain path takes over).
     * @param {Entry} entry @param {(portPx: Rect) => Surface|null} surfaceOf  the writable surface (asked only when a composition of the port `portPx` is about to happen)
     * @param {(portPx: Rect) => void} [composed]  the port `portPx` was composed: every pixel of it was written
     * @returns {{dirty: Rect[], fallback: Rect[]}}
     */
    step(entry, surfaceOf, composed) {
      /** @type {Rect[]} */ const dirty = [];
      /** @type {Rect[]} */ const fallback = [];
      for (const c of [...(caches.get(entry)?.values() ?? [])]) {
        const promised = c.queued;
        c.queued = false;
        if (!entry.geo || !sameGeo(c.geo, entry.geo) || !sameLayout(c)) { counters.droppedGeometry++; drop(entry, c); if (promised) fallback.push(c.plan.frame); continue; }
        const top = topOf(c.el, c.plan.x);
        if (c.shown === top) continue;
        const pages = verified(entry, c) ? usable(c, top, true) : null;
        const surface = pages ? surfaceOf(c.portPx) : null;
        if (!pages || !surface || !compose(entry, c, surface, top, pages)) {
          if (promised || c.shown !== null) { fallback.push(c.plan.frame); counters.fallbacks++; }
          continue;
        }
        counters.composed++;
        composed?.(c.portPx);
        c.shown = top;
        dirty.push(c.plan.bar ? { ...c.plan.port, width: c.plan.port.width + c.plan.bar.gutter.width } : c.plan.port);
      }
      return { dirty, fallback };
    },

    /** @param {Entry} entry @returns {Array<[Element, number]>} scrollers with a cache and their live offsets (the pump records them per build) */
    scrollers: (entry) => [...(caches.get(entry)?.values() ?? [])].map((c) => [c.el, topOf(c.el, c.plan.x)]),

    /** @param {Entry} entry @returns {Element[]} the sticky elements pinned over the cached scrollers (the store paints no caret under them) */
    pinned: (entry) => [...(caches.get(entry)?.values() ?? [])].flatMap((c) => c.plan.pinned),

    stats: () => ({ ...counters, refusedBy: { ...refusedBy } }),

    /** @param {Entry} entry */
    forget(entry) {
      // a build still decoding holds its cache until the decode settles (up to the decode timeout): the pixels it keeps are let go now
      for (const c of caches.get(entry)?.values() ?? []) Object.assign(c, { pages: [], pins: new Map(), bar: null, backdrop: null, checks: [] });
      caches.delete(entry);
      refused.delete(entry);
      planning.delete(entry);
    },
  };

  /**
   * Copy the parts of a landed tile that repair dirty page pixels. The tile shows content pixel row y at surface row y - base(top) + port.y. A pinned element may
   * have moved by as much as the scroll offset changed since the tile's build: its rect, grown by that, is left out.
   * @param {Entry} entry @param {Cache} c @param {Rect} cropPx @param {number} top @param {number} tileSeq @param {Surface} surface
   */
  function repair(entry, c, cropPx, top, tileSeq, surface) {
    const s = c.geo.scale;
    // a tile at an offset that is not a whole surface pixel is no whole-pixel shift of a page (wholeRow)
    if (c.plan.whole && !wholeRow(top, s)) return;
    const R = c.portPx, x = c.plan.x;
    const crop = intersectRect(cropPx, R);
    if (!crop) return;
    /** @type {Rect[]} */
    const out = [...c.corners];
    const drift = Math.ceil(Math.abs(topOf(c.el, x) - top) * s) + 1;
    for (const el of c.pins.keys()) {
      const r = entry.record.layer?.frameRect(el);
      if (!r) return;
      const px = outPx(r, c.geo, c.plan.grid);
      out.push(strip(x, px, (x ? px.x : px.y) - drift, (x ? px.width : px.height) + 2 * drift));
    }
    const base = rowOf(top, s, c.plan.grid);
    const shift = base - (x ? R.x : R.y);
    /** @type {Rect[]} tile pixels that are content, in content pixels */
    const good = subtractRects(crop, out).map((r) => moved(x, r, shift));
    for (const p of c.pages) {
      if (!p.pad || !p.dirty.length) continue;
      const ctx = /** @type {CanvasRenderingContext2D} */ (p.pad.getContext('2d'));
      const pb = rowOf(p.top, s, c.plan.grid), left = x ? pb : R.x, up = x ? R.y : pb;
      /** @type {Rect[]} */ const keep = [];
      /** @type {number[]} */ const keepSeq = [];
      p.dirty.forEach((d, i) => {
        if (p.dirtySeq[i] > tileSeq) { keep.push(d); keepSeq.push(p.dirtySeq[i]); return; }
        const done = [];
        for (const g of good) {
          const q = intersectRect(d, g);
          if (!q) continue;
          const from = moved(x, q, -shift);
          ctx.save();
          ctx.globalCompositeOperation = 'copy';
          ctx.beginPath();
          ctx.rect(q.x - left, q.y - up, q.width, q.height);
          ctx.clip();
          ctx.drawImage(surface, from.x, from.y, q.width, q.height, q.x - left, q.y - up, q.width, q.height);
          ctx.restore();
          done.push(q);
          counters.patched++;
        }
        for (const rest of subtractRects(d, done)) { keep.push(rest); keepSeq.push(p.dirtySeq[i]); }
      });
      p.dirty = keep;
      p.dirtySeq = keepSeq;
    }
  }

  /** @param {Entry} entry @param {Cache} c @param {Surface} surface @param {number} top @param {Page[]} pages @returns {boolean} */
  function compose(entry, c, surface, top, pages) {
    const ctx = /** @type {CanvasRenderingContext2D|null} */ (surface.getContext('2d'));
    if (!ctx || ctx.isContextLost?.()) return false;
    const R = c.portPx;
    const s = c.geo.scale;
    const { grid, x } = c.plan, len = x ? R.width : R.height;
    const base = rowOf(top, s, grid);
    /** @type {Array<{pad: Surface, px: Rect}>} */
    const pins = [];
    for (const [el, pin] of c.pins) {
      const r = entry.record.layer?.frameRect(el);
      if (!r || !pin.pad) return false;
      const px = snapPx(r, c.geo, grid);
      if (px.width !== pin.w || px.height !== pin.h) return false;
      pins.push({ pad: pin.pad, px });
    }
    const round = c.plan.round ?? null;
    /** clip to the rounded padding box (exact edges, antialiased like the engine's own clip; on a grid, the box the image snapped to it) */
    const shape = () => {
      if (!round) return;
      const P = paddingBox(c.plan);
      const g = c.geo;
      const box = grid ? snapPx(P, g, grid) : { x: (P.x + g.ink.left) * s, y: (P.y + g.ink.top) * s, width: P.width * s, height: P.height * s };
      const sc = (/** @type {{x: number, y: number}} */ r) => ({ x: r.x * s, y: r.y * s });
      ctx.beginPath();
      ctx.roundRect(box.x, box.y, box.width, box.height, [sc(round.tl), sc(round.tr), sc(round.br), sc(round.bl)]);
      ctx.clip();
    };
    // under the rounded clip on a grid (WebKit): an accelerated WebKit canvas drawing with 'copy' multiplies the source by the clip's coverage and drops the
    // destination (Mobile Safari 26.4: canvases of 200 px and more; 60 px blends like Skia), so the curve of the port came out semi-transparent (alpha 172-192).
    // The opaque pages and pins (install) are drawn source-over the backdrop instead, which blends them by the coverage as 'copy' does in Chromium
    const over = round && grid ? 'source-over' : 'copy';
    ctx.save();
    try {
      ctx.globalCompositeOperation = 'copy';
      if (c.backdrop?.pad) {
        // what lies under the rounded clip (border, background, the parent) where the page does not reach
        for (const q of c.corners) {
          ctx.save(); ctx.beginPath(); ctx.rect(q.x, q.y, q.width, q.height); ctx.clip();
          ctx.drawImage(c.backdrop.pad, c.backdrop.px.x, c.backdrop.px.y);
          ctx.restore();
        }
      }
      for (const p of pages) {
        const off = rowOf(p.top, s, grid) - base;
        const y0 = Math.max(0, off);
        const y1 = Math.min(len, off + len);
        if (y1 <= y0) continue;
        ctx.save();
        shape();
        ctx.beginPath();
        const q = strip(x, R, (x ? R.x : R.y) + y0, y1 - y0);
        ctx.rect(q.x, q.y, q.width, q.height);
        ctx.clip();
        ctx.globalCompositeOperation = over;
        ctx.drawImage(/** @type {Surface} */ (p.pad), x ? R.x + off : R.x, x ? R.y : R.y + off);
        ctx.restore();
      }
      if (c.bar && c.plan.bar) {
        // the classic bar: its track as captured, then the thumb at the offset (the clone's own geometry, verticalBar)
        const t = c.bar.track;
        ctx.save(); shape(); ctx.beginPath(); ctx.rect(t.px.x, t.px.y, t.px.width, t.px.height); ctx.clip();
        // the track meets the rounded corners on the bar's side: drawn as the pages are (source-over the backdrop under the curve on a grid; see `over`)
        ctx.globalCompositeOperation = over;
        ctx.drawImage(/** @type {Surface} */ (t.pad), t.px.x, t.px.y);
        ctx.restore();
        const h = c.bar.thumb;
        const dy = Math.round((c.plan.bar.thumbY(top) - c.plan.bar.thumbY(h.top)) * s);
        ctx.save(); shape(); ctx.beginPath(); ctx.rect(t.px.x, t.px.y, t.px.width, t.px.height); ctx.clip();
        ctx.globalCompositeOperation = 'source-over';
        ctx.drawImage(/** @type {Surface} */ (h.pad), h.px.x, h.px.y + dy);
        ctx.restore();
      }
      for (const { pad, px } of pins) {
        const x0 = Math.max(R.x, px.x), y0 = Math.max(R.y, px.y);
        const x1 = Math.min(R.x + R.width, px.x + px.width), y1 = Math.min(R.y + R.height, px.y + px.height);
        if (x1 <= x0 || y1 <= y0) continue;
        ctx.save();
        shape();
        ctx.beginPath();
        ctx.rect(x0, y0, x1 - x0, y1 - y0);
        ctx.clip();
        ctx.globalCompositeOperation = over;
        ctx.drawImage(pad, px.x, px.y);
        ctx.restore();
      }
    } finally {
      ctx.restore();
    }
    return true;
  }
}
