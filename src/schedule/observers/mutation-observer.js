/**
 * MutationObserver on the layer subtree -> damage + DRAWABLES_CHANGED.
 * Module: schedule (src/schedule/observers/*).
 */

import { BUS, MARK } from '../../contracts/events.js';
import { createDamageBatch, getRectMemory } from './damage-rect.js';
import { INHERITED_PROPS } from '../../util/inherited-props.js';
import { shadowRootOf } from '../../util/shadow-roots.js';
import { inHeldLayer } from '../../util/held-layers.js';
import { describeElement } from '../../util/describe-element.js';
import { OWN_ATTRIBUTE, ownAttributeWrite, selectorTestsOf, touches, unchangedAttribute } from './selector-tests.js';
import { hasWatch } from './has-watch.js';

export { ancestorTokens, unchangedAttribute } from './selector-tests.js';

/** @typedef {import('../../contracts/types.js').CanvasRecord} CanvasRecord */
/** @typedef {import('../../contracts/types.js').DamageCause} DamageCause */
/** @typedef {import('../../contracts/types.js').HicEnv} HicEnv */
/** @typedef {import('../../contracts/types.js').LiveLayer} LiveLayer */
/** @typedef {import('../../contracts/types.js').DamageOrigin} DamageOrigin */
/** @typedef {import('./selector-tests.js').SelectorPart} SelectorPart */

/**
 * Where a damage came from, for the drop log (SnapshotStats.drops): names only, never a value or a text.
 * @param {DamageOrigin['via']} via @param {MutationRecord} m @returns {DamageOrigin}
 */
function originOf(via, m) {
  const t = m.target;
  const el = t.nodeType === 1 ? /** @type {Element} */ (t) : t.parentElement ?? /** @type {ShadowRoot} */ (/** @type {unknown} */ (t)).host ?? null;
  return { via, mutation: m.type, target: describeElement(el), ...(m.attributeName ? { attribute: m.attributeName } : {}) };
}

/** Attributes that decide which elements are drawables. */
const DRAWABLE_ATTRIBUTES = new Set(['drawable', 'layoutsubtree']);
/**
 * With more changed elements than this in one batch, those with a new text in the cells of a table (RectMemory.cells), and those of a drawable that is damaged whole already, are not measured
 * one by one then (70 us each in Safari on an iPad Pro, 7 ms for the cells of a table in the frame of a tap) but once no such batch came for LATER_MS, this many per task: a first
 * sighting costs a whole picture, and the pages of the scrollers in it.
 */
