#!/usr/bin/env node
/**
 * Bukti piksel browser untuk tiling material (Dot PR#64 P3):
 * test unit hanya membaca teks shader/flag, jadi script ini
 * me-render fixture tall wedge di Chromium headless (SwiftShader)
 * dan menegaskan dari piksel screenshot bahwa:
 *   1. repeat pola benar-benar berulang vertikal di muka belakang
 *      DAN sisi wedge tinggi (regresi proyeksi XZ: v/u konstan
 *      membuat scanline nyaris konstan);
 *   2. bayangan wedge jatuh di tanah (region bayangan jauh lebih
 *      gelap dari tanah terang);
 *   3. fog authored menenggelamkan wedge jauh ke warna horizon
 *      (kontras pola hilang), wedge dekat tetap berpola.
 * Laporan mengikat hasil ke git HEAD + SHA-256 bundle/screenshot.
 *
 * Pakai: npm run proof:tiling-pixel [-- --out <dir>] [--skip-build]
 * Tanpa --skip-build, dist dibangun ulang dulu supaya piksel
 * berasal dari HEAD yang dilaporkan.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { CdpClient, findChromium } from './mcp/roplayMcp.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const { values } = parseArgs({ options: {
  out: { type: 'string', default: '/tmp/roplay-tiling-pixel' },
  'skip-build': { type: 'boolean', default: false },
} });
const out = resolve(values.out);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

if (!values['skip-build']) {
  execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit' });
}
const fixture = await readFile(join(root, 'test/fixtures/material-tiling-pixel-bundle.json'));
const fogBundle = JSON.parse(fixture);
const lighting = fogBundle.instances.find((i) => i.className === 'Lighting');
Object.assign(lighting.properties, {
  FogStart: 45, FogEnd: 130, FogColor: { $type: 'Color3', value: [0.435, 0.702, 0.91] },
});
const bundles = {
  '/pixel-bundle.json': fixture,
  '/pixel-fog-bundle.json': Buffer.from(JSON.stringify(fogBundle)),
};
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png' };
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (bundles[path]) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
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
const profile = await mkdtemp(join(tmpdir(), 'roplay-tiling-chromium-'));
const child = spawn(executable, ['--headless=new', '--no-sandbox', '--disable-gpu-sandbox',
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage',
  '--no-first-run', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
  `--user-data-dir=${profile}`, '--window-size=960,640', 'about:blank'],
{ stdio: ['ignore', 'ignore', 'pipe'] });

// Kamera + proyeksi titik dunia -> piksel, cermin freecam fixture.
const CAM = [26, 20, 58], LOOK = [0, 13, 0], FOV = 50, W = 960, H = 640;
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

// Statistik piksel dihitung di halaman (decode PNG screenshot).
const ANALYZE = `(async (dataUrl, probes) => {
  const img = new Image();
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = dataUrl; });
  const canvas = document.createElement('canvas');
  canvas.width = img.width; canvas.height = img.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const px = ctx.getImageData(0, 0, img.width, img.height).data;
  const lum = (x, y) => {
    const i = (Math.round(y) * img.width + Math.round(x)) * 4;
    return 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
  };
  const rgb = (x, y) => {
    const i = (Math.round(y) * img.width + Math.round(x)) * 4;
    return [px[i], px[i + 1], px[i + 2]];
  };
  const disc = ([cx, cy], r) => {
    const vals = [], sums = [0, 0, 0];
    for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
      vals.push(lum(x, y));
      const c = rgb(x, y); sums[0] += c[0]; sums[1] += c[1]; sums[2] += c[2];
    }
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const std = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length);
    return { mean, std, rgb: sums.map((s) => s / vals.length) };
  };
  const scan = ([x0, y0], [x1, y1]) => {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
    const vals = [];
    for (let i = 0; i <= n; i++) vals.push(lum(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n));
    const smooth = vals.map((_, i) =>
      (vals[Math.max(0, i - 1)] + vals[i] + vals[Math.min(n, i + 1)]) / 3);
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    // Pita pola: lintasan histeresis mengelilingi mean. Scanline
    // hasil collapse UV nyaris konstan (0-1 lintasan); repeat
    // vertikal nyata melintasi mean berkali-kali.
    let transitions = 0, band = 0;
    for (const v of smooth) {
      const next = v > mean + 3 ? 1 : v < mean - 3 ? -1 : band;
      if (band !== 0 && next !== band) transitions++;
      band = next;
    }
    const std = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length);
    return { transitions, mean, std, samples: vals.length };
  };
  const out = {};
  for (const [name, probe] of Object.entries(probes)) {
    out[name] = probe.kind === 'scan' ? scan(probe.a, probe.b) : disc(probe.a, probe.r);
  }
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

  const shot = async (bundlePath, label, probes) => {
    const url = `${base}/?bundle=${encodeURIComponent(bundlePath)}&capture=1&freecam=1`
      + `&cam=${CAM.join(',')}&look=${LOOK.join(',')}&fov=${FOV}`;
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
    // capture=1 mematikan shadow demi kecepatan; entrypoint resmi
    // menyalakannya lagi per shot (spec.shadows) + render eksplisit.
    await cdp.evaluate(`window.__ROPLAY_CAPTURE__.setCamera({
      position: ${JSON.stringify(CAM)}, lookAt: ${JSON.stringify(LOOK)},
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

  const clear = await shot('/pixel-bundle.json', 'tall-wedge-clear', {
    // Scanline vertikal muka belakang (+Z) dan sisi kanan (+X).
    backScan: { kind: 'scan', a: project([0, 29, 2.01]), b: project([0, 3, 2.01]) },
    sideScan: { kind: 'scan', a: project([4.01, 28, 1.6]), b: project([4.01, 4, 1.6]) },
    shadowGround: { kind: 'disc', a: project([-16, 0, -7]), r: 12 },
    litGround: { kind: 'disc', a: project([16, 0, 16]), r: 12 },
  });
  const fog = await shot('/pixel-fog-bundle.json', 'tall-wedge-fog', {
    nearWedge: { kind: 'disc', a: project([0, 16, 2.01]), r: 14 },
    farWedge: { kind: 'disc', a: project([-75, 16, -92.99]), r: 10 },
    skyAboveFar: { kind: 'disc', a: project([-75, 38, -95]), r: 10 },
  });

  const p = clear.probes, f = fog.probes;
  const farSkyDiff = Math.hypot(...f.farWedge.rgb.map((v, i) => v - f.skyAboveFar.rgb[i]));
  const assertions = [
    ['repeat muka belakang wedge tinggi', p.backScan.transitions >= 10 && p.backScan.std >= 6,
      `transitions=${p.backScan.transitions} std=${p.backScan.std.toFixed(1)}`],
    ['repeat sisi wedge tinggi', p.sideScan.transitions >= 10 && p.sideScan.std >= 6,
      `transitions=${p.sideScan.transitions} std=${p.sideScan.std.toFixed(1)}`],
    ['bayangan di tanah', p.shadowGround.mean < p.litGround.mean * 0.8,
      `shadow=${p.shadowGround.mean.toFixed(1)} lit=${p.litGround.mean.toFixed(1)}`],
    ['fog menenggelamkan wedge jauh', farSkyDiff < 45 && f.farWedge.std < 4 && f.nearWedge.std > f.farWedge.std + 2,
      `farSkyDiff=${farSkyDiff.toFixed(1)} farStd=${f.farWedge.std.toFixed(1)} nearStd=${f.nearWedge.std.toFixed(1)}`],
  ];
  const report = {
    gitHead: git('rev-parse', 'HEAD'),
    gitTrackedDirty: git('status', '--porcelain', '--untracked-files=no') !== '',
    bundleSha256: sha256(fixture),
    fogBundleSha256: sha256(bundles['/pixel-fog-bundle.json']),
    camera: { cam: CAM, look: LOOK, fov: FOV, viewport: [W, H] },
    clear, fog,
    assertions: assertions.map(([name, pass, detail]) => ({ name, pass, detail })),
  };
  await writeFile(join(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  for (const [name, pass, detail] of assertions) {
    console.log(`${pass ? 'PASS' : 'FAIL'} ${name}: ${detail}`);
  }
  console.log(`HEAD ${report.gitHead}${report.gitTrackedDirty ? ' (dirty)' : ''} artefak: ${out}`);
  if (assertions.some(([, pass]) => !pass)) process.exitCode = 1;
} finally {
  cdp?.close();
  child.kill('SIGTERM');
  server.close();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
