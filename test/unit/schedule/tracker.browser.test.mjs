import { test, assert, frames, microtasks, sleep } from '/test/unit/lib/t.js';
import { createRig } from './_dom.js';
import { createInteractionTracker } from '/src/schedule/observers/interaction-tracker.js';
import { createCapture } from '/src/snapshot/capture/capture.js';

const PAGE = '<div drawable id="d" style="width:200px"><div id="card" class="card"><button id="b1" class="btn">one</button><button id="b2" class="btn">two</button></div><input id="in" style="width:100px"><textarea id="ta"></textarea></div>';

function setup(t, css = '.btn:hover{color:red}.btn:active{color:blue}') {
  const style = document.createElement('style');
  style.textContent = css;
  document.head.append(style);
  const rig = createRig({ html: PAGE });
  const tracker = createInteractionTracker(rig.env, createCapture(rig.env));
  tracker.attach(rig.record);
  const changes = [];
  tracker.onChange(c => changes.push({ kind: c.kind, n: c.elements.length }));
  t.cleanup(() => { tracker.dispose(); style.remove(); });
  const $ = id => rig.layerEl.querySelector('#' + id);
  const fire = (el, type, init = {}) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, ...init }));
  return { ...rig, tracker, changes, $, fire, style };
}

test('hover chain: pointerover builds target + ancestors inside the layer; pointerout to outside clears it; snapshot is immutable per state', async t => {
  const s = setup(t);
  s.fire(s.$('b1'), 'pointerover');
  const snap = s.tracker.snapshot();
  assert.deepEqual([...snap.hover].map(e => e.id).sort(), ['b1', 'card', 'd']);
  assert.equal(s.tracker.snapshot(), snap, 'cached while nothing changed');
  s.fire(s.$('b1'), 'pointerout', { relatedTarget: s.$('b2') });
  assert.equal(s.tracker.snapshot(), snap, 'moving inside the layer does not clear');
  s.fire(s.$('b2'), 'pointerover');
  const moved = s.tracker.snapshot();
  assert.notEqual(moved, snap);
  assert.deepEqual([...moved.hover].map(e => e.id).sort(), ['b2', 'card', 'd']);
  assert.deepEqual([...snap.hover].map(e => e.id).sort(), ['b1', 'card', 'd'], 'an old snapshot never changes');
  s.fire(s.$('b2'), 'pointerout', { relatedTarget: document.body });
  assert.equal(s.tracker.snapshot().hover.size, 0);
});

test('a finger does not hover: the pointerover / pointerout of a touch contact change no hover chain and publish no damage (a mouse still does)', async t => {
  const s = setup(t);
  s.fire(s.$('b1'), 'pointerover', { pointerType: 'touch' });
  assert.equal(s.tracker.snapshot().hover.size, 0, 'Chrome and Mobile Safari match no :hover while a finger rests or pans');
  assert.equal(s.sink.damage.length, 0, 'no rebuild of the chain (it covered every scroller on it and dropped its scroll pages at each gesture)');
  s.fire(s.$('b1'), 'pointerout', { pointerType: 'touch', relatedTarget: document.body });
  assert.equal(s.sink.damage.length, 0);
  s.fire(s.$('b1'), 'pointerover', { pointerType: 'mouse' });
  assert.deepEqual([...s.tracker.snapshot().hover].map(e => e.id).sort(), ['b1', 'card', 'd']);
  s.fire(s.$('b1'), 'pointerout', { pointerType: 'touch', relatedTarget: document.body });
  assert.equal(s.tracker.snapshot().hover.size, 3, 'a touch leaving does not end the hover of the mouse');
  assert.deepEqual(s.sink.causes(), ['hover']);
});

