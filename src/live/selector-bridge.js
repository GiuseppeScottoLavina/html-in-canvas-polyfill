/**
 * Selector bridge: document-level query wrappers + mirrored stylesheet. The pure rewriter lives in util/selector-rewrite.js (shared with the snapshot clone) and is re-exported here.
 * Module: live (src/live/*).
 */

import { BUS } from '../contracts/events.js';
import { isLayerElement, nativeDom } from './drawables.js';
import { currentEngine } from '../util/engine.js';
import { isOwnedSheet, markOwnedSheet } from './geometry-sheet.js';
import { ATTR_NAME, compoundSpec, hasScope, padReplacement, replaceScope, rewriteSelectorForCanvas, scopeOf } from '../util/selector-rewrite.js';

/** @typedef {import('../contracts/types.js').CanvasRecord} CanvasRecord */
/** @typedef {import('../contracts/types.js').HicEnv} HicEnv */
/** @typedef {import('../contracts/types.js').PatchLedger} PatchLedger */

export { compoundSpec, padReplacement, rewriteSelectorForCanvas };

/** @param {number} id @returns {string} */
const layerSelector = (id) => `hic-layer[data-hic-layer="${id}"]`;

// ---------------------------------------------------------------------------------------------- structural twins
/** Every sibling that is not a live layer: `:where` keeps the specificity of the structural pseudo-class unchanged. */
const NOT_LAYER = ':not(:where(hic-layer))';
const STRUCTURAL = /:(last-child|only-child|nth-last-child)\b/;

/** @param {string} selector @returns {string[]} the members of a selector list (top-level commas only) */
function splitList(selector) {
  /** @type {string[]} */
  const parts = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = ''; } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (ch === ',' && depth === 0) { parts.push(selector.slice(start, i)); start = i + 1; }
  }
  parts.push(selector.slice(start));
  return parts.map((p) => p.trim());
}

/**
 * PURE. For every member of a selector list that counts siblings from the END (`:last-child`, `:only-child`, `:nth-last-child(an+b)`): the member made blind to the live layer, which follows its canvas
 * as an extra sibling (the original no longer matches the canvas, the twin does), and `relaxed`, the member with those pseudo-classes replaced by `:is(*)`: it matches wherever the twin could.
 * @param {string} selectorList
 * @returns {Array<{twin: string, relaxed: string}>}
 */
export function structuralTwins(selectorList) {
  if (!STRUCTURAL.test(selectorList)) return [];
  return splitList(selectorList).filter((s) => STRUCTURAL.test(s)).map((s) => ({
    twin: s
      .replace(/:last-child\b/g, `:nth-last-child(1 of ${NOT_LAYER})`)
      .replace(/:only-child\b/g, `:not(:nth-child(n+2 of ${NOT_LAYER}), :nth-last-child(n+2 of ${NOT_LAYER}))`)
      .replace(/:nth-last-child\(\s*([^()]*?)\s*\)/g, (all, arg) => (/\bof\b/.test(arg) ? all : `:nth-last-child(${arg} of ${NOT_LAYER})`)),
    relaxed: s.replace(/:(?:last-child|only-child)\b/g, ':is(*)').replace(/:nth-last-child\(\s*[^()]*?\s*\)/g, ':is(*)'),
  }));
}

// ---------------------------------------------------------------------------------------------- mirrored stylesheet
/** @param {CSSRule} rule @returns {rule is CSSStyleRule} */
const isStyleRule = (rule) => 'selectorText' in rule && 'style' in rule;

/** @typedef {(el: Element, selector: string) => boolean} Matcher  Element.prototype.matches as it was before the bridge wrapped it */

/**
 * The rule re-aimed at the canvas through its structural twins. A twin is kept when its relaxed form selects the canvas (whether the canvas is the last child NOW is the browser's business, so the sheet needs no rebuild when siblings change).
 * @param {CSSStyleRule} rule @param {Element} canvas @param {Matcher} matches @returns {string|null}
 */
