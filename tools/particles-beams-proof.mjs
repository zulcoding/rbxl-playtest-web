#!/usr/bin/env node
/**
 * Bukti piksel slice 12 (ADR-0049), melalui build produksi dan
 * capture API. Partikel/Beam memakai capture deterministik (maju
 * sekali 1,5 detik); Trail dibangun melangkah bridge 90 frame tetap
 * (script Heartbeat akumulasi dt). Semua kontrol memakai kamera/
 * geometri/langkah yang sama; hanya Enabled efek sasaran diubah.
 * Benchmark = biaya render SwiftShader (dt efek 0 saat ukur).
 * Pakai: npm run proof:particles-beams [-- --out <dir>] [--skip-build]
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
  out: { type: 'string', default: '/tmp/roplay-particles-beams' },
  'skip-build': { type: 'boolean', default: false },
} });
const out = resolve(values.out);
const fixturePath = 'test/fixtures/particles-beams-bundle.json';
const sourcePaths = [fixturePath, 'tools/particles-beams-proof.mjs', 'tools/fixtures/make-particles-beams-fixture.mjs',
  'tools/mcp/roplayMcp.mjs', 'src', 'public', 'index.html', 'package.json', 'package-lock.json',
  'vite.config.ts', 'tsconfig.json', '.env', '.env.local', '.env.production', '.env.production.local'];
const W = 960, H = 640;
const benchmark = { warmupFrames: 3, sampleFrames: 12 };
const shotsSpecs = {
  overview: {
    camera: { position: [0, 13, 36], lookAt: [0, 5, -2], fov: 55 },
    roi: { particles: [-13, 6.5, -4], beamMid: [5.5, 8.4, -2.5] },
    radius: { particles: 18, beamMid: 12 },
  },
  particles: {
    camera: { position: [-13, 7.5, 15], lookAt: [-13, 5.5, -4], fov: 45 },
    roi: { particles: [-13, 6.5, -4] },
    radius: { particles: 26 },
  },
  beam: {
    camera: { position: [5, 9.5, 27], lookAt: [5, 8, -3], fov: 45 },
    roi: { beamMid: [5.5, 8.4, -2.5], beamStart: [-2, 6.4, -7] },
    radius: { beamMid: 14, beamStart: 10 },
  },
  trail: {
    camera: { position: [-12, 8.5, 25], lookAt: [-12, 6, 8], fov: 45 },
    roi: { trailMid: [-12.5, 7, 8], mover: [-8.5, 5.4, 8] },
    radius: { trailMid: 16, mover: 8 },
    stepFrames: 90,
  },
};
const takes = [
  ['overview', 'overview', 'fixture'],
  ['particles', 'particles', 'fixture'],
  ['particles-off', 'particles', 'particles-off'],
  ['beam', 'beam', 'fixture'],
  ['beam-off', 'beam', 'beam-off'],
  ['trail', 'trail', 'fixture'],
  ['trail-off', 'trail', 'trail-off'],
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
    let n = 0, green = 0, blue = 0, orange = 0, beamPx = 0;
    for (let y = cy - radius; y <= cy + radius; y++) for (let x = cx - radius; x <= cx + radius; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > radius ** 2) continue;
      const i = (y * img.width + x) * 4;
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
      sums[0] += r; sums[1] += g; sums[2] += b; n++;
      if (g >= 70 && g - r >= 25) green++;
      if (b >= 55 && b - Math.max(r, g) >= 20) blue++;
      if (r >= 90 && r - g >= 35 && g - b >= 5) orange++;
      if (b >= 70 && b - g >= 25) beamPx++;
    }
    const rgb = sums.map((sum) => sum / n);
    return [name, { center: [cx, cy], radius, samples: n, rgb,
      luma: rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722, green, blue, orange, beamPx }];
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
  for (const [label] of takes) await rm(join(out, `particles-beams-${label}.png`), { force: true });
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
  for (const [label, kind, prop] of [['particles-off', 'ParticleEmitter', 'Enabled'],
    ['beam-off', 'Beam', 'Enabled'], ['trail-off', 'Trail', 'Enabled']]) {
    const bundle = JSON.parse(fixture);
    const targets = bundle.instances.filter((inst) => inst.className === kind);
    if (targets.length !== 1 || targets[0].properties[prop] !== true) {
      throw new Error(`kontrol ${label} perlu tepat satu ${kind} dengan ${prop}=true`);
    }
    targets[0].properties[prop] = false;
    bundles.set(label, Buffer.from(JSON.stringify(bundle)));
  }
  report.bundles = Object.fromEntries([...bundles].map(([name, bytes]) => [name, sha256(bytes)]));
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
    '.json': 'application/json', '.wasm': 'application/wasm' };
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
  profile = await mkdtemp(join(tmpdir(), 'roplay-particles-beams-chromium-'));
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
      'window.__ROPLAY_CAPTURE__.getState().effects');
    const { scriptErrors } = await cdp.evaluate('window.__ROPLAY_CAPTURE__.getErrors()');
    const { data } = await cdp.send('Page.captureScreenshot',
      { format: 'png', fromSurface: true, captureBeyondViewport: false });
    const png = Buffer.from(data, 'base64');
    const file = `particles-beams-${label}.png`;
    await writeFile(join(out, file), png);
    const probes = Object.fromEntries(Object.entries(roi).map(([name, point]) =>
      [name, { center: project(point, camera),
        radius: shotsSpecs[view].radius?.[name] ?? 8 }]));
    const pixels = await cdp.evaluate(`(${pixelStats})(${JSON.stringify(data)}, ${JSON.stringify(probes)}, [${W},${H}])`);
    report.shots[label] = { file, pngSha256: sha256(png), bundle, camera, roi, pixels,
      stepFrames, effects: effectsState,
      scriptErrorCount: scriptErrors.length, renderStats: state.renderStats };
    if (label === 'overview') {
      report.bench = { backend: 'SwiftShader (bukan GPU asli)', ...benchmark,
        ...await cdp.evaluate(`window.__ROPLAY_CAPTURE__.measureFps(${JSON.stringify(benchmark)})`) };
    }
  }

  const o = report.shots.overview.pixels;
  const p = report.shots.particles.pixels;
  const pOff = report.shots['particles-off'].pixels;
  const b = report.shots.beam.pixels;
  const bOff = report.shots['beam-off'].pixels;
  const t = report.shots.trail.pixels;
  const tOff = report.shots['trail-off'].pixels;
  const f = (n) => n.toFixed(1);
  const fx = report.shots.overview.effects;
  report.assertions = [
    ['ParticleEmitter: piksel oranye di ROI, hilang saat Enabled=false',
      p.particles.orange > 120 && pOff.particles.orange < p.particles.orange * 0.15,
      `oranye ${p.particles.orange} -> ${pOff.particles.orange} px`],
    ['Capture deterministik: partikel hidup terisi pada overview',
      fx.captureAdvanced === true && fx.particlesAlive > 40
        && Math.abs(fx.simTime - 1.5) < 0.01,
      `alive=${fx.particlesAlive} simTime=${f(fx.simTime)}`],
    ['Beam: piksel cyan/magenta di tengah kurva, hilang saat Enabled=false',
      b.beamMid.beamPx > 80 && bOff.beamMid.beamPx < b.beamMid.beamPx * 0.15,
      `beam ${b.beamMid.beamPx} -> ${bOff.beamMid.beamPx} px`],
    ['Beam overview terbaca bersama partikel',
      o.beamMid.beamPx > 30 && o.particles.orange > 40,
      `beam ${o.beamMid.beamPx} px, oranye ${o.particles.orange} px`],
    ['Trail: piksel hijau sesudah 90 frame bridge, hilang saat Enabled=false',
      t.trailMid.green > 60 && tOff.trailMid.green < t.trailMid.green * 0.2,
      `hijau ${t.trailMid.green} -> ${tOff.trailMid.green} px`],
    ['Trail aktif di stats sesudah langkah deterministik',
      report.shots.trail.effects.activeRibbons >= 2
        && report.shots['trail-off'].effects.activeRibbons
          < report.shots.trail.effects.activeRibbons,
      `ribbon aktif ${report.shots.trail.effects.activeRibbons} -> ${report.shots['trail-off'].effects.activeRibbons}`],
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
