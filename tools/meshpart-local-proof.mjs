#!/usr/bin/env node
/**
 * Bukti piksel slice 13 (ADR-0050), melalui build produksi dan
 * capture API. Kontrol memakai kamera/geometri yang sama; hanya
 * manifest aset mesh diubah menjadi placeholder (tanpa aset lokal).
 * Benchmark = biaya render SwiftShader (bukan GPU asli).
 * Pakai: npm run proof:meshpart-local [-- --out <dir>] [--skip-build]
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
  out: { type: 'string', default: '/tmp/roplay-meshpart-local' },
  'skip-build': { type: 'boolean', default: false },
} });
const out = resolve(values.out);
const fixturePath = 'test/fixtures/meshpart-local-bundle.json';
const sourcePaths = [fixturePath, 'tools/meshpart-local-proof.mjs', 'tools/fixtures/make-meshpart-local-fixture.mjs', 'test/fixtures/assets-local',
  'tools/mcp/roplayMcp.mjs', 'src', 'public', 'index.html', 'package.json', 'package-lock.json',
  'vite.config.ts', 'tsconfig.json', '.env', '.env.local', '.env.production', '.env.production.local'];
const W = 960, H = 640;
const benchmark = { warmupFrames: 3, sampleFrames: 12 };
const shotsSpecs = {
  overview: {
    camera: { position: [1, 9, 34], lookAt: [1, 4.5, -2], fov: 55 },
    roi: { star: [-13, 5, -2], starCorner: [-15.1, 7.1, -2], tri: [-6.5, 5, -2], file: [0, 5.1, -2], fileCorner: [-2.1, 7.3, -2], sphere: [6.5, 5, -2] },
    radius: { star: 22, starCorner: 8, tri: 20, file: 20, fileCorner: 8, sphere: 20 },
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

const sub = (a, b) => a.map((v, i) => v - b[i]);
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const cross = ([a, b, c], [x, y, z]) => [b * z - c * y, c * x - a * z, a * y - b * x];
const norm = (v) => v.map((c) => c / Math.hypot(...v));
function project(point, { position, lookAt, fov }) {
  const forward = norm(sub(lookAt, position));
  const right = norm(cross(forward, [0, 1, 0]));
  const up = cross(right, forward);
  const d = sub(point, position);
  const z = dot(d, forward);
  if (z <= 0) throw new Error(`ROI di belakang kamera: ${point}`);
  const scale = H / (2 * z * Math.tan(fov * Math.PI / 360));
  return [Math.round(W / 2 + dot(d, right) * scale), Math.round(H / 2 - dot(d, up) * scale)];
}

async function pixelStats(data, probes, [width, height]) {
  const img = new Image();
  img.src = `data:image/png;base64,${data}`;
  await img.decode();
  if (img.width !== width || img.height !== height) {
    throw new Error(`viewport PNG salah: ${img.width}x${img.height}`);
  }
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const { data: px } = ctx.getImageData(0, 0, img.width, img.height);
  return Object.fromEntries(Object.entries(probes).map(([name, { center: [cx, cy], radius }]) => {
    if (cx - radius < 0 || cy - radius < 0 || cx + radius >= img.width || cy + radius >= img.height) {
      throw new Error(`ROI ${name} keluar dari screenshot: ${cx},${cy} r=${radius}`);
    }
    const sums = [0, 0, 0];
    let n = 0, green = 0, blue = 0, orange = 0, beamPx = 0, magenta = 0, cyan = 0;
    for (let y = cy - radius; y <= cy + radius; y++) for (let x = cx - radius; x <= cx + radius; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > radius ** 2) continue;
      const i = (y * img.width + x) * 4;
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
      sums[0] += r; sums[1] += g; sums[2] += b; n++;
      if (g >= 70 && g - r >= 25) green++;
      if (b >= 55 && b - Math.max(r, g) >= 20) blue++;
      if (r >= 90 && r - g >= 35 && g - b >= 5) orange++;
      if (b >= 70 && b - g >= 25) beamPx++;
      if (r >= 80 && b >= 80 && g < Math.min(r, b) - 25) magenta++;
      if (g >= 80 && b >= 80 && r < Math.min(g, b) - 25) cyan++;
    }
    const rgb = sums.map((sum) => sum / n);
    return [name, { center: [cx, cy], radius, samples: n, rgb,
      luma: rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722, green, blue, orange, beamPx, magenta, cyan }];
  }));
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
  for (const [label] of takes) await rm(join(out, `meshpart-local-${label}.png`), { force: true });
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
      if (asset.kind === 'mesh') { asset.placeholder = true; delete asset.localPath; }
    }
    bundles.set('no-local', Buffer.from(JSON.stringify(bundle)));
  }
  report.bundles = Object.fromEntries([...bundles].map(([name, bytes]) => [name, sha256(bytes)]));
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
    '.json': 'application/json', '.wasm': 'application/wasm' };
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
  profile = await mkdtemp(join(tmpdir(), 'roplay-meshpart-local-chromium-'));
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
    const { camera, roi } = shotsSpecs[view];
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
    const effectsState = await cdp.evaluate(
      'window.__ROPLAY_CAPTURE__.getState().meshes');
    const { scriptErrors } = await cdp.evaluate('window.__ROPLAY_CAPTURE__.getErrors()');
    const { data } = await cdp.send('Page.captureScreenshot',
      { format: 'png', fromSurface: true, captureBeyondViewport: false });
    const png = Buffer.from(data, 'base64');
    const file = `meshpart-local-${label}.png`;
    await writeFile(join(out, file), png);
    const probes = Object.fromEntries(Object.entries(roi).map(([name, point]) =>
      [name, { center: project(point, camera),
        radius: shotsSpecs[view].radius?.[name] ?? 8 }]));
    const pixels = await cdp.evaluate(`(${pixelStats})(${JSON.stringify(data)}, ${JSON.stringify(probes)}, [${W},${H}])`);
    report.shots[label] = { file, pngSha256: sha256(png), bundle, camera, roi, pixels,
      stepFrames, meshes: effectsState,
      scriptErrorCount: scriptErrors.length, renderStats: state.renderStats };
    if (label === 'overview') {
      report.bench = { backend: 'SwiftShader (bukan GPU asli)', ...benchmark,
        ...await cdp.evaluate(`window.__ROPLAY_CAPTURE__.measureFps(${JSON.stringify(benchmark)})`) };
    }
  }

  const o = report.shots.overview.pixels;
  const off = report.shots['no-local'].pixels;
  const f = (n) => n.toFixed(1);
  const meshes = report.shots.overview.meshes;
  const meshesOff = report.shots['no-local'].meshes;
  report.assertions = [
    ['MeshPart OBJ bintang oranye: sudut kosong, kontrol kotak placeholder mengisi sudut',
      o.star.orange > 80 && o.starCorner.orange < 20
        && off.starCorner.orange > o.starCorner.orange + 30,
      `oranye pusat ${o.star.orange}, sudut ${o.starCorner.orange} -> ${off.starCorner.orange} px`],
    ['MeshPart GLB cyan tampil',
      o.tri.cyan > 30, `cyan ${o.tri.cyan} px`],
    ['SpecialMesh FileMesh glTF prisma magenta: sudut kosong, kontrol kotak mengisi',
      o.file.magenta > 60 && o.fileCorner.magenta < 20
        && off.fileCorner.magenta > o.fileCorner.magenta + 30,
      `magenta pusat ${o.file.magenta}, sudut ${o.fileCorner.magenta} -> ${off.fileCorner.magenta} px`],
    ['Primitif SpecialMesh hijau tetap tampil di kontrol',
      o.sphere.green > 80 && off.sphere.green > 80,
      `hijau ${o.sphere.green} -> ${off.sphere.green} px`],
    ['Stats mesh: 3 lokal termuat, kontrol 0; placeholder tercatat',
      meshes?.localMeshesLoaded === 3 && meshesOff?.localMeshesLoaded === 0
        && meshes?.placeholders === 1 && meshes?.primitives === 3,
      `loaded ${meshes?.localMeshesLoaded} -> ${meshesOff?.localMeshesLoaded}, tris ${meshes?.localMeshTriangles}`],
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
