#!/usr/bin/env node
/**
 * Bukti piksel slice9 (ADR-0046): occlusion Banten + aerial fog.
 * Fixture aerial-banten-bundle: papan gerbang bertumpuk rotated
 * yaw 35 derajat (AABB papan depan menutup sinar ke anchor papan
 * utama, OBB tidak) + papan zona tersebar span ~600 stud.
 * Shot berlabel (file aerial-<label>.png = report shots.<label>.file):
 *   bantenDom          worldGui=dom clean-labels target papan utama
 *   banten3d           worldGui 3D default, kamera sama
 *   aerialFogOn        top-down jarak >950 fog=on (kontrol washed)
 *   aerialFogOff       kamera sama fog=off
 *   aerialScaleOverlay aerial=1 (fog scale + chip nama overlay)
 * Asersi state+piksel; benchmark measureFps SwiftShader (bukan
 * GPU asli). Laporan mengikat git HEAD + digest seperti proof
 * lain; --skip-build/tree dirty = unverified.
 *
 * Pakai: npm run proof:aerial-occlusion [-- --out <dir>] [--skip-build]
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
  out: { type: 'string', default: '/tmp/roplay-aerial-occlusion' },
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
for (const label of ['bantenDom', 'banten3d', 'aerialFogOn',
  'aerialFogOff', 'aerialScaleOverlay']) {
  await rm(join(out, `aerial-${label}.png`), { force: true });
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
    'tools/aerial-occlusion-proof.mjs', 'tools/mcp/roplayMcp.mjs', 'test/fixtures')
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
  'tsconfig.json', 'tools/aerial-occlusion-proof.mjs',
  'tools/mcp/roplayMcp.mjs',
  'test/fixtures/aerial-banten-bundle.json'];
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
const fixture = sourceBytes.get('test/fixtures/aerial-banten-bundle.json');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png',
  '.obj': 'text/plain' };
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/aerial-bundle.json') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(fixture);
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
const profile = await mkdtemp(join(tmpdir(), 'roplay-aerial-chromium-'));
proofProfile = profile; proofServer = server;
const W = 960, H = 640;
const child = spawn(executable, ['--headless=new', '--no-sandbox', '--disable-gpu-sandbox',
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage',
  '--no-first-run', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
  `--user-data-dir=${profile}`, `--window-size=${W},${H}`, 'about:blank'],
{ stdio: ['ignore', 'ignore', 'pipe'] });
proofChild = child;
child.on('error', (err) => { console.error(err); });

// Kamera Banten sama dengan regresi unit: sisi Back papan utama
// yaw 35 derajat, papan bertumpuk di kiri-depan.
const BANTEN_CAM = [7.9, 16, 46.1], BANTEN_LOOK = [0, 11, 0];
const BANTEN_BOARD = 'game/workspace/anjunganbanten/papangerbangbanten';
// Aerial top-down miring: jarak kamera ke pusat ~1164 stud,
// jauh di atas fogFar dasar 950 (kontrol fog-on washed).
const AERIAL_CAM = [0, 1150, 180], AERIAL_LOOK = [0, 0, 0];

const ANALYZE = `(async (dataUrl) => {
  const img = new Image();
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = dataUrl; });
  const canvas = document.createElement('canvas');
  canvas.width = img.width; canvas.height = img.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const px = ctx.getImageData(0, 0, img.width, img.height).data;
  const region = (x0, y0, x1, y1) => {
    const sums = [0, 0, 0]; const sq = [0, 0, 0]; let n = 0;
    let dark = 0; let yellow = 0; let sat = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * img.width + x) * 4;
      for (let c = 0; c < 3; c++) {
        sums[c] += px[i + c]; sq[c] += px[i + c] ** 2;
      }
      n++;
      if (px[i] < 70 && px[i + 1] < 70 && px[i + 2] < 90) dark++;
      if (px[i] > 110 && px[i + 1] > 70 && px[i + 2] < 60
        && px[i] > px[i + 2] + 60) yellow++;
      sat += Math.max(px[i], px[i + 1], px[i + 2])
        - Math.min(px[i], px[i + 1], px[i + 2]);
    }
    const rgb = sums.map((s) => s / n);
    const std = Math.sqrt(sq.reduce(
      (acc, s, c) => acc + Math.max(0, s / n - rgb[c] ** 2), 0) / 3);
    return { rgb, std, saturation: sat / n,
      darkFrac: dark / n, yellowFrac: yellow / n };
  };
  return {
    width: img.width, height: img.height,
    center: region(Math.floor(img.width * 0.35), Math.floor(img.height * 0.35),
      Math.floor(img.width * 0.65), Math.floor(img.height * 0.65)),
    frame: region(0, 0, img.width, img.height),
  };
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

  const shotSpecs = {
    bantenDom: {
      urlParams: '&worldGui=dom',
      spec: {
        position: BANTEN_CAM, lookAt: BANTEN_LOOK, fov: 50,
        mode: 'clean-labels', billboards: 'target',
        targetPath: BANTEN_BOARD, shadows: false,
      },
    },
    banten3d: {
      urlParams: '',
      spec: {
        position: BANTEN_CAM, lookAt: BANTEN_LOOK, fov: 50,
        mode: 'clean-labels', billboards: 'target',
        targetPath: BANTEN_BOARD, shadows: false,
      },
    },
    aerialFogOn: {
      urlParams: '',
      spec: {
        position: AERIAL_CAM, lookAt: AERIAL_LOOK, fov: 55,
        mode: 'clean-geometry', fog: 'on', shadows: false,
      },
    },
    aerialFogOff: {
      urlParams: '',
      spec: {
        position: AERIAL_CAM, lookAt: AERIAL_LOOK, fov: 55,
        mode: 'clean-geometry', fog: 'off', shadows: false,
      },
    },
    aerialScaleOverlay: {
      urlParams: '',
      spec: {
        position: AERIAL_CAM, lookAt: AERIAL_LOOK, fov: 55,
        aerial: true, shadows: false,
      },
    },
  };
  const shots = {};
  for (const [label, { urlParams, spec }] of Object.entries(shotSpecs)) {
    const url = `${base}/?bundle=${encodeURIComponent('/aerial-bundle.json')}`
      + `&capture=1&freecam=1${urlParams}`
      + `&cam=${spec.position.join(',')}&look=${spec.lookAt.join(',')}`
      + `&fov=${spec.fov}&quality=standard`;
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
    const state = await cdp.evaluate(
      `window.__ROPLAY_CAPTURE__.setCamera(${JSON.stringify(spec)})`);
    await new Promise((r) => { setTimeout(r, 800); });
    const overlap = await cdp.evaluate(
      'window.__ROPLAY_CAPTURE__.getOverlapReport()');
    const errors = await cdp.evaluate(
      'window.__ROPLAY_CAPTURE__.getErrors()');
    const { data } = await cdp.send('Page.captureScreenshot',
      { format: 'png', fromSurface: true, captureBeyondViewport: false });
    const png = Buffer.from(data, 'base64');
    await mkdir(out, { recursive: true });
    await writeFile(join(out, `aerial-${label}.png`), png);
    const stats = await cdp.evaluate(
      `${ANALYZE}(${JSON.stringify(`data:image/png;base64,${data}`)})`);
    shots[label] = {
      file: `aerial-${label}.png`, pngSha256: sha256(png), ...stats,
      overlap, scriptErrorCount: errors.scriptErrors.length,
      fog: state.fog, aerial: state.aerial,
      labelOverlay: state.labelOverlay, hud: state.hud,
      avatar: state.avatar, prompts: state.prompts,
      fogRange: state.fogRange, aerialLabels: state.aerialLabels,
      worldGui: state.worldGui, renderStats: state.renderStats,
    };
    if (label === 'aerialScaleOverlay') {
      shots[label].bench = await cdp.evaluate(
        'window.__ROPLAY_CAPTURE__.measureFps({ warmupFrames: 3, sampleFrames: 12 })');
    }
  }
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const fmt = (v) => v.map((n) => n.toFixed(0)).join(',');
  const overlayTexts = shots.aerialScaleOverlay.aerialLabels.labels
    .map((l) => l.text);
  const assertions = [
    ['Banten DOM: label papan utama visible (occlusion OBB, bukan AABB)',
      shots.bantenDom.overlap.visible >= 1
        && shots.bantenDom.overlap.labels.some(
          (l) => l.id.includes('papangerbangbanten')),
      `visible=${shots.bantenDom.overlap.visible} labels=${JSON.stringify(shots.bantenDom.overlap.labels.map((l) => l.id))}`],
    ['Banten 3D: sign visible di worldGui',
      shots.banten3d.worldGui.visible >= 1,
      `worldGui=${JSON.stringify(shots.banten3d.worldGui)}`],
    ['Banten piksel: papan gelap + teks kuning terbaca DOM & 3D',
      shots.bantenDom.center.darkFrac > 0.05
        && shots.bantenDom.center.yellowFrac > 0.001
        && shots.banten3d.center.darkFrac > 0.05
        && shots.banten3d.center.yellowFrac > 0.001,
      `dom dark=${shots.bantenDom.center.darkFrac.toFixed(3)} yellow=${shots.bantenDom.center.yellowFrac.toFixed(3)}; 3d dark=${shots.banten3d.center.darkFrac.toFixed(3)} yellow=${shots.banten3d.center.yellowFrac.toFixed(3)}`],
    ['aerial fog=on washed vs fog=off terbaca (kontrol)',
      // Pusat frame fog-on = warna fog murni (std ~0, peta
      // hilang); fog-off pusat berisi peta (std nyata).
      dist(shots.aerialFogOn.center.rgb, shots.aerialFogOff.center.rgb) > 25
        && shots.aerialFogOn.center.std < 1
        && shots.aerialFogOff.center.std > 8,
      `on rgb=${fmt(shots.aerialFogOn.center.rgb)} centerStd=${shots.aerialFogOn.center.std.toFixed(1)}; off rgb=${fmt(shots.aerialFogOff.center.rgb)} centerStd=${shots.aerialFogOff.center.std.toFixed(1)}`],
    ['aerial preset: fog scale + overlay on + hud/avatar/prompts off',
      shots.aerialScaleOverlay.fog === 'scale'
        && shots.aerialScaleOverlay.aerial === true
        && shots.aerialScaleOverlay.labelOverlay === true
        && shots.aerialScaleOverlay.hud === false
        && shots.aerialScaleOverlay.avatar === false
        && shots.aerialScaleOverlay.prompts === false
        && shots.aerialScaleOverlay.fogRange.far
          > shots.aerialScaleOverlay.fogRange.cameraDistance
        && shots.aerialScaleOverlay.fogRange.near
          < shots.aerialScaleOverlay.fogRange.cameraDistance,
      `fogRange=${JSON.stringify(shots.aerialScaleOverlay.fogRange)}`],
    ['label overlay aerial: >=3 nama zona terbaca state',
      shots.aerialScaleOverlay.aerialLabels.visible >= 3
        && ['BANTEN', 'BALI', 'JAWA BARAT', 'RIAU', 'SULAWESI']
          .filter((name) => overlayTexts.some(
            (t) => t.includes(name))).length >= 3,
      `visible=${shots.aerialScaleOverlay.aerialLabels.visible} texts=${JSON.stringify(overlayTexts)}`],
    ['aerial scale piksel terbaca seperti fog-off, bukan washed fog-on',
      shots.aerialScaleOverlay.center.std > 8
        && dist(shots.aerialScaleOverlay.center.rgb,
          shots.aerialFogOff.center.rgb) < 45,
      `scale rgb=${fmt(shots.aerialScaleOverlay.center.rgb)} centerStd=${shots.aerialScaleOverlay.center.std.toFixed(1)}; off rgb=${fmt(shots.aerialFogOff.center.rgb)}`],
    ['scriptErrors nol di semua shot + benchmark SwiftShader jalan',
      Object.values(shots).every((s) => s.scriptErrorCount === 0)
        && Number.isFinite(shots.aerialScaleOverlay.bench?.fpsMedian)
        && shots.aerialScaleOverlay.bench.fpsMedian > 0,
      `bench=${JSON.stringify(shots.aerialScaleOverlay.bench)}`],
  ];
  const assertionCounts = {
    passed: assertions.filter(([, pass]) => pass).length,
    total: assertions.length,
  };
  const assertionsPassed = assertionCounts.passed === assertionCounts.total;
  const report = {
    status: assertionsPassed ? 'complete' : 'failed-assertions',
    assertionsPassed,
    gitHead, gitTrackedDirty, proofMode, directDepsVersionMatched,
    unverifiedReason, sourceDigest, distDigest,
    bundleSha256: sha256(fixture),
    cameras: {
      banten: { cam: BANTEN_CAM, look: BANTEN_LOOK },
      aerial: { cam: AERIAL_CAM, look: AERIAL_LOOK },
      viewport: [W, H],
    },
    shots, assertionCounts,
    assertions: assertions.map(
      ([label, pass, detail]) => ({ label, pass, detail })),
  };
  await writeFile(join(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  for (const [label, pass, detail] of assertions) {
    console.log(`${pass ? 'PASS' : 'FAIL'} ${label}: ${detail}`);
  }
  console.log(`assertions ${assertionCounts.passed}/${assertionCounts.total} PASS`);
  console.log(`bench SwiftShader aerial: ${JSON.stringify(shots.aerialScaleOverlay.bench)}`);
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
