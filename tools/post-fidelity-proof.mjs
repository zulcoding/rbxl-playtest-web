#!/usr/bin/env node
/**
 * Bukti piksel browser post-processing (ADR-0044): fixture neon
 * siang dirender Chromium headless SwiftShader di tier low
 * (post off, render langsung), standard (color+exposure+FXAA),
 * dan desktop (+ selective bloom neon/DOF/SunRays), kamera sama.
 * Asersi dari piksel + renderStats.post:
 *   1. halo di antara batang neon desktop lebih terang dari
 *      standard (bloom selektif bekerja, bukan sekadar terang);
 *   2. standard lebih terang/jenuh dari low di blok normal
 *      (ColorCorrection + ExposureCompensation);
 *   3. low passes=1 targets=0 (tanpa multi-pass), standard
 *      passes=2 targets=1, desktop passes=5 targets=3;
 *   4. DOF terisolasi (varian turunan fixture: hanya
 *      DepthOfFieldEffect enabled, fokus diperkuat) vs baseline
 *      desktop semua efek off, kamera sama: stddev luminance di
 *      tepi tower turun (blur piksel nyata, bukan label stats);
 *   5. SunRays terisolasi (hanya SunRaysEffect enabled,
 *      ClockTime 17,5 + kamera menghadap matahari — di fixture
 *      14,5 matahari di belakang kamera sehingga rays memang
 *      mati) vs baseline semua-off ClockTime/kamera sama:
 *      probe di jalur radial lebih terang.
 * Tiap asersi berlabel; laporan + konsol mencetak hitungan
 * lulus/total (assertionCounts) supaya klaim "N/N" terikat
 * daftar labelnya, bukan angka lepas.
 * Benchmark measureFps per tier (SwiftShader, bukan GPU asli).
 * Laporan mengikat hasil ke git HEAD + digest seperti proof sky;
 * --skip-build/tree dirty = unverified.
 *
 * Pakai: npm run proof:post [-- --out <dir>] [--skip-build]
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { CdpClient, findChromium } from './mcp/roplayMcp.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const { values } = parseArgs({ options: {
  out: { type: 'string', default: '/tmp/roplay-post' },
  'skip-build': { type: 'boolean', default: false },
} });
const out = resolve(values.out);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

if (!values['skip-build']) {
  execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit' });
}
const gitHead = git('rev-parse', 'HEAD');
const gitTrackedDirty = git('status', '--porcelain', '--untracked-files=no') !== '';
const verifiedAgainstHead = !values['skip-build'] && !gitTrackedDirty;
const proofMode = values['skip-build'] ? 'skip-build-unverified'
  : gitTrackedDirty ? 'build-working-tree-unverified' : 'build-verified-head';
const unverifiedReason = verifiedAgainstHead ? null
  : values['skip-build']
    ? '--skip-build: dist yang ada bisa basi, tidak terbukti berasal dari HEAD'
    : 'working tree tracked dirty: dist dibangun dari working tree, bukan HEAD';
async function digestFiles(entries) {
  const hash = createHash('sha256');
  for (const [label, path] of entries) {
    hash.update(label); hash.update('\0');
    hash.update(await readFile(path)); hash.update('\0');
  }
  return hash.digest('hex');
}
const sourcePaths = ['src', 'index.html', 'package.json', 'vite.config.ts',
  'tsconfig.json', 'tools/post-fidelity-proof.mjs',
  'test/fixtures/post-fidelity-bundle.json'];
const sourceFiles = [...new Set([
  ...git('ls-files', '-z', '--', ...sourcePaths).split('\0'),
  ...git('ls-files', '-z', '--others', '--exclude-standard', '--', ...sourcePaths).split('\0'),
].filter(Boolean))].sort();
const sourceDigest = await digestFiles(
  sourceFiles.map((f) => [f, join(root, f)]));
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
  throw new Error('dist kosong/tidak ada; jalankan tanpa --skip-build dulu');
}
const distDigest = await digestFiles(
  distFiles.map((f) => [relative(join(root, 'dist'), f), f]));
if (!verifiedAgainstHead) {
  console.log(`UNVERIFIED (${proofMode}): ${unverifiedReason}`);
  console.log(`  sourceDigest=${sourceDigest} distDigest=${distDigest}`);
}
const fixture = await readFile(join(root, 'test/fixtures/post-fidelity-bundle.json'));
// Varian terisolasi turunan fixture (Dot PR73 P3): semua
// PostEffect dimatikan kecuali `only`, prop/clock ditimpa
// eksplisit dan tercatat di laporan; geometri/kamera baseline
// sama persis dengan varian efeknya.
const POST_CLASSES = ['ColorCorrectionEffect', 'BloomEffect', 'BlurEffect',
  'DepthOfFieldEffect', 'SunRaysEffect'];
function variantBundle({ only = null, clockTime = null, props = {} }) {
  const bundle = JSON.parse(fixture.toString('utf8'));
  for (const inst of bundle.instances) {
    inst.properties ??= {};
    if (POST_CLASSES.includes(inst.className)) {
      inst.properties.Enabled = inst.className === only;
      if (inst.className === only) Object.assign(inst.properties, props);
    }
    if (inst.className === 'Lighting' && clockTime !== null) {
      inst.properties.ClockTime = clockTime;
    }
  }
  return Buffer.from(JSON.stringify(bundle));
}
const isolatedVariants = {
  baseline: { only: null },
  dof: {
    only: 'DepthOfFieldEffect',
    props: { FocusDistance: 20, InFocusRadius: 5, FarIntensity: 1, NearIntensity: 1 },
  },
  raysBaseline: { only: null, clockTime: 17.5 },
  rays: {
    only: 'SunRaysEffect', clockTime: 17.5,
    props: { Intensity: 1, Spread: 2 },
  },
};
const bundles = { '/post-bundle.json': fixture };
for (const [name, spec] of Object.entries(isolatedVariants)) {
  bundles[`/post-${name}.json`] = variantBundle(spec);
}
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png' };
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (bundles[path]) {
      res.writeHead(200, { 'Content-Type': types[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
        .end(bundles[path]);
      return;
    }
    const file = path === '/' ? 'index.html' : path.slice(1);
    if (file.includes('..')) throw new Error('bad path');
    const bytes = await readFile(join(root, 'dist', file));
    res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store' }).end(bytes);
  } catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const executable = findChromium(process.env.ROPLAY_MCP_CHROMIUM);
if (!executable) throw new Error('Chromium tidak ditemukan; set ROPLAY_MCP_CHROMIUM');
const profile = await mkdtemp(join(tmpdir(), 'roplay-post-chromium-'));
const child = spawn(executable, ['--headless=new', '--no-sandbox', '--disable-gpu-sandbox',
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage',
  '--no-first-run', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
  `--user-data-dir=${profile}`, '--window-size=960,640', 'about:blank'],
{ stdio: ['ignore', 'ignore', 'pipe'] });

const CAM = [0, 7, 18], LOOK = [0, 5, -10], FOV = 50, W = 960, H = 640;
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
    const sums = [0, 0, 0]; let n = 0; let lumSum = 0; let lumSq = 0;
    for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
      if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
      const i = (y * img.width + x) * 4;
      sums[0] += px[i]; sums[1] += px[i + 1]; sums[2] += px[i + 2]; n++;
      const lum = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
      lumSum += lum; lumSq += lum * lum;
    }
    const rgb = sums.map((s) => s / n);
    const mean = lumSum / n;
    // stddev luminance: tepi tajam tinggi, blur DOF menurunkannya
    // walau mean disc hampir tetap (blur mengawetkan mean).
    const std = Math.sqrt(Math.max(lumSq / n - mean * mean, 0));
    return { rgb, mean, std, n };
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
    child.once('exit', (code) => reject(new Error(`Chromium exit ${code}: ${log}`)));
  });
  const pages = await (await fetch(`${devtools}/json/list`)).json();
  cdp = new CdpClient(pages.find((p) => p.type === 'page').webSocketDebuggerUrl,
    { timeoutMs: 120_000 });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride',
    { width: W, height: H, deviceScaleFactor: 1, mobile: false });

  const shot = async (bundlePath, label, probes, quality, view = {}) => {
    const cam = view.cam ?? CAM;
    const look = view.look ?? LOOK;
    const url = `${base}/?bundle=${encodeURIComponent(bundlePath)}&capture=1&freecam=1`
      + `&cam=${cam.join(',')}&look=${look.join(',')}&fov=${FOV}&quality=${quality}`;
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
      position: ${JSON.stringify(cam)}, lookAt: ${JSON.stringify(look)},
      fov: ${FOV}, shadows: true })`);
    await new Promise((r) => { setTimeout(r, 1000); });
    const { data } = await cdp.send('Page.captureScreenshot',
      { format: 'png', fromSurface: true, captureBeyondViewport: false });
    const png = Buffer.from(data, 'base64');
    await mkdir(out, { recursive: true });
    await writeFile(join(out, `${label}.png`), png);
    const stats = await cdp.evaluate(
      `${ANALYZE}(${JSON.stringify(`data:image/png;base64,${data}`)}, ${JSON.stringify(probes)})`);
    return { pngSha256: sha256(png), ...stats };
  };

  const probes = {
    // Halo di celah antara neon cyan dan magenta (latar tower).
    halo: { a: project([1.3, 7, -10]), r: 8 },
    neonCore: { a: project([0, 6, -10]), r: 6 },
    normalBlock: { a: project([-13, 4, -12]), r: 10 },
    sky: { a: project([-16, 16, -30]), r: 12 },
    ground: { a: project([10, 0, 4]), r: 10 },
    // Tepi kanan tower (muka depan z=-22) melawan langit: disc
    // straddle tepi tajam untuk stddev DOF terisolasi.
    towerEdge: { a: project([4, 12, -22]), r: 8 },
  };
  const shots = {};
  for (const quality of ['low', 'standard', 'desktop']) {
    shots[quality] = await shot('/post-bundle.json', `post-${quality}`, probes, quality);
    // Benchmark staged SwiftShader per tier (bukan GPU asli).
    shots[quality].bench = await cdp.evaluate(
      'window.__ROPLAY_CAPTURE__.measureFps({ warmupFrames: 3, sampleFrames: 12 })');
    const state = await cdp.evaluate('window.__ROPLAY_CAPTURE__.getState()');
    shots[quality].post = state.renderStats.post;
    shots[quality].renderStats = state.renderStats;
  }
  // Varian terisolasi desktop (P3): baseline semua-off vs
  // DOF-only kamera utama; baseline senja vs SunRays-only
  // kamera menghadap matahari ClockTime 17,5 (arah celestial
  // ~[0,96;0,15;-0,25], look = CAM + arah*28).
  const raysView = { cam: CAM, look: [26.9, 11.2, 11] };
  const raysProbes = {
    sunCenter: { a: [480, 320], r: 10 },
    rayPath: { a: [380, 400], r: 12 },
    skyAbove: { a: [480, 180], r: 12 },
  };
  const isolated = {};
  for (const [name, view, probeSet] of [
    ['baseline', {}, probes],
    ['dof', {}, probes],
    ['raysBaseline', raysView, raysProbes],
    ['rays', raysView, raysProbes],
  ]) {
    isolated[name] = await shot(
      `/post-${name}.json`, `post-isolated-${name}`, probeSet, 'desktop', view);
    const state = await cdp.evaluate('window.__ROPLAY_CAPTURE__.getState()');
    isolated[name].post = state.renderStats.post;
    isolated[name].variant = isolatedVariants[name];
    isolated[name].view = { cam: view.cam ?? CAM, look: view.look ?? LOOK };
  }
  const lo = shots.low.probes, st = shots.standard.probes, de = shots.desktop.probes;
  const baseShot = isolated.baseline, dofShot = isolated.dof;
  const raysBase = isolated.raysBaseline, raysShot = isolated.rays;
  const assertions = [
    ['halo bloom magenta desktop di tepi batang neon',
      (de.halo.rgb[0] + de.halo.rgb[2]) / 2
        > (st.halo.rgb[0] + st.halo.rgb[2]) / 2 + 6,
      `desktop rgb=${de.halo.rgb.map((v) => v.toFixed(0)).join(',')} standard rgb=${st.halo.rgb.map((v) => v.toFixed(0)).join(',')}`],
    ['inti neon tetap jenuh magenta desktop',
      de.neonCore.rgb[0] > 150 && de.neonCore.rgb[2] > 100,
      `rgb=${de.neonCore.rgb.map((v) => v.toFixed(0)).join(',')}`],
    ['standard lebih jenuh dari low (CC+exposure)',
      (st.normalBlock.rgb[0] - st.normalBlock.rgb[2])
        > (lo.normalBlock.rgb[0] - lo.normalBlock.rgb[2]) + 15,
      `standard rgb=${st.normalBlock.rgb.map((v) => v.toFixed(0)).join(',')} low rgb=${lo.normalBlock.rgb.map((v) => v.toFixed(0)).join(',')}`],
    ['langit siang tetap biru di semua tier',
      [lo, st, de].every((p) => p.sky.rgb[2] > p.sky.rgb[0] + 15),
      `sky low=${lo.sky.rgb.map((v) => v.toFixed(0)).join(',')} desktop=${de.sky.rgb.map((v) => v.toFixed(0)).join(',')}`],
    ['low tanpa multi-pass/target',
      shots.low.post.passes === 1 && shots.low.post.targets === 0
        && shots.low.post.active === false,
      JSON.stringify(shots.low.post)],
    ['standard satu composite, satu target',
      shots.standard.post.passes === 2 && shots.standard.post.targets === 1
        && shots.standard.post.effects.includes('FXAA')
        && !shots.standard.post.effects.includes('BloomEffect'),
      JSON.stringify(shots.standard.post)],
    ['desktop bloom chain + depth',
      shots.desktop.post.passes === 5 && shots.desktop.post.targets === 3
        && shots.desktop.post.bloom === true && shots.desktop.post.depth === true
        && shots.desktop.post.effects.includes('BloomEffect')
        && shots.desktop.post.effects.includes('DepthOfFieldEffect'),
      JSON.stringify(shots.desktop.post)],
    ['DOF terisolasi: label efek tepat satu + FXAA, depth tanpa bloom',
      JSON.stringify(dofShot.post.effects)
        === JSON.stringify(['DepthOfFieldEffect', 'FXAA'])
        && dofShot.post.passes === 2 && dofShot.post.targets === 1
        && dofShot.post.depth === true && dofShot.post.bloom === false
        && JSON.stringify(baseShot.post.effects) === JSON.stringify(['FXAA']),
      `dof=${JSON.stringify(dofShot.post)} baseline=${JSON.stringify(baseShot.post)}`],
    ['DOF terisolasi: piksel tepi tower ter-blur vs baseline semua-off',
      dofShot.probes.towerEdge.std < baseShot.probes.towerEdge.std * 0.75,
      `std dof=${dofShot.probes.towerEdge.std.toFixed(1)} baseline=${baseShot.probes.towerEdge.std.toFixed(1)} n=${dofShot.probes.towerEdge.n}/${baseShot.probes.towerEdge.n}`],
    ['SunRays terisolasi: label efek tepat satu + FXAA, tanpa bloom/depth',
      JSON.stringify(raysShot.post.effects)
        === JSON.stringify(['SunRaysEffect', 'FXAA'])
        && raysShot.post.passes === 2 && raysShot.post.targets === 1
        && raysShot.post.bloom === false && raysShot.post.depth === false
        && JSON.stringify(raysBase.post.effects) === JSON.stringify(['FXAA']),
      `rays=${JSON.stringify(raysShot.post)} baseline=${JSON.stringify(raysBase.post)}`],
    ['SunRays terisolasi: piksel jalur radial lebih terang vs baseline senja',
      // Probe langit di atas matahari (tidak jenuh seperti pusat
      // cakram): tap radial menuju matahari mengangkat mean jauh
      // di atas baseline; ambang +20 jauh di bawah margin teramati.
      raysShot.probes.skyAbove.mean > raysBase.probes.skyAbove.mean + 20,
      `skyAbove mean rays=${raysShot.probes.skyAbove.mean.toFixed(1)} baseline=${raysBase.probes.skyAbove.mean.toFixed(1)} n=${raysShot.probes.skyAbove.n}/${raysBase.probes.skyAbove.n}`],
  ];
  const assertionCounts = {
    passed: assertions.filter(([, pass]) => pass).length,
    total: assertions.length,
  };
  const report = {
    gitHead, gitTrackedDirty, proofMode, verifiedAgainstHead,
    unverifiedReason, sourceDigest, distDigest,
    bundleSha256: sha256(fixture),
    variantBundleSha256: Object.fromEntries(
      Object.entries(isolatedVariants).map(([name]) => [
        name, sha256(bundles[`/post-${name}.json`])])),
    camera: { cam: CAM, look: LOOK, fov: FOV, viewport: [W, H] },
    shots,
    isolated,
    assertionCounts,
    assertions: assertions.map(
      ([label, pass, detail]) => ({ label, pass, detail })),
  };
  await writeFile(join(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  for (const [label, pass, detail] of assertions) {
    console.log(`${pass ? 'PASS' : 'FAIL'} ${label}: ${detail}`);
  }
  console.log(`assertions ${assertionCounts.passed}/${assertionCounts.total} PASS`);
  for (const quality of ['low', 'standard', 'desktop']) {
    console.log(`bench SwiftShader ${quality}: ${JSON.stringify(shots[quality].bench)}`);
  }
  console.log(`HEAD ${report.gitHead}${report.gitTrackedDirty ? ' (dirty)' : ''} mode=${proofMode}${verifiedAgainstHead ? '' : ' UNVERIFIED'} artefak: ${out}`);
  if (assertions.some(([, pass]) => !pass)) process.exitCode = 1;
} finally {
  cdp?.close();
  child.kill('SIGTERM');
  server.close();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
