/**
 * The text of a WebKit picture on the page's baselines.
 * Module: snapshot-capture (src/snapshot/capture/*), engines bundle.
 *
 * WebKit paints a line of text with its baseline rounded to a DEVICE pixel of the document it is in. The document of an SVG image has a device pixel ratio of 1, whatever the
 * page has, so in the picture a baseline lands on a whole css px and in the page on a device pixel (measured, WebKit 27, 5 fonts, every 1/16 px, DPR 2 and 3: no exception):
 * at DPR 2 about half the lines of a real page came out half a css px higher or lower than live, and jumped when a page was swapped with its picture. The layout is the
 * same; only the rounding differs. A translation is not rounded by the layout, so the text is moved by the difference with `translate`, and the picture is then the page's to
 * the pixel (when it is rasterized with fewer px than the page: within 0.15 css px, like the lines that need no move).
 *
 * What is moved, in this order: the block of the text when it paints nothing of its own (or its box is off by as much); the text alone, in an element of the polyfill, when
 * the block paints a box or is a flex or grid container; each line alone when the lines of one text differ. Left as they are: text under a transform, a zoom or a vertical
 * writing mode, in SVG, in form fields, in a painted block with inline elements, and text that a positioned box covers (a translated box would be painted over it).
 */

import { measuringContext } from './caret-overlay.js';
import { appendInlineStyle, setInlineStyle } from './inline-style.js';

/**
 * @typedef {Object} TextRun  a text node of the clone
 * @property {Text} node  the live text
 * @property {Element} src  its live parent
 * @property {CSSStyleDeclaration} cs  computed style of `src`
 * @property {Text} text  the clone's text
 * @property {number} shift  css px by which the clone shows it lower than the page does (a page of the scroll compositor)
 */

/**
 * @typedef {Object} BaselineRequest
 * @property {TextRun[]} runs
 * @property {Element[]} over  absolute, fixed and sticky elements of the drawable without a positive z-index
 * @property {Element} drawable
 * @property {number} height  border-box height of the drawable, css px
 * @property {number} top  css px from the top of the frame to the drawable
 * @property {number} raster  px of the picture per css px
 * @property {Document} doc  the clone's document
 * @property {Window} win
 * @property {string} css  the sheet of the clone
 * @property {CssReader} read  the core's CSS reader (this module is in the engines bundle, which has none)
 */

/**
 * @typedef {Object} CssReader  the functions of css-rewrite.js and css-shake.js by the same names
 * @property {typeof import('./css-rewrite.js').parseRules} parseRules
 * @property {typeof import('./css-rewrite.js').skipParens} skipParens
 * @property {typeof import('./css-rewrite.js').splitSelectorList} splitSelectorList
 * @property {typeof import('./css-shake.js').splitCompounds} splitCompounds
 */

/** @typedef {{run: TextRun, errors: number[]}} Measured */

const TAG = 'hic-t';
export const BASELINE_RULE = `:is(#${TAG},${TAG}){all:unset!important;display:block!important}:is(#${TAG},${TAG})::before,:is(#${TAG},${TAG})::after{content:none!important}`;

const FLOW = /^(block|inline-block|flow-root|list-item)$/;
const CELL = /^table-(cell|caption)$/;
const ITEMS = /^(inline-)?(flex|grid)$/;
/** the text of these is laid out by the control, or in another coordinate system */
const FOREIGN = /^(svg|math|select|option|optgroup|textarea|ruby|rt)$/;
/** inline boxes that are not text: they are snapped on their own */
const REPLACED = /^(img|svg|canvas|video|picture|object|iframe|embed|input|select|textarea|button|progress|meter|math)$/;
/** a text with more lines than this keeps them where they are when they differ */
const MAX_LINES = 24;

const n = (/** @type {string} */ v) => Number.parseFloat(v) || 0;
const round = (/** @type {number} */ v, /** @type {number} */ grid) => Math.floor(v * grid + 0.5) / grid;

/**
 * PURE. How much lower than the page the picture paints a line.
 * @param {number} base  the line's baseline from the top of the drawable, css px @param {number} dpr @param {number} [top]  from the top of the frame to the drawable
 * @returns {number}
 */
export function baselineError(base, dpr, top = 0) {
  return Math.round((round(base + top, 1) - top - round(base, dpr)) * 1e4) / 1e4;
}

