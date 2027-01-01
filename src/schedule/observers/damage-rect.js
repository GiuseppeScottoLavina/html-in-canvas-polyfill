/**
 * Damage rectangles for observers that know WHICH element changed but not how far the change reaches (hover rules, class toggles, animations, text edits).
 * Module: schedule (src/schedule/observers/*).
 *
 * A rect is only safe when nothing around it moves. The memory therefore keeps, per element, the last box and the last reach (box grown to its scrollable overflow, the ink margin and the
 * ink it paints beyond its box: shadows, outline, LiveLayer.paintInk):
 * the next damage is the union of old and new reach (a dropdown that closes still clears its old pixels), and a first sighting or a box that changed size answers null (whole drawable),
 * because siblings may have shifted. So does a change of its `position` or `z-index` at the same size: what it is positioned against and what it paints over changed,
 * and a scroll plan read them (a row that became fixed no longer scrolls with the list, snapshot/store/scroll-compose.js drops the plan on whole-drawable damage).
 *
 * What is remembered of an element is where it was when it was last measured. The picture may show it elsewhere since: its scroller scrolled, something above it grew. So its place in the
 * element around it is kept too, and the damage covers where that would have taken it; where the elements around it may have moved one by one unmeasured (`marks`), an element found
 * elsewhere is a first sighting again. Without this a row that was scrolled and then moved left its picture behind.
 */

import { BUS } from '../../contracts/events.js';
import { inflateRect, unionRect } from '../../util/rect.js';

/** @typedef {import('../../contracts/types.js').HicEnv} HicEnv */
/** @typedef {import('../../contracts/types.js').CanvasRecord} CanvasRecord */
/** @typedef {import('../../contracts/types.js').LiveLayer} LiveLayer */
/** @typedef {import('../../contracts/types.js').Rect} Rect */

/**
 * @typedef {Object} RectMemory
 * @property {(layer: LiveLayer, el: Element) => Rect|null} own  frame rect of `el` grown by the ink margin and its painted ink (and by the ink it painted before, which the change may have removed); for changes that stay inside the box (typing, caret, focus ring). Remembers the box for later `reach` calls. null = not laid out
 * @property {(layer: LiveLayer, el: Element) => Rect|null} reach  union of the previous and the current reach of `el`; null (whole drawable) on first sight, when the box changed size, its position or z-index changed, or when `el` is not laid out
 * @property {(layer: LiveLayer, el: Element) => Rect|null} paintReach  for a change that only paints (no rule it triggers sets a layout property, CssBundle.pseudo.hoverLayout): the current reach of `el`, with
 *   its previous reach moved along with its box (scrolling moved it, the change did not); a first sighting needs no bound. null = not laid out
 * @property {(el: Element) => void} skip  `el` may have another size and was not measured (its drawable is damaged whole): what is remembered of it no longer holds
 * @property {(layer: LiveLayer, els: Element[]) => Rect|null|undefined} cells  for many elements of one drawable whose text changed together, when they lie in cells that are most of the
 *   table, or the rows, around them all: the reach of that, measured alone; the elements are skipped. undefined = something else (it may reach out of what is around it): one by one
 * @property {(layer: LiveLayer, el: Element) => void} look  remembers `el` as it is now, unless it is remembered
 */
/**
 * @typedef {Object} Seen
 * @property {Rect} box
 * @property {Rect} reach
 * @property {Rect} own
 * @property {boolean} painted
 * @property {string} place
 * @property {number} at  the batch that measured it
 * @property {{of: Element, x: number, y: number}|null} anchor  the nearest laid-out element around it, and its place in the (scrolled) content of that
 */

/** @type {WeakMap<HicEnv, RectMemory>} */
const memories = new WeakMap();

/**
 * One memory per install, shared by every observer so that a hover seen first by the tracker is already known to the mutation observer.
 * @param {HicEnv} env
 * @returns {RectMemory}
 */
export function getRectMemory(env) {
  let memory = memories.get(env);
  if (!memory) {
    memory = createRectMemory(env);
    memories.set(env, memory);
  }
  return memory;
}

/**
 * @param {HicEnv} env
 * @returns {RectMemory}
 */
