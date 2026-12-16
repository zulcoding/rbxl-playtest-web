#!/usr/bin/env node
/**
 * Bukti piksel R15 + player bundle clothing (ADR-0045): fixture
 * player StarterCharacter R15 (Shirt/Pants/Graphic/Accessory/
 * wajah aset lokal) di tengah, NPC R6 kiri layar (x=+4), NPC
 * R15 kanan layar (x=-4),
 * dirender Chromium headless SwiftShader kamera depan sama di
 * enam capture berlabel (file r15-<label>.png, label yang sama
 * di report.json shots.<label>.file):
 *   gameplay        gameplay-hud, avatar player tampil
 *   noFace          gameplay-hud, bundle tanpa Decal wajah
 *   clean           clean-geometry, avatar sembunyi
 *   cleanAvatar     clean-geometry&avatar=1 override tampil
 *   gameplayNoAvatar gameplay-hud&avatar=0 override sembunyi
 *   cleanLabels     clean-labels, avatar sembunyi
 * plus toggleOff/toggleOn: avatar dimatikan/dinyalakan lagi di
 * instance yang sama tanpa reload sesudah capture gameplay.
 * Asersi piksel: probe dada/kepala/kaki/topi player berubah
 * besar antara tampil/sembunyi, probe NPC tetap; warna shirt
 * biru, pants teal, topi merah terbaca. State capture mengikat
 * avatarRig R15 15 part + visibilitas per mode. Benchmark
 * measureFps (SwiftShader, bukan GPU asli). Laporan mengikat
 * git HEAD + digest seperti proof lain; --skip-build/tree
 * dirty = unverified.
 *
 * Pakai: npm run proof:r15-player [-- --out <dir>] [--skip-build]
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { CdpClient, findChromium } from './mcp/roplayMcp.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const { values } = parseArgs({ options: {
  out: { type: 'string', default: '/tmp/roplay-r15-player' },
  'skip-build': { type: 'boolean', default: false },
} });
const out = resolve(values.out);
await mkdir(out, { recursive: true });
const proofLock = await open(join(out, '.proof.lock'), 'wx')
  .catch(() => { throw new Error(`proof lain memakai --out ${out}`); });
let proofChild; let proofProfile; let proofServer; let proofCdp;
let proofLockReleased = false;
const releaseProofLock = () => {
  if (proofLockReleased) return;
  proofLockReleased = true;
  rmSync(join(out, '.proof.lock'), { force: true });
};
process.on('exit', releaseProofLock);
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    proofCdp?.close();
    proofChild?.kill('SIGTERM');
    proofServer?.close();
    if (proofProfile) rmSync(proofProfile, { recursive: true, force: true });
    releaseProofLock();
    process.exit(1);
  });
}
// Artefak shot run sebelumnya dibuang dulu: direktori --out
// yang dipakai ulang tidak boleh menyisakan PNG berlabel lama
// yang terbaca sebagai hasil run ini (Dot PR75 P3).
for (const label of ['gameplay', 'noFace', 'clean', 'cleanAvatar',
  'gameplayNoAvatar', 'cleanLabels', 'toggleOff', 'toggleOn']) {
  await rm(join(out, `r15-${label}.png`), { force: true });
}
await writeFile(join(out, 'report.json'),
  `${JSON.stringify({ status: 'running' }, null, 2)}\n`);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

// Snapshot HEAD+status SEBELUM build dan sesudahnya: label
// verified hanya bila tree bersih (termasuk untracked, kecuali
// symlink node_modules worktree) di kedua sisi build dan HEAD
// tidak bergerak — dist tidak bisa dilabeli berasal dari HEAD
// padahal dibangun dari perubahan lokal yang lalu dikembalikan.
const nodeModulesIsSymlink = await lstat(join(root, 'node_modules'))
  .then((st) => st.isSymbolicLink()).catch(() => false);
const gitStatus = () => {
  // skip-worktree/assume-unchanged menyembunyikan edit lokal dari
  // status: file build bertanda itu membatalkan label verified.
  const flagged = git('ls-files', '-v', '--', 'src', 'index.html',
    'package.json', 'package-lock.json', 'vite.config.ts', 'tsconfig.json',
    'tools/r15-player-proof.mjs', 'tools/mcp/roplayMcp.mjs', 'test/fixtures')
    .split('\n').filter((line) => /^[a-zS] /.test(line));
  const status = git('status', '--porcelain', '--untracked-files=all')
    .split('\n').filter((line) => line
      && !(nodeModulesIsSymlink && line === '?? node_modules'))
    .join('\n');
  return [status, ...flagged].filter(Boolean).join('\n');
};
const headBefore = git('rev-parse', 'HEAD');
const statusBefore = gitStatus();
async function readBuffers(entries) {
  const buffers = new Map();
  for (const [label, path] of entries) {
    buffers.set(label, await readFile(path));
  }
  return buffers;
}
function digestBuffers(buffers) {
  const hash = createHash('sha256');
  for (const label of [...buffers.keys()].sort()) {
    hash.update(label); hash.update('\0');
    hash.update(buffers.get(label)); hash.update('\0');
  }
  return hash.digest('hex');
}
const sourcePaths = ['src', 'index.html', 'package.json',
  'package-lock.json', 'vite.config.ts',
  'tsconfig.json', 'tools/r15-player-proof.mjs',
  'tools/mcp/roplayMcp.mjs',
  'test/fixtures/r15-player-bundle.json', 'test/fixtures/assets-local'];
const snapshotSource = async () => {
  const files = [...new Set([
    ...git('ls-files', '-z', '--', ...sourcePaths).split('\0'),
    ...git('ls-files', '-z', '--others', '--exclude-standard', '--', ...sourcePaths).split('\0'),
  ].filter(Boolean))].sort();
  return readBuffers(files.map((f) => [f, join(root, f)]));
};
const sourceDigestBefore = digestBuffers(await snapshotSource());
const ignoredSource = git('ls-files', '-z', '--others', '-i',
  '--exclude-standard', '--', ...sourcePaths).split('\0').filter(Boolean);
if (!values['skip-build']) {
  try {
    execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit' });
  } catch (err) {
    await writeFile(join(out, 'report.json'), `${JSON.stringify({
      status: 'failed', stage: 'build',
      gitHead: headBefore, gitTrackedDirty: statusBefore !== '',
      proofMode: 'build-failed-unverified',
      error: String(err?.message ?? err),
    }, null, 2)}\n`).catch(() => {});
    throw err;
  }
}
const gitHead = git('rev-parse', 'HEAD');
let gitTrackedDirty = statusBefore !== '' || gitStatus() !== ''
  || gitHead !== headBefore;
const sourceBytes = await snapshotSource();
const sourceDigest = digestBuffers(sourceBytes);
const ignoredAfter = git('ls-files', '-z', '--others', '-i',
  '--exclude-standard', '--', ...sourcePaths).split('\0').filter(Boolean);
if (sourceDigest !== sourceDigestBefore || ignoredSource.length > 0
  || ignoredAfter.length > 0) gitTrackedDirty = true;
async function listDist(dir) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
  if (!entries) return [];
  const files = [];
  for (const e of entries) {
    const path = join(dir, e.name);
    if (e.isDirectory()) files.push(...await listDist(path));
    else if (e.isFile()) files.push(path);
  }
  return files;
}
const distFiles = (await listDist(join(root, 'dist'))).sort();
if (distFiles.length === 0) {
  await writeFile(join(out, 'report.json'), `${JSON.stringify({
    status: 'failed', stage: 'preflight',
    gitHead, gitTrackedDirty, sourceDigest,
    proofMode: 'preflight-failed-unverified',
    error: 'dist kosong/tidak ada; jalankan tanpa --skip-build dulu',
  }, null, 2)}\n`).catch(() => {});
  throw new Error('dist kosong/tidak ada; jalankan tanpa --skip-build dulu');
}
const distBytes = await readBuffers(
  distFiles.map((f) => [relative(join(root, 'dist'), f), f]));
const distDigest = digestBuffers(distBytes);
// Cek ulang sesudah buffer dibaca: edit di antara status
// pascabuild dan pembacaan buffer membatalkan label verified.
if (gitStatus() !== '' || git('rev-parse', 'HEAD') !== headBefore) {
  gitTrackedDirty = true;
}
// Dependensi build harus instalasi nyata sesuai lockfile:
// node_modules symlink worktree lain / versi Vite menyimpang
// membatalkan label verified.
let depsVerified = false;
try {
  const lock = JSON.parse(sourceBytes.get('package-lock.json').toString('utf8'));
  const vitePkg = JSON.parse(await readFile(
    join(root, 'node_modules/vite/package.json'), 'utf8'));
  const pkgJson = JSON.parse(sourceBytes.get('package.json').toString('utf8'));
  const directDeps = {
    ...pkgJson.dependencies, ...pkgJson.devDependencies,
  };
  depsVerified = !nodeModulesIsSymlink;
  for (const name of Object.keys(directDeps)) {
    const installed = JSON.parse(await readFile(
      join(root, 'node_modules', name, 'package.json'), 'utf8'));
    if (installed.version
      !== lock.packages[`node_modules/${name}`]?.version) {
      depsVerified = false;
    }
  }
} catch { depsVerified = false; }
const directDepsVersionMatched = !values['skip-build'] && !gitTrackedDirty
  && depsVerified;
const proofMode = values['skip-build'] ? 'skip-build-unverified'
  : gitTrackedDirty ? 'build-working-tree-unverified'
    : depsVerified ? 'build-head-deps-version-matched' : 'build-deps-unverified';
const unverifiedReason = directDepsVersionMatched ? null
  : values['skip-build']
    ? '--skip-build: dist yang ada bisa basi, tidak terbukti berasal dari HEAD'
    : gitTrackedDirty
      ? 'working tree tracked dirty: dist dibangun dari working tree, bukan HEAD'
      : 'dependensi build tidak terverifikasi terhadap lockfile';
if (!directDepsVersionMatched) {
  console.log(`UNVERIFIED (${proofMode}): ${unverifiedReason}`);
  console.log(`  sourceDigest=${sourceDigest} distDigest=${distDigest}`);
}
const fixture = sourceBytes.get('test/fixtures/r15-player-bundle.json');
// Varian kontrol wajah: StarterCharacter tanpa Decal wajah
// (wajah prosedural) untuk membedakan decal authored.
const noFaceBundle = (() => {
  const bundle = JSON.parse(fixture.toString('utf8'));
  bundle.instances = bundle.instances.filter(
    (i) => i.id !== 'starter-character-face');
  return Buffer.from(JSON.stringify(bundle));
})();
// Aset lokal dari buffer source yang sama dengan yang di-hash.
const assetBytes = new Map();
for (const [label, bytes] of sourceBytes) {
  if (label.startsWith('test/fixtures/assets-local/')) {
    assetBytes.set(label.slice('test/fixtures/assets-local/'.length), bytes);
  }
}
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png',
  '.obj': 'text/plain' };
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/r15-bundle.json' || path === '/r15-noface-bundle.json') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(path === '/r15-bundle.json' ? fixture : noFaceBundle);
      return;
    }
    if (path.startsWith('/test/fixtures/assets-local/')) {
      const name = path.slice('/test/fixtures/assets-local/'.length);
      const bytes = assetBytes.get(name);
      if (!bytes) throw new Error('bad path');
      res.writeHead(200, { 'Content-Type': types[extname(name)] ?? 'application/octet-stream',
        'Cache-Control': 'no-store' }).end(bytes);
      return;
    }
    const file = path === '/' ? 'index.html' : path.slice(1);
    const bytes = distBytes.get(file);
    if (!bytes) throw new Error('bad path');
    res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store' }).end(bytes);
  } catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const executable = findChromium(process.env.ROPLAY_MCP_CHROMIUM);
if (!executable) {
  await writeFile(join(out, 'report.json'), `${JSON.stringify({
    status: 'failed', stage: 'preflight',
    gitHead, gitTrackedDirty, proofMode, directDepsVersionMatched,
    unverifiedReason, sourceDigest, distDigest,
    error: 'Chromium tidak ditemukan; set ROPLAY_MCP_CHROMIUM',
  }, null, 2)}\n`).catch(() => {});
  throw new Error('Chromium tidak ditemukan; set ROPLAY_MCP_CHROMIUM');
}
const profile = await mkdtemp(join(tmpdir(), 'roplay-r15-chromium-'));
proofProfile = profile; proofServer = server;
const child = spawn(executable, ['--headless=new', '--no-sandbox', '--disable-gpu-sandbox',
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage',
  '--no-first-run', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
  `--user-data-dir=${profile}`, '--window-size=960,640', 'about:blank'],
{ stdio: ['ignore', 'ignore', 'pipe'] });
proofChild = child;
child.on('error', (err) => { console.error(err); });

// Kamera depan (-Z menghadap +Z): wajah/dada player menghadap kamera.
const CAM = [0, 3.4, -13], LOOK = [0, 2.6, 0], FOV = 50, W = 960, H = 640;
const sub = (a, b) => a.map((v, i) => v - b[i]);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
const fwd = norm(sub(LOOK, CAM));
const right = norm(cross(fwd, [0, 1, 0]));
const up = cross(right, fwd);
function project(p) {
  const d = sub(p, CAM);
  const z = d.reduce((s, v, i) => s + v * fwd[i], 0);
  const x = d.reduce((s, v, i) => s + v * right[i], 0);
  const y = d.reduce((s, v, i) => s + v * up[i], 0);
  const t = Math.tan(FOV * Math.PI / 360);
  return [Math.round((x / (z * t * W / H) + 1) / 2 * W),
    Math.round((1 - y / (z * t)) / 2 * H)];
}

const ANALYZE = `(async (dataUrl, probes) => {
  const img = new Image();
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = dataUrl; });
  const canvas = document.createElement('canvas');
  canvas.width = img.width; canvas.height = img.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const px = ctx.getImageData(0, 0, img.width, img.height).data;
  const disc = ([cx, cy], r) => {
    const sums = [0, 0, 0]; let n = 0; let dark = 0; let yellow = 0;
    for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
      if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
      const i = (y * img.width + x) * 4;
      sums[0] += px[i]; sums[1] += px[i + 1]; sums[2] += px[i + 2]; n++;
      if (px[i] < 70 && px[i + 1] < 70 && px[i + 2] < 90) dark++;
      if (px[i] > 110 && px[i + 1] > 70 && px[i + 2] < 60 && px[i] > px[i + 2] + 60) yellow++;
    }
    return { rgb: sums.map((s) => s / n), n,
      darkFrac: dark / n, yellowFrac: yellow / n };
  };
  const out = {};
  for (const [name, probe] of Object.entries(probes)) out[name] = disc(probe.a, probe.r);
  return { width: img.width, height: img.height, probes: out };
})`;

let cdp;
try {
  const devtools = await new Promise((done, reject) => {
    let log = '';
    const timer = setTimeout(() => reject(new Error(`Chromium boot timeout: ${log}`)), 30_000);
    child.stderr.on('data', (chunk) => {
      log = (log + chunk).slice(-4096);
      const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(log);
      if (m) { clearTimeout(timer); done(`http://127.0.0.1:${m[1]}`); }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chromium exit ${code}: ${log}`));
    });
    child.once('error', (err) => { clearTimeout(timer); reject(err); });
  });
  const pages = await (await fetch(`${devtools}/json/list`)).json();
  cdp = proofCdp = new CdpClient(pages.find((p) => p.type === 'page').webSocketDebuggerUrl,
    { timeoutMs: 120_000 });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride',
    { width: W, height: H, deviceScaleFactor: 1, mobile: false });

  const probes = {
    playerChest: { a: project([0.35, 3.9, 0]), r: 6 },
    playerArm: { a: project([0.865, 4.2, 0]), r: 5 },
    playerHead: { a: project([0, 5.4, 0]), r: 16 },
    playerLeg: { a: project([0.32, 2.0, 0]), r: 6 },
    playerHat: { a: project([0, 6.15, 0]), r: 6 },
    npcR15Chest: { a: project([-4, 3.2, 0]), r: 8 },
    npcR6Chest: { a: project([4, 2.8, 0]), r: 8 },
    playerGraphic: { a: project([0, 4.0, 0]), r: 7 },
    ground: { a: project([2, 0, 3]), r: 8 },
    sky: { a: project([-8, 8, 10]), r: 10 },
  };
  const modes = {
    gameplay: 'mode=gameplay-hud',
    noFace: 'mode=gameplay-hud',
    clean: 'mode=clean-geometry',
    cleanAvatar: 'mode=clean-geometry&avatar=1',
    gameplayNoAvatar: 'mode=gameplay-hud&avatar=0',
    cleanLabels: 'mode=clean-labels',
  };
  const shots = {};
  for (const [label, modeParams] of Object.entries(modes)) {
    const bundlePath = label === 'noFace'
      ? '/r15-noface-bundle.json' : '/r15-bundle.json';
    const url = `${base}/?bundle=${encodeURIComponent(bundlePath)}`
      + `&capture=1&freecam=1&${modeParams}`
      + `&cam=${CAM.join(',')}&look=${LOOK.join(',')}&fov=${FOV}&quality=standard`;
    await cdp.send('Page.navigate', { url });
    const deadline = Date.now() + 120_000;
    for (;;) {
      const ready = await cdp.evaluate('document.body?.dataset.ready ?? null',
        10_000, { fatalTimeout: false }).catch(() => null);
      if (ready === '1') break;
      if (ready === 'error') throw new Error(`RoPlay gagal load ${label}`);
      if (Date.now() > deadline) throw new Error(`timeout menunggu ready ${label}`);
      await new Promise((r) => { setTimeout(r, 400); });
    }
    await cdp.evaluate(`window.__ROPLAY_CAPTURE__.setCamera({
      position: ${JSON.stringify(CAM)}, lookAt: ${JSON.stringify(LOOK)},
      fov: ${FOV}, shadows: true })`);
    await new Promise((r) => { setTimeout(r, 1000); });
    const { data } = await cdp.send('Page.captureScreenshot',
      { format: 'png', fromSurface: true, captureBeyondViewport: false });
    const png = Buffer.from(data, 'base64');
    await mkdir(out, { recursive: true });
    await writeFile(join(out, `r15-${label}.png`), png);
    const stats = await cdp.evaluate(
      `${ANALYZE}(${JSON.stringify(`data:image/png;base64,${data}`)}, ${JSON.stringify(probes)})`);
    const state = await cdp.evaluate('window.__ROPLAY_CAPTURE__.getState()');
    shots[label] = {
      file: `r15-${label}.png`, pngSha256: sha256(png), ...stats,
      avatarRig: state.avatarRig, playerRigType: state.playerRigType,
      captureMode: state.captureMode, avatarLayer: state.avatar,
      renderStats: state.renderStats,
    };
    if (label === 'gameplay') {
      shots[label].bench = await cdp.evaluate(
        'window.__ROPLAY_CAPTURE__.measureFps({ warmupFrames: 3, sampleFrames: 12 })');
      // Restorasi instance yang sama tanpa reload: avatar off
      // lalu on lagi lewat setCamera per-shot.
      for (const [toggleLabel, avatar] of [['toggleOff', false], ['toggleOn', null]]) {
        await cdp.evaluate(`window.__ROPLAY_CAPTURE__.setCamera({
          position: ${JSON.stringify(CAM)}, lookAt: ${JSON.stringify(LOOK)},
          fov: ${FOV}, shadows: true${avatar === null ? '' : `, avatar: ${avatar}`} })`);
        await new Promise((r) => { setTimeout(r, 600); });
        const shotData = await cdp.send('Page.captureScreenshot',
          { format: 'png', fromSurface: true, captureBeyondViewport: false });
        const togglePng = Buffer.from(shotData.data, 'base64');
        await writeFile(join(out, `r15-${toggleLabel}.png`), togglePng);
        const toggleStats = await cdp.evaluate(
          `${ANALYZE}(${JSON.stringify(`data:image/png;base64,${shotData.data}`)}, ${JSON.stringify(probes)})`);
        const toggleState = await cdp.evaluate(
          'window.__ROPLAY_CAPTURE__.getState()');
        shots[toggleLabel] = {
          file: `r15-${toggleLabel}.png`,
          pngSha256: sha256(togglePng), ...toggleStats,
          avatarRig: toggleState.avatarRig,
          playerRigType: toggleState.playerRigType,
          captureMode: toggleState.captureMode,
          avatarLayer: toggleState.avatar,
          renderStats: toggleState.renderStats,
        };
      }
    }
  }
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const rgb = (shot, probe) => shots[shot].probes[probe].rgb;
  const fmt = (v) => v.map((n) => n.toFixed(0)).join(',');
  const assertions = [
    ['state: playerRigType R15 + avatarRig 15 part di semua mode',
      Object.values(shots).every((s) => s.playerRigType === 'R15'
        && s.avatarRig.rigType === 'R15' && s.avatarRig.parts.length === 15),
      JSON.stringify(Object.fromEntries(Object.entries(shots)
        .map(([k, s]) => [k, s.avatarRig])))],
    ['state: visibilitas avatar per mode + override',
      shots.gameplay.avatarRig.visible === true
        && shots.clean.avatarRig.visible === false
        && shots.cleanAvatar.avatarRig.visible === true
        && shots.gameplayNoAvatar.avatarRig.visible === false
        && shots.cleanLabels.avatarRig.visible === false,
      `gameplay=${shots.gameplay.avatarRig.visible} clean=${shots.clean.avatarRig.visible} cleanAvatar=${shots.cleanAvatar.avatarRig.visible} gameplayNoAvatar=${shots.gameplayNoAvatar.avatarRig.visible} cleanLabels=${shots.cleanLabels.avatarRig.visible}`],
    ['piksel dada player: tampil (gameplay) jauh dari sembunyi (clean)',
      dist(rgb('gameplay', 'playerChest'), rgb('clean', 'playerChest')) > 40,
      `gameplay rgb=${fmt(rgb('gameplay', 'playerChest'))} clean rgb=${fmt(rgb('clean', 'playerChest'))}`],
    ['piksel kepala+topi player hilang di clean',
      dist(rgb('gameplay', 'playerHead'), rgb('clean', 'playerHead')) > 30
        && dist(rgb('gameplay', 'playerHat'), rgb('clean', 'playerHat')) > 30,
      `head gameplay=${fmt(rgb('gameplay', 'playerHead'))} clean=${fmt(rgb('clean', 'playerHead'))}; hat gameplay=${fmt(rgb('gameplay', 'playerHat'))} clean=${fmt(rgb('clean', 'playerHat'))}`],
    ['override avatar=1 di clean memunculkan player lagi',
      dist(rgb('cleanAvatar', 'playerChest'), rgb('gameplay', 'playerChest')) < 25
        && dist(rgb('cleanAvatar', 'playerChest'), rgb('clean', 'playerChest')) > 40,
      `cleanAvatar rgb=${fmt(rgb('cleanAvatar', 'playerChest'))}`],
    ['override avatar=0 di gameplay menyembunyikan player',
      dist(rgb('gameplayNoAvatar', 'playerChest'), rgb('clean', 'playerChest')) < 25,
      `gameplayNoAvatar rgb=${fmt(rgb('gameplayNoAvatar', 'playerChest'))} clean rgb=${fmt(rgb('clean', 'playerChest'))}`],
    ['NPC R15 + R6 tetap tampil di semua mode',
      ['clean', 'cleanAvatar', 'gameplayNoAvatar'].every((label) =>
        dist(rgb(label, 'npcR15Chest'), rgb('gameplay', 'npcR15Chest')) < 25
        && dist(rgb(label, 'npcR6Chest'), rgb('gameplay', 'npcR6Chest')) < 25),
      `npcR15 gameplay=${fmt(rgb('gameplay', 'npcR15Chest'))} clean=${fmt(rgb('clean', 'npcR15Chest'))}; npcR6 gameplay=${fmt(rgb('gameplay', 'npcR6Chest'))} clean=${fmt(rgb('clean', 'npcR6Chest'))}`],
    ['NPC benar-benar hadir (kontrol negatif vs langit), bukan hanya sama antar-shot',
      dist(rgb('gameplay', 'npcR15Chest'), rgb('gameplay', 'sky')) > 40
        && dist(rgb('gameplay', 'npcR6Chest'), rgb('gameplay', 'sky')) > 40
        && shots.gameplay.probes.npcR15Chest.yellowFrac > 0.1
        && shots.gameplay.probes.npcR6Chest.yellowFrac > 0.1,
      `npcR15=${fmt(rgb('gameplay', 'npcR15Chest'))} npcR6=${fmt(rgb('gameplay', 'npcR6Chest'))} sky=${fmt(rgb('gameplay', 'sky'))}`],
    ['wajah + graphic player terbaca sebagai piksel gelap/kuning, hilang di clean',
      shots.gameplay.probes.playerHead.darkFrac > 0.02
        && shots.clean.probes.playerHead.darkFrac
          < shots.gameplay.probes.playerHead.darkFrac / 2
        && shots.gameplay.probes.playerGraphic.yellowFrac > 0.1
        && shots.clean.probes.playerGraphic.yellowFrac < 0.02,
      `head dark gameplay=${shots.gameplay.probes.playerHead.darkFrac.toFixed(3)} clean=${shots.clean.probes.playerHead.darkFrac.toFixed(3)}; graphic yellow gameplay=${shots.gameplay.probes.playerGraphic.yellowFrac.toFixed(3)} clean=${shots.clean.probes.playerGraphic.yellowFrac.toFixed(3)}`],
    ['toggle avatar off->on instance sama tanpa reload memulihkan player + asetnya',
      shots.toggleOff.avatarRig.visible === false
        && shots.toggleOn.avatarRig.visible === true
        && dist(rgb('toggleOff', 'playerChest'), rgb('clean', 'playerChest')) < 25
        && dist(rgb('toggleOff', 'playerHead'), rgb('clean', 'playerHead')) < 25
        && dist(rgb('toggleOff', 'playerHat'), rgb('clean', 'playerHat')) < 25
        && dist(rgb('cleanLabels', 'playerChest'), rgb('clean', 'playerChest')) < 25
        && dist(rgb('cleanLabels', 'playerHead'), rgb('clean', 'playerHead')) < 25
        && dist(rgb('cleanLabels', 'playerHat'), rgb('clean', 'playerHat')) < 25
        && dist(rgb('cleanLabels', 'npcR15Chest'), rgb('clean', 'npcR15Chest')) < 40
        && dist(rgb('cleanLabels', 'npcR6Chest'), rgb('clean', 'npcR6Chest')) < 40
        && dist(rgb('toggleOff', 'npcR15Chest'), rgb('gameplay', 'npcR15Chest')) < 40
        && dist(rgb('toggleOff', 'npcR6Chest'), rgb('gameplay', 'npcR6Chest')) < 40
        && dist(rgb('toggleOn', 'npcR15Chest'), rgb('gameplay', 'npcR15Chest')) < 40
        && dist(rgb('toggleOn', 'npcR6Chest'), rgb('gameplay', 'npcR6Chest')) < 40
        && dist(rgb('toggleOn', 'playerChest'), rgb('gameplay', 'playerChest')) < 25
        && shots.toggleOn.probes.playerHead.darkFrac > 0.02
        && dist(rgb('toggleOn', 'playerHead'), rgb('gameplay', 'playerHead')) < 15
        && dist(rgb('toggleOn', 'playerHead'), rgb('noFace', 'playerHead')) > 10
        && shots.toggleOn.probes.playerGraphic.yellowFrac > 0.1
        && dist(rgb('toggleOn', 'playerHat'), rgb('gameplay', 'playerHat')) < 25,
      `toggleOff=${fmt(rgb('toggleOff', 'playerChest'))} toggleOn=${fmt(rgb('toggleOn', 'playerChest'))} headDark=${shots.toggleOn.probes.playerHead.darkFrac.toFixed(3)} graphicYellow=${shots.toggleOn.probes.playerGraphic.yellowFrac.toFixed(3)}`],
    ['wajah authored berbeda dari fallback prosedural (kontrol tanpa decal)',
      dist(rgb('gameplay', 'playerHead'), rgb('noFace', 'playerHead')) > 10
        || Math.abs(shots.gameplay.probes.playerHead.darkFrac
          - shots.noFace.probes.playerHead.darkFrac) > 0.05,
      `authored=${fmt(rgb('gameplay', 'playerHead'))} dark=${shots.gameplay.probes.playerHead.darkFrac.toFixed(3)}; prosedural=${fmt(rgb('noFace', 'playerHead'))} dark=${shots.noFace.probes.playerHead.darkFrac.toFixed(3)}`],
    ['warna pakaian player terbaca: shirt merah/biru, pants teal, topi merah, kepala kuning',
      rgb('gameplay', 'playerChest')[0] > rgb('gameplay', 'playerChest')[2] + 20
        && rgb('gameplay', 'playerArm')[2] > rgb('gameplay', 'playerArm')[0] + 20
        && rgb('gameplay', 'playerLeg')[1] > rgb('gameplay', 'playerLeg')[0] + 15
        && rgb('gameplay', 'playerHat')[0] > rgb('gameplay', 'playerHat')[1] + 30
        && rgb('gameplay', 'playerHead')[0] > 80
        && rgb('gameplay', 'playerHead')[1] > 80
        && rgb('gameplay', 'playerHead')[2] < 60,
      `chest=${fmt(rgb('gameplay', 'playerChest'))} arm=${fmt(rgb('gameplay', 'playerArm'))} leg=${fmt(rgb('gameplay', 'playerLeg'))} hat=${fmt(rgb('gameplay', 'playerHat'))} head=${fmt(rgb('gameplay', 'playerHead'))}`],
  ];
  const assertionCounts = {
    passed: assertions.filter(([, pass]) => pass).length,
    total: assertions.length,
  };
  const assertionsPassed = assertionCounts.passed === assertionCounts.total;
  const report = {
    // Label artefak: run selesai tapi asersi gagal bukan
    // 'complete' — status + assertionsPassed membedakannya
    // dari bukti lulus tanpa membaca daftar asersi (Dot PR75 P3).
    status: assertionsPassed ? 'complete' : 'failed-assertions',
    assertionsPassed,
    gitHead, gitTrackedDirty, proofMode, directDepsVersionMatched,
    unverifiedReason, sourceDigest, distDigest,
    bundleSha256: sha256(fixture),
    camera: { cam: CAM, look: LOOK, fov: FOV, viewport: [W, H] },
    probes, shots, assertionCounts,
    assertions: assertions.map(
      ([label, pass, detail]) => ({ label, pass, detail })),
  };
  await writeFile(join(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  for (const [label, pass, detail] of assertions) {
    console.log(`${pass ? 'PASS' : 'FAIL'} ${label}: ${detail}`);
  }
  console.log(`assertions ${assertionCounts.passed}/${assertionCounts.total} PASS`);
  console.log(`bench SwiftShader gameplay: ${JSON.stringify(shots.gameplay.bench)}`);
  console.log(`HEAD ${report.gitHead}${report.gitTrackedDirty ? ' (dirty)' : ''} mode=${proofMode}${directDepsVersionMatched ? '' : ' UNVERIFIED'} status=${report.status} artefak: ${out}`);
  if (assertions.some(([, pass]) => !pass)) process.exitCode = 1;
} catch (err) {
  await writeFile(join(out, 'report.json'), `${JSON.stringify({
    status: 'failed',
    gitHead, gitTrackedDirty, proofMode, directDepsVersionMatched,
    unverifiedReason, sourceDigest, distDigest,
    error: String(err?.message ?? err),
  }, null, 2)}\n`).catch(() => {});
  throw err;
} finally {
  cdp?.close();
  child.kill('SIGTERM');
  server.close();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
