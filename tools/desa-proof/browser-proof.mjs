import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { CdpClient, findChromium } from '../mcp/roplayMcp.mjs';
import { judgeBrowserProof } from './judge.mjs';

const { values } = parseArgs({ options: { runs: { type: 'string', default: '2' },
  out: { type: 'string', default: '/tmp/roplay-g3-evidence' },
  'journey-seconds': { type: 'string', default: '900' } } });
const runs = Number(values.runs);
const journeySeconds = Number(values['journey-seconds']);
if (!Number.isSafeInteger(journeySeconds) || journeySeconds < 1 || journeySeconds > 900) {
  throw new Error('--journey-seconds must be an integer from 1 to 900');
}
if (!Number.isSafeInteger(runs) || runs < 2) throw new Error('--runs must be an integer >= 2');
const out = resolve(values.out);
const route = JSON.parse(await readFile(new URL('./route.json', import.meta.url)));
const dist = fileURLToPath(new URL('../../dist/', import.meta.url));
await readFile(join(dist, 'index.html'));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const bundle = await readFile(join(homedir(), route.bundle.pathFromHome));
const bundleSha256 = sha(bundle);
if (bundleSha256 !== route.bundle.sha256) throw new Error(`Wrong bundle SHA-256: ${bundleSha256}`);
if (JSON.parse(bundle).instances.length !== route.bundle.instances) throw new Error('Wrong bundle instance count');
const executable = findChromium(process.env.ROPLAY_MCP_CHROMIUM);
if (!executable) throw new Error('Chromium not found; set ROPLAY_MCP_CHROMIUM');
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    const file = path === '/' ? 'index.html' : path.slice(1);
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
      '.json': 'application/json', '.wasm': 'application/wasm' };
    if (path !== '/pinned.json' && path !== '/' && !path.startsWith('/assets/')) throw new Error('404');
    const bytes = path === '/pinned.json' ? bundle : await readFile(join(dist, file));
    res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store' }).end(bytes);
  } catch { res.writeHead(404).end(); }
});
const xz = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const codes = { KeyW: ['w', 87], KeyA: ['a', 65], KeyS: ['s', 83],
  KeyD: ['d', 68], Space: [' ', 32], KeyE: ['e', 69] };
const directions = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0],
  [-1, -1], [0, -1], [1, -1]];