function createRectMemory(env) {
  /** css px added on every side */
  const ink = env.options.inkMargin;
  /** @type {WeakMap<Element, Seen>} */
  const last = new WeakMap();
  /** the batch in progress: what is measured and damaged in one microtask belongs together (the picture shows what was before it) */
  let batch = 0;
  let open = false;
  /** @type {Map<Element, Rect|null>} the elements around those measured in this batch: cells share a row */
  const around = new Map();
  const now = () => {
    if (!open) { open = true; batch++; around.clear(); queueMicrotask(() => { open = false; }); }
    return batch;
  };
  /** @type {WeakMap<Element, [number, number]>} the last two batches in which the elements inside may have moved and were not all measured */
  const marks = new WeakMap();
  /** @param {Element} el */
  const mark = (el) => {
    const id = now(), m = marks.get(el);
    if (!m) marks.set(el, [id, 0]);
    else if (m[0] !== id) marks.set(el, [id, m[0]]);
  };
  // a scroll moves the content as one: the anchors follow it
  env.bus?.on(BUS.DAMAGE, (/** @type {{record: CanvasRecord, drawable: Element|null, rect: Rect|null, cause: string}} */ d) => {
    if (!d.rect && d.cause !== 'scroll') for (const el of d.drawable ? [d.drawable] : d.record.layer?.drawableElements() ?? []) mark(el);
  });
  /** may `el` have moved inside an element around it since `at`, before this batch? @param {LiveLayer} layer @param {Element} el @param {number} at */
  const stale = (layer, el, at) => {
    const id = now();
    for (let a = el.parentElement; a && a !== layer.element; a = a.parentElement) {
      const m = marks.get(a);
      if (m && (m[0] === id ? m[1] : m[0]) > at) return true;
    }
    return false;
  };

  /** @param {LiveLayer} layer @param {Element} el @param {Rect} box @returns {Seen['anchor']} */
  function anchorOf(layer, el, box) {
    const drawable = layer.nearestDrawable(el);
    if (el === drawable) return { of: el, x: 0, y: 0 };
    for (let a = el.parentElement; a; a = a === drawable ? null : a.parentElement) {
      let r = around.get(a);
      if (r === undefined) around.set(a, r = layer.frameRect(a));
      if (r) return { of: a, x: box.x - r.x + (a.scrollLeft || 0), y: box.y - r.y + (a.scrollTop || 0) };
    }
    return null;
  }

  /** did it move in the content around it? @param {Seen} prev @param {Seen} cur */
  const slid = (prev, cur) => !prev.anchor || !cur.anchor || prev.anchor.of !== cur.anchor.of || Math.abs(prev.anchor.x - cur.anchor.x) > 1 || Math.abs(prev.anchor.y - cur.anchor.y) > 1;

  /**
   * Where the picture may show an element: where it was measured last, and where the content around it took it from there. null = not known.
   * @param {LiveLayer} layer @param {Element} el @param {Seen|undefined} prev @param {Seen|null} cur @param {boolean} [still]  trust one that is where it was in the content around it
   * @returns {Rect|null}
   */
  function shownAt(layer, el, prev, cur, still = false) {
    const a = prev?.anchor, b = cur?.anchor;
    if (!prev || !cur || !a || !b || a.of !== b.of || !(still && !slid(prev, cur)) && stale(layer, el, prev.at)) return null;
    return unionRect(prev.reach, { ...prev.reach, x: prev.reach.x + cur.box.x - b.x + a.x - prev.box.x, y: prev.reach.y + cur.box.y - b.y + a.y - prev.box.y });
  }

  /** @param {LiveLayer} layer @param {Element} el @returns {Seen|null} */
  function measure(layer, el) {
    const at = now();
    const box = layer.frameRect(el);
    if (!box) return null;
    const scrollW = /** @type {HTMLElement} */ (el).scrollWidth;
    const scrollH = /** @type {HTMLElement} */ (el).scrollHeight;
    const width = Math.max(box.width, Number.isFinite(scrollW) ? scrollW : 0);
    const height = Math.max(box.height, Number.isFinite(scrollH) ? scrollH : 0);
    const p = layer.paintInk?.(el) ?? null;
    const painted = !!p && p.left + p.top + p.right + p.bottom > 0;
    /** @param {Rect} r */
    const grow = (r) => {
      const g = inflateRect(r, ink);
      return painted && p ? { x: g.x - p.left, y: g.y - p.top, width: g.width + p.left + p.right, height: g.height + p.top + p.bottom } : g;
    };
    const cs = el.ownerDocument?.defaultView?.getComputedStyle?.(el);
    return { box, reach: grow({ x: box.x, y: box.y, width, height }), own: grow(box), painted, place: cs ? `${cs.position} ${cs.zIndex}` : '', at, anchor: anchorOf(layer, el, box) };
  }

  /** @param {LiveLayer} layer @param {Element} el @returns {Rect|null} */
  function reach(layer, el) {
    const cur = measure(layer, el);
    const prev = last.get(el);
    if (cur) last.set(el, cur);
    else last.delete(el);
    if (!cur) return null;
    // a first sighting of a box positioned against something outside its parent's flow (absolute, fixed, sticky) answers null too: it may have just become so
    if (prev ? prev.place !== cur.place : cur.place && !/^(static|relative) /.test(cur.place)) return null;
    const old = shownAt(layer, el, prev, cur, true);
    if (prev && old && prev.box.width === cur.box.width && prev.box.height === cur.box.height) return unionRect(old, cur.reach);
    return bounded(layer, el, old && unionRect(old, cur.reach));
  }

  return {
    skip(el) { last.delete(el); },
    cells(layer, els) {
      let all = els[0];
      for (const el of els) while (!all.contains(el)) all = /** @type {Element} */ (all.parentElement);
      if (all.getElementsByTagName('*').length > els.length * 4) return undefined;
      for (const el of els) { const cell = el.closest('td, th'); if (!cell || cell.contains(all) || !all.contains(cell)) return undefined; }
      for (const el of els) last.delete(el);
      const r = all === layer.nearestDrawable(all) ? null : reach(layer, all);
      if (r) mark(all);
      return r;
    },
    look(layer, el) {
      const m = last.has(el) ? null : measure(layer, el);
      if (m) last.set(el, m);
    },
    own(layer, el) {
      const m = measure(layer, el);
      const prev = last.get(el);
      if (!m) {
        last.delete(el);
        return null;
      }
      last.set(el, m);
      return prev?.painted ? unionRect(unionRect(prev.own, { ...prev.own, x: prev.own.x + m.box.x - prev.box.x, y: prev.own.y + m.box.y - prev.box.y }), m.own) : m.own;
    },
    paintReach(layer, el) {
      const cur = measure(layer, el);
      const prev = last.get(el);
      if (cur) last.set(el, cur);
      else last.delete(el);
      if (!cur) return null;
      if (!prev) return cur.reach;
      const dx = cur.box.x - prev.box.x, dy = cur.box.y - prev.box.y;
      return unionRect(cur.reach, { ...prev.reach, x: prev.reach.x + dx, y: prev.reach.y + dy });
    },
    reach,
  };

  /**
   * `el` resized (or is seen for the first time): what moved is bounded by the nearest ancestor inside the drawable (the drawable included) whose box neither moved nor resized
   * since it was last measured. Inside that ancestor only its children can have moved: when every child box is known, the damage is the old and new reach of the children that
   * moved or resized (a counter that changes width in a fixed-size row repaints the row, not the 1,000 nodes beside it); otherwise it is the ancestor's own old and new reach
   * (a text change that resizes a heading repaints the header), or the whole drawable (null) when that ancestor is the drawable. An ancestor never measured before cannot
   * vouch for anything (recorded now, the next change can use it).
   * @param {LiveLayer} layer @param {Element} el @param {Rect|null} own  old and new reach of `el` (null = its old reach is unknown)
   * @returns {Rect|null}
   */
  function bounded(layer, el, own) {
    const drawable = layer.nearestDrawable(el);
    if (!drawable || el === drawable) return null;
    let acc = own;
    // acc covers the old and new reach of `child` (the chain element below `a`): only then can the children of an unchanged ancestor be inspected one by one
    let exact = own !== null;
    let child = el;
    for (let a = el.parentElement, depth = 0; a && depth < MAX_BOUND_DEPTH; child = a, a = a.parentElement, depth++) {
      const whole = a === drawable;
      const cur = measure(layer, a);
      const prev = last.get(a);
      if (cur) last.set(a, cur); else last.delete(a);
      const old = shownAt(layer, a, prev, cur);
      if (!cur || !prev || !old) { if (whole) return null; exact = false; continue; }
      if (sameBox(prev.box, cur.box) && !slid(prev, cur)) {
        mark(a);
        const moved = exact ? movedChildren(layer, a, child) : undefined;
        if (moved !== undefined) return moved ? unionRect(/** @type {Rect} */ (acc), moved) : acc;
        if (whole) return null;
        const span = unionRect(old, cur.reach);
        return acc ? unionRect(acc, span) : span;
      }
      if (whole) return null;
      const span = unionRect(old, cur.reach);
      acc = acc ? unionRect(acc, span) : span;
      exact = true;
    }
    return null;
  }

  /**
   * Inside `parent`, whose box did not change, the children other than `except` that moved or resized: the union of their old and new reach (null: none moved).
   * undefined when that cannot be known: a child never measured before (it is recorded now), a child that is not laid out but renders (display: contents), more than
   * MAX_SIBLINGS children, text of `parent` itself (it reflows with its children), or generated content / a marker of `parent` (they move with the children, untracked).
   * @param {LiveLayer} layer @param {Element} parent @param {Element} except
   * @returns {Rect|null|undefined}
   */
  function movedChildren(layer, parent, except) {
    const kids = parent.children;
    if (kids.length > MAX_SIBLINGS) return undefined;
    for (const n of parent.childNodes) if (n.nodeType === 3 && /\S/.test(/** @type {Text} */ (n).data)) return undefined;
    const win = parent.ownerDocument.defaultView;
    if (!win || win.getComputedStyle(parent).display.includes('list-item')) return undefined;
    for (const pseudo of ['::before', '::after']) {
      const content = win.getComputedStyle(parent, pseudo).content;
      if (content && content !== 'none' && content !== 'normal') return undefined;
    }
    let known = true;
    /** @type {Rect|null} */
    let acc = null;
    for (const k of kids) {
      if (k === except) continue;
      const cur = measure(layer, k);
      const prev = last.get(k);
      if (cur) last.set(k, cur); else last.delete(k);
      if (!cur) {
        // display:none (script, style, hidden) paints nothing; a box the layer cannot measure (display: contents) may
        if (prev || win.getComputedStyle(k).display !== 'none') known = false;
        continue;
      }
      const old = shownAt(layer, k, prev, cur);
      if (!prev || !old) { known = false; continue; }
      if (sameBox(prev.box, cur.box) && sameBox(prev.reach, cur.reach) && !slid(prev, cur)) continue;
      const span = unionRect(old, cur.reach);
      acc = acc ? unionRect(acc, span) : span;
    }
    return known ? acc : undefined;
  }
}

