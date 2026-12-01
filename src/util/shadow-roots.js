/**
 * The shadow root of an element, including a CLOSED one that the polyfill saw being attached (live/root-scope.js records every root that attachShadow returns after
 * install). Element.shadowRoot is null for a closed root, so the snapshot cloned the host's light children instead of what it renders (a web component with
 * `mode: 'closed'` was drawn wrong), and changes inside it repainted nothing. A closed root attached before install, or by the parser (declarative
 * `<template shadowrootmode="closed">`), stays out of reach of any script outside it.
 * Module: util (leaf).
 */

/** @type {WeakMap<Element, ShadowRoot>} host -> its closed shadow root */
const closed = new WeakMap();

/** @param {ShadowRoot} root  a root returned by attachShadow */
export function rememberShadowRoot(root) {
  if (root.mode === 'closed') closed.set(root.host, root);
}

/** @param {Element} el @returns {ShadowRoot|null} its open shadow root, or the closed one recorded by rememberShadowRoot */
export function shadowRootOf(el) {
  return el.shadowRoot ?? closed.get(el) ?? null;
}