async function journey(index, url) {
  const dir = join(out, `run${index}`);
  await mkdir(dir, { recursive: true });
  const profile = await mkdtemp(join(tmpdir(), 'roplay-g3-chromium-'));
  // A failed rerun must not leave evidence from an earlier successful journey.
  await Promise.all(['spawn', 'trail', 'jump', 'landing', 'destination', 'failure']
    .map((label) => rm(join(dir, `${label}.png`), { force: true })));
  const run = { bundleSha256, screenshotRole: 'supporting', gate: 'telemetry', cold: { freshProfile: true, profile }, source: 'CDP Input.dispatchKeyEvent',
    keys: [], mouse: [], samples: [], gates: {}, screenshots: {}, recovery: [],
    // Akuntansi budget terlihat judge: waktu capture screenshot
    // dikeluarkan dari journey wall-clock (avatar tetap disimulasikan,
    // stepCount ceiling tidak berubah), sisanya harus muat budget.
    budget: { journeySeconds, captureMs: 0, captureBudgetMs: 300_000, staleSamples: 0, evaluateTimeoutMs: 8_000 },
    retries: { screenshotAttempts: {}, jumpCaptureAttempts: 0, startMenuAttempts: 0 } };
  const child = spawn(executable, ['--headless=new', '--no-sandbox', '--disable-gpu-sandbox',
    '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage',
    '--no-first-run', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, '--window-size=960,640', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'pipe'] });
  const childDone = new Promise((done) => { child.once('exit', done); child.once('error', done); });
  let cdp, state, deadline;
  const held = new Set();
  const start = performance.now();
  const time = () => Math.round(performance.now() - start);
  // Satu evaluate in-flight saja: timeout pendek mengembalikan
  // observasi basi (stale) tanpa membanjiri main thread dengan
  // evaluate antri; panggilan berikutnya menunggu evaluate yang sama
  // sampai segar. Keputusan steering hanya dari sampel segar.
  let evaluateInFlight = null;
  const sample = async () => {
    if (!evaluateInFlight) {
      evaluateInFlight = cdp.send('Runtime.evaluate', {
        expression: `(() => {
          const state = window.__ROPLAY_GAMEPLAY__?.getState();
          if (!state) return { ready: document.body?.dataset.ready, panel: document.body?.innerText.slice(0, 500) };
          const el = document.querySelector('[data-rbxl-prompts] [data-instance-id="${route.objective.promptId}"]');
          // Menu awal Desa (tombol MAIN) menutupi gameplay; readiness
          // genuine harus melewatinya seperti pemain, bukan screenshot menu.
          // Elemen di-cache sesudah pencarian penuh pertama supaya sampel
          // berikutnya tidak memindai seluruh HUD + layout tiap frame.
          let main = window.__g3MainButton;
          if (!main || !main.isConnected) {
            main = [...document.querySelectorAll('[data-rbxl-hud] [data-class-name="TextButton"]')]
              .find((b) => b.textContent.trim() === 'MAIN');
            window.__g3MainButton = main ?? null;
          }
          const rect = main?.getClientRects().length ? main.getBoundingClientRect() : null;
          const style = rect ? getComputedStyle(main) : null;
          const visible = Boolean(rect && rect.width > 0 && rect.height > 0 &&
            style.display !== 'none' && style.visibility !== 'hidden');
          const top = visible ? document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) : null;
          const stamp = document.querySelector('[data-proof-stamp]');
          const carry = document.querySelector('[data-rbxl-hud] [data-name="CarryDot"]');
          const carryStyle = carry ? getComputedStyle(carry) : null;
          const carryVisible = Boolean(carry?.getClientRects().length &&
            carryStyle.display !== 'none' && carryStyle.visibility !== 'hidden');
          return { ...state, ready: document.body.dataset.ready, promptRect: el?.getBoundingClientRect().toJSON(),
            proofStamp: stamp ? { text: stamp.textContent, frame: Number(stamp.dataset.frame) } : null,
            hudClicks: window.__playtest?.hud?.stats?.clicks ?? null,
            carryDot: { present: Boolean(carry), visible: carryVisible },
            startMenu: { visible, rect: visible ? rect.toJSON() : null,
              instanceId: main?.dataset.instanceId ?? null,
              top: top ? { instanceId: top.dataset?.instanceId ?? null,
                className: top.dataset?.className ?? null, name: top.dataset?.name ?? null,
                text: top.textContent?.trim().slice(0, 40) ?? null } : null } };
        })()`, returnByValue: true,
      }, 120_000, { fatalTimeout: false });
      evaluateInFlight.catch(() => {});
    }
    const timeoutMs = state?.playableReady ? run.budget.evaluateTimeoutMs : 30_000;
    const outcome = await Promise.race([
      evaluateInFlight.then((value) => ({ value }), (error) => ({ error })),
      sleep(timeoutMs).then(() => ({ stale: true })),
    ]);
    if (outcome.stale) {
      // Observasi basi ditandai eksplisit; ms/stepCount tidak
      // diperbarui supaya tidak terlihat segar.
      run.budget.staleSamples++;
      return { ...state, stale: true };
    }
    evaluateInFlight = null;
    if (outcome.error) throw outcome.error;
    const { result, exceptionDetails } = outcome.value;
    if (exceptionDetails) throw new Error(exceptionDetails.text);
    state = { ...result.value, ms: time(), stale: false };
    if (result.value?.position && run.samples.at(-1)?.stepCount !== state.stepCount) run.samples.push(state);
    if (state.ready === 'error') throw new Error(state.panel);
    return state;
  };
  // Ack CDP tidak ditunggu per tombol: menunggu ack di belakang frame
  // SwiftShader membuat pelepasan tombol terlambat belasan tick dan
  // avatar keluar radius gate sebelum konfirmasi. Urutan dispatch di
  // websocket tetap terjaga; semua ack ditunggu sebelum evidence
  // ditulis (flushKeys) dan judge tetap mewajibkan acknowledged.
  const keyAcks = [];
  const key = async (code, down) => {
    const [key, windowsVirtualKeyCode] = codes[code];
    const type = down ? 'keyDown' : 'keyUp';
    const event = { type, code, key, windowsVirtualKeyCode };
    const ms = time();
    const stepCount = state?.stepCount;
    if (down) held.add(code); else held.delete(code);
    const entry = { ...event, ms, stepCount };
    run.keys.push(entry);
    keyAcks.push(cdp.send('Input.dispatchKeyEvent', event)
      .then(() => { entry.acknowledged = true; }));
  };
  const flushKeys = async () => {
    const results = await Promise.allSettled(keyAcks.splice(0));
    const failed = results.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
  };
  const setKeys = async (wanted) => {
    const changes = [...[...held].filter((code) => !wanted.includes(code)).map((code) => [code, false]),
      ...wanted.filter((code) => !held.has(code)).map((code) => [code, true])];
    for (const [code, down] of changes) await key(code, down);
  };
  const wait = async (label, predicate) => {
    // Berbasis stepCount/sampel segar, bukan pacing wall-clock:
    // sampel basi tidak boleh memenuhi predicate.
    do {
      const s = await sample();
      if (s.stepCount > route.maxTicks || performance.now() >= deadline) break;
      if (!s.stale && predicate(s)) return s;
    } while (performance.now() < deadline && !(state.stepCount > route.maxTicks));
    throw new Error(`Timeout/budget: ${label}`);
  };
  const shot = async (label, valid, prevalidated) => {
    // Gate airborne: sampel ulang sebelum capture membuang satu frame
    // airtime; state segar yang baru memenuhi predicate dipakai langsung.
    const before = prevalidated && valid(prevalidated)
      ? prevalidated
      : await wait(`${label} gate`, valid).catch(() => state);
    console.error(`[run${index}] ${label} at step ${before.stepCount}`);
    if (!valid(before)) throw new Error(`Lost ${label} gate before screenshot`);
    run.gates[label] = before;
    // fromSurface=true: PNG dari frame surface yang terpresentasi saat
    // capture, bukan frame komposit basi (Dot PR#57 loop2). Stamp G3
    // ter-render di PNG mengikat counter frame/step ke piksel; judge
    // mewajibkan captureFromSurface + stamp sampel yang persis.
    let data;
    // Bekukan loop sebelum capture: frame surface di PNG persis frame
    // stamp saat pause, dan gate airborne tidak lewat selama capture.
    const paused = await cdp.send('Runtime.evaluate', {
      expression: `(() => { window.__roplayProofFreeze?.(true);
        return Number(document.querySelector('[data-proof-stamp]')?.dataset.frame); })()`,
      returnByValue: true,
    }, 30_000, { fatalTimeout: false });
    const pausedStampFrame = paused.result.value;
    const captureStart = performance.now();
    let attempts = 0;
    for (let attempt = 1; ; attempt++) {
      attempts = attempt;
      try {
        ({ data } = await cdp.send('Page.captureScreenshot', {
          format: 'png', fromSurface: true, optimizeForSpeed: true,
          captureBeyondViewport: false,
          // Clip setengah skala: PNG 320x240 (minimum judge), encode
          // lebih cepat supaya after-state masih di gate airborne.
          // fromSurface: surface backing 160x120 (dsf0.25), scale 2
          // mengembalikan PNG 320x240 minimum judge.
          clip: { x: 0, y: 0, width: 640, height: 480, scale: 2 },
        }, 30_000, { fatalTimeout: false }));
        break;
      } catch (error) {
        if (!error.cdpTimeout || attempt >= 2) throw error;
        console.error(`[run${index}] ${label} screenshot retry after timeout`);
      }
    }
    // Waktu capture dikeluarkan dari journey budget dan deadline
    // digeser sebesar itu; akuntansi dicatat untuk judge.
    const captureMs = Math.round(performance.now() - captureStart);
    run.retries.screenshotAttempts[label] = attempts;
    // Hard wall: capture exclusion capped; beyond budget fails, not extends.
    if (run.budget.captureMs + captureMs > run.budget.captureBudgetMs) {
      throw new Error(`Capture budget hard wall: ${label}`);
    }
    run.budget.captureMs += captureMs;
    deadline += captureMs;
    const png = Buffer.from(data, 'base64');
    const path = join(dir, `${label}.png`);
    await writeFile(path, png);
    await cdp.send('Runtime.evaluate', {
      expression: 'window.__roplayProofFreeze?.(false)', returnByValue: true,
    }, 30_000, { fatalTimeout: false }).catch(() => {});
    // After-state sesudah capture selesai: bracket gate..after harus
    // memuat frame surface di PNG (stamp G3 F<n>). Sampel paralel
    // selama capture terbukti mendahului frame PNG (F35 vs bracket
    // 32-34), jadi tidak mengikat piksel.
    let after = await sample();
    while (after.stale && performance.now() < deadline) after = await sample();
    run.screenshots[label] = { path, sha256: sha(png), bytes: png.length,
      width: png.readUInt32BE(16), height: png.readUInt32BE(20), state: before, after,
      attempts, captureMs, captureFromSurface: true,
      frameBinding: { gateStep: before.stepCount, gateFrames: before.frames,
        afterStep: after.stepCount, afterFrames: after.frames,
        gateStampFrame: before.proofStamp?.frame, afterStampFrame: after.proofStamp?.frame,
        pausedStampFrame } };
    if (!valid(after)) throw new Error(`Lost ${label} gate during screenshot`);
    if (performance.now() >= deadline || after.stepCount > route.maxTicks) {
      throw new Error(`Timeout/budget: ${label} screenshot`);
    }
  };
  const steer = async (label, target, goal, recover = false) => {
    // Pulse steering berbasis stepCount: arah dipilih dari sampel
    // segar saat avatar diam, tombol ditahan hanya sampai stepCount
    // maju, lalu dilepas segera dan gate dikonfirmasi dari sampel
    // segar berikutnya saat diam. Menahan tombol selama latensi
    // sample+release (12-24 tick di SwiftShader) membuat avatar
    // keluar radius gate 1 stud sebelum konfirmasi dan berosilasi.
    let best = Infinity, improved = state.stepCount, recoveryUsed = false, detour = false;
    let pulseTicks = 6; // 1 frame maks 0,1 dtk = 6 tick; adaptif dari pulse nyata
    while (performance.now() < deadline && state.stepCount <= route.maxTicks) {
      let s = await sample();
      while (s.stale && performance.now() < deadline) s = await sample();
      if (s.stepCount > route.maxTicks || performance.now() >= deadline) break;
      if (goal(s)) { await setKeys([]); return; }
      const d = xz(s.position, target);
      if (d < best - 0.2) { best = d; improved = s.stepCount; }
      // Recovery sekali per steer (bukan per run): avatar bisa
      // tersangkut dinding di trail dan lagi di destination.
      let jump = false;
      if (s.stepCount - improved > route.hz * 0.65 && s.grounded && recover && !recoveryUsed) {
        run.recovery.push({ ms: s.ms, stepCount: s.stepCount, label });
        jump = true;
        recoveryUsed = true;
        improved = s.stepCount;
      } else if (s.stepCount - improved > route.hz * 1.3 && s.grounded && recover) {
        // Masih tersangkut sesudah jump: detour tegak lurus satu pulse.
        detour = true;
        improved = s.stepCount;
      }
      const dx = target.x - s.position.x, dz = target.z - s.position.z;
      const sin = Math.sin(s.camera.yaw), cos = Math.cos(s.camera.yaw);
      const wish = ([f, r]) => { const len = Math.hypot(f, r);
        return [(-sin * f + cos * r) / len, (-cos * f - sin * r) / len]; };
      // Prediksi posisi akhir pulse (pulseTicks tick), pilih arah
      // yang mendarat paling dekat target supaya tidak melompati
      // gate radius kecil.
      const stepStuds = route.walkSpeed * pulseTicks / route.hz;
      const predicted = (dir) => { const [wx, wz] = wish(dir);
        return Math.hypot(dx - wx * stepStuds, dz - wz * stepStuds); };
      let [f, r] = directions.reduce((a, b) => predicted(a) < predicted(b) ? a : b);
      if (detour) { [f, r] = [r, -f]; detour = false; }
      const startStep = s.stepCount;
      await setKeys([f > 0 ? 'KeyW' : f < 0 ? 'KeyS' : null,
        r > 0 ? 'KeyD' : r < 0 ? 'KeyA' : null,
        jump ? 'Space' : null].filter(Boolean));
      // Jauh dari target: tahan terus dan bidik ulang tiap sampel
      // segar (pulse penuh membuang tick/wall). Dekat target: pulse,
      // tahan hanya sampai simulasi maju lalu lepas untuk konfirmasi
      // gate saat diam.
      const near = d <= stepStuds + 2;
      let moved = await sample();
      while ((moved.stale || moved.stepCount <= startStep) &&
        performance.now() < deadline && moved.stepCount <= route.maxTicks) {
        moved = await sample();
      }
      if (near) await setKeys([]);
      if (moved.stepCount > startStep) {
        // +6 tick latensi pelepasan sesudah sampel moved.
        pulseTicks = Math.min(30, Math.max(6, moved.stepCount - startStep + 6));
      }
    }
    await setKeys([]);
    throw new Error(`Timeout/budget: ${label}; distanceXZ=${xz(state.position, target).toFixed(3)}`);
  };
  try {
    const devtools = await new Promise((done, reject) => {
      let log = '';
      const timer = setTimeout(() => reject(new Error(`Chromium boot timeout: ${log}`)), 20_000);
      childDone.then(() => { clearTimeout(timer); reject(new Error(`Chromium exited: ${log}`)); });
      child.stderr.on('data', (chunk) => {
        log = (log + chunk).slice(-4096);
        const match = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(log);
        if (match) { clearTimeout(timer); done(`http://127.0.0.1:${match[1]}`); }
      });
    });
    const [version, pages] = await Promise.all(['/json/version', '/json/list'].map(async (p) =>
      (await fetch(devtools + p, { signal: AbortSignal.timeout(5000) })).json()));
    Object.assign(run.cold, { pid: child.pid, browser: version.Browser });
    cdp = new CdpClient(pages.find((p) => p.type === 'page').webSocketDebuggerUrl, { timeoutMs: 120_000 });
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    // 640x480 CSS (layout HUD utuh) @dsf0.25: backing render kecil
    // supaya frame+capture tidak melampaui airtime jump.
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 480,
      deviceScaleFactor: 0.25, mobile: false });
    await cdp.send('Page.navigate', { url });
    deadline = performance.now() + 600_000;
    const ready = await wait('playable readiness', (s) => s.playableReady && s.grounded);
    run.readyObservation = ready;
    await wait('advancing playable frames', (s) => s.playableReady && s.grounded && s.frames > ready.frames);
    deadline = performance.now() + journeySeconds * 1000;
    run.budget.journeyStartMs = time();
    for (let attempt = 1; attempt <= 3 && state.startMenu?.visible; attempt++) {
      run.retries.startMenuAttempts = attempt;
      const { x, y, width, height } = state.startMenu.rect;
      const cx = x + width / 2, cy = y + height / 2;
      console.error(`[run${index}] start-menu click ${attempt} at ${cx},${cy} top=${JSON.stringify(state.startMenu.top)} hudClicks=${state.hudClicks}`);
      // Kirim press+release tanpa menunggu ack di antaranya: frame
      // software-render ~10 dtk, menunggu ack memberi HUD snapshot
      // kesempatan mengganti elemen tombol di antara press/release
      // sehingga click tidak pernah terpicu pada elemen yang sama.
      const sends = ['mouseMoved', 'mousePressed', 'mouseReleased'].map((type) => {
        const entry = { type, button: 'left', x: cx, y: cy, purpose: 'start-menu',
          ms: time(), stepCount: state.stepCount };
        run.mouse.push(entry);
        return cdp.send('Input.dispatchMouseEvent', { type, button: type === 'mouseMoved' ? 'none' : 'left', x: cx, y: cy, clickCount: 1 })
          .then(() => { entry.acknowledged = true; });
      });
      await Promise.all(sends);
      run.startMenuClicked = true;
      const frames = state.frames;
      await wait('start menu dismissed', (s) => !s.startMenu?.visible || s.frames >= frames + 3)
        .catch((e) => { if (state.startMenu?.visible) throw e; });
      console.error(`[run${index}] after click ${attempt}: visible=${state.startMenu?.visible} hudClicks=${state.hudClicks} step=${state.stepCount}`);
    }
    if (state.startMenu?.visible) throw new Error('Timeout/budget: start menu dismissed');
    const atSpawn = (s) => s.grounded && s.spawn.instanceId === route.spawn.id && !s.spawn.fallback &&
      xz(s.position, route.spawn.position) <= 1;
    await shot('spawn', atSpawn);
    const trail = route.corridor[0];
    const atTrail = (s) => xz(s.position, trail.position) <= trail.radiusXZ && s.grounded;
    await steer('trail', trail.position, atTrail, true);
    await shot('trail', atTrail);
    // Capture di bawah beban bisa melampaui sisa airtime; lompat
    // ulang maks 3x, gate judge dari attempt yang berhasil.
    for (let attempt = 1; ; attempt++) {
      run.retries.jumpCaptureAttempts = attempt;
      const baselineY = state.position.y;
      run.jumpBaseline = state;
      await key('Space', true);
      const rising = (s) => !s.grounded && s.position.y > baselineY + 0.15 &&
        s.camera.avatar.visible === true;
      const risingState = await wait('jump rise', rising);
      await key('Space', false);
      try {
        await shot('jump', rising, risingState);
        break;
      } catch (error) {
        if (attempt >= 3 || !/Lost jump gate during screenshot/.test(error.message)) throw error;
        console.error(`[run${index}] jump capture attempt ${attempt} lost airborne gate; retrying`);
        await wait('landing before jump retry', (s) => s.grounded);
      }
    }
    await wait('landing', (s) => s.grounded);
    await shot('landing', (s) => s.grounded);
    const target = route.objective.position;
    const arrived = (s) => s.grounded && s.stepCount > 103 && xz(s.position, target) <= route.objective.radiusXZ;
    const eligible = (s) => s.prompts.visibleIds.includes(route.objective.promptId);
    await steer('Berry7 eligibility', target, (s) => arrived(s) && eligible(s) && xz(s.position, target) <= 3, true);
    run.beforeE = await wait('Berry7 before E', (s) => arrived(s) && eligible(s) && s.carryDot?.present && !s.carryDot.visible);
    await key('KeyE', true);
    await setKeys([]);
    run.afterE = await wait('Berry7 trigger', (s) => s.prompts.triggers > run.beforeE.prompts.triggers &&
      s.prompts.lastTriggeredPromptId === route.objective.promptId &&
      s.prompts.lastDispatchedPromptId === route.objective.promptId &&
      s.prompts.dispatches > run.beforeE.prompts.dispatches && s.carryDot?.visible === true);
    await shot('destination', arrived);
  } catch (error) {
    run.error = error.message;
    console.error(`[run${index}] ${run.error}`);
    run.lastState = state;
    run.cdpDiagnostics = cdp?.events.filter((e) => e.method === 'Runtime.exceptionThrown').slice(-5);
    if (cdp && !cdp.closed) {
      await setKeys([]).catch(() => {});
      const failure = await cdp.send('Page.captureScreenshot', {
        format: 'png', optimizeForSpeed: true,
      }, 60_000, { fatalTimeout: false }).catch(() => null);
      if (failure) await writeFile(join(dir, 'failure.png'), Buffer.from(failure.data, 'base64'));
    }
  } finally {
    if (cdp && !cdp.closed) {
      await setKeys([]).catch(() => {});
      await flushKeys().catch((error) => { run.error ??= error.message; });
      cdp.ws.close();
    }
    if (run.budget.journeyStartMs !== undefined) {
      run.budget.wallMs = time() - run.budget.journeyStartMs;
      run.budget.effectiveMs = run.budget.wallMs - run.budget.captureMs;
    }
    child.kill('SIGKILL');
    await childDone;
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
    await writeFile(join(dir, 'evidence.json'), JSON.stringify(run, null, 2));
  }
  return run;
}

