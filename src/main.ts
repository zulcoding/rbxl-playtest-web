import { ProxyRenderer, type PlayableState } from './render/ProxyRenderer';
import type { PlaytestBundle } from './bundle/validateBundle';
import {
  dispatchPromptPhase,
  dispatchPromptTrigger,
  mergePromptEntries,
  PlaytestContexts,
} from './luau/DataModel';
import { WorldBridge } from './luau/WorldBridge';
import { DomHud } from './gui/DomHud';
import { PromptOverlay } from './gui/PromptOverlay';
import type { PromptEntry } from './luau/DataModel';
import spikegameBundle from '../test/fixtures/spikegame-bundle.json';

/**
 * T10 demo: bundle SpikeGame + WorldBridge + HUD DOM + prompt +
 * NPC. Prompt CoinPad tampil sebagai overlay HTML saat avatar
 * dalam MaxActivationDistance; tekan E / klik prompt -> Triggered
 * server+client -> SpikeServer skor -> RemoteEvent -> label DOM
 * "Skor: 10" (tanpa auto-fire demo lagi). NPC server Luau patroli
 * Humanoid:MoveTo bolak-balik. WASD jalan, Space lompat, E prompt,
 * drag orbit (tembus HUD non-tombol), scroll zoom.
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
      hud?: DomHud;
      prompts?: PromptOverlay;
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
  const hud = new DomHud(viewEl, {
    onButtonClick: (id) => {
      void contexts.client.fireGuiClick(id);
    },
  });
  const promptOverlay = new PromptOverlay(viewEl, {
    onTrigger: (id) => {
      // Bundle: server revalidasi dulu, client hanya bila lolos.
      // Runtime: hanya konteks pemilik (Dot PR#10 B1+B2).
      void dispatchPromptTrigger(contexts, id);
    },
    onHoldPhase: (id, phase) => {
      void dispatchPromptPhase(contexts, id, phase);
    },
  });
  window.addEventListener('keydown', (event) => {
    promptOverlay.keyDown(event.code, event.repeat);
  });
  window.addEventListener('keyup', (event) => {
    promptOverlay.keyUp(event.code);
  });
  window.addEventListener('blur', () => promptOverlay.blur());
  let promptEntries: PromptEntry[] = [];
  let hudRefreshQueued = false;
  let hudRefreshAgain = false;
  const refreshHud = () => {
    // Dirty yang datang saat refresh berjalan tidak boleh
    // tertelan (B1): tandai dan ulangi sekali sesudahnya,
    // supaya prompt yang server pindahkan/destroy di tengah
    // hold benar-benar hilang dari pilihan overlay.
    if (hudRefreshQueued) {
      hudRefreshAgain = true;
      return;
    }
    hudRefreshQueued = true;
    void (async () => {
      try {
        do {
          hudRefreshAgain = false;
          const snapshot = await contexts.client.guiSnapshot();
          hud.update(snapshot, {
            width: viewEl.clientWidth, height: viewEl.clientHeight,
          }, bridge.guiWorldOverrides);
          hud.updateProjection(renderer.activeCamera, {
            width: viewEl.clientWidth, height: viewEl.clientHeight,
          });
          const [serverPrompts, clientPrompts] = await Promise.all([
            contexts.server.promptSnapshot(),
            contexts.client.promptSnapshot(),
          ]);
          // Server otoritatif prompt bundle; salinan client
          // bundle dibuang (B1), runtime client tetap tampil.
          promptEntries = mergePromptEntries(serverPrompts, clientPrompts);
        } while (hudRefreshAgain);
      } finally {
        hudRefreshQueued = false;
      }
    })();
  };
  bridge.onGuiDirty = refreshHud;
  window.addEventListener('resize', () => refreshHud());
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
  // Demo NPC T10: Model + Humanoid patroli Humanoid:MoveTo.
  await contexts.server.run(
    `
    local npc = Instance.new("Model")
    npc.Name = "PatrolNpc"
    local humanoid = Instance.new("Humanoid")
    humanoid.WalkSpeed = 8
    humanoid.Parent = npc
    local hrp = Instance.new("Part")
    hrp.Name = "HumanoidRootPart"
    hrp.Size = Vector3.new(2, 2, 1)
    hrp.Position = Vector3.new(10, 3, -6)
    hrp.Color = Color3.fromRGB(59, 130, 246)
    hrp.CanCollide = false
    hrp.Parent = npc
    local head = Instance.new("Part")
    head.Name = "Head"
    head.Size = Vector3.new(1.2, 1.2, 1.2)
    head.Position = Vector3.new(10, 4.6, -6)
    head.Color = Color3.fromRGB(245, 205, 48)
    head.CanCollide = false
    head.Parent = npc
    npc.PrimaryPart = hrp
    npc.Parent = workspace
    local points = { Vector3.new(-10, 3, -6), Vector3.new(10, 3, -6) }
    local index = 1
    humanoid.MoveToFinished:Connect(function(reached)
      print("[T10] NPC MoveToFinished " .. tostring(reached))
      index = index % #points + 1
      humanoid:MoveTo(points[index])
    end)
    humanoid:MoveTo(points[index])
    print("[T10] NPC patroli mulai")
    `,
    't10-demo-npc',
  );
  await contexts.client.run(
    `
    local Players = game:GetService("Players")
    local TweenService = game:GetService("TweenService")
    local hudGui = Players.LocalPlayer:WaitForChild("PlayerGui"):WaitForChild("SpikeHud")
    local label = hudGui:WaitForChild("ScoreLabel")
    local button = Instance.new("TextButton")
    button.Name = "ClickButton"
    button.Text = "Klik +1"
    button.Position = UDim2.new(0, 16, 0, 76)
    button.Size = UDim2.new(0, 220, 0, 44)
    button.BackgroundColor3 = Color3.fromRGB(37, 99, 235)
    button.TextColor3 = Color3.new(1, 1, 1)
    button.TextSize = 20
    button.Parent = hudGui
    local corner = Instance.new("UICorner")
    corner.CornerRadius = UDim.new(0, 12)
    corner.Parent = button
    local clicks = 0
    button.MouseButton1Click:Connect(function()
      clicks += 1
      label.Text = "Klik: " .. tostring(clicks)
      print("[T09] tombol diklik " .. tostring(clicks))
      TweenService:Create(button, TweenInfo.new(0.35, Enum.EasingStyle.Quad,
        Enum.EasingDirection.Out),
        { BackgroundColor3 = Color3.fromRGB(22, 163, 74) }):Play()
    end)
    local image = Instance.new("ImageLabel")
    image.Name = "BadgeImage"
    image.Image = "rbxassetid://123456789"
    image.Position = UDim2.new(1, -116, 0, 16)
    image.Size = UDim2.new(0, 100, 0, 64)
    image.BackgroundTransparency = 1
    image.Parent = hudGui
    local billboard = Instance.new("BillboardGui")
    billboard.Name = "PadBillboard"
    billboard.Size = UDim2.new(0, 180, 0, 44)
    billboard.StudsOffset = Vector3.new(0, 3.5, 0)
    billboard.MaxDistance = 120
    billboard.Parent = workspace:WaitForChild("CoinPad")
    local billLabel = Instance.new("TextLabel")
    billLabel.Name = "PadLabel"
    billLabel.Text = "CoinPad"
    billLabel.Size = UDim2.new(1, 0, 1, 0)
    billLabel.BackgroundColor3 = Color3.fromRGB(17, 24, 39)
    billLabel.BackgroundTransparency = 0.25
    billLabel.TextColor3 = Color3.new(1, 1, 1)
    billLabel.TextSize = 20
    billLabel.Parent = billboard
    `,
    't09-demo-client',
  );
  refreshHud();
  window.__playtest = {
    state: () => renderer.playableState(),
    controller,
    camera: renderer.thirdPerson,
    bridge,
    contexts,
    hud,
    prompts: promptOverlay,
    scoreText: async () => {
      const snapshot = await contexts.client.guiSnapshot();
      const find = (nodes: typeof snapshot.screen): string => {
        for (const node of nodes) {
          if (node.name === 'ScoreLabel') return String(node.props.Text ?? '');
          const inner = find(node.children);
          if (inner) return inner;
        }
        return '';
      };
      return find(snapshot.screen);
    },
  };

  let scoreLine = 'T10 prompt+NPC: label = Skor: 0';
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
        if (bridge.stats.frames % 15 === 0) {
          const text = await window.__playtest!.scoreText!();
          scoreLine =
            `T10 prompt+NPC: label "${text}" · promptEls=${promptOverlay.elementCount} ` +
            `visible=${promptOverlay.visibleIds.join(',') || '-'} ` +
            `triggers=${promptOverlay.stats.triggers} ` +
            `moves=${bridge.stats.moveRequests}/${bridge.stats.moveFinishedTrue} ` +
            `telemetry=${contexts.telemetry().length}`;
          document.body.dataset.score = text;
          document.body.dataset.promptVisible =
            promptOverlay.visibleIds.join(',');
          document.body.dataset.triggers =
            String(promptOverlay.stats.triggers);
        }
      } catch (err) {
        scoreLine = `T10 ERROR: ${err instanceof Error ? err.message : String(err)}`;
      } finally {
        frameInFlight = false;
      }
    })();
  };

  const header = [
    `bundle: ${bundle.meta.gameName} — ${report.total} instance, rendered ${report.rendered} · fallback ${report.fallback} · non-rendered ${report.nonRendered}`,
    `spawn: ${controller.spawn.instanceId ?? 'fallback'} @ (${controller.spawn.position.x.toFixed(1)}, ${controller.spawn.position.y.toFixed(1)}, ${controller.spawn.position.z.toFixed(1)}) · colliders ${controller.colliders.length}`,
    'WASD jalan · Space lompat · E prompt · drag orbit · scroll zoom · klik tombol HUD/prompt',
  ];
  let lastPanel = 0;
  let lastPromptUpdate = performance.now();
  renderer.onPlayableFrame = (state) => {
    hud.updateProjection(renderer.activeCamera, {
      width: viewEl.clientWidth, height: viewEl.clientHeight,
    });
    const nowMs = performance.now();
    promptOverlay.update(
      promptEntries, controller.position, renderer.activeCamera,
      { width: viewEl.clientWidth, height: viewEl.clientHeight },
      controller.colliders,
      Math.min((nowMs - lastPromptUpdate) / 1000, 0.1),
    );
    lastPromptUpdate = nowMs;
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
