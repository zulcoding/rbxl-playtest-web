#!/usr/bin/env node
/**
 * Bukti browser slice118: regresi Tugas Gate71 fixture
 * (20 instance) dengan klik mouse CDP asli di Chromium,
 * 2 cold run (browser+profile baru tiap run) dan state HUD
 * wajib identik antar-run. Bukan bukti bundle Gate71 penuh,
 * MAIN, paritas Studio, GPU, atau sentuh.
 * Pakai: npm run proof:tugas
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { CdpClient, findChromium } from './mcp/roplayMcp.mjs';
import {
  chromiumProofArgs, chromiumProofEnv, devtoolsTimeoutMs,
  proofDeadline, remainingMs, withDeadline,
} from './chromium-args.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const chromium = findChromium();
if (!chromium) {
  console.error('Chromium tidak ditemukan (ROPLAY_MCP_CHROMIUM)');
  process.exit(2);
}

const outDir = await mkdtemp(join(tmpdir(), 'roplay-tugas-'));
let server;
const failures = [];
const check = (name, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  if (!ok) failures.push(name);
};

async function coldRun(pageUrl, label) {
  const profileDir = await mkdtemp(join(tmpdir(), 'roplay-profile-'));
  const child = spawn(chromium,
    chromiumProofArgs(profileDir, pageUrl),
    { stdio: ['ignore', 'ignore', 'pipe'], env: chromiumProofEnv() });
  const childExited = new Promise((r) => child.once(
    'exit', (code, signal) => r({ code, signal })));
  let cdp;
  // Satu deadline bersama: DevTools + CDP + fixture (slice120).
  const deadline = proofDeadline(devtoolsTimeoutMs());
  try {
    const port = await new Promise((resolvePort, reject) => {
      let buf = '';
      const timer = setTimeout(
        () => reject(new Error(`DevTools port timeout: ${buf}`)), Math.max(1, remainingMs(deadline)));
      childExited.then(({ code, signal }) => {
        clearTimeout(timer);
        reject(new Error(
          `Chromium keluar sebelum DevTools siap: ${code}/${signal} ${buf}`));
      });
      child.stderr.on('data', (d) => {
        buf += d;
        const m = buf.match(/127\.0\.0\.1:(\d+)/);
        if (m) { clearTimeout(timer); resolvePort(m[1]); }
      });
    });
    const list = await withDeadline((async () => {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(
          Math.max(1, remainingMs(deadline))),
      });
      return res.json();
    })(), deadline, 'CDP discovery');
    const page = list.find((t) => t.type === 'page');
    if (!page) throw new Error('target page CDP tidak ada');
    cdp = new CdpClient(page.webSocketDebuggerUrl,
      { timeoutMs: Math.max(1, remainingMs(deadline)) });
    await withDeadline(cdp.send('Page.enable'), deadline, 'Page.enable');
    await withDeadline(
      cdp.send('Runtime.enable'), deadline, 'Runtime.enable');
    const fixtureDeadline = deadline;
    for (;;) {
      const remaining = fixtureDeadline - Date.now();
      if (remaining <= 0) throw new Error('fixture tidak siap');
      const ready = await cdp.evaluate(
        'Boolean(window.__proof)', remaining);
      if (Date.now() > fixtureDeadline) {
        throw new Error('fixture tidak siap');
      }
      if (ready) break;
      const err = await cdp.evaluate('window.__proofError ?? null',
        Math.max(1, fixtureDeadline - Date.now()));
      if (err) throw new Error(`fixture error: ${err}`);
      await new Promise((r) => setTimeout(r, 250));
    }
    const measure = async () => JSON.parse(await cdp.evaluate(
      'window.__proof.measure().then((m) => JSON.stringify(m))'));
    const click = async ({ x, y }) => {
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mousePressed', x, y, button: 'left', clickCount: 1,
      });
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased', x, y, button: 'left', clickCount: 1,
      });
      await new Promise((r) => setTimeout(r, 200));
    };
    const initial = await measure();
    await click(initial.pill.center);
    const expanded = await measure();
    // Pill hanya expand kartu HUD; checklist dibuka toggle
    // terpisah "Tugas: Buka" (state gate55).
    await new Promise((r) => setTimeout(r, 350));
    await click(expanded.toggle.center);
    const panelOpen = await measure();
    await new Promise((r) => setTimeout(r, 350));
    await click(panelOpen.kecilkan.center);
    const collapsed = await measure();
    console.log(JSON.stringify(
      { label, initial, expanded, panelOpen, collapsed }, null, 2));
    return { initial, expanded, panelOpen, collapsed };
  } finally {
    cdp?.close();
    if (child.exitCode === null && child.signalCode === null) {
      const waitBounded = (ms) => Promise.race([
        childExited.then(() => true),
        new Promise((r) => setTimeout(() => r(false), ms)),
      ]);
      child.kill();
      if (!await waitBounded(5_000)) {
        child.kill('SIGKILL');
        await waitBounded(5_000);
      }
    }
    await rm(profileDir, { recursive: true, force: true });
  }
}

try {
  await build({
    configFile: false,
    root,
    logLevel: 'warn',
    build: {
      outDir,
      emptyOutDir: true,
      lib: {
        entry: resolve(root, 'tools/fixtures/tugas-proof-entry.ts'),
        formats: ['es'],
        name: 'TugasProof',
        fileName: () => 'proof.js',
      },
    },
  });
  await writeFile(join(outDir, 'proof.html'),
    '<!doctype html><meta charset="utf-8"><body style="margin:0">'
    + '<script type="module" src="./proof.js"></script></body>');
  server = createServer(async (req, res) => {
    const name = (req.url ?? '/').split('?')[0].replace(/^\//, '')
      || 'proof.html';
    if (name.includes('/') || name.includes('..')) {
      res.writeHead(404); res.end(); return;
    }
    try {
      const body = await readFile(join(outDir, name));
      res.writeHead(200, {
        'content-type': name.endsWith('.html')
          ? 'text/html' : 'text/javascript',
      });
      res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const pageUrl = `http://127.0.0.1:${server.address().port}/proof.html`;

  const coldRunRetry = async (label) => {
    try { return await coldRun(pageUrl, label); } catch (e) {
      if (!/DevTools port timeout|CDP .*timeout|CDP websocket|fixture tidak siap/.test(String(e))) throw e;
      console.log(`${label} timeout/CDP putus, retry sekali`);
      return coldRun(pageUrl, label);
    }
  };
  const runs = [await coldRunRetry('run1'),
    await coldRunRetry('run2')];
  const EXPECTED_ROWS = ['[>] Rumah Merah', '[ ] Rumah Hijau',
    '[ ] Rumah Biru', '[ ] Rumah Kuning', '[ ] Rumah Ungu',
    '[ ] Rumah Oranye', '[ ] Rumah Pink', '[ ] Rumah Toska'];
  // Hanya label House1-House8; textContent parent scroll
  // menggabungkan anak dan ikut match regex (Astra PR191).
  const rows = (m) => (m.checklistRows ?? [])
    .filter((t) => /^\[[ x>]\] Rumah /.test(t));
  runs.forEach(({ initial, expanded, panelOpen, collapsed }, i) => {
    const p = `run${i + 1}`;
    check(`${p} awal: pill Tugas terlihat, Kecilkan sembunyi`,
      initial.pill.visible && /Tugas/.test(initial.pill.text ?? '')
      && !initial.kecilkan.visible
      && initial.hudCardTransparency === 1);
    check(`${p} klik pill asli -> kartu expand, panel masih tutup`,
      expanded.kecilkan.visible && !expanded.pill.visible
      && expanded.hudCardTransparency !== 1
      && expanded.toggle.visible
      && /Tugas: Buka/.test(expanded.toggle.text ?? '')
      && !expanded.panel.visible);
    check(`${p} klik Tugas: Buka -> panel + 8 baris rumah persis`,
      panelOpen.panel.visible
      && /Tugas: Tutup/.test(panelOpen.toggle.text ?? '')
      && JSON.stringify(rows(panelOpen))
        === JSON.stringify(EXPECTED_ROWS));
    check(`${p} klik Kecilkan asli -> pill kembali`,
      collapsed.pill.visible && !collapsed.kecilkan.visible
      && collapsed.hudCardTransparency === 1
      && !collapsed.panel.visible && rows(collapsed).length === 0);
    check(`${p} tanpa error script / telemetry tier3`,
      [initial, expanded, panelOpen, collapsed]
        .every((m) => m.errors.length === 0 && m.telemetryTier3 === 0));
  });
  const normalize = (run) => JSON.stringify(run, (k, v) =>
    (k === 'center' || k === 'hitId' ? undefined : v));
  check('2 cold run: state HUD identik',
    normalize(runs[0]) === normalize(runs[1]));
  if (failures.length > 0) {
    console.error(`GAGAL: ${failures.join('; ')}`);
    process.exitCode = 1;
  } else {
    console.log('tugas browser proof OK (2 cold run)');
  }
} finally {
  if (server) await new Promise((r) => server.close(r));
  await rm(outDir, { recursive: true, force: true });
}
