#!/usr/bin/env node
/**
 * Checkpoint gameplay bundle asli (slice90): muat bundle lokal
 * (tidak pernah di-commit) di Chromium headless SwiftShader
 * atau GPU lokal (ROPLAY_PROOF_GPU=1),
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
 * Bukan bukti paritas Studio/sentuh/publish.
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
import { checkpointGraphics, checkpointGraphicsFailure } from './chromium-args.mjs';
import {
  clickDesaButton, createPromptTracker, dismissStartMenuStep, evaluateCheckpoint,
  readDesaBerryEvent, readDesaQuestProgress, runCheckpointOrchestration, runDesaQuestStep,
  visibleDesaButtonRect, waitForState,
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
const desaPin = desaQuest ? JSON.parse(await readFile(
  new URL('./desa-proof/route.json', import.meta.url))).bundle : null;
const now = () => performance.now();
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
const graphics = checkpointGraphics();
const child = spawn(executable, [
  '--headless=new', '--no-sandbox', '--disable-gpu-sandbox',
  ...graphics.args,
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
const isPinnedDesa = desaQuest && result.sha256 === desaPin.sha256
  && result.instances === desaPin.instances;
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
  await cdp.send('Emulation.setDeviceMetricsOverride', graphics.metrics);
  if (graphics.gpu) {
    // Sisakan 960x640 penuh untuk game tanpa mode capture (input dibekukan).
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `document.addEventListener('DOMContentLoaded', () => {
        document.querySelector('#app > header')?.style.setProperty('display', 'none');
      }, { once: true })`,
    });
  }
  const evaluate = (expression, remainingMs) => evaluateCheckpoint(cdp, expression, remainingMs);
  const state = async (remainingMs) => {
    const s = await evaluate(`(() => {
      const s = window.__ROPLAY_GAMEPLAY__?.getState() ?? null;
      if (!s || !${desaQuest}) return s;
      const berryHud = document.querySelector(
        '[data-rbxl-hud] [data-class-name="ScreenGui"][data-name="BerryHUD"]');
      const screenDisplay = berryHud ? getComputedStyle(berryHud).display : null;
      const readHud = (name) => {
        const el = berryHud?.querySelector('[data-name="' + name + '"]');
        const css = el ? getComputedStyle(el) : null;
        const rect = el?.getBoundingClientRect();
        return { present: Boolean(el), screenDisplay, display: css?.display ?? null,
          visible: Boolean(el)
          && rect.width > 0 && rect.height > 0
          && css.display !== 'none' && css.visibility === 'visible'
          && Number(css.opacity) > 0.05 };
      };
      s.carryDot = readHud('CarryDot');
      s.progressBar = readHud('ProgressBar');
      if (${isPinnedDesa}) {
        s.berryEvent = (${readDesaBerryEvent.toString()})(window.__playtest?.output?.());
        // Label kartu bisa ikut disembunyikan cleaner. Jangan masukkan
        // teks DOM ini ke visibleTexts atau mengubah visibility HUD.
        const labels = document.querySelectorAll(
          '[data-rbxl-hud] [data-class-name="ScreenGui"][data-name="DesaHijauUi"] [data-class-name="TextLabel"]');
        s.hiddenQuestProgress = (${readDesaQuestProgress.toString()})(Array.from(labels, el => ({
          screenGuiName: 'DesaHijauUi', className: el.dataset.className, text: el.textContent,
          ancestorHidden: el.dataset.ancestorVisible === '0' && getComputedStyle(el).display === 'none',
        })), true);
      }
      s.questButton = (${visibleDesaButtonRect.toString()})('! Tugas');
      s.scriptErrorDetails = window.__playtest?.scriptErrors?.();
      s.motion = window.__playtest?.bridge?.checkpointState();
      return s;
    })()`, remainingMs);
    if (s && desaQuest) {
      s.questProgress = readDesaQuestProgress(s.hud?.visibleTexts);
    }
    return s;
  };
  const tracker = createPromptTracker();
  const waitFor = (label, predicate, timeoutMs) => waitForState({
    state, tracker, sleep, now, label, predicate, timeoutMs,
  });
  const key = (type, code, k, vk) => cdp.send('Input.dispatchKeyEvent', {
    type, code, key: k, windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
  }, undefined, { fatalTimeout: !desaQuest });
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
    hudTexts: ready.hud?.visibleTexts?.map((h) => h.text),
    visiblePrompts: ready.prompts?.visibleIds,
    promptCensus: ready.prompts?.census ?? null,
  };
  if (graphics.gpu) {
    // Baca konteks kanvas game, bukan konteks probe terpisah.
    const evidence = await evaluate(`(() => {
      const gl = document.querySelector('#view > canvas')?.getContext('webgl2');
      const info = gl?.getExtension('WEBGL_debug_renderer_info');
      return {
        renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null,
        drawingBuffer: gl ? { width: gl.drawingBufferWidth, height: gl.drawingBufferHeight } : null,
      };
    })()`);
    result.renderer = evidence.renderer;
    result.drawingBuffer = evidence.drawingBuffer;
  }
  const graphicsFailure = checkpointGraphicsFailure(graphics, result);
  // Orchestration terinjeksi + terkunci tes permanen
  // (slice122); CLI hanya wiring CDP/server/Chromium.
  if (graphicsFailure) {
    result.pass = false;
    result.reason = graphicsFailure;
  } else if (desaQuest) {
    // Menu awal MAIN: klik mouse CDP asli seperti pemain.
    const click = (rect, budgetMs, label) =>
      clickDesaButton(cdp.send.bind(cdp), rect, budgetMs, label);
    result.startMenu = await dismissStartMenuStep({
      evaluate, sleep, now, click,
    });
    result.startMenuClicked = result.startMenu.dismissed;
    result.quest = result.startMenuClicked ? await runDesaQuestStep({
      state, key, sleep, tracker, now,
      clickQuest: (rect, budgetMs) => click(rect, budgetMs, '! Tugas'),
      isPinnedDesa,
      rabbitPosition: [856.356, 14.991, -155.84],
      walkTimeoutMs: Number(process.env.ROPLAY_WALK_TO_MS
        ?? 240_000),
    }) : null;
    result.pass = result.startMenuClicked && result.quest?.pass === true;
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
