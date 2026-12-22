import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ancestorTokens } from '../../../src/schedule/observers/mutation-observer.js';

const tokens = (sel) => { const out = new Set(); ancestorTokens(sel, out); return [...out].sort(); };

test('a token in the subject compound only styles that element: not an ancestor token (WPT onpaint: `.color-change` restyles the canvas\'s ancestor alone)', () => {
  assert.deepEqual(tokens('.color-change'), []);
  assert.deepEqual(tokens('div, canvas'), []);
  assert.deepEqual(tokens(':root.dark'), []);
  assert.deepEqual(tokens('#d.x[data-y]'), []);
});

test('every class, id and attribute name before the last combinator is an ancestor token, whatever the combinator and white space', () => {
  assert.deepEqual(tokens('.wrap.on #d'), ['.on', '.wrap']);
  assert.deepEqual(tokens('html[data-theme="dark"] #d'), ['[data-theme']);
  assert.deepEqual(tokens('.x  >  .y'), ['.x']);
  assert.deepEqual(tokens('#a + .b ~ .c'), ['#a', '.b']);
  assert.deepEqual(tokens('section > .c, .d ~ .e'), ['.d'], 'each selector of a list on its own');
  assert.deepEqual(tokens('[DATA-Mode] .k'), ['[data-mode'], 'attribute names are case-insensitive');
});

test('tokens inside parentheses of the subject compound count (:is, :not, :has can test ancestors or relatives); escapes are undone; strings are skipped', () => {
  assert.deepEqual(tokens('#d:is(.a .b)'), ['.a', '.b']);
  assert.deepEqual(tokens('a:not(.q)'), ['.q']);
  assert.deepEqual(tokens('.p:has(> .b)'), ['.b']);
  assert.deepEqual(tokens('.md\\:flex .z'), ['.md:flex']);
  assert.deepEqual(tokens('[title="a .b, c"] .t'), ['.b', '[title'], 'a string never splits the list (its text may add a token: more, never fewer)');
});

/** @param {string} sel @returns {Record<string, string[]>} the attribute tests of the ancestor parts, by attribute name */
const testsOf = (sel) => { const tests = new Map(); ancestorTokens(sel, new Set(), tests); return Object.fromEntries([...tests].map(([k, v]) => [k, [...v].sort()])); };

test('the attribute tests of the ancestor parts are kept as written, by attribute name; those of the subject compound are not', () => {
  assert.deepEqual(testsOf('loom-stage[data-renderer=webgpu][data-draws~=thumbs] :where(input[type=range])'), {
    'data-renderer': ['[data-renderer=webgpu]'], 'data-draws': ['[data-draws~=thumbs]'], type: ['[type=range]'],
  }, 'the parentheses of the last compound count (they may test relatives)');
  assert.deepEqual(testsOf(':where(loom-stage:not([skin], [page])):not([data-renderer="webgpu" i]) .x'), {
    skin: ['[skin]'], page: ['[page]'], 'data-renderer': ['[data-renderer="webgpu" i]'],
  });
  assert.deepEqual(testsOf('[title="a ] b"] .t, .u[data-x]'), { title: ['[title="a ] b"]'] }, 'a bracket inside a quoted value does not end the test');
  assert.deepEqual(testsOf('[DATA-Mode=Dark] .k'), { 'data-mode': ['[DATA-Mode=Dark]'] }, 'the name is the key in lower case, the test stays as written');
});
