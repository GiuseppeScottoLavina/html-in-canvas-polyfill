/**
 * The :has() answers of the page around every canvas of an install, asked together: one observer, one microtask, one memo.
 * Module: schedule (src/schedule/observers/*).
 *
 * The clone marks each shell of an ancestor (and each stub of a sibling) that the live element answers with a match (snapshot/capture/clone.js), so another answer
 * must damage the canvas (watchAncestors). The canvases of a page share most of those elements: asked by each canvas on its own, a key typed on a page with ten
 * canvases cost ten times the same questions (2.3 ms each on an iPad Pro, DomLoom's guide, 2026-12-24).
 * A change asks again only what it can turn: an attribute, the arguments that test it and those with a state pseudo-class (`:checked` can change with no attribute
 * and no event, so any change is an occasion to ask it); an event, those with a state pseudo-class; an element inserted or removed, all of them.
 */

import { hasAnswer } from '../../util/selector-rewrite.js';
import { emptyPart, ownAttributeWrite, takeTokens, touches, unchangedAttribute } from './selector-tests.js';

/** @typedef {import('../../contracts/types.js').HicEnv} HicEnv */
/** @typedef {import('../../contracts/types.js').CanvasRecord} CanvasRecord */
/** @typedef {import('./selector-tests.js').SelectorPart} SelectorPart */
/** @typedef {{state: number[], each: SelectorPart[], any: SelectorPart}} Reads  what the arguments of a SelectorPart look at: those with a state pseudo-class, the tests of each and of all */
/** @typedef {Map<Element, Map<string, boolean>>} Memo  answers and subject matches of one pass */

/** Pseudo-classes that depend on classes, ids, attributes and elements alone (`:empty` depends on text too: not here). Every other one counts as a state. */
const STRUCTURAL = /^(?:is|where|not|root|scope|(?:first|last|only)-(?:child|of-type)|nth-[\w-]+)$/i;

/** PURE. @param {string} arg @returns {boolean} a pseudo-class whose answer can change with no change of the tree or of an attribute it names */
export function readsState(arg) {
  const bare = arg.replace(/\\./g, '_').replace(/"[^"]*"|'[^']*'/g, '').replace(/\[[^\]]*\]/g, '');
  return [...bare.matchAll(/:([\w-]+)/g)].some((m) => !STRUCTURAL.test(m[1]));
}

/** @type {WeakMap<SelectorPart, Reads>} */
const readsByPart = new WeakMap();

/** @param {SelectorPart} part @returns {Reads} */
function readsOf(part) {
  let r = readsByPart.get(part);
  if (!r) {
    const any = emptyPart();
    const each = part.has.map((arg, i) => {
      const one = emptyPart();
      for (const text of [arg, part.hasOn[i] ?? '']) { takeTokens(text, one.tokens, one.tests); takeTokens(text, any.tokens, any.tests); }
      return one;
    });
    readsByPart.set(part, (r = { state: part.has.flatMap((arg, i) => (readsState(arg) ? [i] : [])), each, any }));
  }
  return r;
}

/** @param {SelectorPart} part @param {MutationRecord} m an attribute change @returns {number[]} the arguments whose answer it can turn */
function turnedBy(part, m) {
  const r = readsOf(part);
  return touches(r.any, m) ? [...new Set([...r.state, ...r.each.flatMap((one, i) => (touches(one, m) ? [i] : []))])] : r.state;
}

/** @param {Memo} memo @param {Element} el @param {string} key @param {() => boolean} ask @returns {boolean} */
function once(memo, el, key, ask) {
  let of = memo.get(el);
  if (!of) memo.set(el, (of = new Map()));
  let v = of.get(key);
  if (v === undefined) of.set(key, (v = ask()));
  return v;
}

/** @param {Memo} memo @param {SelectorPart} part @param {Element} el @param {number} i @returns {boolean} does `el` answer argument `i` (its subject first: hasTokens) */
function answer(memo, part, el, i) {
  const on = part.hasOn[i];
  if (on && !once(memo, el, `s ${on}`, () => { try { return el.matches(on); } catch { return true; } })) return false;
  return once(memo, el, `h ${part.has[i]}`, () => hasAnswer(el, part.has[i]));
}

/**
 * @typedef {Object} Asker
 * @property {CanvasRecord} record
 * @property {() => SelectorPart|null} tests
 * @property {() => Element[]} elements  the elements around the canvas that are asked
 * @property {() => boolean} plain  every one of them lies in the document, not in a shadow tree (whose changes nobody reports: every occasion asks everything)
 * @property {() => void} turned  an answer changed
 */
/**
 * @typedef {Object} HasMember
 * @property {() => void} reset  read every answer now, without a word: the elements or the selectors changed
 * @property {() => void} event  a `change`, `input` or focus event
 * @property {() => void} leave
 */

/** @type {WeakMap<HicEnv, (asker: Asker) => HasMember>} */
const watches = new WeakMap();

/** @param {HicEnv} env @returns {(asker: Asker) => HasMember} joins a canvas to the watch of its install */
export function hasWatch(env) {
  let join = watches.get(env);
  if (!join) watches.set(env, (join = createHasWatch(env)));
  return join;
}

