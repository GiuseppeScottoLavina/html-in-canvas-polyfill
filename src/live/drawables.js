/**
 * Eligibility and drawable discovery inside the logical tree.
 * Module: live (src/live/*).
 */

import { MARK } from '../contracts/events.js';

/**
 * @typedef {Object} NativeAccessors  original prototype getters. Instance-level facades (tree-facade.js) shadow the public tree properties of canvases, layers and
 *   parents; polyfill code that must see the real tree reads through these.
 * @property {(this: Node) => NodeListOf<ChildNode>} childNodes
 * @property {(this: Node) => ParentNode|null} parentNode
 * @property {(this: Node) => ChildNode|null} firstChild
 * @property {(this: Node) => ChildNode|null} lastChild
 * @property {(this: Node) => ChildNode|null} nextSibling
 * @property {(this: Node) => ChildNode|null} previousSibling
 * @property {(this: Element) => HTMLCollection} children
 * @property {(this: Element) => Element|null} nextElementSibling
 * @property {(this: Element) => Element|null} previousElementSibling
 */

/** @type {NativeAccessors|null} */
let accessors = null;

/** @param {Function} ctor @param {string} key @returns {(this: any) => any} */
function getterOf(ctor, key) {
  const d = Object.getOwnPropertyDescriptor(ctor.prototype, key);
  if (!d || !d.get) throw new Error(`no native getter ${ctor.name}.${key}`);
  return d.get;
}

/** @returns {NativeAccessors} captured once, on first use */
export function nativeDom() {
  accessors ??= {
    childNodes: getterOf(Node, 'childNodes'),
    parentNode: getterOf(Node, 'parentNode'),
    firstChild: getterOf(Node, 'firstChild'),
    lastChild: getterOf(Node, 'lastChild'),
    nextSibling: getterOf(Node, 'nextSibling'),
    previousSibling: getterOf(Node, 'previousSibling'),
    children: getterOf(Element, 'children'),
    nextElementSibling: getterOf(Element, 'nextElementSibling'),
    previousElementSibling: getterOf(Element, 'previousElementSibling'),
  };
  return accessors;
}

/** @param {Node} node @returns {node is Element} */
const isElement = (node) => node.nodeType === 1;

/**
 * The parent of `node` across an OPEN or closed shadow boundary: the native parentNode, or the host when that parent is a shadow root. A drawable can sit in the open shadow
 * root of a canvas child (whatwg/html#11588: eligible when its nearest canvas ancestor in the flat tree is the canvas), so every climb from an element to its drawable,
 * its layer or its applied ancestors crosses the boundary. Slotted elements keep their light-tree parent, as before.
 * @param {Node} node @returns {Node|null}
 */
export function upFrom(node) {
  const parent = nativeDom().parentNode.call(node);
  return parent && parent.nodeType === 11 ? /** @type {ShadowRoot} */ (parent).host ?? null : parent;
}

/**
 * The drawables inside the OPEN shadow roots whose host renders in this layer (not below a nested canvas or layer), in the order of `roots`. A closed root is
 * closed-shadow-hidden from the canvas (whatwg/html#11588 at cbbed843): its drawables are not eligible. `roots` are the shadow roots the root scope knows (every one
 * attached after install, and the open ones found by its walks), so a page without shadow roots pays nothing here.
 * @param {HTMLElement} layerEl
 * @param {Iterable<Document|ShadowRoot>} roots
 * @param {Element[]} out
 */
function shadowDrawables(layerEl, roots, out) {
  for (const root of roots) {
    if (root.nodeType !== 11 || /** @type {ShadowRoot} */ (root).mode !== 'open' || !rendersIn(/** @type {ShadowRoot} */ (root).host, layerEl)) continue;
    for (const d of root.querySelectorAll('[drawable]')) if (!belongsToNestedIn(d, /** @type {ShadowRoot} */ (root))) out.push(d);
  }
}

/** True when `host` sits in `layerEl` (across shadow boundaries) and not below a nested canvas or layer. @param {Element} host @param {HTMLElement} layerEl */
export function rendersIn(host, layerEl) {
  for (let cur = /** @type {Node|null} */ (host); cur; cur = upFrom(cur)) {
    if (cur === layerEl) return true;
    if (cur.nodeType === 1 && (/** @type {Element} */ (cur).localName === 'canvas' || isLayerElement(/** @type {Element} */ (cur)))) return false;
  }
  return false;
}

/** True when `el` (a descendant of shadow root `root`) sits below a nested canvas or layer inside that root. @param {Element} el @param {ShadowRoot} root */
function belongsToNestedIn(el, root) {
  const parentOf = nativeDom().parentNode;
  for (let cur = parentOf.call(el); cur && cur !== root && cur.nodeType === 1; cur = parentOf.call(cur)) {
    const node = /** @type {Element} */ (cur);
    if (node.localName === 'canvas' || isLayerElement(node)) return true;
  }
  return false;
}