function twinRule(rule, canvas, matches) {
  if (!rule.style.length) return null;
  const twins = structuralTwins(rule.selectorText).filter(({ relaxed }) => {
    try { return matches(canvas, relaxed); } catch { return false; }
  });
  return twins.length ? `${twins.map((t) => t.twin).join(', ')}{${rule.style.cssText}}` : null;
}

/** @param {CSSRuleList} rules @param {Element} canvas @param {string} replacement @param {string[]} out @param {Matcher} platform @param {string} [scope]  what `:scope` stands for in these rules */
function mirrorRules(rules, canvas, replacement, out, platform, scope = ':root') {
  /** @type {Matcher} */
  const matches = (el, selector) => platform(el, replaceScope(selector, scope));
  for (const rule of rules) {
    if (isStyleRule(rule)) {
      const rewritten = rewriteSelectorForCanvas(rule.selectorText, canvas, replacement, matches);
      if (rewritten && rule.style.length) out.push(`${rewritten}{${rule.style.cssText}}`);
      const twin = twinRule(rule, canvas, matches);
      if (twin) out.push(twin);
    } else if ('styleSheet' in rule && rule.styleSheet) {
      mirrorSheet(/** @type {CSSStyleSheet} */ (rule.styleSheet), canvas, replacement, out, platform);
    } else if ('cssRules' in rule && rule.cssRules) {
      const inner = /** @type {string[]} */ ([]);
      const within = 'start' in rule ? scopeOf(/** @type {string|null} */ (rule.start), scope) : scope; // a CSSScopeRule
      mirrorRules(/** @type {CSSRuleList} */ (rule.cssRules), canvas, replacement, inner, platform, within);
      if (inner.length) out.push(`${rule.cssText.slice(0, rule.cssText.indexOf('{'))}{${inner.join('\n')}}`);
    }
  }
}

/** @param {CSSStyleSheet} sheet @param {Element} canvas @param {string} replacement @param {string[]} out @param {Matcher} matches */
function mirrorSheet(sheet, canvas, replacement, out, matches) {
  if (sheet.disabled || isOwnedSheet(sheet)) return;
  /** @type {CSSRuleList} */
  let rules;
  try { rules = sheet.cssRules; } catch { return; /* cross-origin sheet */ }
  const inner = /** @type {string[]} */ ([]);
  mirrorRules(rules, canvas, replacement, inner, matches);
  const media = sheet.media?.mediaText;
  if (inner.length) out.push(media ? `@media ${media}{${inner.join('\n')}}` : inner.join('\n'));
}

/**
 * Mirror every style rule whose selector has a canvas-matching compound with `[data-hic-layer="id"]` substituted (cached per stylesheet epoch by the caller).
 * @param {CSSStyleSheet[]} sheets
 * @param {Element} canvas
 * @param {string} replacement
 * @param {Matcher} [matches]  the platform `matches` (the default is the current one: the bridge passes the one from before it wrapped it)
 * @returns {string}
 */
export function buildMirroredCss(sheets, canvas, replacement, matches = (el, selector) => el.matches(selector)) {
  /** @type {string[]} */
  const out = [];
  for (const sheet of sheets) mirrorSheet(sheet, canvas, replacement, out, matches);
  return out.join('\n');
}

