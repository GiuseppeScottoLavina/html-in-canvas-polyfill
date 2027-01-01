# html-in-canvas-polyfill

[![CI](https://github.com/GiuseppeScottoLavina/html-in-canvas-polyfill/actions/workflows/ci.yml/badge.svg)](https://github.com/GiuseppeScottoLavina/html-in-canvas-polyfill/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@giuseppe-scotto-lavina/html-in-canvas-polyfill?label=npm)](https://www.npmjs.com/package/@giuseppe-scotto-lavina/html-in-canvas-polyfill)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A polyfill for the proposed [HTML-in-Canvas API](https://github.com/WICG/html-in-canvas) that brings real, interactive HTML inside `<canvas content="drawable">` to modern Safari and Firefox (and to Chrome before 157), and steps aside wherever the browser implements the API natively, as Chrome 157 does. Draw the live HTML with `ctx.drawElementImage()` in desktop Chrome, Firefox and Safari, and on Chrome for Android and Safari on the iPad (verified on two physical Android phones and a physical iPad, and on the Android Emulator and the iOS Simulator; Safari on the iPhone is unqualified until a physical iPhone has run the suites).

**Live demo:** [giuseppescottolavina.github.io/html-in-canvas-polyfill](https://giuseppescottolavina.github.io/html-in-canvas-polyfill/) · Try it in the browser: [playground](https://giuseppescottolavina.github.io/html-in-canvas-polyfill/examples/playground/) · **Field test:** [check it on your device](https://giuseppescottolavina.github.io/html-in-canvas-polyfill/examples/field-test/) (about six minutes, one report file to send back; [what it measures](docs/guides/FIELD-TEST.md))

[![A live HTML form drawn into a canvas on a sheet of fabric by the WebGPU cloth plugin of the gallery; a hand lifts the cloth by its hem and lets go, the name field is clicked, a gust billows the cloth while a name is typed into it, and the cloth settles flat with the typed name](docs/media/hero.webp)](https://giuseppescottolavina.github.io/html-in-canvas-polyfill/examples/plugins/?effect=cloth)

*The [plugin gallery](https://giuseppescottolavina.github.io/html-in-canvas-polyfill/examples/plugins/?effect=cloth) with the cloth plugin: an ordinary HTML form inside a canvas, printed by a WebGPU effect on a sheet of fabric. The click and the typing go to the real `<input>`, and the text shows on the moving cloth; at rest the canvas is the page, pixel for pixel. Recorded in headless Chrome (`plugins/cloth/test/gallery.e2e.mjs --record --hero`). Nine more effects over the same form are one click away in the gallery; the smallest page that uses them is [examples/effect-plugin](examples/effect-plugin/).*

## Why

HTML-in-Canvas lets a canvas, a WebGL scene or a WebGPU effect show live, accessible HTML: forms, text, UI. Chrome 157 ships it enabled by default (measured on 157.0.8103.39, without any flag), and so does Chrome Canary. This package provides the same API in Chrome before 157, Firefox 155+ and Safari 27+, so code written against the standard runs in those browsers too; in Chrome 157 it steps aside and the browser draws natively. It is native-first: wherever the browser implements the API in a usable form, it patches nothing of the standard surface and steps aside, and it never throws because a native build differs in a secondary member.

## Quick start

From npm, for a bundler (TypeScript declarations included):

```sh
npm install @giuseppe-scotto-lavina/html-in-canvas-polyfill
```

A new release is published under the `next` tag first and moved to `latest` once it has been checked, so `next` (`npm install …@next`) can be one release ahead.

```js
import { install } from '@giuseppe-scotto-lavina/html-in-canvas-polyfill';
install(); // synchronous: call it before your code uses the API; throws HicUnsupportedError in a browser it refuses
```

Or from a CDN, with plain script tags placed before your own scripts (no `defer`, `async` or `type="module"`: the polyfill installs while its tag runs):

```html
<script src="https://cdn.jsdelivr.net/npm/@giuseppe-scotto-lavina/html-in-canvas-polyfill@1.1.29/dist/hic-live-polyfill.iife.min.js"></script>
<!-- Firefox and Safari: this second bundle draws form controls in those engines' look. Chrome does not need it. -->
<script src="https://cdn.jsdelivr.net/npm/@giuseppe-scotto-lavina/html-in-canvas-polyfill@1.1.29/dist/hic-live-engines.iife.min.js"></script>
```

To download nothing in a browser that implements the API (Chrome 157), load `dist/hic-live-loader.iife.min.js` instead (6 KB gzipped) and `await HicLiveLoader.load()` before your code uses the API; it fetches the core, and the engines bundle on Firefox and Safari, only where the polyfill runs, and the native bridge with the core over an earlier native build that the bridge completes. With a bundler, `import { load } from '@giuseppe-scotto-lavina/html-in-canvas-polyfill/loader'` does the same through `import()`, which the bundler must keep split ([GETTING-STARTED](docs/guides/GETTING-STARTED.md#loading-the-polyfill-only-where-it-runs)).

Then use the standard API. This is the explainer's own example, unchanged:

```html
<canvas style="width: 400px; height: 200px;" content="drawable">
  <form drawable>
    <label for="name">name:</label>
    <input id="name">
  </form>
</canvas>

<script>
  const canvas = document.querySelector('canvas');
  const form = document.querySelector('canvas form');
  const ctx = canvas.getContext('2d');

  canvas.onpaint = () => {
    ctx.reset();
    ctx.drawElementImage(form, 100, 0);
  };

  // Size the canvas grid to match the device scale factor.
  new ResizeObserver((entries) => {
    canvas.width = entries[0].devicePixelContentBoxSize[0].inlineSize;
    canvas.height = entries[0].devicePixelContentBoxSize[0].blockSize;
  }).observe(canvas, { box: 'device-pixel-content-box' });
</script>
```

- `content="drawable"` makes the canvas lay out its children as real, live HTML. They stay invisible: the canvas shows only what you draw.
- `drawable` marks each element you will draw.
- The `paint` event fires when the drawables have a current picture. Draw them there with `ctx.drawElementImage(element, x, y)` (`x`, `y` in canvas bitmap pixels). A draw before the first picture exists throws `InvalidStateError`, as natively.
- The `ResizeObserver` keeps the canvas bitmap at device-pixel size, so the drawing is sharp.

Put the script tags and the example in one HTML file and open it (from disk works too). Click the drawn field and type: the text goes into the real input, and the canvas shows it. Clicks reach an element where it is drawn (here 100 bitmap pixels to the right of its layout box). Step by step, with the examples: [docs/guides/GETTING-STARTED.md](docs/guides/GETTING-STARTED.md). All bundles and their load order: [docs/BUNDLES.md](docs/BUNDLES.md).

## Browser support

| browser | status |
|---|---|
| Chrome desktop 130 to 156 (no native API) | polyfill runs; measured on 154 and 155 (macOS); 156 and 157 (its native feature switched off) in CI (headless on Linux and Windows, headed on macOS: 15 of the 21 browser gates; G-bridged-translation runs headless in the Linux job); 130 to 153 admitted but not verified |
| Chrome 157 and Chrome Canary (a native implementation, enabled by default: Chrome 157.0.8103.39 measured, Canary 157.0.8103.0 to 160.0.8195.0) | polyfill steps aside (mode `native`, kind `complete`, no bridge needed) and the page draws natively; the two extensions run over the native implementation (measured on Chrome 157.0.8103.39 and Canary 160.0.8195.0) |
| Chrome 154-155 with the `CanvasDrawElement` flag (the earlier `layoutsubtree` draft) | used as found, with one console warning; load `hic-live-native-bridge.iife.min.js` before the core to bridge `content="drawable"` to it |
| Edge, Opera, Brave and other desktop Chromium 130+ | unqualified: expected to work, not verified |
| Firefox 155+ desktop | polyfill runs; measured on 155 and 157 (macOS) and 159 (macOS CI) |
| Safari 27+ desktop | polyfill runs; measured on 27.0.1 (macOS) |
| Safari on iPadOS 26+ | polyfill runs with phone budgets and the iOS control look; verified on a physical iPad Pro 11-inch (iPadOS 27.2, 2026-10-30) and on the iOS Simulator (iPadOS 26.4) |
| Safari on the iPhone (iOS 26+), other iOS browsers (WebKit) | unqualified: expected to run as on the iPad, but run only on the iOS Simulator (iPhone 17, iOS 26.4), never on a physical iPhone on iOS 26 or later |
| Chrome for Android 130+ | polyfill runs with phone budgets; verified on two physical phones, a Pixel 7 Pro (Android 17) and a Huawei Mate 10 Pro (Android 10), both Chrome 156, 2026-10-30, and on the Android Emulator with Chromium 158. Chrome 157 and later implement HTML-in-Canvas, and the polyfill steps aside (the same Pixel with Chrome 157, 2026-11-13; on the emulator with Chromium 158 and 160 its own path was forced for the test) |
| older Firefox and Safari, Chrome for Android < 130, iOS < 26, Android WebView, in-app iOS web views, Firefox for Android | refused with one console warning |

The headed browser gates run on macOS, at a device pixel ratio of 2 (some also at 1 or 1.25), and at 1, 1.25 and 1.5 against Chrome's native implementation. On Linux and Windows only headless Chrome runs, in CI (unit tests, bundle check, and the platform probe: fonts, form controls, scrollbars, DPR 1.25 / 1.5 and the text selection against native pixels). Nothing was measured on a physical Windows machine; physical phones and an iPad ran the mobile gate ([docs/guides/MOBILE.md](docs/guides/MOBILE.md)). Row-by-row evidence: [docs/SUPPORT-MATRIX.md](docs/SUPPORT-MATRIX.md). Which platforms, APIs and bundles are stable, experimental or unqualified: [docs/STABILITY.md](docs/STABILITY.md).

## Known limitations

Short answers to the common questions (size, lag behind the DOM, accessibility, native support, privacy, what is verified): [docs/guides/FAQ.md](docs/guides/FAQ.md).

- **The picture lags the DOM by one frame or more.** Each update is cloned, serialised into an SVG image and decoded by the browser before it can be drawn. On Chromium a change that needs no font or image to load is painted one frame later, others two frames or more. Typing in single-line fields (in Chrome) and inner scrolling have shortcuts that bring them close to native; other updates do not. Firefox uses the scrolling shortcut only at a device pixel ratio of 1, for scrollers with square corners whose content has no rounded corners, dotted lines, transforms, images, SVG or form controls; elsewhere it rebuilds the scroller at every step. During a window drag the canvas shows pixels 1 to 3 frames old.
- **Children are relocated.** The children of the canvas move into an invisible live layer, a `<hic-layer>` element next to the canvas. `children`, `parentNode` and friends answer as if nothing moved, but CSS `:last-child`, `:nth-child`, `+` and live collections can still see the layer.
- **Size.** The core is about 134 KB gzipped (391 KB minified). Drawables that change often should stay well under about 1000 elements ([docs/guides/PERFORMANCE.md](docs/guides/PERFORMANCE.md)).
- **Not drawn:** cross-origin (or sandboxed) iframes, `<object>` and `<embed>`, and cross-origin images, fonts and CSS without CORS. The browser itself leaves them out of a canvas; the polyfill draws the element's box without its content and logs one console message, never a silent gap. Also not drawn: native UI such as select popups, date pickers and IME composition. Same-origin iframes are drawn. A strict CSP must allow `img-src data:`.
- **Animated images:** an animated GIF, APNG, WebP or AVIF `<img>` plays where the browser has `ImageDecoder` (WebCodecs), in a secure context; Safari 27, which has none, shows its first frame. Animated CSS images (`background-image` and the like) show their first frame everywhere.
- **Phones and tablets:** verified on a physical Pixel 7 Pro (Android 17, Chrome 156; with Chrome 157, which implements the API, the polyfill steps aside), a physical Huawei Mate 10 Pro (Android 10, Chrome 156) and a physical iPad Pro 11-inch (iPadOS 27.2), and on the Android Emulator and the iOS Simulator (iPhone 17, iOS 26.4). No physical iPhone on iOS 26 or later was run, so Safari on the iPhone is unqualified; a physical iPhone on iOS 18 confirmed the clean refusal. Pinch-zoom shows the canvas bitmap scaled, not re-rastered (as native canvases do). Memory budgets for phones are chosen from WebKit's limits, not measured ([docs/guides/MOBILE.md](docs/guides/MOBILE.md)).
- **Not supported:** web views inside apps, Firefox for Android, an `ElementImage` sent through a MessagePort or BroadcastChannel (a dedicated worker that loads `hic-live-worker` takes one and draws it).
- **A proposed standard.** `1.1.29` follows a proposed standard that may still change. Its stable rows follow Semantic Versioning: a change of the standard that a page can observe comes in a major version.
- **Stability.** What 1.0.0 promises, row by row, and the versioning policy: [docs/STABILITY.md](docs/STABILITY.md). The two extensions below are experimental.

## How it works

```
<canvas content="drawable">        <hic-layer> next to the canvas, opacity 0, over its content box
  <form drawable> ...    ──moved──▶  the same live elements: layout, focus, typing, IME, scrolling, hit testing
                                       │ mutation / input / scroll / resize observers report damage
                                       ▼
                                     clone of the changed region ──▶ SVG foreignObject ──▶ data: URL ──▶ decode
                                       │
                                       ▼
                                     retained 2D surface per drawable (the old picture stays until the new one lands)
                                       │
canvas.onpaint ──▶ ctx.drawElementImage(form, x, y)   (also WebGL / WebGPU uploads and effect plugins)
```

The browser itself lays out and paints the HTML; the polyfill only takes pictures of it, so text, CSS and form controls look like the plain page, within the limits listed in [docs/SUPPORT-MATRIX.md](docs/SUPPORT-MATRIX.md) (Firefox and Safari draw some form controls and light text differently in a snapshot). The main design choices and why they were made: [docs/DESIGN-DECISIONS.md](docs/DESIGN-DECISIONS.md). Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Compared with the alternatives

Measured on one machine (Apple M1 Max, macOS, 120 Hz, DPR 2) on 2027-01-01, in one session, with the same pages, harness and input for all four, each package at its newest version on npm. The unscoped `html-in-canvas-polyfill` implements the older `layoutsubtree` name, so it ran through a small attribute adapter ([included](test/bench/compare/competitor/)); `@underglass/html-in-canvas-polyfill` implements the current API and ran as published ([fetched by](test/bench/compare/underglass/)).

| | this polyfill 1.1.27 | [`@underglass/html-in-canvas-polyfill`](https://www.npmjs.com/package/@underglass/html-in-canvas-polyfill) 1.2.0 | [`html-in-canvas-polyfill`](https://www.npmjs.com/package/html-in-canvas-polyfill) 1.0.1 | native (Chrome Canary) |
|---|---|---|---|---|
| official WPT HTML-in-Canvas files passing | 256 of 289 | 115 of 289 | 81 of 289 | 274 of 289 |
| keydown to canvas pixel, p50 / p95 | 6.4 / 10.0 ms | never drawn: the explainer example's `document.querySelector('canvas form')` finds no form | 13.8 / 390.9 ms, final text wrong | 4.8 / 9.4 ms |
| click on a field until the canvas shows it focused, p50 / p95 | 13.6 / 15.4 ms | 39.2 / 48.7 ms | 14.9 / 36.0 ms | 7.0 / 7.7 ms |
| wheel scroll inside the canvas, p50 to pixel | 20.2 ms | 85.4 ms | never drawn | 35.4 ms |
| blank frames during real window resizes | 0 of 3127 | 588 of 3078 | 548 of 3112 | 0 of 3127 |
| one update in a 1000-element drawable, main thread | 16.0 ms | 74.0 ms | 40.7 ms | 6.5 ms |
| first paint of a form page (new tab), p50 | 94 ms | 126 ms | 50 ms | 65 ms |
| core bundle, minified / gzipped | 420 KB / 145 KB | 66 KB / 25 KB | 33 KB / 11 KB | none |
| browsers | desktop Chrome before 157, Firefox 155+, Safari 27+; Chrome for Android 130+ (two physical phones and the emulator), iPadOS Safari 26+ (a physical iPad); the iPhone unqualified (simulator only) | Chromium, WebKit and Firefox (not verified here) | claims all, including mobile (not verified here) | Chrome 157 and Canary (enabled by default) |

The three polyfills ran on Chrome 159.0.8154.113 with its own implementation switched off; native on Canary 162.0.8251.0, a build whose copy of the WPT tests is the same file for file. The WPT row: the 289 test files of WPT master of 2027-01-01 (unchanged since 2026-12-20), three repetitions, a file counted only if it passes in all three; the other packages ran headless, where native and this polyfill pass a few files more, not fewer ([details](docs/COMPARISON.md)). Each subject ran once. Another program was busy on the machine at the start of this polyfill's run and before two of its six typing runs, and at no check of the others. The click row is two-moded (the canvas shows the focus one or two frames after the click), for the other packages too: on 2026-12-21 their p50 was 22.4 ms (`@underglass/html-in-canvas-polyfill` 1.1.0) and 7.8 ms (`html-in-canvas-polyfill`). This polyfill's first paint of the form page was 100 ms on 2026-12-21 with the code of 1.1.3. `@underglass/html-in-canvas-polyfill` is about a sixth of the size of this polyfill and its script is ready sooner (parse, compile and install 3.3 ms at p50, against 12.8 ms), and its README says it works in Chromium, WebKit and Firefox and is checked against native Chromium; `html-in-canvas-polyfill` is smaller still (2.1 ms), paints the first frame of a form page sooner (50 ms against 94 ms), and is built on `three-html-render`, which also offers a Three.js renderer. `three-html-render` has implemented the current API since its 0.2 release of 2026-12-01, while `html-in-canvas-polyfill` 1.0.1 still installs 0.1.x; run on its own, `three-html-render` 0.2.1 passes 84 of the 289 WPT files. No package passes a WPT file that this polyfill fails. Full tables, method and caveats: [docs/PERFORMANCE-COMPARISON.md](docs/PERFORMANCE-COMPARISON.md) and [docs/COMPARISON.md](docs/COMPARISON.md). Libraries such as html2canvas are a different tool: they re-implement CSS painting to take a static picture, and the result is not interactive.

## Two extensions (not part of the standard)

> **Note.** The frame cap and the effect plugins are experimental extensions of this library. They are not part of the HTML-in-Canvas proposal, browsers' native implementations do not provide them, and they may change in any minor release, with a CHANGELOG entry ([docs/STABILITY.md](docs/STABILITY.md)). They run over this polyfill and over a browser's own implementation that the polyfill steps aside for ([what differs there](docs/guides/EFFECTS-PLUGINS.md#on-a-native-implementation)).

- **Frame cap:** `<canvas content="drawable" framecap="30">` or `canvas.frameCap = 60` bounds `paint` events, effect frames and snapshot builds for that canvas (0 = display rate).
- **Page turns:** `<canvas content="drawable" livefirst>` keeps what enters it on screen, and interactive, as plain HTML until the canvas has its first picture, then swaps the two in one frame. An effect host can be kept between uses (`host.pause()`, `host.resume()`): its source and its canvas may leave the page and come back with other content. On an iPad Pro 11" (3rd generation) the second and later turns of an app's heaviest page block the main thread for about 20 ms at most ([EFFECTS-PLUGINS, 2.2](docs/guides/EFFECTS-PLUGINS.md#22-keep-a-host-between-uses)).
- **Effect plugins:** an optional WebGPU host runs post-processing plugins over the drawn HTML and remaps pointer input through the effect, so clicks reach the element the user sees. A plugin may declare actions that page code runs through its handle (`await handle.trigger('play')` resolves with the state the plugin rests in). The plugins are not part of the polyfill: the cloth of the picture above is one example plugin in [plugins/](plugins/), with a template for new ones and a [gallery](examples/plugins/) that applies each to one live form; [examples/effect-plugin](examples/effect-plugin/) is the smallest page that uses them. [docs/guides/EFFECTS-PLUGINS.md](docs/guides/EFFECTS-PLUGINS.md) is the reference for using and writing plugins.

## Example plugins

Ten example effect plugins, each applied to the same live form in the [plugin gallery](https://giuseppescottolavina.github.io/html-in-canvas-polyfill/examples/plugins/) (a browser with WebGPU; measured on desktop Chrome and on Safari on an iPad). Under each of them the form stays live: a click is mapped through the effect to the element the user sees there (and swallowed where the effect shows no element), typing goes to the real field, and each plugin states what it does when the user prefers reduced motion. Nine have actions that page code runs with `handle.trigger`: cloth (`gust`, `drop`, `in`), disintegrate (`out`, `in`, `play`), ink (`stir`, `clear`), shatter (`impact`, `crack`, `out`, `in`, `play`), glitch (`burst`), page-curl (`peek`), water (`drop`), and a `demo` on each of those and on holo-card and liquid-glass, a short showcase the gallery plays when the effect is selected. On a phone or a tablet a finger grabs the liquid glass, a page corner or the cloth (sideways, or by its hem in any direction) and stirs the ink sideways, and scrolls the page everywhere else; nothing renders at rest except what a plugin declares continuous: the CRT's flicker, the holo card's idle sway (30 frames a second) and glitch's ambient events (and the water's swell when its `ambient` option is above 0).

<table>
<tr>
<td align="center"><a href="https://giuseppescottolavina.github.io/html-in-canvas-polyfill/examples/plugins/?effect=cloth"><img src="docs/media/plugins/cloth.webp" width="200" alt="The gallery form under the Cloth plugin"></a><br><a href="plugins/cloth/">Cloth</a></td>
<td align="center"><a href="https://giuseppescottolavina.github.io/html-in-canvas-polyfill/examples/plugins/?effect=crt"><img src="docs/media/plugins/crt.webp" width="200" alt="The gallery form under the CRT monitor plugin"></a><br><a href="plugins/crt/">CRT monitor</a></td>
<td align="center"><a href="https://giuseppescottolavina.github.io/html-in-canvas-polyfill/examples/plugins/?effect=disintegrate"><img src="docs/media/plugins/disintegrate.webp" width="200" alt="The gallery form under the Disintegrate plugin"></a><br><a href="plugins/disintegrate/">Disintegrate</a></td>
<td align="center"><a href="https://giuseppescottolavina.github.io/html-in-canvas-polyfill/examples/plugins/?effect=glitch"><img src="docs/media/plugins/glitch.webp" width="200" alt="The gallery form under the Glitch plugin"></a><br><a href="plugins/glitch/">Glitch</a></td>
</tr>
<tr>
<td align="center"><a href="https://giuseppescottolavina.github.io/html-in-canvas-polyfill/examples/plugins/?effect=holo-card"><img src="docs/media/plugins/holo-card.webp" width="200" alt="The gallery form under the Holo card plugin"></a><br><a href="plugins/holo-card/">Holo card</a></td>
<td align="center"><a href="https://giuseppescottolavina.github.io/html-in-canvas-polyfill/examples/plugins/?effect=ink"><img src="docs/media/plugins/ink.webp" width="200" alt="The gallery form under the Ink plugin"></a><br><a href="plugins/ink/">Ink</a></td>
<td align="center"><a href="https://giuseppescottolavina.github.io/html-in-canvas-polyfill/examples/plugins/?effect=liquid-glass"><img src="docs/media/plugins/liquid-glass.webp" width="200" alt="The gallery form under the Liquid glass plugin"></a><br><a href="plugins/liquid-glass/">Liquid glass</a></td>
<td align="center"><a href="https://giuseppescottolavina.github.io/html-in-canvas-polyfill/examples/plugins/?effect=page-curl"><img src="docs/media/plugins/page-curl.webp" width="200" alt="The gallery form under the Page curl plugin"></a><br><a href="plugins/page-curl/">Page curl</a></td>
</tr>
<tr>
<td align="center"><a href="https://giuseppescottolavina.github.io/html-in-canvas-polyfill/examples/plugins/?effect=shatter"><img src="docs/media/plugins/shatter.webp" width="200" alt="The gallery form under the Shatter plugin"></a><br><a href="plugins/shatter/">Shatter</a></td>
<td align="center"><a href="https://giuseppescottolavina.github.io/html-in-canvas-polyfill/examples/plugins/?effect=water"><img src="docs/media/plugins/water.webp" width="200" alt="The gallery form under the Water plugin"></a><br><a href="plugins/water/">Water</a></td>
</tr>
</table>

What each plugin does and how its input mapping works: [plugins/README.md](plugins/README.md). Writing one: [docs/guides/EFFECTS-PLUGINS.md](docs/guides/EFFECTS-PLUGINS.md).

## Testing and conformance

- **Official WPT tests:** the 289 HTML-in-Canvas test files of WPT master of 2027-01-01 (unchanged since 2026-12-20). The polyfill passes 256 files on Chrome 159 (814 of 862 subtests, 425 of which are one file that checks how `canvas.content` reflects its attribute); native Chrome passes 274 (848) on Canary 162.0.8251.0, a build whose copy of the tests is the same file for file; without the polyfill 18 pass, all vacuously. Every difference has a written reason, and none is an open polyfill bug ([docs/CONFORMANCE.md](docs/CONFORMANCE.md)).
- **Unit tests:** 896 in Node and 1,399 in headless Chrome (the plugin tests included), run in CI on Linux and Windows with type checks, module-boundary checks and a bundle check (CI has no GPU, so the WebGPU tests skip there).
- **Browser gates:** 21 gates in real Chrome, 19 of them headed (26 runs: three of them run at two device pixel ratios, G-pixel-dpr at three) compare the canvas with the same HTML rendered as a plain page or, at DPR 1, 1.25 and 1.5, with Chrome's native implementation (pixels, text weight, hit testing through strong effects, typing, resize, scrolling and its cadence, the accessibility tree), and run the official examples of the proposal's repository, unmodified, against Chrome's own rendering of them (G-wicg-examples); two compare the clicks through an effect that moves pixels (G-interposer-clicks) and the `var()` shorthands of a stylesheet (G-css-var-shorthand) with Chrome's own implementation; two more run the effects over Chrome's own implementation, in Chrome 157 or Canary (G-native-effects, G-native-interposer), a third checks that the loader downloads no core there (G-native-loader), and G-bridged-translation runs mode `native-bridged` end to end over the earlier draft that Chrome 154 and 155 ship behind a flag. Each has a positive control (a deliberately broken renderer that must make it fail), and a mutation suite checks that all 115 seeded bugs are caught. `npm run test:gates:all` runs them with the WPT gate, the static checks, the unit tests and the mutation suite. In CI, the platform probe (G-platform) checks fonts, form controls, scrollbars, fractional DPR and text selection against native pixels on Linux, Windows and macOS.
- **Firefox and Safari:** 13 scenarios each through WebDriver, against the plain page in the same engine; Safari Technology Preview as an optional engine, which with its HTML-in-Canvas internal feature on checks the native path instead (install steps aside, the explainer and a form drawn natively through the bridge, clicks, typing, uninstall).
- **Phones:** `npm run test:mobile` drives Mobile Safari in the iOS Simulator or on a physical iPhone or iPad over USB (`--ios-device`) and Chrome in the Android Emulator or on a physical Android phone over USB (`--android-serial`): taps on moved drawables, typing, touch scroll, composed scroll frames against the settled picture (iOS), the virtual keyboard, rotation, the iOS form-control look and the refusal of older browsers, each with a positive control.
- **Frameworks:** React 19 (including hydration), Vue 3, Svelte 5 and Lit 3 apps ([docs/guides/FRAMEWORKS.md](docs/guides/FRAMEWORKS.md)).

The gate list, oracles and thresholds are in [docs/TEST-PLAN.md](docs/TEST-PLAN.md). CI runs everything that works headless on Linux and on Windows, G-bridged-translation on Linux, and the browser gates (16 of the 22, with their controls), 55 of the 115 mutants, the example, site and framework suites and Firefox on GitHub-hosted macOS runners; what needs a 120 Hz display, a fast machine for throughput checks, continuous WebGPU frames, Safari 27, Chrome Canary's oracle for WPT or the phone simulators runs locally on macOS (`npm run test:local`; [CONTRIBUTING.md](CONTRIBUTING.md#where-the-suites-run)).

## Documentation

- Guides: [FAQ](docs/guides/FAQ.md), [getting started](docs/guides/GETTING-STARTED.md), [frameworks](docs/guides/FRAMEWORKS.md), [effect plugins](docs/guides/EFFECTS-PLUGINS.md), [performance](docs/guides/PERFORMANCE.md), [phones and tablets](docs/guides/MOBILE.md), [troubleshooting](docs/guides/TROUBLESHOOTING.md), [field test](docs/guides/FIELD-TEST.md)
- Reference: [API contract](docs/API-CONTRACT.md), [stability](docs/STABILITY.md), [support matrix](docs/SUPPORT-MATRIX.md), [bundles](docs/BUNDLES.md), [conformance](docs/CONFORMANCE.md)
- Design: [design decisions](docs/DESIGN-DECISIONS.md), [architecture](docs/ARCHITECTURE.md), [test plan](docs/TEST-PLAN.md)
- Comparisons: [with html-in-canvas-polyfill](docs/COMPARISON.md), [performance](docs/PERFORMANCE-COMPARISON.md)
- Examples: [examples/](examples/) (`npm ci && npm run build && npm run demo`); effect plugins: [plugins/](plugins/)

The bundle files and console messages use the short name `hic-live` (HTML-in-canvas, live DOM).

## Contributing

Issues and pull requests are welcome; please read [CONTRIBUTING.md](CONTRIBUTING.md) first. For a bug, include the output of `JSON.stringify(__HIC__.installed.report(), null, 1)` from the page console (with the ES module, call `getInstalled().report()` from your code; [troubleshooting](docs/guides/TROUBLESHOOTING.md)). Security problems: [SECURITY.md](SECURITY.md). This project follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE) © 2026 Giuseppe Scotto Lavina
