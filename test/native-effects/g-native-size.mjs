#!/usr/bin/env node
// G-native-size: the texture of the source over the browser's own HTML-in-Canvas implementation, on a canvas that grows from height 0 (test/gates/fixtures/native-grow).
// getElementImageDefaultSize divides the bitmap of now by the box the browser last painted it in, which `object-fit` makes a function of the bitmap of then: the first
// frame of such a canvas asked for a texture of 758 x 20619 (over the largest one of the device: a GPU validation error, and nothing drawn) with `contain`, of
// 6 x 144 with `cover` (found by DomLoom on a Pixel, 2026-12-25). Seen where the bitmap has fewer px than the display (a phone of DPR 2.625 or 3 and the maxDpr of the
// host; DPR 3 here); with as many, the browser answered right. Every texture must have the size the browser itself gives at rest with
// `fill`: the host stretches the source over the whole bitmap, whatever part of the bitmap `object-fit` then shows (with `none` the browser answers for a bitmap px per css px).
// Control: a provider that takes the browser's answer (the effects bundle with that one edit) must be seen.
//   npm run build && node test/native-effects/g-native-size.mjs --chrome=<Chrome 157+ or canary> [--no-control]
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as H from '../harness/index.mjs';

const chrome = process.argv.find((a) => a.startsWith('--chrome='))?.slice(9) ?? 'canary';
const control = !process.argv.includes('--no-control');
const EFFECTS = 'dist/hic-live-effects.iife.js';
const FITS = ['fill', 'contain', 'cover', 'none', 'scale-down'];

/** The effects bundle with the texture size of the browser's answer. @returns {string} its file */
function sabotaged() {
  const text = readFileSync(resolve(H.PROJECT_ROOT, EFFECTS), 'utf8');
  const edit = ['const vp = g && viewport?.();', 'const vp = null;'];
  if (text.split(edit[0]).length !== 2) throw new Error(`G-native-size control: "${edit[0]}" is not once in ${EFFECTS}`);
  const file = resolve(H.SCRATCH_DIR, `native-size-control-${process.pid}.js`);
  mkdirSync(H.SCRATCH_DIR, { recursive: true });
  writeFileSync(file, text.replace(edit[0], edit[1]));
  return file;
}

/** @param {number} dpr @param {Record<string, string>} [files] @returns {Promise<any[]>} */
async function run(dpr, files) {
  const srv = await H.startServer(files ? { files } : {});
  const browser = await H.launchChrome({ name: `native-size-${dpr}${files ? '-control' : ''}`, chrome, nativeDrawElement: true, windowSize: [800, 600], dpr, extraArgs: ['--headless=new', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
  try {
    const rows = [];
    for (const fit of FITS) {
      const page = await browser.newPage({ reuseFirst: false });
      await page.navigate(`${srv.url}/test/gates/fixtures/native-grow/index.html`);
      rows.push({ fit, ...(await page.evaluate(`__grow(${JSON.stringify(fit)}).catch((e) => ({ failed: String(e) }))`)) });
      await page.close();
    }
    return rows;
  } finally { await browser.close().catch(() => {}); await srv.close().catch(() => {}); }
}

/** @param {any} r @param {number[]} want the size of the texture @returns {string[]} */
function defects(r, want) {
  if (r.failed) return [r.failed];
  const bad = [];
  if (r.mode !== 'native') bad.push(`mode ${r.mode}`);
  if (!r.sizes.length || !r.sizes.every((/** @type {number[]} */ s) => s[0] === want[0] && s[1] === want[1])) bad.push(`textures ${r.sizes.map((/** @type {number[]} */ s) => s.join(' x ')).join(', ') || 'none'} (${want.join(' x ')} expected)`);
  if (r.errors.length || r.reported.length) bad.push(`errors ${[...r.errors, ...r.reported].join(' | ').slice(0, 300)}`);
  // the last partial row or column of the texture is transparent, hence not 1
  if (!(r.shots.at(-1)?.covered > 0.98)) bad.push(`the picture covers ${r.shots.at(-1)?.covered ?? 'nothing'} of the texture`);
  return bad;
}

const problems = [];
const file = control ? sabotaged() : '';
const [one, three, off] = await Promise.all([run(1), run(3), control ? run(3, { [`/${EFFECTS}`]: file }) : []]).finally(() => { if (file) rmSync(file, { force: true }); });
for (const rows of [one, three]) for (const r of rows) {
  const bad = defects(r, rows[0].rest ?? []);
  console.log(`${bad.length ? 'FAIL' : 'ok  '} dpr ${r.dpr}, object-fit ${r.fit}: textures ${r.sizes?.map((/** @type {number[]} */ s) => s.join(' x ')).join(', ')}, ${r.uploads} uploads${bad.length ? ' :: ' + bad.join(' | ') : ''}`);
  problems.push(...bad.map((b) => `dpr ${r.dpr}, ${r.fit}: ${b}`));
}
if (control) {
  for (const fit of ['contain', 'cover']) {
    const r = /** @type {any} */ (off.find((x) => x.fit === fit));
    const bad = defects(r, three[0].rest ?? []);
    const seen = r.sizes?.length > 0 && bad.length > 0;
    console.log(`${seen ? 'ok  ' : 'FAIL'} CONTROL the browser's answer as the size, object-fit ${fit}: ${bad.join(' | ').slice(0, 220)}`);
    if (!seen) problems.push(`CONTROL ${fit}: the size of the browser's answer was not seen`);
  }
}
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log('G-native-size: OK');