/**
 * PURE. The declarations that paint a text `error` higher. Where the picture has a whole number of px per css px, WebKit rounds the glyphs once more, to a px of the picture: a
 * shift of half a px is lost at 1 px per css px. It does not when the text is turned, however little; 0.001deg moves the end of a line of 1000 px by 0.02 px.
 * @param {number} error  css px @param {number} raster  px of the picture per css px @returns {string}
 */
export function shiftStyle(error, raster) {
  const px = error * raster;
  return `translate:0 ${-error}px!important;${Math.abs(px - Math.round(px)) > 1e-3 ? 'rotate:.001deg!important;' : ''}`;
}

/** PURE. A baseline measured from client rects, on the engine's grid (LayoutUnits of 1/64 px, truncated; the rects are floats). @param {number} v @returns {number} */
export const onLayoutGrid = (v) => Math.floor(v * 64 + 0.03) / 64;

const COUNTS = /:(?:nth-|(?:first|last|only)-(?:child|of-type))|[+~](?!=)/i;
const COUNTING_PSEUDO = /:(?:first|last|only)-(?:child|of-type)|:nth-[a-z-]+\((?:[^()]|\([^()]*\))*\)/gi;
const PSEUDO_ELEMENT = /::[a-z-]+(?:\([^()]*\))?|:(?:before|after|first-line|first-letter)\b/gi;

/**
 * PURE. A compound with each of its pseudo-classes that take selectors replaced by what `by` gives for it (its name, its argument, all of it).
 * @param {CssReader['skipParens']} skipParens @param {string} text @param {(name: string, arg: string, all: string) => string} by @returns {string}
 */