/** @param {Element} el @returns {boolean} the layer of a (nested) managed canvas: never a logical child */
export function isLayerElement(el) {
  return el.localName === MARK.LAYER_TAG && el.hasAttribute(MARK.LAYER_ATTR);
}

/**
 * True when `el` sits below a nested canvas or a nested layer on its way up to (and including) `top`: it belongs to that canvas, not to this one.
 * @param {Element} el  a descendant of `top`
 * @param {Element} top
 * @returns {boolean}
 */
function belongsToNested(el, top) {
  const parentOf = nativeDom().parentNode;
  for (let cur = parentOf.call(el); cur && cur.nodeType === 1; cur = parentOf.call(cur)) {
    const node = /** @type {Element} */ (cur);
    if (node.localName === 'canvas' || isLayerElement(node)) return true;
    if (node === top) break;
  }
  return false;
}

/**
 * Eligible drawables of a canvas in TREE order: descendants with the drawable attribute when content=drawable (then the drawables in the open shadow roots of each child's
 * subtree, shadowDrawables); every DIRECT child element when record.legacy.
 * Subtrees of nested canvases and their layers are skipped (a nested canvas manages its own children).
 * @param {Node[]} logicalChildren
 * @param {boolean} legacy
 * @param {HTMLElement} [layerEl]  with `roots`: the drawables of the open shadow roots that render in this layer come last (shadowDrawables)
 * @param {Iterable<Document|ShadowRoot>} [roots]
 * @returns {Element[]}
 */
export function collectDrawables(logicalChildren, legacy, layerEl, roots) {
  /** @type {Element[]} */
  const out = [];
  for (const child of logicalChildren) {
    if (!isElement(child) || isLayerElement(child)) continue;
    if (legacy) {
      out.push(child);
      continue;
    }
    if (child.hasAttribute('drawable')) out.push(child);
    if (child.localName === 'canvas') continue;
    for (const el of child.querySelectorAll('[drawable]')) {
      if (!belongsToNested(el, child)) out.push(el);
    }
    // a canvas in a shadow tree whose children are slots: the light-DOM elements assigned to them are its children in the flat tree (WPT shadow-dom-slot-canvas-child)
    const slots = child.localName === 'slot' ? [child] : [];
    for (const slot of child.querySelectorAll('slot')) if (!belongsToNested(slot, child)) slots.push(slot);
    for (const slot of slots) {
      for (const el of /** @type {HTMLSlotElement} */ (slot).assignedElements?.({ flatten: true }) ?? []) {
        if (el.hasAttribute('drawable')) out.push(el);
        if (el.localName !== 'canvas') for (const d of el.querySelectorAll('[drawable]')) if (!belongsToNested(d, el)) out.push(d);
      }
    }
  }
  if (!legacy && layerEl && roots) shadowDrawables(layerEl, roots, out);
  return out;
}

/**
 * Nearest inclusive ancestor of node that is an eligible drawable of this canvas, else null (stops at the layer).
 * @param {Node} node
 * @param {HTMLElement} layerEl
 * @param {ReadonlySet<Element>} drawables
 * @returns {Element|null}
 */
export function nearestDrawableOf(node, layerEl, drawables) {
  const parentOf = nativeDom().parentNode;
  /** @type {Node|null} */
  let cur = node;
  while (cur && cur !== layerEl) {
    if (isElement(cur) && drawables.has(cur)) return cur;
    /** @type {Node|null} */
    const parent = parentOf.call(cur);
    // across a shadow boundary: a drawable in an open shadow root of a canvas child, or content of a shadow tree inside a drawable
    cur = parent && parent.nodeType === 11 ? /** @type {ShadowRoot} */ (parent).host ?? null : parent;
  }
  return null;
}

/**
 * Short css-like path of el ("form#f > input.name") for UnsupportedEntry.path; climbs to the first id or six levels.
 * @param {Element} el
 * @param {Element} [stopAt]
 * @returns {string}
 */
export function cssPath(el, stopAt) {
  /** @type {string[]} */
  const parts = [];
  /** @type {Element|null} */
  let cur = el;
  while (cur && cur !== stopAt && parts.length < 6) {
    let part = cur.localName;
    if (cur.id) part += `#${cur.id}`;
    else if (cur.classList.length) part += `.${cur.classList[0]}`;
    parts.unshift(part);
    if (cur.id || cur.localName === 'body') break;
    cur = cur.parentElement;
  }
  return parts.join(' > ');
}
