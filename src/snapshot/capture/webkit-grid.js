/**
 * The two grids WebKit paints on: device px in the page, whole css px in the document of an SVG image (webkit-baseline.js, webkit-boxes.js).
 * Module: snapshot-capture (src/snapshot/capture/*), engines bundle.
 */

/** PURE. @param {number} v css px @param {number} grid px of the grid per css px @returns {number} */
export const round = (v, grid) => Math.floor(v * grid + 0.5) / grid;

/** PURE. A place measured from client rects, on the engine's grid (LayoutUnits of 1/64 px, truncated; the rects are floats). @param {number} v @returns {number} */
export const onLayoutGrid = (v) => Math.floor(v * 64 + 0.03) / 64;

const RARE = /(?:^|[^\w-])(translate|rotate|scale|zoom|offset(?:-path)?|order|empty-cells|column(?:s|-count|-width)|corner-[a-z-]*shape|-webkit-box-reflect|transform-style|background-blend-mode|mix-blend-mode|isolation|clip-path|(?:-webkit-)?mask(?:-image)?|(?:-webkit-)?backdrop-filter|perspective|will-change|contain|content-visibility|border-image(?:-source)?|(?:-webkit-)?background-clip|background)\s*:/gi;
/** @type {{css: string, facts: CssFacts}|null} */
let last = null;
/** @typedef {{used: Set<string>, negative: boolean, inherits: boolean}} CssFacts  `used`: rareProperties; may a z-index be below 0? does a background or a border inherit? */

const rare = (/** @type {string} */ css) => [...css.matchAll(RARE)].map((m) => m[1].toLowerCase().replace(/^-webkit-|-source$/g, '').replace('mask-image', 'mask').replace(/^column-.*/, 'columns').replace(/^corner-.*/, 'corner-shape').replace('offset-path', 'offset'));

/**
 * Which of the properties that few pages use does this one declare? (Reading a computed value costs about 0.5 us, and a page has hundreds of elements.)
 * @param {string} css @returns {Set<string>} names without a vendor prefix; `mask`, `columns`, `corner-shape`, `offset` for their longhands, too
 */
export const rareProperties = (css) => new Set(rare(css));

/** What the sheet and the inline styles of a clone declare; the sheet, the same from a picture to the next, is read once. @param {string} css @param {string} inline @returns {CssFacts} */
export function cssFacts(css, inline) {
  if (last?.css !== css) last = { css, facts: { used: rareProperties(css), negative: /z-index:\s*(-|var|calc|min|max|clamp)/i.test(css), inherits: /(background|border)[a-z-]*:\s*inherit/i.test(css) } };
  const { facts } = last;
  const more = inline && rare(inline).filter((p) => !facts.used.has(p));
  return more && more.length ? { ...facts, used: new Set([...facts.used, ...more]) } : facts;
}

/** @param {CSSStyleDeclaration} cs @param {Set<string>} used  rareProperties of the page @returns {boolean} is it painted where the layout puts it? */
export function plain(cs, used) {
  return (cs.transform === 'none' || cs.transform === 'matrix(1, 0, 0, 1, 0, 0)') && !(used.has('translate') && (cs.translate || 'none') !== 'none') && !(used.has('rotate') && (cs.rotate || 'none') !== 'none')
    && !(used.has('scale') && (cs.scale || 'none') !== 'none') && !(used.has('zoom') && (Number.parseFloat(cs.zoom) || 1) !== 1)
    && !(used.has('offset') && (cs.offsetPath || 'none') !== 'none');
}