const MANY_CHANGES = 16;
const LATER_MS = 200;
/** more elements than this waiting to be measured are forgotten (rows that are replaced and changed in every frame) */
const MAX_LATER = 2000;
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
  /** @type {Set<Element>} changed in a large batch, not measured since (MANY_CHANGES) */
  const later = new Set();
  let laterTimer = 0;
  function measureLater() {
    let n = 0;
    for (const el of later) {
      if (n++ === MANY_CHANGES) { laterTimer = env.window.setTimeout(measureLater, 0); return; }
      later.delete(el);
      memory.look(layer, el);
    }
  }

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
    const batched = createDamageBatch();
    /** @type {Map<Element, DamageOrigin>} the first change of each drawable damaged (the drop log) */
    const origins = new Map();
    /** @type {MutationRecord|null} */
    let current = null;
    const damage = {
      /** @param {Element} drawable @param {import('../../contracts/types.js').Rect|null} rect @param {MutationRecord|null} [m] */
      add(drawable, rect, m = current) {
        if (m && !origins.has(drawable)) origins.set(drawable, originOf('subtree', m));
        batched.add(drawable, rect);
      },
    };
    /** @type {Map<Element, MutationRecord>} */
    const attrOwners = new Map();
    /** @type {Set<Element>} those of them with an attribute changed: a style may take an element out of what is around it, its text does not */
    const styled = new Set();
    let structural = false;
    let moved = false;
    /** @type {MutationRecord|null} */
    let resources = null;
    let framesMoved = false;
    for (const m of batch) {
      current = m;
      if (isOwnWrite(m) || unchangedAttribute(m)) continue;
      // content of a nested canvas on hold: the picture here cannot change (util/held-layers.js); only what must be observed later is noted
      if (inHeldLayer(m.target, root)) {
        for (const n of m.addedNodes) if (n.nodeType === 1) { observeShadows(/** @type {Element} */ (n)); const sr = shadowRootOf(/** @type {Element} */ (n)); if (sr) observeShadow(sr); framesMoved = true; }
        continue;
      }
      const target = m.target.nodeType === 1 ? /** @type {Element} */ (m.target) : m.target.parentElement ?? /** @type {ShadowRoot} */ (m.target).host ?? null;
      if (!target) continue;
      if (m.type === 'attributes' && m.attributeName === 'src' && target.localName === 'img' && env.pictureWaits?.(/** @type {HTMLImageElement} */ (target), false)) continue;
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
      if (!drawable && !resources && touchesResource(m, element)) resources = m;
      if (drawable === element && m.type === 'attributes' && m.attributeName === 'style' && onlyZIndex(m.oldValue, element.getAttribute('style'))) continue;
      moved ||= movesDrawables(m, element, drawable);
      if (m.type === 'childList' && textOnly(m)) {
        // text replaced in place (textContent / innerText / a text node added or removed): local like characterData, bounded by damage-rect.js
        if (drawable && !attrOwners.has(element)) attrOwners.set(element, m);
      } else if (m.type === 'childList') {
        structural = true;
        if (drawable) damage.add(drawable, null);
        // what holds the change may have another size now: seen with the old one again later, it would count as never moved
        for (let a = drawable && element; a; a = a === drawable ? null : a.parentElement) memory.skip(a);
      } else if (m.type === 'attributes' && m.attributeName === 'open') {
        // a dialog shown or closed: the drawables inside a modal one have no snapshot (util/top-layer.js), so they are all built again or dropped
        for (const d of layer.drawableElements()) if (element.contains(d)) damage.add(d, null);
        if (drawable && !attrOwners.has(element)) attrOwners.set(element, m);
        styled.add(element);
      } else if (m.type === 'attributes' && DRAWABLE_ATTRIBUTES.has(m.attributeName ?? '')) {
        structural = true;
        const ancestor = layer.nearestDrawable(element.parentNode ?? element);
        if (ancestor) damage.add(ancestor, null);
      } else if (drawable) {
        if (m.type === 'attributes') styled.add(element);
        if (!attrOwners.has(element)) attrOwners.set(element, m);
      }
    }
    if (structural) { announceDrawables(new Set(layer.drawableElements())); observeShadows(root); }
    if (structural || framesMoved) watchFrames();
    const many = attrOwners.size > MANY_CHANGES;
    /** @type {Map<Element, Element[]>} by drawable */
    const texts = new Map();
    if (many) {
      for (const element of attrOwners.keys()) {
        const drawable = styled.has(element) ? null : layer.nearestDrawable(element);
        if (!drawable) continue;
        const of = texts.get(drawable);
        if (of) of.push(element); else texts.set(drawable, [element]);
      }
    }
    for (const [drawable, els] of texts) {
      const rect = els.length > MANY_CHANGES && !batched.whole(drawable) ? memory.cells(layer, els) : undefined;
      if (rect === undefined) continue;
      damage.add(drawable, rect, attrOwners.get(els[0]));
      for (const el of els) { later.add(el); attrOwners.delete(el); }
    }
    for (const [element, m] of attrOwners) {
      const drawable = layer.nearestDrawable(element);
      if (!drawable) continue;
      if (many && batched.whole(drawable)) { memory.skip(element); later.add(element); } else damage.add(drawable, memory.reach(layer, element), m);
    }
    if (many && later.size) {
      if (later.size > MAX_LATER) later.clear();
      env.window.clearTimeout(laterTimer);
      laterTimer = env.window.setTimeout(measureLater, LATER_MS);
    }
    if (resources) for (const drawable of layer.drawableElements()) damage.add(drawable, null, resources);
    batched.flush((drawable, rect) => env.scheduler.damage(record, 'mutation', drawable, rect, false, origins.get(drawable) ?? null));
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
    for (const type of ['load', 'error']) sr.addEventListener(type, onLoad, true);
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
      for (const type of ['load', 'error']) doc.addEventListener(type, onFrameLoad, true);
      frames.set(frame, { doc, mo: frameMo });
    }
  }
  /** @param {Event} e  the load or error of an <img> @returns {boolean} the picture on screen is no longer the right one (env.pictureWaits) */
  const newPicture = (e) => !!env.pictureWaits?.(/** @type {HTMLImageElement} */ (e.target), e.type === 'load') === (e.type === 'error');
  /** An image of a frame's document has loaded or failed. @param {Event} e */
  const onFrameLoad = (e) => {
    const t = /** @type {Element} */ (e.target);
    if (stopped || t.localName !== 'img' || !newPicture(e)) return;
    for (const [frame, { doc }] of frames) if (doc === t.ownerDocument) frameChanged(frame);
  };
  /**
   * A frame that loads (another) document, and an image that finishes loading: an <img> whose source is chosen after the snapshot was taken (a <picture> source,
   * srcset, lazy loading) had no URL to fetch then and nothing else announces it (WPT privacy/picture-images-ignored drew the snapshot from before the load). An image that
   * fails to load is drawn broken: a new `src` alone was not announced as a change (env.pictureWaits).
   * @param {Event} e
   */
  const onLoad = (e) => {
    const t = /** @type {Element} */ (e.target);
    if (stopped || t.nodeType !== 1) return;
    if (t.localName === 'img') { if (newPicture(e)) frameChanged(lightHost(t)); return; }
    if (e.type === 'error') return;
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
  for (const type of ['load', 'error']) root.addEventListener(type, onLoad, true);
  root.addEventListener('toggle', onToggle, true);
  root.addEventListener('fullscreenchange', onFullscreen, true);
  root.addEventListener('slotchange', onSlotChange, true);
  const stopAncestors = watchAncestors(env, record);
  return () => {
    stopped = true;
    env.window.clearTimeout(laterTimer);
    mo.disconnect();
    offDrawables();
    offRoots();
    stopAncestors();
    for (const type of ['load', 'error']) root.removeEventListener(type, onLoad, true);
    root.removeEventListener('toggle', onToggle, true);
    root.removeEventListener('fullscreenchange', onFullscreen, true);
    root.removeEventListener('slotchange', onSlotChange, true);
    for (const known of frames.values()) known.mo.disconnect();
    frames.clear();
  };
}

