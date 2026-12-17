#!/usr/bin/env node
/**
 * Bukti slice 14 (ADR-0051), melalui build produksi dan capture
 * API: statistik audio lokal deterministik (loaded/playing/gain/
 * pan/mute capture) + screenshot scene. Kontrol memakai kamera/
 * geometri yang sama; hanya manifest aset sound diubah menjadi
 * placeholder (tanpa aset lokal). Benchmark = biaya render
 * SwiftShader (bukan GPU asli, bukan latensi audio).
 * Pakai: npm run proof:sound-local [-- --out <dir>] [--skip-build]
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { CdpClient, findChromium } from './mcp/roplayMcp.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const { values } = parseArgs({ options: {
  out: { type: 'string', default: '/tmp/roplay-sound-local' },
  'skip-build': { type: 'boolean', default: false },
} });
const out = resolve(values.out);
const fixturePath = 'test/fixtures/sound-local-bundle.json';
const sourcePaths = [fixturePath, 'tools/sound-local-proof.mjs', 'tools/fixtures/make-sound-local-fixture.mjs', 'test/fixtures/assets-local',
  'tools/mcp/roplayMcp.mjs', 'src', 'public', 'index.html', 'package.json', 'package-lock.json',
  'vite.config.ts', 'tsconfig.json', '.env', '.env.local', '.env.production', '.env.production.local'];
const W = 960, H = 640;
const benchmark = { warmupFrames: 3, sampleFrames: 12 };
const shotsSpecs = {
  overview: {
    camera: { position: [0, 5, 20], lookAt: [0, 5, -2], fov: 55 },
  },
};
const takes = [
  ['overview', 'overview', 'fixture'],
  ['no-local', 'overview', 'no-local'],
];
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const lines = (s) => s.split('\n').filter(Boolean);
const nul = (s) => s.split('\0').filter(Boolean);
const digest = (files) => {
  const hash = createHash('sha256');
  for (const name of [...files.keys()].sort()) {
    const bytes = files.get(name);
    hash.update(`${name}\0${bytes.length}\0`).update(bytes);
  }
  return hash.digest('hex');
};
const getHead = () => git('rev-parse', 'HEAD').trim();
const isSymlink = async (path) => (await lstat(join(root, path)).catch(() => null))?.isSymbolicLink() ?? false;
async function dirty() {
  const symlink = await isSymlink('node_modules');
  return lines(git('status', '--porcelain', '--untracked-files=all'))
    .some((line) => !(symlink && line === '?? node_modules'))
    || lines(git('ls-files', '-v', '--', ...sourcePaths)).some((line) => /^[a-zS] /.test(line))
    || nul(git('ls-files', '-z', '--others', '-i', '--exclude-standard', '--', ...sourcePaths)).length > 0;
}
const readFiles = async (base, names) => new Map(await Promise.all(names.map(async (p) =>
  [p, await readFile(join(base, p))])));
const snapshot = () => readFiles(root, [...new Set([
  ...nul(git('ls-files', '-z', '--', ...sourcePaths)),
  ...nul(git('ls-files', '-z', '--others', '--exclude-standard', '--', ...sourcePaths)),
])]);
async function versionsMatch(source) {
  if (await isSymlink('node_modules')) return false;
  try {
    const pkg = JSON.parse(source.get('package.json'));
    const lock = JSON.parse(source.get('package-lock.json'));
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
      const installed = JSON.parse(await readFile(join(root, 'node_modules', name, 'package.json')));
      if (installed.version !== lock.packages[`node_modules/${name}`]?.version) return false;
    }
    return true;
  } catch { return false; }
}

await mkdir(out, { recursive: true });
const lockPath = join(out, '.proof.lock');
const lock = await open(lockPath, 'wx').catch((err) => {
  if (err.code === 'EEXIST') throw new Error(`proof lain memakai --out ${out}`, { cause: err });
  throw err;
});
await lock.close();
let child, cdp, server, profile;
const release = () => rmSync(lockPath, { force: true });
process.once('exit', release);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  cdp?.close(); child?.kill('SIGTERM'); server?.close();
  if (profile) rmSync(profile, { recursive: true, force: true });
  process.exit(1);
});
const reportPath = join(out, 'report.json');
const report = { status: 'running', gitHead: getHead(), proofMode: 'running-unverified' };
const saveReport = () => writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);

try {
  await saveReport();
  for (const [label] of takes) await rm(join(out, `sound-local-${label}.png`), { force: true });
  const dirtyBefore = await dirty();
  const digestBefore = digest(await snapshot());
  // Node ≥22.12 membaca vite.config.ts langsung; jangan tulis config
  // sementara ke node_modules/.vite-temp (bisa symlink antar worktree).
  if (!values['skip-build']) {
    execFileSync('npm', ['run', 'build', '--', '--configLoader', 'native'], { cwd: root, stdio: 'inherit' });
  }
  const source = await snapshot();
  report.sourceDigest = digest(source);
  const worktreeChanged = async () => report.gitHead !== getHead() || await dirty();
  report.gitTrackedDirty = dirtyBefore || digestBefore !== report.sourceDigest || await worktreeChanged();
  const depsVerified = await versionsMatch(source);
  const distDir = join(root, 'dist');
  const dist = await readFiles(distDir, (await readdir(distDir, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(distDir.length + 1)));
  if (!dist.has('index.html')) throw new Error('dist/index.html tidak ada; jalankan tanpa --skip-build');
  report.distDigest = digest(dist);
  const fixture = source.get(fixturePath);
  report.bundleSha256 = sha256(fixture);
  const bundles = new Map([['fixture', fixture]]);
  {
    const bundle = JSON.parse(fixture);
    for (const asset of bundle.assets) {
      if (asset.kind === 'sound') { asset.placeholder = true; delete asset.localPath; }
    }
    bundles.set('no-local', Buffer.from(JSON.stringify(bundle)));
  }
  report.bundles = Object.fromEntries([...bundles].map(([name, bytes]) => [name, sha256(bytes)]));
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
    '.json': 'application/json', '.wasm': 'application/wasm', '.wav': 'audio/wav' };
  server = createServer((req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    const name = path === '/' ? 'index.html' : path.slice(1);
    const variant = /^bundles\/([a-z-]+)\.json$/.exec(name)?.[1];
    const assetName = /^test\/fixtures\/assets-local\/([\w.-]+)$/.exec(name)?.[1];
    const bytes = variant ? bundles.get(variant)
      : assetName ? source.get(`test/fixtures/assets-local/${assetName}`) : dist.get(name);
    if (!bytes) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': types[extname(name)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store' }).end(bytes);
  });
  await new Promise((done, reject) => {
    server.once('error', reject); server.listen(0, '127.0.0.1', done);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const executable = findChromium(process.env.ROPLAY_MCP_CHROMIUM);
  if (!executable) throw new Error('Chromium tidak ditemukan; set ROPLAY_MCP_CHROMIUM');
  profile = await mkdtemp(join(tmpdir(), 'roplay-sound-local-chromium-'));
  child = spawn(executable, ['--headless=new', '--no-sandbox', '--disable-gpu-sandbox',
    '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage',
    '--no-first-run', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, `--window-size=${W},${H}`, 'about:blank'],
  { stdio: ['ignore', 'ignore', 'pipe'] });
  const devtools = await new Promise((done, reject) => {
    let log = '';
    const timer = setTimeout(() => reject(new Error(`Chromium boot timeout: ${log}`)), 30_000);
    child.stderr.on('data', (chunk) => {
      log = (log + chunk).slice(-4096);
      const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(log);
      if (m) { clearTimeout(timer); done(`http://127.0.0.1:${m[1]}`); }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Chromium exit ${code}: ${log}`)); });
    child.once('error', (err) => { clearTimeout(timer); reject(err); });
  });
  const version = await (await fetch(`${devtools}/json/version`)).json();
  report.browser = version.Browser;
  const pages = await (await fetch(`${devtools}/json/list`)).json();
  cdp = new CdpClient(pages.find((p) => p.type === 'page').webSocketDebuggerUrl, { timeoutMs: 120_000 });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  // Cek backend WebGL nyata sebelum membuka fixture; argumen Chromium
  // saja tidak cukup untuk memberi label benchmark SwiftShader.
  report.webglRenderer = await cdp.evaluate(`(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null;
  })()`);
  if (!/SwiftShader/i.test(report.webglRenderer ?? '')) {
    throw new Error(`backend WebGL bukan SwiftShader: ${report.webglRenderer}`);
  }
  report.viewport = [W, H];
  report.quality = 'standard';
  report.shots = {};
  for (const [label, view, bundle] of takes) {
    const { camera } = shotsSpecs[view];
    const params = new URLSearchParams({ bundle: `/bundles/${bundle}.json`, shot: label,
      capture: '1', freecam: '1', quality: report.quality, mode: 'clean-geometry',
      cam: camera.position.join(','), look: camera.lookAt.join(','), fov: String(camera.fov) });
    const url = `${base}/?${params}`;
    const nav = await cdp.send('Page.navigate', { url });
    if (nav.errorText) throw new Error(`navigasi ${label} gagal: ${nav.errorText}`);
    const deadline = Date.now() + 120_000;
    for (;;) {
      const ready = await cdp.evaluate(`location.href === ${JSON.stringify(url)}
        ? document.body?.dataset.ready ?? null : null`, 10_000, { fatalTimeout: false }).catch(() => null);
      if (ready === '1') break;
      if (ready === 'error') throw new Error(`RoPlay gagal load ${label}`);
      if (Date.now() > deadline) throw new Error(`timeout menunggu ready ${label}`);
      await new Promise((r) => setTimeout(r, 200));
    }
    const spec = { ...camera, mode: 'clean-geometry', shadows: true };
    const state = await cdp.evaluate(`window.__ROPLAY_CAPTURE__.setCamera(${JSON.stringify(spec)})`);
    if (state.captureError || state.shadows !== true || state.quality !== report.quality) {
      throw new Error(`capture state salah (${label}): ${JSON.stringify(state)}`);
    }
    const stepFrames = shotsSpecs[view].stepFrames ?? 0;
    if (stepFrames > 0) {
      await cdp.evaluate(`(async () => {
        for (let i = 0; i < ${stepFrames}; i++) {
          await window.__playtest.bridge.frame(1 / 60,
            { forward: 0, right: 0, jump: false, yaw: 0 });
        }
      })()`);
      // Kamera dipasang ulang sesudah langkah (render sinkron).
      await cdp.evaluate(`window.__ROPLAY_CAPTURE__.setCamera(${JSON.stringify(spec)})`);
    }
    const soundsState = await cdp.evaluate(
      'window.__ROPLAY_CAPTURE__.getState().sounds');
    const { scriptErrors } = await cdp.evaluate('window.__ROPLAY_CAPTURE__.getErrors()');
    const { data } = await cdp.send('Page.captureScreenshot',
      { format: 'png', fromSurface: true, captureBeyondViewport: false });
    const png = Buffer.from(data, 'base64');
    const file = `sound-local-${label}.png`;
    await writeFile(join(out, file), png);
    report.shots[label] = { file, pngSha256: sha256(png), bundle, camera,
      stepFrames, sounds: soundsState,
      scriptErrorCount: scriptErrors.length, renderStats: state.renderStats };
    if (label === 'overview') {
      report.bench = { backend: 'SwiftShader (bukan GPU asli)', ...benchmark,
        ...await cdp.evaluate(`window.__ROPLAY_CAPTURE__.measureFps(${JSON.stringify(benchmark)})`) };
    }
  }

  const sounds = report.shots.overview.sounds;
  const soundsOff = report.shots['no-local'].sounds;
  const f = (n) => n.toFixed(1);
  const byName = Object.fromEntries((sounds?.sounds ?? []).map((entry) => [entry.name, entry]));
  const left = byName.LeftSound ?? {};
  const right = byName.RightSound ?? {};
  const globalSound = byName.GlobalSound ?? {};
  const expectedLeftGain = 0.8 * 10 / Math.hypot(20, 22);
  report.assertions = [
    ['Audio lokal termuat + bermain; kontrol placeholder tidak bermain',
      sounds?.loaded === 4 && sounds?.playing === 3 && sounds?.placeholders === 1
        && soundsOff?.loaded === 0 && soundsOff?.playing === 0
        && soundsOff?.placeholders === 5,
      `loaded ${sounds?.loaded} -> ${soundsOff?.loaded}, playing ${sounds?.playing} -> ${soundsOff?.playing}`],
    ['Capture deterministik mute, konteks WebAudio ada',
      sounds?.muted === true && soundsOff?.muted === true
        && sounds?.contextState === 'suspended',
      `muted ${sounds?.muted}, context ${sounds?.contextState}`],
    ['Spasial kiri Inverse + group: gain rolloff, pan kiri',
      left.spatial === true && Math.abs(left.gain - expectedLeftGain) < 0.01
        && left.pan < -0.6 && left.groupVolume === 0.8,
      `gain ${left.gain} (harap ~${expectedLeftGain.toFixed(3)}), pan ${left.pan}`],
    ['Spasial kanan Linear + pitch: pan kanan, PlaybackSpeed 1,5',
      right.spatial === true && right.pan > 0.4 && right.playbackSpeed === 1.5
        && right.gain > 0 && right.gain < 0.5,
      `gain ${right.gain}, pan ${right.pan}, pitch ${right.playbackSpeed}`],
    ['Global SoundService: gain penuh tanpa pan',
      globalSound.spatial === false && globalSound.gain === 0.25
        && globalSound.pan === 0 && globalSound.playing === true,
      `gain ${globalSound.gain}, pan ${globalSound.pan}`],
    ['Tidak ada script error; benchmark SwiftShader menghasilkan median',
      Object.values(report.shots).every((shot) => shot.scriptErrorCount === 0)
        && report.bench.samples === benchmark.sampleFrames
        && Number.isFinite(report.bench.fpsMedian) && report.bench.fpsMedian > 0,
      `${report.bench.samples}/${benchmark.sampleFrames} frame, median ${f(report.bench.fpsMedian)} FPS`],
  ].map(([label, pass, detail]) => ({ label, pass, detail }));
  report.assertionCounts = { passed: report.assertions.filter((a) => a.pass).length, total: report.assertions.length };
  const assertionsPassed = report.assertionCounts.passed === report.assertionCounts.total;
  report.gitTrackedDirty ||= await worktreeChanged() || digest(await snapshot()) !== report.sourceDigest;
  report.proofMode = values['skip-build'] ? 'skip-build-unverified'
    : report.gitTrackedDirty ? 'build-working-tree-unverified'
      : depsVerified ? 'build-head-deps-version-matched' : 'build-deps-unverified';
  report.directDepsVersionMatched = report.proofMode === 'build-head-deps-version-matched';
  report.unverifiedReason = report.directDepsVersionMatched ? null
    : values['skip-build'] ? '--skip-build: dist tidak dibangun pada run ini'
      : report.gitTrackedDirty ? 'build dari working tree, bukan HEAD bersih'
        : 'dependensi langsung tidak terverifikasi terhadap lockfile (termasuk symlink node_modules)';
  report.status = assertionsPassed ? 'complete' : 'failed-assertions';
  await saveReport();
  for (const { label, pass, detail } of report.assertions) console.log(`${pass ? 'PASS' : 'FAIL'} ${label}: ${detail}`);
  console.log(`assertions ${report.assertionCounts.passed}/${report.assertionCounts.total} PASS`);
  console.log(`bench ${JSON.stringify(report.bench)}`);
  console.log(`HEAD ${report.gitHead}${report.gitTrackedDirty ? ' (dirty)' : ''} mode=${report.proofMode}`
    + `${report.directDepsVersionMatched ? '' : ' UNVERIFIED'} artefak: ${out}`);
  if (!assertionsPassed) process.exitCode = 1;
} catch (err) {
  report.status = 'failed';
  report.error = String(err?.message ?? err);
  await saveReport().catch(() => {});
  throw err;
} finally {
  cdp?.close();
  child?.kill('SIGTERM');
  server?.close();
  if (profile) await rm(profile, { recursive: true, force: true }).catch(() => {});
}