test('a tap hovers like a native tap: the tapped chain stays :hover after the finger lifts, a pan (pointercancel) changes nothing, a tap elsewhere ends it', async t => {
  const s = setup(t);
  const tap = (el) => { s.fire(el, 'pointerover', { pointerType: 'touch' }); s.fire(el, 'pointerdown', { pointerType: 'touch' }); s.fire(el, 'pointerup', { pointerType: 'touch' }); s.fire(el, 'pointerout', { pointerType: 'touch', relatedTarget: document.body }); };
  tap(s.$('b1'));
  assert.deepEqual([...s.tracker.snapshot().hover].map(e => e.id).sort(), ['b1', 'card', 'd'], 'after a tap the tapped element matches :hover (a CSS :hover menu opens on a tap)');
  s.sink.clear();
  s.fire(s.$('b2'), 'pointerover', { pointerType: 'touch' });
  s.fire(s.$('b2'), 'pointerdown', { pointerType: 'touch' });
  s.fire(s.$('b2'), 'pointercancel', { pointerType: 'touch' });
  s.fire(s.$('b2'), 'pointerout', { pointerType: 'touch', relatedTarget: document.body });
  assert.deepEqual([...s.tracker.snapshot().hover].map(e => e.id).sort(), ['b1', 'card', 'd'], 'a pan does not move the hover');
  assert.ok(!s.sink.causes().includes('hover'), 'and publishes no hover damage (the scroll pages stay)');
  tap(s.$('b2'));
  assert.deepEqual([...s.tracker.snapshot().hover].map(e => e.id).sort(), ['b2', 'card', 'd'], 'the next tap moves it');
  document.body.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }));
  assert.equal(s.tracker.snapshot().hover.size, 0, 'a tap outside the canvas ends it');
});

test('hover damage is published only when a rule uses :hover, as a reach rect of the changed elements', async t => {
  const s = setup(t);
  s.fire(s.$('b1'), 'pointerover');
  assert.deepEqual(s.sink.causes(), ['hover']);
  assert.equal(s.sink.damage[0].drawable.id, 'd');
});

test('paint-only :hover rules: an element hovered for the first time damages its own reach, not an ancestor; a rule that changes a box keeps the bound', async t => {
  const move = (s) => { s.fire(s.$('b1'), 'pointerover'); s.sink.clear(); s.fire(s.$('b2'), 'pointerover'); return s.sink.damage.find((d) => d.cause === 'hover')?.rect; };
  const paint = setup(t, '.btn:hover{color:red;background:#eee}');
  const r = move(paint);
  const b1 = paint.layer.frameRect(paint.$('b1')), b2 = paint.layer.frameRect(paint.$('b2'));
  const card = paint.layer.frameRect(paint.$('card'));
  assert.ok(r && r.x <= b1.x && r.x + r.width >= b2.x + b2.width && r.height < card.height + 48 + 1 && r.width < 200, `the two buttons' reach (${JSON.stringify(r)})`);
  const box = setup(t, '.btn:hover{padding:4px}');
  const rb = move(box);
  assert.ok(rb === null || rb.width >= 200, `a :hover rule that sets a box property: b2 is new, bounded by an ancestor or the drawable (${JSON.stringify(rb)})`);
});

test('without a :hover rule hover damage is skipped, but onChange listeners and the snapshot still follow the pointer', async t => {
  const noRule = setup(t, '.btn{color:red}');
  noRule.fire(noRule.$('b1'), 'pointerover');
  assert.equal(noRule.sink.damage.length, 0, 'no :hover rule, no damage');
  assert.equal(noRule.changes.length, 1, 'but onChange listeners are told');
  assert.equal(noRule.tracker.snapshot().hover.has(noRule.$('b1')), true);
});

test('the :hover usage comes from capture\'s CssBundle and follows its stylesheet epoch (a rule added later turns damage on)', async t => {
  const style = document.createElement('style');
  document.head.append(style);
  t.cleanup(() => style.remove());
  const rig = createRig({ html: PAGE });
  const capture = createCapture(rig.env);
  const tracker = createInteractionTracker(rig.env, capture);
  tracker.attach(rig.record);
  t.cleanup(() => tracker.dispose());
  const b = rig.layerEl.querySelector('#b1');
  b.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
  assert.equal(rig.sink.damage.length, 0);
  b.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body }));
  style.textContent = '.btn:hover{color:red}';
  capture.invalidateStyles();
  rig.sink.clear();
  b.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
  assert.equal(rig.sink.causes().includes('hover'), true);
});

