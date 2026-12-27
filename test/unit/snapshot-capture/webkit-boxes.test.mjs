// The pure parts of src/snapshot/capture/webkit-boxes.js and webkit-grid.js: the two grids, the lengths of the layer, the rarely used properties a page declares.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gridOf, scaled } from '../../../src/snapshot/capture/webkit-boxes.js';
import { cssFacts, plain, rareProperties, round } from '../../../src/snapshot/capture/webkit-grid.js';

test('round: halves go up, below zero too, as WebKit rounds an edge', () => {
  assert.equal(round(10.25, 2), 10.5);
  assert.equal(round(10.24, 2), 10);
  assert.equal(round(10.5, 1), 11);
  assert.equal(round(-0.5, 1), 0);
  assert.equal(round(-0.25, 2), 0);
  assert.equal(round(10.5, 3), 32 / 3);
});

test('gridOf: the px of the page, or of the picture where it has fewer; whole ones', () => {
  // [DPR, px of the picture per css px, grid]
  for (const [dpr, raster, grid] of [[2, 2, 2], [2, 3, 2], [2, 1, 1], [3, 2, 2], [3, 3, 3], [2, 1.5, 1], [3, 2.6, 2], [2, 0.5, 1], [2, 1.9999, 2]]) assert.equal(gridOf(dpr, raster), grid, `${raster} at DPR ${dpr}`);
});

test('scaled: every px length times the DPR, nothing else', () => {
  assert.equal(scaled('0.5px 1px 1.5px', 2), '1px 2px 3px');
  assert.equal(scaled('0.333333px', 3), '1px');
  assert.equal(scaled('rgba(0, 0, 0, 0.2) 0px -4px 6.5px 1px', 2), 'rgba(0, 0, 0, 0.2) 0px -8px 13px 2px');
  assert.equal(scaled('linear-gradient(90deg, rgb(1, 2, 3) 10%, rgb(4, 5, 6) 20px)', 3), 'linear-gradient(90deg, rgb(1, 2, 3) 10%, rgb(4, 5, 6) 60px)');
  assert.equal(scaled('calc(50% - 1e-1px)', 2), 'calc(50% - 0.2px)');
  assert.equal(scaled('50% auto', 2), '50% auto');
});

test('rareProperties: declared by the page, whatever the prefix or the longhand; not a custom property or a value of the same name', () => {
  const used = rareProperties('a{-webkit-backdrop-filter:blur(2px);mask-image:none;column-count:2;corner-top-left-shape:notch} b{--scale:2;transition:translate 1s;background-color:red}');
  assert.deepEqual([...used].sort(), ['backdrop-filter', 'columns', 'corner-shape', 'mask']);
  assert.ok(rareProperties('p{color:red;translate :1px}').has('translate'));
  assert.ok(rareProperties('p{border-image:none}').has('border-image'));
  assert.ok(rareProperties('p{border-image-source:none}').has('border-image'));
});

test('cssFacts: of the sheet, and of the inline styles of one picture only', () => {
  const css = 'a{zoom:2;z-index: -1}b{border-color:inherit}';
  const facts = cssFacts(css, 'translate:1px;color:red');
  assert.deepEqual([...facts.used].sort(), ['translate', 'zoom']);
  assert.deepEqual([facts.negative, facts.inherits], [true, true]);
  assert.deepEqual([...cssFacts(css, '').used], ['zoom']);
  assert.deepEqual(cssFacts('a{z-index:1;border:1px solid}', ''), { used: new Set(), negative: false, inherits: false });
});

test('plain: a transform that moves nothing counts for none', () => {
  const cs = (/** @type {object} */ o) => /** @type {any} */ ({ transform: 'none', translate: 'none', rotate: 'none', scale: 'none', zoom: '1', ...o });
  const used = new Set(['translate', 'zoom']);
  assert.ok(plain(cs({}), used));
  assert.ok(plain(cs({ transform: 'matrix(1, 0, 0, 1, 0, 0)' }), used));
  assert.ok(!plain(cs({ transform: 'matrix(1, 0, 0, 1, 0, 0.3)' }), used));
  assert.ok(!plain(cs({ translate: '1px' }), used));
  assert.ok(!plain(cs({ zoom: '1.5' }), used));
  assert.ok(plain(cs({ rotate: '1deg' }), used), 'not declared by the page: not read');
});
