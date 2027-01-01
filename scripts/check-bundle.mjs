// G-bundle (docs/TEST-PLAN.md): the built bundles are what they claim to be.
//   node scripts/check-bundle.mjs [--no-build] [--allow-size] [--skip-browser] [--chrome=stable|canary|<path>]
//   1. size: core min <= 150 KB (the target), and never above the recorded RATCHET (a regression fails even with --allow-size); every other bundle below its own ceiling;
//      the seven classic bundles also below their gzip budget (level 9). The ceilings and budgets are the measured sizes plus a small margin.
//   2. static: each IIFE parses as a CLASSIC script (a static import/export or import.meta is a SyntaxError there) and has no dynamic import()
//   3. in headless Chrome, for the readable AND the minified files: core alone, core + effects, core + effects + each plugin of dist/plugins/, native bridge + core,
//      the loader alone and the loader with the core it loads (ten concurrent calls, a core slower than the timeout that must never install, a 404, a CSP without and
//      with the loader's nonce), the ESM loader: the globals exist and work, the page made NO request beyond its own scripts and each of them exactly once (server log +
//      Resource Timing), and the minified FEATURES agree with src/contracts/features.js
// --allow-size: the 150 KB target is a KNOWN RED (printed, does not fail); the ratchet still fails. Used by `npm test` and CI until the target is met (docs/BUNDLES.md).
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { Script } from 'node:vm';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { discoverPlugins } from '../plugins/_shared/contract.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const allowSize = process.argv.includes('--allow-size');
const chrome = process.argv.find((a) => a.startsWith('--chrome='))?.slice('--chrome='.length) ?? 'stable';
const KB = 1000; // decimal, as in the 150 KB target
/**
 * target = the gate threshold; ceiling = the recorded minified size the bundle may not exceed (regression guard); gzip = the recorded gzip (level 9) size it may not exceed.
 * Raise a ceiling only with a measured reason, lower it when the bundle shrinks. Since 2026-10-15 every ceiling is the measured size plus a small margin (the size budget).
 */
