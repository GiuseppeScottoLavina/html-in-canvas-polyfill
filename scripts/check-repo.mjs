// Repo gates that need no browser: G-size, G-deps, G-no-blob, G-plugins, G-doc-sync, G-stability (--docs only checks docs).
//   node scripts/check-repo.mjs          size + deps + no-blob + plugin folder contract + doc sync + stability
//   node scripts/check-repo.mjs --docs   doc sync (the matrix and the generated src/contracts/feature-status.js) and stability only
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, relative, sep } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const docsOnly = process.argv.includes('--docs');
// --allow-size: a G-size problem is printed as KNOWN RED but does not fail `npm test`. The thresholds themselves are not changed.
const allowSize = process.argv.includes('--allow-size');
const problems = [];

// G-size counts CODE lines only: blank lines and comment-only lines (// and block comments) are not counted.
function codeLines(text) {
  let n = 0, inBlock = false;
  for (const raw of text.split('\n')) {
    let l = raw.trim();
    if (inBlock) { const e = l.indexOf('*/'); if (e < 0) continue; l = l.slice(e + 2).trim(); inBlock = false; }
    while (l.startsWith('/*')) { const e = l.indexOf('*/'); if (e < 0) { inBlock = true; l = ''; break; } l = l.slice(e + 2).trim(); }
    if (l === '' || l.startsWith('//')) continue;
    n++;
  }
  return n;
}

function walk(dir, out = []) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out); else if (p.endsWith('.js')) out.push(p);
  }
  return out;
}

