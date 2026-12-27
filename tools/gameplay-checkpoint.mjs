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
  createPromptTracker, runCheckpointOrchestration,
  runDesaQuestStep, waitForState,
} from './checkpoint-runner.mjs';

const walkToPrompt = process.argv.includes('--walk-to-prompt');
const desaQuest = process.argv.includes('--desa-quest');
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
  // Backing render kecil (dsf 0.25, pola desa-proof):
  // bundle besar SwiftShader frame-nya ~10 dtk di 960x640
  // penuh; layout HUD tetap 960x640 CSS.
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 960, height: 640, deviceScaleFactor: 0.25,
    mobile: false });
  const state = () => cdp.evaluate(`(() => {
    const s = window.__ROPLAY_GAMEPLAY__?.getState() ?? null;
    if (!s) return null;
    const carry = document.querySelector(
      '[data-rbxl-hud] [data-name="CarryDot"]');
    const cs = carry ? getComputedStyle(carry) : null;
    s.carryDot = { present: Boolean(carry),
      visible: Boolean(carry) && cs.display !== 'none'
        && cs.visibility !== 'hidden'
        && Number(cs.opacity) > 0.05 };
    const bar = document.querySelector(
      '[data-rbxl-hud] [data-name="ProgressBar"]');
    const bs = bar ? getComputedStyle(bar) : null;
    s.progressBar = { present: Boolean(bar),
      visible: Boolean(bar) && bs.display !== 'none'
        && bs.visibility !== 'hidden'
        && Number(bs.opacity) > 0.05 };
    return s;
  })()`);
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
    (s) => s.playableReady && s.grounded,
    Number(process.env.ROPLAY_READY_MS ?? 300_000));
  result.loadMs = Date.now() - t0;
  result.ready = {
    stepCount: ready.stepCount, position: ready.position,
    spawn: ready.spawn, scriptErrors: ready.scriptErrors,
    criteria: ready.criteria,
    hudTexts: ready.hudTexts?.map((h) => h.text),
    visiblePrompts: ready.prompts?.visibleIds,
    promptCensus: ready.prompts?.census ?? null,
  };
  // Orchestration terinjeksi + terkunci tes permanen
  // (slice122); CLI hanya wiring CDP/server/Chromium.
  if (desaQuest) {
    // Menu awal MAIN: klik mouse CDP asli seperti pemain.
    const mainRect = await cdp.evaluate(`(() => {
      const b = [...document.querySelectorAll(
        '[data-rbxl-hud] [data-class-name="TextButton"]')]
        .find((x) => x.textContent.trim() === 'MAIN');
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return r.width > 0 ? { x: r.x + r.width / 2,
        y: r.y + r.height / 2 } : null;
    })()`);
    if (mainRect) {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await cdp.send('Input.dispatchMouseEvent', {
          type, x: mainRect.x, y: mainRect.y,
          button: 'left', clickCount: 1 });
      }
      await sleep(1_000);
    }
    result.startMenuClicked = Boolean(mainRect);
    // Golden quest Desa: spawn -> berry -> kelinci NPC.
    result.quest = await runDesaQuestStep({
      state, key, sleep, tracker,
      rabbitPosition: [856.356, 14.991, -155.84],
      walkTimeoutMs: Number(process.env.ROPLAY_WALK_TO_MS
        ?? 240_000),
    });
    result.pass = result.quest.pass && result.startMenuClicked;
  } else {
    const out = await runCheckpointOrchestration({
      state, key, sleep, tracker, waitFor, ready,
      walkToPrompt,
      walkTimeoutMs: Number(process.env.ROPLAY_WALK_TO_MS
        ?? 240_000),
    });
    result.prompt = out.prompt;
    if (out.walkToPrompt) result.walkToPrompt = out.walkToPrompt;
    result.walk = out.walk;
    result.jump = out.jump;
    result.pass = out.pass;
  }
  console.log(JSON.stringify(result, null, 2));
  if (!result.pass) process.exitCode = 1;
} finally {
  try { cdp?.close(); } catch { /* abaikan */ }
  child.kill('SIGKILL');
  await childDone.catch(() => {});
  server.close();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