const LIMITS = {
  // raised deliberately, one measured reason at a time; 254 -> 257 KB (+2,893 bytes, 2026-10-14): the core-only native probe that never refuses a usable native, and getElementImageDefaultSize
  // 257 -> 257.5 KB (+493 bytes, 2026-10-14): a selection of the static text inside the canvas repaints when it changes (bug report)
  // 257.5 -> 257.6 KB (+78 bytes, 2026-10-14): a whole tile overtaken by a DOM mutation is committed, so a counter in proportional digits is not starved (bug report)
  // 257.6 -> 256.5 KB (-1,181 bytes, 2026-10-14): dead bus topics, test-only methods and plugin ABI 1 removed
  // 256.5 -> 259.8 KB (+3,428 bytes, 2026-10-15): paint in the frame / task where a tile lands (first paint in the first frame, WPT paint-timing files), frame ordering across same-origin
  //   iframes, styled scrollbar images, z-index-only style changes left undamaged
  // 259.8 -> 260.8 KB (+925 bytes, 2026-10-15): sticky / fixed drawables re-measured while the page scrolls (hit testing after a page scroll)
  // 260.8 -> 261 KB (+94 bytes, 2026-10-15): an explicit draw size within 1 px and 1 % of the raster is drawn 1:1 (fractional DPR, G-pixel-dpr)
  // 261 -> 260.5 KB, gzip budget 90.6 KB (2026-10-15, measured 259,952 / 90,358): the Gecko / WebKit control rules moved to the engines bundle, cheaper startup presentation sync
  // 260.5 -> 264.75 KB, gzip 90.6 -> 92.1 KB (+4,277 / +1,471 bytes, 2026-10-15, measured 264,229 / 91,829): large drawables, a changed element's damage bounded by the children
  //   of its unchanged parent that moved, the trailing children below a pruned tile left out of the clone (a 60 Hz counter beside 2,000 cells: 27 -> 59 paints/s)
  // 264.75 -> 265.5 KB, gzip 92.1 -> 92.35 KB (+1,052 / +446 bytes, 2026-10-16, measured 265,281 / 92,275): a classic scrollbar gutter at its exact width (a whole number of
  //   device pixels, measured on a probe; F4 at DPR 1.25 / 1.5 against native 2.0 / 1.2 % -> 0.005 %)
  // 265.5 -> 267.5 KB, gzip 92.35 -> 93.25 KB (+1,859 / +735 bytes, 2026-10-16, measured 267,140 / 93,010): phones and tablets (mobile browser gate: iOS / iPadOS / Android
  //   classification, web views refused; phone surface budgets; the snapshot raster scale in the report)
  // 267.5 -> 269 KB, gzip 93.25 -> 93.75 KB (+1,684 / +555 bytes, 2026-10-16, measured 268,824 / 93,565): fixes found on real Chromium 158 for Android (a listbox shows
  //   its selected option after the move into the layer, checkbox / radio zoom back to the device scale, the indeterminate look at the live size and its dark dash, the
  //   Android listbox thumb)
  // 269 -> 269.25 KB (+421 bytes, 2026-10-16, measured 269,245 / 93,735): paint timing that machine load cannot reorder (a deferred decode start in a user-blocking
  //   task, the first build of every drawable in one round charged its fixed estimate, builds paced in frame time by a credit of builds) and changedElements without a
  //   drawable removed during a held paint (WPT onpaint flakes)
  // 269.25 -> 276.75 KB, gzip 93.75 -> 96.25 KB (+7,315 / +2,336 bytes, 2026-10-17, measured 276,560 / 96,071): text selections in the engine's colours on every
  //   platform (HighlightText glyphs on Linux / Windows / ChromeOS / Android, author ::selection colours found in the CSSOM, selected page text recoloured in the clone,
  //   the glyph copy of a field, the line box and line-break marks; the macOS-only overlay failed CI on Linux)
  // 276.75 -> 277.75 KB, gzip 96.25 -> 96.5 KB (+1,007 / +347 bytes, 2026-10-19, measured 277,567 / 96,418): the cheaper clone walk (a per-build frame measurer, scroll metrics
  //   read only of scroll containers, attribute names instead of Attr nodes, one top-layer query; per build -22 to -37 % on the inner-scroll, counter and F4 scenarios)
  // 276.75 -> 287.75 KB, gzip 96.25 -> 100.25 KB (+10,987 / +4,013 bytes, 2026-10-19, measured 287,547 / 100,084): inner scrolling at the display rate (the scroll
  //   synchronisation of the live scrollers, scroll damage outside maxSnapshotFps, the compositor's per-scroller validity with dirty page regions repaired from tiles,
  //   rounded scrollports, planning on first sight in steps, paint-only :hover damage)
  // 277.75 / 287.75 -> 288.75 KB, gzip 96.5 / 100.25 -> 100.5 KB (2026-10-19, measured 288,530 / 100,436 with both steps above together)
  // 288.75 -> 290.25 KB, gzip 100.5 -> 101 KB (+1,455 / +466 bytes, 2026-10-19, measured 289,985 / 100,902): the scroll synchronisation kept out of the author's sight
  //   (the transition hold released in two style updates, the clip of the colour layer, no synchronisation of animated, shadow-host or slotted scrollers)
  // 290.25 -> 291.25 KB, gzip 101 -> 101.5 KB (+1,007 / +375 bytes, 2026-10-19, measured 290,992 / 101,277): the truncation test measured once per scroller for its pages
  //   (page builds of a 2000-row list p50 6.5 -> 5.2 ms)
  // 291.25 -> 300 KB, gzip 101.5 -> 104.75 KB (+8,639 / +3,211 bytes, 2026-10-21, measured 299,631 / 104,488): Chromium's classic scrollbars as the platform paints them
  //   (snapshot/capture/chromium-bars.js: the Fluent look of Linux and Windows with its arrow buttons and the macOS look, the engine's thumb rules in device pixels, the look
  //   measured from the bar thicknesses, listbox bars), the bar-sized intrinsic width of textarea / listbox select and the gutter of boxes that do not scroll kept in the
  //   clone (G-platform: 29-32 of 62 F6 regions and every bar failed on Linux and macOS with classic bars, now none), and the raster scale and 1:1 draw of a grid rounded
  //   from a fractional device-pixel content box (the field test's scroll box at DPR 1.25)
  // 300 -> 302.25 KB, gzip 104.75 -> 105.25 KB (+2,610 / +715 bytes, 2026-10-22, measured 302,241 / 105,203): content the browser leaves out of a canvas drawn as the
  //   browser draws it (the box of a cross-origin image or frame, an embed / object image), SVG filters and masks under the native read-back rules (feImage inlined,
  //   filters with an unreadable feImage dropped, outside masks empty): 11 WPT privacy subtests
  // 302.25 -> 306.75 KB, gzip 105.25 -> 106.75 KB (+4,407 / +1,307 bytes, 2026-10-22, measured 306,648 / 106,510): same-origin frames drawn (snapshot/capture/frame-doc.js:
  //   the frame's document as a nested image with its CSS, inlined resources, form state and nested frames) and repainted when their document changes or reloads: 16 WPT subtests
  // 306.75 -> 307.25 KB (+559 bytes, 2026-10-22, measured 307,207 / 106,699): canvases of declarative shadow roots managed, paint events in shadow-including tree order
  //   (util/tree-order.js): WPT onpaint-post-tree-order-shadow-dom
  // 307.25 -> 307.75 KB, gzip 106.75 -> 107 KB (+489 / +236 bytes, 2026-10-22, measured 307,696 / 106,935): the drawable's own mix-blend-mode composited by the draw
  //   (SnapshotVersion.blend): WPT css-blend-mode-over-content, css-blend-mode-over-both
  // 307.75 -> 311 KB, gzip 107 -> 108.25 KB (+3,123 / +1,183 bytes, 2026-10-22, measured 310,819 / 108,118): an ElementImage posted to a dedicated Worker (the page side:
  //   api/worker-transfer.js, worker-wire.js; the worker side is its own bundle): 21 WPT subtests (offscreen/*-worker, draw-element-image-different-canvas)
  // 311 -> 311.25 KB (+243 bytes, 2026-10-22, measured 311,062 / 108,197): the text-decoration and text-shadow of an author ::selection rule on selected page text
  // 311.25 -> 311.75 KB, gzip 108.25 -> 108.5 KB (+692 / +258 bytes, 2026-10-22, measured 311,754 / 108,455): the drawable's own backdrop-filter applied to the canvas
  //   content by the draw (context2d-patch.js filterBackdrop): WPT css-backdrop-filter
  // 311.75 -> 313 KB, gzip 108.5 -> 108.75 KB (+1,120 / +340 bytes, 2026-10-22, measured 312,874 / 108,795): a playing video repaints its drawable at every presented
  //   frame (schedule/observers/video-observer.js): WPT video, offscreen/video-worker
  // 313 -> 313.25 KB, gzip 108.75 -> 109 KB (+142 / +65 bytes, 2026-10-22, measured 313,016 / 108,860): an image that finishes loading repaints its drawable; a worker
  //   message that is not delivered leaves the transfer state as it was
  // 313.25 -> 313.5 KB (2026-10-22, measured 313,497 / 108,975; 313,148 / 108,891 with the effects stream merged, +132 bytes for canvas.frameCap in the native modes):
  //   the geometry a worker sends is applied only when well-formed and only for elements posted to that worker; a same-origin frame's CSS without :visited rules
  // 313.5 -> 316.25 KB, gzip 109 -> 110 KB (+2,498 / +872 bytes, 2026-10-22, measured 315,995 / 109,847): read-back-allowed rules of WPT master: an unreadable mask image
  //   masks a box away and is ignored on SVG content (inline-resources.js maskDeclarationRanges, svg-refs.js svgContentMask), an SVG <use> of a same-origin external
  //   document drawn, the video poster until it plays and a cross-origin video invisible, a popover toggle repaints, moveBefore() into a canvas keeps the node's state:
  //   WPT master privacy/box-mask-*, fragment-mask-*, svg/svg-mask-on-svg-content-ignored, svg/svg-use-ignored, video-ignored, popover-show-hide-*, box-reflect-*-moved
  // 316.25 -> 315.75 KB, gzip 110 -> 109.75 KB (-453 / -116 bytes, 2026-10-22, measured 315,542 / 109,731 with the WPT re-pin merged): the two-argument
  //   getElementTransform and its OffscreenCanvas twin removed (-739 bytes, measured 312,758 alone), the privacy review fixes added (+286 bytes: an SVG document fetched
  //   same-origin, popover and image loads inside shadow roots, references inside an external <use> document resolved against it)
  // 315.75 -> 316 KB, gzip 109.75 -> 110 KB (+404 / +177 bytes, 2026-10-22, measured 315,946 / 109,908): one console warning when getElementTransform
  //   receives the second argument of the removed draft overload, so the silent change of its result is visible
  // 316 -> 329 KB, gzip 110 -> 115 KB (+12,924 / +4,831 bytes, 2026-10-22, measured 328,870 / 114,739; each step measured alone on the one before): animated images
  //   played in drawables (+7,157 / +2,964: schedule/observers/animated-images.js, util/visibility.js now also in the core; WPT animated-gif, animated-gif-pinned-to-element-image,
  //   offscreen/animated-gif-worker), an ancestor change damages only when it can reach the drawables (+2,452 / +917: WPT onpaint), the focus ring of an image-map
  //   <area> (+2,003 / +620: WPT privacy/visited-link/image-map-area-visited-color-ignored), a drawable slotted into a canvas of a shadow tree (+697 / +146: WPT
  //   shadow-dom-slot-canvas-child), selectAllChildren / selectNodeContents of a canvas (+599 / +184: WPT visited-link-custom-selection-color-ignored), the
  //   geometry methods on an inner SVG drawable (+16 bytes: WPT canvas-transform-get-set)
  // 316 -> 318 KB, gzip 110 -> 110.75 KB (+1,898 / +716 bytes, 2026-10-23, measured 317,844 / 110,624): the references inside an external SVG <use> document resolved
  //   against that document (ids, classes and its <style> rules scoped to it), clip paths outside the drawable, the read-back rules on copied <use> targets, an empty
  //   box for a video whose poster fails to load
  // 318 -> 319.5 KB, gzip 110.75 -> 111.25 KB (+1,579 / +502 bytes, 2026-10-23, measured 319,423 / 111,126): the macOS overlay thumb of a scrollable listbox select
  // 319.5 -> 319.75 KB (+152 / +49 bytes, 2026-10-26, measured 319,575 / 111,175): a date / time field keeps its live border box, a <use> target copied from outside the
  //   drawable drops its filter attributes
  // 329 -> 332.5 KB, gzip 115 -> 116 KB (2026-10-26, measured 332,499 / 115,986 with both steps above merged; 328,870 / 114,739 with the animated images and the WPT
  //   steps alone): the two steps above were measured on separate branches; merged, the external <use> documents, the overlay listbox thumb and the date / time
  //   field box add their +3,629 bytes on top of the animated images and the WPT fixes
  // 332.5 -> 333 KB, gzip 116 -> 116.25 KB (+270 / +110 bytes, 2026-10-27, measured 332,769 / 116,096): scroll fixes: a mouse or pen over a scroller wakes the
  //   scheduler (its plan and pages before the first gesture), a composed scroll step is input for the runaway guard, the scrollport at its layout size
  // 333 -> 333.75 KB, gzip 116.25 -> 116.5 KB (+932 / +341 bytes, 2026-10-27, measured 333,701 / 116,437): the scroll compositor on WebKit (iOS / Safari): the image's
  //   css px layout grid in the planner and the store (snapPx, rowOf), the source-over rounded port and the opaque flag
  // 333.75 -> 334.25 KB, gzip 116.5 -> 116.75 KB (+379 / +141 bytes, 2026-10-27, measured 334,080 / 116,578): spacers reach the clone at the live length to the
  //   LayoutUnit (clone.js onLiveGrid, layoutPx, runs below 1000 px): the drift between composed frames and the settled tile on rows of fractional height
  // 334.25 -> 335.5 KB, gzip 116.75 -> 117.25 KB (+1,325 / +477 bytes, 2026-10-27, measured 335,405 / 117,055): the scroll compositor on Gecko (Firefox): the
  //   planner's Gecko rules (1x only, the content whose painting no clip edge changes: clipInvariant over every element and its pseudo-elements, the unverified
  //   elements), whole-pixel offsets in the store (wholeRow), the refused rounded port, the re-plan after a change inside the content
  // 335.5 -> 335.75 KB (+338 / +127 bytes, 2026-10-27, measured 335,743 / 117,182): a canvas that never paints no longer counts as waiting for its first snapshot for good
  //   (it kept every build inside the frame and stopped the scroll compositor of the page), a refused scroller is planned again once it has moved on screen
  // 335.75 -> 332 KB, gzip 117.25 -> 112.25 KB (-3,772 / -5,117 bytes, 2026-10-27, measured 331,972 / 112,066): a Terser pass over esbuild's minified output
  //   (scripts/build.mjs TERSER; the same code, the readable bundle unchanged)
  // 332 -> 333.75 KB, gzip 112.25 -> 112.75 KB (+1,775 / +585 bytes, 2026-10-29, measured 333,747 / 112,651): the first touch gesture is composed: on a touch-first
  //   device the visible scrollers the tiles found are planned ahead at rest (two pages each, once until scrolled; the work still queued stops when a finger lands),
  //   and a touch contact or pan changes no :hover chain, only a tap does, as natively (the contact's damage dropped the list's pages at every gesture). iOS Simulator: 0 plain builds at the start of a gesture
  //   instead of 2-9, the first canvas update 1-8 ms after the first scroll event
  // 333.75 -> 334 KB (+39 / +3 bytes, 2026-10-29, measured 333,786 / 112,654): the caret colour asks the engines bundle first (Safari's accent caret for `caret-color: auto`)
  // 334 -> 337.25 KB, gzip 112.75 -> 114 KB (+3,334 / +1,181 bytes, 2026-10-29, measured 337,120 / 113,835): the WPT re-pin at 5ccef26d (Canary 159 rules): SVG resources
  //   scoped to the drawable canvases (any resource inside one is copied with its painting properties pinned, outside them a filter, paint server or marker is
  //   ignored), descendant filters stripped under a tainted filter in copied resources, the own backdrop-filter without foreign url() filters (it tainted the
  //   canvas), resource changes outside the drawables repaint them, and no snapshot for a drawable in the top layer
  // 337.25 -> 338.5 KB, gzip 114 -> 114.5 KB (+1,235 / +455 bytes, 2026-10-30, measured 338,355 / 114,290): the scroll compositor composes Safari's author-styled
  //   classic bars: WebKit's thumb geometry in whole css px (webkit-bar-geometry.js, scroll-emulation.js webkitStyledBar / webkitStyledMinThumb, shared by the clone's bar)
  //   and the planner's checks (scroll-pages.js webkitBar: buttons, track margins, the minimum)
  // 338.5 -> 339 KB, gzip 114.5 -> 114.75 KB (+538 / +206 bytes, 2026-10-30, measured 338,893 / 114,496): the scroll compositor composes Safari's system classic
  //   bars: AppKit's knob geometry (webkit-bar-geometry.js webkitSystemKnob, shared with the engines bundle's painter) and the planner's checks (scroll-pages.js
  //   webkitSystemBar: the measured gutters, scrollbar-color, the engines bundle)
  // 339 -> 340.75 KB, gzip 114.75 -> 115.25 KB (+1,841 / +567 bytes, 2026-10-30, measured 340,734 / 115,063): a form control's state written by script repaints it
  //   (schedule/observers/control-state.js: the setters of value, valueAsNumber, valueAsDate, checked, indeterminate, selectedIndex and selected, stepUp / stepDown /
  //   setRangeText and form.reset() wrapped; a slider set by script kept its old thumb beside the new one)
  // 340.75 -> 341.25 KB (+302 / +130 bytes, 2026-10-30, measured 341,036 / 115,193): the scale of a box read from its fractional layout size (util/box-scale.js boxScale / layoutSize) instead of the rounded offsetWidth / offsetHeight, and the
  //   listbox reveal's fractional scrollport (a listbox at DPR 2.625 was scrolled 2 device px too far)
  // 341.25 -> 341.75 KB, gzip 115.25 -> 115.75 KB (+635 / +323 bytes, 2026-10-30, measured 341,671 / 115,516): a rejected tile decode says whether its SVG was well-formed
  //   XML, with the parser's first error and the markup around it (snapshot/store/decode.js xmlChecked; WebKit reports a malformed SVG as 'Loading error.', like a failed load)
  // 341.75 -> 342 KB (+274 / +135 bytes, 2026-10-31, measured 341,945 / 115,651): a spacer of 1000 px or more is written in two exact parts (snapshot/capture/clone.js
  //   spacerHeight) instead of the box being cloned with all its children (a long table out of view was in every tile of a large drawable: F4 at 2,000 elements 54-57 tasks
  //   over 8.33 ms per 30 author updates, 3-8 after)
  // 342 -> 342.5 KB, gzip 115.75 -> 116 KB (+471 / +202 bytes, 2026-10-31, measured 342,416 / 115,853): a build that is cheap but whose tile would land in the same task
  //   over one 120 Hz frame starts its decode in the next task (snapshot/store/pump.js LONG_TASK_MS, the landing cost per drawable measured in store.js): F4 headed,
  //   1,000 elements, 16 / 13 tasks over 8.33 ms per 30 author updates before, 1 / 1 / 0 after
  // 342.5 -> 343 KB, gzip 116 -> 116.25 KB (+501 / +159 bytes, 2026-11-02, measured 342,917 / 116,012): a refused draw names its cause and fix (api/validate.js notDrawable;
  // a wrapper without the drawable attribute was reported only as 'not a drawable descendant')
  // 343 -> 343.5 KB (+420 / +177 bytes, 2026-11-02, measured 343,337 / 116,189): a drawable drawn or captured with a zero-width or zero-height border box logs one
  //   console warning that names the cause and fix (api/validate.js warnZeroSize; a playground stage of absolutely positioned children drew nothing, silently)
  // 343.5 -> 343.75 KB, gzip 116.25 -> 116.5 KB (+255 / +109 bytes, 2026-11-02, measured 343,592 / 116,298): resources released with their owner: an animated
  //   image's ImageDecoder is closed when the image dies or its open fails, and its source data: URL dropped once nothing shows it (schedule/observers/animated-images.js);
  //   a canvas's CSS bundle is dropped when its record is detached or disposed (snapshot/capture/css-collector.js; every bundle stayed until uninstall)
  // 343.75 -> 346.5 KB, gzip 116.5 -> 117.5 KB (+2,623 / +976 bytes alone, 2026-11-02, measured 346,215 / 117,274 with the step above): options.maxTotalSurfaceBytes bounds every retained surface
  //   (snapshot/store/store.js fits / overBudget / memoryFreed: surfaces pinned by ElementImages, the commit-time check of new surfaces and copies, caret and overlay
  //   copies skipped; scroll-compose.js bytes / shed and the page budget): 2x the budget with pinned surfaces and 11x with caret blinks, 0 reports, before
  // 346.5 -> 347.5 KB, gzip 117.5 -> 118 KB (+981 / +390 bytes, 2026-11-02, measured 347,196 / 117,664): recovery from a budget refusal once memory is freed (store.js
  //   memoryFreed on every release, BUS.MEMORY_FREED wakes the scheduler, a refused drawable is settled), overlay backdrops counted, refused, shed and released
  //   (text-paint.js createBackdropCache), the least recently used scroll caches shed only until the surface fits (scroll-compose.js shed)
  // 347.5 -> 348.5 KB, gzip 118 -> 118.25 KB (+1,137 / +398 bytes alone, 2026-11-02, measured 348,384 / 118,085 with the step above): the frame loop sleeps until
  //   a deferred build is due (schedule/scheduler.js mayRest / rest, snapshot/store/pump.js PumpResult.quietUntil, store.js host.busy) and the canvas with the oldest
  //   damage builds first (pump.js runPump: two always-dirty canvases at 4.1 ms per build built 120 / 0 times in 120 rounds)
  // 348.5 -> 349.5 KB, gzip 118.25 -> 118.5 KB (+991 / +369 bytes, 2026-11-03, measured 349,379 / 118,463): a script seek or timing change of a paused, finished or
  //   idle animation repaints the drawable (schedule/observers/animation-observer.js: the Animation timing methods and setters and the effect edits are wrapped;
  //   a 15 Hz scrubber over paused animations painted 0 times per second before)
  // 349.5 -> 350.75 KB, gzip 118.5 -> 119 KB (+1,220 / +482 bytes, 2026-11-04, measured 350,616 / 118,951): the caret of a focused field follows a composed scroll
  //   step (store.js liveCaret: measured again from the live field) and is clipped to where the field shows (clipOf: its scrolling ancestors; the compositor's pinned
  //   sticky elements cut out); a transparent caret has no patch. Before, the caret stayed where the field was for the whole gesture (35 of 86 composed paints)
  // 350.75 -> 351 KB, gzip 119 -> 119.15 KB (+317 / +142 bytes, 2026-11-04, measured 350,933 / 119,093): the scroll compositor counts its refusals by reason
  //   (scroll-compose.js refusedBy, noPlan: scale, shape, budget, pinned, focus, selection, plan), reported in stats.snapshot.scroll.refusedBy
  // 351 -> 351.5 KB, gzip 119.15 -> 119.3 KB (+321 / +154 bytes, 2026-11-04, measured 351,254 / 119,247): the scroll planner yields every 3 ms inside its scan and
  //   its hit-test grid and checks the scroller between steps (scroll-pages.js: the grid over a 10,000-row list ran 113-120 ms in one task in Chrome 156); one
  //   computed-style read per cloned element, shared with the state sync (clone.js, state-sync.js: clone time -6.5 % for 5,000 elements in Safari 27)
  // 351.5 -> 352 KB, gzip 119.3 -> 119.55 KB (+639 / +264 bytes, 2026-11-04, measured 351,893 / 119,511): a plan made in steps is made again after damage between two
  //   steps that an installed plan would not survive, and checks the port for an obstruction (scroll-compose.js Pending); focus and selection checked between steps;
  //   a change of position or z-index is whole-drawable damage (damage-rect.js). Before, a box that became fixed during the plan was composed at its old place
  // 352 -> 352.25 KB, gzip 119.55 -> 119.65 KB (+195 / +84 bytes, 2026-11-04, measured 352,088 / 119,595): the caret patch is put back before a composed step only
  //   when it lies across the port's edge (store.js scrollStep, caret-patch.js meets); the save and put-back pair at every step ran a focused list at 94 updates a
  //   second instead of 118 on an iPad (Safari, 120 Hz)
  // 352.25 -> 356.5 KB, gzip 119.65 -> 121.25 KB (+4,129 / +1,482 bytes, 2026-11-05, measured 356,325 / 121,097): the scroll compositor checks what a plan vouched for
  //   where it can change: the port in pixels before the first composition (scroll-compose.js vet, vetPixels; clone.js the cover tile), a change inside the port
  //   against the elements outside the scroller (scroll-pages.js quietOutside, mayPaint), a changed pinned element against the pin requirements. Before, a box with
  //   pointer-events: none over a list and a header turned translucent were composed wrong (12,000 of 104,000 pixels each)
  // 356.5 -> 357.25 KB, gzip 121.25 -> 121.5 KB (+881 / +357 bytes, 2026-11-05, measured 357,212 / 121,469): a sticky header without a z-index is pinned where
  //   nothing else of the scroller paints over it (scroll-pages.js ownLayer, the flex item z-index), and the planner names that refusal (refusedBy.sticky). Before,
  //   every such header refused the plan: on an iPad 76-94 canvas updates a second instead of 116 while the list scrolled
  // 357.25 -> 360.75 KB, gzip 121.5 -> 123 KB (+3,433 / +1,347 bytes, 2026-11-05, measured 360,645 / 122,816): a :hover rule counts for a drawn source only where it can
  //   match (css-rewrite.js hoverScope and selectorTokens, the tracker's token filter and per-drawable cache), a finger's press and tap through an effect (setMappedPress,
  //   mappedTarget, the tap outside the canvas)
  // 360.75 -> 361.75 KB, gzip 123 -> 123.25 KB (+863 / +247 bytes, 2026-11-05, measured 361,508 / 123,063): ScrollPlan.unlayered, the check of a change inside
  //   a list whose pinned header has no z-index (a row that gets a layer of its own after the plan made the composed steps hide it under the header's tile)
  // 361.75 -> 362.25 KB (+463 / +86 bytes, 2026-11-05, measured 361,971 / 123,149): the neutral form of a :hover rule makes every other pseudo-class state-free
  //   (css-rewrite.js anyState; a `.b:hover:focus` kept its :focus, and the hover look stayed on the canvas after the mouse left the focused button)
  // 361.75 -> 362 KB (+431 bytes, gzip 123,201 under its ceiling, 2026-11-05, measured 361,939): an element outside a list of effective opacity 0 paints nothing (scroll-pages.js faded), and the
  //   cover check renders the port in two colours (an overlay of exactly the one colour of 0.1.0-preview.24 passed it)
  // -> 362.5 KB, gzip 123.25 -> 123.5 KB (2026-11-05, measured 362,402 / 123,298): the two changes above together (+894 / +235 from 361,508 / 123,063)
  // 362.5 -> 364 KB, gzip 123.5 -> 124 KB (+1,528 / +621 bytes, 2026-11-06, measured 363,930 / 123,919): the planner refuses an element outside a list that
  //   blends with it over its port (scroll-pages.js unblended; an overlay in mix-blend-mode: saturation passed both cover colours), one style read per outside
  //   check; the cover tiles of a plan from one capture and their checks read ahead of the pages (scroll-compose.js build, vet; capture.js the further fills),
  //   since the second cover colour cost three post-frame jobs more before the first composition (+46 ms on an iPad, 0.1.0-preview.25)
  // 364 -> 364.25 KB (+175 / +53 bytes, gzip 123,972 under its ceiling, 2026-11-06, measured 364,105): dispose and the removal of a drawable drop its queued side
  //   builds, and the scroll pages and tiles a decode still in flight reaches are let go at once (store.js dropEntry and dispose, scroll-compose.js forget); a
  //   store kept through a kept HicInstalled reported needsPump() true for good and kept 2 internal 600 x 500 surfaces reachable after an uninstall
  // 364 -> 365.25 KB, gzip 124 -> 124.5 KB (+1,094 / +349 bytes, 2026-11-06, measured 365,024 / 124,268): a blended element outside a list clipped whole by an
  //   ancestor of no area composes (scroll-pages.js clippedAway, emptyClip, moves; 0.1.0-preview.26 refused the plan)
  // 364 -> 364.25 KB (+212 / +60 bytes, 2026-11-06, measured 364,142 / 123,979): the event bridge keeps each canvas listener's passive flag and its forwarder on
  //   the layer is passive exactly when every listener it serves is (a passive touch listener on the canvas became a non-passive one on the layer)
  // 365.25 -> 365.5 KB (2026-11-06, measured 365,411 / 124,382 with all three changes: the clipped overlay, the side builds dropped at dispose, the event bridge)
  // 365.5 -> 365.75 KB (+262 / +113 bytes, gzip 124,492 under its ceiling, 2026-11-07, measured 365,667): whenPainted over a native implementation records the
  // native paint events (install.js installNative); before it, whenPainted in modes native and native-bridged never resolved at once after a paint
  // 365.75 -> 366.5 KB, gzip 124.5 -> 124.75 KB (+710 / +204 bytes, 2026-11-07, measured 366,377 / 124,696): a passive canvas listener next to a non-passive one of the
  // same type and phase cannot cancel the event, as natively (event-bridge.js asPassive; external audit of 1.0.0-rc.1)
  // 366.5 -> 365.5 KB, gzip 124.75 -> 124.5 KB (-1,066 / -314 bytes, 2026-11-07, measured 365,311 / 124,382): one forwarder per canvas listener, as passive as its
  // listener, in place of the shared forwarder and the temporary Event.prototype patch (a reference to the native preventDefault saved before install bypassed it;
  // external audit of 1.0.0-rc.2)
  // 365.5 -> 366 KB, gzip 124.5 -> 124.75 KB (+445 / +147 bytes, 2026-11-09, measured 365,798 / 124,535): a once canvas listener runs once across the event of a
  // relocated child and one aimed at the canvas (event-bridge.js guardOnce, releaseCanvasListeners) and the limit after an uninstall in the tree-identity row
  // (external audit of 1.0.0-rc.4)
  // 366 -> 366.75 KB, gzip 124.75 -> 125 KB (+779 / +238 bytes, 2026-11-09, measured 366,577 / 124,773): the event bridge as one ordered registry per canvas whose
  // methods last while the canvas is managed (on* handlers as entries, false cancels; a reinstall restores the registrations in order) and the restoration rule in
  // the tree-identity row (about 250 of the bytes); found by the listener matrix (TEST-PLAN 2.3) after the external audit of 1.0.0-rc.5
  // 366.75 -> 367.5 KB (+642 / +203 bytes, 2026-11-10, measured 367,253 / 124,990; gzip stays under 125 KB): the ancestor chain of a canvas follows every move
  // (the registry's tree-change signal, suspended canvases reconciled when a shadow host comes back) and the clone root takes the language the browser gives a
  // canvas in a shadow tree (clone.js shadowLanguageOf; external audit of 1.0.0-rc.7)
  // 367.5 -> 368 KB, gzip 125 -> 125.5 KB (+734 / +368 bytes, 2026-11-10, measured 367,987 / 125,358): the cover check of the scroll compositor leaves out the
  // corner pixels of its tiles on WebKit (ScrollPlan.softCorners), renders those tiles with one pixel per css px there, reads a tile whole where a read costs by
  // the call (scroll-compose.js vet), and sets its first fill on the finished clone (capture.js setCoverFill); before it Safari on macOS composed no scroller since
  // 0.1.0-preview.23
  // 374.5 -> 375 KB, gzip 127.75 -> 128 KB (+608 / +229 bytes over 374,336 / 127,697, 2026-11-12, measured 374,944 / 127,926): a drawable without a CSS box is
  // watched by a ResizeObserver instead of being checked every frame (store.js watchBox; a hidden page that kept changing held a 120 Hz frame loop)
  // Before: 368 -> 374.5 KB, gzip 125.5 -> 127.75 KB (+6,288 / +2,319 bytes, 2026-11-10, measured 374,275 / 127,677): selectors that count siblings are tied to the
  // containers they reach (css-shake.js structureOf: the selector reader is about 4 KB of it; clone.js siblingRules), where one such selector anywhere turned the
  // merging of spacers and the cut of the tail off for every drawable (a 1,000-element drawable on an iPad: 30 updates a second instead of 59), and a spacer takes
  // the margins that collapsed through the child it stands for (clone.js throughMargin; a tile 10 px off without it)
  // 375 -> 375.25 KB, gzip 128 -> 128.25 KB (+182 / +87 bytes, 2026-11-12, measured 375,126 / 128,013): an element with a backdrop-filter that paints nothing of its
  // own gets a transparent background layer in the clone, without which Chrome 157's SVG image renderer skips its backdrop-filter (clone.js; four WPT tests pass),
  // and such an element outside a scroller over its port refuses a scroll plan as a blend does (scroll-pages.js blending)
  // 375.25 -> 375.75 KB (+388 bytes over 375,126, 2026-11-12, measured 375,514 / 128,157): the paint gate holds a change of more drawables than one round builds
  // (DamageTracker.seq, Job.startSeq, store.js coherenceOpen), and the scroll compositor's backdrop-filter refusal applies where the snapshot paints one (paintsBackdrop)
  // 375.75 -> 376.75 KB, gzip 128.25 -> 128.5 KB (+1,103 / +454 bytes over 1.0.1, 2026-11-20, measured 376,625 / 128,484): checkVisibility with the opacity check
  // reads the native chain (the child, its ancestors up to the layer, the canvas and its ancestors) instead of the transparent layer (live/visibility-bridge.js)
  // 376.75 -> 377.75 KB, gzip 128.5 -> 129 KB (+1,028 / +309 bytes, 2026-11-20, measured 377,653 / 128,793): changedElements lists what Chromium repaints after a width / height
  // write (the context kind recorded by a getContext wrapper) and after a new canvas transform or clip (Scheduler.markChanged; issue #150)
  // 377.75 -> 378.75 KB, gzip 129 -> 129.25 KB (+1,052 / +340 bytes over 1.0.2, 2026-11-21, measured 378,705 / 129,133): a rule the CSSOM serialises with empty
  // declarations (a var() shorthand partly overridden) is copied as the sheet's own text wrote it (css-collector.js sourceRules)
  // 378.75 -> 381.5 KB, gzip 129.25 -> 130.5 KB (+2,740 / +1,167 bytes over 1.0.3, 2026-11-24, measured 381,445 / 130,299): a tile of English or Italian text
  // drops the unused unicode-range subsets of a split face (capture/font-subsets.js; snapshots 15-64 % smaller with subset fonts), and the snapshot's <svg> root
  // carries the page root's font for rem, rlh, rex and rch (svg-builder.js rootFontStyle)
  // 381.5 -> 383.75 KB, gzip 130.5 -> 131.5 KB (+2,203 / +1,194 bytes over 1.0.4, 2026-12-01, measured 383,648 / 131,493): the WPT update of 2026-12-01 (the
  // object-fit rectangle, a drawable canvas as a stacking context, main-thread OffscreenCanvas commits) and the shadow trees of drawables (closed and late roots)
  // 383.75 -> 385 KB, gzip 131.5 -> 132 KB (2026-12-01, measured 384,826 / 131,828, +1,178 / +335): drawables inside the open shadow roots of canvas children
  // (live/drawables.js shadowDrawables and upFrom, a geometry sheet per shadow root in live-layer.js rulesFor)
  // 385 -> 385.25 KB, gzip 132 -> 132.25 KB (2026-12-01, measured 385,227 / 132,026, +401 / +198): the snapshot reads a main-thread 2D OffscreenCanvas
  // itself instead of its placeholder (util/offscreen-sources.js)
  // 385.25 -> 386.25 KB, gzip 132.25 -> 132.5 KB (2026-12-16, measured 386,120 / 132,381, +893 / +355): no mirrored stylesheet rebuilt for a resize, the style text of a snapshot
  // rewritten once for the canvases that share it
  // 386.25 -> 387.25 KB, gzip 132.5 -> 132.75 KB (2026-12-17, measured 387,014 / 132,672, +961 / +302): a first build borrows from the cost bucket and goes first, a resize
  // that keeps the raster is no damage, writes on managed layer nodes and attribute writes of the same value not observed
  // 387.25 -> 391 KB, gzip 132.75 -> 134.25 KB (2026-12-18, measured 390,801 / 133,958, +3,787 / +1,286): canvases on hold and their pictures, a canvas that comes back with
  // its source, `livefirst`, the first picture spread over frames, the mirrored rules kept per canvas
  // 391 -> 392 KB, gzip 134.25 -> 134.5 KB (2026-12-18, measured 391,848 / 134,359, +1,047 / +401): `:scope` resolved against the node a query is called on and the scoping root of a
  // rule, one canvas per rewritten selector, images decoded in the paint of a WebKit snapshot
  // 392 -> 395.5 KB, gzip 134.5 -> 135.75 KB (2026-12-21, measured 395,209 / 135,444, +3,361 / +1,085): the WPT of 2026-12-20. Top-layer children keep their position,
  // pointer input and no canvas transform, clip paths outside every canvas ignored (clone and live element), the flat tree for where a resource lies, slot changes repaint,
  // a tile held for a filter image
  // 395.5 -> 398.5 KB, gzip 135.75 -> 136.75 KB (2026-12-22, measured 398,302 / 136,484, +3,093 / +1,040): builds thrown away at startup (DomLoom's demo). The drop log
  // with the change that superseded each build (stats.snapshot.drops), attribute tests of ancestors compared for the old and new value, the scratch sheets owned
  // 398.5 -> 401.75 KB, gzip 136.75 -> 137.75 KB (2026-12-22, measured 401,606 / 137,635, +3,304 / +1,151): a drawable styled through :has() or a sibling selector by
  // the page around its canvas (stubs of the siblings above the canvas, :has() answered by the live element, the watcher of both)
  // 401.75 -> 403 KB, gzip 137.75 -> 138.25 KB (2026-12-22, measured 402,745 / 138,086, +1,139 / +451): the :has() answers asked only of the elements their subject
  // selects, and through querySelector(':scope X') where that is the same answer (13 ms per build on a page with 300 :has() rules before)
  // 403 -> 405 KB, gzip 138.25 -> 139 KB (2026-12-23, measured 404,983 / 138,823, +2,238 / +737, agreed with the maintainer): Safari without a whole-page restyle per
  // geometry write (slotted rules, adopted sheets per canvas), the caret's pixels taken from the tile, a slow or stuck decode that no longer stops the builds
  // 405 -> 406.25 KB, gzip 139 -> 139.5 KB (2026-12-23, measured 405,999 / 139,344, +1,016 / +521, agreed with the maintainer): horizontal scrollers composed from cached pages
  // 406.25 -> 407.25 KB, gzip 139.5 -> 140 KB (2026-12-23, measured 406,998 / 139,865, +999 / +521, a fix, by the maintainer's rule): :active scoped as :hover, scrollers brought into view planned
  // ahead, the rubber band composed
  // 407.25 -> 410.25 KB, gzip 140 -> 141 KB (2026-12-24, measured 410,124 / 140,927, a fix, by the maintainer's rule): one :has() watch per page, the caret of a new focus waits for its tile
  // 410.25 -> 412.25 KB, gzip 141 -> 141.75 KB (2026-12-25, measured 412,090 / 141,632, a fix, by the maintainer's rule): resets and radio groups followed, rules written by scripts kept, Firefox number fields
  // 412.25 -> 414 KB, gzip 141.75 -> 142.375 KB (2026-12-25, measured 413,832 / 142,251, a fix, by the maintainer's rule): var() shorthands that the CSSOM leaves out told apart, or read from the live elements
  // 414 -> 415 KB, gzip 142.375 -> 142.75 KB (2026-12-25, measured 414,546 / 142,538, a fix, by the maintainer's rule): the Android listbox thumb over the selected option, :in-range / :out-of-range of a Firefox number field
  // 415 -> 416 KB, gzip 142.75 -> 143.25 KB (2026-12-25, measured 415,893 / 143,105, a fix, by the maintainer's rule): viewport units in custom properties, inline styles and SVG attributes, vh on phones, the redraw after a window resize
  // 416 -> 417 KB, gzip 143.25 -> 143.75 KB (2026-12-26, measured 416,638 / 143,464, a fix, by the maintainer's rule): attributes of the canvas itself, the exact specificity of `canvas .x`
  // 417 -> 417.25 KB (2026-12-26, measured 417,178, a fix, by the maintainer's rule): the texts of a Safari clone handed to the engines bundle
  // 417.25 -> 417.5 KB (2026-12-26, measured 417,270, a fix, by the maintainer's rule): the elements of a Safari clone handed to the engines bundle with their texts
  // 417.5 -> 418.25 KB, gzip 143.75 -> 144.25 KB (2026-12-31, measured 418,031 / 144,063, a security fix, by the maintainer's rule): onpaint compiled by the platform, masked password fields, no typed text in a log
  // 418.25 -> 418.5 KB (2026-12-31, measured 418,378 / 144,186, a fix, by the maintainer's rule): the dots of a password field as each engine draws them, for its caret
  // 418.5 -> 418.75 KB, gzip 144.25 -> 144.5 KB (2026-12-31, measured 418,601 / 144,282, a fix, by the maintainer's rule): onpaint allowed by the hash of its text, no typed password in a stand-in
  // -> 419.75 KB, gzip 145 KB (2027-01-01, measured 419,572 / 144,768, a fix, by the maintainer's rule): the picture of an <img> that gets a new address
  // -> 420.5 KB, gzip 145.25 KB (2027-01-01, measured 420,355 / 145,035, a fix, by the maintainer's rule): the picture copied from an <img> whose address can no longer be read
  // -> 421.25 KB, gzip 145.5 KB (2027-01-01, measured 420,973 / 145,290, a fix, by the maintainer's rule): a canvas that goes writes in no stylesheet of the document
  // -> 424.5 KB, gzip 146.75 KB (2027-01-01, measured 424,156 / 146,495, a fix, by the maintainer's rule): an element moved twice is cleared where the picture shows it (damage-rect.js), a pump that waits for a frame (pump.js)
  'hic-live-polyfill.iife.min.js': { target: 150 * KB, ceiling: 424.5 * KB, gzip: 146.75 * KB },
  // 27 -> 27.5 KB (+432 bytes, 2026-10-14): NO_TARGET of the effects ABI (mapper chain and interposer); 27.5 -> 27.25 KB (-347 bytes): plugin ABI 1 removed (measured 27,037 / 10,540)
  // 27.25 -> 30.25 KB, gzip 10.75 -> 11.75 KB (+3,054 / +985 bytes, 2026-10-16, measured 30,091 / 11,525): plugin actions (the declared `actions` of ABI v2, handle.trigger and
  //   handle.settled with their validation messages, superseding, and the pending promises across removal, disable, failure and device loss)
  // 30.25 -> 32.25 KB, gzip 11.75 -> 12.25 KB (+2,096 / +684 bytes, 2026-10-19, measured 32,187 / 12,209): the off-screen pause (the visibility watch with its scroll
  //   check for jumps into view, the paused frame hook, settle frames for pending actions, the new stats fields)
  // 32.25 -> 32.5 KB, gzip 12.25 -> 12.5 KB (+141 / +42 bytes, 2026-10-21, measured 32,358 / 12,251): the interposer reads the mapped element's cursor without
  //   the cursor it put on the layer (an inherited cursor kept the previous target's cursor everywhere)
  // 32.5 -> 39 KB, gzip 12.5 -> 14.5 KB (+6,394 / +2,017 bytes, 2026-10-22, measured 38,752 / 14,268): the effects over a browser's own implementation (the native
  //   source provider and its paint-driven frame source with the cap phase, the hit-test geometry and the native interposer, the native API checks of createHost)
  // 39 -> 39.25 KB (+329 / +162 bytes, 2026-10-22, measured 39,081 / 14,430): the hover sync element of mode native shared per document and changed inside a closed
  //   shadow root, so the page's MutationObservers see no record per pointer move and no author rule can give it a box
  // 39.25 -> 38.75 KB, gzip 14.5 -> 14 KB (-360 / -619 bytes, 2026-10-27, measured 38,721 / 13,811): the Terser pass over esbuild's minified output
  // 38.75 -> 39.5 KB (+598 / +185 bytes, 2026-10-30, measured 39,319 / 13,996): the scale of a box read from its fractional layout size (util/box-scale.js boxScale / layoutSize) instead of the rounded offsetWidth / offsetHeight
  //   (native-geometry.js contentBoxOf: the canvas box of the effect host)
  // gzip 14 -> 14.25 KB (+29 / +16 bytes, 2026-11-02, measured 39,348 / 14,012): the shared BUS topics gain MEMORY_FREED (contracts/events.js)
  // 39.5 -> 39 KB, gzip 14.25 -> 14 KB (-456 / -211 bytes, 2026-11-04, measured 38,884 / 13,801): contracts/events.js marks its frozen tables pure, so a bundle
  //   carries only the tables it reads (the effects bundle no longer carries EVENTS)
  // 39 -> 39.5 KB, gzip 14 -> 14.25 KB (+569 / +185 bytes, 2026-11-04, measured 39,453 / 13,986): a finger focuses and activates the mapped control on a tap,
  //   not when it lands (interposer.js, native-interposer.js TAP_SLOP); a drag across a field (a lens, a scroll) focused it and would raise the keyboard
  // 39.5 -> 40.25 KB (+586 / +161 bytes, 2026-11-05, measured 40,039 / 14,147): a finger moves no :hover through an effect (interposer.js onFingerMove, the press
  //   that activates without hovering, the tap that hovers, the pointerleave of a finger)
  // 40.25 -> 41 KB, gzip 14.25 -> 14.5 KB (+796 / +281 bytes, 2026-11-10, measured 40,948 / 14,463): EffectPluginContext.localPoint (effect-host.js localPoint, the place of
  //   each mapper in the chain, input-mapper.js mapAfter): a plugin under another one reads the pointer where it is seen in its own picture
  // 41 -> 41.25 KB, gzip 14.5 -> 14.75 KB (+239 / +95 bytes over the 40,999 / 14,486 of EffectHost.mapPoint, 2026-11-11, measured 41,238 / 14,581): the host option
  //   `hdr` (gpu-presenter.js: a float canvas with the extended tone mapping where the browser takes it; EffectPluginContext.hdr, EffectHostStats.hdr)
  // 41.25 -> 41.5 KB (+218 bytes over 41,238, 2026-11-11, measured 41,456 / 14,657): the interposer opens the list of a re-targeted drop-down select
  //   (interposer-controls.js openPicker: showPicker()), which a re-targeted press could not open
  // 41.5 -> 44.5 KB, gzip 14.75 -> 15.75 KB (+2,996 / +897 bytes over 41,456 / 14,657, 2026-11-11, measured 44,452 / 15,554): the host option `under`, a second
  // live page beneath the source (its provider, texture, upload, fill geometry, inert handling, a mapper's point on it, the interposer's hit test inside it)
  // 44.5 -> 44.75 KB (+136 bytes over 44,484, 2026-11-19, measured 44,620 / 15,616): the passthrough's pipeline compiled with createRenderPipelineAsync in createPresenter
  //   (Safari froze the page at a synchronous pipeline's first use)
  // 44.75 -> 46 KB, gzip 15.75 -> 16.25 KB (+1,277 / +475 bytes over 1.0.2, 2026-11-21, measured 45,897 / 16,091): the clicks of a re-targeted gesture (click-guard.js):
  //   the native click and dblclick swallowed at the window, the drawn element's own click at the mapped point, the click unit of a press without a control
  // 46 -> 47.75 KB, gzip 16.25 -> 16.75 KB (+1,722 / +493 bytes, 2026-11-21, measured 47,619 / 16,584): the host options `device` (the page's GPUDevice or a function
  //   that returns it, its loss reported with what to do) and `alphaMode` ('premultiplied': premultiplied uploads and passthrough)
  // 47.75 -> 48.25 KB (2026-12-17, measured 47,983 / 16,659, +364 / +75): the effect canvas sized before its render pipeline resolves (gpu-presenter.js targetSize),
  //   its old size put back when the pipeline fails
  // 48.25 -> 52 KB, gzip 16.75 -> 18 KB (2026-12-18, measured 51,785 / 17,766, +3,802 / +1,107): EffectHost.pause / resume and the picture of a paused canvas, the re-entry of a
  // source, an upload rendered in the frame after it
  // 52 -> 52.25 KB (2026-12-18, measured 52,068 / 17,825, +283 / +59): the input map and the press of the last visit dropped when a source comes back
  // 52.25 -> 52.5 KB (2026-12-25, measured 52,338 / 17,909, +300 / +90, a fix, by the maintainer's rule): the size of the source texture over a native implementation
  // 52.5 -> 52.75 KB (2026-12-25, measured 52,526, a fix, by the maintainer's rule): one frame of a paused host whose source changed size
  // 52.75 -> 53 KB, gzip 18 -> 18.25 KB (2026-12-26, measured 52,863 / 18,060, a fix, by the maintainer's rule): one frame of a paused host whose canvas changed size
  'hic-live-effects.iife.min.js': { target: 53 * KB, ceiling: 53 * KB, gzip: 18.25 * KB },
  // 11 -> 11.5 KB (2026-10-14): getElementImageDefaultSize over the earlier ElementImage.width/height (measured 11,132 / 4,295)
  // 11.5 -> 14 KB, gzip 4.5 -> 5.5 KB (+2,581 / +957 bytes, 2026-10-16, measured 13,857 / 5,307): Safari Technology Preview's HTML-in-Canvas internal feature, measured
  //   live (paint requests for a build that fires paint only from requestPaint(), the standard size of a sizeless draw, no transform rule on a build without geometry methods)
  // gzip 5.5 -> 5.25 KB (-60 / -206 bytes, 2026-10-27, measured 13,827 / 5,113): the Terser pass over esbuild's minified output
  // 14 -> 13.5 KB, gzip 5.25 -> 5 KB (-399 / -218 bytes, 2026-11-04, measured 13,457 / 4,909): contracts/events.js marks its frozen tables pure (unused tables dropped)
  // 13.5 -> 14.25 KB, gzip 5 -> 5.25 KB (+554 / +173 bytes, 2026-11-06, measured 14,011 / 5,082): the WebGPU and WebGL rows on the measured Chrome 154 and 155
  //   builds (a standard drawElementImageToTexture mapped where the native one of a legacy build takes the earlier destination dictionary, the unsized mapping,
  //   the three-argument upload)
  // 14.25 -> 14.75 KB, gzip 5.25 -> 5.5 KB (2026-12-31, measured 14,569 / 5,321, a security fix, by the maintainer's rule): onpaint compiled by the platform
  // 14.75 -> 15 KB (2026-12-31, measured 14,764, a fix, by the maintainer's rule): onpaint allowed by the hash of its text
  'hic-live-native-bridge.iife.min.js': { target: 15 * KB, ceiling: 15 * KB, gzip: 5.5 * KB },
  // the Gecko / WebKit painters, outside the core; 40 -> 38.5 KB (2026-10-15, measured 38,295 / 14,794, with the control rules that left the core)
  // 38.5 -> 42 KB, gzip 15 -> 16.25 KB (+3,509 / +1,244 bytes, 2026-10-16, measured 41,804 / 16,038): the iOS control look (system tint, pill buttons and pop-ups from the computed
  //   style, the colour-well hue ring, medium-style date pills, no spin button, popup labels pinned) and the iOS classification of the engine
  // 42 -> 42.25 KB (+411 bytes, 2026-10-16, measured 42,215): the search field's magnifier is probed from layout (Safari Technology Preview 254 has none) instead of
  //   assumed from Safari >= 27
  // 42.25 -> 41.75 KB, gzip 16.25 -> 16 KB (-563 / -254 bytes, 2026-10-27, measured 41,576 / 15,925): the Terser pass over esbuild's minified output
  // 41.75 -> 44.25 KB, gzip 16 -> 17 KB (+2,428 / +938 bytes, 2026-10-29, measured 44,004 / 16,863): Safari's accent caret (webkit-caret.js: `caret-color: auto` paints the
  //   system accent unless an author colour applies, which Safari does not expose: the page's colour and caret-color declarations are read and matched on the caret's chain)
  // 44.25 -> 45 KB, gzip 17 -> 17.25 KB (+757 / +227 bytes, 2026-10-30, measured 44,900 / 17,142): Safari's system classic bar drawn with AppKit's knob geometry
  //   (webkitSystemKnob: whole css px, a 20 / 16 px minimum) and its vertical knob as a box of its own, which the scroll compositor captures and moves
  // 45 -> 45.75 KB, gzip 17.25 -> 17.5 KB (+615 / +153 bytes, 2026-10-30, measured 45,515 / 17,295): the scale of a box read from its fractional layout size (util/box-scale.js boxScale / layoutSize) instead of the rounded offsetWidth / offsetHeight
  //   (native-states.js pressOnThumb: Safari's slider press test)
  // 45.75 -> 45.875 KB (+252 / +103 bytes, 2026-11-04, measured 45,767 / 17,398): Safari's caret rules are read again after a style sheet change (webkit-caret.js
  //   resetCaretRules through EngineSkins.stylesChanged) and when a media condition they used changes its result (an edited declaration or a matchMedia change kept the old colour)
  // 45.875 -> 46.375 KB, gzip 17.5 -> 17.75 KB (+544 / +288 bytes, 2026-11-10, measured 46,325 / 17,697): a pinned control keeps the percentage of its width, with the
  //   page's min-width and max-width (native-controls.js pinnedSize; webkit-caret.js declaredWidth for Gecko, which has no CSS Typed OM); a px width there moved the readout
  //   beside a full-width range out of its grid row in Safari and Firefox
  // 46.375 -> 46.625 KB, gzip 17.75 -> 17.875 KB (2026-12-24, measured 46,599 / 17,778): whether a press repaints a control in Safari is decided where the control is drawn
  //   (native-controls.js, native-states.js noteSteady); before it every press on a restyled button rebuilt its drawable twice
  // 46.625 -> 46.75 KB (2026-12-24, measured 46,708 / 17,861): the pressed look of iPadOS controls (webkit-skins.js IOS_PRESSED)
  // 46.75 -> 54.5 KB, gzip 17.875 -> 21 KB (2026-12-26, measured 54,323 / 20,952, a fix, by the maintainer's rule): the text of a Safari picture on the page's baselines
  //   (webkit-baseline.js); half the lines of a page were half a css px off at DPR 2
  // 54.5 -> 69.75 KB, gzip 21 -> 26.5 KB (2026-12-26, measured 69,560 / 26,398, a fix, by the maintainer's rule): the boxes, borders, clips and icons of a Safari picture on the page's
  //   device px (webkit-boxes.js); at DPR 2 one edge in two was half a css px off
  // 69.75 -> 71.5 KB, gzip 26.5 -> 27 KB (2026-12-27, measured 71,204 / 26,954, a fix, by the maintainer's rule): the kinds of box a Safari picture drew wrong in 1.1.21
  // gzip 27 -> 27.25 KB (2026-12-31, measured 27,010, a security fix, by the maintainer's rule): an expression that no text makes slow
  'hic-live-engines.iife.min.js': { target: 71.5 * KB, ceiling: 71.5 * KB, gzip: 27.25 * KB },
  // WebGL / WebGPU element textures, outside the core; 16 -> 10.75 KB (2026-10-15, measured 10,469 / 4,015)
  // the worker side of an ElementImage posted to a dedicated worker (2026-10-22, measured 9,687 / 3,922); 10 -> 9.25 KB (2026-10-22, measured 9,215 / 3,790):
  //   OffscreenCanvas.getElementTransform removed
  // gzip 4 -> 3.75 KB (-117 / -144 bytes, 2026-10-27, measured 9,098 / 3,646): the Terser pass over esbuild's minified output
  'hic-live-worker.iife.min.js': { target: 9.25 * KB, ceiling: 9.25 * KB, gzip: 3.75 * KB },
  // 10.75 -> 10.5 KB, gzip 4.25 -> 4 KB (-82 / -66 bytes, 2026-10-27, measured 10,403 / 3,947): the Terser pass over esbuild's minified output
  // 10.5 -> 11 KB, gzip 4 -> 4.25 KB (+501 / +183 bytes, 2026-11-02, measured 10,904 / 4,130): the GPU bundle shares api/validate.js with the core, so a refused
  // texture upload names its cause and fix like a refused draw (notDrawable)
  // 11 -> 11.5 KB, gzip 4.25 -> 4.5 KB (+416 / +198 bytes, 2026-11-02, measured 11,320 / 4,328): api/validate.js again, so a texture upload of a zero-width or
  //   zero-height drawable logs the same one-time warning as a draw (warnZeroSize)
  'hic-live-gpu.iife.min.js': { target: 11.5 * KB, ceiling: 11.5 * KB, gzip: 4.5 * KB },
  // the loader (src/loader-iife.js, 2026-11-04, measured 17,293 / 6,277): install()'s whole decision is about 4,340 bytes of the gzip (native-detect.js with util/engine.js:
  //   the probe, the browser gate and the decision table with its refusal texts, about 3,310; options.js, the same option validation as install(), about 1,030), the script loading
  //   and the result about 1,935. The goal of 5 KB gzipped is not met: meeting it needs a smaller detector or option check, which would decide differently from install()
  // 17.5 -> 17.75 KB (2026-12-18, measured 17,510 / 6,354, +56 / +34): the names of `livefirst` in the shared contracts (src/contracts/events.js)
  // 17.75 -> 18 KB (2026-12-31, measured 17,784 / 6,443, a security fix, by the maintainer's rule): the options read from the caller's objects only
  'hic-live-loader.iife.min.js': { target: 18 * KB, ceiling: 18 * KB, gzip: 6.5 * KB },
};
/** A new plugin bundle (dist/plugins/<name>.iife.min.js) has this ceiling until PLUGIN_LIMITS records its own: plugins are small add-ons. */
const PLUGIN_CEILING = 16 * KB;
/**
 * Per plugin: the measured minified size (2026-10-14; 2026-10-16 for the plugins with actions) plus a small margin, so that growth is a decision, not an accident. disintegrate and
 * shatter are above the 16 KB default: most of each is its WGSL, inlined by the build (shatter also builds its crack pattern on the CPU).
 * 2026-10-27, the Terser pass over esbuild's minified output: every plugin is smaller gzipped (-1.5 to -2.6 %); the raw size of the plugins with WGSL grows by up to ~100 bytes
 * (the shader template literals become strings with a \n escape per line), so those ceilings hold; the others are lowered to the new measured size plus the margin.
 */
