/**
 * Collects and flattens the page CSS for a clone (cached by CssBundle.key, one bundle per canvas record, dropped when the record is detached or disposed).
 * Module: snapshot-capture (src/snapshot/capture/*).
 */

import { BUS, MARK } from '../../contracts/events.js';
import { inlineCssUrls, resolveResource } from './inline-resources.js';
import { engineSkins } from './engine-skins.js';
import { currentEngine } from '../../util/engine.js';
import { writtenAs } from '../../util/written-rules.js';
import { isOwnedSheet, markOwnedSheet, scratchSheet } from '../../util/owned-sheets.js';
import {
  carryLost, detectPseudos, dropUnclonableSelectors, pointerScope, selectorTokens, parseRules, rewriteLinkPseudos, rewriteNumberType, rewriteCanvasSelectors, rewriteHasPseudos, rewriteHostSelectors, rewriteInteractionPseudos, rewriteRootSelectors, rewriteViewportUnits, serializeRules,
} from './css-rewrite.js';

/** @typedef {import('../../contracts/types.js').CanvasRecord} CanvasRecord */
/** @typedef {import('../../contracts/types.js').CssBundle} CssBundle */
/** @typedef {import('../../contracts/types.js').HicEnv} HicEnv */
/** @typedef {import('../../contracts/types.js').ResourceCache} ResourceCache */
/** @typedef {import('./css-rewrite.js').RuleNode} RuleNode */
/**
 * One window size and what the pictures made for it took from it: the viewport units they had, and the answers of the media queries of the page. `next` and `changed`:
 * the last window it was compared with, and the outcome (the same for every canvas).
 * @typedef {import('./css-rewrite.js').ViewportBoxes & {units: Set<string>, media: Map<string, boolean>, next?: WindowState, changed?: boolean}} WindowState
 */
/** @typedef {import('../../contracts/types.js').LostRule} LostRule */

/**
 * @typedef {Object} CssCollector
 * @property {(record: CanvasRecord, resources: ResourceCache) => CssBundle} bundle
 * @property {() => void} invalidate  stylesheet epoch changed
 * @property {() => WindowState} viewport  what the viewport units measure now: the same object until the window changes
 * @property {(was: WindowState) => boolean} outgrown  the window is another one than `was`, and something made for that one has another value now
 * @property {() => number} size  bundles held (at most one per canvas record not detached or disposed; tests)
 */

/**
 * Rules every clone gets first: bars are painted by the polyfill, animations are frozen by value, ancestors' own pseudo-elements and the UA focus ring. The rules for the
 * controls the engines bundle paints on Gecko / WebKit (EngineSkins.css) follow them when that bundle is registered.
 */
const BASE_CSS = [
  '*{scrollbar-width:none!important;animation:none!important;transition:none!important}',
  '*::-webkit-scrollbar{display:none!important}',
  // the UA's own look: in the first layer of the sheet, so any author rule wins, one of no specificity (`:where(nav a)`) or in a layer too.
  // The link's: the inert clone document does not apply it (no URL, so no :any-link)
  '@layer{:where(.hic-focus-visible){outline:-webkit-focus-ring-color auto 1px}a[href]{color:-webkit-link;text-decoration:underline}}',
  // pruned sibling stand-ins (clone.js spacerFor): their box is fixed, only the width/height differ per element; the tripled attribute outranks author rules. No style
  // containment: a list item's stand-in still counts in the list numbering (a contained counter-increment numbered the items after it, and a reversed list, differently)
  '[data-hic-sp][data-hic-sp][data-hic-sp]{box-sizing:border-box!important;min-width:0!important;min-height:0!important;max-width:none!important;max-height:none!important;flex:none!important;overflow:hidden!important;contain:size layout paint!important;visibility:hidden!important}',
  '[data-hic-shell]::before,[data-hic-shell]::after{content:none!important;display:none!important}',
].join('\n');

/** @returns {string} the engines bundle's rules for the controls it paints ('' without it: on Chromium nothing carries those attributes) */
const engineCss = () => (engineSkins()?.css ? '\n' + engineSkins()?.css : '');