if (!docsOnly) {
  const files = walk(join(root, 'src'));
  let total = 0;
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    const lines = codeLines(text);
    total += lines;
    const rel = relative(root, f).split(sep).join('/');
    if (lines > 1000) problems.push(`G-size: ${rel} has ${lines} lines (> 1000 code lines)`);
    if (/URL\.createObjectURL|['"`]blob:/.test(text)) problems.push(`G-no-blob: ${rel} uses blob: URLs (taints every sink on Chrome/Safari)`);
    // G-deps: module boundaries (docs/ARCHITECTURE.md section 1)
    if (rel.split('/').length === 2) continue; // src/index.js, src/iife.js: entry points
    const area = rel.split('/')[1];
    const sub = rel.split('/')[2];
    const imports = [...text.matchAll(/(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)].map((m) => m[1]);
    for (const imp of imports) {
      const target = relative(root, join(dirname(f), imp)).split(sep).join('/');
      const tArea = target.split('/')[1];
      const tSub = target.split('/')[2];
      if (tArea === 'contracts' || tArea === 'util') continue;
      if (area === 'contracts' || area === 'util') problems.push(`G-deps: ${rel} (leaf) imports ${target}`);
      else if (area === 'api') continue; // api/ is the composition root and the surface
      else if (area === tArea) {
        if (area === 'snapshot' && sub !== tSub) problems.push(`G-deps: ${rel} imports across snapshot/${tSub} (${target}); capture and store talk only through CaptureFn`);
      } else if (!(tArea === 'api' && /patch\.js$/.test(target))) problems.push(`G-deps: ${rel} imports ${target} (other module); use the typed interface instead`);
    }
  }
  // The core ceiling is not a hard design limit: it is raised deliberately, one measured reason at a time (conformance fixes, Firefox / Safari support, the performance work).
  // 12650 -> 12700 (2026-10-15): the page-scroll watch that re-measures sticky / fixed drawables (live/geometry-apply.js, live/live-layer.js).
  // 12700 -> 12850 (2026-10-15, measured 12,827): large drawables (row damage from the children that moved, trailing content left out of pruned tiles), the WebGPU fallback order.
  // 12850 -> 12875 (2026-10-16, measured 12,855): the exact classic scrollbar gutter (snapshot/capture/scroll-emulation.js).
  // 12875 -> 13000 (2026-10-16, measured 12,964): phones and tablets (mobile browser gate, phone budgets, the iOS control look in the WebKit painter).
  // 13000 -> 13150 (2026-10-16, measured 13,119; 13,015 before this step): the Android fixes (listbox selection, toggle zoom, the indeterminate look, the listbox thumb) and
  // the native bridge for Safari Technology Preview's HTML-in-Canvas internal feature (paint requests, standard draw size, device-pixel box in the native modes).
  // 13150 -> 13250 (2026-10-16, measured 13,225; 13,133 before this step): plugin actions in the effects host (handle.trigger / settled, the declared `actions` of ABI v2).
  // 13250 -> 13475 (2026-10-17, measured 13,462; 13,225 before this step): text selections in the engine's colours on every platform (the selection foreground,
  // author ::selection colours, selected page text recoloured in the clone, the glyph copy of a field, the line box and line-break marks; snapshot/capture/selection-paint.js).
  // 13475 -> 13575 (2026-10-19, measured 13,570; 13,462 before this step): the off-screen pause of the effect host (effects/visibility.js: the IntersectionObserver
  // with its margin, the document's visibility, the scroll check for jumps into view; the paused frame hook and the settle frames of pending actions).
  // 13475 -> 13525 (2026-10-19, measured 13,509; 13,462 before this step): the cheaper clone walk (a per-build frame measurer in live/measure.js and LiveLayer, scroll metrics
  // read only of scroll containers, one top-layer query, the token collector skipping repeated class / style values).
  // 13475 -> 13900 (2026-10-19, measured 13,858; 13,460 before this step): inner scrolling at the display rate (live/scroll-sync.js, the per-scroller validity, dirty
  // page regions and rounded ports of snapshot/store/scroll-compose.js, planning in steps, scroll damage outside maxSnapshotFps, paint-only :hover damage).
  // 13575 / 13525 / 13900 -> 14025 (2026-10-19, measured 14,012 with the three steps above together: 13,462 + 108 + 47 + 395).
  // 14025 -> 14075 (2026-10-19, measured 14,053; 14,012 before this step): the scroll synchronisation kept out of the author's sight (the transition hold released in two
  // style updates, the clip of the colour layer, no synchronisation of animated, shadow-host or slotted scrollers).
  // 14075 -> 14100 (2026-10-19, measured 14,083; 14,053 before this step): the truncation test measured once per scroller for its pages (clone.js tailClear, the compositor's memo).
  // 14100 -> 14325 (2026-10-21, measured 14,308; 14,090 before this step): Chromium's classic scrollbars as the platform paints them (snapshot/capture/chromium-bars.js, the
  // bar painter and listbox bar of scroll-emulation.js), the bar-sized intrinsic width of textarea / listbox select pinned in the clone, the raster scale and 1:1 draw
  // of a grid rounded from a fractional device-pixel content box (snapshot/store/surfaces.js gridRasterScale, api/draw-math.js snapDefaultSize).
  // 14325 -> 14400 (2026-10-22, measured 14,399; 14,308 before this step): content the browser leaves out of a canvas drawn as the browser draws it (state-sync.js
  // syncEmbedded / ownBox), SVG filters and masks under the native read-back rules (svg-refs.js settleFilterImages, addOutsideMasks).
  // 14400 -> 14575 (2026-10-22, measured 14,556; 14,399 before this step): same-origin frames drawn (snapshot/capture/frame-doc.js) and their documents observed for changes
  // (schedule/observers/mutation-observer.js).
  // 14575 -> 14600 (2026-10-22, measured 14,579; 14,556 before this step): canvases of declarative shadow roots, paint events in shadow-including tree order (util/tree-order.js).
  // 14600 -> 14900 (2026-10-22, measured 14,880; 14,591 before this step): an ElementImage in a dedicated worker (api/worker-transfer.js and worker-wire.js on the page,
  // api/worker-scope.js in the worker bundle).
  // 14900 -> 14925 (2026-10-22, measured 14,903; 14,881 before this step): the drawable's own backdrop-filter applied by the draw (api/context2d-patch.js).
  // 14925 -> 14975 (2026-10-22, measured 14,965; 14,903 before this step): a playing video repaints its drawable (schedule/observers/video-observer.js).
  // 14975 -> 15250 (2026-10-22, measured 15,243 with the steps above; 14,965 before this step, +271 measured alone on 14,308): the effects over a browser's own HTML-in-Canvas implementation (effects/native-geometry.js,
  // effects/native-interposer.js, the native source provider and frame source, the native checks of the effect host, the frameCap property in the native modes).
  // 15250 -> 15275 (2026-10-22, measured 15,261; 15,243 before this step): the hover sync element of the native effects shared per document, its changes inside a
  // closed shadow root (effects/native-geometry.js createHoverSync).
  // 15275 -> 15400 (2026-10-22, measured 15,374; 15,268 before this step): read-back-allowed rules of WPT master (unreadable mask images, external SVG <use>, the video
  // poster and cross-origin video, popover toggles, moveBefore() into a canvas).
  // 15400 -> 15375 (2026-10-22, measured 15,355 with the WPT re-pin merged: the two-argument getElementTransform removed, the privacy review fixes added).
  // 15375 -> 15875 (2026-10-22, measured 15,861; 15,364 before these steps): animated images (+313, schedule/observers/animated-images.js), the ancestor-change
  // filter (+90, mutation-observer.js watchAncestors), the image-map <area> focus ring (+44), selectAllChildren / selectNodeContents of a canvas (+25), slotted drawables (+25).
  // 15375 -> 15425 (2026-10-23, measured 15,419; 15,364 before this step): the references inside an external SVG <use> document resolved against that document (its
  // ids, classes and <style> rules scoped to it; svg-refs.js addUseTargets), clip paths outside the drawable copied, the read-back rules applied to copied <use> targets.
  // 15425 -> 15475 (2026-10-23, measured 15,457; 15,419 before this step): the macOS overlay thumb of a scrollable listbox select (scroll-emulation.js macOverlayThumb).
  // 15875 -> 15975 (2026-10-26, measured 15,959 with both step lists above merged; 15,861 with the animated images and the WPT steps alone): the two lists were
  // measured on separate branches; merged, the external <use> documents and the overlay listbox thumb add their lines on top.
  // 15975 -> 16000 (2026-10-27, measured 15,994; 15,965 before this step): the scroll compositor on WebKit (+29: the css px layout grid of the snapshot image in the
  // planner and the store, snapPx / outPx / rowOf, the source-over rounded port and its opaque flag).
  // 16000 -> 16025 (2026-10-27, measured 16,010; 15,994 before this step): spacers reach the clone at the live height to the LayoutUnit (+16: clone.js onLiveGrid,
  // layoutPx and the 1000 px bound of a spacer and a merged run; the drift between composed frames and settled tiles on Chromium).
  // 16025 -> 16050 (2026-10-27, measured 16,039; 16,010 before this step): the scroll compositor on Gecko (+29: scroll-pages.js clipInvariant and the 1x rule,
  // scroll-compose.js wholeRow and the re-plan after a change inside the content)
  // 16050 -> 16075 (2026-10-27, measured 16,052; 16,039 before this step): a canvas that never paints stops asking for an in-frame first snapshot (+13: scheduler.js
  // firstDue and Entry.firstSince; scroll-compose.js placeOf, a refused scroller planned again once it has moved on screen)
  // 16075 -> 16125 (2026-10-29, measured 16,121; 16,052 before this step): the first touch gesture is composed (+69: the scrollers a tile finds, clone.js
  // maybeScroll; store.scrollWarm and its candidates; scroll-compose.js prepare `early`, AHEAD_PAGES and yieldToInput; scroll-observer.js the rest timer after a
  // commit on a touch-first device; interaction-tracker.js a finger hovers only by a tap)
  // 16125 -> 16225 (2026-10-29, measured 16,211; 16,121 before this step): Safari's accent caret (+90: snapshot/capture/webkit-caret.js, in the engines bundle, reads the
  // colour and caret-color declarations that apply to the caret's element and its ancestors, because Safari exposes neither `auto` nor the origin of a colour)
  // 16225 -> 16325 (2026-10-29, measured 16,302; 16,211 before this step): the WPT re-pin at 5ccef26d (snapshot/capture/svg-refs.js resource scope and pinned
  // painting properties, util/canvas-scope.js, util/top-layer.js, the resource and top-layer damage of the mutation observer)
  // 16325 -> 16375 (2026-10-30, measured 16,347; 16,302 before this step): the scroll compositor composes WebKit's author-styled classic bars (+45: webkit-bar-geometry.js,
  // the thumb in whole css px as Safari computes it; scroll-emulation.js webkitStyledMinThumb / webkitStyledBar used by the clone's bar; scroll-pages.js webkitBar)
  // 16375 -> 16450 (2026-10-30, measured 16,448; 16,375 before this step): a form control's state written by script repaints it (+73: schedule/observers/control-state.js,
  // the wrapped setters and methods of the value, checkedness and selectedness; a slider set by script kept its old thumb beside the new one)
  // 16450 -> 16470 (2026-10-30, measured 16,465; 16,448 before this step): scales read from fractional sizes (+17: util/box-scale.js boxScale, with layoutSize moved there
  // from live/measure.js, imported by the eight places that divided a rect by the rounded offsetWidth / offsetHeight; the listbox reveal's fractional scrollport)
  // 16470 -> 16480 (2026-10-30, measured 16,476; 16,465 before this step): a rejected tile decode says whether its SVG was well-formed XML, with the parser's first
  // error and the markup around it (snapshot/store/decode.js xmlChecked): WebKit reports a malformed SVG and a failed load alike ('Loading error.', a field report on an iPad)
  // 16480 -> 16490 (2026-10-31, measured 16,482; 16,476 before this step): a spacer of 1000 px or more is written in two exact parts (+6: snapshot/capture/clone.js
  // spacerHeight) instead of the box being cloned with all its children, which kept a long table out of view in every tile of a large drawable
  // 16490 -> 16500 (2026-10-31, measured 16,496; 16,482 before this step): a build that is cheap but whose tile would land in the same task over one 120 Hz frame starts
  // its decode in the next task (+14: snapshot/store/pump.js LONG_TASK_MS and the per-pump task estimate, store.js the per-drawable landing cost measured where a tile
  // lands at once); F4 headed, 1,000 elements: 16 / 13 tasks over 8.33 ms per 30 updates before, 1 / 1 / 0 after
  // 16500 -> 16510 (2026-11-02, measured 16,503; 16,496 before this step): a refused draw names its cause and fix (api/validate.js notDrawable), a playground report
  // 16510 -> 16520 (2026-11-02, measured 16,518; 16,510 before this step): resources released with their owner (+8: animated-images.js closes the decoder of a
  // dead image and of a refused open and drops the source of a released one; css-collector.js drops a canvas's bundle when its record is detached or disposed)
  // 16520 -> 16615 (2026-11-02, measured 16,605 with the step above; 16,518 before this step): options.maxTotalSurfaceBytes bounds every retained surface (+87: snapshot/store/store.js
  // the commit-time check, pinned surfaces counted, caret and overlay copies skipped, once-per-cause reports, retry when an ElementImage frees a surface;
  // scroll-compose.js the bytes of pages and tiles, shed, the page budget)
  // 16615 -> 16661 (2026-11-02, measured 16,651; 16,605 before this step): recovery from a budget refusal and the overlay backdrops in the budget (+46: store.js
  // retries what the budget held back whenever memory is freed and wakes the scheduler (BUS.MEMORY_FREED), a refused drawable is settled; text-paint.js backdrops
  // per drawable, counted, refused when they do not fit, shed and released; scroll-compose.js sheds the least recently used caches only until the surface fits)
  // 16661 -> 16700 (2026-11-02, measured 16,691 with the step above; 16,647 with this step alone): the frame loop sleeps until a deferred build is due (+42: schedule/scheduler.js mayRest /
  // rest, snapshot/store/pump.js PumpResult.quietUntil, store.js host.busy; a build deferred 5 s cost 120 pumps and 241 rAF requests per second before it was due)
  // and the canvas with the oldest damage builds first (pump.js runPump; two always-dirty canvases at 4.1 ms per build built 120 / 0 times in 120 rounds)
  // 16700 -> 16740 (2026-11-03, measured 16,737): a script seek or timing change of a paused, finished or idle animation repaints the drawable (+38:
  // schedule/observers/animation-observer.js wraps the Animation timing members and the effect edits, and damages the retimed targets once per task)
  // 16740 -> 16785 (2026-11-04, measured 16,781): the caret of a focused field follows a composed scroll step and is clipped to where the field shows (+43: store.js
  // liveCaret / clipOf / keptCaret, scroll-compose.js pinned; webkit-caret.js resetCaretRules and the media results in the rule cache key)
  // 16785 -> 16790 (2026-11-04, measured 16,787): the scroll compositor counts its refusals by reason (+6: scroll-compose.js refusedBy, noPlan)
  // 16790 -> 16800 (2026-11-04, measured 16,797): the scroll planner in steps of at most 3 ms, its hit-test grid resumable, with a check of the scroller between steps
  // (snapshot/capture/scroll-pages.js; the grid over a 10,000-row list ran 113-120 ms in one task in Chrome 156) and one computed-style read per cloned element (clone.js)
  // 16800 -> 16825 (2026-11-04, measured 16,819): a plan made in steps is made again after damage between two steps that an installed plan would not survive (+22:
  // scroll-compose.js Pending, scroll-pages.js focus and selection between steps, damage-rect.js position and z-index)
  // 16825 -> 16830 (2026-11-04, measured 16,826): the caret patch is put back before a composed step only when it lies across the port's edge (+7: store.js
  // scrollStep, caret-patch.js meets, scroll-compose.js step's composed callback)
  // 16830 -> 16955 (2026-11-04, measured 16,948): the loader, which downloads the core only where the polyfill runs (+122: src/api/loader.js 93, src/loader.js 14,
  // src/loader-iife.js 11, native-detect.js decideInstall +7 shared with install.js -3). The loader is its own bundle; the core bundle gains only decideInstall
  // 16955 -> 16970 (2026-11-05, measured 16,965): a finger focuses and activates the control an effect shows on a tap, when it lifts, not at the press
  // (+17: effects/interposer.js and effects/native-interposer.js, the tap state and a shared focusAt)
  // 16970 -> 17085 (2026-11-05, measured 17,080): the scroll compositor checks what a plan vouched for where it can change (+108: scroll-pages.js quietOutside,
  // painting, inkReach, outsideOf, its bound and the pin check 55; scroll-compose.js vet in bands, vetPixels, the pin re-check, the refusal and hold helpers 52; clone.js
  // the cover tile 1); a scrollport edge read back in single precision snapped on the engine's grid (+1: scroll-compose.js snapPx); the module loader's lean
  // polyfill path and its option checks (+6: src/loader-core.js, src/api/loader.js)
  // 17085 -> 17110 (2026-11-05, measured 17,106): a sticky element without a z-index is pinned where nothing else of the scroller paints over it, and a flex item's
  // z-index counts (+26: scroll-pages.js zOf, ownLayer, the flex / grid and display: contents boxes, scrollRefusal; the refusal's reason from the planner through
  // capture.js, store.js and scroll-compose.js noPlan)
  // 17110 -> 17250 (2026-11-05, measured 17,248): a :hover rule counts for a drawn source only where it can match, and a finger moves no :hover through an effect
  // (+142: css-rewrite.js hoverScope and selectorTokens 70, interaction-tracker.js hoverCounts with its token filter, setMappedPress, mappedTarget and the tap outside
  // 57, interposer.js the finger path 11, css-collector.js the tokens of the bundle 4)
  // 17250 -> 17275 (2026-11-05, measured 17,270): a change inside the content of a list whose pinned header has no z-index is checked for a new layer of its own
  // (+22: scroll-pages.js unlayered, insideOf; scroll-compose.js the relayer list and its check); before it, a row that got opacity or a transform after the plan
  // was hidden under the header's tile while the list moved (11,981 of 104,000 pixels wrong)
  // 17275 -> 17285 (2026-11-05, measured 17,283): the neutral form of a :hover rule makes every other pseudo-class state-free (+13: css-rewrite.js anyState); a
  // `.b:hover:focus` kept its :focus, so a "cannot match" cached while the button had no focus outlived the focus and the hover look stayed after the mouse left
  // 17275 -> 17285 (2026-11-05, measured 17,283): an element outside a list of effective opacity 0 paints nothing, and the cover check renders the port in two
  // colours (+13: scroll-pages.js faded, its memo and topLayer 12, scroll-compose.js one cover tile per colour 1); before it, a row change under an invisible overlay dropped a
  // valid cache (5 main tiles and 0 compositions per 4-step cycle instead of 2 and 5), and an overlay of exactly the one cover colour passed the check
  // (16,061 of 104,000 pixels wrong in the first composed step)
  // 17285 -> 17300 (2026-11-05, measured 17,296): the two streams above together (+13 each from 17,270)
  // 17300 -> 17340 (2026-11-06, measured 17,336): an element outside a list that blends with it over its port refuses the plan, and one check of the elements
  // outside reads each computed style once (scroll-pages.js unblended, outsideCheck); the cover tiles of a plan from one capture, their checks read ahead of the
  // pages, a band across tiles (scroll-compose.js, capture.js, clone.js). Before them, an overlay in mix-blend-mode: saturation passed both cover colours, and the
  // second cover colour cost three post-frame jobs more before the first composition (+46 ms on an iPad, 0.1.0-preview.25)
  // 17340 -> 17360 (2026-11-06, measured 17,360): a blended element outside a list clipped whole by an ancestor of no area composes (+24: scroll-pages.js
  // clippedAway, emptyClip, moves); before it a wrapper of 0 x 0 with overflow: hidden around a blended overlay refused the plan (0 compositions and 1 tile per step
  // instead of 1 and 0, 0.1.0-preview.26)
  // 17360 -> 17363 (2026-11-06, measured 17,363 with both): dispose drops the queued side builds (+3: store.js dropEntry and dispose)
  // 17363 -> 17366 (2026-11-06, measured 17,366): the event bridge keeps each canvas listener's passive flag (+3: src/live/event-bridge.js)
  // 17366 -> 17385 (2026-11-06, measured 17,385): the native bridge on the measured Chrome 154 and 155 builds (+19: src/api/native-bridge.js
  // wrapEarlierGpuDictionary 16, the unsized mapping 1, the three-argument upload 2); before it, G-bridged-translation failed 5 checks on Chrome 154 (every
  // standard drawElementImageToTexture call) and 2 on 155 (a synthetic shape: the unsized mapping threw, the built texElementSubImage2D threw)
  // 17385 -> 17388 (2026-11-07, measured 17,388): whenPainted over a native implementation (+3: src/api/install.js installNative records the native paint
  // events on the window and on each adopted shadow root); before it, whenPainted in modes native and native-bridged never resolved at once after a paint
  // 17388 -> 17413 (2026-11-07, measured 17,413): a passive canvas listener next to a non-passive one cannot cancel the event (+25: src/live/event-bridge.js asPassive
  // and its call in deliver); before it, its preventDefault cancelled, which a native element ignores (external audit of 1.0.0-rc.1)
  // 17413 -> 17374 (2026-11-07, measured 17,374): one forwarder per canvas listener replaces the shared forwarder and asPassive (-39: src/live/event-bridge.js)
  // 17374 -> 17376 (2026-11-08, measured 17,376): a registration ends on the current mount, by identity (+2: src/live/event-bridge.js endEntry, the abort watcher
  // and the per-mount remover); before it, an abort after an unmount/mount cycle left the forwarder calling the listener (external audit of 1.0.0-rc.3)
  // 17376 -> 17392 (2026-11-09, measured 17,392): a once canvas listener runs once across the two routes (+16: src/live/event-bridge.js guardOnce and
  // releaseCanvasListeners, src/live/live-layer.js dispose); before it, an event of a relocated child and one aimed at the canvas both ran it (external audit of 1.0.0-rc.4)
  // 17392 -> 17412 (2026-11-09, measured 17,412): the event bridge as one ordered registry per canvas (+20: src/live/event-bridge.js defineMethods, reregister, the
  // handler entries); before it the on* handlers ignored false and their order on the children's route, and the unmounted window was not seen (the listener matrix)
  // 17412 -> 17437 (2026-11-10, measured 17,437): the ancestor chain follows every move (+25: src/api/canvas-registry.js tree-change signal and suspended canvases
  // reconciled, src/schedule/observers/mutation-observer.js sync on it, src/snapshot/capture/clone.js shadowLanguageOf); before it a canvas moved inside one task,
  // or inserted again under another parent after rc.7, kept the old chain, a shadow host moved across a checkpoint left its canvas suspended, and the clone of a
  // canvas in a shadow tree had the language of <html> whatever the browser gives it (external audit of 1.0.0-rc.7)
  // 17437 -> 17464 (2026-11-10, measured 17,464): the cover check's tiles on WebKit (+27: src/snapshot/store/scroll-compose.js soft corners, tiles on the grid, a
  // slow read reads the tile whole; src/snapshot/capture/capture.js setCoverFill); before it Safari on macOS refused every scroll plan since 0.1.0-preview.23 (the
  // corner pixels of an image drawn into a canvas are not exact there, and the system's bar, painted after the first fill, declared the list's own colour again),
  // and each band of a check waited 40 to 50 ms for its read
  // 17464 -> 17704 (2026-11-10, measured 17,704): selectors that count siblings tied to their containers (+240: src/snapshot/capture/css-shake.js splitCompounds,
  // readCompound, structureOf; src/snapshot/capture/clone.js siblingRules, throughMargin and the spacer margins of cloneChildList); before it one such selector
  // anywhere in the page's CSS kept a spacer for every pruned row of every drawable, and a pruned group lost the margins that had collapsed through it
  // 17704 -> 17720 (2026-11-10, measured 17,720): a pinned control keeps the percentage of its width (+16: src/snapshot/capture/native-controls.js pinnedSize,
  // src/snapshot/capture/webkit-caret.js declaredWidth); before it a full-width range across a grid of `1fr auto` moved the readout beside it out of its row in
  // Safari and Firefox
  // 17720 -> 17741 (2026-11-10, measured 17,741): EffectPluginContext.localPoint (+21: src/effects/effect-host.js localPoint and the place of each mapper,
  // src/effects/input-mapper.js mapAfter, src/effects/effect-plugins.js); before it the first of two stacked plugins read the pointer on the canvas
  // 17741 -> 17743 (2026-11-10, measured 17,743): EffectHost.mapPoint (+2: src/effects/effect-host.js, src/effects/index.js), the host's own mapping of a pointer
  // for a page to show (the gallery's input map)
  // 17743 -> 17752 (2026-11-11, measured 17,752): the effects host's option `hdr` (+9: src/effects/gpu-presenter.js, the context and the stats), a float canvas
  // with the extended tone mapping for highlights above white
  // 17752 -> 17758 (2026-11-11, measured 17,758): the interposer opens the list of a re-targeted drop-down select (+6: src/effects/interposer-controls.js
  // openPicker, src/effects/interposer.js); before it a select drawn elsewhere than the live one (under a curved or tilted effect) could not be opened
  // 17758 -> 17836 (2026-11-11, measured 17,836): the effects host's option `under`, a second live page beneath the source (+78: src/effects/effect-host.js
  // its provider, upload, fill geometry and inert handling; gpu-presenter.js its texture; input-mapper.js and interposer.js a point on it; the feature row)
  // 17836 -> 17864 (2026-11-12, measured 17,864): a drawable without a CSS box is watched by a ResizeObserver instead of being checked every frame (+28:
  // src/snapshot/store/store.js watchBox, src/snapshot/store/pump.js, the bus event and its listener)
  // 17864 -> 17865 (2026-11-12, measured 17,865): a descendant's backdrop-filter gets a transparent background layer in the clone (+1: src/snapshot/capture/clone.js)
  // 17865 -> 17878 (2026-11-12, measured 17,878): the paint gate holds a change of more drawables than one round builds (+8: damage.js seq, pump.js, store.js
  // coherenceOpen) and the backdrop-filter refusal of the scroll compositor applies where the snapshot paints one (+5: scroll-pages.js paintsBackdrop)
  // 17878 -> 17924 (2026-11-20, measured 17,924): checkVisibility with the opacity check reads the native chain instead of the transparent layer (+46:
  // src/live/visibility-bridge.js and its wiring in src/api/compose.js)
  // 17924 -> 17959 (2026-11-20, measured 17,959): changedElements lists what Chromium repaints after a width / height write and a new canvas transform or clip (+35:
  // src/api/canvas-patch.js, src/api/geometry.js, src/schedule/scheduler.js markChanged; issue #150)
  // 17959 -> 18061 (2026-11-21, measured 18,061, +102): the clicks of a re-targeted gesture (src/effects/click-guard.js and the two interposers) and the lossless
  //   copy of a var() shorthand that the CSSOM serialises with empty declarations (src/snapshot/capture/css-collector.js sourceRules)
  // 18061 -> 18096 (2026-11-21, measured 18,096, +35): the effect host's options `device` (the page's GPUDevice, or a function that returns it) and `alphaMode`
  //   ('premultiplied': a transparent canvas) in src/effects/gpu-presenter.js, effect-host.js, effect-plugins.js, source-provider.js and index.js
  // 18096 -> 18126 (2026-11-21, measured 18,126, +30): the effects over a browser's own HTML-in-Canvas without the core (src/effects.js nativeSeam,
  //   src/effects/index.js the fallback seam; the stand-ins moved from src/api/compose.js to src/util/stand-ins.js)
  // 18126 -> 18195 (2026-11-24, measured 18,195, +69): the unused font subsets dropped from simple tiles (src/snapshot/capture/font-subsets.js, upstreamed from
  //   a library built on the polyfill) and the page root's font on the snapshot's <svg> root (src/snapshot/capture/svg-builder.js rootFontStyle)
  // 18195 -> 18290 (2026-12-01, measured 18,290, +95): the WPT update of 2026-12-01 (src/live/object-rect.js, the object rectangle in the content box and the draw matrix,
  //   OffscreenCanvas commits in canvas-child-observer.js) and the shadow trees of drawables (src/util/shadow-roots.js, late roots in mutation-observer.js)
  // 18290 -> 18340 (2026-12-01, measured 18,340, +50): drawables inside the open shadow roots of canvas children (live/drawables.js, live-layer.js rulesFor and
  //   watchShadowRoots)
  // 18340 -> 18359 (2026-12-01, measured 18,359, +19): the snapshot reads a main-thread 2D OffscreenCanvas itself (src/util/offscreen-sources.js)
  // 18359 -> 18410 (2026-12-16, measured 18,410, +51): the mirrored stylesheet left alone by a resize, parsed selectors and prepared style text kept, rule.selectorText observed
  // 18410 -> 18440 (2026-12-17, measured 18,440, +30): a first build borrows from the cost bucket and goes first, a resize that keeps the raster is no damage,
  //   writes on managed layer nodes and attribute writes of the same value are not observed, the effect canvas sized before its pipeline resolves
  // 18440 -> 18732 (2026-12-18, measured 18,732, +292): pages turned on an effect host. EffectHost.pause / resume, with the canvases on hold, their pictures and the
  //   re-entry of a source (src/effects/effect-host.js, gpu-presenter.js, src/util/held-layers.js, src/schedule/scheduler.js hold, the observers, api/canvas-registry.js
  //   retain, api/geometry.js), `livefirst` (src/live/live-layer.js, presentation.js), the first picture spread over frames (src/snapshot/store/pump.js, store.js),
  //   the mirrored rules kept per canvas (src/live/selector-bridge.js), the geometry rule of an element that comes back (geometry-apply.js)
  // 18732 -> 18784 (2026-12-18, measured 18,784, +52): `:scope` in queries, rules and the clone (src/util/selector-rewrite.js, live/selector-bridge.js, capture/css-rewrite.js), the
  //   input of a host whose source comes back (src/effects/), images decoded in the paint of a WebKit snapshot (capture/svg-builder.js)
  // 18784 -> 18903 (2026-12-21, measured 18,903, +119): the WPT of 2026-12-20. Top-layer children keep their position, pointer input and no canvas transform (live/layer-style.js,
  //   geometry-sheet.js, live/top-layer-exit.js), clip paths outside every canvas ignored in the clone and on the live element (capture/svg-refs.js, live/outside-clips.js),
  //   the flat tree for where a resource lies (util/canvas-scope.js), slot changes repaint (schedule/observers/mutation-observer.js), a tile held for a filter image (store.js)
  // 18903 -> 19024 (2026-12-22, measured 19,024, +121): builds thrown away at startup (DomLoom's demo). The drop log with the change that superseded each build
  //   (store.js, damage.js, the observers, util/describe-element.js), attribute tests of ancestors compared for the old and new value (schedule/observers/selector-tests.js),
  //   the polyfill's scratch sheets owned (util/owned-sheets.js)
  // 19024 -> 19162 (2026-12-22, measured 19,162, +138): a drawable styled through :has() or a sibling selector by the page around its canvas. Stubs of the siblings
  //   of the canvas and of its ancestors in the clone, :has() answered by the live element (capture/clone.js, css-rewrite.js, util/selector-rewrite.js), and the
  //   watcher of those siblings and answers (schedule/observers/mutation-observer.js, selector-tests.js)
  // 19162 -> 19214 (2026-12-22, measured 19,214, +52): the :has() answers asked only of the elements the compound around it selects (its subject), and an argument
  //   that looks below the element asked with querySelector(':scope X'); a page with 300 :has() rules took 13 ms per build before (util/selector-rewrite.js)
  // 19214 -> 19290 (2026-12-23, measured 19,290, +76, agreed with the maintainer): Safari without a whole-page restyle per geometry write. The slotted rules of the layer's
  //   children and their slots, adopted sheets per canvas (live/geometry-sheet.js, live-layer.js, layer-style.js), the caret's pixels taken from the tile
  //   (store/caret-patch.js), the charge of a decode capped and a stuck one passed (store.js, pump.js)
  // 19290 -> 19305 (2026-12-23, measured 19,305, +15, agreed with the maintainer): horizontal scrollers composed from cached pages (capture/scroll-pages.js,
  //   store/scroll-compose.js), an element of the page above the canvas looked through by the planner's hit test (scroll-pages.js shows)
  // 19305 -> 19341 (2026-12-23, measured 19,341, +36, a fix, by the maintainer's rule): :active rules scoped as :hover ones (capture/css-rewrite.js,
  //   observers/interaction-tracker.js), scrollers brought into view planned ahead (observers/scroll-observer.js), the rubber band composed (store/scroll-compose.js)
  // 19341 -> 19346 (2026-12-24, measured 19,346, +5, a fix, by the maintainer's rule): a press on a button the author restyled rebuilds nothing in Safari (util/native-states.js
  //   noteSteady, capture/native-controls.js)
  // 19346 -> 19350 (2026-12-24, measured 19,350, +4, a fix, by the maintainer's rule): the pressed look of iPadOS controls (capture/webkit-skins.js IOS_PRESSED)
  // 19350 -> 19481 (2026-12-24, measured 19,481, +131, a fix, by the maintainer's rule): the :has() answers of a page asked once for all its canvases (observers/has-watch.js), the caret of a new focus waits for its tile
  // 19481 -> 19546 (2026-12-25, measured 19,546, +65, a fix, by the maintainer's rule): resets and radio groups followed, rules written by scripts kept (util/written-rules.js), Firefox number fields
  // 19546 -> 19615 (2026-12-25, measured 19,609, +63, a fix, by the maintainer's rule): var() shorthands that the CSSOM leaves out told apart, or read from the live elements
  // 19615 -> 19630 (2026-12-25, measured 19,623, +9, a fix, by the maintainer's rule): the Android listbox thumb over the selected option, :in-range / :out-of-range of a Firefox number field
  // 19630 -> 19645 (2026-12-25, measured 19,637, +14, a fix, by the maintainer's rule): the source texture of a native canvas that grows from height 0, the place of the live layer on Firefox
  // 19645 -> 19700 (2026-12-25, measured 19,697, +60, a fix, by the maintainer's rule): viewport units in custom properties, inline styles and SVG attributes, vh on phones, the redraw after a window resize
  // 19700 -> 19710 (2026-12-25, measured 19,704, +7, a fix, by the maintainer's rule): one frame of a paused effect host whose source changed size, the new name of anchors-visible
  // 19710 -> 19725 (2026-12-26, measured 19,716, +12, a fix, by the maintainer's rule): attributes of the canvas itself, the canvas that grows while its host is paused
  // 19725 -> 20000 (2026-12-26, measured 19,995, +279, a fix, by the maintainer's rule): the text of a Safari picture on the page's baselines (webkit-baseline.js, engines bundle)
  // 20000 -> 20400 (2026-12-26, measured 20,392, +397, a fix, by the maintainer's rule): the boxes and icons of a Safari picture on the page's device px (webkit-boxes.js, webkit-grid.js, engines bundle)
  // -> 20450 (2026-12-27, measured 20,407): the kinds of box webkit-boxes.js drew wrong in 1.1.21
  // -> 20475 (2026-12-31, measured 20,458): the dots of a password field, for its caret
  // -> 20510 (2027-01-01, measured 20,502): the picture of an <img> that gets a new address (image-source.js)
  // -> 20535 (2027-01-01, measured 20,527): the picture copied from an <img> whose address can no longer be read (inline-resources.js)
  // -> 20552 (2027-01-01, measured 20,545): a canvas that goes writes in no stylesheet of the document (layer-style.js, selector-bridge.js)
  // -> 20690 (2027-01-01, measured 20,685, a fix, by the maintainer's rule): an element moved twice is cleared where the picture shows it (damage-rect.js), a pump that waits for a frame (pump.js)
  if (total > 20690) problems.push(`G-size: core is ${total} code lines (> 20690)`);
  console.log(`checked ${files.length} files, ${total} code lines (comments and blanks not counted)`);

  // G-plugins: every folder of plugins/ (the template included, the shared test kit excluded) satisfies the folder contract of plugins/README.md
  // (plugins/_lib/, runtime code shared by plugins, is held to the same import rules)
  const { LIB_DIR, checkPluginFolder, checkSharedLib } = await import(pathToFileURL(join(root, 'plugins/_shared/contract.mjs')).href);
  const folders = readdirSync(join(root, 'plugins')).filter((n) => n !== '_shared' && n !== LIB_DIR && !n.startsWith('.') && statSync(join(root, 'plugins', n)).isDirectory());
  for (const n of folders) problems.push(...(await checkPluginFolder(join(root, 'plugins', n))).map((/** @type {string} */ m) => `G-plugins: ${m}`));
  problems.push(...checkSharedLib(join(root, 'plugins', LIB_DIR)).map((/** @type {string} */ m) => `G-plugins: ${m}`));
  const pluginsReadme = readFileSync(join(root, 'plugins/README.md'), 'utf8');
  for (const n of folders.filter((x) => !x.startsWith('_'))) if (!pluginsReadme.includes(`| [\`${n}\`](${n}/) |`)) problems.push(`G-plugins: plugins/README.md has no row for ${n}`);
  console.log(`checked ${folders.length} plugin folders`);
}

// G-doc-sync: the generated block of the matrix is exactly what scripts/gen-support-matrix.mjs renders from src/contracts/features.js,
// and src/contracts/feature-status.js (the runtime's id -> status lookup) is exactly what the same generator renders
const { MATRIX_PATH, STATUS_PATH, renderMatrix, renderStatusModule } = await import(pathToFileURL(join(root, 'scripts/gen-support-matrix.mjs')).href);
const matrix = readFileSync(MATRIX_PATH, 'utf8');
if (renderMatrix(matrix) !== matrix) problems.push('G-doc-sync: docs/SUPPORT-MATRIX.md differs from the table of src/contracts/features.js (run npm run docs:sync)');
let statusModule = '';
try { statusModule = readFileSync(STATUS_PATH, 'utf8'); } catch { /* missing: reported below */ }
if (renderStatusModule() !== statusModule) problems.push('G-doc-sync: src/contracts/feature-status.js differs from the table of src/contracts/features.js (run npm run docs:sync)');

// G-stability: docs/STABILITY.md names every public surface with a status, and the type declarations and the other documents agree with it
// (scripts/check-stability.mjs). Control: the same inputs with the frame cap's row called stable must fail.
const { readStabilityInputs, stabilityProblems } = await import(pathToFileURL(join(root, 'scripts/check-stability.mjs')).href);
const stabilityInputs = await readStabilityInputs(root);
problems.push(...stabilityProblems(stabilityInputs));
const stabilityControl = { ...stabilityInputs, stability: stabilityInputs.stability.replace(/^(\| extension \| `framecap`[^\n]*?)\| experimental \|/m, '$1| stable |') };
if (stabilityControl.stability === stabilityInputs.stability || !stabilityProblems(stabilityControl).length) problems.push('G-stability: the check failed its own control (the frame cap called stable passed)');

const known = allowSize ? problems.filter((p) => p.startsWith('G-size')) : [];
const blocking = problems.filter((p) => !known.includes(p));
if (known.length) console.warn('KNOWN RED (G-size):\n' + known.join('\n'));
if (blocking.length) { console.error(blocking.join('\n')); process.exit(1); }
console.log('repo gates: OK');
