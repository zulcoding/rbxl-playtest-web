#!/usr/bin/env node
/**
 * Bukti browser slice56 r5 (Dot PR128 R4 P2): swipe sentuh
 * asli (CDP Input.dispatchTouchEvent) yang dimulai di atas
 * tombol baris dalam ScrollingFrame harus menggeser
 * CanvasPosition native tanpa Activated; tap sesudahnya
 * tetap Activated tepat sekali.
 * Pakai: npm run proof:gui-scroll-pan
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { CdpClient, findChromium } from './mcp/roplayMcp.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const chromium = findChromium();
if (!chromium) {
  console.error('Chromium tidak ditemukan (ROPLAY_MCP_CHROMIUM)');
  process.exit(2);
}

const outDir = await mkdtemp(join(tmpdir(), 'roplay-gui-scroll-pan-'));
let child;
let cdp;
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
          root, 'tools/fixtures/gui-scroll-pan-proof-entry.ts'),
        formats: ['iife'],
        name: 'GuiScrollPanProof',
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

  child = spawn(chromium, [
    '--headless=new', '--no-sandbox', '--disable-gpu',
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0', '--no-first-run',
    '--disable-dev-shm-usage', '--window-size=820,640',
    `file://${htmlPath}`,
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const port = await new Promise((resolvePort, reject) => {
    let buf = '';
    const timer = setTimeout(
      () => reject(new Error(`DevTools port timeout: ${buf}`)), 15_000);
    child.stderr.on('data', (d) => {
      buf += d;
      const m = buf.match(/127\.0\.0\.1:(\d+)/);
      if (m) { clearTimeout(timer); resolvePort(m[1]); }
    });
  });
  const list = await (await fetch(
    `http://127.0.0.1:${port}/json/list`)).json();
  const page = list.find((t) => t.type === 'page');
  if (!page) throw new Error('target page CDP tidak ada');
  cdp = new CdpClient(page.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  // Tunggu fixture siap (evaluate antre sesudah load).
  for (let i = 0; i < 50; i++) {
    if (await cdp.evaluate('Boolean(window.__proof)')) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const measure = async () => JSON.parse(await cdp.evaluate(
    'JSON.stringify(window.__proof.measure())'));
  const touch = (type, touchPoints) => cdp.send(
    'Input.dispatchTouchEvent', { type, touchPoints });

  const before = await measure();
  // Swipe ke atas mulai di atas tombol baris (y180 -> y60
  // bertahap supaya gesture pan browser terpicu).
  await touch('touchStart', [{ x: 100, y: 180, id: 1 }]);
  for (const y of [160, 140, 120, 100, 80, 60]) {
    await touch('touchMove', [{ x: 100, y, id: 1 }]);
    await new Promise((r) => setTimeout(r, 50));
  }
  await touch('touchEnd', []);
  await new Promise((r) => setTimeout(r, 300));
  const afterSwipe = await measure();
  // Tap di bagian tombol yang masih terlihat sesudah scroll.
  await touch('touchStart', [{ x: 100, y: 60, id: 2 }]);
  await new Promise((r) => setTimeout(r, 80));
  await touch('touchEnd', []);
  await new Promise((r) => setTimeout(r, 300));
  const after = await measure();
  console.log(JSON.stringify(
    { before, afterSwipe, after }, null, 2));

  const failures = [];
  const check = (name, ok) => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
    if (!ok) failures.push(name);
  };
  const clicks = (m) => m.events
    .filter((e) => e[0] === 'row'
      && (e[1] === 'click' || e[1] === 'buttonClick')).length;
  check('awal: tombol baris pan-y, hit di tombol',
    before.rowTouchAction === 'pan-y'
      && before.hitAtRow === 'row'
      && before.scrollTop === 0);
  check('swipe dari tombol menggeser CanvasPosition',
    afterSwipe.scrollTop > 40
      && afterSwipe.scrolls.some((e) => e[0] === 'scroll'
        && e[2] > 40));
  check('swipe tidak mengaktifkan tombol',
    clicks(afterSwipe) === 0);
  check('tap sesudah scroll Activated tepat sekali',
    clicks(after) === 1);
  if (failures.length > 0) {
    console.error(`GAGAL: ${failures.join('; ')}`);
    process.exit(1);
  }
  console.log('gui-scroll-pan proof OK');
} finally {
  cdp?.close();
  child?.kill();
  await rm(outDir, { recursive: true, force: true });
}
