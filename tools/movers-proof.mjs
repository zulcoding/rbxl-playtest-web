#!/usr/bin/env node
/**
 * Bukti slice20 (ADR-0057), melalui build produksi dan capture
 * API: statistik mover deterministik (delapan
 * mover aktif, capture advance tepat 1 detik) + screenshot
 * scene. Kontrol memakai kamera/geometri yang sama; mover modern
 * Enabled=false dan mover legacy dinetralkan (MaxForce/
 * MaxTorque/Force nol, legacy tidak punya Enabled). Benchmark = biaya render
 * SwiftShader (bukan GPU asli) + step solver CPU di report.
 * Pakai: npm run proof:movers [-- --out <dir>] [--skip-build]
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
  out: { type: 'string', default: '/tmp/roplay-movers' },
  'skip-build': { type: 'boolean', default: false },
} });
const out = resolve(values.out);
const fixturePath = 'test/fixtures/movers-bundle.json';
const sourcePaths = [fixturePath, 'tools/movers-proof.mjs', 'tools/fixtures/make-movers-fixture.mjs',
  'tools/mcp/roplayMcp.mjs', 'src', 'public', 'index.html', 'package.json', 'package-lock.json',
  'vite.config.ts', 'tsconfig.json', '.env', '.env.local', '.env.production', '.env.production.local'];
const W = 960, H = 640;
const benchmark = { warmupFrames: 3, sampleFrames: 12 };
const shotsSpecs = {
  overview: {
    camera: { position: [0, 11, 50], lookAt: [0, 5, 0], fov: 55 }, stepFrames: 0,
  },
};
const takes = [
  ['overview', 'overview', 'fixture'],
  ['disabled', 'overview', 'disabled'],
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
  for (const [label] of takes) await rm(join(out, `movers-${label}.png`), { force: true });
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
    const modern = new Set([
      'AlignPosition', 'AlignOrientation',
      'LinearVelocity', 'AngularVelocity',
    ]);
    const zero3 = { $type: 'Vector3', value: [0, 0, 0] };
    for (const inst of bundle.instances) {
      if (modern.has(inst.className)) {
        inst.properties = { ...(inst.properties ?? {}), Enabled: false };
      } else if (inst.className === 'BodyVelocity'
        || inst.className === 'BodyPosition') {
        inst.properties = { ...(inst.properties ?? {}), MaxForce: zero3 };
      } else if (inst.className === 'BodyGyro') {
        inst.properties = { ...(inst.properties ?? {}), MaxTorque: zero3 };
      } else if (inst.className === 'BodyForce') {
        inst.properties = { ...(inst.properties ?? {}), Force: zero3 };
      }
    }
    bundles.set('disabled', Buffer.from(JSON.stringify(bundle)));
  }
  report.bundles = Object.fromEntries([...bundles].map(([name, bytes]) => [name, sha256(bytes)]));
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
    '.json': 'application/json', '.wasm': 'application/wasm', '.wav': 'audio/wav' };
  server = createServer((req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    const name = path === '/' ? 'index.html' : path.slice(1);
    const variant = /^bundles\/([a-z-]+)\.json$/.exec(name)?.[1];
    const bytes = variant ? bundles.get(variant) : dist.get(name);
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
  profile = await mkdtemp(join(tmpdir(), 'roplay-movers-chromium-'));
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
    const physicsState = await cdp.evaluate(
      'window.__ROPLAY_CAPTURE__.getState().physics');
    const { scriptErrors } = await cdp.evaluate('window.__ROPLAY_CAPTURE__.getErrors()');
    const { data } = await cdp.send('Page.captureScreenshot',
      { format: 'png', fromSurface: true, captureBeyondViewport: false });
    const png = Buffer.from(data, 'base64');
    const file = `movers-${label}.png`;
    await writeFile(join(out, file), png);
    report.shots[label] = { file, pngSha256: sha256(png), bundle, camera,
      stepFrames, physics: physicsState,
      scriptErrorCount: scriptErrors.length, renderStats: state.renderStats };
    if (label === 'overview') {
      report.bench = { backend: 'SwiftShader (bukan GPU asli)', ...benchmark,
        ...await cdp.evaluate(`window.__ROPLAY_CAPTURE__.measureFps(${JSON.stringify(benchmark)})`) };
    }
  }

  const physics = report.shots.overview.physics;
  const physicsOff = report.shots.disabled.physics;
  const f = (n) => n.toFixed(1);
  const bodies = Object.fromEntries((physics?.bodyList ?? [])
    .map((entry) => [entry.name, entry]));
  const bodiesOff = Object.fromEntries((physicsOff?.bodyList ?? [])
    .map((entry) => [entry.name, entry]));
  const y = (map, name) => map[name]?.position?.[1] ?? 0;
  report.assertions = [
    ['Delapan mover aktif; kontrol modern disabled + legacy netral tetap terdaftar',
      physics?.movers === 8 && physics?.activeMovers === 8
        && physicsOff?.movers === 8
        && physicsOff?.activeMovers === 4,
      `active ${physics?.activeMovers} -> ${physicsOff?.activeMovers} (legacy tanpa Enabled, gaya dinolkan)`],
    ['Capture deterministik: advance tepat 1 detik sekali',
      physics?.captureFrozen === true && physics?.captureAdvanced === true
        && physics?.steps === 60 && Math.abs(physics?.simTime - 1) < 0.001,
      `steps ${physics?.steps}, simTime ${physics?.simTime}`],
    ['Legacy naik/hover: BodyVelocity + BodyForce + BodyPosition',
      y(bodies, 'BodyVelocityPart') > 6
        && y(bodies, 'BodyForcePart') > 3
        && Math.abs(y(bodies, 'BodyPositionPart') - 8) < 1,
      `bv y ${f(y(bodies, 'BodyVelocityPart'))}, bf y ${f(y(bodies, 'BodyForcePart'))}, bp y ${f(y(bodies, 'BodyPositionPart'))}`],
    ['Modern hover/naik: AlignPosition + LinearVelocity',
      Math.abs(y(bodies, 'AlignPositionPart') - 8) < 1
        && y(bodies, 'LinearVelocityPart') > 6
        && Math.abs((bodies.LinearVelocityPart?.velocity?.[1] ?? 0) - 5) < 1,
      `ap y ${f(y(bodies, 'AlignPositionPart'))}, lv y ${f(y(bodies, 'LinearVelocityPart'))} vy ${f(bodies.LinearVelocityPart?.velocity?.[1] ?? 0)}`],
    ['AngularVelocity berputar; kontrol jatuh bebas di lantai',
      Math.abs(bodies.AngularVelocityPart?.angularVelocity?.[2] ?? 0) > 0.5
        && Math.abs(y(bodies, 'FreeFall') - 1) < 0.1,
      `omegaZ ${f(bodies.AngularVelocityPart?.angularVelocity?.[2] ?? 0)}, freefall y ${f(y(bodies, 'FreeFall'))}`],
    ['Kontrol tanpa gaya mover: pose hover berbeda jauh',
      y(bodies, 'BodyPositionPart') - y(bodiesOff, 'BodyPositionPart') > 4
        && y(bodies, 'AlignPositionPart') - y(bodiesOff, 'AlignPositionPart') > 4,
      `bp y ${f(y(bodies, 'BodyPositionPart'))} -> ${f(y(bodiesOff, 'BodyPositionPart'))}, ap y ${f(y(bodies, 'AlignPositionPart'))} -> ${f(y(bodiesOff, 'AlignPositionPart'))}`],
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
