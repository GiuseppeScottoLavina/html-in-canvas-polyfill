#!/usr/bin/env node
// Builds the comparison subject `three-html-render@0.2.1` (npm, by repalash; the library the unscoped `html-in-canvas-polyfill` 1.0.1 wraps,
// which still installs 0.1.x) as one classic script for the WPT run in docs/COMPARISON.md:
//   node test/bench/compare/three-html-render/build.mjs       installs the pinned package into .scratch/three-html-render/pkg (npm, --ignore-scripts)
//                                                             and writes .scratch/three-html-render/three-html-render.iife.js
//   node test/bench/compare/three-html-render/wpt.mjs [reps]  runs the official WPT subset (config B) against that file
// The file is the package's own classic build (dist/polyfill.js, which installs itself) byte for byte, wrapped so it installs once <html> exists
// (the WPT runner injects scripts before it), as for html-in-canvas-polyfill (../competitor/build.mjs). No adapter: 0.2 implements content="drawable".
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../../..');
const OUT = resolve(ROOT, '.scratch/three-html-render');
const PKG = resolve(OUT, 'pkg');
export const VERSION = '0.2.1';
export const FILE = resolve(OUT, 'three-html-render.iife.js');

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(PKG, { recursive: true });
  const polyfill = resolve(PKG, 'node_modules/three-html-render/dist/polyfill.js');
  const installed = (() => { try { return JSON.parse(readFileSync(resolve(PKG, 'node_modules/three-html-render/package.json'), 'utf8')).version; } catch { return null; } })();
  if (installed !== VERSION || !existsSync(polyfill)) {
    writeFileSync(resolve(PKG, 'package.json'), JSON.stringify({ name: 'cmp', private: true }) + '\n');
    execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', `three-html-render@${VERSION}`], { cwd: PKG, stdio: 'inherit' });
  }
  const prefix = '// Harness wrapper (ours): the WPT runner injects scripts at document start, before <html> exists. Defer the package to the moment\n'
    + '// <html> is inserted (before any page script runs).\n'
    + '(function () { function __run() {\n';
  const suffix = '\n} if (document.documentElement) __run(); else new MutationObserver(function (m, o) { if (document.documentElement) { o.disconnect(); __run(); } }).observe(document, { childList: true }); })();\n';
  writeFileSync(FILE, prefix + readFileSync(polyfill, 'utf8') + suffix);
  console.log(`wrote ${FILE} (three-html-render@${VERSION})`);
}
