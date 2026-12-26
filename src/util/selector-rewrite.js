/**
 * Pure selector rewriter shared by the live layer (selector bridge: canvas compound -> `hic-layer[data-hic-layer]`) and the snapshot clone (canvas compound -> `[data-hic-root]`).
 * Util: imports nothing. No DOM except `canvas.matches(compound)` (or the matcher the caller passes).
 *
 * The canvas is never a DOM ancestor of its (relocated) children, so a selector that names it as an ancestor (`canvas .x`, `.chart > .x`) matches nothing.
 * The rewriter substitutes the compound that matches the canvas by one that matches its layer / clone root, keeping the selector's specificity.
 * The subject (last) compound is never replaced: a rule that styles the canvas itself must not restyle the layer.
 */

// ---------------------------------------------------------------------------------------------- tokenizer
/** @typedef {{compounds: string[], combinators: string[]}} Complex */

/** @param {string} text @param {number} i index of an opening quote @returns {number} index of the matching closing quote */
function skipString(text, i) {
  const quote = text[i];
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === '\\') j++;
    else if (text[j] === quote) return j;
  }
  return text.length - 1;
}

/** @param {string} text @param {number} i index of an opening bracket @returns {number} index of the matching closing bracket */
function skipGroup(text, i) {
  const open = text[i];
  const close = open === '(' ? ')' : ']';
  let depth = 0;
  for (let j = i; j < text.length; j++) {
    const c = text[j];
    if (c === '\\') j++;
    else if (c === '"' || c === "'") j = skipString(text, j);
    else if (c === open) depth++;
    else if (c === close && --depth === 0) return j;
  }
  return text.length - 1;
}

/** @param {string} selector @returns {string[]} the selector list split at top-level commas */
function splitList(selector) {
  /** @type {string[]} */
  const out = [];
  let start = 0;
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i];
    if (c === '\\') i++;
    else if (c === '"' || c === "'") i = skipString(selector, i);
    else if (c === '(' || c === '[') i = skipGroup(selector, i);
    else if (c === ',') { out.push(selector.slice(start, i).trim()); start = i + 1; }
  }
  out.push(selector.slice(start).trim());
  return out.filter(Boolean);
}

/** @param {string} c @returns {boolean} */
const isSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';

/** @param {string} complex @returns {Complex|null} null for constructs that are not plain complex selectors (leading combinator, nesting) */
function tokenize(complex) {
  /** @type {string[]} */
  const compounds = [];
  /** @type {string[]} */
  const combinators = [];
  let cur = '';
  let pending = '';
  const flushCompound = () => { if (cur) { compounds.push(cur); cur = ''; } };
  for (let i = 0; i < complex.length; i++) {
    const c = complex[i];
    if (c === '\\') { cur += c + (complex[++i] ?? ''); continue; }
    if (c === '"' || c === "'") { const end = skipString(complex, i); cur += complex.slice(i, end + 1); i = end; continue; }
    if (c === '(' || c === '[') { const end = skipGroup(complex, i); cur += complex.slice(i, end + 1); i = end; continue; }
    if (c === '>' || c === '+' || c === '~') {
      if (!cur && !compounds.length) return null;
      flushCompound();
      pending = c;
      continue;
    }
    if (isSpace(c)) {
      if (cur) { flushCompound(); pending = pending || ' '; }
      continue;
    }
    if (c === '&') return null;
    if (pending) { combinators.push(pending); pending = ''; }
    cur += c;
  }
  flushCompound();
  if (pending || compounds.length !== combinators.length + 1) return null;
  return { compounds, combinators };
}

/**
 * Parsed selector lists: pure text in, text out, and the same stylesheet is rewritten again and again. null: no member has a compound before a descendant or child combinator, so nothing can be rewritten.
 * @type {Map<string, Array<{text: string, parts: Complex|null}>|null>}
 */
const parsed = new Map();
const MAX_PARSED = 5000;

/** @param {string|undefined} combinator the one after a compound @returns {boolean} the compound names an ancestor */
const leads = (combinator) => combinator === ' ' || combinator === '>';

/** @param {string} selector @returns {Array<{text: string, parts: Complex|null}>|null} shared: callers must not write to it */
function parseList(selector) {
  let list = parsed.get(selector);
  if (list === undefined) {
    const members = splitList(selector).map((text) => ({ text, parts: tokenize(text) }));
    list = members.some(({ parts }) => parts?.combinators.some(leads)) ? members : null;
    if (parsed.size >= MAX_PARSED) parsed.clear();
    parsed.set(selector, list);
  }
  return list;
}