test('a :hover rule counts only where it can match: one for an element outside the drawable publishes no damage, one inside does (positive control), and so does an ancestor hover outside it', async t => {
  const outside = document.createElement('nav');
  outside.innerHTML = '<button class="chip">chip</button>';
  document.body.append(outside);
  t.cleanup(() => outside.remove());
  const hover = (s) => { s.sink.clear(); s.fire(s.$('b1'), 'pointerover'); s.fire(s.$('b2'), 'pointerover'); s.fire(s.$('b2'), 'pointerout', { relatedTarget: document.body }); return s.sink.causes().filter((c) => c === 'hover').length; };
  const chip = setup(t, 'nav .chip:hover{color:red}');
  assert.equal(hover(chip), 0, 'the page\'s own menu has a :hover rule; the drawn form has nothing it can match: no rebuild while the pointer crosses it');
  assert.equal(chip.changes.filter((c) => c.kind === 'hover').length, 3, 'the hover chain itself still follows (listeners, the snapshot)');
  chip.tracker.dispose();
  const inside = setup(t, 'nav .chip:hover{color:red} .card:hover .btn{color:blue}');
  assert.ok(hover(inside) > 0, 'a rule that matches inside the drawable counts (positive control)');
  inside.tracker.dispose();
  const ancestor = setup(t, 'body:hover .btn{color:blue}');
  assert.ok(hover(ancestor) > 0, 'an ancestor hover outside the drawable (body:hover .btn) counts for the .btn inside');
  ancestor.tracker.dispose();
  const negated = setup(t, 'nav .chip:not(:hover){color:red}');
  assert.ok(hover(negated) > 0, 'a :hover the neutral form cannot stand for (inside :not) makes every hover change count');
});

test('an :active rule counts only where it can match, as :hover: a press publishes no damage for a rule outside the drawable, nor for one that looks at none of the pressed elements', async t => {
  const press = (css, id = 'b1') => {
    const s = setup(t, css);
    s.fire(s.$(id), 'pointerdown');
    document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    const n = s.sink.causes().filter((c) => c === 'active').length;
    assert.equal(s.changes.filter((c) => c.kind === 'active').length, 2, `${css}: the active chain follows whatever the rules`);
    s.tracker.dispose();
    s.style.remove();
    return n;
  };
  // Safari draws its own buttons pressed, without any rule: the elements pressed here are not buttons
  assert.equal(press('nav .chip:active{color:red}', 'card'), 0, 'the page\'s own button has an :active rule: a press in the drawn form changes nothing');
  assert.equal(press('.btn:active{color:red}', 'card'), 0, 'a rule for the buttons of the drawable: a press beside them changes nothing');
  assert.ok(press('.btn:active{color:red}') > 0, 'a press on one does (positive control)');
  assert.ok(press('.card:active .btn{color:red}') > 0, 'a rule that looks at an ancestor of the pressed element');
  assert.ok(press('body:active .btn{color:red}', 'card') > 0, 'a rule that looks at the page around the canvas');
  assert.ok(press('.btn:not(:active){color:red}', 'card') > 0, 'a rule no neutral form stands for: every press counts');
});

test('without the query side of options.selectorBridge every :hover and :active change counts (`matches` cannot see `canvas > .x`)', async t => {
  for (const [type, state] of [['pointerover', 'hover'], ['pointerdown', 'active']]) {
    const s = setup(t, `canvas > #d:${state}{color:red}`);
    s.env.options.selectorBridge = 'off';
    s.fire(s.$('card'), type);
    assert.ok(s.sink.causes().includes(state), state);
    document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    s.tracker.dispose();
    s.style.remove();
  }
});

