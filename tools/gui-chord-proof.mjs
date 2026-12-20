#!/usr/bin/env node
/**
 * Bukti browser Dot PR129 R1 P2: chord mouse asli dua
 * urutan (kiri->kanan->lepas kiri->lepas kanan dan
 * sebaliknya) + input bermula di luar HUD, lewat CDP
 * Input.dispatchMouseEvent (hit-testing browser sungguhan,
 * urutan pointerdown/up/move apa adanya dari Chromium).
 * Pakai: npm run proof:gui-chord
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

const outDir = await mkdtemp(join(tmpdir(), 'roplay-gui-chord-'));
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
          root, 'tools/fixtures/gui-chord-proof-entry.ts'),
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

  const mouse = (type, x, y, button, buttons) => cdp.send(
    'Input.dispatchMouseEvent',
    { type, x, y, button, buttons, clickCount: 1 });
  const settle = () => new Promise((r) => setTimeout(r, 60));
  // Urutan 1 di tombol: kiri, kanan, lepas kiri, lepas kanan.
  await mouse('mouseMoved', 80, 50, 'none', 0);
  await mouse('mousePressed', 80, 50, 'left', 1);
  await mouse('mousePressed', 80, 50, 'right', 3);
  await mouse('mouseReleased', 80, 50, 'left', 2);
  await mouse('mouseReleased', 80, 50, 'right', 0);
  await settle();
  const order1 = await measure();
  // Urutan 2 di tombol: kanan, kiri, lepas kanan, lepas kiri.
  await mouse('mousePressed', 80, 50, 'right', 2);
  await mouse('mousePressed', 80, 50, 'left', 3);
  await mouse('mouseReleased', 80, 50, 'right', 1);
  await mouse('mouseReleased', 80, 50, 'left', 0);
  await settle();
  const order2 = await measure();
  // Bermula di luar HUD: kiri di luar, masuk tombol, kanan
  // di atas tombol, lepas kiri, lepas kanan.
  await mouse('mouseMoved', 500, 400, 'none', 0);
  await mouse('mousePressed', 500, 400, 'left', 1);
  await mouse('mouseMoved', 80, 50, 'none', 1);
  await mouse('mousePressed', 80, 50, 'right', 3);
  await mouse('mouseReleased', 80, 50, 'left', 2);
  await mouse('mouseReleased', 80, 50, 'right', 0);
  await settle();
  const outside = await measure();
  console.log(JSON.stringify({ order1, order2, outside }, null, 2));

  const failures = [];
  const check = (name, ok) => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
    if (!ok) failures.push(name);
  };
  const edges = (m, from = 0) => m.events.slice(from)
    .filter((e) => e[1] !== 'move' && e[1] !== 'enter'
      && e[1] !== 'leave')
    .map((e) => `${e[1]}:${e[2]}`);
  check('kiri->kanan->lepas kiri->lepas kanan terminal tiap tombol',
    JSON.stringify(edges(order1)) === JSON.stringify([
      'down:MouseButton1', 'down:MouseButton2',
      'up:MouseButton1', 'click:MouseButton1',
      'up:MouseButton2', 'click:MouseButton2',
    ]));
  check('kanan->kiri->lepas kanan->lepas kiri terminal tiap tombol',
    JSON.stringify(edges(order2, order1.events.length))
      === JSON.stringify([
        'down:MouseButton2', 'down:MouseButton1',
        'up:MouseButton2', 'click:MouseButton2',
        'up:MouseButton1', 'click:MouseButton1',
      ]));
  check('bermula di luar: kiri tidak diklaim, kanan GUI selesai',
    JSON.stringify(edges(outside, order2.events.length))
      === JSON.stringify([
        'down:MouseButton2', 'up:MouseButton2',
        'click:MouseButton2',
      ]));
  if (failures.length > 0) {
    console.error(`GAGAL: ${failures.join('; ')}`);
    process.exit(1);
  }
  console.log('gui-chord proof OK');
} finally {
  cdp?.close();
  child?.kill();
  await rm(outDir, { recursive: true, force: true });
}
