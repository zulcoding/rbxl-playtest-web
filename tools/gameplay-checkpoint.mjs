#!/usr/bin/env node
/**
 * Checkpoint gameplay bundle asli (slice90): muat bundle lokal
 * (tidak pernah di-commit) di Chromium headless SwiftShader,
 * tunggu playableReady+grounded, langkah prompt (slice92:
 * di spawn, diulang sesudah mendarat bila belum terlihat),
 * jalan WASD asli via CDP, lompat Space, mendarat. Bila
 * prompt terlihat, tekan tombolnya (tahan sesuai
 * HoldDuration) dan wajibkan dispatch naik; bila tidak ada
 * yang terlihat, verdict 'none-visible' + sensus prompt
 * (total/enabled/terdekat) sebagai bukti — bukan klaim
 * interaksi. Judge: spawn bukan fallback, scriptErrors 0,
 * displacement XZ > 2, airborne lalu grounded, verdict
 * prompt bukan 'failed'.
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
import {
  attemptPrompt as attemptPromptStep, checkpointPass,
  createPromptTracker, runWalkJumpStep, waitForState,
  walkToPromptStep,
} from './checkpoint-runner.mjs';

const walkToPrompt = process.argv.includes('--walk-to-prompt');
const bundlePath = process.argv.slice(2)
  .find((a) => !a.startsWith('--'));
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
  const tracker = createPromptTracker();
  const noteVisible = (s) => tracker.note(s);
  const waitFor = (label, predicate, timeoutMs) => waitForState({
    state, tracker, sleep, label, predicate, timeoutMs,
  });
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
    promptCensus: ready.prompts?.census ?? null,
  };
  // Langkah prompt (slice92): coba saat prompt terlihat —
  // pertama di spawn (sebelum jalan menjauh), lalu sekali
  // lagi sesudah mendarat bila di spawn tidak ada yang
  // terlihat. Verdict dari percobaan terakhir yang relevan:
  // 'triggered' bila dispatch naik, 'none-visible' + sensus
  // bila tidak pernah terlihat, 'failed' bila terlihat tapi
  // dispatch tidak naik / sensus hilang.
  const attemptPrompt = (opts = {}) => attemptPromptStep({
    state, key, sleep, tracker, ...opts,
  });
  // Walk-to mode: target = nearest Enabled di spawn;
  // percobaan spawn/retry terikat target itu, prompt lain
  // yang kebetulan terlihat tidak boleh memalsukan pass
  // (Astra final P2).
  const spawnTargetId = walkToPrompt
    ? ready.prompts?.census?.nearest?.id ?? null : null;
  result.prompt = { ...(await attemptPrompt(walkToPrompt
    ? { targetId: spawnTargetId, press: Boolean(spawnTargetId) }
    : {})), phase: 'spawn' };
  if (walkToPrompt && result.prompt.verdict !== 'triggered') {
    // Slice121: jalan WASD ke prompt terdekat (tanpa
    // teleport) lalu tekan; dispatch wajib naik.
    result.walkToPrompt = await walkToPromptStep({
      state, key, sleep, tracker,
      timeoutMs: Number(process.env.ROPLAY_WALK_TO_MS
        ?? 240_000),
    });
    if (result.walkToPrompt.reached) {
      const targetId = result.walkToPrompt.targetId;
      result.prompt = { ...(await attemptPrompt({ targetId })),
        phase: 'walk-to-prompt' };
      if (result.prompt.verdict === 'failed'
        && !result.prompt.pressed
        && result.prompt.visibleIds.includes(targetId)) {
        result.prompt = { ...(await attemptPrompt({ targetId })),
          phase: 'walk-to-prompt-retry' };
      }
    } else {
      // Timeout/gagal jalan: interaksi sesudahnya tidak
      // dikreditkan (Sol P3); verdict tetap none-visible
      // dan requireTriggered menggagalkan pass.
      // Observasi segar tanpa menekan: telemetry akhir
      // mencerminkan riwayat tracker selama navigasi,
      // bukan snapshot spawn basi (Astra P3), dan tidak
      // ada kredit interaksi sesudah timeout.
      result.prompt = { ...(await attemptPrompt({
        targetId: result.walkToPrompt.targetId, press: false })),
        phase: 'walk-to-prompt-unreached' };
    }
  }
  // Retry spawn hanya untuk fase spawn: sesudah walk-to
  // gagal target, retry tanpa scope bisa menekan prompt
  // lain dan memalsukan pass (Sol R2 P2).
  if (!walkToPrompt && result.prompt.phase === 'spawn'
    && result.prompt.verdict === 'failed' && !result.prompt.pressed
    && result.prompt.visibleIds.length > 0) {
    result.prompt = { ...(await attemptPrompt(
      spawnTargetId ? { targetId: spawnTargetId } : {})),
      phase: 'spawn-retry' };
  }
  const { walk, jump, landed } = await runWalkJumpStep({
    state, key, sleep, tracker, waitFor,
    fallbackPosition: ready.position,
  });
  result.walk = walk;
  result.jump = jump;
  const { air, peak, baseY } = jump;
  if (result.prompt.verdict === 'none-visible' && !walkToPrompt) {
    result.prompt = { ...(await attemptPrompt()), phase: 'landed' };
    if (result.prompt.verdict === 'failed' && !result.prompt.pressed
      && result.prompt.visibleIds.length > 0) {
      result.prompt = { ...(await attemptPrompt()), phase: 'landed-retry' };
    }
  }
  result.pass = checkpointPass({
    ready, walk: result.walk, air, peak, baseY, landed,
    prompt: result.prompt, requireTriggered: walkToPrompt,
  });
  console.log(JSON.stringify(result, null, 2));
  if (!result.pass) process.exitCode = 1;
} finally {
  try { cdp?.close(); } catch { /* abaikan */ }
  child.kill('SIGKILL');
  await childDone.catch(() => {});
  server.close();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