test('a drawable moved to another canvas of the page is asked again: a "no match" under the first canvas does not outlive the move (both canvases have the same stylesheets)', async t => {
  const s = setup(t, '.hot .btn:hover{color:red}');
  const other = createRig();
  other.layerEl.classList.add('hot');
  s.tracker.attach(other.record);
  const mutation = (record) => s.bus.emit('damage', { record, drawable: null, rect: null, cause: 'mutation', t: performance.now() });
  mutation(s.record); // an earlier change of the first canvas: both canvases have then seen one mutation when the drawable is hovered again
  const b = s.$('b1');
  s.fire(b, 'pointerover');
  s.fire(b, 'pointerout', { relatedTarget: document.body });
  assert.ok(!s.sink.causes().includes('hover'), 'nothing above the first canvas is .hot');
  other.layerEl.append(s.$('d'));
  mutation(s.record);
  mutation(other.record);
  s.sink.clear();
  s.fire(b, 'pointerover');
  assert.deepEqual(s.sink.damage.filter((d) => d.cause === 'hover').map((d) => d.record === other.record), [true], 'under .hot the rule matches: the second canvas is repainted');
});

test('a "no match" is asked again after a mutation of the canvas subtree: an element given a class a :hover rule matches is then repainted on hover', async t => {
  const s = setup(t, '.later:hover{color:red}');
  s.fire(s.$('b1'), 'pointerover');
  s.fire(s.$('b1'), 'pointerout', { relatedTarget: document.body });
  assert.ok(!s.sink.causes().includes('hover'), 'no .later in the drawable yet');
  s.$('b2').classList.add('later');
  s.bus.emit('damage', { record: s.record, drawable: s.$('d'), rect: null, cause: 'mutation', t: performance.now() });
  s.sink.clear();
  s.fire(s.$('b2'), 'pointerover');
  assert.ok(s.sink.causes().includes('hover'), 'the match is asked again after the mutation');
  s.fire(s.$('b2'), 'pointerout', { relatedTarget: document.body });
  s.$('b2').classList.remove('later');
  s.$('b1').classList.add('later');
  s.sink.clear();
  s.fire(s.$('b1'), 'pointerover');
  assert.ok(s.sink.causes().includes('hover'), 'a "yes" is kept (at worst one rebuild too many)');
});

test('a :hover that counts only together with another state is repainted when the hover ends with that state kept, in both orders (:focus, :focus-visible, :focus-within, :active)', async t => {
  const leave = (s, el) => s.fire(el, 'pointerout', { relatedTarget: document.body });
  // negative control: with a :hover rule only for an element outside the drawable, the same states repaint nothing on hover (each case removes its stylesheet)
  const outside = document.createElement('nav');
  outside.innerHTML = '<button class="chip">chip</button>';
  document.body.append(outside);
  t.cleanup(() => outside.remove());
  const c = setup(t, 'nav .chip:hover:focus{color:red} nav:focus-within .chip:hover{color:red}');
  c.fire(c.$('b1'), 'pointerover');
  c.$('b1').focus();
  c.sink.clear();
  leave(c, c.$('b1'));
  c.fire(c.$('b2'), 'pointerover');
  assert.ok(!c.sink.causes().includes('hover'), 'a :hover:focus rule for the page\'s own menu still counts for no hover in the drawn form');
  c.$('b1').blur();
  c.tracker.dispose();
  c.style.remove();
  const cases = [
    ['.btn:hover:focus{background:red}', (s) => s.$('b1').focus(), (s) => s.$('b1').blur()],
    ['.btn:hover:focus-visible{background:red}', (s) => s.$('b1').focus(), (s) => s.$('b1').blur()],
    ['.card:focus-within .btn:hover{background:red}', (s) => s.$('b2').focus(), (s) => s.$('b2').blur()],
    ['.btn:hover:active{background:red}', (s) => s.fire(s.$('b1'), 'pointerdown'), () => document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))],
  ];
  for (const [css, on, off] of cases) {
    // the auditor's order: the mouse enters first (the rule cannot match yet: nothing to repaint), the state comes on, the mouse leaves with the state kept
    const a = setup(t, css);
    a.fire(a.$('b1'), 'pointerover');
    on(a);
    a.sink.clear();
    leave(a, a.$('b1'));
    assert.ok(a.sink.causes().includes('hover'), `${css}: hover then state, the hover that ends with the state kept is repainted`);
    off(a);
    a.tracker.dispose();
    a.style.remove();
    // the other order: the state first, then the hover comes and goes
    const b = setup(t, css);
    on(b);
    b.sink.clear();
    b.fire(b.$('b1'), 'pointerover');
    assert.ok(b.sink.causes().includes('hover'), `${css}: state then hover, the hover is repainted`);
    b.sink.clear();
    leave(b, b.$('b1'));
    assert.ok(b.sink.causes().includes('hover'), `${css}: state then hover, the hover that ends is repainted`);
    off(b);
    b.tracker.dispose();
    b.style.remove();
  }
});