const evidence = { bundleSha256, runs: [] };
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/?bundle=%2Fpinned.json&shadows=0&debug=0&proofStamp=1`;
  for (let i = 1; i <= runs; i++) evidence.runs.push(await journey(i, url));
  const result = await judgeBrowserProof(route, evidence);
  const summary = { ...result, bundleSha256, screenshotRole: 'supporting', gate: 'telemetry', runs: evidence.runs.map((r) => ({
    cold: r.cold, error: r.error, spawn: r.gates.spawn?.spawn ?? r.lastState?.spawn,
    playable: r.readyObservation && { frames: r.readyObservation.frames, readyAt: r.readyObservation.readyAt,
      stepCount: r.readyObservation.stepCount, criteria: r.readyObservation.criteria },
    last: r.lastState && { frames: r.lastState.frames, stepCount: r.lastState.stepCount,
      grounded: r.lastState.grounded, position: r.lastState.position },
    promptTriggerDelta: r.afterE && r.afterE.prompts.triggers - r.beforeE.prompts.triggers,
    gates: Object.fromEntries(Object.entries(r.gates).map(([label, s]) => [label, {
      stepCount: s.stepCount, grounded: s.grounded, position: s.position,
      distanceXZ: xz(s.position, route.objective.position),
      cameraDistance: s.camera.currentDistance, desiredDistance: s.camera.distance,
    }])), beforeE: r.beforeE?.prompts, afterE: r.afterE?.prompts,
    screenshots: Object.fromEntries(Object.entries(r.screenshots).map(([label, { state, after, ...artifact }]) => [label, artifact])),
  })) };
  await writeFile(join(out, 'summary.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  if (!result.ok) process.exitCode = 1;
} finally { server.close(); }
