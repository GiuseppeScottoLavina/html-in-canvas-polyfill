/**
 * Caret painted on the retained surface after the tile, so a blink never builds a tile (docs/ARCHITECTURE.md ADR-D.2).
 * Module: snapshot-store (src/snapshot/store/*).
 */

import { makeCanvas } from './surfaces.js';

/** @typedef {import('../../contracts/types.js').Rect} Rect */
/** @typedef {HTMLCanvasElement|OffscreenCanvas} Surface */
/** @typedef {CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D} Ctx2D */

/**
 * @typedef {Object} CaretPatch
 * @property {(surface: HTMLCanvasElement|OffscreenCanvas, rectPx: Rect, color: string) => void} show  save the pixels under the caret rect, fillRect the caret
 * @property {(surface: HTMLCanvasElement|OffscreenCanvas) => void} hide  put the saved pixels back (no-op when hidden)
 * @property {(landedRectPx: Rect) => void} tileLanded  a tile (or a composed scrollport) covered the caret rect: forget the saved pixels (it is caret-free) so the next show() re-saves; and those kept for the next show(), when anything was drawn over a part of them
 * @property {(rectPx: Rect) => 'none'|'inside'|'partly'} meets  where the shown caret lies against `rectPx`: outside it (or hidden), inside it, or across its edge
 * @property {() => boolean} visible
 * @property {(rectPx: Rect) => boolean} holds  the pixels under `rectPx` are kept: show() does not read the surface
 * @property {(img: CanvasImageSource, imgPx: Rect, rectPx?: Rect) => void} keep  the tile just drawn at `imgPx` (after its tileLanded) holds the pixels under the caret `rectPx`: taken from it now, show() need not read them from the surface
 */

/** @param {Surface} surface @returns {Ctx2D|null} */
const context = (surface) => {
  const ctx = surface.getContext('2d');
  return ctx && !ctx.isContextLost?.() ? ctx : null;
};

/**
 * One patch per drawable. Painting counts as a write: the store forks a pinned surface first (rare: a pinned ElementImage while a text control blinks).
 * In Safari the surface read into the scratch canvas and then painted (the caret) is copied whole, and the next upload to the GPU waits for it: 30 ms per key and per blink on an
 * iPad Pro, 2 ms without. So the pixels come from the decoded tile where there is one (keep), and stay good until something else is drawn there.
 * The pixels under the caret are saved with a GPU-side drawImage into a tiny scratch canvas, never getImageData (a readback stalls the GPU pipeline); the whole blink costs O(caret rect).
 * @returns {CaretPatch}
 */
export function createCaretPatch() {
  /** @type {{x: number, y: number, width: number, height: number, padX: number, padY: number}|null} the caret's rect, and where the pad holds its pixels */
  let saved = null;
  /** @type {Surface|null} */
  let pad = null;

  /** @type {{x: number, y: number, width: number, height: number}|null} the part of the caret-free surface the pad holds, from its corner */
  let kept = null;

  /** @param {{width: number, height: number}} surface @param {Rect} rectPx */
  const rounded = (surface, rectPx) => {
    const x = Math.max(0, Math.floor(rectPx.x)), y = Math.max(0, Math.floor(rectPx.y));
    return { x, y, width: Math.min(surface.width, Math.ceil(rectPx.x + rectPx.width)) - x, height: Math.min(surface.height, Math.ceil(rectPx.y + rectPx.height)) - y };
  };

  /** @param {number} w @param {number} h @returns {Surface} */
  const padOf = (w, h) => {
    if (!pad || pad.width < w || pad.height < h) pad = makeCanvas(Math.max(w, pad?.width ?? 0), Math.max(h, pad?.height ?? 0));
    return pad;
  };

  /** Whether something drawn at `r` leaves the kept pixels as they are. @param {Rect} r */
  const missesKept = (r) => !!kept && (r.x >= kept.x + kept.width || r.y >= kept.y + kept.height || r.x + r.width <= kept.x || r.y + r.height <= kept.y);

  /** @param {Rect} r @returns {boolean} */
  const inside = (r) => {
    const s = saved;
    return !!s && r.x <= s.x && r.y <= s.y && r.x + r.width >= s.x + s.width && r.y + r.height >= s.y + s.height;
  };

  /** @param {Rect} r @returns {boolean} */
  const holds = (r) => !!kept && r.x >= kept.x && r.y >= kept.y && r.x + r.width <= kept.x + kept.width && r.y + r.height <= kept.y + kept.height;

  /** @param {Surface} surface */
  const hide = (surface) => {
    if (!saved || !pad) return;
    const s = saved;
    saved = null;
    const ctx = context(surface);
    if (!ctx) return;
    ctx.save();
    try {
      ctx.beginPath();
      ctx.rect(s.x, s.y, s.width, s.height);
      ctx.clip();
      ctx.globalCompositeOperation = 'copy';
      ctx.drawImage(pad, s.padX, s.padY, s.width, s.height, s.x, s.y, s.width, s.height);
    } finally {
      ctx.restore();
    }
  };

  return {
    show(surface, rectPx, color) {
      hide(surface);
      const { x, y, width, height } = rounded(surface, rectPx);
      const ctx = context(surface);
      if (!ctx || width <= 0 || height <= 0) return;
      if (!kept || !holds({ x, y, width, height })) {
        const p = padOf(width, height);
        const pctx = /** @type {Ctx2D} */ (p.getContext('2d'));
        pctx.clearRect(0, 0, width, height);
        pctx.drawImage(surface, x, y, width, height, 0, 0, width, height);
        kept = { x, y, width, height };
      }
      saved = { x, y, width, height, padX: x - kept.x, padY: y - kept.y };
      ctx.fillStyle = color;
      ctx.fillRect(x, y, width, height);
    },
    hide,
    tileLanded(landedRectPx) {
      if (inside(landedRectPx)) saved = null;
      if (!missesKept(landedRectPx)) kept = null;
    },
    meets(rectPx) {
      const s = saved, r = rectPx;
      if (!s || s.x >= r.x + r.width || s.y >= r.y + r.height || s.x + s.width <= r.x || s.y + s.height <= r.y) return 'none';
      return inside(r) ? 'inside' : 'partly';
    },
    visible: () => saved !== null,
    holds: (rectPx) => holds(rounded({ width: Infinity, height: Infinity }, rectPx)),
    keep(img, imgPx, rectPx) {
      if (saved || !rectPx) return;
      const at = rounded({ width: Infinity, height: Infinity }, rectPx);
      if (holds(at)) return;
      if (at.width <= 0 || at.height <= 0 || at.x < imgPx.x || at.y < imgPx.y || at.x + at.width > imgPx.x + imgPx.width || at.y + at.height > imgPx.y + imgPx.height) return;
      // the whole line of the tile: the caret moves along it with each key, before the tile of that key comes
      const r = { x: imgPx.x, y: at.y, width: imgPx.width, height: at.height };
      const pctx = /** @type {Ctx2D} */ (padOf(r.width, r.height).getContext('2d'));
      pctx.clearRect(0, 0, r.width, r.height);
      pctx.drawImage(img, 0, imgPx.y - r.y, imgPx.width, imgPx.height);
      kept = r;
    },
  };
}
