#!/usr/bin/env node
/**
 * Bukti browser slice53 r2 (Dot PR125 R1 P2):
 * VerticalScrollBarPosition Left (direction rtl) dengan
 * kanvas XY lebih lebar: CanvasPosition authored X dan
 * scroll pengguna konversi asal-kanan DOM. Frame 200,
 * kanvas 600 (shift 400), anak authored x250.
 * R2 (Dot PR127 R1 P2): plain Frame + label bersarang di
 * bawah Global harus sejajar sesudah geseran -shift.
 * Pakai: npm run proof:scrollbar-left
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

const outDir = await mkdtemp(join(tmpdir(), 'roplay-scrollbar-left-'));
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
          root, 'tools/fixtures/scrollbar-left-proof-entry.ts'),
        formats: ['iife'],
        name: 'ScrollbarLeftProof',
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
  const a150 = result.authored150;
  const barW = 200 - a150.clientWidth;
  check('shift extent-jendela = 400', a150.shift === '400');
  check('authored X150 -> scrollLeft DOM -250',
    a150.scrollLeft === -250 && a150.scrollTop === 20);
  check('anak x250 tampil di 250-150 sesudah scrollbar kiri',
    Math.abs(a150.kidRelLeft - barW - 100) <= 1);
  check('label bersarang ter-hoist ke ScrollingFrame (Global)',
    a150.labelParent === 'leftxy');
  check('label sejajar plain parent sesudah geseran -400 '
    + '(style left -150, bukan +250)',
    a150.kidStyleLeft === '-150px'
      && a150.labelStyleLeft === '-150px'
      && Math.abs(a150.labelRelLeft - a150.kidRelLeft) <= 1);
  check('scroll pengguna -100 dilaporkan authored 300',
    JSON.stringify(result.userReports)
      === JSON.stringify([['leftxy', 300, 20]]));
  const a0 = result.authored0;
  check('authored X0 -> scrollLeft DOM -400',
    a0.scrollLeft === -400);
  check('anak x250 tampil penuh sesudah scrollbar kiri',
    Math.abs(a0.kidRelLeft - barW - 250) <= 1);
  const g = result.growthX0;
  check('growth X0 shift 600 scrollLeft -600 (tanpa clamp '
    + 'extent lama)', g.shift === '600' && g.scrollLeft === -600);
  check('growth X0 anak tetap tampil authored 250',
    Math.abs(g.kidRelLeft - barW - 250) <= 1);
  check('growth X0 label tetap sejajar parent (shift 600)',
    g.kidStyleLeft === '-350px' && g.labelStyleLeft === '-350px'
      && Math.abs(g.labelRelLeft - g.kidRelLeft) <= 1);
  check('growth X0 echo programatik ditekan, tanpa laporan',
    JSON.stringify(result.growthReports)
      === JSON.stringify(result.userReports));
  if (failures.length > 0) {
    console.error(`GAGAL: ${failures.join('; ')}`);
    process.exit(1);
  }
  console.log('scrollbar-left proof OK');
} finally {
  await rm(outDir, { recursive: true, force: true });
}