/** @param {Element} canvas @returns {Element[]} the canvas and the elements above it, nearest first, through shadow hosts up to <html> */
function chainOf(canvas) {
  const chain = [canvas];
  for (let el = canvas.parentElement ?? /** @type {ShadowRoot} */ (canvas.getRootNode()).host ?? null; el; el = el.parentElement ?? /** @type {ShadowRoot} */ (el.getRootNode()).host ?? null) chain.push(el);
  return chain;
}

/** Attributes whose change on an ancestor always reaches the drawables: the language and the direction (`:lang()`, `:dir()`, fonts and shaping of the text below). */
const ALWAYS_REACHES = new Set(['lang', 'xml:lang', 'dir']);

/** Something in an inline style may be inherited: a property of styleSignature, a shorthand of one, a custom property (a value that only looks like one costs a signature). */
const PASSED_ON = new RegExp(`(?:^|[^\\w-])(?:--|all|zoom|font|list-style|text-|white-space|-webkit-text|${INHERITED_PROPS.join('|')})`, 'i');
/**
 * A write on the canvas that changes nothing its content inherits: the size of its bitmap, or an inline style without any such property. Apps write those in every frame
 * of a resize or an animation (`transform`, `clip-path`, `opacity`), and the signature has the browser resolve its styles in the middle of the frame.
 * @param {MutationRecord} m @returns {boolean}
 */
const passesNothing = (m) => /^(?:width|height)$/.test(m.attributeName ?? '')
  || (m.attributeName === 'style' && !PASSED_ON.test(`${m.oldValue ?? ''};${/** @type {Element} */ (m.target).getAttribute('style') ?? ''}`));

/** @param {Element} el @returns {string} the values `el` passes on to its descendants: its inherited properties and its custom properties */
function styleSignature(el) {
  const cs = (el.ownerDocument.defaultView ?? window).getComputedStyle(el);
  let sig = '';
  for (const name of INHERITED_PROPS) sig += `${cs.getPropertyValue(name)};`;
  for (let i = 0; i < cs.length; i++) if (cs[i].startsWith('--')) sig += `${cs[i]}:${cs.getPropertyValue(cs[i])};`;
  return sig;
}