/** children of an unchanged ancestor inspected for movement; more than this and the ancestor's own reach (or the whole drawable) is the damage */
const MAX_SIBLINGS = 32;

/** ancestors inspected above a resized element */
const MAX_BOUND_DEPTH = 24;

/** @param {Rect} a @param {Rect} b @returns {boolean} same position and size (layout units) */
function sameBox(a, b) {
  return Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01 && Math.abs(a.width - b.width) < 0.01 && Math.abs(a.height - b.height) < 0.01;
}

/**
 * Per-drawable accumulator of damage rects: a null rect (whole drawable) absorbs everything.
 * @returns {{add: (drawable: Element, rect: Rect|null) => void, whole: (drawable: Element) => boolean, flush: (emit: (drawable: Element, rect: Rect|null) => void) => void, size: () => number}}
 */
export function createDamageBatch() {
  /** @type {Map<Element, Rect|null>} */
  const byDrawable = new Map();
  return {
    add(drawable, rect) {
      if (!byDrawable.has(drawable)) byDrawable.set(drawable, rect);
      else {
        const prev = byDrawable.get(drawable);
        byDrawable.set(drawable, prev && rect ? unionRect(prev, rect) : null);
      }
    },
    whole: (drawable) => byDrawable.get(drawable) === null,
    flush(emit) {
      const items = [...byDrawable];
      byDrawable.clear();
      for (const [drawable, rect] of items) emit(drawable, rect);
    },
    size: () => byDrawable.size,
  };
}
