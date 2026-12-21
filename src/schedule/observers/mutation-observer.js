/**
 * MutationObserver on the layer subtree -> damage + DRAWABLES_CHANGED.
 * Module: schedule (src/schedule/observers/*).
 */

import { BUS, MARK } from '../../contracts/events.js';
import { createDamageBatch, getRectMemory } from './damage-rect.js';
import { INHERITED_PROPS } from '../../util/inherited-props.js';
import { shadowRootOf } from '../../util/shadow-roots.js';
import { inHeldLayer } from '../../util/held-layers.js';

/** @typedef {import('../../contracts/types.js').CanvasRecord} CanvasRecord */
/** @typedef {import('../../contracts/types.js').DamageCause} DamageCause */
/** @typedef {import('../../contracts/types.js').HicEnv} HicEnv */
/** @typedef {import('../../contracts/types.js').LiveLayer} LiveLayer */

/** Attributes the polyfill itself writes on author nodes. */
const OWN_ATTRIBUTE = /^(data-hic-|aria-owns$)/;
/**
 * An attribute written with the value it had: nothing to restyle or repaint (natively no style change follows either). DomLoom wrote `data-draws` again at every page
 * change, an ancestor of two canvases whose selectors test it, and both were built again. The MutationObservers here record old values; a record without one is kept.
 * @param {MutationRecord} m @returns {boolean}
 */
export function unchangedAttribute(m) {
  if (m.type !== 'attributes' || m.oldValue === null) return false;
  const el = /** @type {Element} */ (m.target);
  return m.oldValue === el.getAttributeNS(m.attributeNamespace, m.attributeName ?? '');
}

/** Attributes that decide which elements are drawables. */
const DRAWABLE_ATTRIBUTES = new Set(['drawable', 'layoutsubtree']);
/** SVG resources a drawable can use from OUTSIDE its own subtree when they lie in a drawable canvas (snapshot/capture/svg-refs.js) */
const RESOURCES = 'filter, clipPath, mask, linearGradient, radialGradient, pattern, marker';
const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Map each mutation to its nearest drawable via record.layer.nearestDrawable and a frame rect via layer.frameRect; structural changes -> whole drawable; ignore polyfill nodes/attributes (env.isManagedLayerNode, MARK).
 * A mutation that can move a drawable inside the layer (movesDrawables) also asks the layer to re-measure its geometry offsets, once per batch (LiveLayer.revalidateGeometry). childList is structural (rect null: the store widens it and bumps the epoch). Attribute and text changes use the rect memory: the union of the element's old and new reach while its box keeps its size, otherwise
 * the whole drawable, because siblings may have moved. A mutation outside every drawable paints nothing and is ignored, except that the drawable set is recomputed and BUS.DRAWABLES_CHANGED is emitted when it differs,
 * and that one that changes an SVG resource there (a filter, mask, clip path, paint server or marker, or a subtree holding one, added or removed) repaints every drawable of the canvas:
 * a drawable draws the resources of its canvas by reference (WPT privacy/filtered-outside-subtree-ignored moves a filter out of the canvas).
 * @param {HicEnv} env
 * @param {CanvasRecord} record
 * @returns {() => void}
 */