// ---------------------------------------------------------------------------------------------- specificity
/** @typedef {[number, number, number]} Spec */

/** @param {Spec} a @param {Spec} b @returns {Spec} the higher of two specificities */
const maxSpec = (a, b) => (a[0] !== b[0] ? (a[0] > b[0] ? a : b) : a[1] !== b[1] ? (a[1] > b[1] ? a : b) : a[2] >= b[2] ? a : b);

/** @param {string} text @param {number} i @returns {number} end index (exclusive) of an identifier starting at i, escapes included */
function identEnd(text, i) {
  let j = i;
  while (j < text.length) {
    if (text[j] === '\\') j += 2;
    else if (/[\w\u0080-\uFFFF-]/.test(text[j])) j++;
    else break;
  }
  return Math.min(j, text.length);
}

/** @param {string} args @returns {Spec} the most specific complex selector of a selector list */
function listSpec(args) {
  /** @type {Spec} */
  let best = [0, 0, 0];
  for (const sel of splitList(args)) {
    const parts = tokenize(sel);
    if (!parts) continue;
    /** @type {Spec} */
    const sum = [0, 0, 0];
    for (const compound of parts.compounds) {
      const s = compoundSpec(compound);
      sum[0] += s[0]; sum[1] += s[1]; sum[2] += s[2];
    }
    best = maxSpec(best, sum);
  }
  return best;
}

const LEGACY_ELEMENTS = new Set(['before', 'after', 'first-line', 'first-letter']);
const LIST_PSEUDOS = new Set(['is', 'not', 'has', 'matches', '-webkit-any']);

/** The attribute names in a selector's attribute tests. */
export const ATTR_NAME = /\[\s*(?:[^\s\]=|]*\|(?!=))?([\w-]+)/g;

/** @param {string} compound @returns {Spec} */
export function compoundSpec(compound) {
  /** @type {Spec} */
  const spec = [0, 0, 0];
  for (let i = 0; i < compound.length; i++) {
    const c = compound[i];
    if (c === '*') continue;
    if (c === '\\') { i++; continue; }
    if (c === '#') { spec[0]++; i = identEnd(compound, i + 1) - 1; continue; }
    if (c === '.') { spec[1]++; i = identEnd(compound, i + 1) - 1; continue; }
    if (c === '[') { spec[1]++; i = skipGroup(compound, i); continue; }
    if (c === ':') { i = pseudoSpec(compound, i, spec); continue; }
    if (c === '|') continue;
    const end = identEnd(compound, i);
    spec[2]++;
    i = Math.max(end, i + 1) - 1;
  }
  return spec;
}

/** @param {string} compound @param {number} at index of ':' @param {Spec} spec accumulates @returns {number} index of the last consumed char */
function pseudoSpec(compound, at, spec) {
  const element = compound[at + 1] === ':';
  const start = at + (element ? 2 : 1);
  const end = identEnd(compound, start);
  const name = compound.slice(start, end).toLowerCase();
  let last = end - 1;
  let args = '';
  if (compound[end] === '(') {
    last = skipGroup(compound, end);
    args = compound.slice(end + 1, last);
  }
  if (element || LEGACY_ELEMENTS.has(name)) spec[2]++;
  else if (name === 'where') { /* zero */ } else if (LIST_PSEUDOS.has(name)) {
    const s = listSpec(args);
    spec[0] += s[0]; spec[1] += s[1]; spec[2] += s[2];
  } else if (name.startsWith('nth-') && / of /.test(args)) {
    const s = listSpec(args.slice(args.indexOf(' of ') + 4));
    spec[0] += s[0]; spec[1] += 1 + s[1]; spec[2] += s[2];
  } else spec[1]++;
  return last;
}

/**
 * Give a replacement compound the specificity of `original`: padded with :not(#hic-pad) / :not(.hic-pad) / :not(hic-pad) (always true, they only add specificity) where it has
 * less, and inside :where() (which has none) first when it has more somewhere: `canvas .x` given as `[data-hic-root] .x` won over a later `.card .x`.
 * @param {string} replacement
 * @param {string} original
 * @returns {string}
 */
export function padReplacement(replacement, original) {
  const want = compoundSpec(original);
  let have = compoundSpec(replacement);
  if (have.some((n, i) => n > want[i])) { replacement = `:where(${replacement})`; have = [0, 0, 0]; }
  return replacement + [':not(#hic-pad)', ':not(.hic-pad)', ':not(hic-pad)'].map((pad, i) => pad.repeat(want[i] - have[i])).join('');
}