const PLUGIN_LIMITS = {
  crt: 11.75 * KB, // 11.5 -> 11.75 KB (+121 bytes, 2026-11-19, measured 11,577): every pipeline compiled with createRenderPipelineAsync and awaited in create (plugins/_lib/gpu.js renderPipeline: Safari froze the page at a synchronous pipeline's first use). Before: 12.5 -> 11.5 KB (2026-11-11, measured 11,456, was 12,465): the inlined WGSL minified (build.mjs minifyWgsl: no blank between tokens). Before: 11.5 -> 12.5 KB (+1,239 bytes, 2026-11-11, measured 12,360): extended range, a modest phosphor bloom above white on thin near-white strokes (the shoulder of _lib/hdr.js, the override constant). Before: 11,140 (2026-11-04, the WGSL inlined without comments, build.mjs stripWgsl); 14 -> 11.5 KB. Before: 13,796 (13,766 before the Terser pass); 10.5 -> 14 KB: the arcade look (glow rings, aperture grille, glass), the presets and their picker
  disintegrate: 26.25 * KB, // 26 -> 26.25 KB (+269 bytes, 2026-11-19, measured 26,201): every pipeline compiled with createRenderPipelineAsync and awaited in create (plugins/_lib/gpu.js renderPipeline: Safari froze the page at a synchronous pipeline's first use). Before: 28.5 -> 26 KB (2026-11-11, measured 25,932, was 28,438): the inlined WGSL minified (build.mjs minifyWgsl: no blank between tokens). Before: 27.75 -> 28.5 KB (+778 bytes, 2026-11-11, measured 28,354): extended range, nothing above white (the clamps of both passes and one min-blended draw over the sum of grains). Before: 27,395 (2026-11-04, the WGSL inlined without comments, build.mjs stripWgsl); 27.5 -> 27.75 KB (+68 bytes): play and demo let the dust leave and hold an empty beat. 27,327 (2026-11-04); 36 -> 27.5 KB. Before: 35,795 (2026-11-04); 26.25 -> 36 KB: the grains in a compute pass (3D curl-noise flow, perspective, defocus, heat, density, the 24-byte records), the analytic AA of the dust, the demo action and its take-over; +7.8 KB of it is WGSL, inlined uncompressed. Before: 26,080 (25,983 before the Terser pass); 26.5 -> 26.25 KB (2026-10-27); 41.5 -> 26.5 KB: content-only dust (background estimate by mean shift, eroding sweep, instanced grains with live colours; the WGSL is inlined)
  glitch: 15.5 * KB, // 16 -> 15.5 KB (2026-11-11, measured 15,286, was 15,946): the inlined WGSL minified (build.mjs minifyWgsl: no blank between tokens). Before: 15,785 (2026-11-04, the WGSL inlined without comments, build.mjs stripWgsl); 19 -> 16 KB. Before: 18,745; 13.75 -> 19 KB (2026-11-04): the action 'demo', ambient events on a timer (keep-out, typing hold), the tracking band, macroblocks, the spectral split (+5,245 bytes, about half of it WGSL); before: 13,500 (13,510 before the Terser pass); 13.5 -> 13.75 KB: the action 'burst' (handle.trigger) in place of the `trigger` option
  cloth: 47.5 * KB, // 47 -> 47.5 KB (+524 bytes, 2026-11-13, measured 47,332): the render targets of the moving cloth released at rest, keyed by their descriptors, and the rehearsal of the simulation after create. Before: 49.25 -> 47 KB (2026-11-11, measured 46,808, was 49,089): the inlined WGSL minified (build.mjs minifyWgsl: no blank between tokens). Before: 47 -> 49.25 KB (+2,252 bytes, 2026-11-11, measured 49,089): self-collision through a spatial hash (the sheet passed through itself under a brisk drag), the finger rule (a sideways move anywhere, or the hem), the controls' colours as light-dark() pairs. Before: 46.75 -> 47 KB (+117 bytes, 2026-11-11, measured 46,837): the output clamped to the range of an 8-bit target (extended range showed the dither below 0). Before: 46,720 (2026-11-11, new): a sheet of woven cloth on the CPU (each thread solved as a whole, 480 steps a second), its B-spline surface drawn as a lit mesh with a shadow map, and the ray-cast input mapper; about 12 KB are its shader
  'holo-card': 17.5 * KB, // 18.75 -> 17.5 KB (2026-11-11, measured 17,275, was 18,551): the inlined WGSL minified (build.mjs minifyWgsl: no blank between tokens). Before: 18.5 -> 18.75 KB (+63 bytes, 2026-11-11, measured 18,551): the controls' colours as light-dark() pairs (they follow the page's color-scheme). Before: 17.25 -> 18.5 KB (+1,266 bytes, 2026-11-11, measured 18,488): extended range, the core of the lamp and the flakes that mirror it go above white, the print and the foil do not. Before: 17,070 (2026-11-04, the WGSL inlined without comments, build.mjs stripWgsl); 20.75 -> 17.25 KB. Before: 20,443; 12.5 -> 20.75 KB (2026-11-04): the action 'demo', the passive touch tilt, the device tilt and its permission toggle, the 30 Hz sway timer, the lit shading (lamp, Fresnel, thin film, glitter, bevel, supersampling, dither) (+7,957 bytes, about half of it WGSL); before: 12,486 (12,513 before the Terser pass); 12.75 -> 12.5 KB (2026-10-27)
  ink: 42.25 * KB, // 37.25 -> 42.25 KB (+5,102 bytes, 2026-11-11, measured 42,119): the irregular drop (its spreading flow and uneven reach on the CPU and per texel in the pigment, the tendrils, the crisp wet edge), the bound on a hover and the sheen of moving water with its shoulder above white. Before: 39.5 -> 37.25 KB (2026-11-11, measured 37,017, was 39,216): the inlined WGSL minified (build.mjs minifyWgsl: no blank between tokens). Before: 39,174 (2026-11-11, new): a 2D fluid on the CPU (vorticity and stream function, a multigrid solve, 120 steps a second), the pigment pass and the picture; about 12.5 KB are its two shaders
  'liquid-glass': 20 * KB, // 19.75 -> 20 KB (+121 bytes, 2026-11-19, measured 19,837): every pipeline compiled with createRenderPipelineAsync and awaited in create (plugins/_lib/gpu.js renderPipeline: Safari froze the page at a synchronous pipeline's first use). Before: 21.25 -> 19.75 KB (2026-11-11, measured 19,716, was 21,246): the inlined WGSL minified (build.mjs minifyWgsl: no blank between tokens). Before: 19.95 -> 21.25 KB (+1,270 bytes, 2026-11-11, measured 21,183): extended range, the key and rim glints of a deformed lens go above white. Before: 19.85 -> 19.95 KB (+44 bytes, 2026-11-10, measured 19,913): the pointer read through context.localPoint (_lib/pointer.js). Before: 19.75 -> 19.85 KB (+180 bytes, 2026-11-05, measured 19,761): the springs as one constant per pointer kind (SPRINGS) and the jelly scaled to the mouse spring. Before: 19,581 (2026-11-04, the WGSL inlined without comments, build.mjs stripWgsl); 22.75 -> 19.75 KB. Before: 22,668 (2026-11-04); 12 -> 22.75 KB: the glass slab (height field, Snell refraction, spectral dispersion, Fresnel, Catmull-Rom sampling, frost; the WGSL is inlined, 9.4 KB), the finger drag and the demo action
  'page-curl': 37.5 * KB, // 36 -> 37.5 KB (+1,382 bytes over 35,911, 2026-11-11, measured 37,293): the host's live under page beneath the sheet (its texture, shading, mapper point, the sheet kept open while it is in use). Before: 38.75 -> 36 KB (2026-11-11, measured 35,911, was 38,556): the inlined WGSL minified (build.mjs minifyWgsl: no blank between tokens). Before: 38.5 -> 38.75 KB (+182 bytes, 2026-11-11, measured 38,556): the controls' colours as light-dark() pairs, and the select's. Before: 37 -> 38.5 KB (+1,453 bytes, 2026-11-11, measured 38,374): extended range, the top of the lamp's sheen along the roll goes above white once the corner leaves its rest pose. Before: 36,778 (2026-11-05); 30.75 -> 37 KB (+6,299 bytes, +2,656 gzip): the roll on a cone (fold.js coneFor, the WGSL twin, the ray-cone mapper written relative to the fold line, the Newton solve that keeps the corner under the hand) and the diffused show-through. Before: 30,479 (2026-11-04, the WGSL inlined without comments, build.mjs stripWgsl); 39.75 -> 30.75 KB. Before: 39,681 (2026-11-04); 33 -> 39.75 KB (+6,695 bytes, +2,418 gzip): the actions demo, the touch claim, meta.touch, the lit paper (lamp and room light by the real normal across the roll, highlight band, the roll's occlusion on the page beneath, relief, paper thickness, light through the paper, dithering; most of it WGSL with its comments, inlined); 32,986 (32,899 before the Terser pass); 33.5 -> 33 KB (2026-10-27); 15.5 -> 33.5 KB: 3D sheet (fold model, strip mesh, MSAA, shadow and blur passes, perspective mapper; the WGSL is inlined)
  shatter: 35.5 * KB, // 35.25 -> 35.5 KB (+172 bytes, 2026-11-11, measured 35,369): the intro joins where the demo strikes, and a strike where the pane came together reuses that pattern. Before: 38 -> 35.25 KB (2026-11-11, measured 35,197, was 37,898): the inlined WGSL minified (build.mjs minifyWgsl: no blank between tokens). Before: 36 -> 38 KB (+1,925 bytes, 2026-11-11, measured 37,835): extended range, the flash of the strike, its sparkles and the key light mirrored by a falling face go above white, the picture in the glass does not. Before: 35,755 (2026-11-04, the WGSL inlined without comments, build.mjs stripWgsl); 42.5 -> 36 KB. Before: 42,212 (2026-11-04); 29 -> 42.5 KB: thick glass shards (walls, back faces, bevels, Fresnel studio lighting, a lit backdrop with soft shadows, MSAA and depth), the eased rewind and the action 'demo'; ~9.5 KB of it is the larger inlined WGSL. Before: 28,902 (28,892 before the Terser pass); 16.25 -> 29 KB: two-stage glass (spiderweb cracks, the cracked-pane mapper, 3D fall, debris; the WGSL is inlined)
  water: 28.75 * KB, // 30.5 -> 28.75 KB (2026-11-11, measured 28,708, was 30,427): the inlined WGSL minified (build.mjs minifyWgsl: no blank between tokens). Before: 29 -> 30.5 KB (+1,388 bytes, 2026-11-11, measured 30,353): extended range, the sun's glint on a ripple and the brightest caustic lines go above white. Before: 28.75 -> 29 KB (+216 bytes over 28,749, 2026-11-10, measured 28,965): the pointer and each finger read through context.localPoint (_lib/pointer.js), a path that ends where a later plugin shows no water. Before: 28,743 (2026-11-06); 27 -> 28.75 KB (+1,777 bytes, +725 gzip over 26,966): the caustic textures kept 2 s after caustics turn off (+152), the caustics pass drawn over its region with the bound on its spilled light (+1,625). 26,966 (2026-11-06); 25.75 -> 27 KB (+1,358 bytes, +497 gzip over 25,608): the caustic textures held only while caustics can show, the field's box (the step, the check for a still surface and the shader's B-spline only where the surface can move). 25,482 (2026-11-05); 36 -> 25.75 KB (-10,221 bytes, -3,937 gzip): the analytic drops removed (their table, their pass, their WGSL), the pebbles kept. 35,703 (2026-11-05); 35.25 -> 36 KB (+631 bytes, +279 gzip): the pond drops on the wake field and the option drops. 35,072 (2026-11-05); 30.75 -> 35.25 KB (+4,471 bytes, +1,126 gzip): physical caustics (the refracted surface mesh, its pipeline and WGSL), the bound on bursts, the swell. 30,601 (2026-11-05); 20.5 -> 30.75 KB (+10,362 bytes, +3,965 gzip): dispersive drops (drops.js: the Cauchy-Poisson table of capillary-gravity water with its Bessel functions and half floats, filled in idle slices), their CSS-pixel pass and its WGSL, the mirror images in the walls. 20,239 (2026-11-04, the WGSL inlined without comments, build.mjs stripWgsl); 19.75 -> 20.5 KB (+719 bytes): the wake follows a finger while the page scrolls (passive touch events), the gentler defaults. 19,520 (2026-11-04); 23.75 -> 19.75 KB. Before: 23,503 (2026-11-04); 11.75 -> 23.75 KB: the height-field water (the wave equation and its B-spline mapper in sim.js, refraction, caustics, Fresnel reflection in the inlined WGSL, the action 'demo'); 11,629 before
};
const problems = [];
const known = [];

