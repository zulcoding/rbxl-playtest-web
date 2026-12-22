#!/usr/bin/env node
/**
 * Checkpoint gameplay bundle asli (slice90): muat bundle lokal
 * (tidak pernah di-commit) di Chromium headless SwiftShader,
 * tunggu playableReady+grounded, jalan WASD asli via CDP,
 * lompat Space, mendarat. Judge: spawn bukan fallback,
 * scriptErrors 0, displacement XZ > 2, airborne lalu grounded.
 * Bukan bukti paritas Studio/GPU/sentuh/publish.
 * Pakai: npm run build && node tools/gameplay-checkpoint.mjs <bundle.json>
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { CdpClient, findChromium } from './mcp/roplayMcp.mjs';

const bundlePath = process.argv[2];
if (!bundlePath) {
  console.error('pakai: node tools/gameplay-checkpoint.mjs <bundle.json>');
  process.exit(2);
}
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
await readFile(join(dist, 'index.html'));
const bundle = await readFile(resolve(bundlePath));
const parsed = JSON.parse(bundle);
const executable = findChromium(process.env.ROPLAY_MCP_CHROMIUM);
if (!executable) throw new Error('Chromium tidak ditemukan');
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path !== '/pinned.json' && path !== '/'
      && !path.startsWith('/assets/')) throw new Error('404');
    const file = path === '/' ? 'index.html' : path.slice(1);
    const types = { '.html': 'text/html', '.js': 'text/javascript',
      '.css': 'text/css', '.json': 'application/json',
      '.wasm': 'application/wasm' };
    const bytes = path === '/pinned.json'
      ? bundle : await readFile(join(dist, file));
    res.writeHead(200, {
      'Content-Type': types[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
    }).end(bytes);
  } catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const profile = await mkdtemp(join(tmpdir(), 'roplay-checkpoint-'));
const child = spawn(executable, [
  '--headless=new', '--no-sandbox', '--disable-gpu-sandbox',
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  '--disable-dev-shm-usage', '--no-first-run',
  '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
  `--user-data-dir=${profile}`, '--window-size=960,640', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
const childDone = new Promise((done) => {
  child.once('exit', done); child.once('error', done);
});
let cdp;
const result = {
  bundle: resolve(bundlePath),
  sha256: createHash('sha256').update(bundle).digest('hex'),
  instances: parsed.instances.length,
  bytes: bundle.length,
};
try {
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
  const state = () => cdp.evaluate(
    'window.__ROPLAY_GAMEPLAY__?.getState() ?? null');
  const waitFor = async (label, predicate, timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < deadline) {
      last = await state().catch(() => null);
      if (last && predicate(last)) return last;
      await sleep(500);
    }
    throw new Error(`timeout ${label}: ${JSON.stringify(last)}`);
  };
  const key = (type, code, k, vk) => cdp.send('Input.dispatchKeyEvent', {
    type, code, key: k, windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
  });
  const t0 = Date.now();
  await cdp.send('Page.navigate', {
    url: `http://127.0.0.1:${server.address().port}/`
      + '?bundle=%2Fpinned.json&shadows=0&debug=0',
  });
  const ready = await waitFor('playableReady',
    (s) => s.playableReady && s.grounded, 300_000);
  result.loadMs = Date.now() - t0;
  result.ready = {
    stepCount: ready.stepCount, position: ready.position,
    spawn: ready.spawn, scriptErrors: ready.scriptErrors,
    criteria: ready.criteria,
    hudTexts: ready.hudTexts?.map((h) => h.text),
    visiblePrompts: ready.prompts?.visibleIds,
  };
  await key('keyDown', 'KeyW', 'w', 87);
  await sleep(4_000);
  await key('keyUp', 'KeyW', 'w', 87);
  const walked = await waitFor('walk stop', (s) => s.grounded, 60_000);
  result.walk = {
    from: ready.position, to: walked.position,
    dxz: Math.hypot(walked.position.x - ready.position.x,
      walked.position.z - ready.position.z),
    stepCount: walked.stepCount,
  };
  const baseY = walked.position.y;
  await key('keyDown', 'Space', ' ', 32);
  let peak = baseY;
  let air = false;
  const jumpDeadline = Date.now() + 30_000;
  while (Date.now() < jumpDeadline) {
    const s = await state().catch(() => null);
    if (s) {
      peak = Math.max(peak, s.position.y);
      if (!s.grounded) air = true;
      if (air && s.grounded) break;
    }
    await sleep(200);
  }
  await key('keyUp', 'Space', ' ', 32);
  const landed = await waitFor('landed', (s) => s.grounded, 60_000);
  result.jump = {
    baseY, peak, air, landedY: landed.position.y,
    grounded: landed.grounded, scriptErrors: landed.scriptErrors,
    visiblePrompts: landed.prompts?.visibleIds,
  };
  result.pass = ready.spawn?.fallback === false
    && ready.scriptErrors === 0
    && result.walk.dxz > 2
    && air && peak > baseY + 1
    && landed.grounded && landed.scriptErrors === 0;
  console.log(JSON.stringify(result, null, 2));
  if (!result.pass) process.exitCode = 1;
} finally {
  try { cdp?.close(); } catch { /* abaikan */ }
  child.kill('SIGKILL');
  await childDone.catch(() => {});
  server.close();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