// ---------------------------------------------------------------------------------------------- :scope
/** @param {string} selector @returns {boolean} it may name `:scope` (also true for one inside a string) */
export const hasScope = (selector) => /:scope(?![\w-])/i.test(selector);

/**
 * PURE. Every `:scope` of a selector (not one inside a string or an attribute selector) replaced by `by`. A canvas that is asked whether it matches a compound is its own `:scope`,
 * which is right in a query on the canvas only: elsewhere it is the node the query is called on, and in a stylesheet the scoping root of `@scope`, or `:root` outside one.
 * @param {string} selector @param {string} by @returns {string}
 */
export function replaceScope(selector, by) {
  if (!hasScope(selector)) return selector;
  let out = '';
  let from = 0;
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i];
    if (c === '\\') i++;
    else if (c === '"' || c === "'") i = skipString(selector, i);
    else if (c === '[') i = skipGroup(selector, i);
    else if (c === ':' && /^:scope(?![\w-])/i.test(selector.slice(i, i + 7))) {
      out += selector.slice(from, i) + by;
      from = i + 6;
      i = from - 1;
    }
  }
  return out + selector.slice(from);
}

/** What `:scope` stands for in a stylesheet: `outer` is that of the rules around the `@scope`, `start` its scope start (none: the parent of the style element, never a canvas of the light tree). @param {string|null|undefined} start @param {string} outer @returns {string} */
export const scopeOf = (start, outer) => (start ? `:is(${replaceScope(start, outer)})` : ':not(*)');

// ---------------------------------------------------------------------------------------------- pure rewriter
/**
 * PURE. Split the selector list at top-level commas, each complex selector into compounds at combinators (respect (), [], strings, escapes); replace every compound that sits before a descendant or child combinator
 * and for which canvas.matches(compound) is true by `replacement`.
 * A selector with several such compounds is given once per compound, each time with that one replaced. Returns null when nothing changed. Sibling combinators after the canvas, and the subject compound, are left alone (limitation).
 * SPECIFICITY IS PRESERVED (padReplacement): `canvas.chart .x` (0,2,1) keeps outranking `.x` after the rewrite, and `canvas .x` (0,1,1) keeps losing to `.card .x`. Pure and unit-tested.
 * @param {string} selector
 * @param {Element} canvas
 * @param {string} replacement
 * @param {(el: Element, compound: string) => boolean} [matches]  how a compound is tested (the live layer passes the platform's own `matches`, from before it wrapped it)
 * @returns {string|null}
 */
export function rewriteSelectorForCanvas(selector, canvas, replacement, matches = (el, compound) => el.matches(compound)) {
  const members = parseList(selector);
  if (!members) return null;
  let changed = false;
  const list = members.flatMap(({ text: complex, parts }) => {
    if (!parts) return complex;
    const { compounds, combinators } = parts;
    const hits = compounds.flatMap((compound, i) => {
      if (!leads(combinators[i])) return [];
      try { return matches(canvas, compound) ? [i] : []; } catch { return []; /* pseudo-element or unsupported syntax: leave it */ }
    });
    if (!hits.length) return complex;
    changed = true;
    // the canvas is one of the ancestors, so one compound is it: `* > canvas > .x` gives two selectors, not one that asks for two canvases
    return hits.map((hit) => compounds.map((compound, i) => (i === hit ? padReplacement(replacement, compound) : compound)
      + (i < combinators.length ? (combinators[i] === ' ' ? ' ' : ` ${combinators[i]} `) : '')).join(''));
  });
  return changed ? list.join(', ') : null;
}

// ---------------------------------------------------------------------------------------------- :has()
/**
 * PURE. `selector` with each `:has(X)` replaced by `by(X, subject)`, X as written (trimmed). `subject` is what the compound around the :has() asks of the element
 * besides its pseudo-classes: type, id, classes and attribute tests (`body`, `.stage`, `div.panel[open]`), '' when there is none or it cannot be told (an escape,
 * a nesting `&`, a namespace). Strings, escapes and attribute tests are not searched; a :has() inside X (which the browser refuses) is left to X.
 * @param {string} selector @param {(arg: string, subject: string) => string} by @returns {string}
 */