/** @param {string} dataUrl @returns {string} text of a text/css data: URL */
function textOfDataUrl(dataUrl) {
  const comma = dataUrl.indexOf(',');
  const head = dataUrl.slice(0, comma);
  const body = dataUrl.slice(comma + 1);
  if (!head.includes(';base64')) return decodeURIComponent(body);
  const bin = atob(body);
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

/**
 * Evaluate `@media` blocks nested inside style rules (CSS nesting): the SVG image has its own viewport, so they cannot stay.
 * @param {string} css
 * @param {(query: string) => boolean} matches
 * @returns {string}
 */
function flattenNestedMedia(css, matches) {
  /** @param {RuleNode[]} nodes @returns {RuleNode[]} */
  const walk = (nodes) => {
    /** @type {RuleNode[]} */
    const out = [];
    for (const n of nodes) {
      if (n.k === 'group' && /^\s*@media/i.test(n.pre)) {
        if (matches(n.pre.replace(/^\s*@media/i, '').trim())) out.push(...walk(n.kids ?? []));
      } else if (n.k === 'group') out.push({ ...n, kids: walk(n.kids ?? []) });
      else if (n.k === 'style' && n.body.includes('@media')) out.push({ ...n, body: flattenNestedMedia(n.body, matches) });
      else out.push(n);
    }
    return out;
  };
  return serializeRules(walk(parseRules(css)));
}

/**
 * A declaration the CSSOM serialises with an empty value. A shorthand whose value has a `var()` sets its longhands to a pending substitution, and when a later
 * declaration of the same rule sets one of those longhands (`border: solid var(--c); border-width: 0 1.5px`) the shorthand cannot be serialised: the other
 * longhands serialise as empty (CSSOM, "serialize a CSS declaration block"; Chrome 157, the same in `styleMap`), and the rule copied from `cssText` loses the
 * whole shorthand (no style and no colour, so no border). Such a rule is copied as written in the sheet's own text instead (sourceRules).
 */
const LOSSY = /:\s*;/;

/**
 * The style rules of a sheet's own text that have a `var()`, as written, keyed by the `cssText` the browser makes of each: a rule of the CSSOM whose `cssText`
 * has that key was written that way (a rule changed through the CSSOM since has another, and keeps its own). Rules that differ only in what the CSSOM leaves out
 * (`.a{border:solid var(--x);border-width:1px}`, again in an `@media` with `var(--y)`) share a key: all of them, in the order of the text (alike).
 * @param {string} text  @returns {Map<string, string[]>}  cssText -> the declarations as written
 */
function sourceRules(text) {
  /** @type {Map<string, string[]>} */
  const map = new Map();
  // polyfill-owned: its replaceSync is not a change of the page's CSS (util/owned-sheets.js)
  const scratch = scratchSheet();
  if (!scratch) return map;
  /** @param {RuleNode[]} nodes */
  const visit = (nodes) => {
    for (const n of nodes) {
      if (n.k === 'group') visit(n.kids ?? []);
      else if (n.k === 'style' && n.body.includes('var(')) {
        try {
          scratch.replaceSync(`${n.pre}{${n.body}}`);
          const r = scratch.cssRules[0];
          if (r instanceof CSSStyleRule) map.set(r.cssText, [...map.get(r.cssText) ?? [], n.body]);
        } catch { /* not a rule this browser parses */ }
      }
    }
  };
  visit(parseRules(text));
  return map;
}

/**
 * The rules below `made` that have this `cssText`, in order, without those that a script wrote on their own (they have their own text).
 * @param {CSSStyleSheet|CSSRule} made @param {string} css @returns {CSSRule[]}
 */
function alike(made, css) {
  if (made instanceof CSSStyleRule) return made.cssText === css ? [made] : [];
  return Array.from(/** @type {CSSStyleSheet} */ (made).cssRules ?? []).flatMap((r) => (writtenAs(r) ? [] : alike(r, css)));
}

/** @param {LostRule[]} lost @returns {LostRule[]} one per set of declarations: a page of generated classes has hundreds of rules, and every cloned element is asked */
function joinLost(lost) {
  /** @type {Map<string, LostRule>} */
  const by = new Map();
  for (const l of lost) {
    const key = l.pseudo + l.props;
    const at = by.get(key);
    by.set(key, at ? { ...at, on: `${at.on},${l.on}` } : l);
  }
  return [...by.values()];
}

/** @param {CssBundle['pseudo']} pseudo @param {string} css @returns {CssBundle['pseudo']} with the neutral :hover selectors (computed once per bundle, i.e. per stylesheet change) */
const withScopes = (pseudo, css) => {
  const scope = (/** @type {'hover'|'active'} */ state) => (pseudo[state] ? pointerScope(css, state)?.map((e) => ({ ...e, ...selectorTokens(e.sel) })) ?? null : []);
  return { ...pseudo, hoverScope: scope('hover'), activeScope: scope('active') };
};

/**
 * Asked of the browser, not taken from innerHeight: on a phone `vh` does not follow the address bar (Chrome for Android 157: 100vh is 850 px while innerHeight and 100dvh
 * are 770). An element that is not rendered has computed lengths too, so this lays nothing out.
 * @param {Document} doc @returns {WindowState}
 */
function viewportOf(doc) {
  const probe = doc.createElement('hic-units');
  probe.setAttribute(MARK.NODE_ATTR, '');
  probe.style.cssText = 'display:none!important;width:100vw!important;height:100vh!important;min-height:100svh!important;max-height:100dvh!important';
  doc.documentElement.appendChild(probe);
  const cs = /** @type {Window} */ (doc.defaultView).getComputedStyle(probe);
  const [width, height, small, dynamic] = [cs.width, cs.height, cs.minHeight, cs.maxHeight].map(parseFloat);
  probe.remove();
  return { width, height, s: { width, height: small }, d: { width, height: dynamic }, units: new Set(), media: new Map() };
}

/**
 * Walk document.styleSheets + adoptedStyleSheets (imports followed), evaluate @media with matchMedia, rewrite via css-rewrite.js, inline url()s via the ResourceCache.
 * @param {HicEnv} env
 * @returns {CssCollector}
 */
export function createCssCollector(env) {
  const win = env.window;
  /** What the canvas-naming selectors were rewritten for: they match `canvas.matches(compound)`, so a class/id/attribute change of the canvas outdates the bundle. @param {HTMLCanvasElement} canvas */
  const canvasIdentity = (canvas) => `${canvas.id}.${canvas.getAttribute('class') ?? ''}.${canvas.getAttribute('lang') ?? ''}.${canvas.getAttribute('dir') ?? ''}`;
  const doc = env.document;
  /** The values of the attributes that selectors test on the canvas (its class, id, language and direction are in canvasIdentity). @param {Element} canvas @param {Set<string>} names */
  const testedValues = (canvas, names) => [...names].map((name) => `|${name}=${JSON.stringify(canvas.getAttribute(name))}`).join('');
  /** @type {Map<number, {key: string, names: Set<string>, bundle: CssBundle}>} one per record, with the attributes that selectors test on its canvas, dropped when it is detached or disposed (a bundle holds its inlined fonts and images) */
  const cache = new Map();
  /**
   * The rewrites that depend only on the collected text and the viewport, for the last text: a page that opens a dialog or a toast brings a new canvas, whose sheets are those of
   * the canvases it already has. The text itself is always collected again (a rule edited where no observer sees it counts).
   * @type {{text: string, boxes: WindowState, css: string, has: string[], hasOn: string[], pseudo: CssBundle['pseudo']}|null}
   */
  let prepared = null;
  let windowKey = '';
  let windows = 0;
  /** @type {WindowState} */
  let measured;
  const viewport = () => {
    const key = `${win.innerWidth}|${win.innerHeight}|${win.devicePixelRatio}`;
    if (key !== windowKey) { windowKey = key; windows++; measured = viewportOf(doc); }
    return measured;
  };
  /**
   * A width that changed counts always (the styles of a shadow tree are in a picture as computed values); a height that changes alone is mostly the address bar of a
   * phone, which moves only what has `dvh` or a height query. Reads no sheet: a page can have thousands of rules and dozens of canvases.
   * @param {WindowState} was @returns {boolean}
   */
  const outgrown = (was) => {
    const now = viewport();
    if (was === now) return false;
    if (was.next !== now) {
      was.next = now;
      was.changed = was.width !== now.width || [...was.units].some((u) => rewriteViewportUnits(u, was) !== rewriteViewportUnits(u, now)) || [...was.media].some(([q, yes]) => matches(q) !== yes);
    }
    return !!was.changed;
  };
  /** @param {string} text @returns {{css: string, has: string[], hasOn: string[], pseudo: CssBundle['pseudo']}} */
  const prepare = (text) => {
    const boxes = viewport();
    if (prepared?.text !== text || prepared.boxes !== boxes) {
      // :has() first: its arguments are kept as written, for the live elements the clone builder asks
      const marked = rewriteHasPseudos(text);
      const kept = currentEngine().engine === 'gecko' ? rewriteNumberType(marked.css) : marked.css;
      const css = dropUnclonableSelectors(rewriteLinkPseudos(rewriteInteractionPseudos(rewriteRootSelectors(rewriteViewportUnits(kept, boxes)))));
      prepared = { text, boxes, css, has: marked.has, hasOn: marked.hasOn, pseudo: withScopes(detectPseudos(text), text) };
    }
    return prepared;
  };
  env.bus.on(BUS.CANVAS_STATE, (/** @type {{record: CanvasRecord, state: string}} */ e) => {
    if (e.state === 'detached' || e.state === 'disposed') cache.delete(e.record.id);
    if (!cache.size) prepared = null;
  });
  /** @type {WeakSet<ResourceCache>} */
  const watched = new WeakSet();
  let epoch = 0;
  let ready = 0;
  const dark = win.matchMedia('(prefers-color-scheme: dark)');
  const reduced = win.matchMedia('(prefers-reduced-motion: reduce)');

  /** @param {string} q @returns {boolean} */
  const matches = (q) => {
    if (!q.trim()) return true;
    let yes = false;
    try { yes = win.matchMedia(q).matches; } catch { /* not a query */ }
    measured.media.set(q, yes);
    return yes;
  };

  /** @param {CSSStyleSheet} sheet @returns {boolean} the polyfill's own layer/geometry sheet */
  const isOwnSheet = (sheet) => {
    if (isOwnedSheet(sheet)) return true;
    const owner = /** @type {Element|null} */ (sheet.ownerNode);
    if (owner) return env.isManagedLayerNode(owner);
    try { return /hic-layer|\[data-hic/.test(sheet.cssRules[0]?.cssText ?? ''); } catch { return false; }
  };

  /** The polyfill adopts sheets for every canvas that comes: counted, each new canvas had the CSS of all the others collected again. @returns {number} */
  const authorAdopted = () => Array.from(doc.adoptedStyleSheets).filter((s) => !isOwnSheet(s)).length;

  /** sourceRules of the texts seen in the last bundle builds (a sheet's text is parsed again only when it changed) @type {Map<string, Map<string, string[]>>} */
  const sources = new Map();
  /** @param {string} text */
  const sourceRulesOf = (text) => {
    let map = sources.get(text);
    if (!map) {
      if (sources.size >= 32) sources.clear();
      sources.set(text, (map = sourceRules(text)));
    }
    return map;
  };

  /**
   * The text `sheet` was written with: a <style> element's own text, else the sheet's file (fetched through the resource cache: a sheet still loading is
   * `pending`, and its lossy rules are copied as the CSSOM gives them until it is ready); null for a sheet without a text (a constructed one).
   * @param {CSSStyleSheet} sheet @param {ResourceCache} resources @param {string[]} pending @returns {string|null}
   */
  const textWrittenOf = (sheet, resources, pending) => {
    const owner = /** @type {Element|null} */ (sheet.ownerNode);
    if (owner && owner.localName === 'style') return owner.textContent ?? '';
    if (!sheet.href) return null;
    const r = resolveResource(resources, sheet.href, 'css');
    if (r.state === 'pending') { pending.push(sheet.href); return null; }
    return r.state === 'ready' ? textOfDataUrl(r.url) : null;
  };

  /**
   * @typedef {{sheet: CSSStyleSheet|null, text: string|null, resources: ResourceCache|null, pending: string[], lost: LostRule[], map?: Map<string, string[]>|null}} Written
   *   where the lossy rules of the sheet being walked find their text: `text` when the caller has it, else read from `sheet` at the first lossy rule; `lost`: those without one
   */
  /** @param {CSSStyleRule} r @param {string} css  its cssText @param {Written} written @returns {string|undefined} the declarations as written, when they are known for sure */
  const bodyOf = (r, css, written) => {
    /** @type {CSSStyleSheet|CSSRule|null} what a script wrote: this rule, a rule around it, or the sheet */
    let made = r;
    while (made && !writtenAs(made)) made = /** @type {CSSRule} */ (made).parentRule ?? /** @type {CSSRule} */ (made).parentStyleSheet ?? null;
    const own = made && writtenAs(made);
    if (own) own.map ??= sourceRules(own.text);
    else if (written.map === undefined) {
      const text = written.text ?? (written.sheet && written.resources ? textWrittenOf(written.sheet, written.resources, written.pending) : null);
      written.map = text && text.includes('var(') ? sourceRulesOf(text) : null;
    }
    const bodies = (own ? own.map : written.map)?.get(css);
    if (!bodies || new Set(bodies).size === 1) return bodies?.[0];
    const rules = alike(made ?? /** @type {CSSStyleSheet} */ (r.parentStyleSheet), css);
    return rules.length === bodies.length ? bodies[rules.indexOf(r)] : undefined;
  };
  /** @param {CSSStyleRule} r @param {Written} written @returns {string} */
  const ruleText = (r, written) => {
    const css = r.cssText;
    if (!LOSSY.test(css)) return css;
    const body = bodyOf(r, css, written);
    if (body !== undefined) return `${r.selectorText}{${body}}`;
    // nested rules are left as the CSSOM gives them
    if (css.indexOf('{') !== css.lastIndexOf('{')) return css;
    const carried = carryLost(r.selectorText, css.slice(css.indexOf('{') + 1, css.lastIndexOf('}')));
    written.lost.push(...carried.lost);
    return carried.css;
  };

  /**
   * @param {CSSRuleList} rules
   * @param {string[]} out
   * @param {Written} written
   */
  const walk = (rules, out, written) => {
    for (const r of Array.from(rules)) {
      if (r instanceof CSSStyleRule) { const css = ruleText(r, written); out.push(css.includes('@media') ? flattenNestedMedia(css, matches) : css); } else if (r instanceof CSSMediaRule) { if (matches(r.media.mediaText)) walk(r.cssRules, out, written); } else if (r instanceof CSSSupportsRule) { if (CSS.supports(r.conditionText)) walk(r.cssRules, out, written); } else if (r instanceof CSSImportRule) {
        if (!r.styleSheet || !matches(r.media.mediaText) || (r.supportsText && !CSS.supports(r.supportsText))) continue;
        const inner = /** @type {string[]} */ ([]);
        try { walk(r.styleSheet.cssRules, inner, { ...written, sheet: r.styleSheet, text: null, map: undefined }); } catch { continue; }
        const layer = r.layerName;
        out.push(layer === null ? inner.join('\n') : `@layer${layer ? ' ' + layer : ''}{${inner.join('\n')}}`);
      } else if (r instanceof CSSPageRule || r instanceof CSSNamespaceRule) continue;
      else if (r instanceof CSSGroupingRule) {
        out.push(r.cssText.slice(0, r.cssText.indexOf('{')) + '{');
        walk(r.cssRules, out, written);
        out.push('}');
      } else out.push(r.cssText);
    }
  };

  /** @param {CanvasRecord} record @returns {CSSStyleSheet[]} */
  const sheetsOf = (record) => {
    const roots = [doc, ...(record.root && record.root !== doc ? [record.root] : [])];
    const all = [];
    for (const root of roots) all.push(...Array.from(root.styleSheets), ...root.adoptedStyleSheets);
    return [...new Set(all)].filter((s) => !s.disabled && !isOwnSheet(s) && matches(s.media.mediaText));
  };

  /**
   * CSS text of one sheet, or null when it cannot be read (pending or refused).
   * @param {CSSStyleSheet} sheet @param {ResourceCache} resources @param {CanvasRecord} record @param {string[]} pending @param {LostRule[]} lost
   * @returns {string|null}
   */
  const textOfSheet = (sheet, resources, record, pending, lost) => {
    const parts = /** @type {string[]} */ ([]);
    const base = sheet.href ?? doc.baseURI;
    let inlined;
    try {
      walk(sheet.cssRules, parts, { sheet, text: null, resources, pending, lost });
      inlined = inlineCssUrls(parts.join('\n'), base, resources);
    } catch {
      const r = resolveResource(resources, sheet.href ?? '', 'css');
      if (r.state === 'pending') { pending.push(sheet.href ?? ''); return null; }
      if (r.state === 'failed') {
        env.reporter.unsupported({ feature: r.error.feature, message: r.error.message, hint: r.error.hint, path: r.error.path }, record.canvas);
        return null;
      }
      const constructed = markOwnedSheet(new CSSStyleSheet());
      const text = inlineCssUrls(textOfDataUrl(r.url), base, resources).css;
      constructed.replaceSync(text);
      parts.length = 0;
      walk(constructed.cssRules, parts, { sheet: null, text, resources: null, pending, lost });
      inlined = inlineCssUrls(parts.join('\n'), base, resources);
    }
    pending.push(...inlined.pending);
    for (const f of inlined.failed) env.reporter.unsupported({ feature: f.error.feature, message: f.error.message, hint: f.error.hint, path: f.url }, record.canvas);
    return inlined.css;
  };

  return {
    bundle(record, resources) {
      if (!watched.has(resources)) { watched.add(resources); resources.onReady(() => { ready++; }); }
      viewport();
      const key = [epoch, ready, record.id, windows, canvasIdentity(record.canvas), dark.matches ? 'd' : 'l', reduced.matches ? 'r' : 'n', doc.styleSheets.length, authorAdopted(),
        record.root === doc ? '' : 'shadow', engineCss() ? 'e' : ''].join('|');
      const hit = cache.get(record.id);
      if (hit && hit.key === key && hit.bundle.key === key + testedValues(record.canvas, hit.names)) return hit.bundle;
      /** @type {string[]} */
      const pending = [];
      /** @type {LostRule[]} */
      const lost = [];
      const raw = [];
      for (const sheet of sheetsOf(record)) {
        const text = textOfSheet(sheet, resources, record, pending, lost);
        if (text) raw.push(text);
      }
      // a `pseudo` of its own per bundle: the interaction tracker keeps its answers by that object, and an answer holds for the canvas it was given for
      const { css: common, has, hasOn, pseudo } = prepare(raw.join('\n'));
      /** @type {Set<string>} */
      const names = new Set();
      let css = rewriteCanvasSelectors(common, record.canvas, names);
      if (record.root !== doc) css = rewriteHostSelectors(css);
      /** @type {CssBundle} */
      const bundle = { css: BASE_CSS + engineCss() + '\n' + css, key: key + testedValues(record.canvas, names), pseudo: { ...pseudo }, pendingUrls: [...new Set(pending)], has, hasOn, lost: joinLost(lost) };
      if (record.state !== 'disposed') cache.set(record.id, { key, names, bundle });
      return bundle;
    },
    invalidate() { epoch++; },
    viewport,
    outgrown,
    size: () => cache.size,
  };
}
