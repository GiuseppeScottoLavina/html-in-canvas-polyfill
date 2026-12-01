import { test } from 'node:test';
import assert from 'node:assert/strict';
import { objectRect, positionOffset } from '../../../src/live/object-rect.js';

// The WPT css-object-fit-* cases (bitmap 300x300 or 400x400): the rectangle that puts the drawn child where each reference has it.
test('objectRect: the WPT css-object-fit cases', () => {
  // contain, a 300x400 box: 50 px bands above and below
  assert.deepEqual(objectRect('contain', '50% 50%', 300, 300, 300, 400), { x: 0, y: 50, width: 300, height: 300 });
  // cover, a 300x400 box: scaled to 400x400, centred, 50 px cut on each side; a child drawn at bitmap (45, 45) lands at css (10, 60), as in its reference
  const cover = objectRect('cover', '50% 50%', 300, 300, 300, 400);
  assert.deepEqual(cover, { x: -50, y: 0, width: 400, height: 400 });
  assert.deepEqual([cover.x + 45 * (cover.width / 300), cover.y + 45 * (cover.height / 300)], [10, 60]);
  // none, a 400x300 box, a 400x400 bitmap: 50 px cut at the top and the bottom
  assert.deepEqual(objectRect('none', '50% 50%', 400, 400, 400, 300), { x: 0, y: -50, width: 400, height: 400 });
  // fill: the whole box, whatever the bitmap
  assert.deepEqual(objectRect('fill', '50% 50%', 300, 300, 300, 400), { x: 0, y: 0, width: 300, height: 400 });
});

test('objectRect: scale-down is contain when that shrinks, none when it would grow', () => {
  assert.deepEqual(objectRect('scale-down', '50% 50%', 600, 600, 300, 400), objectRect('contain', '50% 50%', 600, 600, 300, 400));
  assert.deepEqual(objectRect('scale-down', '50% 50%', 100, 100, 300, 400), { x: 100, y: 150, width: 100, height: 100 });
});

test('objectRect: object-position percentages, lengths and calc()', () => {
  assert.deepEqual(objectRect('contain', '0% 0%', 300, 300, 300, 400), { x: 0, y: 0, width: 300, height: 300 });
  assert.deepEqual(objectRect('contain', '100% 100%', 300, 300, 300, 400), { x: 0, y: 100, width: 300, height: 300 });
  assert.deepEqual(objectRect('contain', '10px 20px', 300, 300, 300, 400), { x: 10, y: 20, width: 300, height: 300 });
  // `right 10px bottom 5px` computes to calc(100% - 10px) calc(100% - 5px)
  assert.deepEqual(objectRect('none', 'calc(100% - 10px) calc(100% - 5px)', 100, 100, 300, 400), { x: 190, y: 295, width: 100, height: 100 });
  // object-position applies to fill as well: lengths still move the bitmap
  assert.deepEqual(objectRect('fill', '10px 0px', 300, 300, 300, 400), { x: 10, y: 0, width: 300, height: 400 });
});

test('objectRect: no bitmap or no box is the whole box', () => {
  assert.deepEqual(objectRect('contain', '50% 50%', 0, 300, 300, 400), { x: 0, y: 0, width: 300, height: 400 });
  assert.deepEqual(objectRect('cover', '50% 50%', 300, 300, 0, 0), { x: 0, y: 0, width: 0, height: 0 });
});

test('positionOffset: one component', () => {
  assert.equal(positionOffset('25%', 200), 50);
  assert.equal(positionOffset('-5px', 200), -5);
  assert.equal(positionOffset('calc(50% + 4px)', 100), 54);
  assert.equal(positionOffset('calc(-10px + 100%)', 100), 90);
  assert.equal(positionOffset('bogus', 100), 50);
  assert.equal(positionOffset(undefined, 100), 50);
});
