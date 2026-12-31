// Content of a page that tries to turn the polyfill against it: names that take the place of the platform's (DOM clobbering), a polluted Object.prototype, handlers under a CSP.
import { test, assert, fixture } from '/test/unit/lib/t.js';
import { createLoad } from '/src/api/loader.js';
import { getEventHandler } from '/src/api/paint-event.js';
import { currentScript } from '/src/util/current-script.js';

test('currentScript: an element named "currentScript" does not take the place of the running script', async (t) => {
  fixture('<img name="currentScript" alt="">');
  assert.equal(/** @type {any} */ (document.currentScript)?.localName, 'img', 'control: the page can take the property over');
  assert.equal(currentScript(), null, 'no classic script runs here');
  const w = /** @type {any} */ (window);
  w.__read = currentScript;
  t.cleanup(() => { delete w.__read; delete w.__got; });
  const script = document.createElement('script');
  script.textContent = 'window.__got = window.__read()';
  document.body.append(script);
  assert.equal(w.__got, script);
  script.remove();
});

test('the loader takes its options from the caller, never from Object.prototype', async (t) => {
  const P = /** @type {any} */ (Object.prototype);
  const evil = { core: 'https://evil.test/x.js', engines: false, bridge: false, nonce: 'n', timeout: 0, install: { mode: 'no such mode' }, mode: 'no such mode' };
  t.cleanup(() => { for (const k of Object.keys(evil)) delete P[k]; });
  /** @type {any[]} */ const got = [];
  const load = (/** @type {object} */ more, /** @type {object} */ install = {}) => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    t.cleanup(() => frame.remove());
    const fetcher = { check() {}, fetch: async (/** @type {any} */ _w, /** @type {any} */ need, /** @type {any} */ o) => { got.push([need.engines, o.core, o.nonce, o.timeout]); return /** @type {any} */ ({ install: (/** @type {any} */ i) => ({ mode: 'polyfill', asked: i.mode }) }); } };
    return createLoad(fetcher)({ install: { window: /** @type {any} */ (frame.contentWindow), forcePolyfill: true, ...install }, ...more });
  };
  const engines = !/Chrome/.test(navigator.userAgent);
  Object.assign(P, evil);
  const plain = await load({});
  const own = await load({ core: '/own.js', nonce: 'mine', timeout: 5000 }, { mode: 'auto' });
  for (const k of Object.keys(evil)) delete P[k];
  assert.deepEqual([plain.status, /** @type {any} */ (plain.installed).asked], ['polyfill', undefined], String(plain.reason));
  assert.deepEqual([own.status, /** @type {any} */ (own.installed).asked], ['polyfill', 'auto'], String(own.reason));
  assert.deepEqual(got, [[engines, undefined, undefined, undefined], [engines, '/own.js', 'mine', 5000]]);
});

/** A canvas with an `onpaint` attribute in a document with a CSP of its own, and what its handler gives. @param {any} t @param {string} csp @param {string} code */
async function handlerUnder(t, csp, code) {
  const frame = document.createElement('iframe');
  frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="${csp}"><canvas title="the canvas" id="c"></canvas>`;
  await new Promise((ok) => { frame.onload = ok; document.body.append(frame); });
  t.cleanup(() => frame.remove());
  const win = /** @type {any} */ (frame.contentWindow);
  const canvas = win.document.getElementById('c');
  canvas.setAttribute('onpaint', code);
  /** @type {string[]} */ const said = [];
  const reporter = { unsupported: (/** @type {any} */ e) => said.push(`${e.feature} ${e.path}`), caught: (/** @type {any} */ e, /** @type {string} */ where) => said.push(`${where}: ${e.name}`) };
  const fn = getEventHandler(/** @type {any} */ ({ window: win, reporter }), canvas, 'paint');
  return { fn, said, canvas, win };
}

test('an onpaint attribute needs what any inline handler needs: a CSP without inline script refuses it, whatever it says about eval, and it is reported', async (t) => {
  for (const csp of ["script-src 'unsafe-eval'", "script-src 'none'"]) {
    const { fn, said } = await handlerUnder(t, csp, 'window.ran = true');
    assert.equal(fn, null, csp);
    assert.deepEqual(said, ['csp-blocked script-src'], csp);
  }
});

test('an onpaint attribute runs where inline script does, without eval; its names are the canvas\'s, then the page\'s', async (t) => {
  const { fn, said, canvas, win } = await handlerUnder(t, "script-src 'unsafe-inline'", 'window.saw = [this === document.getElementById("c"), title, id, event.type, typeof getContext]; return false // end');
  assert.deepEqual(said, []);
  assert.equal(fn?.call(canvas, new Event('paint')), false);
  assert.equal(JSON.stringify(win.saw), JSON.stringify([true, 'the canvas', 'c', 'paint', 'function']));
});

test('an onpaint attribute runs under a CSP that allows its text by hash, as an onclick does, and under no other', async (t) => {
  const code = 'title = getContext("2d").canvas.id; return [title, event.type, this.id]';
  const csp = "script-src 'unsafe-hashes' 'sha256-SiCs9mC1Te6Y715TzTUnplpF8RAG2KjB8ti0XyZrizE='"; // of that text
  const { fn, said, canvas } = await handlerUnder(t, csp, code);
  canvas.setAttribute('onclick', code);
  assert.equal(typeof canvas.onclick, 'function', 'control: the platform allows it');
  assert.deepEqual(said, []);
  assert.equal(JSON.stringify(fn?.call(canvas, new Event('paint'))), '["c","paint","c"]', 'its names are read, written and called on the canvas');
  assert.equal(canvas.title, 'c');
  const other = await handlerUnder(t, csp, `${code} `);
  assert.equal(other.fn, null);
  assert.deepEqual(other.said, ['csp-blocked script-src']);
});

test('an onpaint attribute that does not compile is reported as that, not as a CSP', () => {
  // (a stand-in for the platform's compiler, which logs the error of the page as an uncaught one: the runner would count it)
  const probe = { code: '', setAttribute(/** @type {string} */ _n, /** @type {string} */ v) { this.code = v; }, get onclick() { return this.code === '0' ? () => {} : null; } };
  const target = { getAttribute: () => '(', ownerDocument: { createElement: () => probe } };
  /** @type {string[]} */ const said = [];
  const reporter = { unsupported: (/** @type {any} */ e) => said.push(e.feature), caught: (/** @type {any} */ e, /** @type {string} */ where) => said.push(`${where}: ${e.name}`) };
  assert.equal(getEventHandler(/** @type {any} */ ({ window, reporter }), /** @type {any} */ (target), 'paint'), null);
  assert.deepEqual(said, ['onpaint-attribute: SyntaxError']);
});