/** @param {HicEnv} env @returns {(asker: Asker) => HasMember} */
function createHasWatch(env) {
  const doc = env.document;
  const win = /** @type {Window & typeof globalThis} */ (env.window);
  /** @typedef {{asker: Asker, part: SelectorPart|null, answers: boolean[][], due: Set<number>}} Member */
  /** @type {Set<Member>} the canvases whose selectors have a :has() */
  const members = new Set();
  /** @type {Set<Member>} */
  const queued = new Set();
  /** @type {Memo|null} what `read` asked in this stretch of script: the canvases that one change concerns share most of their elements (an element that leaves beside an ancestor: 22 answers each) */
  let reading = null;

  const flush = () => {
    const now = [...queued];
    queued.clear();
    /** @type {Memo} */
    const memo = new Map();
    /** @type {Map<SelectorPart, Map<Element, boolean[]>>} the same answers by selectors, element and argument: canvases with the same selectors share most elements, and `memo` is asked by text */
    const known = new Map();
    for (const m of now) {
      const { due, part, asker } = m;
      m.due = new Set();
      if (!part || !current(m)) continue;
      let turned = false;
      const args = [...due];
      let rows = known.get(part);
      if (!rows) known.set(part, (rows = new Map()));
      const of = rows;
      asker.elements().forEach((el, n) => {
        const row = m.answers[n] ?? (m.answers[n] = []);
        let told = of.get(el);
        if (!told) of.set(el, (told = []));
        for (const i of args) {
          const v = (told[i] ??= answer(memo, part, el, i));
          if (v !== (row[i] ?? false)) { row[i] = v; turned = true; }
        }
      });
      if (turned) asker.turned();
    }
  };

  /** @param {Member} m @param {Iterable<number>} args */
  const ask = (m, args) => {
    for (const i of args) m.due.add(i);
    if (!m.due.size || queued.has(m)) return;
    if (!queued.size) queueMicrotask(flush);
    queued.add(m);
  };

  /** @param {Member} m @returns {boolean} class names compare without case in a quirks document: `touches` cannot tell */
  const blind = (m) => doc.compatMode === 'BackCompat' || !m.asker.plain();

  /** @param {Node} n @returns {boolean} an author element (not one of the polyfill's) */
  const authored = (n) => n.nodeType === 1 && !env.isManagedLayerNode(/** @type {Element} */ (n));
  /** @param {MutationRecord} m @returns {boolean} */
  const counts = (m) => (m.type === 'childList' ? [...Array.from(m.addedNodes), ...Array.from(m.removedNodes)].some(authored)
    : m.attributeName !== 'style' && authored(m.target) && !ownAttributeWrite(m) && !unchangedAttribute(m));

  /** @param {Member} m */
  const leave = (m) => { if (members.delete(m) && !members.size) mo.disconnect(); };

  /** Every answer of `m` read now, with the selectors of now. @param {Member} m */
  const read = (m) => {
    const { asker } = m;
    const part = (m.part = asker.tests());
    m.due.clear();
    m.answers = [];
    if (!part?.has.length) { leave(m); return; }
    if (!members.size) mo.observe(doc, { attributes: true, attributeOldValue: true, childList: true, subtree: true });
    members.add(m);
    if (!reading) { reading = new Map(); queueMicrotask(() => { reading = null; }); }
    const memo = reading;
    m.answers = asker.elements().map((el) => part.has.map((_, i) => answer(memo, part, el, i)));
  };

  /**
   * false: `m` has nothing to ask, or its answers are of other selectors (a sheet is read again 50 ms after its last change) or missed a change while the canvas was
   * suspended: all are read here.
   * @param {Member} m @returns {boolean}
   */
  const current = (m) => {
    if (!members.has(m)) return false;
    if (m.asker.record.state !== 'active') { m.part = null; return false; }
    if (m.asker.tests() === m.part) return true;
    const before = JSON.stringify(m.answers);
    read(m);
    if (JSON.stringify(m.answers) !== before) m.asker.turned();
    return false;
  };

  const mo = new win.MutationObserver((records) => {
    const changes = records.filter(counts);
    if (!changes.length) return;
    reading = null; // read before these changes, if at all: they are asked again below
    /** @type {Map<SelectorPart, Map<Node, Set<number>>>} what each set of selectors must ask again, by the node that changed */
    const byPart = new Map();
    for (const m of members) {
      if (!current(m)) continue;
      const part = m.part;
      if (!part) continue;
      let hits = byPart.get(part);
      if (!hits) {
        byPart.set(part, (hits = new Map()));
        for (const c of changes) {
          const at = hits.get(c.target) ?? new Set();
          hits.set(c.target, at);
          if (at.size < part.has.length) for (const i of c.type === 'childList' ? part.has.keys() : turnedBy(part, c)) at.add(i);
        }
      }
      // a change inside the drawables of a canvas repaints it by itself
      const own = m.asker.record.layer?.element;
      const all = blind(m);
      for (const [target, args] of hits) {
        if (m.due.size === part.has.length) break;
        if (!own?.contains(target)) ask(m, all ? part.has.keys() : args);
      }
    }
  });

  return (asker) => {
    /** @type {Member} */
    const m = { asker, part: null, answers: [], due: new Set() };
    return {
      reset() { read(m); },
      event() { reading = null; if (current(m) && m.part) ask(m, blind(m) ? m.part.has.keys() : readsOf(m.part).state); },
      leave: () => leave(m),
    };
  };
}