test('setMappedPress activates the mapped element without hovering it; mappedTarget reports the mapped hover; a finger tap outside the canvas ends a mapped hover', async t => {
  const s = setup(t);
  s.fire(s.$('b1'), 'pointerdown', { pointerType: 'touch' });
  s.tracker.setMappedPress(s.record, s.$('b2'));
  assert.equal(s.tracker.snapshot().active.has(s.$('b2')), true, 'the press activates b2');
  assert.equal(s.tracker.snapshot().hover.size, 0, 'and hovers nothing');
  s.fire(document.body, 'pointerup', { pointerType: 'touch' });
  s.tracker.setMappedPress(s.record, s.$('b1'));
  assert.equal(s.tracker.snapshot().active.size, 0, 'no press in progress: nothing to activate');
  s.tracker.setMappedTarget(s.record, s.$('b2'));
  assert.equal(s.tracker.mappedTarget(s.record), s.$('b2'));
  document.body.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }));
  assert.equal(s.tracker.snapshot().hover.size, 0, 'a tap outside the canvas ends the hover the effect set');
  assert.equal(s.tracker.mappedTarget(s.record), null);
});

test('without a capture every pseudo-class counts as used, and a throwing capture is reported and treated the same', async t => {
  const rig = createRig({ html: PAGE });
  const b = rig.layerEl.querySelector('#b1');
  const plain = createInteractionTracker(rig.env);
  plain.attach(rig.record);
  t.cleanup(() => plain.dispose());
  b.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
  assert.deepEqual(rig.sink.causes(), ['hover']);
  plain.dispose();
  rig.sink.clear();
  const broken = createInteractionTracker(rig.env, /** @type {any} */ ({ resources: {}, cssBundle() { throw new Error('css exploded'); } }));
  broken.attach(rig.record);
  t.cleanup(() => broken.dispose());
  b.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
  assert.deepEqual(rig.sink.causes(), ['hover']);
  assert.ok(rig.reporter.errors.some(([err, where]) => where === 'tracker.pseudo' && /css exploded/.test(err.message)));
});

test('active chain follows pointerdown until pointerup anywhere in the document; Space activates a focused button', async t => {
  const s = setup(t);
  s.fire(s.$('b1'), 'pointerdown');
  assert.deepEqual([...s.tracker.snapshot().active].map(e => e.id).sort(), ['b1', 'card', 'd']);
  assert.ok(s.sink.causes().includes('active'));
  s.fire(document.body, 'pointerup');
  assert.equal(s.tracker.snapshot().active.size, 0);
  s.$('b2').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: ' ' }));
  assert.equal(s.tracker.snapshot().active.has(s.$('b2')), true);
  document.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: ' ' }));
  assert.equal(s.tracker.snapshot().active.size, 0);
  s.$('in').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: ' ' }));
  assert.equal(s.tracker.snapshot().active.size, 0, 'a text input is not pressable');
});

test('setMappedTarget: hover and active follow the mapped element, native events are ignored while mapped, null restores the native target', async t => {
  const s = setup(t);
  s.fire(s.$('b1'), 'pointerover');
  s.tracker.setMappedTarget(s.record, s.$('b2'));
  assert.deepEqual([...s.tracker.snapshot().hover].map(e => e.id).sort(), ['b2', 'card', 'd']);
  s.fire(s.$('b1'), 'pointerover');
  assert.equal(s.tracker.snapshot().hover.has(s.$('b1')), false, 'native hit ignored');
  s.fire(s.$('b1'), 'pointerdown');
  assert.equal(s.tracker.snapshot().active.has(s.$('b2')), true, 'the press lands on the mapped element');
  assert.equal(s.tracker.snapshot().active.has(s.$('b1')), false);
  s.fire(document.body, 'pointerup');
  s.tracker.setMappedTarget(s.record, null);
  assert.equal(s.tracker.snapshot().hover.has(s.$('b1')), true, 'back to the native target');
  assert.equal(s.tracker.snapshot().hover.has(s.$('b2')), false);
});