if (!process.argv.includes('--no-build')) execFileSync(process.execPath, [join(root, 'scripts/build.mjs'), '--quiet'], { stdio: 'inherit' });
const sizes = JSON.parse(readFileSync(join(root, 'dist/sizes.json'), 'utf8'));
// the sizes of the last build must still be those of the files in dist/ (with --no-build, a file rebuilt or edited since would be judged by its old size)
for (const r of sizes) {
  let bytes = null;
  try { bytes = readFileSync(join(root, 'dist', r.file)); } catch { /* missing: reported below */ }
  if (bytes === null || bytes.length !== r.raw || gzipSync(bytes, { level: 9 }).length !== r.gzip) problems.push(`G-bundle: dist/sizes.json does not describe dist/${r.file} as it is (run npm run build)`);
}
const { plugins: PLUGINS } = JSON.parse(readFileSync(join(root, 'dist/plugins/manifest.json'), 'utf8'));
for (const p of PLUGINS) {
  const ceiling = PLUGIN_LIMITS[p.name] ?? PLUGIN_CEILING;
  LIMITS[`plugins/${p.name}.iife.min.js`] = { target: ceiling, ceiling };
}
for (const name of discoverPlugins(root).map((p) => p.name)) if (!PLUGINS.some((p) => p.name === name)) problems.push(`G-bundle: plugins/${name} is not in dist/plugins/manifest.json`);