export function mapHasPseudos(selector, by) {
  let out = '';
  let from = 0;
  // where the compound being read began, and the compounds of the groups it is nested in
  let start = 0;
  const outer = [];
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i];
    if (c === '\\') i++;
    else if (c === '"' || c === "'") i = skipString(selector, i);
    else if (c === '[') i = skipGroup(selector, i);
    else if (c === ':' && selector[i - 1] !== ':' && selector.slice(i + 1, i + 5).toLowerCase() === 'has(') {
      const close = skipGroup(selector, i + 4);
      out += selector.slice(from, i) + by(selector.slice(i + 5, close).trim(), plainPart(selector.slice(start, i) + selector.slice(close + 1, compoundEnd(selector, close + 1))));
      from = close + 1;
      i = close;
    } else if (c === '(') { outer.push(start); start = i + 1; }
    else if (c === ')') start = outer.pop() ?? 0;
    else if (c === ',' || c === '>' || c === '+' || c === '~' || /\s/.test(c)) start = i + 1;
  }
  return from ? out + selector.slice(from) : selector;
}

/** @param {string} text @param {number} i @returns {number} where the compound that goes on at `i` ends */
function compoundEnd(text, i) {
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === '"' || c === "'") i = skipString(text, i);
    else if (c === '[' || c === '(') i = skipGroup(text, i);
    else if (c === ',' || c === '>' || c === '+' || c === '~' || c === ')' || /\s/.test(c)) return i;
  }
  return text.length;
}

/** @param {string} compound @returns {string} the compound without its pseudo-classes and pseudo-elements; '' when it cannot be told */
function plainPart(compound) {
  if (/[\\&|]/.test(compound)) return '';
  let out = '';
  for (let i = 0; i < compound.length; i++) {
    const c = compound[i];
    if (c === '[') { const end = skipGroup(compound, i); out += compound.slice(i, end + 1); i = end; } else if (c === ':') {
      let j = i + 1;
      if (compound[j] === ':') j++;
      while (j < compound.length && /[\w-]/.test(compound[j])) j++;
      i = compound[j] === '(' ? skipGroup(compound, j) : j - 1;
    } else out += c;
  }
  return out.trim();
}

/**
 * The index of the :has() argument `arg` in `has`, added when new; `on` keeps, at the same index, the subjects (mapHasPseudos) of every compound it was found in,
 * as a selector list, or '' as soon as one compound had none.
 * @param {string[]} has @param {string[]} on @param {string} arg @param {string} subject @returns {number}
 */
export function noteHas(has, on, arg, subject) {
  let n = has.indexOf(arg);
  if (n < 0) { n = has.push(arg) - 1; on[n] = subject; } else if (on[n] && !on[n].split(', ').includes(subject)) on[n] = subject ? `${on[n]}, ${subject}` : '';
  return n;
}

/**
 * The arguments of `has` that the live element `el` matches as `:has(X)`, as `h<index>` tokens separated by spaces. An argument is asked only when `el` matches its
 * subject in `on` (noteHas): an element that the compound around the :has() cannot select needs no answer, and most of the page is left out at the price of one
 * plain match per subject. An argument the browser refuses (or one written for a scope) matches nothing.
 * @param {Element} el @param {readonly string[]} has @param {readonly string[]} [on] @returns {string}
 */
export function hasTokens(el, has, on = []) {
  let out = '';
  /** @type {Map<string, boolean>} */
  const fits = new Map();
  for (let i = 0; i < has.length; i++) {
    const subject = on[i];
    if (subject) {
      let ok = fits.get(subject);
      if (ok === undefined) {
        try { ok = el.matches(subject); } catch { ok = true; }
        fits.set(subject, ok);
      }
      if (!ok) continue;
    }
    if (hasAnswer(el, has[i])) out += `${out ? ' ' : ''}h${i}`;
  }
  return out;
}

/**
 * `el.matches(':has(arg)')`. An argument that looks only below `el` (no leading `+` or `~`, one selector, no :scope of its own) is asked as
 * `el.querySelector(':scope arg')`, the same answer: the browser's fast paths for a class or an id in the last compound apply there and not to :has(), measured
 * 6.5 times faster on a page of 2000 elements (Chrome stable, 2026-12-22).
 * @param {Element} el @param {string} arg @returns {boolean}
 */
export function hasAnswer(el, arg) {
  if (!/^[+~]|,|:scope/i.test(arg)) {
    try { return el.querySelector(`:scope ${arg}`) !== null; } catch { /* asked as :has() below */ }
  }
  try { return el.matches(`:has(${arg})`); } catch { return false; }
}
