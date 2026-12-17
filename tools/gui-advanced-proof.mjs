#!/usr/bin/env node
/**
 * Bukti slice17 (ADR-0054), melalui build produksi mode play
 * (bukan capture: dispatch GUI aktif): screenshot panel GUI
 * advanced + interaksi DOM nyata (hover/pressed/klik
 * ImageButton, ketik+Enter TextBox, scroll ScrollingFrame,
 * mutasi part ViewportFrame) yang sampai ke Luau. Kontrol
 * memakai bundle sama; hanya ScreenGui Enabled=false.
 * Benchmark = biaya render SwiftShader (bukan GPU asli).
 * Pakai: npm run proof:gui-advanced [-- --out <dir>] [--skip-build]
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { CdpClient, findChromium } from './mcp/roplayMcp.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const { values } = parseArgs({ options: {
  out: { type: 'string', default: '/tmp/roplay-gui-advanced' },
  'skip-build': { type: 'boolean', default: false },
} });
const out = resolve(values.out);
const fixturePath = 'test/fixtures/gui-advanced-bundle.json';
const sourcePaths = [fixturePath, 'tools/gui-advanced-proof.mjs', 'tools/fixtures/make-gui-advanced-fixture.mjs',
  'tools/mcp/roplayMcp.mjs', 'src', 'public', 'index.html', 'package.json', 'package-lock.json',
  'vite.config.ts', 'tsconfig.json', '.env', '.env.local', '.env.production', '.env.production.local'];
const W = 960, H = 640;
const benchmark = { warmupFrames: 3, sampleFrames: 12 };
const takes = ['overview', 'interacted', 'disabled'];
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
// Lock bersama: build dist dipakai bersama semua --out.
const lockPath = '/tmp/roplay-gui-advanced-proof.lock';
// Lock kernel flock dipegang proses python yang mati saat
// stdin ditutup (exit proof), tanpa orphan sleep.
const { spawn: spawnLock } = await import('node:child_process');
const lockHolder = spawnLock('python3', ['-c',
  'import fcntl,sys; f=open(sys.argv[1],"w");' +
  'fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB);' +
  'print("locked",flush=True); sys.stdin.read()',
  lockPath], { stdio: ['pipe', 'pipe', 'ignore'] });
const locked = await new Promise((resolveWait) => {
  let data = '';
  lockHolder.stdout.on('data', (chunk) => {
    data += chunk;
    if (data.includes('locked')) resolveWait(true);
  });
  lockHolder.on('exit', () => resolveWait(false));
  setTimeout(() => resolveWait(false), 5000);
});
if (!locked) {
  throw new Error('proof gui-advanced lain sedang berjalan (dist bersama)');
}
lockHolder.unref();
lockHolder.stdin.unref?.();
lockHolder.stdout.unref?.();
let child, cdp, server, profile;
const release = () => { try { lockHolder.stdin.end(); } catch {} };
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
  for (const label of takes) await rm(join(out, `gui-advanced-${label}.png`), { force: true });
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
    for (const inst of bundle.instances) {
      if (inst.className === 'ScreenGui') {
        inst.properties = { ...(inst.properties ?? {}), Enabled: false };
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
  profile = await mkdtemp(join(tmpdir(), 'roplay-gui-advanced-chromium-'));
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
  await cdp.send('Emulation.setFocusEmulationEnabled',
    { enabled: true }).catch(() => {});
  await cdp.send('Page.bringToFront').catch(() => {});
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
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (expr, label) => {
    const deadline = Date.now() + 30_000;
    for (;;) {
      const value = await cdp.evaluate(expr, 10_000,
        { fatalTimeout: false }).catch(() => null);
      if (value) return value;
      if (Date.now() > deadline) {
        throw new Error(`timeout menunggu ${label}`);
      }
      await sleep(150);
    }
  };
  const loadBundle = async (bundleName) => {
    const params = new URLSearchParams({
      bundle: `/bundles/${bundleName}.json`,
      quality: report.quality,
    });
    const url = `${base}/?${params}`;
    const nav = await cdp.send('Page.navigate', { url });
    if (nav.errorText) {
      throw new Error(`navigasi ${bundleName} gagal: ${nav.errorText}`);
    }
    await waitFor(`location.href === ${JSON.stringify(url)}
      && document.body?.dataset.ready === '1'`, `ready ${bundleName}`);
    await waitFor(
      `document.querySelector('[data-name="Panel"]') !== null`,
      'panel GUI');
    await sleep(400);
  };
  const shot = async (label) => {
    const { data } = await cdp.send('Page.captureScreenshot',
      { format: 'png', fromSurface: true, captureBeyondViewport: false });
    const png = Buffer.from(data, 'base64');
    const file = `gui-advanced-${label}.png`;
    await writeFile(join(out, file), png);
    report.shots[label] = { file, pngSha256: sha256(png) };
  };
  const collect = () => cdp.evaluate(`(() => {
    const q = (name) =>
      document.querySelector('[data-name="' + name + '"]');
    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height,
        display: getComputedStyle(el).display };
    };
    const scroll = q('ScrollList');
    const box = q('NameBox');
    // TextBox = wrapper div + editor native saudara anak
    // GuiObject (Dot PR84); value/placeholder milik editor.
    const boxEditor = box?.querySelector('[data-text-editor]');
    const button = q('PlayButton');
    const badge = q('Badge');
    const preview = q('Preview');
    const canvas = preview?.querySelector('canvas');
    let canvasPixels = 0;
    const canvasColors = new Set();
    if (canvas) {
      const ctx = canvas.getContext('2d');
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      for (let i = 0; i < img.data.length; i += 16) {
        if (img.data[i + 3] > 0) {
          canvasPixels++;
          canvasColors.add(
            img.data[i] + ',' + img.data[i + 1] + ',' + img.data[i + 2]);
        }
      }
    }
    return {
      title: q('Title')?.textContent ?? null,
      status: q('Status')?.textContent ?? null,
      panel: rect(q('Panel')),
      screenDisplay: q('GuiAdvanced')?.style.display ?? null,
      panelRadius: q('Panel')?.style.borderRadius ?? null,
      panelGradient: q('Panel')?.style.backgroundImage ?? null,
      scroll: scroll ? {
        direction: scroll.dataset.scrollingDirection,
        elastic: scroll.dataset.elasticBehavior,
        scrollHeight: scroll.scrollHeight,
        clientHeight: scroll.clientHeight,
        scrollTop: scroll.scrollTop,
        overflowX: scroll.style.overflowX,
      } : null,
      item3Display: q('Item3')?.style.display ?? null,
      item4: rect(q('Item4')),
      cell9: rect(q('Cell9')),
      box: box ? { tag: boxEditor?.tagName.toLowerCase(),
        wrapperTag: box.tagName.toLowerCase(),
        value: boxEditor?.value,
        placeholder: boxEditor?.placeholder,
        readOnly: boxEditor?.readOnly } : null,
      buttonImage: button?.dataset.image ?? null,
      buttonFilter: button?.style.filter ?? null,
      badgeTransform: badge?.style.transform ?? null,
      badgeOrigin: badge?.style.transformOrigin ?? null,
      viewport: preview ? {
        parts: preview.dataset.viewportParts,
        polygons: preview.dataset.viewportPolygons,
        camera: preview.dataset.viewportCamera,
        cameraFov: preview.dataset.viewportCameraFov,
        canvasPixels, canvasColors: canvasColors.size,
      } : null,
      hudStats: window.__playtest?.hud?.stats ?? null,
      scriptErrors: window.__playtest?.scriptErrors?.() ?? null,
      output: window.__playtest?.output?.() ?? [],
    };
  })()`);

  await loadBundle('fixture');
  report.initial = await collect();
  await shot('overview');
  report.bench = { backend: 'SwiftShader (bukan GPU asli)', ...benchmark,
    ...await cdp.evaluate(
      `window.__ROPLAY_CAPTURE__.measureFps(${JSON.stringify(benchmark)})`) };

  // Interaksi DOM nyata -> Luau (mode play, dispatch aktif).
  report.hover = await cdp.evaluate(`(() => {
    const button = document.querySelector('[data-name="PlayButton"]');
    button.dispatchEvent(new PointerEvent('pointerenter',
      { bubbles: true }));
    const hover = { image: button.dataset.image,
      filter: button.style.filter };
    button.dispatchEvent(new PointerEvent('pointerdown',
      { bubbles: true }));
    const pressed = { image: button.dataset.image,
      filter: button.style.filter };
    button.dispatchEvent(new PointerEvent('pointerup',
      { bubbles: true }));
    button.click();
    return { hover, pressed };
  })()`);
  await waitFor(
    `document.querySelector('[data-name="Status"]')
      ?.textContent.includes('klik=1')`, 'status klik');
  // Input CDP asli (klik+ketik+Enter): event fokus sintetis
  // tidak terkirim dokumen headless yang belum fokus.
  await cdp.send('Page.bringToFront').catch(() => {});
  const boxRect = await cdp.evaluate(`(() => {
    const r = document.querySelector('[data-name="NameBox"]')
      .getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await cdp.send('Input.dispatchMouseEvent', {
      type, x: boxRect.x, y: boxRect.y, button: 'left', clickCount: 1,
    });
  }
  await sleep(300);
  report.textBoxClick = await collect();
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown', key: 'a', code: 'KeyA',
    windowsVirtualKeyCode: 65, modifiers: 2,
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp', key: 'a', code: 'KeyA',
    windowsVirtualKeyCode: 65, modifiers: 2,
  });
  await cdp.send('Input.insertText', { text: 'rizky' });
  await sleep(300);
  report.textBoxStep = await cdp.evaluate(`(() => {
    const box = document.querySelector('[data-name="NameBox"]')
      ?.querySelector('[data-text-editor]');
    return { focused: document.activeElement === box,
      value: box?.value,
      hudStats: window.__playtest?.hud?.stats ?? null };
  })()`);
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown', key: 'Enter', code: 'Enter',
    windowsVirtualKeyCode: 13,
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp', key: 'Enter', code: 'Enter',
    windowsVirtualKeyCode: 13,
  });
  await sleep(600);
  report.textBoxAfter = await collect();
  await waitFor(
    `document.querySelector('[data-name="Status"]')
      ?.textContent.includes('textbox=rizky enter=true')`,
    'status textbox');
  await cdp.evaluate(`(() => {
    const scroll = document.querySelector('[data-name="ScrollList"]');
    scroll.scrollTop = 120;
    scroll.dispatchEvent(new Event('scroll'));
  })()`);
  await waitFor(
    `document.querySelector('[data-name="Status"]')
      ?.textContent.includes('scroll=120')`, 'status scroll');
  const drawsBefore = report.initial.hudStats?.viewportDraws ?? 0;
  await cdp.evaluate(`window.__playtest.contexts.client.run(
    'local gui = game:GetService("Players").LocalPlayer.PlayerGui' +
    '.GuiAdvanced.Panel.Preview.World.KubusMerah ' +
    'gui.Color = Color3.new(0, 1, 0)', 'proof-gui')`);
  await waitFor(
    `(window.__playtest?.hud?.stats?.viewportDraws ?? 0) > ${drawsBefore}`,
    'viewport redraw sesudah mutasi part');
  report.interacted = await collect();
  await shot('interacted');

  await loadBundle('disabled');
  report.disabled = await collect();
  await shot('disabled');

  const init = report.initial;
  const after = report.interacted;
  const off = report.disabled;
  const f = (n) => Number(n ?? 0).toFixed(1);
  report.assertions = [
    ['Panel gradient/corner + judul + status awal tampil',
      init.title === 'GUI ADVANCED'
        && init.status === 'status: siap'
        && init.panel?.width > 900
        && init.panelRadius === '18px'
        && init.panelGradient.includes('linear-gradient'),
      `title=${init.title} status=${init.status} radius=${init.panelRadius}`],
    ['ScrollingFrame Y/Never bisa scroll; Item3 hidden reflow',
      init.scroll?.direction === 'Y'
        && init.scroll?.elastic === 'Never'
        && init.scroll?.scrollHeight > init.scroll?.clientHeight
        && init.item3Display === 'none',
      `scroll ${init.scroll?.clientHeight}->${init.scroll?.scrollHeight} item3=${init.item3Display}`],
    ['UIGridLayout sel 9 di baris ketiga; UIScale badge',
      init.cell9?.y > init.panel?.y + 150
        && init.badgeTransform === 'scale(1.15)',
      `cell9 y=${f(init.cell9?.y)} badge=${init.badgeTransform}`],
    ['TextBox wrapper+input asli value/placeholder editable',
      init.box?.wrapperTag === 'div'
        && init.box?.tag === 'input' && init.box?.value === 'halo'
        && init.box?.placeholder === 'ketik nama…'
        && init.box?.readOnly === false,
      JSON.stringify(init.box)],
    ['ImageButton hover/pressed image + AutoButtonColor',
      report.hover?.hover?.image === 'rbxassetid://1002'
        && report.hover?.pressed?.image === 'rbxassetid://1003'
        && report.hover?.pressed?.filter.startsWith('brightness(0.72'),
      JSON.stringify(report.hover)],
    ['ViewportFrame canvas 4 part berwarna dari kamera authored',
      init.viewport?.parts === '4'
        && Number(init.viewport?.polygons) > 0
        && init.viewport?.cameraFov === '55'
        && !String(init.viewport?.camera).includes('decoy')
        && init.viewport?.canvasPixels > 500
        && init.viewport?.canvasColors >= 4,
      JSON.stringify(init.viewport)],
    ['Klik/TextBox/scroll DOM sampai Luau (status akhir scroll)',
      after.status === 'status: scroll=120'
        && after.scroll?.scrollTop === 120
        && after.box?.value === 'rizky',
      `status=${after.status} scrollTop=${after.scroll?.scrollTop} box=${after.box?.value}`],
    ['Mutasi part viewport = dirty GUI + redraw canvas',
      (after.hudStats?.viewportDraws ?? 0) >
        (init.hudStats?.viewportDraws ?? 0),
      `draws ${init.hudStats?.viewportDraws} -> ${after.hudStats?.viewportDraws}`],
    ['Kontrol ScreenGui Enabled=false menyembunyikan panel',
      off.screenDisplay === 'none' && off.panel?.width === 0,
      `screen display=${off.screenDisplay} panel width=${off.panel?.width}`],
    ['Tidak ada script error; benchmark SwiftShader median',
      (init.scriptErrors?.length ?? 1) === 0
        && (after.scriptErrors?.length ?? 1) === 0
        && report.bench.samples === benchmark.sampleFrames
        && Number.isFinite(report.bench.fpsMedian)
        && report.bench.fpsMedian > 0,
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
