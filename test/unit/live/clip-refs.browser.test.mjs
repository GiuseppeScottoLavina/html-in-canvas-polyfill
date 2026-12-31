// References by id to an SVG clip outside the canvas: which text is one (src/live/outside-clips.js, src/snapshot/capture/svg-refs.js).
import { test, assert, fixture } from '/test/unit/lib/t.js';
import { syncOutsideClips } from '/src/live/outside-clips.js';
import { mount } from '/test/unit/snapshot-capture/_support.mjs';

test('a quoted reference may hold a parenthesis: the clip is found, and copied into the image', () => {
  const svg = '<svg width="0" height="0"><clipPath id="part(1"><rect width="7" height="9"/></clipPath></svg>';
  for (const ref of ['url("#part(1")', "url('#part(1')"]) {
    const el = document.createElement('i');
    el.style.cssText = `clip-path:${ref}`;
    assert.ok(el.style.clipPath, `control: ${ref} is valid CSS`);
    const root = fixture(`${svg}<div class="layer"></div>`);
    const layer = /** @type {HTMLElement} */ (root.querySelector('.layer'));
    layer.append(el);
    assert.ok(syncOutsideClips(layer, new Set()).has(el), ref);
    root.remove();
    const m = mount(`<div drawable style="width:20px;height:20px"><b>x</b></div><div drawable>${svg}</div>`); // (one outside the canvas is not copied)
    /** @type {HTMLElement} */ (m.layerEl.querySelector('b')).style.cssText = `display:block;clip-path:${ref}`;
    const text = decodeURIComponent(m.capture(m.request(m.layerEl.firstElementChild)).url);
    assert.ok(/<clipPath[^>]*><rect[^>]*width="7"/.test(text), `${ref}: the clip is in the image`);
    m.host.remove();
  }
});

test('style attributes made to be slow take no time', () => {
  const root = fixture('<div class="layer"><i></i></div>');
  for (const part of ['clip-path:url(#', 'clip-path:url("#', "clip-path:url('#a"]) {
    /** @type {Element} */ (root.querySelector('i')).setAttribute('style', `${part.repeat(3000)}${'a'.repeat(20000)}`);
    const t0 = performance.now();
    syncOutsideClips(/** @type {HTMLElement} */ (root.querySelector('.layer')), new Set());
    const ms = performance.now() - t0;
    assert.ok(ms < 300, `${part}: ${ms.toFixed(0)} ms`);
  }
});