/** @type {WeakMap<object, Map<string, SelectorPart|null>>} per install: the ancestor tests of a set of scopes, until the next stylesheet change */
const testCaches = new WeakMap();
/** @type {WeakMap<Document|ShadowRoot, number>} */
const scopeIds = new WeakMap();
let nextScopeId = 0;

/**
 * The selector tests of `roots` (selectorTestsOf), shared by every canvas of the install until the CSS changes: reading every rule costs milliseconds on a large page,
 * once and not once per canvas.
 * @param {HicEnv} env @param {Array<Document|ShadowRoot>} roots @returns {SelectorPart|null}
 */
function testsFor(env, roots) {
  let cache = testCaches.get(env);
  if (!cache) testCaches.set(env, (cache = new Map()));
  const key = roots.map((r) => scopeIds.get(r) ?? (scopeIds.set(r, ++nextScopeId), nextScopeId)).join();
  let tests = cache.get(key);
  if (tests === undefined) cache.set(key, (tests = selectorTestsOf(roots)));
  return tests;
}

/**
 * The clone carries attribute-only shells of the canvas's ancestors and the custom properties computed above it, so a class / data-theme / lang / style change on an ancestor (a theme toggle on <html>, a wrapper's
 * `--accent`) can change every tile of the canvas. One MutationObserver per canvas watches ONLY the attributes of the canvas (`canvas.dark .x`, its own colour) and of the few ancestor elements (not their subtrees: idle cost is zero).
 * A change damages the whole canvas when it can reach what the drawables paint: a class or id that a style rule tests on an element above its subject, an attribute test there
 * whose result the change turns (selector-tests.js; any change when a sheet cannot be read), the language or direction, or a computed value of the canvas itself (what the
 * drawables inherit: its inherited and custom properties; styleSignature). A change that restyles only the ancestor (WPT onpaint 'canvas ancestor changes': its own background)
 * paints nothing in the canvas, and natively fires no paint event; nor does another value of an attribute whose tests give the same result for both (DomLoom's stages write
 * `data-renderer`, which their rules test, on the parent of the canvas: only a value that a rule tests repaints).
 * The page around: when a selector depends on siblings or has :has() (SelectorPart.siblings), the clone carries stubs of the siblings of the canvas and of its ancestors,
 * whose attributes are watched the same way (`.panel.open + .stage .x`), and their `checked` (a `change` event). When a selector has :has(), the clone also marks each
 * shell and stub that the live element answers with a match (snapshot/capture/clone.js): after a change outside the drawables (an attribute other than `style`, an
 * element inserted or removed, a `change`, `input` or focus event) the answers it can turn are asked again (has-watch.js), and another answer damages the canvas
 * (`body:has(#dark:checked) .x`).
 * A :has() that tests :hover is not asked again when the pointer moves, and changes inside shadow trees other than the document are not seen.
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
  /** @type {Element[]} the siblings of the canvas and of its ancestors, when the selectors depend on siblings */
  let siblings = [];
  let signature = styleSignature(record.canvas);
  const win = /** @type {Window & typeof globalThis} */ (env.window);
  const doc = env.document;
  const roots = () => [...new Set([doc, ...watched.slice(1).map((el) => /** @type {Document|ShadowRoot} */ (el.getRootNode())), record.root])];
  /** @param {MutationRecord[]} batch @returns {MutationRecord|undefined} the first change that can reach what the drawables paint */
  const reaching = (batch) => {
    const next = batch.every((m) => m.target === record.canvas && passesNothing(m)) ? signature : styleSignature(record.canvas);
    const inherited = next !== signature;
    signature = next;
    if (inherited) return batch[0];
    const always = batch.find((m) => ALWAYS_REACHES.has(m.attributeName ?? '') && watched.includes(/** @type {Element} */ (m.target)));
    if (always) return always;
    const tests = testsFor(env, roots());
    return tests ? batch.find((m) => touches(tests, m)) : batch[0];
  };
  /** @param {MutationRecord} m */
  const via = (m) => (watched.includes(/** @type {Element} */ (m.target)) ? 'ancestor' : 'context');
  const mo = new win.MutationObserver((records) => {
    const batch = records.filter((m) => !ownAttributeWrite(m) && !env.isManagedLayerNode(/** @type {Element} */ (m.target)) && !unchangedAttribute(m));
    const m = batch.length ? reaching(batch) : undefined;
    if (m) env.scheduler.damage(record, 'mutation', null, null, false, originOf(via(m), m));
  });
  const observe = () => { for (const el of [...watched, ...siblings]) mo.observe(el, { attributes: true, attributeOldValue: true }); };
  /** @param {Element[]} chain @returns {Element[]} */
  const siblingsOf = (chain) => {
    if (!testsFor(env, roots())?.siblings) return [];
    const out = [];
    for (const el of chain) {
      for (const sib of Array.from(el.parentElement?.children ?? [])) if (sib !== el && !sib.hasAttribute(MARK.NODE_ATTR) && !env.isManagedLayerNode(sib)) out.push(sib);
    }
    return out;
  };
  /** the :has() answers of the elements around the canvas (has-watch.js) */
  const has = hasWatch(env)({
    record, tests: () => testsFor(env, roots()), elements: () => [...watched, ...siblings], plain: () => roots().length === 1,
    turned: () => env.scheduler.damage(record, 'mutation', null, null, false, { via: 'context' }),
  });
  const follow = (/** @type {Element} */ target, /** @type {boolean} */ marked) => {
    if (marked) env.scheduler.damage(record, 'mutation', null, null, false, { via: 'context', target: describeElement(target) });
    else has.event();
  };
  /** @param {Event} e */
  const onEvent = (e) => {
    const target = /** @type {any} */ (e.target);
    // a form's controls change after its `reset` event, and none of them says so
    if (e.type === 'reset') { env.window.setTimeout(() => { if (armed) follow(target, siblings.some((s) => /** @type {any} */ (s).form === target)); }, 0); return; }
    // a radio switched off by another of its group has no event of its own
    follow(target, e.type === 'change' && siblings.some((s) => s === target || (target.type === 'radio' && /** @type {any} */ (s).type === 'radio' && /** @type {any} */ (s).name === target.name)));
  };
  const EVENTS = ['change', 'input', 'focusin', 'focusout', 'reset'];
  let armed = false;
  /** the selectors were read again (or for the first time): what is watched follows them */
  const refresh = () => {
    const nextSiblings = siblingsOf(watched);
    if (nextSiblings.length !== siblings.length || nextSiblings.some((el, i) => el !== siblings[i])) { mo.disconnect(); siblings = nextSiblings; observe(); }
    const want = !!testsFor(env, roots())?.has.length || siblings.length > 0;
    if (want !== armed) for (const type of EVENTS) (want ? doc.addEventListener : doc.removeEventListener).call(doc, type, onEvent, true);
    armed = want;
    has.reset();
  };

  /** @param {boolean} restyle re-read the inherited-style signature even when the chain is the same (forced damage: the whole content is redone) */
  function sync(restyle) {
    const next = chainOf(record.canvas);
    const nextSiblings = siblingsOf(next);
    const same = next.length === watched.length && next.every((el, i) => el === watched[i]) && nextSiblings.length === siblings.length && nextSiblings.every((el, i) => el === siblings[i]);
    // reading the signature resolves styles: a tree change that did not move the canvas (most of them) must not pay for it
    if (restyle || !same) signature = styleSignature(record.canvas);
    if (same) return;
    mo.disconnect();
    watched = next;
    siblings = nextSiblings;
    observe();
    has.reset();
    if (record.state === 'active') env.scheduler.damage(record, 'mutation', null, null);
  }
  watched = chainOf(record.canvas);
  observe();
  refresh();
  let reread = 0;
  const offDamage = env.bus.on(BUS.DAMAGE, (/** @type {{record: CanvasRecord, cause: string}} */ e) => {
    if (e.cause === 'stylesheet') {
      testCaches.delete(env);
      // read once per burst of sheet changes (a CSS-in-JS library inserts rules one by one)
      win.clearTimeout(reread);
      reread = win.setTimeout(() => { if (record.state !== 'disposed') refresh(); }, 50);
    } else if (e.record === record && e.cause === 'forced') sync(true);
  });
  const offTree = env.bus.on(BUS.TREE_CHANGED, () => { if (record.state === 'active') sync(false); });
  return () => {
    offDamage(); offTree(); mo.disconnect(); has.leave(); win.clearTimeout(reread);
    if (armed) for (const type of EVENTS) doc.removeEventListener(type, onEvent, true);
    watched = []; siblings = [];
  };
}
