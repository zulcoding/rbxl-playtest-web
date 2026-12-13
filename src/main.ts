import { ProxyRenderer, type PlayableState } from './render/ProxyRenderer';
import type { PlaytestBundle } from './bundle/validateBundle';
import { PlaytestContexts } from './luau/DataModel';
import { WorldBridge } from './luau/WorldBridge';
import spikegameBundle from '../test/fixtures/spikegame-bundle.json';

/**
 * T08 demo: satu bundle SpikeGame untuk renderer + konteks Luau
 * server/client + WorldBridge. Script bundle asli jalan (SpikeServer
 * prompt -> skor -> RemoteEvent -> HudClient label). Demo otomatis
 * memicu prompt sekali sesudah ~1 detik: skor 0->10 di panel, CoinPad
 * naik + hijau lewat TweenService server, dirty flush ke Three+AABB.
 * WASD jalan, Space lompat, drag orbit, scroll zoom.
 */
const viewEl = document.querySelector<HTMLDivElement>('#view');
const panelEl = document.querySelector<HTMLDivElement>('#panel');
if (!viewEl || !panelEl) throw new Error('#view/#panel tidak ditemukan');

const bundle = spikegameBundle as unknown as PlaytestBundle;
const renderer = new ProxyRenderer(viewEl);

declare global {
  interface Window {
    __playtest?: {
      state: () => PlayableState | null;
      controller: unknown;
      camera: unknown;
      bridge?: WorldBridge;
      contexts?: PlaytestContexts;
      scoreText?: () => Promise<string>;
    };
  }
}

try {
  panelEl.textContent = 'memuat bundle…';
  const report = await renderer.loadBundle(bundle);
  panelEl.textContent = 'bundle siap, membuat konteks Luau…';
  const controller = renderer.enablePlayable(bundle);
  const output: string[] = [];
  const contexts = await PlaytestContexts.create(bundle, {
    onOutput: (entry) => output.push(`[${entry.level}] ${entry.message}`),
  });
  const bridge = new WorldBridge(contexts, renderer, controller);
  panelEl.textContent = 'konteks siap, sinkron avatar…';
  await bridge.syncInitial();
  panelEl.textContent = 'menjalankan script bundle…';
  await contexts.runBundleScripts();
  // Demo world mutation dari server Luau: prompt -> tween pad.
  await contexts.server.run(
    `
    local pad = workspace.CoinPad
    local TweenService = game:GetService("TweenService")
    pad:FindFirstChildOfClass("ProximityPrompt").Triggered:Connect(function()
      TweenService:Create(pad, TweenInfo.new(0.6, Enum.EasingStyle.Quad,
        Enum.EasingDirection.Out),
        { Position = pad.Position + Vector3.new(0, 2, 0),
          Color = Color3.new(0.2, 1, 0.3) }):Play()
    end)
    `,
    't08-demo-server',
  );
  const label = bundle.instances.find((i) => i.name === 'ScoreLabel')!;
  const prompt = bundle.instances.find((i) => i.className === 'ProximityPrompt')!;
  window.__playtest = {
    state: () => renderer.playableState(),
    controller,
    camera: renderer.thirdPerson,
    bridge,
    contexts,
    scoreText: () => contexts.client.getPropertyText(label.id, 'Text'),
  };

  let scoreLine = 'T08 bridge: skor label client = Skor: 0';
  let demoFired = false;
  let bridgeElapsed = 0;
  let frameInFlight = false;
  let accumulated = 0;
  renderer.externalFrame = (dt, input) => {
    accumulated += dt;
    if (frameInFlight) return;
    frameInFlight = true;
    const stepDt = Math.min(accumulated, 0.1);
    accumulated = 0;
    void (async () => {
      try {
        await bridge.frame(stepDt, input);
        bridgeElapsed += stepDt;
        if (!demoFired && bridgeElapsed > 1.2) {
          demoFired = true;
          await contexts.server.firePrompt(prompt.id);
        }
        if (bridge.stats.frames % 15 === 0) {
          const text = await contexts.client.getPropertyText(label.id, 'Text');
          scoreLine =
            `T08 bridge: label client "${text}" · flush=${bridge.stats.flushes} ` +
            `entries=${bridge.stats.entriesApplied} telemetry=${contexts.telemetry().length}`;
          document.body.dataset.score = text;
        }
      } catch (err) {
        scoreLine = `T08 bridge ERROR: ${err instanceof Error ? err.message : String(err)}`;
      } finally {
        frameInFlight = false;
      }
    })();
  };

  const header = [
    `bundle: ${bundle.meta.gameName} — ${report.total} instance, rendered ${report.rendered} · fallback ${report.fallback} · non-rendered ${report.nonRendered}`,
    `spawn: ${controller.spawn.instanceId ?? 'fallback'} @ (${controller.spawn.position.x.toFixed(1)}, ${controller.spawn.position.y.toFixed(1)}, ${controller.spawn.position.z.toFixed(1)}) · colliders ${controller.colliders.length}`,
    'WASD jalan · Space lompat · drag orbit · scroll zoom · prompt demo otomatis ~1 detik',
  ];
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
      scoreLine,
      `pos (${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}) grounded=${state.grounded} respawn=${state.respawnCount} camDist=${state.cameraDistance.toFixed(2)}`,
      `fps ${state.fps.toFixed(1)} (frames ${state.frames}) touching: ${state.touching.join(', ') || '-'}`,
      output.slice(-2).join(' · '),
    ].join('\n');
  };
  panelEl.textContent = [...header, scoreLine].join('\n');
  renderer.start();
  document.body.dataset.ready = '1';
} catch (err) {
  panelEl.textContent = `ERROR: ${err instanceof Error ? err.message : String(err)}`;
  document.body.dataset.ready = 'error';
  throw err;
}
