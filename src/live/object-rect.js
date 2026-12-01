/**
 * The rectangle in which a canvas shows its bitmap inside its content box (CSS object-fit and object-position, the bitmap's own size as the natural size).
 * Drawing maps through it, as Chrome does: the default size of a drawn element scales by the bitmap pixels per css px of this rectangle, and the canvas
 * transform is offset by its origin for hit testing (WPT css-object-fit-* and hit-test/elementsFromPoint-object-fit-*). The drawable children still lay out
 * in the whole content box. PURE: no DOM, so node:test runs it.
 * Module: live (src/live/*).
 */

/**
 * @typedef {Object} ObjectRect  css px, relative to the content box origin
 * @property {number} x @property {number} y @property {number} width @property {number} height
 */

/** @param {string} text a computed object-position, e.g. `50% 50%`, `10px 0px`, `calc(100% - 10px) 5px` @returns {string[]} its two components */
function components(text) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of text.trim()) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (/\s/.test(ch) && depth === 0) { if (cur) out.push(cur); cur = ''; } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * The offset of one computed object-position component, for the free space `free` (box minus object size; negative when the object overflows).
 * A length-percentage: `<n>%`, `<n>px`, or a calc() sum of such terms (how a computed `right 10px` serialises). Anything else centres.
 * @param {string|undefined} text @param {number} free @returns {number}
 */
export function positionOffset(text, free) {
  const t = (text ?? '').trim();
  let m = /^(-?\d*\.?\d+(?:e[+-]?\d+)?)(%|px)$/i.exec(t);
  if (m) return m[2] === '%' ? (free * Number(m[1])) / 100 : Number(m[1]);
  if (/^calc\(/i.test(t)) {
    let pct = 0;
    let len = 0;
    let terms = 0;
    for (m of t.slice(5, -1).matchAll(/([+-])?\s*(\d*\.?\d+(?:e[+-]?\d+)?)(%|px)/gi)) {
      const v = (m[1] === '-' ? -1 : 1) * Number(m[2]);
      if (m[3] === '%') pct += v; else len += v;
      terms++;
    }
    if (terms) return (free * pct) / 100 + len;
  }
  return free / 2;
}

/**
 * @param {string} fit  computed object-fit: fill | contain | cover | none | scale-down
 * @param {string} position  computed object-position
 * @param {number} naturalWidth @param {number} naturalHeight  the bitmap size (canvas.width, canvas.height), which is a canvas's natural size in css px
 * @param {number} boxWidth @param {number} boxHeight  the content box, css px
 * @returns {ObjectRect}
 */
export function objectRect(fit, position, naturalWidth, naturalHeight, boxWidth, boxHeight) {
  if (!(naturalWidth > 0 && naturalHeight > 0 && boxWidth > 0 && boxHeight > 0)) return { x: 0, y: 0, width: boxWidth, height: boxHeight };
  let width = boxWidth;
  let height = boxHeight;
  if (fit !== 'fill' && fit) {
    const contain = Math.min(boxWidth / naturalWidth, boxHeight / naturalHeight);
    const s = fit === 'contain' ? contain : fit === 'cover' ? Math.max(boxWidth / naturalWidth, boxHeight / naturalHeight) : fit === 'none' ? 1 : fit === 'scale-down' ? Math.min(1, contain) : NaN;
    if (Number.isFinite(s)) { width = naturalWidth * s; height = naturalHeight * s; }
  }
  const [px, py] = components(position || '50% 50%');
  return { x: positionOffset(px, boxWidth - width), y: positionOffset(py ?? px, boxHeight - height), width, height };
}
