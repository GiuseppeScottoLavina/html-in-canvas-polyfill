/**
 * A script write to the state of a form control -> damage of the control.
 * Module: schedule (src/schedule/observers/*).
 *
 * The value of a field or slider, the checkedness of a checkbox or radio and the selected option of a select are IDL state that reflects no attribute: `range.value = '30'`
 * changes the control's pixels (natively the control is repainted) but no MutationObserver record, no event and no other damage announces it. Without this observer such a
 * control was repainted only when some other damage happened to cover it, so a slider set by script could keep its old thumb next to the new one (a two-thumb slider).
 * The setters and the methods that write that state are wrapped through the ledger: a write that changed the state queues the control, and one microtask later (after the
 * script's synchronous work: one layout read per batch, like a MutationObserver callback) each queued control is damaged like an attribute change of it (the rect memory's
 * reach: a control whose box changed size, `field-sizing: content`, repaints the whole drawable). A radio that gets checked unchecks the others of its group, an option
 * that gets selected repaints its select and `form.reset()` repaints the form. Writes that leave the state as it was (a framework that sets the same value again) damage nothing.
 * Two changes by the user announce themselves on another element, or not at all: a radio that a choice switches off (the `input` event is that of the new choice) and a form
 * cleared by its reset button (it does not call `form.reset()`, and a `reset` event does not leave its shadow tree: the click on the button does).
 */

import { createDamageBatch, getRectMemory } from './damage-rect.js';

/** @typedef {import('../../contracts/types.js').CanvasRecord} CanvasRecord */
/** @typedef {import('../../contracts/types.js').HicEnv} HicEnv */
/** @typedef {import('../../contracts/types.js').PatchLedger} PatchLedger */

/** @param {any} el @returns {unknown} */
const valueOf = (el) => el.value;
/** setters per constructor: [property, the state the write may change] */
const SETTERS = /** @type {const} */ ([
  ['HTMLInputElement', [['value', valueOf], ['valueAsNumber', valueOf], ['valueAsDate', valueOf], ['checked', (/** @type {any} */ el) => el.checked], ['indeterminate', (/** @type {any} */ el) => el.indeterminate]]],
  ['HTMLTextAreaElement', [['value', valueOf]]],
  ['HTMLSelectElement', [['value', (/** @type {any} */ el) => el.selectedIndex], ['selectedIndex', (/** @type {any} */ el) => el.selectedIndex]]],
  ['HTMLOptionElement', [['selected', (/** @type {any} */ el) => el.selected]]],
]);
/** methods per constructor that write the value */
const METHODS = /** @type {const} */ ([['HTMLInputElement', ['stepUp', 'stepDown', 'setRangeText']], ['HTMLTextAreaElement', ['setRangeText']]]);

/**
 * @param {HicEnv} env
 * @param {PatchLedger} ledger
 * @returns {() => void}
 */
export function observeControlState(env, ledger) {
  const win = /** @type {any} */ (env.window);
  const memory = getRectMemory(env);
  /** @type {Set<Element>} */
  const queued = new Set();
  let stopped = false;

  /** @param {Element} el */
  const changed = (el) => {
    if (stopped || !el.isConnected) return;
    if (queued.size === 0) queueMicrotask(flush);
    queued.add(el);
  };

  for (const [ctor, keys] of SETTERS) {
    const proto = win[ctor]?.prototype;
    for (const [key, read] of keys) {
      const d = proto && Object.getOwnPropertyDescriptor(proto, key);
      if (!d?.set) continue;
      const set = d.set;
      ledger.define(proto, key, { ...d, set: /** @this {any} */ function (/** @type {unknown} */ value) { const before = read(this); set.call(this, value); if (!Object.is(read(this), before)) changed(this); } });
    }
  }
  for (const [ctor, keys] of METHODS) {
    const proto = win[ctor]?.prototype;
    for (const key of keys) {
      if (typeof proto?.[key] !== 'function') continue;
      ledger.wrap(proto, key, (original) => /** @this {any} */ function (/** @type {unknown[]} */ ...args) {
        const before = this.value;
        const result = Reflect.apply(original, this, args);
        if (this.value !== before) changed(this);
        return result;
      });
    }
  }
  if (typeof win.HTMLFormElement?.prototype?.reset === 'function') {
    ledger.wrap(win.HTMLFormElement.prototype, 'reset', (original) => /** @this {any} */ function (/** @type {unknown[]} */ ...args) {
      const result = Reflect.apply(original, this, args);
      changed(this);
      return result;
    });
  }

  /** the choice of a radio by the user: its group is damaged before the canvas serves the event (this listener comes first), so one build draws both marks @param {Event} ev */
  const onChoice = (ev) => {
    const el = /** @type {any} */ (ev.composedPath()[0]);
    if (el?.localName === 'input' && el.type === 'radio') changed(el);
  };
  /** @param {Event} ev */
  const onReset = (ev) => {
    const button = /** @type {any} */ (ev.composedPath().find((/** @type {any} */ n) => (n.localName === 'button' || n.localName === 'input') && n.type === 'reset'));
    const form = button?.form;
    // the values change after the event: a task later (a cancelled reset costs one build)
    if (form) win.setTimeout(() => changed(form), 0);
  };
  const capture = { capture: true, passive: true };
  win.addEventListener('input', onChoice, capture);
  win.addEventListener('click', onReset, capture);

  /** @param {Element} el @returns {Element[]} the elements whose pixels the write changed */
  function affected(el) {
    const any = /** @type {any} */ (el);
    if (el.localName === 'option') { const select = el.closest('select'); return select ? [select] : []; }
    // the whole form (a mark or a label may follow the state of a control) and its controls: a form can lie around the canvas, or a control elsewhere
    if (el.localName === 'form') return [el, ...any.elements];
    if (el.localName !== 'input' || any.type !== 'radio' || !any.name) return [el];
    // the other radios of the group (same name, same form owner, same tree) lose their checkedness
    const scope = el.getRootNode();
    return Array.from(/** @type {ParentNode} */ (scope).querySelectorAll('input[type=radio i]')).filter((r) => /** @type {any} */ (r).name === any.name && /** @type {any} */ (r).form === any.form);
  }

  function flush() {
    // (nothing is queued once stopped: the disposer empties the queue)
    const list = [...queued].filter((el) => el.isConnected).flatMap(affected);
    queued.clear();
    for (const record of env.registry.all()) {
      const layer = record.layer;
      if (record.state !== 'active' || !layer) continue;
      const batch = createDamageBatch();
      for (const el of list) {
        // a control in a shadow tree inside a drawable: the clone flattens the tree, the whole drawable is repainted (as mutation-observer.js does)
        /** @type {Element|null} */
        let cur = el;
        let drawable = null;
        while (cur && !(drawable = layer.nearestDrawable(cur))) cur = /** @type {ShadowRoot} */ (cur.getRootNode()).host ?? null;
        if (drawable) batch.add(drawable, cur === el ? memory.reach(layer, el) : null);
      }
      batch.flush((drawable, rect) => env.scheduler.damage(record, 'mutation', drawable, rect));
    }
  }

  return () => {
    stopped = true;
    queued.clear();
    win.removeEventListener('input', onChoice, capture);
    win.removeEventListener('click', onReset, capture);
  };
}
