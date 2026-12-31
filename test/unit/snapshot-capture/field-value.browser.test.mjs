// The value of a password field does not leave the field: the clone, and so the text of the image, holds dots (src/snapshot/capture/field-value.js).
import { test, assert, fixture } from '/test/unit/lib/t.js';
import { copyValue } from '/src/snapshot/capture/field-value.js';
import { siblingStub } from '/src/snapshot/capture/shells.js';
import { diffFraction, inkFraction, mount, rasterize, reference } from './_support.mjs';

const css = '.s{width:220px;height:90px;background:#fff}input{display:block;box-sizing:border-box;width:200px;height:30px;margin:0;padding:4px;border:1px solid #888;border-radius:0;font:16px/20px sans-serif;color:#000;background:#fff}input:invalid{background:#fdd}input:valid{background:#dfd}';

test('the picture of a password field shows the dots of the field, and its text is nowhere in the image', async () => {
  const values = ['S3cretWord', 'caff\u00e8 e\u0301 \u{1F600}\u{1F468}\u200D\u{1F469}', '\u{1F1EE}\u{1F1F9} \u{1F44D}\u{1F3FD}', '\u0308a\u0915\u094D\u0937\u093F\u1112\u1161\u11AB'];
  for (const value of values) {
    const m = mount('<div class="s" drawable><input type="password"><input type="text" value="shown"></div>', { css });
    m.layerEl.querySelector('input').value = value;
    const r = m.capture(m.request(m.layerEl.firstElementChild));
    const text = decodeURIComponent(r.url);
    for (const c of value.replace(/[ -~]/g, '')) assert.ok(!text.includes(c), `${value}: U+${c.codePointAt(0)?.toString(16)} is in the image`);
    assert.ok(!/S3cret|caff/.test(text), 'the value is not in the image');
    assert.ok(text.includes('value="shown"'), 'control: another field is copied as it is');
    const got = await rasterize(r);
    const want = await reference(`<div class="s"><input type="password" value="${value}"/><input type="text" value="shown"/></div>`, css, 220, 90);
    assert.ok(inkFraction(got) > 0.02);
    assert.ok(diffFraction(got, want) < 0.002, `${value}: ${diffFraction(got, want)}`);
    m.host.remove();
  }
});

test('what a masked field says of itself stays: empty or not, and valid or not against its pattern', () => {
  const field = (/** @type {string} */ value, pattern = '') => {
    const src = document.createElement('input');
    src.type = 'password';
    if (pattern) src.pattern = pattern;
    src.required = true;
    src.value = value;
    const clone = document.createElement('input'); // (cloneNode() would copy the value itself, too)
    for (const a of src.attributes) clone.setAttribute(a.name, a.value);
    copyValue(src, clone);
    return [src, clone];
  };
  for (const [value, pattern] of [['', ''], ['', '[a-z]+'], ['abc', ''], ['abc', '[a-z]+'], ['ABC', '[a-z]+']]) {
    const [src, clone] = field(value, pattern);
    assert.equal(clone.matches(':valid'), src.matches(':valid'), `"${value}" for "${pattern}"`);
    assert.equal(clone.value.length, value.length);
    if (value) assert.ok(clone.value !== value);
  }
  assert.equal(field('a\u{1F1EE}\u{1F1F9}')[1].value, field('\u{1F1EE}\u{1F1F9}a')[1].value, 'nor which characters are the long ones');
});

test('a password field in a frame of the page is masked too', () => {
  const m = mount('<div class="s" drawable><iframe style="width:200px;height:60px"></iframe></div>', { css });
  const doc = m.layerEl.querySelector('iframe').contentDocument;
  doc.body.innerHTML = '<input type="password"><input type="text">';
  doc.querySelector('input').value = 'S3cretWord';
  doc.querySelectorAll('input')[1].value = 'shown';
  let text = m.capture(m.request(m.layerEl.firstElementChild)).url;
  for (let i = 0; i < 4 && /%[0-9a-f]{2}/i.test(text); i += 1) text = text.replace(/%[0-9a-f]{2}/gi, (c) => String.fromCharCode(parseInt(c.slice(1), 16))); // (an image in an image)
  assert.ok(text.includes('shown'), 'control: the frame is drawn');
  assert.ok(!text.includes('S3cretWord'));
});

test('a password written in the HTML is masked where the field is only a stand-in: hidden, out of view, a sibling, in an SVG the drawable refers to', () => {
  const pass = (/** @type {string} */ more = '') => `<input type="password" value="S3cretWord" ${more}>`;
  fixture(`<svg width="0" height="0"><g id="far-drawing"><foreignObject width="20" height="20"><div id="far-box">${pass()}</div></foreignObject></g></svg>`);
  for (const [what, html] of [['hidden', pass('hidden')], ['display:none', pass('style="display:none"')], ['shown', pass()], ['in a <use>', '<svg width="20" height="20"><use href="#far-drawing"></use></svg>']]) {
    const m = mount(`<div class="s" drawable><i>marker</i>${html}</div>`, { css });
    const field = m.layerEl.querySelector('input');
    if (field) field.value = 'Oth3rWord';
    const text = decodeURIComponent(m.capture(m.request(m.layerEl.firstElementChild)).url);
    assert.ok(text.includes('marker') && text.includes(field ? 'type="password"' : 'far-box'), `control: ${what} is in the image`);
    assert.ok(!/S3cretWord|Oth3rWord/.test(text), what);
    if (field) assert.deepEqual([field.value, field.defaultValue], ['Oth3rWord', 'S3cretWord'], 'the page keeps its own');
    m.host.remove();
  }
  const field = /** @type {HTMLInputElement} */ (fixture(pass('pattern="[a-z]+"')).querySelector('input'));
  const stub = /** @type {HTMLInputElement} */ (siblingStub(document.implementation.createHTMLDocument(''), field));
  assert.ok(!stub.outerHTML.includes('S3cretWord'), stub.outerHTML);
  assert.equal(stub.matches(':invalid'), field.matches(':invalid'), 'a sibling selector gets the same answer');
});

test('a stand-in of a password field holds the typed value nowhere, not even in its own `value` (importNode() copies it)', () => {
  for (const [attr, valid] of [['', true], ['value="S3cretWord"', true], ['pattern="[a-z]+"', false], ['value="S3cretWord" pattern="[A-Z].*"', true]]) {
    const field = /** @type {HTMLInputElement} */ (fixture(`<input type="password" ${attr}>`).querySelector('input'));
    field.value = 'Oth3rWord';
    const inert = document.implementation.createHTMLDocument('');
    assert.equal(/** @type {HTMLInputElement} */ (inert.importNode(field, false)).value, 'Oth3rWord', 'control: a plain copy has it');
    const stub = /** @type {HTMLInputElement} */ (siblingStub(inert, field));
    assert.equal(stub.value, '\u2022'.repeat(9), String(attr));
    assert.ok(!/S3cretWord|Oth3rWord/.test(stub.outerHTML + stub.defaultValue), stub.outerHTML);
    assert.equal(stub.hasAttribute('value'), field.hasAttribute('value'), 'a `[value]` selector gets the same answer');
    assert.deepEqual([stub.matches(':valid'), field.matches(':valid')], [valid, valid]);
    assert.equal(field.value, 'Oth3rWord', 'the page keeps its own');
  }
});
