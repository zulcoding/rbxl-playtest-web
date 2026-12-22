#!/usr/bin/env node
/**
 * Bukti browser slice89: fixture first-action slice88 di
 * Chromium asli. Klik mouse CDP (Input.dispatchMouseEvent,
 * hit-test browser sungguhan) pada tombol -> Activated Luau
 * -> READY 1; klik di counter (luar tombol) diam; klik
 * kedua -> READY 2; reload halaman -> READY 0.
 * Bukan bukti paritas Studio/GPU/sentuh/game asli.
 * Pakai: npm run proof:first-action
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

const root = fileURLToPath(new URL('..', import.meta.url));
const chromium = findChromium();
if (!chromium) {
  console.error('Chromium tidak ditemukan (ROPLAY_MCP_CHROMIUM)');
  process.exit(2);
}

const outDir = await mkdtemp(join(tmpdir(), 'roplay-first-action-'));
const profileDir = await mkdtemp(join(tmpdir(), 'roplay-profile-'));
let child;
let childExited;
let cdp;
let server;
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
          root, 'tools/fixtures/first-action-proof-entry.ts'),
        formats: ['es'],
        name: 'FirstActionProof',
        fileName: () => 'proof.js',
      },
    },
  });
  const html = '<!doctype html><meta charset="utf-8">'
    + '<body style="margin:0">'
    + '<script type="module" src="./proof.js"></script></body>';
  const htmlPath = join(outDir, 'proof.html');
  await writeFile(htmlPath, html);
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

  child = spawn(chromium, [
    '--headless=new', '--no-sandbox', '--disable-gpu',
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0', '--no-first-run',
    '--disable-dev-shm-usage', '--window-size=1300,760',
    `--user-data-dir=${profileDir}`,
    pageUrl,
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  // Lacak exit sejak spawn: child signal-terminated punya
  // exitCode null + signalCode terisi, dan event 'exit'
  // tidak akan fired lagi untuk listener yang telat.
  childExited = new Promise((r) => child.once(
    'exit', (code, signal) => r({ code, signal })));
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
  const waitProof = async () => {
    for (let i = 0; i < 100; i++) {
      if (await cdp.evaluate('Boolean(window.__proof)')) return;
      const err = await cdp.evaluate('window.__proofError ?? null');
      if (err) throw new Error(`fixture error: ${err}`);
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('fixture tidak siap');
  };
  await waitProof();
  // Hook uji cleanup (Dot PR162 R2): signal-terminate
  // Chromium disposable ini di tengah proof, lalu gagal.
  // finally wajib tetap membersihkan tmp/profile.
  const killSignal = process.env.ROPLAY_PROOF_SIGNAL_CHILD;
  if (killSignal) {
    console.error(`proof dirs: ${outDir} ${profileDir}`);
    child.kill(killSignal);
    await childExited;
    throw new Error(`child di-signal ${killSignal} (uji cleanup)`);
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
    await new Promise((r) => setTimeout(r, 150));
  };

  const before = await measure();
  await click(before.buttonCenter);
  const once = await measure();
  await click(once.counterCenter);
  const outside = await measure();
  await click(outside.buttonCenter);
  const twice = await measure();
  await cdp.send('Page.reload', { ignoreCache: true });
  await new Promise((r) => setTimeout(r, 300));
  await waitProof();
  const reloaded = await measure();
  console.log(JSON.stringify(
    { before, once, outside, twice, reloaded }, null, 2));

  const failures = [];
  const check = (name, ok) => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
    if (!ok) failures.push(name);
  };
  check('muat: READY 0, hit-test tombol = ActionButton',
    before.text === 'READY 0'
      && before.hitAtButton === before.buttonId);
  check('klik mouse asli 1 -> READY 1 + warna berubah',
    once.text === 'READY 1' && once.bg !== before.bg);
  check('klik di luar tombol -> diam',
    outside.text === 'READY 1' && outside.bg === once.bg);
  check('klik mouse asli 2 -> READY 2 + warna berubah',
    twice.text === 'READY 2' && twice.bg !== once.bg);
  check('reload browser -> READY 0',
    reloaded.text === 'READY 0');
  check('tanpa error fixture tertangkap (bukan semua runtime)',
    [before, once, outside, twice, reloaded]
      .every((m) => m.errors.length === 0));
  if (failures.length > 0) {
    console.error(`GAGAL: ${failures.join('; ')}`);
    process.exitCode = 1;
  } else {
    console.log('first-action browser proof OK');
  }
} finally {
  cdp?.close();
  if (server) await new Promise((r) => server.close(r));
  if (child && child.exitCode === null
    && child.signalCode === null) {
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
  await rm(outDir, { recursive: true, force: true });
  await rm(profileDir, { recursive: true, force: true });
}