// docs/BUNDLES.md states the ceilings (the sentence of `npm run check:bundle`): each number must be the one enforced here, so that the page cannot drift from the
// gate (1.0.0-rc.6 still printed the gzip budget of the core and the module loader's ceilings of the release before). Control: a changed ceiling must be seen.
/** @param {string} doc @param {Record<string, {ceiling: number, gzip?: number}>} limits @param {Record<string, number>} plugins @param {{chromium: number, geckoWebkit: number}} app @returns {string[]} */
const budgetDrift = (doc, limits, plugins, app) => {
  const line = doc.split('\n').find((l) => l.startsWith('- `npm run check:bundle`')) ?? '';
  const kb = (/** @type {number} */ n) => `${+(n / KB).toFixed(3)} KB`;
  const names = { core: 'hic-live-polyfill', effects: 'hic-live-effects', bridge: 'hic-live-native-bridge', engines: 'hic-live-engines', GPU: 'hic-live-gpu', worker: 'hic-live-worker', loader: 'hic-live-loader' };
  /** @type {string[]} */ const want = [];
  const [minPart, gzPart] = [line.slice(line.indexOf('(min files;'), line.indexOf('gzip level 9:')), line.slice(line.indexOf('gzip level 9:'), line.indexOf('each plugin'))];
  for (const [label, file] of Object.entries(names)) {
    const l = limits[`${file}.iife.min.js`];
    if (!minPart.includes(`${label} ${kb(l.ceiling)}`)) want.push(`${label} ${kb(l.ceiling)} (minified)`);
    if (l.gzip !== undefined && !gzPart.includes(`${label} ${kb(l.gzip)}`)) want.push(`${label} ${kb(l.gzip)} (gzip)`);
  }
  for (const [name, n] of Object.entries(plugins)) if (!line.includes(`${name} ${+(n / KB).toFixed(3)}`)) want.push(`plugin ${name} ${kb(n)}`);
  if (!line.includes(`Chromium ${kb(app.chromium)}, on Firefox / Safari ${kb(app.geckoWebkit)}`)) want.push(`module loader Chromium ${kb(app.chromium)}, Firefox / Safari ${kb(app.geckoWebkit)}`);
  return line ? want : ['the sentence of `npm run check:bundle` is missing'];
};

