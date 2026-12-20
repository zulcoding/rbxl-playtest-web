#!/usr/bin/env node
/**
 * Bukti browser slice45 TextDirection (Dot PR113 R1 P2):
 * span RichText dalam satu paragraf inline, bidi browser yang
 * mengurutkan run — bukan flex item terpisah yang dibalik rtl.
 * Build entry DomHud via vite, jalankan Chromium headless
 * dump-dom, assert urutan visual span dari rect nyata:
 * - Latin <b>AA</b><i>BB</i> di paragraf RTL tetap AA kiri BB.
 * - Campuran Ibrani+Latin basis RTL: run Ibrani kanan, BB kiri.
 * - Auto Ibrani-dulu sama (basis dari karakter kuat pertama).
 * - RTL + TextXAlignment Right: paragraf menempel tepi kanan.
 * Pakai: npm run proof:textdirection
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { findChromium } from './mcp/roplayMcp.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const chromium = findChromium();
if (!chromium) {
  console.error('Chromium tidak ditemukan (ROPLAY_MCP_CHROMIUM)');
  process.exit(2);
}

const outDir = await mkdtemp(join(tmpdir(), 'roplay-textdirection-'));
try {
  await build({
    configFile: false,
    root,
    logLevel: 'warn',
    build: {
      outDir,
      emptyOutDir: true,
      lib: {
        entry: resolve(
          root, 'tools/fixtures/textdirection-proof-entry.ts'),
        formats: ['iife'],
        name: 'TextDirectionProof',
        fileName: () => 'proof.js',
      },
    },
  });
  const js = await readFile(join(outDir, 'proof.js'), 'utf8');
  const html = '<!doctype html><meta charset="utf-8">'
    + '<body style="margin:0"><script>'
    + js.replaceAll('</script', '<\\/script')
    + '</script></body>';
  const htmlPath = join(outDir, 'proof.html');
  await writeFile(htmlPath, html);
  const dom = execFileSync(chromium, [
    '--headless', '--disable-gpu', '--no-sandbox',
    '--window-size=820,640', '--virtual-time-budget=5000',
    '--dump-dom', `file://${htmlPath}`,
  ], { encoding: 'utf8', timeout: 60_000 });
  const match = dom.match(/<pre id="result">([^<]+)<\/pre>/);
  if (!match) throw new Error('result JSON tidak ada di dump-dom');
  const result = JSON.parse(match[1]
    .replaceAll('&quot;', '"').replaceAll('&amp;', '&'));
  console.log(JSON.stringify(result, null, 2));

  const failures = [];
  const check = (name, ok) => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
    if (!ok) failures.push(name);
  };
  const [aa, bb] = result.latinRtl.spans;
  check('latin RTL: AA di kiri BB (satu run LTR)',
    aa.text === 'AA' && bb.text === 'BB' && aa.right <= bb.left + 1);
  for (const key of ['mixedRtl', 'mixedAuto']) {
    const he = result[key].spans[0];
    const lat = result[key].spans.find((s) => s.text === 'BB');
    check(`${key}: run Ibrani di kanan BB (basis RTL)`,
      lat !== undefined && lat.right <= he.left + 1);
  }
  const right = result.latinRtlRight;
  const last = right.spans[right.spans.length - 1];
  check('RTL+Right: paragraf menempel tepi kanan kotak',
    Math.abs(last.right - right.boxRight) <= 2);
  const [raa, rbb] = right.spans;
  check('RTL+Right: AA tetap di kiri BB',
    raa.right <= rbb.left + 1);
  if (failures.length > 0) {
    console.error(`GAGAL: ${failures.join('; ')}`);
    process.exit(1);
  }
  console.log('textdirection proof OK');
} finally {
  await rm(outDir, { recursive: true, force: true });
}
