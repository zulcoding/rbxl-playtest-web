import { ProxyRenderer, type PlayableState } from './render/ProxyRenderer';
import type { PlaytestBundle } from './bundle/validateBundle';
import fixtureBundle from '../test/fixtures/renderer-fixture-bundle.json';
import starObjUrl from '../test/fixtures/assets-local/star.obj?url';
import { PlaytestContexts } from './luau/DataModel';
import spikegameBundle from '../test/fixtures/spikegame-bundle.json';

/**
 * T05+T06 demo: playable character on the explicit-CFrame fixture.
 * WASD/arrows move camera-relative, Space jumps, drag orbits,
 * scroll zooms (camera pulls back at walls). Panel shows live
 * position/grounded/FPS/touching; window.__playtest exposes the
 * same state for headless verification (screenshot + FPS gate).
 */
const viewEl = document.querySelector<HTMLDivElement>('#view');
const panelEl = document.querySelector<HTMLDivElement>('#panel');
if (!viewEl || !panelEl) throw new Error('#view/#panel tidak ditemukan');

const assetUrls: Record<string, string> = { 'assets-local/star.obj': starObjUrl };

/**
 * T07 demo proof: hydrate SpikeGame bundle into isolated server +
 * client Luau contexts and read the live Instance tree from Luau.
 * The one-line result lands in the panel header (screenshot gate).
 */
let t07Line = 'T07 DataModel: memuat…';
const t07Proof = (async () => {
try {
  const output: string[] = [];
  const contexts = await PlaytestContexts.create(
    spikegameBundle as unknown as PlaytestBundle,
    {
      onOutput: (entry) => output.push(`[${entry.level}] ${entry.message}`),
    },
  );
  const snapshot = await contexts.server.snapshot();
  await contexts.server.run(
    `
    local pad = workspace:WaitForChild("CoinPad")
    local label = game.StarterGui.SpikeHud.ScoreLabel
    print(string.format(
      "CoinPad ScoreValue=%s tags=%s Material=%s label=%q target=%s",
      tostring(pad:GetAttribute("ScoreValue")),
      table.concat(pad:GetTags(), ","),
      tostring(pad.Material),
      label.Text,
      workspace.TargetRef.Value.Name
    ))
    `,
    't07-demo',
  );
  t07Line =
    `T07 DataModel server+client: ${snapshot.liveInstances} instance hidup, ` +
    `services=${snapshot.services.length}, telemetry=${contexts.telemetry().length} · ` +
    (output[0] ?? 'tanpa output');
} catch (err) {
  t07Line = `T07 DataModel ERROR: ${err instanceof Error ? err.message : String(err)}`;
}
})();
const renderer = new ProxyRenderer(viewEl);
const bundle = fixtureBundle as unknown as PlaytestBundle;

declare global {
  interface Window {
    __playtest?: {
      state: () => PlayableState | null;
      controller: unknown;
      camera: unknown;
    };
  }
}

try {
  const report = await renderer.loadBundle(bundle, {
    resolveAssetUrl: (localPath) => assetUrls[localPath] ?? localPath,
  });
  const controller = renderer.enablePlayable(bundle);
  window.__playtest = {
    state: () => renderer.playableState(),
    controller,
    camera: renderer.thirdPerson,
  };

  const header = [
    `bundle: ${bundle.meta.gameName} — ${report.total} instance, rendered ${report.rendered} · fallback ${report.fallback} · non-rendered ${report.nonRendered}`,
    `spawn: ${controller.spawn.instanceId ?? 'fallback'} @ (${controller.spawn.position.x.toFixed(1)}, ${controller.spawn.position.y.toFixed(1)}, ${controller.spawn.position.z.toFixed(1)}) · colliders ${controller.colliders.length} · killY ${controller.killY.toFixed(1)}`,
    'WASD jalan · Space lompat · drag orbit · scroll zoom',
    t07Line,
  ];
  void t07Proof.then(() => {
    header[3] = t07Line;
  });
  let lastPanel = 0;
  renderer.onPlayableFrame = (state) => {
    document.body.dataset.fps = state.fps.toFixed(1);
    document.body.dataset.frames = String(state.frames);
    const now = performance.now();
    if (now - lastPanel < 250) return;
    lastPanel = now;
    const p = state.position;
    panelEl.textContent = [
      ...header,
      `pos (${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}) grounded=${state.grounded} respawn=${state.respawnCount} camDist=${state.cameraDistance.toFixed(2)}`,
      `fps ${state.fps.toFixed(1)} (frames ${state.frames}, ${state.elapsedSeconds.toFixed(1)}s) touching: ${state.touching.join(', ') || '-'}`,
      `warnings (${report.warnings.length}): ${report.warnings.map((w) => w.code).join(', ')}`,
    ].join('\n');
  };
  panelEl.textContent = header.join('\n');
  for (const w of report.warnings) console.warn(`[renderer:${w.code}] ${w.instanceId ?? '-'}: ${w.detail}`);
  renderer.start();
  document.body.dataset.ready = '1';
} catch (err) {
  panelEl.textContent = `ERROR: ${err instanceof Error ? err.message : String(err)}`;
  document.body.dataset.ready = 'error';
  throw err;
}