test('a mapped target set right after a native pointerdown re-targets that press (the interposer runs second)', async t => {
  const s = setup(t);
  s.fire(s.$('b1'), 'pointerdown');
  s.tracker.setMappedTarget(s.record, s.$('b2'));
  assert.equal(s.tracker.snapshot().active.has(s.$('b2')), true);
  assert.equal(s.tracker.snapshot().active.has(s.$('b1')), false);
});

test('focus: focusin sets snapshot.focus/focusVisible and publishes focus damage in the control; focusout clears; damage is not pseudo-gated', async t => {
  const s = setup(t, '.x{}');
  s.$('in').focus();
  await frames(1);
  const snap = s.tracker.snapshot();
  assert.equal(snap.focus, s.$('in'));
  assert.equal(snap.focusVisible, true, 'text input always shows the ring');
  assert.ok(s.sink.causes().includes('focus'));
  s.$('in').blur();
  assert.equal(s.tracker.snapshot().focus, null);
  s.$('b1').focus();
  assert.equal(s.tracker.snapshot().focus, s.$('b1'));
  s.$('in').focus();
  assert.equal(s.tracker.snapshot().focus, s.$('in'), 'moving focus inside the layer ends with the new control');
});

test('caret blink: runs only while a text control is focused, toggles caretVisible every 530 ms and publishes caret damage; a key restarts it solid', async t => {
  if (!document.hasFocus()) { console.warn('document has no focus in this runner: blink is skipped by design'); }
  const s = setup(t, '.x{}');
  s.$('b1').focus();
  await sleep(700);
  assert.equal(s.sink.causes().includes('caret'), false, 'no blink on a button');
  s.$('in').focus();
  if (!document.hasFocus()) return;
  s.sink.clear();
  await sleep(1200);
  const carets = s.sink.damage.filter(d => d.cause === 'caret');
  assert.ok(carets.length >= 1 && carets.length <= 3, `caret damages in 1.2 s: ${carets.length}`);
  assert.equal(s.sink.damage.every(d => d.drawable.id === 'd' && d.rect), true);
  const before = s.changes.filter(c => c.kind === 'caret').length;
  assert.equal(before, carets.length);
  s.$('in').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'a' }));
  assert.equal(s.tracker.snapshot().caretVisible, true);
  s.$('in').blur();
  s.sink.clear();
  await sleep(700);
  assert.equal(s.sink.causes().includes('caret'), false, 'the timer stops with the focus');
}, { timeout: 6000 });

test('no wheel, mousewheel or touch listener and no pointermove listener is ever added by the tracker', async t => {
  const seen = [];
  const original = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, ...rest) { seen.push(type); return original.call(this, type, ...rest); };
  t.cleanup(() => { EventTarget.prototype.addEventListener = original; });
  setup(t);
  assert.ok(seen.includes('pointerover') && seen.includes('focusin'), 'positive control: the spy sees the tracker');
  const bad = seen.filter(type => /^(wheel|mousewheel|touch.*|pointermove)$/.test(type));
  assert.deepEqual(bad, []);
});

test('detach forgets the record: no more events, chains cleared, timers stopped', async t => {
  const s = setup(t);
  s.fire(s.$('b1'), 'pointerover');
  s.tracker.detach(s.record);
  assert.equal(s.tracker.snapshot().hover.size, 0);
  s.sink.clear();
  s.fire(s.$('b2'), 'pointerover');
  assert.equal(s.tracker.snapshot().hover.size, 0);
  assert.equal(s.sink.damage.length, 0);
});