// ---- 1. size
const sizeProblem = (raw, target, ceiling) => (raw > ceiling ? 'ceiling' : raw > target ? 'target' : null);
const dynamicImport = (text) => /\bimport\s*\(/.test(text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''));
console.log('bundle'.padEnd(38), 'raw'.padStart(9), 'gzip'.padStart(9));
for (const r of sizes) console.log(r.file.padEnd(38), String(r.raw).padStart(9), String(r.gzip).padStart(9));
for (const [file, { target, ceiling, gzip }] of Object.entries(LIMITS)) {
  const row = sizes.find((r) => r.file === file);
  if (!row) { problems.push(`G-bundle: ${file} was not built`); continue; }
  if (gzip !== undefined && row.gzip > gzip) problems.push(`G-bundle: ${file} is ${row.gzip} bytes gzipped, above its gzip budget ${gzip} (a regression)`);
  const verdict = sizeProblem(row.raw, target, ceiling);
  if (verdict === 'ceiling') problems.push(`G-bundle: ${file} is ${row.raw} bytes, above its ceiling ${ceiling} (a regression)`);
  else if (verdict === 'target') (allowSize ? known : problems).push(`G-bundle: ${file} is ${row.raw} bytes (${(row.raw / KB).toFixed(1)} KB), target <= ${target / KB} KB`);
}

// ---- 2. static: classic scripts
const iifes = sizes.filter((r) => /\.iife(\.min)?\.js$/.test(r.file)).map((r) => r.file);
for (const file of iifes) {
  const text = readFileSync(join(root, 'dist', file), 'utf8');
  try { new Script(text, { filename: file }); } catch (e) { problems.push(`G-bundle: ${file} does not parse as a classic script: ${e.message}`); }
  // static import/export and import.meta already fail to parse as a script; a dynamic import() parses, so look for it in the code (comments removed)
  if (dynamicImport(text)) problems.push(`G-bundle: ${file} contains a dynamic import()`);
}