// ---------------------------------------------------------------------------------------------- installed bridge
const QUERY_GATE = /[\s>]/;
/** `:scope .x`, `:scope > input[type=radio]`: one compound below the node that is asked. The :has() watch asks thousands of these (schedule/observers/has-watch.js). */
const ONE_STEP = /^\s*:scope(?:\s*>\s*|\s+)[^\s>+~|,()"'\\]+$/i;
const OWN_ATTRS = new Set(['data-hic-canvas', 'aria-owns']);
/**
 * Attributes an app writes on a canvas all the time (a resize, an animation of its box) and that almost no selector reads: they rebuild the mirrored sheet only where an author's compound names them.
 * A rebuild reads every rule of the page: 45 ms for 2,900 rules in Safari on an iPad Pro.
 */
const QUIET_ATTRS = new Set(['style', 'width', 'height', 'framecap', 'livefirst']);

/** @param {Node} a @param {Node} b @returns {number} document order comparator */
const byDocumentOrder = (a, b) => (a === b ? 0 : (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));

/** @template T @param {T[]} items @returns {T[] & {item: (i: number) => T|null}} */
const withItem = (items) => Object.assign(items, { item(/** @type {number} */ i) { return items[i] ?? null; } });

/**
 * Wrap Document/Element querySelector[All], matches, closest when options.selectorBridge is queries|both; keep the css mirror adopted sheet in sync when css|both. Returns the remover (uses the ledger of api/patch.js).
 * Results of rewritten selectors are unioned with the native ones; a union of several results is an Array with item() (not a live or native NodeList).
 * @param {HicEnv} env
 * @param {PatchLedger} ledger
 * @returns {() => void}
 */
export function installSelectorBridge(env, ledger) {
  const mode = env.options.selectorBridge;
  if (mode === 'off') return () => {};
  let live = true;
  let bypass = false;
  let epoch = 0;
  /** @type {Map<string, string[]>} */
  const cache = new Map();
  // asked by every wrapped query, the :has() watch included (dozens in a frame that mounts a canvas): not sorted
  const mounted = () => env.registry.all(false).filter((r) => r.layer?.isMounted());
  const platformMatches = /** @type {Function} */ (/** @type {any} */ (env.window).Element.prototype.matches);
  const mirror = mode === 'css' || mode === 'both' ? createMirror(env, mounted, (el, selector) => Reflect.apply(platformMatches, el, [selector])) : null;
  const watcher = watchCanvases(env, mounted, (names, canvases) => {
    epoch++;
    cache.clear();
    if (!names || names.some((name) => !QUIET_ATTRS.has(name) || mirror?.reads(name))) mirror?.schedule(canvases ?? []);
  }, (record) => mirror?.forget(record));

  /**
   * Rewritten selectors, one per canvas where the rewrite changed something. A selector with `:scope` means something else for every node it is asked from: never kept.
   * @param {string} selector @param {Node} from  the node the query is called on
   */
  function rewrites(selector, from) {
    if (bypass || !live || !QUERY_GATE.test(selector)) return [];
    // the only compound that could be a canvas is `from` itself
    if (ONE_STEP.test(selector) && !(from.nodeType === 1 && (/** @type {Element} */ (from).localName === 'canvas' || isLayerElement(/** @type {Element} */ (from))))) return [];
    const records = mounted();
    if (!records.length) return [];
    const scoped = hasScope(selector);
    const key = `${epoch}|${records.map((r) => r.id).join(',')}|${selector}`;
    const hit = scoped ? undefined : cache.get(key);
    if (hit) return hit;
    // a query on a canvas runs on its layer (tree-facade.js)
    const scope = scoped ? records.find((r) => r.layer?.element === from)?.canvas ?? from : from;
    bypass = true;
    /** @type {string[]} */
    const out = [];
    try {
      for (const r of records) {
        const rewritten = rewriteSelectorForCanvas(selector, r.canvas, layerSelector(r.id), scoped && scope !== r.canvas ? (el, compound) => matchesWithin(el, compound, scope) : undefined);
        if (rewritten) out.push(rewritten);
      }
    } finally { bypass = false; }
    if (scoped) return out;
    if (cache.size > 400) cache.clear();
    cache.set(key, out);
    return out;
  }

  if (mode === 'queries' || mode === 'both') installQueries(env.window, ledger, rewrites, () => live && !bypass, mounted);
  return () => {
    live = false;
    watcher();
    mirror?.dispose();
  };
}

/**
 * Whether `canvas` matches a compound whose `:scope` is another node. Only a combinator inside the compound (`:is(:scope > .a)`) can make it depend on where that node is, and
 * the browser answers that as a query from the node; everywhere else `:scope` is an element that the canvas is not.
 * @param {Element} canvas @param {string} compound @param {Node} scope @returns {boolean}
 */
function matchesWithin(canvas, compound, scope) {
  if (hasScope(compound) && /[\s>+~]/.test(compound) && scope.contains(canvas)) return [.../** @type {ParentNode} */ (/** @type {unknown} */ (scope)).querySelectorAll(compound)].includes(canvas);
  return canvas.matches(replaceScope(compound, ':not(*)'));
}

/**
 * @param {Window} win
 * @param {PatchLedger} ledger
 * @param {(selector: string, from: Node) => string[]} rewrites
 * @param {() => boolean} on
 * @param {() => CanvasRecord[]} records
 */
function installQueries(win, ledger, rewrites, on, records) {
  const w = /** @type {any} */ (win);
  for (const proto of [w.Document.prototype, w.DocumentFragment.prototype, w.Element.prototype]) {
    ledger.wrap(proto, 'querySelectorAll', (original) => /** @this {ParentNode} */ function querySelectorAll(/** @type {string} */ selector) {
      const base = original.call(this, selector);
      if (!on()) return base;
      const extra = rewrites(String(selector), this);
      if (!extra.length) return base;
      /** @type {Set<Element>} */
      const found = new Set(base);
      for (const rewritten of extra) for (const el of original.call(this, rewritten)) found.add(el);
      return found.size === base.length ? base : withItem([...found].sort(byDocumentOrder));
    });
    ledger.wrap(proto, 'querySelector', (original) => /** @this {ParentNode} */ function querySelector(/** @type {string} */ selector) {
      const base = original.call(this, selector);
      if (!on()) return base;
      let best = base;
      for (const rewritten of rewrites(String(selector), this)) {
        const candidate = original.call(this, rewritten);
        if (candidate && (!best || byDocumentOrder(candidate, best) < 0)) best = candidate;
      }
      return best;
    });
  }
  ledger.wrap(w.Element.prototype, 'matches', (original) => /** @this {Element} */ function matches(/** @type {string} */ selector) {
    if (original.call(this, selector)) return true;
    return on() && rewrites(String(selector), this).some((rewritten) => original.call(this, rewritten));
  });
  ledger.wrap(w.Element.prototype, 'closest', (original) => /** @this {Element} */ function closest(/** @type {string} */ selector) {
    const base = original.call(this, selector);
    return on() ? closestThroughLayer(this, String(selector), base, original, rewrites, records()) : base;
  });
}

/** @param {Element} el @param {CanvasRecord[]} records @returns {CanvasRecord|null} record of the nearest managed layer above el */
function recordAbove(el, records) {
  const parentOf = nativeDom().parentNode;
  for (let cur = parentOf.call(el); cur && cur.nodeType === 1; cur = parentOf.call(cur)) {
    if (isLayerElement(/** @type {Element} */ (cur))) return records.find((r) => r.layer?.element === cur) ?? null;
  }
  return null;
}

/**
 * closest() for an element inside a layer: the canvas takes the layer's place in the ancestor chain, and rewritten selectors reach canvas-as-ancestor patterns.
 * @param {Element} el
 * @param {string} selector
 * @param {Element|null} base  native result
 * @param {Function} original  the native closest
 * @param {(selector: string, from: Node) => string[]} rewrites
 * @param {CanvasRecord[]} records
 * @returns {Element|null}
 */
function closestThroughLayer(el, selector, base, original, rewrites, records) {
  const record = recordAbove(el, records);
  if (!record) return base;
  const layer = /** @type {Element} */ (record.layer?.element);
  const candidates = [layer.contains(base) && base !== layer ? base : /** @type {Element|null} */ (original.call(record.canvas, replaceScope(selector, ':not(*)')))];
  if (base && base !== layer && hasScope(selector)) candidates.push(base); // above the canvas, found with `el` as its `:scope`
  for (const rewritten of rewrites(selector, el)) candidates.push(original.call(el, rewritten));
  /** @type {Element|null} */
  let best = null;
  for (const c of candidates) if (c && (!best || best.contains(c))) best = c;
  return best;
}

/**
 * Observe the attributes of every mounted canvas (class, id, lang, dir, data-*: they decide which compounds match the canvas) and report a change.
 * @param {HicEnv} env
 * @param {() => CanvasRecord[]} mounted
 * @param {(names?: string[], canvases?: Element[]) => void} changed  with the names of the attributes written and their canvases, without them when the set of canvases changed
 * @param {(record: CanvasRecord) => void} gone  a canvas was unmounted
 * @returns {() => void}
 */
function watchCanvases(env, mounted, changed, gone) {
  const observer = new MutationObserver((records) => {
    const names = records.map((r) => /** @type {string} */ (r.attributeName)).filter((name) => !OWN_ATTRS.has(name));
    if (names.length) changed(names, records.map((r) => /** @type {Element} */ (r.target)));
  });
  const refresh = () => {
    observer.disconnect();
    for (const r of mounted()) observer.observe(r.canvas, { attributes: true });
    changed();
  };
  const offs = [env.bus.on(BUS.CANVAS_MOUNTED, refresh), env.bus.on(BUS.CANVAS_UNMOUNTING, (/** @type {{record: CanvasRecord}} */ e) => queueMicrotask(() => { gone(e.record); refresh(); }))];
  refresh();
  return () => { observer.disconnect(); for (const off of offs) off(); };
}

/** WebKit: how much longer than the rules of the canvases of a scope those of the ones that are gone may grow before all are written again. */
const MAX_GONE_TEXT = 65_536;

/** @param {Array<[number, string]>} parts @returns {string} */
const textOf = (parts) => parts.map(([, css]) => css).join('\n');

/** @param {Array<[number, string]>} parts @returns {number} */
const sizeOf = (parts) => parts.reduce((n, [, css]) => n + css.length, 0);

/** @param {CSSStyleSheet} sheet @returns {number} its rules, -1 when they cannot be read (cross-origin without CORS) */
function ruleCount(sheet) {
  try { return sheet.cssRules.length; } catch { return -1; }
}

/**
 * Keep an adopted, polyfill-owned sheet per tree scope in sync with the mirrored rules of the canvases of that scope.
 * @param {HicEnv} env
 * @param {() => CanvasRecord[]} mounted
 * @param {Matcher} matches
 * @returns {{schedule: (canvases?: Element[]) => void, forget: (record: CanvasRecord) => void, reads: (attribute: string) => boolean, dispose: () => void}}  `reads`: whether a compound that the last build tested on a canvas names the attribute
 */
function createMirror(env, mounted, matches) {
  /** @type {Map<Document|ShadowRoot, CSSStyleSheet[]>} one per tree scope; WebKit: more for the canvases that came after the last whole write, until the next one */
  const sheets = new Map();
  /** @type {Map<Document|ShadowRoot, Array<[number, string]>>} what the sheets of each scope hold, by canvas: writing the same text again restyles the page for nothing */
  const written = new Map();
  /**
   * The rules made for each canvas, with the attribute names in the compounds tested on it and the sheets they were made from: a canvas that comes, goes or changes a class
   * costs its own rules, not those of every other canvas of the page (2-5 ms per build in Safari on an iPad Pro, 45 ms for 2,900 rules).
   * @type {Map<CanvasRecord, {css: string, attributes: Set<string>, sheets: CSSStyleSheet[], sizes: string}>}
   */
  const made = new Map();
  let queued = false;
  let live = true;

  /** One build of one canvas: every compound is tested once, whatever the number of rules that name it (a selector the browser refuses matches nothing). @param {Set<string>} attributes @returns {Matcher} */
  function tester(attributes) {
    /** @type {Map<string, boolean>} */
    const known = new Map();
    return (el, selector) => {
      let hit = known.get(selector);
      if (hit === undefined) {
        if (selector.includes('[')) for (const [, name] of selector.matchAll(ATTR_NAME)) attributes.add(name.toLowerCase());
        try { hit = matches(el, selector); } catch { hit = false; }
        known.set(selector, hit);
      }
      return hit;
    };
  }

  /** @param {Element[]} [canvases]  the canvases whose rules are made again, next to those never made; absent: all */
  function schedule(canvases) {
    for (const record of [...made.keys()]) if (!canvases || canvases.includes(record.canvas)) made.delete(record);
    if (queued || !live) return;
    queued = true;
    queueMicrotask(() => { queued = false; if (live) rebuild(); });
  }

  /** @param {Document|ShadowRoot} root @returns {CSSStyleSheet[]} author sheets of the scope */
  function authorSheets(root) {
    return [...root.styleSheets, ...root.adoptedStyleSheets].filter((s) => !isOwnedSheet(s));
  }

  /** @param {CanvasRecord} record @param {CSSStyleSheet[]} from @param {string} sizes  the number of rules of each: rules inserted by script raise no event @returns {string} */
  function rulesOf(record, from, sizes) {
    const known = made.get(record);
    if (known && known.sizes === sizes && known.sheets.length === from.length && from.every((s, i) => s === known.sheets[i])) return known.css;
    /** @type {Set<string>} */
    const attributes = new Set();
    const css = buildMirroredCss(from, record.canvas, layerSelector(record.id), tester(attributes));
    made.set(record, { css, attributes, sheets: from, sizes });
    return css;
  }

  /** Take `gone` out of the scope. @param {Document|ShadowRoot} root @param {CSSStyleSheet[]} gone */
  function drop(root, gone) {
    if (gone.length) root.adoptedStyleSheets = root.adoptedStyleSheets.filter((s) => !gone.includes(s));
  }

  function rebuild() {
    const records = mounted();
    for (const root of new Set([...sheets.keys(), ...records.map((r) => r.root)])) {
      const mine = records.filter((r) => r.root === root);
      const from = mine.length ? authorSheets(root) : [];
      const sizes = from.map(ruleCount).join();
      // a shadow root without canvases is let go; the document keeps what it holds, as it does when one of its canvases goes
      if (!mine.length && root !== env.document) { dropSheets(root); continue; }
      const parts = /** @type {Array<[number, string]>} */ (mine.map((r) => [r.id, rulesOf(r, from, sizes)])).filter(([, css]) => css);
      // the page assigned a list of its own, without them
      if (sheets.get(root)?.some((s) => !root.adoptedStyleSheets.includes(s))) dropSheets(root);
      const list = sheets.get(root) ?? [], was = written.get(root) ?? [];
      const here = new Set(mine.map((r) => r.id)), kept = was.filter(([id]) => here.has(id));
      const same = kept.every(([id, css], i) => parts[i]?.[0] === id && parts[i][1] === css);
      const added = parts.slice(kept.length);
      // The rules of a canvas that is gone match nothing: they stay until the next whole write, which restyles the page (45 ms in Safari on an iPad Pro), rather than cause one.
      if (same && !added.length) continue;
      if (!list.length || (same && currentEngine().engine === 'webkit' && sizeOf(was) - sizeOf(kept) <= sizeOf(parts) + MAX_GONE_TEXT)) {
        // canvases that come add their rules in a sheet of their own: WebKit restyles the whole document for a sheet written again, not for one pushed at the end
        const sheet = markOwnedSheet(new (/** @type {any} */ (env.window)).CSSStyleSheet());
        sheet.replaceSync(textOf(added));
        list.push(sheet);
        sheets.set(root, list);
        root.adoptedStyleSheets.push(sheet);
        written.set(root, [...was, ...added]);
      } else {
        drop(root, list.splice(1));
        list[0].replaceSync(textOf(parts));
        written.set(root, parts);
      }
    }
  }

  /** @param {Document|ShadowRoot} root */
  function dropSheets(root) {
    drop(root, sheets.get(root) ?? []);
    sheets.delete(root);
    written.delete(root);
  }

  const offs = [
    env.bus.on(BUS.DAMAGE, (d) => { if (d?.cause === 'stylesheet') schedule(); }),
    env.bus.on(BUS.ROOT_ADDED, () => schedule()),
  ];
  return {
    schedule,
    forget: (record) => { made.delete(record); },
    reads: (attribute) => [...made.values()].some((m) => m.attributes.has(attribute)),
    dispose() {
      live = false;
      for (const off of offs) off();
      for (const root of [...sheets.keys()]) dropSheets(root);
    },
  };
}