function mapLists(skipParens, text, by) {
  const open = /:(is|where|not|matches|-webkit-any|has)\(/gi;
  let out = '', at = 0;
  for (let m = open.exec(text); m; m = open.exec(text)) {
    const end = skipParens(text, open.lastIndex - 1);
    out += text.slice(at, m.index) + by(m[1].toLowerCase(), text.slice(open.lastIndex, end - 1), text.slice(m.index, end));
    at = open.lastIndex = end;
  }
  return out + text.slice(at);
}

/** @type {{css: string, anchors: string[]|null}|null} */
let lastAnchors = null;

/**
 * The elements whose rules may change when an element is added beside them, as selectors (each admits more than the rule does): of every selector that counts siblings (`:last-child`,
 * `:nth-child()`, `+` and the others) the compound that counts, without what counts, below the ancestors the selector asks for. Null: one of them cannot be read.
 * @param {string} css @param {CssReader} reader @returns {string[]|null}
 */
export function countingAnchors(css, { parseRules, skipParens, splitCompounds, splitSelectorList }) {
  if (lastAnchors?.css === css) return lastAnchors.anchors;
  /** @type {Set<string>} */
  const out = new Set();
  /** @param {string} text a compound @returns {string} it, without what counts siblings and without its pseudo-elements */
  const bare = (text) => mapLists(skipParens, text.replace(PSEUDO_ELEMENT, ''), (name, arg, all) => {
    if (name === 'has' || !COUNTS.test(arg)) return all;
    // (`:is(td:first-child, th)`: only the arguments that count, those with ancestors of their own being read by themselves)
    return name === 'not' ? '' : `:is(${splitSelectorList(arg).filter((one) => COUNTS.test(one) && splitCompounds(one)?.length === 1).map(bare).join() || '*'})`;
  }).replace(COUNTING_PSEUDO, '') || '*';
  /** @param {string} sel @returns {boolean} */
  const read = (sel) => {
    const parts = splitCompounds(sel);
    if (!parts) return false;
    for (let i = 0, group = 0; i < parts.length; i++) {
      const { comb, text } = parts[i];
      const sibling = comb === '+' || comb === '~';
      if (!sibling) group = i;
      let known = true, inside = false;
      // (:has() is answered on the live page, not in the clone)
      const rest = mapLists(skipParens, text, (name, arg) => {
        for (const one of name !== 'has' && COUNTS.test(arg) ? splitSelectorList(arg) : []) {
          if (!COUNTS.test(one)) continue;
          // an argument with ancestors of its own (`:where(nav li:last-child)`) is read by itself
          if ((splitCompounds(one)?.length ?? 2) === 1) inside = true;
          else known &&= read(one);
        }
        return '';
      });
      if (!known) return false;
      if (!sibling && !inside && !COUNTS.test(rest)) continue;
      // `a + b` can only be broken where it matches now, unless the added element could be its `a`
      const from = sibling && !inside && !COUNTS.test(rest) && /^[^:[*]/.test(bare(parts[i - 1].text)) ? group : i;
      const own = parts.slice(from, i + 1).map((q, j) => `${j ? q.comb : ''} ${bare(q.text)}`).join(' ');
      out.add(`${parts.slice(0, group).map((q) => `${q.comb ?? ''} ${bare(q.text)} `).join('')}${parts[group].comb ?? ''}${own}`.trim());
    }
    return true;
  };
  /** @param {import('./css-rewrite.js').RuleNode[]} nodes @returns {boolean} */
  const walk = (nodes) => nodes.every((node) => {
    if (node.k === 'group') return !(/^\s*@scope\b/i.test(node.pre) && COUNTS.test(node.pre)) && walk(node.kids ?? []);
    if (node.k !== 'style') return true;
    if (node.body.includes('{') && COUNTS.test(node.body)) return false;
    return !COUNTS.test(node.pre) || splitSelectorList(node.pre).every((sel) => !COUNTS.test(sel) || read(sel));
  });
  const anchors = walk(parseRules(css)) ? [...out] : null;
  lastAnchors = { css, anchors };
  return anchors;
}

/** @param {CSSStyleDeclaration} cs @returns {boolean} does the box paint something besides its text? */
function paints(cs) {
  if (cs.boxShadow !== 'none' || cs.outlineStyle !== 'none') return true;
  if (cs.backgroundClip !== 'text' && (cs.backgroundImage !== 'none' || !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(cs.backgroundColor))) return true;
  return n(cs.borderTopWidth) + n(cs.borderBottomWidth) + n(cs.borderLeftWidth) + n(cs.borderRightWidth) > 0;
}

/** @param {CSSStyleDeclaration} cs @returns {boolean} are its lines painted where the layout puts them? */
function plain(cs) {
  return (cs.transform === 'none' || cs.transform === 'matrix(1, 0, 0, 1, 0, 0)') && (cs.translate || 'none') === 'none' && (cs.rotate || 'none') === 'none'
    && (cs.scale || 'none') === 'none' && (n(cs.zoom) || 1) === 1 && cs.writingMode === 'horizontal-tb';
}

/**
 * Where the lines of a text break (offsets into it), one entry per line after the first; null when they cannot be told.
 * @param {Range} range @param {Text} node @param {number[]} tops  the lines' tops, client px @param {boolean} hyphens  may the engine hyphenate? @returns {number[]|null}
 */
function lineBreaks(range, node, tops, hyphens) {
  const text = node.data;
  /** the top of the first painted character from `i` on */
  const topAt = (/** @type {number} */ i) => {
    for (let j = i; j < text.length; j++) {
      if (/\s/.test(text[j])) continue;
      range.setStart(node, j);
      range.setEnd(node, j + 1);
      const r = range.getClientRects()[0];
      if (r) return r.top;
    }
    return Infinity;
  };
  /** @type {number[]} */
  const out = [];
  for (let l = 1, lo = 0; l < tops.length; l++) {
    let hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (topAt(mid) >= tops[l] - 0.5) hi = mid; else lo = mid + 1;
    }
    // (inside a word: a hyphen of the engine's, which a line of its own would not have)
    if (lo >= text.length || (hyphens && /[^\s-][^\s-]/.test(text.slice(lo - 1, lo + 1)))) return null;
    out.push(lo);
  }
  return out;
}

/**
 * Move the text of a finished clone onto the page's baselines. Reads the live layout only, writes the clone only.
 * @param {BaselineRequest} req
 * @returns {boolean} was BASELINE_RULE's element used?
 */
export function alignBaselines(req) {
  const { win, drawable, doc } = req;
  const dpr = win.devicePixelRatio;
  const box = drawable.getBoundingClientRect();
  const metrics = measuringContext(win.document);
  const k = box.height / req.height;
  if (!metrics || !(k > 0) || !plainMatrix(win.getComputedStyle(drawable).transform)) return false;
  const scale = Math.abs(k - 1) < 1e-4 ? 1 : k;
  const range = win.document.createRange();
  /** @type {Map<string, number>} the share of the text's height that is below its baseline */
  const below = new Map();
  /**
   * The height of the text (its client rect) is the font's ascent and descent as the layout has them; `emHeightAscent` and `emHeightDescent` are in the same proportion: whole px up to
   * WebKit 26, fractions since 27 (whose `fontBoundingBox*` are rounded). The first measure of a font costs about 0.5 ms: the sizes and weights of a family whose text is as tall for
   * its size share one, unless the height is a whole number (it may have been rounded).
   * @param {CSSStyleDeclaration} cs @param {number} height  css px @returns {number} NaN where the engine does not tell
   */
  const descentOf = (cs, height) => {
    const { fontSize, fontFamily, fontStyle } = cs;
    const key = `${fontStyle} ${fontFamily} ${height % 1 ? (height / n(fontSize)).toFixed(3) : fontSize}`;
    let share = below.get(key);
    if (share === undefined) {
      metrics.font = `${fontStyle} ${cs.fontWeight} ${fontSize} ${fontFamily}`;
      const m = metrics.measureText('x');
      below.set(key, (share = m.emHeightDescent / (m.emHeightAscent + m.emHeightDescent)));
    }
    return share * height;
  };
  /** @type {Map<Element, boolean>} */
  const seen = new Map();
  /** @param {Element} el @returns {boolean} no transform, zoom or vertical text from it up to the drawable */
  const reachable = (el) => {
    if (el === drawable) return !FOREIGN.test(el.localName) && win.getComputedStyle(el).writingMode === 'horizontal-tb';
    let ok = seen.get(el);
    if (ok === undefined) {
      const up = /** @type {any} */ (el).assignedSlot ?? el.parentElement ?? /** @type {any} */ (el.parentNode)?.host;
      seen.set(el, (ok = !!up && !FOREIGN.test(el.localName) && plain(win.getComputedStyle(el)) && reachable(up)));
    }
    return ok;
  };

  /** @type {Map<Element, {cs: CSSStyleDeclaration, clone: Element|null, runs: Measured[]}>} the texts by the block whose lines they are on */
  const blocks = new Map();
  for (const run of req.runs) {
    range.selectNodeContents(run.node);
    /** @type {number[]} */
    const errors = [];
    for (const r of range.getClientRects()) {
      const descent = r.width > 0 ? descentOf(run.cs, r.height / scale) : NaN;
      if (Number.isNaN(descent)) continue;
      errors.push(baselineError(onLayoutGrid((r.bottom - box.top) / scale - descent) + run.shift, dpr, req.top));
    }
    if (!errors.length) continue;
    let el = run.src;
    let cs = run.cs;
    let clone = run.text.parentElement;
    while (el !== drawable && /^(inline|contents)$/.test(cs.display) && el.parentElement) {
      el = el.parentElement;
      cs = win.getComputedStyle(el);
      clone = clone?.parentElement ?? null;
    }
    const block = blocks.get(el);
    if (block) block.runs.push({ run, errors });
    else blocks.set(el, { cs, clone: clone?.localName === el.localName ? clone : null, runs: [{ run, errors }] });
  }

  /** @type {{el: Element, r: DOMRect}[]|null} */
  let over = null;
  /** Would text painted with the positioned boxes come out over one that covers it? */
  const covered = (/** @type {Element} */ el) => {
    over ??= req.over.map((e) => ({ el: e, r: e.getBoundingClientRect() }));
    if (!over.length) return false;
    const r = el.getBoundingClientRect();
    return over.some((o) => o.r.left < r.right && o.r.right > r.left && o.r.top < r.bottom && o.r.bottom > r.top && !o.el.contains(el) && !!(o.el.compareDocumentPosition(el) & 4));
  };
  /** @type {string|null|undefined} the anchors as one selector ('': none) */
  let anchors;
  /** May an element be added among the children of `parent` (a clone in its place) without a selector that counts siblings seeing it? */
  const mayAdd = (/** @type {Element} */ parent) => {
    if (!parent.childElementCount) return true;
    if (anchors === undefined) anchors = countingAnchors(req.css, req.read)?.join() ?? null;
    if (anchors === null) return false;
    try {
      for (const c of parent.children) if (anchors && c.matches(anchors)) return false;
    } catch { return false; }
    return true;
  };
  let used = false;
  /** an element of the polyfill whose content is painted `error` higher */
  const element = (/** @type {number} */ error, more = '') => {
    used = true;
    const w = doc.createElement(TAG);
    setInlineStyle(w, `${error ? shiftStyle(error, req.raster) : ''}${more}`);
    return w;
  };
  /** the text in an element of its own, or a line each when they differ */
  const wrap = (/** @type {Measured} */ m, /** @type {CSSStyleDeclaration} */ cs) => {
    const { run, errors } = m;
    const same = errors.every((e) => e === errors[0]);
    const parent = run.text.parentElement;
    if (!parent || !mayAdd(parent)) return;
    if (same) {
      const w = element(errors[0]);
      parent.replaceChild(w, run.text);
      w.appendChild(run.text);
      return;
    }
    if (errors.length > MAX_LINES || cs.whiteSpace !== 'normal' || cs.textAlign === 'justify' || cs.direction !== 'ltr' || /\u00ad/.test(run.node.data)) return;
    range.selectNodeContents(run.node);
    const tops = Array.from(range.getClientRects()).filter((r) => r.width > 0).map((r) => r.top);
    if (tops.some((t, i) => i > 0 && t <= tops[i - 1])) return;
    const breaks = lineBreaks(range, run.node, tops, (cs.hyphens || cs.getPropertyValue('-webkit-hyphens')) === 'auto');
    if (!breaks) return;
    // (in one element: beside each other the lines would be items of a flex container)
    const all = element(0);
    errors.forEach((e, i) => {
      const w = element(e, `white-space:nowrap!important;${i ? 'text-indent:0!important;' : ''}`);
      w.appendChild(doc.createTextNode(run.node.data.slice(i ? breaks[i - 1] : 0, breaks[i])));
      all.appendChild(w);
    });
    parent.replaceChild(all, run.text);
  };

  for (const [el, { cs, clone, runs }] of blocks) {
    if (runs.every((m) => m.errors.every((e) => e === 0)) || !reachable(el) || covered(el)) continue;
    if (ITEMS.test(cs.display)) {
      for (const m of runs) if (m.run.src === el && m.errors.some((e) => e !== 0)) wrap(m, cs);
      continue;
    }
    const flow = FLOW.test(cs.display);
    if (!flow && !CELL.test(cs.display)) continue;
    const error = runs[0].errors[0];
    const same = runs.every((m) => m.errors.every((e) => e === error));
    if (same && flow && clone && el !== drawable && inlineOnly(win, el)) {
      let fits = !paints(cs);
      if (!fits) {
        const r = el.getBoundingClientRect();
        const { shift } = runs[0].run;
        fits = baselineError(onLayoutGrid((r.top - box.top) / scale) + shift, dpr, req.top) === error && baselineError(onLayoutGrid((r.bottom - box.top) / scale) + shift, dpr, req.top) === error;
      }
      if (fits) {
        appendInlineStyle(clone, shiftStyle(error, req.raster));
        continue;
      }
    }
    // text that is a block by itself: the only content, or between blocks
    const loose = runs.filter((m) => m.run.src === el && m.errors.some((e) => e !== 0) && apart(win, m.run.node));
    if (loose.length && cs.display !== 'list-item' && cs.columnCount === 'auto' && cs.columnWidth === 'auto' && /^(none|)$/.test(cs.getPropertyValue('-webkit-line-clamp'))
      && (cs.textOverflow === 'clip' || el.scrollWidth <= el.clientWidth) && !hasInlinePseudo(win, el)) for (const m of loose) wrap(m, cs);
  }
  return used;
}

/** @param {string} v a computed transform @returns {boolean} does it leave horizontal lines horizontal? */
const plainMatrix = (v) => v === 'none' || /^matrix\([^,]+, 0, 0, /.test(v);

/** @param {Window} win @param {Element} el @returns {boolean} is there nothing but text and inline elements in `el`? */
function inlineOnly(win, el) {
  if (!el.childElementCount) return true;
  for (const e of el.getElementsByTagName('*')) if (REPLACED.test(e.localName) || !/^(inline|contents|none)$/.test(win.getComputedStyle(e).display)) return false;
  return true;
}

/** @param {Window} win @param {Text} node @returns {boolean} is there nothing on the lines of `node` but its own text? */
function apart(win, node) {
  for (const side of /** @type {const} */ (['previousSibling', 'nextSibling'])) {
    for (let k = /** @type {Node|null} */ (node[side]); k; k = k[side]) {
      if (k.nodeType === 3 && !/\S/.test(/** @type {Text} */ (k).data)) continue;
      if (k.nodeType === 8) continue;
      if (k.nodeType !== 1) return false;
      const cs = win.getComputedStyle(/** @type {Element} */ (k));
      if (cs.display === 'none' || /^(absolute|fixed)$/.test(cs.position)) continue;
      if (!/^(block|flow-root|list-item|flex|grid|table)$/.test(cs.display) || cs.float !== 'none') return false;
      break;
    }
  }
  return true;
}

/** @param {Window} win @param {Element} el @returns {boolean} ::before or ::after content on the lines of the text */
function hasInlinePseudo(win, el) {
  return ['::before', '::after'].some((p) => { const cs = win.getComputedStyle(el, p); return !/^(none|normal|)$/.test(cs.content) && !/^(absolute|fixed)$/.test(cs.position); });
}