// every published file is free of the build machine's paths (esbuild names a virtual module by its path in a comment: plugin-wgsl:/Users/... shipped in every plugin bundle)
/** @param {string} text @returns {boolean} */
const buildPath = (text) => text.includes(root) || /(?:^|[\s"'`(:])(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)[^\s"'`]/.test(text);
for (const entry of readdirSync(join(root, 'dist'), { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.(js|mjs|json|ts|map)$/.test(entry.name)) continue;
  const rel = join(entry.parentPath, entry.name).slice(join(root, 'dist').length + 1);
  if (buildPath(readFileSync(join(entry.parentPath, entry.name), 'utf8'))) problems.push(`G-bundle: dist/${rel} contains a path of the build machine`);
}
if (!buildPath(`// plugin-wgsl:${root}/plugins/water/wgsl.js`) || !buildPath('// x:/Users/someone/p.js') || buildPath('const userAgent = navigator.userAgent; // /Users is a word')) problems.push('G-bundle: the build-path check failed its own positive controls');

// positive controls of the static checks: a module and a dynamic import must be seen, an oversize bundle must be a problem
let moduleParses = true;
try { new Script('export const a = 1;'); } catch { moduleParses = false; }
if (moduleParses || !dynamicImport("const m = import('./x.js');") || dynamicImport('/* import(x) */ const a = 1;') || sizeProblem(2, 1, 3) !== 'target' || sizeProblem(4, 1, 3) !== 'ceiling' || sizeProblem(1, 1, 3) !== null) problems.push('G-bundle: the static checks failed their own positive controls');

// ---- 2b. ESM tree-shaking of the public feature table (docs/BUNDLES.md): the runtime reads a feature's status from the generated src/contracts/feature-status.js,
// so an app that imports only install() from dist/esm/index.js carries none of the summary / reason prose of src/contracts/features.js (-35.6 KB minified,
// -12.5 KB gzip, measured 2026-11-02). Controls: the same app that also imports FEATURES carries it, and an app built from src whose status lookup reads the
// table again (the import this check guards against) carries it too.
{
  const { build: esbuild } = await import('esbuild');
  const { FEATURES } = await import(pathToFileURL(join(root, 'src/contracts/features.js')).href);
  const { FEATURE_STATUS } = await import(pathToFileURL(join(root, 'src/contracts/feature-status.js')).href);
  const ids = FEATURES.map((/** @type {any} */ f) => f.id);
  /** @param {Record<string, string>} map @returns {string[]} the ids whose status differs from FEATURES, and the ids FEATURES does not have */
  const statusDiff = (map) => [...ids.filter((/** @type {string} */ id) => map[id] !== FEATURES.find((/** @type {any} */ f) => f.id === id).status), ...Object.keys(map).filter((id) => !ids.includes(id))];
  const diff = statusDiff(FEATURE_STATUS);
  if (diff.length) problems.push(`G-bundle: src/contracts/feature-status.js disagrees with the statuses of FEATURES for ${diff.join(', ')} (run npm run docs:sync)`);
  if (statusDiff({ ...FEATURE_STATUS, [ids[0]]: 'x' }).length !== 1 || statusDiff({ ...FEATURE_STATUS, extra: 'limited' }).length !== 1) problems.push('G-bundle: the feature-status comparison failed its own controls');
  // prose strings that a minifier prints verbatim (no quote, backslash or non-ASCII character), so `includes` finds them in the output
  const prose = FEATURES.flatMap((/** @type {any} */ f) => [f.summary, f.reason]).filter((/** @type {string} */ s) => s.length > 60 && /^[\w .,;:()=+/<>%-]+$/.test(s));
  /** @param {string} contents @param {any[]} [plugins] @returns {Promise<number>} how many of the prose strings the minified app carries */
  const proseIn = async (contents, plugins = []) => {
    const r = await esbuild({ stdin: { contents, resolveDir: root, loader: 'js' }, bundle: true, minify: true, format: 'esm', target: 'chrome130', write: false, logLevel: 'silent', plugins });
    const text = r.outputFiles[0].text;
    return prose.filter((/** @type {string} */ s) => text.includes(s)).length;
  };
  const tableLookup = { name: 'status-from-table', setup(/** @type {any} */ b) { b.onLoad({ filter: /contracts[\\/]feature-status\.js$/ }, () => ({ contents: "import { featureById } from './features.js';\nexport const featureStatus = (id) => featureById(id)?.status;\n", loader: 'js' })); } };
  const lean = await proseIn("import { install } from './dist/esm/index.js'; install();");
  const full = await proseIn("import { install, FEATURES } from './dist/esm/index.js'; install(); console.log(FEATURES);");
  const regressed = await proseIn("import { install } from './src/index.js'; install();", [tableLookup]);
  if (prose.length < 20) problems.push(`G-bundle: only ${prose.length} prose strings of features.js are usable probes of the tree-shaking check`);
  if (lean) problems.push(`G-bundle: an app that imports only install() from dist/esm/index.js carries ${lean} of ${prose.length} summary / reason strings of src/contracts/features.js (the public FEATURES table is no longer tree-shaken)`);
  if (full !== prose.length || regressed !== prose.length) problems.push(`G-bundle: the tree-shaking check failed its controls (FEATURES imported: ${full}, status read from the table: ${regressed}, of ${prose.length} prose strings)`);
  console.log(`ESM tree-shaking: install() alone carries ${lean} of ${prose.length} feature prose strings (controls: ${full}, ${regressed})`);

  // ---- 2c. the module loader's payload (docs/BUNDLES.md, "What the loader costs and saves"): an app that imports only load() from dist/esm/loader.js, bundled and
  // minified by esbuild with code splitting. Its polyfill path imports install() and the GPU bundle (chunks/loader-core-*.js), not the package entry, whose other
  // exports a dynamic import keeps, and the engines (chunks/engines-*.js) only on Gecko / WebKit. Measured 2026-11-05 (gzip level 9, the sum over the files of each
  // path), with the core of 0.1.0-preview.23: start 8,029 bytes; polyfill path on Chromium 132,220 (161,057 when it imported the package entry), on Gecko / WebKit 148,797. The ceilings are those plus a
  // small margin. 2026-11-07: Chromium 136 -> 136.25 KB, Gecko / WebKit 152.5 -> 152.75 KB (+199 / +201, measured 136,069 / 152,646): the core's passive-listener fix above.
  // 2026-11-07 again: Chromium 136.25 -> 136 KB, Gecko / WebKit 152.75 -> 152.5 KB (-317 / -317, measured 135,752 / 152,329): the per-listener forwarders.
  // 2026-11-09: Gecko / WebKit 152.5 -> 152.75 KB (+205, measured 152,534; Chromium 135,957 under its ceiling): the once guard of the core.
  // 2026-11-09: Chromium 136 -> 136.25 KB (+175, measured 136,132; Gecko / WebKit 152,709 under its ceiling): the event bridge of the core above.
  // Control: the same app with the loader importing the package entry carries the feature prose and the engines in its Chromium path.
  /** @param {any} [plugin] @returns {Promise<{dyn: string[], start: number, chromium: number|null, geckoWebkit: number|null, prose: number, engines: boolean, enginesSplit: boolean}>} */
  const loaderApp = async (plugin) => {
    const r = await esbuild({ stdin: { contents: "import { load } from './dist/esm/loader.js'; globalThis.load = load;", resolveDir: root, sourcefile: 'app.js', loader: 'js' }, bundle: true, minify: true, format: 'esm', target: 'chrome130', splitting: true, outdir: join(root, '.scratch/loader-app'), write: false, metafile: true, logLevel: 'silent', plugins: plugin ? [plugin] : [] });
    const files = new Map(r.outputFiles.map((/** @type {any} */ f) => [f.path, f]));
    const meta = new Map(Object.entries(r.metafile.outputs).map(([k, m]) => [resolve(root, k), /** @type {any} */ (m)]));
    /** @param {string} p @param {Set<string>} set @returns {Set<string>} */
    const closure = (p, set) => { if (!set.has(p)) { set.add(p); for (const i of meta.get(p).imports) if (i.kind === 'import-statement') closure(resolve(root, i.path), set); } return set; };
    const gz = (/** @type {Set<string>} */ set) => [...set].reduce((n, p) => n + gzipSync(files.get(p).contents, { level: 9 }).length, 0);
    const text = (/** @type {Set<string>} */ set) => [...set].map((p) => files.get(p).text).join('\n');
    const ENGINES = '[data-hic-range]::-moz-range-thumb'; // a rule of the engines' ENGINE_CSS (src/snapshot/capture/native-controls.js)
    const [appPath, app] = [...meta].find(([, m]) => m.entryPoint === 'app.js') ?? [];
    const dyn = app.imports.filter((/** @type {any} */ i) => i.kind === 'dynamic-import').map((/** @type {any} */ i) => ({ path: resolve(root, i.path), entry: String(meta.get(resolve(root, i.path)).entryPoint) }));
    const start = closure(/** @type {string} */ (appPath), new Set());
    const core = dyn.find((d) => /loader-core-|esm\/index\.js$/.test(d.entry));
    const eng = dyn.find((d) => /engines-/.test(d.entry));
    const chromium = core ? closure(core.path, new Set(start)) : null;
    const both = core && eng ? closure(eng.path, new Set(chromium)) : null;
    return { dyn: dyn.map((d) => d.entry), start: gz(start), chromium: chromium && gz(chromium), geckoWebkit: both && gz(both), prose: chromium ? prose.filter((s) => text(chromium).includes(s)).length : -1, engines: !!chromium && text(chromium).includes(ENGINES), enginesSplit: !!both && text(both).includes(ENGINES) && !text(start).includes(ENGINES) };
  };
  // chromium 131 -> 132.5 KB, geckoWebkit 147.5 -> 149 KB (2026-11-05, measured 132,220 / 148,797): the core it loads grew by the scroll compositor's cover and pin checks
  // (+1,482 bytes gzipped in the core alone); before them 130,633 / 147,210
  // chromium 132.5 -> 132.75 KB, geckoWebkit 149 -> 149.25 KB (2026-11-05, measured 132,564 / 149,141): the core it loads grew by the pinning of a sticky header
  // without a z-index and the flex item check (+357 bytes gzipped in the core alone)
  // chromium 132.75 -> 134.25 KB, geckoWebkit 149.25 -> 150.75 KB (2026-11-05, measured 133,996 / 150,573): the core it loads grew by the scoped :hover rules and the
  // finger's press and tap (+1,347 bytes gzipped in the core alone)
  // chromium 134.25 -> 134.5 KB, geckoWebkit 150.75 -> 151 KB (2026-11-05, measured 134,325 / 150,902): the core it loads grew by ScrollPlan.unlayered (+247 gzip)
  // geckoWebkit 151 -> 151.25 KB (2026-11-05, measured 134,493 / 151,070): the core it loads grew by the state-free neutral :hover forms (+168 gzip)
  // geckoWebkit 151 -> 151.25 KB (2026-11-05, measured 151,059; chromium 134,482 stays under its ceiling): the core it loads grew by the opacity-0 check outside a
  // list and the second cover colour (+157 gzip)
  // chromium 134.5 -> 134.75 KB (2026-11-05, measured 134,634 / 151,211): the two changes above together (+309 / +309 gzip)
  // chromium 134.75 -> 135.5 KB, geckoWebkit 151.25 -> 152 KB (2026-11-06, measured 135,290 / 151,867): the core it loads grew by the blend refusal outside a
  //   list and the cover tiles from one capture with their packed checks (+621 gzip)
  // chromium 135.5 -> 135.75 KB, geckoWebkit 152 -> 152.25 KB (2026-11-06, measured 135,648 / 152,225): the core it loads grew by the clip recognition outside a
  //   list (scroll-pages.js clippedAway, +349 gzip)
  // geckoWebkit 152.25 -> 152.5 KB (2026-11-06, measured 135,696 / 152,273 with both): the core it loads grew by the side builds dropped at dispose too (+53 gzip)
  // chromium 135.75 -> 136 KB (2026-11-06, measured 135,760 / 152,337 with the event bridge's passive forwarder too)
  // chromium 136.25 -> 136.5 KB, geckoWebkit 152.75 -> 153 KB (2026-11-10, measured 136,363 / 152,940): the core it loads grew by the ancestor chain that follows
  //   every move and the shadow tree language (+203 gzip)
  // chromium 136.5 -> 137 KB, geckoWebkit 153 -> 153.5 KB (2026-11-10, measured 136,800 / 153,377): the core it loads grew by the cover check's tiles on WebKit
  // chromium 137 -> 139.25 KB, geckoWebkit 153.5 -> 156 KB (2026-11-10, measured 139,178 / 155,755): the core it loads grew by the selectors that count siblings
  // tied to their containers and the margins of pruned children (+2,380 gzip in this bundling)
  // geckoWebkit 156 -> 156.25 KB (2026-11-10, measured 139,178 / 156,022): the engines bundle it loads grew by the percentage width of a pinned control (+267 gzip in this bundling)
  // chromium 139.25 -> 139.5 KB, geckoWebkit 156.25 -> 156.5 KB (2026-11-12, measured 139,426 / 156,267): the core it loads grew by the box watch of a drawable
  //   without a CSS box (store.js watchBox)
  // chromium 139.5 -> 139.75 KB (2026-11-12, measured 139,629 / 156,470): the core it loads grew by the backdrop-filter fix and the coherent paint of a change
  // chromium 139.75 -> 140 KB, geckoWebkit 156.5 -> 157 KB (2026-11-20, measured 139,964 / 156,805): the core it loads grew by the checkVisibility bridge
  // chromium 140 -> 140.5 KB, geckoWebkit 157 -> 157.25 KB (2026-11-20, measured 140,343 / 157,184): the core it loads grew by the changedElements invalidations (issue #150)
  // chromium 140.5 -> 141 KB, geckoWebkit 157.25 -> 157.75 KB (2026-11-21, measured 140,779 / 157,620): the core it loads grew by the lossless copy of var() shorthands
  // chromium 141 -> 142.25 KB, geckoWebkit 157.75 -> 159 KB (2026-11-24, measured 142,111 / 158,952): the core it loads grew by the font subsets and the root font
  // chromium 142.25 -> 143 KB, geckoWebkit 159 -> 160 KB (2026-12-01, measured 142,931 / 159,772): the core it loads grew by the changes of the core ceiling above
  // chromium 143 -> 143.5 KB, geckoWebkit 160 -> 160.25 KB (2026-12-01, measured 143,368 / 160,209): drawables in open shadow roots, as above
  // geckoWebkit 160.25 -> 160.5 KB (2026-12-01, measured 143,482 / 160,323): the direct read of a main-thread OffscreenCanvas, as above
  // chromium 143.5 -> 144 KB, geckoWebkit 160.5 -> 161 KB (2026-12-16, measured 143,903 / 160,744): the core it loads grew by the change of the core ceiling above
  // chromium 144 -> 144.5 KB, geckoWebkit 161 -> 161.25 KB (2026-12-17, measured 144,221 / 161,062): the core it loads grew by the change of the core ceiling above
  // chromium 144.5 -> 145.75 KB, geckoWebkit 161.25 -> 162.5 KB (2026-12-18, measured 145,624 / 162,465): the core it loads grew by the change of the core ceiling above
  // chromium 145.75 -> 146.25 KB, geckoWebkit 162.5 -> 163 KB (2026-12-18, measured 146,034 / 162,875): the core it loads grew by the change of the core ceiling above
  // chromium 146.25 -> 147.5 KB, geckoWebkit 163 -> 164.25 KB (2026-12-21, measured 147,234 / 164,075): the core it loads grew by the change of the core ceiling above
  // chromium 147.5 -> 148.75 KB, geckoWebkit 164.25 -> 165.5 KB (2026-12-22, measured 148,481 / 165,322): the core it loads grew by the change of the core ceiling above
  // chromium 148.75 -> 150 KB, geckoWebkit 165.5 -> 166.75 KB (2026-12-22, measured 149,756 / 166,597): the core it loads grew by the change of the core ceiling above
  // chromium 150 -> 150.5 KB, geckoWebkit 166.75 -> 167.25 KB (2026-12-22, measured 150,217 / 167,058): the core it loads grew by the change of the core ceiling above
  // chromium 150.5 -> 151.25 KB, geckoWebkit 167.25 -> 168 KB (2026-12-23, measured 151,039 / 167,880): the core it loads grew by the change of the core ceiling above
  // chromium 151.25 -> 151.75 KB, geckoWebkit 168 -> 168.5 KB (2026-12-23, measured 151,596 / 168,437): the core it loads grew by the change of the core ceiling above
  // chromium 151.75 -> 152.25 KB, geckoWebkit 168.5 -> 169.25 KB (2026-12-23, measured 152,118 / 168,959): the core it loads grew by the change of the core ceiling above
  // chromium 152.25 -> 153.5 KB, geckoWebkit 169.25 -> 170.5 KB (2026-12-24, measured 153,378 / 170,411): the core it loads grew by the change of the core ceiling above
  // chromium 153.5 -> 154.25 KB, geckoWebkit 170.5 -> 171.25 KB (2026-12-25, measured 154,161 / 171,194): the core it loads grew by the change of the core ceiling above
  // chromium 154.25 -> 155 KB, geckoWebkit 171.25 -> 172 KB (2026-12-25, measured 154,876 / 171,908): the core it loads grew by the change of the core ceiling above
  // chromium 155 -> 155.25 KB, geckoWebkit 172 -> 172.25 KB (2026-12-25, measured 155,042 / 172,075): the core it loads grew by the change of the core ceiling above
  // chromium 155.25 -> 155.75 KB, geckoWebkit 172.25 -> 172.75 KB (2026-12-25, measured 155,634 / 172,667): the core again
  // chromium 155.75 -> 156.25 KB, geckoWebkit 172.75 -> 173.25 KB (2026-12-26, measured 155,962 / 172,995): the core again
  // chromium 156.25 -> 156.75 KB, geckoWebkit 173.25 -> 177 KB (2026-12-26, measured 156,635 / 176,835): the core, and the baselines of a Safari picture in the engines bundle
  // geckoWebkit 177 -> 182.75 KB (2026-12-26, measured 182,588): the boxes and icons of a Safari picture in the engines bundle
  // -> 183.25 KB (2026-12-27, measured 183,147): see the engines bundle
  // start -> 8.25 KB, chromium -> 157.25 KB, geckoWebkit -> 183.75 KB (2026-12-31, measured 8,151 / 157,101 / 183,600): the security fixes of the loader and the core
  // chromium -> 157.5 KB, geckoWebkit -> 184 KB (2026-12-31, measured 157,254 / 183,754): the core
  // -> 158 KB, 184.5 KB (2027-01-01, measured 157,882 / 184,382): the core
  // -> 158.25 KB, 184.75 KB (2027-01-01, measured 158,136 / 184,636): the core
  // -> 158.5 KB, 185 KB (2027-01-01, measured 158,407 / 184,907): the core
  // -> 160 KB, 186.5 KB (2027-01-01, measured 159,805 / 186,305): the core
  const LOADER_APP = { start: 8.25 * KB, chromium: 160 * KB, geckoWebkit: 186.5 * KB };
  const bundlesDoc = readFileSync(join(root, 'docs/BUNDLES.md'), 'utf8');
  for (const d of budgetDrift(bundlesDoc, LIMITS, PLUGIN_LIMITS, LOADER_APP)) problems.push(`G-bundle: docs/BUNDLES.md does not state the enforced ceiling ${d}`);
  if (!budgetDrift(bundlesDoc.replace(/gzip level 9: core [0-9.]+ KB/, 'gzip level 9: core 1 KB'), LIMITS, PLUGIN_LIMITS, LOADER_APP).length) problems.push('G-bundle: the ceiling check of docs/BUNDLES.md failed its control (a changed gzip ceiling of the core passed)');
  const app = await loaderApp();
  const entryApp = await loaderApp({ name: 'loader-imports-entry', setup(/** @type {any} */ b) { b.onLoad({ filter: /dist[\\/]esm[\\/]loader\.js$/ }, (/** @type {any} */ a) => ({ contents: readFileSync(a.path, 'utf8').replace(/import\("\.\/chunks\/loader-core-\w+\.js"\)/, 'import("./index.js")'), loader: 'js', resolveDir: dirname(a.path) })); } });
  const where = 'G-bundle: an app that imports only load() from dist/esm/loader.js';
  if (app.dyn.length !== 3 || !app.dyn.some((e) => /loader-core-/.test(e)) || !app.dyn.some((e) => /engines-/.test(e))) problems.push(`${where} has the dynamic imports ${JSON.stringify(app.dyn)} (the native bridge, the engines, chunks/loader-core-*.js expected)`);
  if (app.prose || app.engines) problems.push(`${where} carries ${app.prose} feature prose strings${app.engines ? ' and the engines' : ''} in its Chromium polyfill path (the loader imports more than install())`);
  if (!app.enginesSplit) problems.push(`${where}: the engines are not a chunk of their own that only the Gecko / WebKit path fetches`);
  for (const k of /** @type {const} */ (['start', 'chromium', 'geckoWebkit'])) if (!((app[k] ?? Infinity) <= LOADER_APP[k])) problems.push(`${where}: its ${k} path is ${app[k]} bytes gzipped, above its ceiling ${LOADER_APP[k]} (a regression)`);
  if (entryApp.prose !== prose.length || !entryApp.engines || !(/** @type {number} */ (entryApp.chromium) > LOADER_APP.chromium)) problems.push(`G-bundle: the loader payload check failed its control (the loader importing the package entry: ${entryApp.prose} prose strings, engines ${entryApp.engines}, ${entryApp.chromium} bytes)`);
  console.log(`ESM loader app (gzip): start ${app.start}, polyfill path Chromium ${app.chromium}, Gecko / WebKit ${app.geckoWebkit} (control, the package entry: ${entryApp.chromium}, ${entryApp.prose} prose strings)`);
}

// every local file that an HTML page of the npm package references (src, href, poster) is in the package: served from the extracted tarball the landing's
// picture answered 404 in 1.0.0-rc.1 (package.json `files` left examples/assets/ out). The list is npm's own (`npm pack --dry-run`), so `files` and .npmignore both count.
// Control: the same pages against the list without the first file they reference must report it.
/** @param {Set<string>} packed @returns {string[]} the references to a file outside `packed`, as "page -> reference" */
const unpacked = (packed) => [...packed].filter((f) => f.endsWith('.html')).flatMap((page) =>
  [...readFileSync(join(root, page), 'utf8').matchAll(/\s(?:src|href|poster)=["']([^"'#?]+)["']/g)].map((m) => m[1])
    .filter((ref) => !/^[a-z][a-z0-9+.-]*:|^\/\/|^\//i.test(ref))
    .map((ref) => [ref, posix.normalize(posix.join(posix.dirname(page), ref))])
    .filter(([ref, file]) => !packed.has(file) && !packed.has(posix.join(file, 'index.html')) && !(ref.endsWith('/') && packed.has(posix.join(file, 'index.html'))))
    .map(([ref]) => `${page} -> ${ref}`));
// on Windows npm is npm.cmd, which only a shell runs (the arguments are fixed)
const packed = new Set(JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' }))[0].files.map((/** @type {{path: string}} */ f) => f.path));
for (const miss of unpacked(packed)) problems.push(`G-bundle: the package references a file it does not contain: ${miss}`);
if (!unpacked(new Set([...packed].filter((f) => f !== 'dist/hic-live-polyfill.iife.min.js'))).length) problems.push('G-bundle: the package reference check failed its control (the package without the minified core reported nothing)');

// ---- 3. browser
if (!process.argv.includes('--skip-browser')) {
  const H = await import(pathToFileURL(join(root, 'test/harness/index.mjs')).href);
  const { FEATURES } = await import(pathToFileURL(join(root, 'src/contracts/features.js')).href);
  const srv = await H.startServer();
  const browser = await H.launchChrome({ name: 'bundle-check', chrome, windowSize: [900, 700], dpr: 1, extraArgs: ['--headless=new', '--hide-scrollbars'] });
  const results = [];
  try {
    for (const min of [false, true]) {
      const f = (name) => `/dist/${name}.iife${min ? '.min' : ''}.js`;
      const CORE = f('hic-live-polyfill'), EFFECTS = f('hic-live-effects'), BRIDGE = f('hic-live-native-bridge'), ENGINES = f('hic-live-engines'), GPU = f('hic-live-gpu');
      const tag = min ? 'min' : 'js';
      /** @param {string} name @param {string[]} scripts @param {string} expr page-side check, must return a string[] of problems */
      // `blocked`: URLs the page tries and the browser blocks before any request (a CSP): allowed in Resource Timing, which lists them, never in the server log
      const check = async (name, scripts, expr, declared = scripts, allowErrors = /$^/, fixture = 'index.html', blocked = []) => {
        const page = await browser.newPage({ reuseFirst: false });
        srv.requests.length = 0;
        try {
          page.clearLogs();
          await page.navigate(`${srv.url}/test/fixtures/bundle-load/${fixture}?scripts=${scripts.join(',')}`);
          await H.sleep(300);
          const out = await page.evaluate(`(async () => { ${expr} })()`);
          const requested = srv.requests.map((r) => r.url.split('?')[0]).filter((u) => !/favicon/.test(u));
          const expected = [`/test/fixtures/bundle-load/${fixture}`, ...declared];
          // each declared script exactly once: the loader shares one download between concurrent calls
          const extra = [...requested.filter((u) => !expected.includes(u)), ...declared.filter((u) => requested.filter((x) => x === u).length > 1)];
          const resources = await page.evaluate('performance.getEntriesByType("resource").map((e) => new URL(e.name).pathname + ":" + e.initiatorType)');
          const strayResources = resources.filter((r) => !/favicon/.test(r)).filter((r) => ![...declared, ...blocked].includes(r.split(':')[0]) || !/^(script)$/.test(r.split(':').pop()));
          const errs = page.errors({ includeWarnings: false }).map((e) => e.text).filter((t) => !/favicon/.test(t) && !allowErrors.test(t));
          const bad = [...out, ...extra.map((u) => `unexpected request ${u}`), ...declared.filter((u) => !requested.includes(u)).map((u) => `no request for ${u}`), ...strayResources.map((r) => `unexpected resource ${r}`), ...errs.map((e) => `page error: ${e}`)];
          results.push({ name: `${name} [${tag}]`, bad });
        } finally { await page.close(); }
      };
      // a machine without a WebGPU adapter (headless Linux CI): createHost rejects and reports effect-plugins loudly, as documented; that console error is expected
      // there and only there (the rejection itself is checked below: it must not be the missing-core message)
      const noGpu = await (async () => { const page = await browser.newPage({ reuseFirst: false }); try { await page.navigate(`${srv.url}/test/fixtures/bundle-load/index.html`); return await page.evaluate('(async () => !(await navigator.gpu?.requestAdapter().catch(() => null)))()'); } finally { await page.close(); } })();
      const noGpuError = noGpu ? /unsupported effect-plugins: .*WebGPU (is present but no adapter was returned|is not available)/ : /$^/;
      const fullIds = JSON.stringify(FEATURES.map((x) => [x.id, x.status]));
      await check('core alone', [CORE], `
        const bad = [];
        if (typeof HicLivePolyfill?.install !== 'function') bad.push('window.HicLivePolyfill missing');
        if (window.__HIC__?.installed?.mode !== 'polyfill') bad.push('not installed in polyfill mode: ' + JSON.stringify(window.__HIC__?.error?.message));
        if (JSON.stringify(HicLivePolyfill.FEATURES.map((x) => [x.id, x.status])) !== ${JSON.stringify(fullIds)}) bad.push('FEATURES ids/status differ from src/contracts/features.js');
        if ('HTMLInCanvasEffects' in window) bad.push('the core alone must not define HTMLInCanvasEffects');
        const c = document.getElementById('c');
        if (typeof c.requestPaint !== 'function' || typeof c.getContext('2d').drawElementImage !== 'function') bad.push('2D surface missing');
        await __HIC__.installed.whenPainted(c, 4000).catch((e) => bad.push('no first paint: ' + e.message));
        return bad;`);
      await check('core + engines (engines first, then the core)', [ENGINES, CORE], `
        const bad = [];
        if (window.__HIC__?.installed?.mode !== 'polyfill') bad.push('not installed in polyfill mode');
        if (typeof globalThis[Symbol.for('hic.engine-skins')]?.paintNativeControl !== 'function') bad.push('the engines bundle did not register its painter');
        const c = document.getElementById('c');
        await __HIC__.installed.whenPainted(c, 4000).catch((e) => bad.push('no first paint: ' + e.message));
        return bad;`);
      await check('core alone: element-texture methods exist and throw a loud NotSupportedError naming the GPU bundle', [CORE], `
        const bad = [];
        const gl = document.createElement('canvas').getContext('webgl2');
        if (!gl || typeof gl.texElementSubImage2D !== 'function') bad.push('texElementSubImage2D missing (feature detection must still see it)');
        else { try { gl.texElementSubImage2D(gl.TEXTURE_2D, 0, 0, 0, document.body); bad.push('the stub did not throw'); } catch (e) { if (e.name !== 'NotSupportedError' || !/hic-live-gpu/.test(e.message + ' ' + (e.hint || ''))) bad.push('unexpected error: ' + e.name + ' ' + e.message); } }
        return bad;`, [CORE], /unsupported webgl-tex-element: .*needs the polyfill's GPU bundle/);
      for (const [label, order] of [['GPU before the core', [GPU, CORE]], ['GPU after the core', [CORE, GPU]]]) {
        await check(`core + gpu (${label}): texElementSubImage2D uploads an element`, order, `
          const bad = [];
          const c = document.getElementById('c');
          await __HIC__.installed.whenPainted(c, 4000).catch((e) => bad.push('no first paint: ' + e.message));
          const cv = document.createElement('canvas');
          cv.setAttribute('content', 'drawable');
          const el = document.createElement('div');
          el.setAttribute('drawable', '');
          el.style.cssText = 'width:40px;height:20px;background:#0a0';
          el.textContent = 'gl';
          cv.append(el);
          document.body.append(cv);
          const gl = cv.getContext('webgl2');
          await __HIC__.installed.whenPainted(cv, 4000).catch((e) => bad.push('no first paint of the GL canvas: ' + e.message));
          const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
          try { gl.texElementImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, el); } catch (e) { bad.push('upload threw: ' + e.name + ' ' + e.message); }
          if (gl.getError() !== gl.NO_ERROR) bad.push('GL error after the upload');
          return bad;`);
      }
      await check('core alone has no engine painter', [CORE], `
        return typeof globalThis[Symbol.for('hic.engine-skins')] === 'undefined' ? [] : ['the core alone must not carry the Gecko / WebKit painters'];`);
      await check('core + effects', [CORE, EFFECTS], `
        const bad = [];
        const api = window.HTMLInCanvasEffects;
        if (!api || api.version !== 2 || typeof api.createHost !== 'function' || typeof api.definePlugin !== 'function') bad.push('HTMLInCanvasEffects missing or wrong');
        if (!Object.isFrozen(api)) bad.push('HTMLInCanvasEffects is not frozen');
        const copy = { x: 0, y: 0, [Symbol.for('html-in-canvas-polyfill.effects.no-target')]: true };
        if (!api.NO_TARGET || !api.isNoTarget(api.NO_TARGET) || !api.isNoTarget(copy) || api.isNoTarget({ x: -1e5, y: -1e5 })) bad.push('HTMLInCanvasEffects.NO_TARGET / isNoTarget missing or wrong');
        const err = await api.createHost(document.getElementById('c'), document.getElementById('d'), { interposer: false }).then(() => null, (e) => e);
        if (err && /needs the installed polyfill/.test(err.message)) bad.push('the effects bundle did not find the installed core: ' + err.message);
        __HIC__.installed.uninstall();
        const after = await api.createHost(document.getElementById('c'), document.getElementById('d')).then(() => null, (e) => e);
        if (!after || !/needs the installed polyfill/.test(after.message)) bad.push('after uninstall createHost must reject with the installed-polyfill message, got ' + after);
        return bad;`, [CORE, EFFECTS], noGpuError);
      // every plugin: it registers itself, the effects host accepts its definition, and it compiles its shaders from inlined strings (no request)
      for (const p of PLUGINS) {
        const PLUGIN = `/dist/plugins/${min ? p.files.min : p.files.iife}`;
        const shaders = discoverPlugins(root).find((x) => x.name === p.name)?.wgsl.length ?? 0;
        await check(`core + effects + plugin ${p.name} (inlined shaders)`, [CORE, EFFECTS, PLUGIN], `
          const bad = [];
          const entry = window.HicLivePlugins?.[${JSON.stringify(p.name)}];
          if (!entry || entry.meta?.name !== ${JSON.stringify(p.name)} || entry.plugin?.type !== ${JSON.stringify(p.name)}) { bad.push('HicLivePlugins.${p.name} missing or wrong'); return bad; }
          try { HTMLInCanvasEffects.definePlugin(entry.plugin); } catch (e) { bad.push('definePlugin refused it: ' + e.message); }
          const codes = [];
          const stop = () => { throw new Error('stop after the shaders'); };
          const device = new Proxy({ createShaderModule: (d) => { codes.push(d.code); return {}; }, createRenderPipeline: stop, createComputePipeline: stop, createRenderPipelineAsync: stop, createComputePipelineAsync: stop }, { get: (t, k) => (k in t ? t[k] : stop) });
          await entry.plugin.create({ apiVersion: 2, device, format: 'bgra8unorm', canvas: document.getElementById('c'), source: document.getElementById('d'), listen() { return () => {}; }, requestRender() {}, viewport: () => ({}) }, {}).catch(() => {});
          if (${shaders} > 0 && !codes.some((c) => typeof c === 'string' && /@(vertex|fragment|compute)/.test(c))) bad.push('the plugin did not compile an inlined WGSL string: ' + String(codes[0]).slice(0, 60));
          return bad;`);
      }
      // positive control: a script the page was not declared to load is an unexpected request, and a missing global is reported
      if (!min) {
        await check('CONTROL undeclared script', [CORE, EFFECTS], 'return [];', [CORE]);
        await check('CONTROL missing global', [CORE], "return typeof HicLivePlugins === 'object' ? [] : ['HicLivePlugins missing (expected for this control)'];");
      }
      // the loader: alone it requests nothing; load() requests the core beside it (data-hic-manual) once for ten concurrent calls and installs once (the harness
      // disables the native API, so the decision is polyfill; Chromium: no engines bundle)
      const LOADER = f('hic-live-loader');
      await check('loader alone: HicLiveLoader, no other request, nothing installed', [LOADER], `
        const bad = [];
        if (typeof HicLiveLoader?.load !== 'function' || HicLiveLoader.version !== ${JSON.stringify(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version)}) bad.push('window.HicLiveLoader missing or wrong');
        if ('HicLivePolyfill' in window || window[Symbol.for('hic.installed')]) bad.push('the loader alone loaded or installed the core');
        return bad;`);
      // what the polyfill patches once installed (the harness disables the native API): absent from a page where it never installed
      const PATCHED = "typeof HTMLCanvasElement.prototype.requestPaint === 'function' || typeof CanvasRenderingContext2D.prototype.drawElementImage === 'function'";
      await check('loader + core: ten concurrent load() calls, one request, one install (polyfill), whenPainted', [LOADER], `
        const bad = [];
        const ps = Array.from({ length: 10 }, () => HicLiveLoader.load());
        const rs = await Promise.all(ps);
        const r = rs[0];
        if (!ps.every((p) => p === ps[0]) || !rs.every((x) => x === r)) bad.push('the calls do not share one promise and one result');
        if (r.status !== 'polyfill' || r.mode !== 'polyfill') bad.push('status ' + r.status + ': ' + r.reason);
        if (r.installed !== HicLivePolyfill.getInstalled()) bad.push('result.installed is not the live install');
        if ('__HIC__' in window) bad.push('the core auto-installed (no data-hic-manual)');
        if (document.querySelectorAll('script[data-hic-manual][src$="${CORE}"]').length !== 1) bad.push('the core script is not one data-hic-manual script');
        if (!(${PATCHED})) bad.push('nothing patched after the install');
        await r.installed.whenPainted(document.getElementById('c'), 4000).catch((e) => bad.push('no first paint: ' + e.message));
        if ((await HicLiveLoader.load()) !== r) bad.push('a later call does not share the result');
        return bad;`, [LOADER, CORE]);
      await check('loader: a core slower than the timeout -> status error, and the late core never installs', [LOADER], `
        const bad = [];
        const r = await HicLiveLoader.load({ core: '${CORE}?delay=1500', timeout: 200 });
        if (r.status !== 'error' || r.mode !== null || r.installed !== null || r.error?.name !== 'TimeoutError') bad.push('expected a TimeoutError result, got ' + r.status + ' ' + r.error);
        for (let i = 0; i < 150 && !('HicLivePolyfill' in window); i++) await new Promise((ok) => setTimeout(ok, 20));
        if (!('HicLivePolyfill' in window)) { bad.push('the late core never arrived'); return bad; }
        await new Promise((ok) => setTimeout(ok, 100));
        if (HicLivePolyfill.getInstalled() !== null) bad.push('the late core installed');
        if (document.querySelector('hic-layer, [data-hic-layer]')) bad.push('a layer element exists');
        if (${PATCHED}) bad.push('a prototype is patched');
        if ('__HIC__' in window) bad.push('the late core auto-installed');
        if ((await HicLiveLoader.load()) !== r) bad.push('a later call does not share the settled result');
        // control: the checks above see an install of this very core
        const i = HicLivePolyfill.install();
        if (!(${PATCHED}) || HicLivePolyfill.getInstalled() !== i) bad.push('control: an explicit install is not seen by the checks');
        i.uninstall();
        return bad;`, [LOADER, CORE]);
      await check('loader: a 404 -> status error (NetworkError), nothing installed', [LOADER], `
        const bad = [];
        const r = await HicLiveLoader.load({ core: '/dist/no-such-core.js' });
        if (r.status !== 'error' || r.error?.name !== 'NetworkError') bad.push('expected a NetworkError result, got ' + r.status + ' ' + r.error);
        if ('HicLivePolyfill' in window || ${PATCHED}) bad.push('something was loaded or patched');
        return bad;`, [LOADER, '/dist/no-such-core.js'], /404|Failed to load resource/);
      await check('loader under a CSP without its nonce: the core is blocked -> status error', [LOADER], `
        const bad = [];
        const violations = [];
        document.addEventListener('securitypolicyviolation', (e) => violations.push(e.blockedURI));
        const r = await HicLiveLoader.load();
        if (r.status !== 'error' || r.error?.name !== 'NetworkError') bad.push('expected a NetworkError result, got ' + r.status + ' ' + r.error);
        if ('HicLivePolyfill' in window) bad.push('the core ran');
        await new Promise((ok) => setTimeout(ok, 50));
        if (!violations.some((u) => u.endsWith('${CORE}'))) bad.push('no CSP violation for the core: ' + violations.join(', '));
        return bad;`, [LOADER], /Content Security Policy|Refused to load/, 'csp.html', [CORE]);
      await check('loader under a CSP with its nonce: the core loads and installs', [LOADER], `
        const bad = [];
        const r = await HicLiveLoader.load({ nonce: 'hic-bundle' });
        if (r.status !== 'polyfill') bad.push('status ' + r.status + ': ' + r.reason);
        else await r.installed.whenPainted(document.getElementById('c'), 4000).catch((e) => bad.push('no first paint: ' + e.message));
        return bad;`, [LOADER, CORE], /$^/, 'csp.html');
      await check('loader on a page with an <img name="currentScript">: the core still comes from beside the loader', [LOADER], `
        const bad = [];
        if (document.currentScript?.localName !== 'img') bad.push('control: the element does not take the place of document.currentScript');
        const r = await HicLiveLoader.load();
        if (r.status !== 'polyfill') bad.push('status ' + r.status + ': ' + r.reason);
        return bad;`, [LOADER, CORE], /$^/, 'clobber.html');
      // positive control: a script requested twice is reported (the one-request check of the loader)
      if (!min) await check('CONTROL duplicate request', [LOADER, LOADER], 'return [];');
      await check('native bridge + core', [BRIDGE, CORE], `
        const bad = [];
        const slot = globalThis[Symbol.for('hic.native-bridge')];
        if (typeof slot?.install !== 'function') bad.push('the native bridge did not register itself');
        if (window.__HIC__?.installed?.mode !== 'polyfill') bad.push('core after bridge did not install');
        return bad;`);
    }
    // the ESM builds, as native modules (the split: index / effects / native-bridge + shared chunks, and dist/plugins/water.esm.js)
    {
      const page = await browser.newPage({ reuseFirst: false });
      srv.requests.length = 0;
      try {
        page.clearLogs();
        await page.navigate(`${srv.url}/test/fixtures/bundle-load/esm.html`);
        await page.waitForFunction('window.__esm?.done === true', { timeout: 15000 }).catch(() => {});
        const out = await page.evaluate('JSON.stringify(window.__esm ?? { bad: ["no result"] })').then(JSON.parse);
        const stray = srv.requests.map((r) => r.url.split('?')[0]).filter((u) => u !== '/test/fixtures/bundle-load/esm.html' && !u.startsWith('/dist/esm/') && u !== '/dist/plugins/water.esm.js' && !/favicon/.test(u));
        const errs = page.errors({ includeWarnings: false }).map((e) => e.text).filter((t) => !/favicon/.test(t));
        results.push({ name: 'ESM builds', bad: [...(out.bad ?? []), ...(out.done ? [] : ['the module did not finish']), ...stray.map((u) => `unexpected request ${u}`), ...errs.map((e) => `page error: ${e}`)] });
      } finally { await page.close(); }
    }
    // the ESM loader: imports its core module (chunks/loader-core-*.js, not the package entry, not the engines on Chromium) once for ten concurrent calls and installs
    {
      const page = await browser.newPage({ reuseFirst: false });
      srv.requests.length = 0;
      try {
        page.clearLogs();
        await page.navigate(`${srv.url}/test/fixtures/bundle-load/esm-loader.html`);
        await page.waitForFunction('window.__esm?.done === true', { timeout: 15000 }).catch(() => {});
        const out = await page.evaluate('JSON.stringify(window.__esm ?? { bad: ["no result"] })').then(JSON.parse);
        const urls = srv.requests.map((r) => r.url.split('?')[0]).filter((u) => !/favicon/.test(u));
        const stray = urls.filter((u) => u !== '/test/fixtures/bundle-load/esm-loader.html' && !u.startsWith('/dist/esm/'));
        const twice = [...new Set(urls.filter((u, i) => urls.indexOf(u) !== i))];
        const errs = page.errors({ includeWarnings: false }).map((e) => e.text).filter((t) => !/favicon/.test(t));
        results.push({ name: 'ESM loader', bad: [...(out.bad ?? []), ...(out.done ? [] : ['the module did not finish']), ...stray.map((u) => `unexpected request ${u}`), ...twice.map((u) => `requested twice: ${u}`), ...errs.map((e) => `page error: ${e}`)] });
      } finally { await page.close(); }
    }
  } finally { await browser.close().catch(() => {}); await srv.close().catch(() => {}); }
  for (const r of results.filter((x) => x.name.startsWith('CONTROL'))) {
    if (r.bad.length === 0) problems.push(`G-bundle: ${r.name}: the control did not fail, the browser check cannot see a stray request / a missing global`);
    results.splice(results.indexOf(r), 1);
  }
  for (const r of results) {
    console.log(`${r.bad.length ? 'FAIL' : 'ok  '} browser: ${r.name}${r.bad.length ? ' :: ' + r.bad.join(' | ') : ''}`);
    for (const b of r.bad) problems.push(`G-bundle: ${r.name}: ${b}`);
  }
}

if (known.length) console.warn('KNOWN RED (G-bundle target, docs/BUNDLES.md):\n' + known.join('\n'));
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log('G-bundle: OK');