export function observeMutations(env, record) {
  const found = record.layer;
  if (!found) return () => {};
  const layer = found;
  const root = layer.element;
  const memory = getRectMemory(env);
  let known = new Set(layer.drawableElements());

  /** @param {Node} node */
  function isManaged(node) {
    const el = node.nodeType === 1 ? /** @type {Element} */ (node) : node.parentElement;
    return !!el && (env.isManagedLayerNode(el) || !!el.closest(`[${MARK.NODE_ATTR}]`));
  }

  /** @param {MutationRecord} m */
  function isOwnWrite(m) {
    if (m.type === 'attributes') {
      const name = m.attributeName ?? '';
      // a node the polyfill manages (MARK.NODE_ATTR), such as the layer of a nested canvas, which the outer snapshot leaves out (clone.js): its presentation writes repainted
      // the whole outer drawable, and threw away a build of it that was in flight (the inner layers of a BoilieLab page, measured on an iPad Pro)
      if (m.target === root || OWN_ATTRIBUTE.test(name) || env.isManagedLayerNode(/** @type {Element} */ (m.target))) return true;
      return name === 'id' && ((m.oldValue ?? '').startsWith(MARK.OWNS_ID_PREFIX) || /** @type {Element} */ (m.target).id.startsWith(MARK.OWNS_ID_PREFIX));
    }
    if (m.type === 'childList') {
      const moved = [...m.addedNodes, ...m.removedNodes];
      return moved.length > 0 && moved.every(isManaged);
    }
    return isManaged(m.target);
  }

  /** @param {Set<Element>} next */
  function announceDrawables(next) {
    const added = [...next].filter((el) => !known.has(el));
    const removed = [...known].filter((el) => !next.has(el));
    known = next;
    if (added.length || removed.length) env.bus.emit(BUS.DRAWABLES_CHANGED, { record, added, removed });
  }

  /** @param {MutationRecord[]} batch */
  function onMutations(batch) {
    const damage = createDamageBatch();
    /** @type {Set<Element>} */
    const attrOwners = new Set();
    let structural = false;
    let moved = false;
    let resources = false;
    let framesMoved = false;
    for (const m of batch) {
      if (isOwnWrite(m) || unchangedAttribute(m)) continue;
      // content of a nested canvas on hold: the picture here cannot change (util/held-layers.js); only what must be observed later is noted
      if (inHeldLayer(m.target, root)) {
        for (const n of m.addedNodes) if (n.nodeType === 1) { observeShadows(/** @type {Element} */ (n)); const sr = shadowRootOf(/** @type {Element} */ (n)); if (sr) observeShadow(sr); framesMoved = true; }
        continue;
      }
      const target = m.target.nodeType === 1 ? /** @type {Element} */ (m.target) : m.target.parentElement ?? /** @type {ShadowRoot} */ (m.target).host ?? null;
      if (!target) continue;
      const element = lightHost(target);
      if (element !== target) {
        // Inside a shadow tree: the clone flattens it (capture/clone.js), so the nearest drawable repaints whole: a drawable inside that shadow tree when there is one
        // (an open root of a canvas child, live/drawables.js shadowDrawables), else the drawable the host renders in; new shadow roots below are observed too.
        const drawable = layer.nearestDrawable(target) ?? layer.nearestDrawable(element);
        if (drawable) damage.add(drawable, null);
        if (m.type === 'childList') observeShadows(/** @type {ParentNode} */ (/** @type {unknown} */ (m.target)));
        continue;
      }
      const drawable = layer.nearestDrawable(element);
      if (!drawable && !resources) resources = touchesResource(m, element);
      if (drawable === element && m.type === 'attributes' && m.attributeName === 'style' && onlyZIndex(m.oldValue, element.getAttribute('style'))) continue;
      moved ||= movesDrawables(m, element, drawable);
      if (m.type === 'childList' && textOnly(m)) {
        // text replaced in place (textContent / innerText / a text node added or removed): local like characterData, bounded by damage-rect.js
        if (drawable) attrOwners.add(element);
      } else if (m.type === 'childList') {
        structural = true;
        if (drawable) damage.add(drawable, null);
      } else if (m.type === 'attributes' && m.attributeName === 'open') {
        // a dialog shown or closed: the drawables inside a modal one have no snapshot (util/top-layer.js), so they are all built again or dropped
        for (const d of layer.drawableElements()) if (element.contains(d)) damage.add(d, null);
        if (drawable) attrOwners.add(element);
      } else if (m.type === 'attributes' && DRAWABLE_ATTRIBUTES.has(m.attributeName ?? '')) {
        structural = true;
        const ancestor = layer.nearestDrawable(element.parentNode ?? element);
        if (ancestor) damage.add(ancestor, null);
      } else if (drawable) attrOwners.add(element);
    }
    if (structural) { announceDrawables(new Set(layer.drawableElements())); observeShadows(root); }
    if (structural || framesMoved) watchFrames();
    for (const element of attrOwners) {
      const drawable = layer.nearestDrawable(element);
      if (drawable) damage.add(drawable, memory.reach(layer, element));
    }
    if (resources) for (const drawable of layer.drawableElements()) damage.add(drawable, null);
    damage.flush((drawable, rect) => env.scheduler.damage(record, 'mutation', drawable, rect));
    if (moved) layer.revalidateGeometry();
  }

  /** @type {CSSStyleDeclaration|null} */
  let scratchA = null;
  /** @type {CSSStyleDeclaration|null} */
  let scratchB = null;
  /**
   * The inline style of a drawable changed only its z-index. A drawable is always its own stacking context (isolation:isolate in the layer sheet), so its z-index changes
   * nothing in its picture: no damage and no paint event (WPT onpaint-zindex). Its hit-test order is the drawing order, applied at every paint.
   * @param {string|null} before @param {string|null} after @returns {boolean}
   */
  function onlyZIndex(before, after) {
    if (before === after) return false;
    scratchA ??= env.document.createElement('div').style;
    scratchB ??= env.document.createElement('div').style;
    scratchA.cssText = before ?? '';
    scratchB.cssText = after ?? '';
    if (scratchA.getPropertyValue('z-index') === scratchB.getPropertyValue('z-index')) return false;
    for (const [x, y] of [[scratchA, scratchB], [scratchB, scratchA]]) {
      for (let i = 0; i < x.length; i++) {
        const prop = x[i];
        if (prop !== 'z-index' && (x.getPropertyValue(prop) !== y.getPropertyValue(prop) || x.getPropertyPriority(prop) !== y.getPropertyPriority(prop))) return false;
      }
    }
    return true;
  }

  /** @param {MutationRecord} m @param {Element} element its target element @returns {boolean} the mutation changes, adds or removes an SVG resource */
  function touchesResource(m, element) {
    if (element.namespaceURI === SVG_NS && element.closest(RESOURCES)) return true;
    for (const list of [m.addedNodes, m.removedNodes]) {
      for (const n of list) if (n.nodeType === 1 && (/** @type {Element} */ (n).matches(RESOURCES) || /** @type {Element} */ (n).querySelector(RESOURCES))) return true;
    }
    return false;
  }

  /** @param {MutationRecord} m @returns {boolean} only text nodes were added or removed (no element can appear, vanish or carry a drawable) */
  function textOnly(m) {
    for (const n of m.addedNodes) if (n.nodeType !== 3) return false;
    for (const n of m.removedNodes) if (n.nodeType !== 3) return false;
    return m.addedNodes.length + m.removedNodes.length > 0;
  }

  /**
   * Can this mutation have moved a drawable inside the layer (its layout offset, which the hit-test correction is built from)? Something outside every drawable (a sibling above it), the drawable restyling
   * itself, or a structural change inside one of several drawables. Text and style changes inside a drawable do not: typing never pays for a re-measure.
   * @param {MutationRecord} m @param {Element} element @param {Element|null} drawable
   */
  function movesDrawables(m, element, drawable) {
    if (!drawable) return true;
    if (m.type === 'attributes') return element === drawable;
    return m.type === 'childList' && layer.drawableElements().length > 1;
  }

  const scope = root.getRootNode();
  /** @param {Element} el @returns {Element} the element itself, or the light-tree shadow host it is rendered in (shadow trees INSIDE drawables, not the canvas's own scope) */
  function lightHost(el) {
    let cur = el;
    for (let r = cur.getRootNode(); r !== scope && /** @type {ShadowRoot} */ (r).host; r = cur.getRootNode()) cur = /** @type {ShadowRoot} */ (r).host;
    return cur;
  }

  const OPTIONS = { childList: true, attributes: true, attributeOldValue: true, characterData: true, subtree: true };
  /** @type {WeakSet<ShadowRoot>} */
  const shadows = new WeakSet();
  /**
   * A MutationObserver does not cross shadow boundaries: every shadow root under `from` (nested ones included; a closed one when the polyfill saw it attached,
   * util/shadow-roots.js) is observed once.
   * @param {ParentNode} from
   */
  function observeShadows(from) {
    for (const el of Array.from(from.querySelectorAll('*'))) {
      const sr = shadowRootOf(el);
      if (sr) observeShadow(sr);
    }
  }

  /** @param {ShadowRoot} sr */
  function observeShadow(sr) {
    if (shadows.has(sr)) return;
    shadows.add(sr);
    mo.observe(sr, OPTIONS);
    // `load` and `toggle` are not composed: they never leave the shadow tree they fire in
    sr.addEventListener('load', onLoad, true);
    sr.addEventListener('toggle', onToggle, true);
    observeShadows(sr);
  }

  /**
   * Same-origin frame documents inside the layer: the snapshot draws them (capture/frame-doc.js), so a change in one, or a (re)load, repaints the drawable that contains the frame
   * (WPT onpaint-iframe). A MutationObserver does not cross into a child document: each readable one is observed, and re-observed when the frame loads another document.
   * @type {Map<Element, {doc: Document, mo: MutationObserver}>}
   */
  const frames = new Map();
  /** @param {Element} frame */
  const frameChanged = (frame) => {
    const drawable = layer.nearestDrawable(frame);
    if (drawable) env.scheduler.damage(record, 'mutation', drawable, null);
  };
  function watchFrames() {
    for (const [frame, known] of frames) if (!root.contains(frame)) { known.mo.disconnect(); frames.delete(frame); }
    for (const frame of Array.from(root.querySelectorAll('iframe, frame, object'))) {
      /** @type {Document|null} */
      let doc = null;
      try { doc = /** @type {HTMLIFrameElement} */ (frame).contentDocument; } catch { /* cross-origin */ }
      const known = frames.get(frame);
      if (known?.doc === doc) continue;
      known?.mo.disconnect();
      frames.delete(frame);
      if (!doc) continue;
      const frameMo = new /** @type {Window & typeof globalThis} */ (env.window).MutationObserver(() => frameChanged(frame));
      frameMo.observe(doc, OPTIONS);
      frames.set(frame, { doc, mo: frameMo });
    }
  }
  /**
   * A frame that loads (another) document, and an image that finishes loading: an <img> whose source is chosen after the snapshot was taken (a <picture> source,
   * srcset, lazy loading) had no URL to fetch then and nothing else announces it (WPT privacy/picture-images-ignored drew the snapshot from before the load).
   * @param {Event} e
   */
  const onLoad = (e) => {
    const t = /** @type {Element} */ (e.target);
    if (stopped || t.nodeType !== 1) return;
    if (t.localName === 'img') { frameChanged(lightHost(t)); return; }
    if (!/^(iframe|frame|object)$/.test(t.localName)) return;
    watchFrames();
    frameChanged(lightHost(t));
  };

  /**
   * A popover shown or hidden (showPopover/hidePopover/togglePopover, popovertarget) changes no attribute, so no mutation announces it: an open popover is in the top layer and
   * left out of the snapshot (state-sync.js inTopLayer), a hidden one with an author display is drawn in place again (WPT privacy/popover-show-hide-background-image-ignored drew
   * the snapshot taken while it was open). The `toggle` event (HTML "queue a popover toggle event task") repaints the drawable that contains it.
   * @param {Event} e
   */
  const onToggle = (e) => {
    const t = /** @type {Element} */ (e.target);
    if (stopped || t.nodeType !== 1 || !t.hasAttribute('popover')) return;
    frameChanged(lightHost(t));
    for (const d of layer.drawableElements()) if (d !== t && t.contains(d)) env.scheduler.damage(record, 'mutation', d, null);
  };
  /**
   * A slot of the layer changed what is assigned to it (a slotted node came or went, or `slot.assign()`): no mutation announces it in this tree. Inside a drawable the slotted
   * content is drawn, so that drawable repaints; elsewhere an SVG resource may have been slotted into or out of the canvas, which decides whether it applies (util/canvas-scope.js,
   * WPT privacy/svg/svg-clip-path-slot-assigned), so every drawable repaints.
   * @param {Event} e
   */
  const onSlotChange = (e) => {
    const t = /** @type {Element} */ (e.target);
    if (stopped || t.nodeType !== 1) return;
    const drawable = layer.nearestDrawable(t);
    for (const d of drawable ? [drawable] : layer.drawableElements()) env.scheduler.damage(record, 'mutation', d, null);
  };
  /** An element inside the layer entered or left fullscreen (the top layer): its drawables are built again or dropped. */
  const onFullscreen = () => { if (!stopped) for (const d of layer.drawableElements()) env.scheduler.damage(record, 'mutation', d, null); };
  // the listeners on shadow roots are not removed one by one (the roots are only weakly known): they do nothing once stopped
  let stopped = false;

  const mo = new /** @type {Window & typeof globalThis} */ (env.window).MutationObserver(onMutations);
  mo.observe(root, OPTIONS);
  /** @type {WeakSet<Element>} */
  const slotted = new WeakSet();
  // drawables slotted into the layer from the light DOM of a shadow host (live/drawables.js collectDrawables) lie outside the layer subtree: each is observed too
  // (once; an element that is no longer slotted maps to no drawable and its mutations are ignored)
  const observeSlotted = () => {
    for (const d of layer.drawableElements()) {
      if (root.contains(d) || slotted.has(d)) continue;
      slotted.add(d);
      mo.observe(d, OPTIONS);
    }
  };
  observeSlotted();
  const offDrawables = env.bus.on(BUS.DRAWABLES_CHANGED, (/** @type {{record: CanvasRecord}} */ e) => { if (e.record === record) observeSlotted(); });
  observeShadows(root);
  // A shadow root attached inside the layer after this point mutates nothing that is observed (attachShadow is no DOM mutation): it is observed from now on, and the
  // drawable it renders in repaints, since the host now renders its shadow tree instead of its light children.
  const offRoots = env.bus.on(BUS.ROOT_ADDED, (/** @type {{root: ShadowRoot}} */ { root: sr }) => {
    if (stopped) return;
    const element = lightHost(sr.host);
    if (!root.contains(element) && !layer.drawableElements().some((d) => d.contains(element))) return;
    observeShadow(sr);
    const drawable = layer.nearestDrawable(element);
    if (drawable) env.scheduler.damage(record, 'mutation', drawable, null);
  });
  watchFrames();
  root.addEventListener('load', onLoad, true);
  root.addEventListener('toggle', onToggle, true);
  root.addEventListener('fullscreenchange', onFullscreen, true);
  root.addEventListener('slotchange', onSlotChange, true);
  const stopAncestors = watchAncestors(env, record);
  return () => {
    stopped = true;
    mo.disconnect();
    offDrawables();
    offRoots();
    stopAncestors();
    root.removeEventListener('load', onLoad, true);
    root.removeEventListener('toggle', onToggle, true);
    root.removeEventListener('fullscreenchange', onFullscreen, true);
    root.removeEventListener('slotchange', onSlotChange, true);
    for (const known of frames.values()) known.mo.disconnect();
    frames.clear();
  };
}

