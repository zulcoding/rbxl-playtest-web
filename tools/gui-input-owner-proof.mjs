#!/usr/bin/env node
/**
 * Bukti browser slice56 r4 (Dot PR128 R3 P2): dua pointer
 * sentuh asli (CDP Input.dispatchTouchEvent, hit-testing
 * browser sungguhan). Frame Active di atas tombol menerima
 * A lalu callback mematikannya: move/terminal A tetap
 * sampai lewat capture, pointer B mengenai tombol di
 * balik Frame dan mengaktifkannya.
 * Pakai: npm run proof:gui-input-owner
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

const outDir = await mkdtemp(join(tmpdir(), 'roplay-gui-input-owner-'));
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
          root, 'tools/fixtures/gui-input-owner-proof-entry.ts'),
        formats: ['iife'],
        name: 'GuiInputOwnerProof',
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
  // A turun di Frame Active (hit test asli), callback
  // mematikan Active; A bergerak.
  await touch('touchStart', [{ x: 50, y: 50, id: 1 }]);
  await touch('touchMove', [{ x: 65, y: 44, id: 1 }]);
  const duringA = await measure();
  // B turun di titik yang sama selagi A masih ditahan:
  // harus mengenai tombol di balik Frame inactive.
  await touch('touchStart', [
    { x: 65, y: 44, id: 1 }, { x: 80, y: 50, id: 2 }]);
  await touch('touchEnd', [{ x: 80, y: 50, id: 2 }]);
  // A bergerak lagi lalu lepas: terminal tepat sekali.
  await touch('touchMove', [{ x: 75, y: 44, id: 1 }]);
  await touch('touchEnd', []);
  const after = await measure();
  console.log(JSON.stringify({ before, duringA, after }, null, 2));

  const failures = [];
  const check = (name, ok) => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
    if (!ok) failures.push(name);
  };
  const phases = (id) => after.events
    .filter((e) => e[0] === id
      && e[1] !== 'enter' && e[1] !== 'leave')
    .map((e) => e[1]);
  check('awal: hit di tombol tertutup Frame Active',
    before.hitAtButton === 'drag'
      && before.dragPointerEvents === 'auto');
  check('A down+move sampai, Frame jadi pointer-events none',
    JSON.stringify(phases('drag').slice(0, 2))
        === JSON.stringify(['down', 'move'])
      && duringA.dragPointerEvents === 'none'
      && duringA.hitAtButton === 'btn');
  check('B mengaktifkan tombol di balik Frame inactive',
    JSON.stringify(phases('btn'))
      === JSON.stringify(['down', 'up', 'click']));
  check('A move lanjutan + terminal up tepat sekali',
    JSON.stringify(phases('drag'))
      === JSON.stringify(['down', 'move', 'move', 'up']));
  const dragPids = new Set(after.events
    .filter((e) => e[0] === 'drag').map((e) => e[2]));
  const btnPids = new Set(after.events
    .filter((e) => e[0] === 'btn').map((e) => e[2]));
  check('dua pointer ID berbeda (A drag, B tombol)',
    dragPids.size === 1 && btnPids.size === 1
      && [...dragPids][0] !== [...btnPids][0]);
  if (failures.length > 0) {
    console.error(`GAGAL: ${failures.join('; ')}`);
    process.exit(1);
  }
  console.log('gui-input-owner proof OK');
} finally {
  cdp?.close();
  child?.kill();
  await rm(outDir, { recursive: true, force: true });
}
