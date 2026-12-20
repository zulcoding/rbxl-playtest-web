#!/usr/bin/env node
/**
 * Bukti integrasi slice58 (P3 Dot PR129 R2): terminal
 * host vs GUI lewat wiring aplikasi nyata
 * (createGuiPointerWiring yang dipakai main.ts + DomHud),
 * mouse asli CDP Input.dispatchMouseEvent.
 *
 * Skenario:
 * (a) chord kiri bermula di luar HUD lalu kanan di atas
 *     tombol GUI: terminal host kiri (InputEnded UIS
 *     processed=false) tepat sekali, terminal GUI kanan
 *     tepat sekali, tidak dobel di jalur mana pun.
 * (b) chord bermula di GUI (kanan lalu kiri): terminal
 *     GUI tiap tombol tepat sekali, host tidak emit
 *     InputBegan/Ended processed=false sama sekali.
 * (c) klik kiri tombol GUI biasa: terminal GUI tepat
 *     sekali, host diam.
 * Menghapus wiring external-terminal (noteExternal di
 * createGuiPointerWiring) membuat (a)/(b) gagal: edge
 * kanan GUI bocor jadi InputBegan host processed=false.
 * Pakai: npm run proof:gui-terminal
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

const outDir = await mkdtemp(join(tmpdir(), 'roplay-gui-terminal-'));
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
          root, 'tools/fixtures/gui-terminal-proof-entry.ts'),
        formats: ['iife'],
        name: 'GuiTerminalProof',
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
  for (let i = 0; i < 50; i++) {
    if (await cdp.evaluate('Boolean(window.__proof)')) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const measure = async () => JSON.parse(await cdp.evaluate(
    'JSON.stringify(window.__proof.measure())'));

  const mouse = (type, x, y, button, buttons) => cdp.send(
    'Input.dispatchMouseEvent',
    { type, x, y, button, buttons, clickCount: 1 });
  const settle = () => new Promise((r) => setTimeout(r, 80));

  // (a) Kiri di luar HUD, masuk tombol, kanan di atas
  // tombol, lepas kiri (terminal host), lepas kanan
  // (terminal GUI).
  await mouse('mouseMoved', 500, 400, 'none', 0);
  await mouse('mousePressed', 500, 400, 'left', 1);
  await mouse('mouseMoved', 80, 50, 'none', 1);
  await mouse('mousePressed', 80, 50, 'right', 3);
  await mouse('mouseReleased', 80, 50, 'left', 2);
  await mouse('mouseReleased', 80, 50, 'right', 0);
  await settle();
  const outside = await measure();

  // (b) Chord bermula di GUI: kanan, kiri, lepas kanan,
  // lepas kiri.
  await mouse('mousePressed', 80, 50, 'right', 2);
  await mouse('mousePressed', 80, 50, 'left', 3);
  await mouse('mouseReleased', 80, 50, 'right', 1);
  await mouse('mouseReleased', 80, 50, 'left', 0);
  await settle();
  const guiChord = await measure();

  // (c) Klik kiri tombol GUI biasa.
  await mouse('mousePressed', 80, 50, 'left', 1);
  await mouse('mouseReleased', 80, 50, 'left', 0);
  await settle();
  const guiClick = await measure();
  console.log(JSON.stringify(
    { outside, guiChord, guiClick }, null, 2));

  const failures = [];
  const check = (name, ok) => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
    if (!ok) failures.push(name);
  };
  // Edge GUI tanpa move/enter/leave; edge host tanpa
  // MouseMovement coalesced.
  const guiEdges = (m, from = 0) => m.gui.slice(from)
    .filter((e) => e[1] !== 'move' && e[1] !== 'enter'
      && e[1] !== 'leave')
    .map((e) => `${e[1]}:${e[2]}`);
  const hostEdges = (m, from = 0) => m.host.slice(from)
    .filter((e) => e[1] !== 'MouseMovement')
    .map((e) => `${e[0]}:${e[1]}:${e[2]}`);
  check('(a) terminal host kiri processed=false tepat sekali',
    JSON.stringify(hostEdges(outside)) === JSON.stringify([
      'InputBegan:MouseButton1:false',
      'InputEnded:MouseButton1:false',
    ]));
  check('(a) terminal GUI kanan tepat sekali, kiri tidak diklaim',
    JSON.stringify(guiEdges(outside)) === JSON.stringify([
      'down:MouseButton2', 'up:MouseButton2',
      'click:MouseButton2',
    ]));
  check('(b) terminal GUI chord kanan+kiri tepat sekali',
    JSON.stringify(guiEdges(guiChord, outside.gui.length))
      === JSON.stringify([
        'down:MouseButton2', 'down:MouseButton1',
        'up:MouseButton2', 'click:MouseButton2',
        'up:MouseButton1', 'click:MouseButton1',
      ]));
  check('(b) host tidak emit dobel processed=false',
    JSON.stringify(hostEdges(guiChord, outside.host.length))
      === JSON.stringify([]));
  check('(c) terminal GUI klik kiri tepat sekali',
    JSON.stringify(guiEdges(guiClick, guiChord.gui.length))
      === JSON.stringify([
        'down:MouseButton1', 'up:MouseButton1',
        'click:MouseButton1',
      ]));
  check('(c) host diam untuk klik GUI biasa',
    JSON.stringify(hostEdges(guiClick, guiChord.host.length))
      === JSON.stringify([]));
  if (failures.length > 0) {
    console.error(`GAGAL: ${failures.join('; ')}`);
    process.exit(1);
  }
  console.log('gui-terminal proof OK');
} finally {
  cdp?.close();
  child?.kill();
  await rm(outDir, { recursive: true, force: true });
}