/** @param {Element} canvas @returns {Element[]} the elements above the canvas, nearest first, through shadow hosts up to <html> */
function ancestorsOf(canvas) {
  /** @type {Element[]} */
  const chain = [];
  for (let el = canvas.parentElement ?? /** @type {ShadowRoot} */ (canvas.getRootNode()).host ?? null; el; el = el.parentElement ?? /** @type {ShadowRoot} */ (el.getRootNode()).host ?? null) chain.push(el);
  return chain;
}

/** Attributes whose change on an ancestor always reaches the drawables: the language and the direction (`:lang()`, `:dir()`, fonts and shaping of the text below). */
const ALWAYS_REACHES = new Set(['lang', 'xml:lang', 'dir']);
/** A class, id or attribute name in a selector (CSS escapes kept: they are undone by unescapeIdent). */
const SELECTOR_TOKEN = /([.#])((?:[-\w\u00a0-\uffff]|\\[0-9a-fA-F]{1,6}\s?|\\.)+)|\[\s*(?:[-\w*]*\|)?((?:[-\w\u00a0-\uffff]|\\.)+)/g;

/** @param {string} s @returns {string} a CSS identifier with its escapes undone */
const unescapeIdent = (s) => s.replace(/\\([0-9a-fA-F]{1,6})\s?|\\(.)/g, (_, hex, ch) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : ch));

/**
 * PURE. The classes (`.x`), ids (`#x`) and attribute names (`[x`) that one selector list can test on an element ABOVE the subject of a selector: everything before the last
 * top-level combinator of each complex selector, and everything inside parentheses (`:is()`, `:not()`, `:has()`, nested selectors) of its last compound. A token only in
 * a subject compound (`.dark { ... }`) styles that element itself, which reaches its descendants through inheritance only (styleSignature).
 * @param {string} selectorText
 * @param {Set<string>} out  tokens as `.x`, `#x`, `[x`
 */
export function ancestorTokens(selectorText, out) {
  let depth = 0;
  let start = 0;
  /** index of the last top-level combinator of the current complex selector */
  let cut = 0;
  const flush = (/** @type {number} */ end) => {
    const head = selectorText.slice(start, cut);
    const last = selectorText.slice(cut, end);
    const take = (/** @type {string} */ text) => { for (const m of text.matchAll(SELECTOR_TOKEN)) out.add(m[1] ? m[1] + unescapeIdent(m[2]) : `[${unescapeIdent(m[3]).toLowerCase()}`); };
    take(head);
    for (const m of last.matchAll(/\((.*)\)/gs)) take(m[1]);
  };
  for (let i = 0; i < selectorText.length; i++) {
    const c = selectorText[i];
    if (c === '\\') { i++; continue; }
    if (c === '"' || c === "'") { const close = selectorText.indexOf(c, i + 1); i = close < 0 ? selectorText.length : close; continue; }
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth = Math.max(0, depth - 1);
    else if (depth === 0 && c === ',') { cut = Math.max(cut, start); flush(i); start = i + 1; cut = start; }
    else if (depth === 0 && (c === '>' || c === '+' || c === '~' || /\s/.test(c))) cut = i + 1; // white space before a combinator or a comma only moves the cut early: more tokens, never fewer
  }
  cut = Math.max(cut, start);
  flush(selectorText.length);
}

/**
 * A rule that declares only `view-transition-*` properties (names and classes for a view transition) paints nothing: a page that turns one on with a class on <html>
 * around every transition (DomLoom's page turns) had every canvas built again at the start and at the end of each.
 * @param {any} rule  a CSSStyleRule @returns {boolean}
 */
function paintsNothing(rule) {
  const style = rule.style;
  if (!style?.length || rule.cssRules?.length) return false;
  for (let i = 0; i < style.length; i++) if (!style[i].startsWith('view-transition-')) return false;
  return true;
}

/**
 * The tokens every style rule reachable from `roots` can test on an ancestor (ancestorTokens), or null when a sheet cannot be read (cross-origin without CORS): then every
 * ancestor change counts. Nested style rules count the whole selector of their parent; `@scope` preludes count whole.
 * @param {Array<Document|ShadowRoot>} roots
 * @returns {Set<string>|null}
 */
function ancestorTokensOf(roots) {
  /** @type {Set<string>} */
  const out = new Set();
  /** @param {CSSRuleList} rules @param {boolean} nested */
  const walk = (rules, nested) => {
    for (const rule of Array.from(rules)) {
      const r = /** @type {any} */ (rule);
      if (r.styleSheet) { if (!walkSheet(r.styleSheet)) return false; continue; }
      if (typeof r.selectorText === 'string') {
        if (paintsNothing(r)) continue;
        if (r.cssRules?.length || nested) for (const m of r.selectorText.matchAll(SELECTOR_TOKEN)) out.add(m[1] ? m[1] + unescapeIdent(m[2]) : `[${unescapeIdent(m[3]).toLowerCase()}`);
        ancestorTokens(r.selectorText, out);
        if (r.cssRules?.length && walk(r.cssRules, true) === false) return false;
        continue;
      }
      for (const prelude of [r.start, r.end]) if (typeof prelude === 'string') for (const m of prelude.matchAll(SELECTOR_TOKEN)) out.add(m[1] ? m[1] + unescapeIdent(m[2]) : `[${unescapeIdent(m[3]).toLowerCase()}`);
      if (r.cssRules && walk(r.cssRules, nested) === false) return false;
    }
    return true;
  };
  /** @param {CSSStyleSheet} sheet @returns {boolean} */
  const walkSheet = (sheet) => {
    let rules;
    try { rules = sheet.cssRules; } catch { return false; }
    return walk(rules, false) !== false;
  };
  for (const root of roots) {
    for (const sheet of [...Array.from(root.styleSheets ?? []), ...Array.from(/** @type {any} */ (root).adoptedStyleSheets ?? [])]) if (!walkSheet(sheet)) return null;
  }
  return out;
}

/** @param {Element} el @returns {string} the values `el` passes on to its descendants: its inherited properties and its custom properties */
function styleSignature(el) {
  const cs = (el.ownerDocument.defaultView ?? window).getComputedStyle(el);
  let sig = '';
  for (const name of INHERITED_PROPS) sig += `${cs.getPropertyValue(name)};`;
  for (let i = 0; i < cs.length; i++) if (cs[i].startsWith('--')) sig += `${cs[i]}:${cs.getPropertyValue(cs[i])};`;
  return sig;
}

/** @param {MutationRecord} m @returns {string[]} the tokens the change can turn on or off in a selector */
function changedTokens(m) {
  const name = m.attributeName ?? '';
  const now = /** @type {Element} */ (m.target).getAttribute(name);
  if (name === 'class') {
    const before = new Set((m.oldValue ?? '').split(/\s+/).filter(Boolean));
    const after = new Set((now ?? '').split(/\s+/).filter(Boolean));
    return [...before, ...after].filter((c) => before.has(c) !== after.has(c)).map((c) => `.${c}`).concat(`[class`);
  }
  if (name === 'id') return [`#${m.oldValue ?? ''}`, `#${now ?? ''}`, '[id'];
  return [`[${name.toLowerCase()}`];
}

/**
 * The clone carries attribute-only shells of the canvas's ancestors and the custom properties computed above it, so a class / data-theme / lang / style change on an ancestor (a theme toggle on <html>, a wrapper's
 * `--accent`) can change every tile of the canvas. One MutationObserver per canvas watches ONLY the attributes of the few ancestor elements (not their subtrees: idle cost is zero).
 * A change damages the whole canvas when it can reach what the drawables paint: a class, id or attribute that a style rule tests on an element above its subject
 * (ancestorTokens; any change when a sheet cannot be read), the language or direction, or a computed value of the canvas itself (what the drawables inherit: its inherited and
 * custom properties; styleSignature). A change that restyles only the ancestor (WPT onpaint 'canvas ancestor changes': its own background) paints nothing in the
 * canvas, and natively fires no paint event.
 * The chain is re-read whenever nodes were inserted or removed in a scope (BUS.TREE_CHANGED, from the registry), whatever the cause of the damage that comes with
 * the move: a move inside one task and a move of an ancestor leave the canvas active, and a canvas inserted again after a suspension resumes with `content-attr`
 * damage (it was `forced` until 1.0.0-rc.7 changed it for the runaway guard, and this watcher, which re-read the chain on `forced` only, lost the new parent).
 * It is re-read on forced damage too. A chain that changed is watched anew and damages the canvas, which also re-checks its presentation (presentation-watch.js).
 * @param {HicEnv} env
 * @param {CanvasRecord} record
 * @returns {() => void}
 */
function watchAncestors(env, record) {
  /** @type {Element[]} */
  let watched = [];
  /** @type {Set<string>|null|undefined} undefined: not read since the last stylesheet change */
  let tokens;
  let signature = styleSignature(record.canvas);
  /** @param {MutationRecord[]} batch @returns {boolean} */
  const reaches = (batch) => {
    const next = styleSignature(record.canvas);
    const inherited = next !== signature;
    signature = next;
    if (inherited || batch.some((m) => ALWAYS_REACHES.has(m.attributeName ?? ''))) return true;
    if (tokens === undefined) tokens = ancestorTokensOf([...new Set([env.document, ...watched.map((el) => /** @type {Document|ShadowRoot} */ (el.getRootNode())), record.root])]);
    const known = tokens;
    return !known || batch.some((m) => changedTokens(m).some((t) => known.has(t)));
  };
  const mo = new /** @type {Window & typeof globalThis} */ (env.window).MutationObserver((records) => {
    const batch = records.filter((m) => !OWN_ATTRIBUTE.test(m.attributeName ?? '') && !env.isManagedLayerNode(/** @type {Element} */ (m.target)) && !unchangedAttribute(m));
    if (batch.length && reaches(batch)) env.scheduler.damage(record, 'mutation', null, null);
  });
  const observe = () => { for (const el of watched) mo.observe(el, { attributes: true, attributeOldValue: true }); };
  /** @param {boolean} restyle re-read the inherited-style signature even when the chain is the same (forced damage: the whole content is redone) */
  function sync(restyle) {
    const next = ancestorsOf(record.canvas);
    const same = next.length === watched.length && next.every((el, i) => el === watched[i]);
    // reading the signature resolves styles: a tree change that did not move the canvas (most of them) must not pay for it
    if (restyle || !same) signature = styleSignature(record.canvas);
    if (same) return;
    mo.disconnect();
    watched = next;
    tokens = undefined;
    observe();
    if (record.state === 'active') env.scheduler.damage(record, 'mutation', null, null);
  }
  watched = ancestorsOf(record.canvas);
  observe();
  const offDamage = env.bus.on(BUS.DAMAGE, (/** @type {{record: CanvasRecord, cause: string}} */ e) => {
    if (e.cause === 'stylesheet') tokens = undefined;
    else if (e.record === record && e.cause === 'forced') sync(true);
  });
  const offTree = env.bus.on(BUS.TREE_CHANGED, () => { if (record.state === 'active') sync(false); });
  return () => { offDamage(); offTree(); mo.disconnect(); watched = []; };
}
