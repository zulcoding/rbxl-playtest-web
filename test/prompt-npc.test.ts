import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type {
  BundleInstance,
  PlaytestBundle,
} from '../src/bundle/validateBundle';
import { vec3, type Collider } from '../src/character/aabb';
import {
  CharacterController, IDLE_INPUT, type CharacterInput,
} from '../src/character/controller';
import { ProxyRenderer } from '../src/render/ProxyRenderer';
import {
  dispatchPromptTrigger,
  mergePromptEntries,
  PlaytestContexts,
  promptActivationAgree,
  type PromptEntry,
} from '../src/luau/DataModel';
import { replayPinnedPromptAfterCas } from '../src/gui/promptReplay';
import { WorldBridge } from '../src/luau/WorldBridge';
import { JumpPulseLatch } from '../src/input/hostInput';
import {
  keyCodeToCode,
  PromptOverlay,
  selectVisiblePrompts,
} from '../src/gui/PromptOverlay';
import type { OutputEntry } from '../src/luau/ILuauEngine';

/**
 * T10 ProximityPrompt + Humanoid MoveTo: snapshot/jarak/LOS/
 * eksklusivitas, overlay HTML (textContent, belakang kamera,
 * orphan 0), E/klik/hold/reset/repeat, Triggered(player) server+
 * client, NPC MoveTo garis lurus datar (WalkSpeed, facing, clamp
 * overshoot, zero-distance, cancel tanpa finished palsu, Destroy
 * bersih, timeout 8 detik terblokir), player auto-move + input
 * manual, dirty sync NPC, Touched/TouchEnded tanpa flicker di
 * tepi + CanCollide=false.
 */

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

class FakeElement {
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  #text = '';
  readonly listeners = new Map<string, Array<(e: unknown) => void>>();
  constructor(readonly tagName: string) {}
  get textContent(): string {
    return this.#text;
  }
  set textContent(value: string) {
    this.#text = value;
    for (const child of this.children) child.parent = null;
    this.children = [];
  }
  appendChild(child: FakeElement): FakeElement {
    child.remove();
    child.parent = this;
    this.children.push(child);
    return child;
  }
  remove(): void {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((c) => c !== this);
      this.parent = null;
    }
  }
  addEventListener(name: string, fn: (e: unknown) => void): void {
    const list = this.listeners.get(name) ?? [];
    list.push(fn);
    this.listeners.set(name, list);
  }
  dispatch(name: string): { stopped: boolean } {
    const event = {
      stopped: false,
      stopPropagation() {
        this.stopped = true;
      },
    };
    for (const fn of this.listeners.get(name) ?? []) fn(event);
    return event;
  }
  findText(text: string): FakeElement | undefined {
    if (this.#text === text) return this;
    for (const child of this.children) {
      const found = child.findText(text);
      if (found) return found;
    }
    return undefined;
  }
}

function installFakeDom(): FakeElement {
  const container = new FakeElement('div');
  (globalThis as { document?: unknown }).document = {
    createElement: (tag: string) => new FakeElement(tag),
  };
  cleanups.push(() => {
    delete (globalThis as { document?: unknown }).document;
  });
  return container;
}

const typed = (type: string, value: unknown) => ({ $type: type, value });
const part = (
  id: string, name: string, parentId: string,
  position: [number, number, number], size: [number, number, number],
  extra: Record<string, unknown> = {},
): BundleInstance => ({
  id, className: 'Part', name, parentId,
  properties: {
    Size: typed('Vector3', size),
    CFrame: typed('CFrame', {
      position, rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    }),
    Anchored: true,
    ...extra,
  },
});

function bundle(instances: BundleInstance[]): PlaytestBundle {
  return {
    schemaVersion: 1,
    meta: {
      gameName: 'T10Fixture',
      exportedAt: '2026-12-13T00:00:00Z',
      exporterVersion: '0.1.0',
    },
    instances,
    scripts: [],
    assets: [],
  };
}

const root: BundleInstance[] = [
  { id: 'game', className: 'DataModel', name: 'DataModel', parentId: null },
  { id: 'game/workspace', className: 'Workspace', name: 'Workspace', parentId: 'game' },
  {
    id: 'game/replicatedstorage', className: 'ReplicatedStorage',
    name: 'ReplicatedStorage', parentId: 'game',
  },
  part('game/workspace/floor', 'Floor', 'game/workspace', [0, -0.5, 0], [60, 1, 60]),
  {
    id: 'game/workspace/spawn', className: 'SpawnLocation', name: 'Spawn',
    parentId: 'game/workspace',
    properties: {
      Size: typed('Vector3', [6, 1, 6]),
      CFrame: typed('CFrame', {
        position: [8, 0.5, 8], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      }),
      Neutral: true, Enabled: true, Anchored: true,
    },
  },
  part('game/workspace/pada', 'PadA', 'game/workspace', [0, 0.25, 0], [4, 0.5, 4], {
    CanCollide: false,
  }),
  {
    id: 'game/workspace/pada/prompt', className: 'ProximityPrompt',
    name: 'PromptA', parentId: 'game/workspace/pada',
    properties: {
      ActionText: 'Ambil', ObjectText: 'PadA',
      RequiresLineOfSight: false,
    },
  },
  part('game/workspace/padb', 'PadB', 'game/workspace', [3, 0.25, 0], [4, 0.5, 4], {
    CanCollide: false,
  }),
  {
    id: 'game/workspace/padb/prompt', className: 'ProximityPrompt',
    name: 'PromptB', parentId: 'game/workspace/padb',
    properties: {
      ActionText: 'Buka', ObjectText: 'PadB',
      RequiresLineOfSight: false,
    },
  },
  // NPC: Model + Humanoid + HRP + Head di z=-8.
  { id: 'game/workspace/npc', className: 'Model', name: 'Npc', parentId: 'game/workspace' },
  {
    id: 'game/workspace/npc/humanoid', className: 'Humanoid',
    name: 'Humanoid', parentId: 'game/workspace/npc',
    properties: { WalkSpeed: 16 },
  },
  part('game/workspace/npc/hrp', 'HumanoidRootPart', 'game/workspace/npc',
    [0, 2.5, -8], [2, 2, 1], { CanCollide: false }),
  part('game/workspace/npc/head', 'Head', 'game/workspace/npc',
    [0, 4.1, -8], [1.2, 1.2, 1.2], { CanCollide: false }),
];

async function makeWorld(extra: BundleInstance[] = []) {
  const output: OutputEntry[] = [];
  const records: unknown[][] = [];
  const b = bundle([...root, ...extra]);
  const contexts = await PlaytestContexts.create(b, {
    hostFunctions: {
      record: (...args: unknown[]) => records.push(args),
    },
    onOutput: (entry) => output.push(entry),
  });
  cleanups.push(() => contexts.destroy());
  const controller = new CharacterController(b);
  const bridge = new WorldBridge(contexts, null, controller);
  await bridge.syncInitial();
  const frames = async (n: number, dt = 1 / 60, input = IDLE_INPUT) => {
    for (let i = 0; i < n; i++) await bridge.frame(dt, input);
  };
  return { contexts, controller, bridge, records, output, frames, bundle: b };
}

function promptEntry(over: Partial<PromptEntry> = {}): PromptEntry {
  return {
    id: 'p1', name: 'Prompt', owner: 'server', parentId: 'pad',
    position: [0, 1, 0], enabled: true,
    actionText: 'Ambil', objectText: 'Koin',
    holdDuration: 0, maxActivationDistance: 10,
    requiresLineOfSight: false, keyboardKeyCode: 'E',
    clickablePrompt: true, exclusivity: 'OnePerButton',
    uiOffset: [0, 0],
    ...over,
  };
}

function cameraAt(position: [number, number, number]): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 500);
  camera.position.set(...position);
  camera.lookAt(0, 1, 0);
  camera.updateMatrixWorld();
  return camera;
}

const VIEWPORT = { width: 1280, height: 800 };

describe('T10 prompt snapshot + seleksi', () => {
  it('snapshot default MaxActivationDistance 10/E, storage tersembunyi', async () => {
    const { contexts } = await makeWorld([
      part('game/replicatedstorage/tpl', 'Tpl', 'game/replicatedstorage',
        [0, 1, 0], [2, 2, 2]),
      {
        id: 'game/replicatedstorage/tpl/prompt',
        className: 'ProximityPrompt', name: 'StoredPrompt',
        parentId: 'game/replicatedstorage/tpl',
      },
    ]);
    const prompts = await contexts.server.promptSnapshot();
    expect(prompts.map((p) => p.name)).toEqual(['PromptA', 'PromptB']);
    expect(prompts[0]).toMatchObject({
      enabled: true, actionText: 'Ambil', objectText: 'PadA',
      holdDuration: 0, maxActivationDistance: 10,
      keyboardKeyCode: 'E', clickablePrompt: true,
      exclusivity: 'OnePerButton',
    });
    // Runtime prompt + mutasi Enabled terlihat snapshot berikutnya.
    await contexts.server.run(`
      local prompt = Instance.new("ProximityPrompt")
      prompt.Name = "RuntimePrompt"
      prompt.ActionText = "Halo"
      prompt.HoldDuration = 1.5
      prompt.Parent = workspace.PadA
      workspace.PadB:FindFirstChildOfClass("ProximityPrompt").Enabled = false
    `, 't10-runtime-prompt');
    const next = await contexts.server.promptSnapshot();
    expect(next.find((p) => p.name === 'RuntimePrompt')).toMatchObject({
      actionText: 'Halo', holdDuration: 1.5,
    });
    expect(next.find((p) => p.name === 'PromptB')?.enabled).toBe(false);
  });

  it('nearest-only deterministik, jarak, Enabled, AlwaysShow', () => {
    const a = promptEntry({ id: 'a', position: [2, 1, 0] });
    const b = promptEntry({ id: 'b', position: [3, 1, 0] });
    const avatar = vec3(0, 1, 0);
    expect(selectVisiblePrompts([b, a], avatar, []).map((v) => v.entry.id))
      .toEqual(['a']);
    // Tie jarak sama -> id terkecil menang, urutan input bebas.
    const tieB = promptEntry({ id: 'b', position: [-2, 1, 0] });
    expect(selectVisiblePrompts([tieB, a], avatar, [])[0]?.entry.id)
      .toBe('a');
    // Di luar MaxActivationDistance + Enabled=false sembunyi.
    expect(selectVisiblePrompts(
      [promptEntry({ position: [11, 1, 0] })], avatar, [],
    )).toEqual([]);
    expect(selectVisiblePrompts(
      [promptEntry({ enabled: false })], avatar, [],
    )).toEqual([]);
    // AlwaysShow tampil bersama pemenang OnePerButton.
    const always = promptEntry({
      id: 'c', position: [4, 1, 0], exclusivity: 'AlwaysShow',
    });
    expect(selectVisiblePrompts([a, always], avatar, [])
      .map((v) => v.entry.id)).toEqual(['a', 'c']);
    // Tombol beda: masing-masing terdekat per tombol.
    const f = promptEntry({
      id: 'f', position: [3, 1, 0], keyboardKeyCode: 'F',
    });
    expect(selectVisiblePrompts([a, f], avatar, [])
      .map((v) => v.entry.id)).toEqual(['a', 'f']);
    expect(keyCodeToCode('E')).toBe('KeyE');
    expect(keyCodeToCode('F')).toBe('KeyF');
    expect(keyCodeToCode('Space')).toBe('Space');
  });

  it('line-of-sight AABB memblokir, RequiresLineOfSight=false lolos', () => {
    const wall: Collider = {
      instanceId: 'wall', name: 'Wall', className: 'Part',
      box: { min: vec3(1, 0, -2), max: vec3(2, 6, 2) },
      canCollide: true, canTouch: true, rotated: false,
    };
    const avatar = vec3(0, 1, 0);
    const blocked = promptEntry({
      position: [4, 1, 0], requiresLineOfSight: true,
    });
    expect(selectVisiblePrompts([blocked], avatar, [wall])).toEqual([]);
    const noLos = promptEntry({
      position: [4, 1, 0], requiresLineOfSight: false,
    });
    expect(selectVisiblePrompts([noLos], avatar, [wall])).toHaveLength(1);
    // Part jangkar sendiri tidak memblokir.
    const own = { ...wall, instanceId: 'pad' };
    expect(selectVisiblePrompts([blocked], avatar, [own])).toHaveLength(1);
  });
});

describe('T10 prompt overlay HTML', () => {
  it('capture: prompt off tidak menjadi obstacle/input, on pulih pada dt=0', () => {
    const overlay = new PromptOverlay(installFakeDom() as unknown as HTMLElement,
      { onTrigger: () => {} });
    const project = () => overlay.update([promptEntry()], vec3(0, 1, 3),
      cameraAt([0, 4, 14]), VIEWPORT, [], 0);
    expect(project()).toHaveLength(1);
    overlay.setVisible(false);
    expect(project()).toEqual([]);
    expect(overlay.root.style.display).toBe('none');
    expect(overlay.elementCount).toBe(0);
    expect(overlay.keyDown('KeyE')).toBe(false);
    overlay.setVisible(true);
    expect(project()).toHaveLength(1);
    expect(overlay.root.style.display).not.toBe('none');
    expect(overlay.elementFor('p1')?.style.display).toBe('flex');
  });

  it('Object/Action/key textContent anti-XSS, belakang kamera, orphan 0', () => {
    const container = installFakeDom();
    const triggered: string[] = [];
    const overlay = new PromptOverlay(
      container as unknown as HTMLElement,
      { onTrigger: (id) => triggered.push(id) },
    );
    const evil = promptEntry({
      actionText: '<img src=x onerror=alert(1)>',
      objectText: '<b>Koin</b>',
    });
    overlay.update([evil], vec3(0, 1, 3), cameraAt([0, 4, 14]),
      VIEWPORT, [], 0);
    const el = overlay.elementFor('p1') as unknown as FakeElement;
    expect(el).toBeDefined();
    expect(el.findText('<img src=x onerror=alert(1)>')).toBeDefined();
    expect(el.findText('<b>Koin</b>')).toBeDefined();
    expect(el.findText('E')).toBeDefined();
    expect(el.style.display).toBe('flex');
    // Kamera berbalik: prompt di belakang -> sembunyi, E tidak memicu.
    const behind = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 500);
    behind.position.set(0, 4, 14);
    behind.lookAt(0, 4, 40);
    behind.updateMatrixWorld();
    overlay.update([evil], vec3(0, 1, 3), behind, VIEWPORT, [], 0);
    // Belakang kamera = tidak terpilih sama sekali (P2), elemen
    // dicabut, E tidak memicu.
    expect(overlay.visibleIds).toEqual([]);
    expect(overlay.elementCount).toBe(0);
    expect(overlay.keyDown('KeyE')).toBe(false);
    expect(triggered).toEqual([]);
    // Destroy/hilang dari snapshot: elemen dicabut, orphan 0.
    overlay.update([], vec3(0, 1, 3), cameraAt([0, 4, 14]),
      VIEWPORT, [], 0);
    expect(overlay.elementCount).toBe(0);
    overlay.dispose();
    expect(container.children).toHaveLength(0);
  });

  it('klik prompt memicu + stopPropagation, ClickablePrompt=false tidak', () => {
    const container = installFakeDom();
    const triggered: string[] = [];
    const overlay = new PromptOverlay(
      container as unknown as HTMLElement,
      { onTrigger: (id) => triggered.push(id) },
    );
    const camera = cameraAt([0, 4, 14]);
    overlay.update([promptEntry()], vec3(0, 1, 3), camera, VIEWPORT, [], 0);
    const el = overlay.elementFor('p1') as unknown as FakeElement;
    const event = el.dispatch('pointerdown');
    expect(event.stopped).toBe(true);
    expect(triggered).toEqual(['p1']);
    overlay.update(
      [promptEntry({ clickablePrompt: false })],
      vec3(0, 1, 3), camera, VIEWPORT, [], 0,
    );
    expect(el.style.pointerEvents).toBe('none');
    el.dispatch('pointerdown');
    expect(triggered).toEqual(['p1']);
    // Keyboard tetap jalan walau tidak clickable.
    expect(overlay.keyDown('KeyE')).toBe(true);
    expect(triggered).toEqual(['p1', 'p1']);
  });

  it('E sesaat: repeat + tahan tidak memicu ulang sampai dilepas', () => {
    const container = installFakeDom();
    const triggered: string[] = [];
    const overlay = new PromptOverlay(
      container as unknown as HTMLElement,
      { onTrigger: (id) => triggered.push(id) },
    );
    overlay.update([promptEntry()], vec3(0, 1, 3), cameraAt([0, 4, 14]),
      VIEWPORT, [], 0);
    expect(overlay.keyDown('KeyE')).toBe(true);
    expect(overlay.keyDown('KeyE', true)).toBe(false);
    expect(overlay.keyDown('KeyE')).toBe(false);
    expect(triggered).toEqual(['p1']);
    overlay.keyUp('KeyE');
    expect(overlay.keyDown('KeyE')).toBe(true);
    expect(triggered).toEqual(['p1', 'p1']);
  });

  it('hold: progress, lepas/keluar jarak/disable/destroy reset tanpa trigger', () => {
    const container = installFakeDom();
    const triggered: string[] = [];
    const phases: string[] = [];
    const overlay = new PromptOverlay(
      container as unknown as HTMLElement,
      {
        onTrigger: (id) => triggered.push(id),
        onHoldPhase: (id, phase) => phases.push(`${phase}:${id}`),
      },
    );
    const camera = cameraAt([0, 4, 14]);
    const entry = promptEntry({ holdDuration: 1 });
    const near = vec3(0, 1, 3);
    overlay.update([entry], near, camera, VIEWPORT, [], 0);
    // Lepas di tengah: reset, tidak trigger. Frame pertama
    // sesudah aktivasi di-clamp ke irisan sejak aktivasi
    // (~0 di sini, loop6 P2-1); interval frame berikutnya
    // yang mengkredit dt penuh.
    overlay.keyDown('KeyE');
    overlay.update([entry], near, camera, VIEWPORT, [], 0.001);
    overlay.update([entry], near, camera, VIEWPORT, [], 0.5);
    expect(overlay.holdProgress).toBeCloseTo(0.5);
    overlay.keyUp('KeyE');
    expect(overlay.holdProgress).toBe(0);
    overlay.update([entry], near, camera, VIEWPORT, [], 1);
    expect(triggered).toEqual([]);
    // Keluar jarak di tengah hold: reset.
    overlay.keyDown('KeyE');
    overlay.update([entry], near, camera, VIEWPORT, [], 0.4);
    overlay.update([entry], vec3(0, 1, 30), camera, VIEWPORT, [], 0.4);
    expect(overlay.holdProgress).toBe(0);
    expect(triggered).toEqual([]);
    overlay.keyUp('KeyE');
    // Disable di tengah hold: reset.
    overlay.update([entry], near, camera, VIEWPORT, [], 0);
    overlay.keyDown('KeyE');
    overlay.update([entry], near, camera, VIEWPORT, [], 0.4);
    overlay.update(
      [promptEntry({ holdDuration: 1, enabled: false })],
      near, camera, VIEWPORT, [], 0.4,
    );
    expect(triggered).toEqual([]);
    overlay.keyUp('KeyE');
    // Destroy (hilang snapshot) di tengah hold: reset + orphan 0.
    overlay.update([entry], near, camera, VIEWPORT, [], 0);
    overlay.keyDown('KeyE');
    overlay.update([entry], near, camera, VIEWPORT, [], 0.4);
    overlay.update([], near, camera, VIEWPORT, [], 0.4);
    expect(overlay.elementCount).toBe(0);
    expect(triggered).toEqual([]);
    overlay.keyUp('KeyE');
    // Hold penuh: trigger tepat sekali, tahan terus tidak ulang.
    overlay.update([entry], near, camera, VIEWPORT, [], 0);
    overlay.keyDown('KeyE');
    overlay.update([entry], near, camera, VIEWPORT, [], 0.001);
    overlay.update([entry], near, camera, VIEWPORT, [], 0.6);
    expect(triggered).toEqual([]);
    overlay.update([entry], near, camera, VIEWPORT, [], 0.6);
    expect(triggered).toEqual(['p1']);
    overlay.update([entry], near, camera, VIEWPORT, [], 2);
    expect(overlay.keyDown('KeyE', true)).toBe(false);
    expect(triggered).toEqual(['p1']);
    expect(phases.filter((p) => p.startsWith('PromptButtonHoldBegan')))
      .toHaveLength(5);
    expect(phases.filter((p) => p.startsWith('PromptButtonHoldEnded')))
      .toHaveLength(5);
    // Klik-tahan juga hold; lepas pointer reset.
    overlay.keyUp('KeyE');
    const el = overlay.elementFor('p1') as unknown as FakeElement;
    el.dispatch('pointerdown');
    overlay.update([entry], near, camera, VIEWPORT, [], 0.001);
    overlay.update([entry], near, camera, VIEWPORT, [], 0.5);
    expect(overlay.holdProgress).toBeCloseTo(0.5);
    el.dispatch('pointerup');
    overlay.update([entry], near, camera, VIEWPORT, [], 1);
    expect(triggered).toEqual(['p1']);
  });

  it('E2E Triggered(player) server + client dari overlay', async () => {
    const container = installFakeDom();
    const { contexts, controller, records, frames } = await makeWorld();
    await contexts.server.run(`
      workspace.PadA:FindFirstChildOfClass("ProximityPrompt")
        .Triggered:Connect(function(player)
          record("server-triggered", player.Name, player.ClassName)
        end)
    `, 't10-server-prompt');
    await contexts.client.run(`
      workspace.PadA:FindFirstChildOfClass("ProximityPrompt")
        .Triggered:Connect(function(player)
          record("client-triggered", player.Name)
        end)
    `, 't10-client-prompt');
    const overlay = new PromptOverlay(
      container as unknown as HTMLElement,
      {
        onTrigger: (id) => {
          void dispatchPromptTrigger(contexts, id);
        },
      },
    );
    controller.teleport(vec3(0, 3, 3));
    const entries = await contexts.server.promptSnapshot();
    overlay.update(entries, controller.position, cameraAt([0, 5, 14]),
      VIEWPORT, controller.colliders, 0);
    // Dua prompt dalam jarak: hanya terdekat (PadA) tampil.
    expect(overlay.visibleIds).toEqual(['game/workspace/pada/prompt']);
    expect(overlay.keyDown('KeyE')).toBe(true);
    await frames(3);
    expect(records).toContainEqual(['server-triggered', 'Player', 'Player']);
    expect(records).toContainEqual(['client-triggered', 'Player']);
  });
});

describe('T10 Dot PR#10 loop1 B1/B2/P2', () => {
  it('P2 prompt E belakang kamera tidak memblokir prompt E depan', () => {
    const container = installFakeDom();
    const triggered: string[] = [];
    const overlay = new PromptOverlay(
      container as unknown as HTMLElement,
      { onTrigger: (id) => triggered.push(id) },
    );
    // Kamera z=14 menatap origin: z=20 di belakang kamera dan
    // lebih dekat avatar (z=12) daripada prompt depan z=0.
    const behind = promptEntry({
      id: 'behind', position: [0, 1, 20], maxActivationDistance: 30,
    });
    const front = promptEntry({
      id: 'front', position: [0, 1, 0], maxActivationDistance: 30,
    });
    const avatar = vec3(0, 1, 12);
    const camera = cameraAt([0, 4, 14]);
    expect(selectVisiblePrompts(
      [behind, front], avatar, [], camera, VIEWPORT,
    ).map((v) => v.entry.id)).toEqual(['front']);
    overlay.update([behind, front], avatar, camera, VIEWPORT, [], 0);
    expect(overlay.visibleIds).toEqual(['front']);
    expect(overlay.keyDown('KeyE')).toBe(true);
    expect(triggered).toEqual(['front']);
    overlay.dispose();
  });

  it('B1 merge server otoritatif: salinan client bundle dibuang', () => {
    const serverEntry = promptEntry({
      id: 'game/workspace/pada/prompt', actionText: 'Server',
      enabled: false,
    });
    const clientCopy = promptEntry({
      id: 'game/workspace/pada/prompt', owner: 'client',
      actionText: 'Client basi', enabled: true,
    });
    const clientRuntime = promptEntry({
      id: 'runtime:client:7', owner: 'client', actionText: 'Lokal',
    });
    // Server masih punya prompt: entry server yang menang.
    expect(mergePromptEntries(
      [serverEntry], [clientCopy, clientRuntime],
    )).toEqual([serverEntry, clientRuntime]);
    // Server memindahkan/destroy: client copy tidak tetap terpilih.
    expect(mergePromptEntries([], [clientCopy, clientRuntime]))
      .toEqual([clientRuntime]);
  });

  it('B1 server pindah storage/destroy/disable tengah hold = nol Triggered', async () => {
    const container = installFakeDom();
    const { contexts, controller, records, frames } = await makeWorld();
    for (const [ctx, label] of [
      [contexts.server, 'server'], [contexts.client, 'client'],
    ] as const) {
      await ctx.run(`
        for _, padName in { "PadA", "PadB" } do
          workspace[padName]:FindFirstChildOfClass("ProximityPrompt")
            .Triggered:Connect(function()
              record("${label}-triggered", padName)
            end)
        end
      `, `t10-b1-${label}`);
    }
    // Hold 1 detik menurut server (otoritatif); salinan client
    // tetap HoldDuration bundle 0.
    await contexts.server.run(`
      workspace.PadA:FindFirstChildOfClass("ProximityPrompt")
        .HoldDuration = 1
      workspace.PadB:FindFirstChildOfClass("ProximityPrompt")
        .HoldDuration = 1
    `, 't10-b1-hold');
    const overlay = new PromptOverlay(
      container as unknown as HTMLElement,
      { onTrigger: (id) => { void dispatchPromptTrigger(contexts, id); } },
    );
    controller.teleport(vec3(0, 3, 3));
    const merged = async () => mergePromptEntries(
      await contexts.server.promptSnapshot(),
      await contexts.client.promptSnapshot(),
    );
    const update = async (dt: number) => overlay.update(
      await merged(), controller.position, cameraAt([0, 5, 14]),
      VIEWPORT, controller.colliders, dt,
    );
    // Hold PadA, lalu server pindahkan ke ReplicatedStorage.
    await update(0);
    expect(overlay.visibleIds).toEqual(['game/workspace/pada/prompt']);
    expect(overlay.keyDown('KeyE')).toBe(true);
    await update(0.001); // frame pertama: clamp sejak aktivasi
    await update(0.4);
    expect(overlay.holdProgress).toBeCloseTo(0.4);
    await contexts.server.run(`
      workspace.PadA:FindFirstChildOfClass("ProximityPrompt").Parent =
        game:GetService("ReplicatedStorage")
    `, 't10-b1-storage');
    await update(1);
    await frames(3);
    expect(overlay.visibleIds).not.toContain('game/workspace/pada/prompt');
    expect(overlay.elementFor('game/workspace/pada/prompt')).toBeUndefined();
    expect(records.filter((r) => String(r[0]).endsWith('-triggered')))
      .toEqual([]);
    overlay.keyUp('KeyE');
    // Revalidasi langsung walau overlay belum refresh: dispatch
    // prompt storage ditolak server, client tidak ikut di-fire.
    expect(await dispatchPromptTrigger(
      contexts, 'game/workspace/pada/prompt',
    )).toBe(false);
    await frames(3);
    expect(records.filter((r) => String(r[0]).endsWith('-triggered')))
      .toEqual([]);
    // Hold PadB, lalu server Destroy di tengah hold.
    await update(0);
    expect(overlay.visibleIds).toEqual(['game/workspace/padb/prompt']);
    expect(overlay.keyDown('KeyE')).toBe(true);
    await update(0.001); // frame pertama: clamp sejak aktivasi
    await update(0.4);
    await contexts.server.run(`
      workspace.PadB:FindFirstChildOfClass("ProximityPrompt"):Destroy()
    `, 't10-b1-destroy');
    await update(1);
    await frames(3);
    expect(overlay.visibleIds).toEqual([]);
    expect(overlay.elementCount).toBe(0);
    expect(records.filter((r) => String(r[0]).endsWith('-triggered')))
      .toEqual([]);
    overlay.keyUp('KeyE');
    // Enabled=false server saja juga menolak aktivasi; kembali
    // ke Workspace + Enabled = Triggered tepat sekali dua konteks.
    await contexts.server.run(`
      local prompt = game:GetService("ReplicatedStorage")
        :FindFirstChildOfClass("ProximityPrompt")
      prompt.Parent = workspace.PadA
      prompt.Enabled = false
      prompt.HoldDuration = 0
    `, 't10-b1-disable');
    expect(await dispatchPromptTrigger(
      contexts, 'game/workspace/pada/prompt',
    )).toBe(false);
    await contexts.server.run(`
      workspace.PadA:FindFirstChildOfClass("ProximityPrompt")
        .Enabled = true
    `, 't10-b1-enable');
    expect(await dispatchPromptTrigger(
      contexts, 'game/workspace/pada/prompt',
    )).toBe(true);
    await frames(3);
    expect(records.filter((r) => String(r[0]).endsWith('-triggered')))
      .toEqual([
        ['server-triggered', 'PadA'],
        ['client-triggered', 'PadA'],
      ]);
    overlay.dispose();
  });

  it('B2 runtime server/client nomor sama: klik hanya pemilik', async () => {
    const container = installFakeDom();
    const { contexts, controller, records, frames } = await makeWorld();
    // Samakan counter runtime kedua konteks: buat prompt probe
    // nonaktif, baca nomornya, isi filler di konteks tertinggal,
    // lalu prompt asli berikutnya bernomor sama di kedua konteks.
    const probe = async (
      ctx: typeof contexts.server, pad: string,
    ): Promise<number> => {
      await ctx.run(`
        local prompt = Instance.new("ProximityPrompt")
        prompt.Name = "ProbePrompt"
        prompt.Enabled = false
        prompt.Parent = workspace.${pad}
      `, 't10-b2-probe');
      const entry = (await ctx.promptSnapshot())
        .find((p) => p.name === 'ProbePrompt');
      const match = entry?.id.match(/:(\d+)$/);
      if (!match) throw new Error(`probe id aneh: ${entry?.id}`);
      return Number(match[1]);
    };
    const serverN = await probe(contexts.server, 'PadA');
    const clientN = await probe(contexts.client, 'PadB');
    const fill = async (
      ctx: typeof contexts.server, count: number,
    ) => {
      if (count <= 0) return;
      await ctx.run(`
        for _ = 1, ${count} do Instance.new("Folder") end
      `, 't10-b2-fill');
    };
    await fill(contexts.server, clientN - serverN);
    await fill(contexts.client, serverN - clientN);
    await contexts.server.run(`
      local prompt = Instance.new("ProximityPrompt")
      prompt.Name = "ServerRuntime"
      prompt.ActionText = "Aksi Server"
      prompt.Parent = workspace.PadA
      prompt.Triggered:Connect(function()
        record("server-runtime-triggered")
      end)
    `, 't10-b2-server');
    await contexts.client.run(`
      local prompt = Instance.new("ProximityPrompt")
      prompt.Name = "ClientRuntime"
      prompt.ActionText = "Aksi Client"
      prompt.Parent = workspace.PadB
      prompt.Triggered:Connect(function()
        record("client-runtime-triggered")
      end)
    `, 't10-b2-client');
    // Prompt bundle dimatikan server supaya hanya runtime tampil.
    await contexts.server.run(`
      workspace.PadA:FindFirstChildOfClass("ProximityPrompt")
        .Enabled = false
      workspace.PadB:FindFirstChildOfClass("ProximityPrompt")
        .Enabled = false
    `, 't10-b2-bundle-off');
    const entries = mergePromptEntries(
      await contexts.server.promptSnapshot(),
      await contexts.client.promptSnapshot(),
    );
    const serverEntry = entries.find((p) => p.name === 'ServerRuntime');
    const clientEntry = entries.find((p) => p.name === 'ClientRuntime');
    expect(serverEntry?.id).toMatch(/^runtime:server:\d+$/);
    expect(clientEntry?.id).toMatch(/^runtime:client:\d+$/);
    // Nomor counter sama, namespace beda, aksi beda.
    expect(serverEntry?.id.split(':')[2])
      .toBe(clientEntry?.id.split(':')[2]);
    expect(serverEntry?.actionText).toBe('Aksi Server');
    expect(clientEntry?.actionText).toBe('Aksi Client');
    const overlay = new PromptOverlay(
      container as unknown as HTMLElement,
      { onTrigger: (id) => { void dispatchPromptTrigger(contexts, id); } },
    );
    controller.teleport(vec3(0, 3, 3));
    overlay.update(entries, controller.position, cameraAt([0, 5, 14]),
      VIEWPORT, controller.colliders, 0);
    // Terdekat = runtime server di PadA; klik hanya server.
    expect(overlay.visibleIds).toEqual([serverEntry?.id]);
    const serverEl = overlay.elementFor(serverEntry!.id) as
      unknown as FakeElement;
    serverEl.dispatch('pointerdown');
    await frames(3);
    expect(records.filter((r) => String(r[0]).includes('runtime')))
      .toEqual([['server-runtime-triggered']]);
    // Matikan runtime server: runtime client tampil, klik hanya
    // client (nomor sama tidak ikut memicu server).
    await contexts.server.run(`
      for _, child in workspace.PadA:GetChildren() do
        if child.Name == "ServerRuntime" then child.Enabled = false end
      end
    `, 't10-b2-server-off');
    const next = mergePromptEntries(
      await contexts.server.promptSnapshot(),
      await contexts.client.promptSnapshot(),
    );
    overlay.update(next, controller.position, cameraAt([0, 5, 14]),
      VIEWPORT, controller.colliders, 0);
    expect(overlay.visibleIds).toEqual([clientEntry?.id]);
    const clientEl = overlay.elementFor(clientEntry!.id) as
      unknown as FakeElement;
    clientEl.dispatch('pointerdown');
    await frames(3);
    expect(records.filter((r) => String(r[0]).includes('runtime')))
      .toEqual([
        ['server-runtime-triggered'],
        ['client-runtime-triggered'],
      ]);
    overlay.dispose();
  });
});

describe('T10 Humanoid MoveTo NPC', () => {
  it('garis lurus WalkSpeed, facing, clamp overshoot, finished true, dirty sync', async () => {
    const { contexts, bridge, records, frames } = await makeWorld();
    await contexts.server.run(`
      local npc = workspace.Npc
      npc.Humanoid.WalkSpeed = 4
      npc.Humanoid.MoveToFinished:Connect(function(reached)
        record("finished", reached)
      end)
      npc.Humanoid:MoveTo(Vector3.new(8, 2.5, -8))
    `, 't10-npc-move');
    let maxX = -Infinity;
    for (let i = 0; i < 60; i++) {
      await frames(1);
      const pos = bridge.npcPosition('game/workspace/npc/humanoid');
      if (pos) maxX = Math.max(maxX, pos.x);
    }
    // 1 detik * WalkSpeed 4 = 4 stud, belum selesai.
    expect(maxX).toBeGreaterThan(3.9);
    expect(maxX).toBeLessThanOrEqual(4.01);
    expect(records.filter((r) => r[0] === 'finished')).toEqual([]);
    for (let i = 0; i < 90; i++) {
      await frames(1);
      const pos = bridge.npcPosition('game/workspace/npc/humanoid');
      if (pos) maxX = Math.max(maxX, pos.x);
    }
    expect(records.filter((r) => r[0] === 'finished'))
      .toEqual([['finished', true]]);
    expect(maxX).toBeLessThanOrEqual(8.001);
    expect(bridge.activeMoveCount).toBe(0);
    expect(bridge.stats.moveFinishedTrue).toBe(1);
    // Posisi akhir + facing +X tersinkron ke server DAN client.
    for (const ctx of [contexts.server, contexts.client]) {
      await ctx.run(`
        local hrp = workspace.Npc.HumanoidRootPart
        record("hrp", hrp.Position.X, hrp.Position.Y, hrp.Position.Z,
          hrp.CFrame.LookVector.X)
        local head = workspace.Npc.Head
        record("head", head.Position.X, head.Position.Y)
      `, 't10-npc-check');
    }
    const hrpRows = records.filter((r) => r[0] === 'hrp');
    expect(hrpRows).toHaveLength(2);
    for (const row of hrpRows) {
      expect(row[1] as number).toBeCloseTo(8, 2);
      expect(row[3] as number).toBeCloseTo(-8, 2);
      expect(row[4] as number).toBeGreaterThan(0.99);
    }
    const headRows = records.filter((r) => r[0] === 'head');
    for (const row of headRows) {
      expect(row[1] as number).toBeCloseTo(8, 2);
      expect(row[2] as number).toBeGreaterThan(3.5);
    }
  });

  it('zero-distance selesai tanpa NaN; MoveTo baru cancel lama tanpa finished palsu', async () => {
    const { contexts, bridge, records, frames } = await makeWorld();
    await contexts.server.run(`
      local npc = workspace.Npc
      npc.Humanoid.MoveToFinished:Connect(function(reached)
        record("finished", reached)
      end)
      npc.Humanoid:MoveTo(npc.HumanoidRootPart.Position)
    `, 't10-npc-zero');
    await frames(5);
    expect(records.filter((r) => r[0] === 'finished'))
      .toEqual([['finished', true]]);
    await contexts.server.run(`
      local npc = workspace.Npc
      npc.Humanoid:MoveTo(Vector3.new(-20, 2.5, -8))
    `, 't10-npc-far');
    await frames(10);
    await contexts.server.run(`
      workspace.Npc.Humanoid:MoveTo(Vector3.new(2, 2.5, -8))
    `, 't10-npc-redirect');
    await frames(60);
    // Hanya satu finished tambahan (target baru), bukan dua.
    expect(records.filter((r) => r[0] === 'finished'))
      .toEqual([['finished', true], ['finished', true]]);
    expect(bridge.stats.moveFinishedFalse).toBe(0);
  });

  it('terblokir dinding: timeout 8 detik MoveToFinished(false) sekali', async () => {
    const { contexts, bridge, records, frames } = await makeWorld([
      part('game/workspace/wall', 'Wall', 'game/workspace',
        [4, 3, -8], [1, 6, 10]),
    ]);
    await contexts.server.run(`
      local npc = workspace.Npc
      npc.Humanoid.MoveToFinished:Connect(function(reached)
        record("finished", reached)
      end)
      npc.Humanoid:MoveTo(Vector3.new(8, 2.5, -8))
    `, 't10-npc-blocked');
    await frames(70, 0.1); // 7 detik: belum timeout
    expect(records.filter((r) => r[0] === 'finished')).toEqual([]);
    const pos = bridge.npcPosition('game/workspace/npc/humanoid');
    expect(pos).not.toBeNull();
    expect(pos!.x).toBeLessThan(2.6); // berhenti di muka dinding
    await frames(20, 0.1); // melewati 8 detik
    expect(records.filter((r) => r[0] === 'finished'))
      .toEqual([['finished', false]]);
    expect(bridge.activeMoveCount).toBe(0);
    await frames(10, 0.1);
    expect(records.filter((r) => r[0] === 'finished')).toHaveLength(1);
  });

  it('Destroy Model/Humanoid di tengah MoveTo: bersih tanpa finished', async () => {
    const { contexts, bridge, records, frames } = await makeWorld();
    await contexts.server.run(`
      local npc = workspace.Npc
      npc.Humanoid.MoveToFinished:Connect(function(reached)
        record("finished", reached)
      end)
      npc.Humanoid:MoveTo(Vector3.new(20, 2.5, -8))
    `, 't10-npc-destroy');
    await frames(10);
    expect(bridge.activeMoveCount).toBe(1);
    await contexts.server.run(`workspace.Npc:Destroy()`, 't10-npc-kill');
    await frames(10);
    expect(bridge.activeMoveCount).toBe(0);
    expect(records.filter((r) => r[0] === 'finished')).toEqual([]);
    expect(bridge.stats.moveFinishedTrue + bridge.stats.moveFinishedFalse)
      .toBe(0);
  });

  it('NPC runtime server saja: tidak menulis id runtime ke client', async () => {
    const { contexts, records, output, frames } = await makeWorld();
    // Client membuat instance runtime juga supaya id runtime
    // berpotensi tabrakan dengan NPC server.
    await contexts.client.run(`
      local label = Instance.new("TextLabel")
      label.Parent = game:GetService("Players").LocalPlayer.PlayerGui
    `, 't10-client-runtime');
    await contexts.server.run(`
      local npc = Instance.new("Model")
      npc.Name = "RuntimeNpc"
      local humanoid = Instance.new("Humanoid")
      humanoid.Parent = npc
      local hrp = Instance.new("Part")
      hrp.Name = "HumanoidRootPart"
      hrp.Size = Vector3.new(2, 2, 1)
      hrp.Position = Vector3.new(0, 2.5, 4)
      hrp.CanCollide = false
      hrp.Parent = npc
      npc.PrimaryPart = hrp
      npc.Parent = workspace
      humanoid.MoveToFinished:Connect(function(reached)
        record("runtime-finished", reached, hrp.Position.X)
      end)
      humanoid:MoveTo(Vector3.new(4, 2.5, 4))
    `, 't10-runtime-npc');
    await frames(40);
    const done = records.filter((r) => r[0] === 'runtime-finished');
    expect(done).toHaveLength(1);
    expect(done[0]?.[1]).toBe(true);
    expect(done[0]?.[2] as number).toBeCloseTo(4, 1);
    expect(output.filter((o) => o.level === 'error')).toEqual([]);
  });

  it('target NaN / tanpa root part error jelas', async () => {
    const { contexts, records } = await makeWorld();
    await contexts.server.run(`
      local ok1 = pcall(function()
        workspace.Npc.Humanoid:MoveTo(Vector3.new(0/0, 0, 0))
      end)
      local lonely = Instance.new("Humanoid")
      lonely.Parent = workspace
      local ok2 = pcall(function()
        lonely:MoveTo(Vector3.new(1, 0, 0))
      end)
      record("invalid", ok1, ok2)
    `, 't10-npc-invalid');
    expect(records).toContainEqual(['invalid', false, false]);
  });
});

describe('T10 player MoveTo + Touched', () => {
  it('player auto-move sampai target; input manual membatalkan diam', async () => {
    const { contexts, controller, bridge, records, frames } = await makeWorld();
    controller.teleport(vec3(0, 2.5, 4));
    await contexts.client.run(`
      local Players = game:GetService("Players")
      local humanoid = Players.LocalPlayer.Character:WaitForChild("Humanoid")
      humanoid.MoveToFinished:Connect(function(reached)
        record("player-finished", reached)
      end)
      humanoid:MoveTo(Vector3.new(0, 2.5, -2))
    `, 't10-player-move');
    await frames(60);
    expect(records.filter((r) => r[0] === 'player-finished'))
      .toEqual([['player-finished', true]]);
    expect(controller.position.z).toBeCloseTo(-2, 1);
    expect(bridge.activeMoveCount).toBe(0);
    // MoveTo lagi lalu input manual: batal tanpa finished.
    await contexts.client.run(`
      local Players = game:GetService("Players")
      Players.LocalPlayer.Character.Humanoid:MoveTo(Vector3.new(0, 2.5, 8))
    `, 't10-player-move2');
    await frames(3);
    expect(bridge.activeMoveCount).toBe(1);
    await bridge.frame(1 / 60, { forward: 1, right: 0, jump: false, yaw: 0 });
    expect(bridge.activeMoveCount).toBe(0);
    await frames(30);
    expect(records.filter((r) => r[0] === 'player-finished'))
      .toHaveLength(1);
  });

  it('pulsa lompat 0-step tidak membatalkan MoveTo; step penerima membatalkan + lompat (Dot PR85 loop4)', async () => {
    const { contexts, controller, bridge, frames } = await makeWorld();
    controller.teleport(vec3(0, 2.5, 4));
    await contexts.client.run(`
      local Players = game:GetService("Players")
      Players.LocalPlayer.Character.Humanoid:MoveTo(
        Vector3.new(0, 2.5, -8))
    `, 't10-player-pulse-move');
    await frames(3);
    expect(bridge.activeMoveCount).toBe(1);
    const latch = new JumpPulseLatch();
    latch.latch('Gamepad1');
    const pulseInput = {
      forward: 0, right: 0, jump: false, yaw: 0,
      jumpPulse: latch.capture(),
    };
    // Frame 0-step hanya mengintip pulsa: MoveTo bertahan,
    // pulsa belum terkonsumsi.
    await bridge.frame(0, pulseInput);
    expect(bridge.activeMoveCount).toBe(1);
    expect(latch.size).toBe(1);
    // Pemilik disconnect membatalkan pulsa sebelum step:
    // MoveTo tetap jalan, avatar tidak lompat.
    latch.cancelOwner('Gamepad1');
    await frames(3);
    expect(bridge.activeMoveCount).toBe(1);
    expect(controller.grounded).toBe(true);
    // Pulsa baru yang benar-benar diterima fixed step:
    // MoveTo batal diam dan avatar lompat tepat sekali.
    latch.latch('Gamepad1');
    await bridge.frame(1 / 60, {
      forward: 0, right: 0, jump: false, yaw: 0,
      jumpPulse: latch.capture(),
    });
    expect(bridge.activeMoveCount).toBe(0);
    expect(latch.size).toBe(0);
    expect(controller.grounded).toBe(false);
    expect(controller.velocity.y).toBeGreaterThan(0);
  });

  it('Touched CanCollide=false, tepi tanpa flicker, collider hilang TouchEnded', async () => {
    const { controller } = await makeWorld();
    const events: string[] = [];
    const drain = () => {
      for (const e of controller.drainTouchEvents()) {
        events.push(`${e.phase}:${e.name}`);
      }
    };
    // Berdiri di PadA (CanCollide=false, CanTouch default true).
    controller.teleport(vec3(0, 2.5, 0));
    for (let i = 0; i < 10; i++) controller.step(IDLE_INPUT);
    drain();
    expect(events.filter((e) => e === 'Touched:PadA')).toHaveLength(1);
    expect(events.filter((e) => e.startsWith('TouchEnded'))).toHaveLength(0);
    // Osilasi di tepi pad (x=2 batas, avatar half=1): keluar-masuk
    // zona enter tapi di dalam hysteresis exit -> tanpa flicker.
    for (const x of [3.05, 2.95, 3.08, 2.9, 3.05]) {
      controller.position.x = x;
      controller.step(IDLE_INPUT);
      drain();
    }
    expect(events.filter((e) => e === 'Touched:PadA')).toHaveLength(1);
    expect(events.filter((e) => e === 'TouchEnded:PadA')).toHaveLength(0);
    // Jauh: TouchEnded tepat sekali.
    controller.position.x = 6;
    for (let i = 0; i < 5; i++) controller.step(IDLE_INPUT);
    drain();
    expect(events.filter((e) => e === 'TouchEnded:PadA')).toHaveLength(1);
    // Collider dicabut saat disentuh: TouchEnded, bukan basi.
    controller.teleport(vec3(0, 2.5, 0));
    controller.step(IDLE_INPUT);
    drain();
    expect(events.filter((e) => e === 'Touched:PadA')).toHaveLength(2);
    const index = controller.colliders.findIndex(
      (c) => c.instanceId === 'game/workspace/pada',
    );
    controller.colliders.splice(index, 1);
    controller.step(IDLE_INPUT);
    drain();
    expect(events.filter((e) => e === 'TouchEnded:PadA')).toHaveLength(2);
    controller.step(IDLE_INPUT);
    drain();
    expect(events.filter((e) => e === 'TouchEnded:PadA')).toHaveLength(2);
  });
});

describe('prompt pin replay ack CAS (Dot PR85 88 P2-2)', () => {
  const entryA = (over: Partial<PromptEntry> = {}) => promptEntry({
    id: 'pa', name: 'PromptA', position: [0, 1, 0], ...over,
  });
  const entryB = (over: Partial<PromptEntry> = {}) => promptEntry({
    id: 'pb', name: 'PromptB', position: [3, 1, 0], ...over,
  });
  const nearA = vec3(0, 1, 2);
  const nearB = vec3(3, 1, 2);

  it('A->B dan tanpa-prompt->B: B nol trigger tanpa press baru; press kedua di B jalan', () => {
    const triggered: string[] = [];
    const overlay = new PromptOverlay(
      installFakeDom() as unknown as HTMLElement,
      { onTrigger: (id) => triggered.push(id) },
    );
    const camera = cameraAt([0, 4, 14]);
    // Tap E di prompt A, lepas sebelum ack CAS; avatar/UI
    // pindah sehingga B terdekat saat ack Pass tiba.
    overlay.update([entryA(), entryB()], nearA, camera, VIEWPORT, [], 0);
    expect(overlay.visibleIds).toEqual(['pa']);
    const pinA = overlay.pinKeyTarget('KeyE');
    expect(pinA).toBe('pa');
    overlay.keyUp('KeyE');
    overlay.update([entryA(), entryB()], nearB, camera, VIEWPORT, [], 0);
    expect(overlay.visibleIds).toEqual(['pb']);
    // Replay ack hanya target pin A: A tidak lagi terpilih,
    // B tidak boleh ikut terpicu tanpa press kedua.
    expect(overlay.keyDownPinned('KeyE', pinA)).toBe(false);
    overlay.keyUp('KeyE');
    expect(triggered).toEqual([]);
    // Press kedua yang nyata di B memin B dan memicu B.
    const pinB = overlay.pinKeyTarget('KeyE');
    expect(pinB).toBe('pb');
    expect(overlay.keyDownPinned('KeyE', pinB)).toBe(true);
    overlay.keyUp('KeyE');
    expect(triggered).toEqual(['pb']);
    // Tanpa prompt saat press: pin null; B muncul sebelum
    // ack tidak terpicu replay press lama itu.
    overlay.update([], nearB, camera, VIEWPORT, [], 0);
    const pinNone = overlay.pinKeyTarget('KeyE');
    expect(pinNone).toBeNull();
    overlay.keyUp('KeyE');
    overlay.update([entryA(), entryB()], nearB, camera, VIEWPORT, [], 0);
    expect(overlay.keyDownPinned('KeyE', pinNone)).toBe(false);
    overlay.keyUp('KeyE');
    expect(triggered).toEqual(['pb']);
    // A masih valid saat ack: tepat sekali, replay pin
    // sama saat masih ditahan tidak mengulang.
    overlay.update([entryA(), entryB()], nearA, camera, VIEWPORT, [], 0);
    const pinValid = overlay.pinKeyTarget('KeyE');
    overlay.update([entryA(), entryB()], nearA, camera, VIEWPORT, [], 0);
    expect(overlay.keyDownPinned('KeyE', pinValid)).toBe(true);
    expect(overlay.keyDownPinned('KeyE', pinValid)).toBe(false);
    overlay.keyUp('KeyE');
    expect(triggered).toEqual(['pb', 'pa']);
    // AlwaysShow A tetap terlihat saat B terdekat: replay
    // pin A memicu A, bukan B yang kini terdekat.
    const alwaysA = entryA({ exclusivity: 'AlwaysShow' });
    overlay.update([alwaysA, entryB()], nearA, camera, VIEWPORT, [], 0);
    const pinAlways = overlay.pinKeyTarget('KeyE');
    expect(pinAlways).toBe('pa');
    overlay.update([alwaysA, entryB()], nearB, camera, VIEWPORT, [], 0);
    expect(overlay.visibleIds).toEqual(['pb', 'pa']);
    expect(overlay.keyDownPinned('KeyE', pinAlways)).toBe(true);
    overlay.keyUp('KeyE');
    expect(triggered).toEqual(['pb', 'pa', 'pa']);
  });

  it('revalidasi ack: destroy/disable/keluar jarak/ganti tombol nol, rebuild identitas stabil, hold utuh', () => {
    const triggered: string[] = [];
    const phases: string[] = [];
    const overlay = new PromptOverlay(
      installFakeDom() as unknown as HTMLElement,
      {
        onTrigger: (id) => triggered.push(id),
        onHoldPhase: (id, phase) => phases.push(`${phase}:${id}`),
      },
    );
    const camera = cameraAt([0, 4, 14]);
    // A destroyed (hilang snapshot) sebelum ack: nol,
    // B yang tersisa tidak terpicu.
    overlay.update([entryA(), entryB()], nearA, camera, VIEWPORT, [], 0);
    let pin = overlay.pinKeyTarget('KeyE');
    overlay.keyUp('KeyE');
    overlay.update([entryB()], nearB, camera, VIEWPORT, [], 0);
    expect(overlay.keyDownPinned('KeyE', pin)).toBe(false);
    overlay.keyUp('KeyE');
    // A disabled sebelum ack: nol walau B kini terpilih.
    overlay.update([entryA(), entryB()], nearA, camera, VIEWPORT, [], 0);
    pin = overlay.pinKeyTarget('KeyE');
    overlay.keyUp('KeyE');
    overlay.update(
      [entryA({ enabled: false }), entryB()],
      nearA, camera, VIEWPORT, [], 0,
    );
    expect(overlay.visibleIds).toEqual(['pb']);
    expect(overlay.keyDownPinned('KeyE', pin)).toBe(false);
    overlay.keyUp('KeyE');
    // A keluar jarak sebelum ack: nol.
    overlay.update([entryA(), entryB()], nearA, camera, VIEWPORT, [], 0);
    pin = overlay.pinKeyTarget('KeyE');
    overlay.keyUp('KeyE');
    overlay.update(
      [entryA(), entryB()], vec3(3, 1, 12), camera, VIEWPORT, [], 0,
    );
    expect(overlay.keyDownPinned('KeyE', pin)).toBe(false);
    overlay.keyUp('KeyE');
    expect(triggered).toEqual([]);
    // KeyboardKeyCode A ganti E->F sebelum ack: replay E
    // nol; press F baru memin dan memicu A yang sama.
    overlay.update([entryA(), entryB()], nearA, camera, VIEWPORT, [], 0);
    pin = overlay.pinKeyTarget('KeyE');
    overlay.keyUp('KeyE');
    overlay.update(
      [entryA({ keyboardKeyCode: 'F' }), entryB()],
      nearA, camera, VIEWPORT, [], 0,
    );
    expect(overlay.keyDownPinned('KeyE', pin)).toBe(false);
    overlay.keyUp('KeyE');
    expect(triggered).toEqual([]);
    const pinF = overlay.pinKeyTarget('KeyF');
    expect(pinF).toBe('pa');
    expect(overlay.keyDownPinned('KeyF', pinF)).toBe(true);
    overlay.keyUp('KeyF');
    expect(triggered).toEqual(['pa']);
    // Identitas stabil melewati rebuild elemen: pin saat
    // elemen lama ada, overlay kosong (elemen dicabut),
    // A muncul lagi sebagai elemen baru, replay tetap A.
    overlay.update([entryA(), entryB()], nearA, camera, VIEWPORT, [], 0);
    pin = overlay.pinKeyTarget('KeyE');
    const elementBefore = overlay.elementFor('pa');
    overlay.update([], nearA, camera, VIEWPORT, [], 0);
    expect(overlay.elementCount).toBe(0);
    overlay.update([entryA(), entryB()], nearA, camera, VIEWPORT, [], 0);
    expect(overlay.elementFor('pa')).toBeDefined();
    expect(overlay.elementFor('pa')).not.toBe(elementBefore);
    expect(overlay.keyDownPinned('KeyE', pin)).toBe(true);
    overlay.keyUp('KeyE');
    expect(triggered).toEqual(['pa', 'pa']);
    // Hold duration utuh: hold mulai saat ack replay,
    // progress dari ack, trigger tepat sekali sesudah
    // durasi penuh; B tidak ikut.
    const holdA = entryA({ holdDuration: 0.5 });
    overlay.update([holdA, entryB()], nearA, camera, VIEWPORT, [], 0);
    pin = overlay.pinKeyTarget('KeyE');
    expect(overlay.keyDownPinned('KeyE', pin)).toBe(true);
    overlay.update([holdA, entryB()], nearA, camera, VIEWPORT, [], 0.001);
    overlay.update([holdA, entryB()], nearA, camera, VIEWPORT, [], 0.25);
    expect(overlay.holdProgress).toBeCloseTo(0.5);
    expect(triggered).toEqual(['pa', 'pa']);
    overlay.update([holdA, entryB()], nearA, camera, VIEWPORT, [], 0.25);
    expect(triggered).toEqual(['pa', 'pa', 'pa']);
    overlay.keyUp('KeyE');
    // Hold yang sudah lepas sebelum ack: replay berpasangan
    // keyDown+keyUp reset tanpa trigger.
    overlay.update([holdA, entryB()], nearA, camera, VIEWPORT, [], 0);
    pin = overlay.pinKeyTarget('KeyE');
    overlay.keyUp('KeyE');
    expect(overlay.keyDownPinned('KeyE', pin)).toBe(true);
    overlay.keyUp('KeyE');
    overlay.update([holdA, entryB()], nearA, camera, VIEWPORT, [], 1);
    expect(triggered).toEqual(['pa', 'pa', 'pa']);
    // Hold A->B sebelum ack: replay nol, tidak ada hold B.
    overlay.update([holdA, entryB()], nearA, camera, VIEWPORT, [], 0);
    pin = overlay.pinKeyTarget('KeyE');
    overlay.update([holdA, entryB()], nearB, camera, VIEWPORT, [], 0);
    expect(overlay.keyDownPinned('KeyE', pin)).toBe(false);
    expect(overlay.holdProgress).toBe(0);
    overlay.update([holdA, entryB()], nearB, camera, VIEWPORT, [], 1);
    overlay.keyUp('KeyE');
    expect(triggered).toEqual(['pa', 'pa', 'pa']);
    // Revalidasi snapshot segar tanpa overlay update:
    // callback CAS Begin mengubah tombol A E->F (lalu
    // Enabled=false) sebelum frame render berikutnya;
    // replay pin E nol walau visible basi masih E (Sol).
    overlay.update([entryA(), entryB()], nearA, camera, VIEWPORT, [], 0);
    pin = overlay.pinKeyTarget('KeyE');
    overlay.keyUp('KeyE');
    const fresh = (entries: PromptEntry[]) => ({
      entries, avatar: nearA, colliders: [],
      camera, viewport: VIEWPORT,
    });
    expect(overlay.replayPinned('KeyE', pin, true, fresh(
      [entryA({ keyboardKeyCode: 'F' }), entryB()],
    ))).toBe(false);
    expect(overlay.replayPinned('KeyE', pin, true, fresh(
      [entryA({ enabled: false }), entryB()],
    ))).toBe(false);
    expect(triggered).toEqual(['pa', 'pa', 'pa']);
    // Pilihan segar replay tidak diterbitkan ke pin press
    // berikutnya sebelum overlay update: snapshot segar
    // memilih B (avatar pindah), pin A ditolak, tetapi
    // keydown kedua sebelum update tetap memin A yang
    // masih ter-render/dilihat pemain (Sol).
    expect(overlay.replayPinned('KeyE', pin, true, {
      entries: [entryA(), entryB()], avatar: nearB,
      colliders: [], camera, viewport: VIEWPORT,
    })).toBe(false);
    expect(overlay.pinKeyTarget('KeyE')).toBe('pa');
    overlay.keyUp('KeyE');
    // Ack urutan terbalik: tap lama pin A lepas pre-ack,
    // press baru E di B mulai hold dan ack-nya tiba duluan;
    // ack tap lama belakangan ditolak dan cleanup lepasnya
    // tidak membatalkan hold press baru (Sol).
    overlay.update([entryA(), entryB()], nearA, camera, VIEWPORT, [], 0);
    const oldPin = overlay.pinKeyTarget('KeyE');
    overlay.keyUp('KeyE');
    const holdB = entryB({ holdDuration: 0.5 });
    overlay.update([entryA(), holdB], nearB, camera, VIEWPORT, [], 0);
    const newPin = overlay.pinKeyTarget('KeyE');
    expect(newPin).toBe('pb');
    expect(overlay.keyDownPinned('KeyE', newPin)).toBe(true);
    expect(overlay.replayPinned('KeyE', oldPin, true)).toBe(false);
    overlay.update([entryA(), holdB], nearB, camera, VIEWPORT, [], 0.001);
    overlay.update([entryA(), holdB], nearB, camera, VIEWPORT, [], 0.25);
    expect(overlay.holdProgress).toBeCloseTo(0.5);
    overlay.update([entryA(), holdB], nearB, camera, VIEWPORT, [], 0.25);
    expect(triggered).toEqual(['pa', 'pa', 'pa', 'pb']);
    overlay.keyUp('KeyE');
    // Hold dihitung mulai replay sesudah revalidasi,
    // tanpa kredit interval ack->snapshot (Dot PR85
    // loop5 P2-2): press hold yang sudah lepas saat
    // replay tidak trigger walau interval pending lebih
    // lama dari durasi — validitas target selama
    // interval itu tidak terpantau.
    const shortHold = entryA({ holdDuration: 0.2 });
    for (const entry of [shortHold, shortHold, holdA]) {
      overlay.update([entry, entryB()], nearA, camera, VIEWPORT, [], 0);
      pin = overlay.pinKeyTarget('KeyE');
      expect(overlay.replayPinned('KeyE', pin, true)).toBe(true);
      overlay.update([entry, entryB()], nearA, camera, VIEWPORT, [], 1);
      expect(triggered).toEqual(['pa', 'pa', 'pa', 'pb']);
      overlay.keyUp('KeyE');
    }
    // Masih ditahan saat replay: hitungan mulai nol.
    // Frame tengah target hilang (keluar jarak) me-reset
    // hold; frame valid sesudahnya tidak menyelesaikan
    // hold lama walau dt-nya penuh durasi.
    overlay.update([shortHold, entryB()], nearA, camera, VIEWPORT, [], 0);
    pin = overlay.pinKeyTarget('KeyE');
    expect(overlay.replayPinned('KeyE', pin, false)).toBe(true);
    overlay.update([shortHold, entryB()], nearA, camera, VIEWPORT, [], 0.001);
    overlay.update([shortHold, entryB()], nearA, camera, VIEWPORT, [], 0.1);
    expect(overlay.holdProgress).toBeCloseTo(0.5);
    overlay.update([shortHold, entryB()], nearB, camera, VIEWPORT, [], 0.1);
    expect(overlay.holdProgress).toBe(0);
    overlay.update([shortHold, entryB()], nearA, camera, VIEWPORT, [], 0.2);
    expect(triggered).toEqual(['pa', 'pa', 'pa', 'pb']);
    overlay.keyUp('KeyE');
    // Tahan penuh terpantau sesudah replay = trigger
    // tepat sekali.
    overlay.update([shortHold, entryB()], nearA, camera, VIEWPORT, [], 0);
    pin = overlay.pinKeyTarget('KeyE');
    expect(overlay.replayPinned('KeyE', pin, false)).toBe(true);
    overlay.update([shortHold, entryB()], nearA, camera, VIEWPORT, [], 0.001);
    overlay.update([shortHold, entryB()], nearA, camera, VIEWPORT, [], 0.1);
    expect(triggered).toEqual(['pa', 'pa', 'pa', 'pb']);
    overlay.update([shortHold, entryB()], nearA, camera, VIEWPORT, [], 0.1);
    expect(triggered).toEqual(['pa', 'pa', 'pa', 'pb', 'pa']);
    overlay.keyUp('KeyE');
    // Dua press valid tombol sama, ack terbalik: press
    // baru replay duluan (consumed), tap lama yang pinnya
    // masih valid tetap trigger sekali tanpa menghapus
    // state press baru (Sol).
    overlay.update([entryA(), entryB()], nearA, camera, VIEWPORT, [], 0);
    const tapPin = overlay.pinKeyTarget('KeyE');
    overlay.keyUp('KeyE');
    const newerPin = overlay.pinKeyTarget('KeyE');
    expect(overlay.replayPinned('KeyE', newerPin, false)).toBe(true);
    expect(overlay.replayPinned('KeyE', tapPin, true)).toBe(true);
    expect(triggered).toEqual(
      ['pa', 'pa', 'pa', 'pb', 'pa', 'pa', 'pa']);
    // Press baru masih consumed sesudah replay tap lama.
    expect(overlay.keyDownPinned('KeyE', newerPin)).toBe(false);
    overlay.keyUp('KeyE');
    // Frame pertama sesudah replay hanya mengkredit irisan
    // sejak replay (~0 saat replay tepat sebelum frame),
    // bukan dt penuh sejak render sebelumnya (loop6 P2-1);
    // interval frame berikutnya mengkredit dt penuh.
    overlay.update([holdA, entryB()], nearA, camera, VIEWPORT, [], 0);
    pin = overlay.pinKeyTarget('KeyE');
    expect(overlay.replayPinned('KeyE', pin, false)).toBe(true);
    overlay.update([holdA, entryB()], nearA, camera, VIEWPORT, [], 0.016);
    expect(overlay.holdProgress).toBeCloseTo(0, 2);
    overlay.update([holdA, entryB()], nearA, camera, VIEWPORT, [], 0.016);
    expect(overlay.holdProgress).toBeCloseTo(0.016 / 0.5);
    overlay.keyUp('KeyE');
    // Replay tap E lama yang sudah lepas tidak
    // membatalkan hold F aktif tombol lain (Sol): E
    // instan trigger sekali, hold F utuh sampai selesai.
    const holdF = entryB({ keyboardKeyCode: 'F', holdDuration: 0.5 });
    overlay.update(
      [entryA({ exclusivity: 'AlwaysShow' }), holdF],
      nearA, camera, VIEWPORT, [], 0);
    const tapE = overlay.pinKeyTarget('KeyE');
    overlay.keyUp('KeyE');
    const pinF2 = overlay.pinKeyTarget('KeyF');
    expect(pinF2).toBe('pb');
    expect(overlay.keyDownPinned('KeyF', pinF2)).toBe(true);
    expect(overlay.replayPinned('KeyE', tapE, true)).toBe(true);
    overlay.update(
      [entryA({ exclusivity: 'AlwaysShow' }), holdF],
      nearA, camera, VIEWPORT, [], 0.001);
    overlay.update(
      [entryA({ exclusivity: 'AlwaysShow' }), holdF],
      nearA, camera, VIEWPORT, [], 0.5);
    expect(triggered).toEqual(
      ['pa', 'pa', 'pa', 'pb', 'pa', 'pa', 'pa', 'pa', 'pb']);
    overlay.keyUp('KeyF');
    expect(phases).toEqual([
      'PromptButtonHoldBegan:pa', 'PromptButtonHoldEnded:pa',
      'PromptButtonHoldBegan:pa', 'PromptButtonHoldEnded:pa',
      'PromptButtonHoldBegan:pb', 'PromptButtonHoldEnded:pb',
      'PromptButtonHoldBegan:pa', 'PromptButtonHoldEnded:pa',
      'PromptButtonHoldBegan:pa', 'PromptButtonHoldEnded:pa',
      'PromptButtonHoldBegan:pa', 'PromptButtonHoldEnded:pa',
      'PromptButtonHoldBegan:pa', 'PromptButtonHoldEnded:pa',
      'PromptButtonHoldBegan:pa', 'PromptButtonHoldEnded:pa',
      'PromptButtonHoldBegan:pa', 'PromptButtonHoldEnded:pa',
      'PromptButtonHoldBegan:pb', 'PromptButtonHoldEnded:pb',
    ]);
  });

  it('prompt tombol Space + gate lompat: Sink nol keduanya, Pass tepat satu keduanya', () => {
    const triggered: string[] = [];
    const overlay = new PromptOverlay(
      installFakeDom() as unknown as HTMLElement,
      { onTrigger: (id) => triggered.push(id) },
    );
    const camera = cameraAt([0, 4, 14]);
    const spacePrompt = entryA({ keyboardKeyCode: 'Space' });
    overlay.update([spacePrompt], nearA, camera, VIEWPORT, [], 0);
    // State renderer minimal pola latchHarness input-context.
    const state = Object.assign(
      Object.create(ProxyRenderer.prototype), {
        keys: new Set<string>(),
        gamepadInput: { forward: 0, right: 0, jump: false },
        jumpPulses: new JumpPulseLatch(),
        spacePressSeq: 0,
        spaceApprovedSeqs: new Set<number>(),
        spaceLevelSeq: 0,
        gamepadHeldPressIds: new Map<string, number>(),
        gamepadLevelPressIds: new Set<string>(),
        lastApprovedJump: false,
        inputSuspended: false,
        thirdPerson: { yaw: 0 },
      });
    const proto = ProxyRenderer.prototype as unknown as
      Record<string, (...args: never[]) => unknown>;
    const call = (name: string, ...args: unknown[]): unknown =>
      proto[name]!.call(state, ...args as never[]);
    const jumpLevel = (): boolean =>
      (call('currentInput') as CharacterInput).jump;
    // Press Space: pin prompt + identitas press, sebelum
    // ack tidak ada lompat maupun trigger prompt.
    let pin = overlay.pinKeyTarget('Space');
    expect(pin).toBe('pa');
    state.spacePressSeq = 1;
    state.keys.add('Space');
    expect(jumpLevel()).toBe(false);
    expect(triggered).toEqual([]);
    // Ack Sink jalur main: resolve + releaseKey, replay
    // prompt tidak dipanggil = nol keduanya.
    call('resolveSpacePress', 1);
    call('releaseKey', 'Space');
    expect(jumpLevel()).toBe(false);
    expect(triggered).toEqual([]);
    overlay.keyUp('Space');
    // Tekan lagi + ack Pass: latch lompat press ini dan
    // aktivasi prompt pin press ini, masing-masing satu.
    pin = overlay.pinKeyTarget('Space');
    state.spacePressSeq = 2;
    state.keys.add('Space');
    expect(jumpLevel()).toBe(false);
    call('latchKeyboardJumpPulse', 2);
    expect(overlay.keyDownPinned('Space', pin)).toBe(true);
    expect(triggered).toEqual(['pa']);
    expect(jumpLevel()).toBe(true);
    expect(state.jumpPulses.owners()).toEqual(['Keyboard']);
    overlay.keyUp('Space');
  });
});

describe('loop5 divergensi salinan client prompt bundle (Dot PR85 P2-1)', () => {
  it('merge revalidasi: server izin + client sepakat, divergensi/absen dibuang', () => {
    const serverEntry = promptEntry({ id: 'game/workspace/pada/prompt' });
    const clientCopy = promptEntry({
      id: 'game/workspace/pada/prompt', owner: 'client',
      actionText: 'Teks lokal beda',
    });
    const clientRuntime = promptEntry({
      id: 'runtime:client:7', owner: 'client',
    });
    const agree = { requireClientAgreement: true };
    // Sepakat field aktivasi (teks beda tidak relevan): lolos.
    expect(promptActivationAgree(serverEntry, clientCopy)).toBe(true);
    expect(mergePromptEntries(
      [serverEntry], [clientCopy, clientRuntime], agree,
    )).toEqual([serverEntry, clientRuntime]);
    // Client ganti tombol/disable/durasi: divergensi dibuang
    // walau server masih E/Enabled.
    for (const over of [
      { keyboardKeyCode: 'F' },
      { enabled: false },
      { holdDuration: 1 },
      { maxActivationDistance: 3 },
      { parentId: 'lain' },
      { position: [5, 1, 0] as [number, number, number] },
    ]) {
      expect(mergePromptEntries(
        [serverEntry],
        [{ ...clientCopy, ...over }, clientRuntime],
        agree,
      )).toEqual([clientRuntime]);
    }
    // Salinan client absen (pindah storage/destroy lokal):
    // dibuang juga.
    expect(mergePromptEntries([serverEntry], [clientRuntime], agree))
      .toEqual([clientRuntime]);
    // Merge render biasa tetap server-otoritatif (B1):
    // perubahan server belum tereplikasi tetap tampil.
    expect(mergePromptEntries(
      [serverEntry],
      [{ ...clientCopy, keyboardKeyCode: 'F' }],
    )).toEqual([serverEntry]);
  });

  it('integrasi dua konteks: CAS Begin ubah salinan client bundle = pin basi nol Triggered', async () => {
    const container = installFakeDom();
    const { contexts, controller, records, frames } = await makeWorld();
    for (const [ctx, label] of [
      [contexts.server, 'server'], [contexts.client, 'client'],
    ] as const) {
      await ctx.run(`
        workspace.PadA:FindFirstChildOfClass("ProximityPrompt")
          .Triggered:Connect(function()
            record("${label}-triggered", "PadA")
          end)
      `, `loop5-${label}`);
    }
    const dispatches: Array<Promise<boolean>> = [];
    const overlay = new PromptOverlay(
      container as unknown as HTMLElement,
      {
        onTrigger: (id) => {
          dispatches.push(dispatchPromptTrigger(contexts, id));
        },
      },
    );
    controller.teleport(vec3(0, 3, 3));
    const camera = cameraAt([0, 5, 14]);
    const padAId = 'game/workspace/pada/prompt';
    const promptClient = 'local prompt = workspace.PadA'
      + ':FindFirstChildOfClass("ProximityPrompt")';
    const triggered = () => records
      .filter((r) => String(r[0]).endsWith('-triggered'));
    // Satu press E penuh jalur produksi: pin saat keydown,
    // CAS Begin client (mutasi + Pass), replay revalidasi.
    const pressE = async (): Promise<boolean> => {
      overlay.update(
        mergePromptEntries(
          await contexts.server.promptSnapshot(),
          await contexts.client.promptSnapshot(),
        ),
        controller.position, camera, VIEWPORT,
        controller.colliders, 0,
      );
      expect(overlay.visibleIds).toContain(padAId);
      const pin = overlay.pinKeyTarget('KeyE');
      expect(pin).toBe(padAId);
      const ack = await contexts.client.fireUserInput({
        phase: 'InputBegan', key: 'E', type: 'Keyboard',
      });
      expect(ack.gameProcessed).toBe(false);
      const replayed = await replayPinnedPromptAfterCas({
        contexts, overlay, code: 'KeyE', pinnedId: pin!,
        released: () => false,
        spatial: () => ({
          avatar: controller.position,
          colliders: controller.colliders,
          camera, viewport: VIEWPORT,
        }),
      });
      await Promise.all(dispatches.splice(0));
      await frames(2);
      overlay.keyUp('KeyE');
      await contexts.client.fireUserInput({
        phase: 'InputEnded', key: 'E', type: 'Keyboard',
      });
      return replayed;
    };
    const bindCas = async (mutation: string) => {
      await contexts.client.run(`
        local CAS = game:GetService("ContextActionService")
        CAS:BindAction("MutatePrompt", function(_, state)
          if state.Name == "Begin" then
            record("cas-begin", "E")
            ${mutation}
          end
          return Enum.ContextActionResult.Pass
        end, false, Enum.KeyCode.E)
      `, 'loop5-cas');
    };
    // Repro Dot: Begin ganti tombol salinan client E->F +
    // Pass; server tetap E, pin E basi = nol Triggered.
    await bindCas(`${promptClient} prompt.KeyboardKeyCode = Enum.KeyCode.F`);
    expect(await pressE()).toBe(false);
    expect(records).toContainEqual(['cas-begin', 'E']);
    expect(triggered()).toEqual([]);
    // Dispatch langsung juga ditolak selama divergen.
    expect(await dispatchPromptTrigger(contexts, padAId)).toBe(false);
    await frames(2);
    expect(triggered()).toEqual([]);
    await contexts.client.run(
      `${promptClient} prompt.KeyboardKeyCode = Enum.KeyCode.E`,
      'loop5-restore-key');
    // Begin disable salinan client: nol walau server Enabled.
    await bindCas(`${promptClient} prompt.Enabled = false`);
    expect(await pressE()).toBe(false);
    expect(triggered()).toEqual([]);
    await contexts.client.run(
      `${promptClient} prompt.Enabled = true`, 'loop5-restore-enabled');
    // Begin pindah salinan client ke storage: absen dari
    // snapshot client, server masih ada = nol.
    await bindCas(
      `${promptClient} prompt.Parent = `
      + 'game:GetService("ReplicatedStorage")');
    expect(await pressE()).toBe(false);
    expect((await contexts.server.promptSnapshot())
      .some((entry) => entry.id === padAId)).toBe(true);
    expect((await contexts.client.promptSnapshot())
      .some((entry) => entry.id === padAId)).toBe(false);
    expect(triggered()).toEqual([]);
    await contexts.client.run(`
      local prompt = game:GetService("ReplicatedStorage")
        :FindFirstChildOfClass("ProximityPrompt")
      prompt.Parent = workspace.PadA
    `, 'loop5-restore-parent');
    // Kontrol positif: Begin tanpa mutasi prompt = pin
    // valid, Triggered tepat sekali di kedua konteks.
    await bindCas('-- tanpa mutasi');
    expect(await pressE()).toBe(true);
    expect(triggered()).toEqual([
      ['server-triggered', 'PadA'],
      ['client-triggered', 'PadA'],
    ]);
    overlay.dispose();
  });
});

describe('loop6 clamp frame pertama + snapshot aktivasi (Dot PR85)', () => {
  it('P2-1 snapshot lambat di ujung interval 100ms: prompt 50ms tidak trigger sampai eligible penuh', () => {
    let nowMs = 0;
    const triggered: string[] = [];
    const overlay = new PromptOverlay(
      installFakeDom() as unknown as HTMLElement,
      {
        onTrigger: (id) => triggered.push(id),
        now: () => nowMs,
      },
    );
    const camera = cameraAt([0, 4, 14]);
    const entry = promptEntry({ holdDuration: 0.05 });
    const near = vec3(0, 1, 3);
    // Jam proyeksi (nowMs) terpisah dari timestamp batas
    // frame: host mengambil batas frame sebelum proyeksi,
    // evaluasi hold di overlay terjadi sesudah proyeksi
    // (Dot PR85 loop7 P2-1).
    const update = (dt: number, frameTimestampMs?: number) =>
      overlay.update(
        [entry], near, camera, VIEWPORT, [], dt, [],
        frameTimestampMs);
    // Render sebelumnya t=0, press dipin; snapshot/replay
    // baru selesai t=97, di ujung interval render 100 ms.
    // Tanpa kredit ack->snapshot dan tanpa kredit interval
    // sebelum replay: frame batas t=100 (dt=0,1) hanya
    // mengkredit irisan 3 ms sejak replay, walau proyeksi
    // frame itu baru selesai t=130. Clamp memakai jam
    // sesudah proyeksi akan mengkredit 33 ms di sini.
    update(0, 0);
    let pin = overlay.pinKeyTarget('KeyE');
    nowMs = 97;
    expect(overlay.replayPinned('KeyE', pin, false)).toBe(true);
    nowMs = 130; // proyeksi selesai, evaluasi hold sekarang
    update(0.1, 100);
    expect(overlay.holdProgress).toBeCloseTo(0.003 / 0.05);
    expect(triggered).toEqual([]);
    // Frame berikutnya batas t=132 (dt=32 ms), evaluasi
    // t=133: total kredit 3+32=35 ms, tidak melebihi
    // elapsed sejak aktivasi pada batas frame (35 ms)
    // maupun saat evaluasi (36 ms). Kredit overlap lama
    // 33+32=65 ms menyelesaikan prompt 50 ms di sini.
    nowMs = 133;
    update(0.032, 132);
    expect(overlay.holdProgress).toBeCloseTo(0.035 / 0.05);
    expect(overlay.holdProgress * 0.05)
      .toBeLessThanOrEqual((132 - 97) / 1000 + 1e-9);
    expect(triggered).toEqual([]);
    // Trigger hanya sesudah total eligible >= 50 ms:
    // batas t=150 menambah 18 ms, total 53 ms.
    nowMs = 150;
    update(0.018, 150);
    expect(triggered).toEqual(['p1']);
    overlay.keyUp('KeyE');
    // Refresh snapshot dt=0 di antara replay dan frame
    // panjang tidak menghabiskan clamp: frame dt=0,1
    // sesudahnya tetap hanya mengkredit sejak replay
    // sampai batas frame-nya, walau proyeksi lambat.
    update(0, 200);
    pin = overlay.pinKeyTarget('KeyE');
    nowMs = 247;
    expect(overlay.replayPinned('KeyE', pin, false)).toBe(true);
    nowMs = 249;
    update(0, 249);
    nowMs = 280;
    update(0.1, 250);
    expect(overlay.holdProgress).toBeCloseTo(0.003 / 0.05);
    expect(triggered).toEqual(['p1']);
    nowMs = 300;
    update(0.05, 300);
    expect(triggered).toEqual(['p1', 'p1']);
    overlay.keyUp('KeyE');
    overlay.dispose();
  });

  it('P2-2 audit field kualifikasi: berubah tengah hold = reset + press baru; teks/uiOffset bukan kualifikasi', () => {
    const triggered: string[] = [];
    const acceptedSeen: PromptEntry[] = [];
    const overlay = new PromptOverlay(
      installFakeDom() as unknown as HTMLElement,
      {
        onTrigger: (id, accepted) => {
          triggered.push(id);
          acceptedSeen.push(accepted);
        },
      },
    );
    const camera = cameraAt([0, 4, 14]);
    const base = promptEntry({ holdDuration: 0.2 });
    const near = vec3(0, 1, 3);
    const update = (entry: PromptEntry, dt: number) => overlay.update(
      [entry], near, camera, VIEWPORT, [], dt);
    // Setiap field kualifikasi yang berubah saat hold
    // berjalan (target tetap terlihat) menolak aktivasi
    // basi: reset, dt besar sesudahnya nol trigger, press
    // yang sama consumed sampai dilepas. Enabled=false
    // membuat target hilang (reset jalur lama, teruji di
    // tes hold dasar).
    for (const over of [
      { holdDuration: 1 },
      { keyboardKeyCode: 'F' },
      { maxActivationDistance: 5 },
      { requiresLineOfSight: true },
      { clickablePrompt: false },
      { exclusivity: 'AlwaysShow' },
      { parentId: 'pad-lain' },
      { position: [0.5, 1, 0] as [number, number, number] },
    ]) {
      update(base, 0);
      const pin = overlay.pinKeyTarget('KeyE');
      expect(overlay.replayPinned('KeyE', pin, false)).toBe(true);
      update(base, 0.001); // frame pertama: clamp
      update({ ...base, ...over }, 0.1);
      expect(overlay.holdProgress).toBe(0);
      update({ ...base, ...over }, 1);
      expect(triggered).toEqual([]);
      expect(overlay.pinKeyTarget('KeyE')).toBeNull();
      overlay.keyUp('KeyE');
      update(base, 0);
      expect(overlay.pinKeyTarget('KeyE')).toBe('p1');
    }
    // Bukan field kualifikasi: nama/teks/uiOffset berubah
    // (dan posisi dalam toleransi) tidak me-reset hold;
    // snapshot yang diteruskan ke dispatch adalah snapshot
    // aktivasi asli.
    update(base, 0);
    const pin = overlay.pinKeyTarget('KeyE');
    expect(overlay.replayPinned('KeyE', pin, false)).toBe(true);
    update(base, 0.001);
    const relabeled = {
      ...base, name: 'NamaBaru', actionText: 'Teks baru',
      objectText: 'Objek baru',
      uiOffset: [4, -2] as [number, number],
      position: [5e-7, 1, 0] as [number, number, number],
    };
    update(relabeled, 0.11);
    expect(triggered).toEqual([]);
    update(relabeled, 0.11);
    expect(triggered).toEqual(['p1']);
    expect(acceptedSeen).toHaveLength(1);
    expect(acceptedSeen[0]).toMatchObject({
      id: 'p1', holdDuration: 0.2, actionText: 'Ambil',
    });
    overlay.keyUp('KeyE');
    // Jalur instan ack terbalik (press lama lepas, press
    // baru consumed) juga membawa snapshot aktivasinya.
    const instant = promptEntry({ holdDuration: 0 });
    update(instant, 0);
    const tapPin = overlay.pinKeyTarget('KeyE');
    overlay.keyUp('KeyE');
    const newerPin = overlay.pinKeyTarget('KeyE');
    expect(overlay.replayPinned('KeyE', newerPin, false)).toBe(true);
    expect(overlay.replayPinned('KeyE', tapPin, true)).toBe(true);
    expect(triggered).toEqual(['p1', 'p1', 'p1']);
    expect(acceptedSeen).toHaveLength(3);
    expect(acceptedSeen[2]).toMatchObject({
      id: 'p1', holdDuration: 0,
    });
    overlay.keyUp('KeyE');
    overlay.dispose();
  });

  it('P2-2 dua konteks: durasi server 0,2->1 tengah hold konvergen = nol; dispatch snapshot basi ditolak; tak berubah positif', async () => {
    const container = installFakeDom();
    const { contexts, controller, records, frames } = await makeWorld();
    for (const [ctx, label] of [
      [contexts.server, 'server'], [contexts.client, 'client'],
    ] as const) {
      await ctx.run(`
        workspace.PadA:FindFirstChildOfClass("ProximityPrompt")
          .Triggered:Connect(function()
            record("${label}-triggered", "PadA")
          end)
      `, `loop6-${label}`);
    }
    const captured: Array<{ id: string; accepted: PromptEntry }> = [];
    const overlay = new PromptOverlay(
      container as unknown as HTMLElement,
      {
        onTrigger: (id, accepted) => captured.push({ id, accepted }),
      },
    );
    controller.teleport(vec3(0, 3, 3));
    const camera = cameraAt([0, 5, 14]);
    const padAId = 'game/workspace/pada/prompt';
    const update = async (dt: number) => overlay.update(
      mergePromptEntries(
        await contexts.server.promptSnapshot(),
        await contexts.client.promptSnapshot(),
      ),
      controller.position, camera, VIEWPORT,
      controller.colliders, dt,
    );
    const setDuration = async (seconds: number) => {
      await contexts.server.run(`
        workspace.PadA:FindFirstChildOfClass("ProximityPrompt")
          .HoldDuration = ${seconds}
      `, 'loop6-duration');
      await contexts.syncReplication();
      // Kedua salinan konvergen ke nilai server yang sama.
      for (const ctx of [contexts.server, contexts.client]) {
        const entry = (await ctx.promptSnapshot())
          .find((e) => e.id === padAId);
        expect(entry?.holdDuration).toBe(seconds);
      }
    };
    const triggered = () => records
      .filter((r) => String(r[0]).endsWith('-triggered'));
    // Hold 0,2 diterima; di tengah hold server mengubah
    // durasi ke 1 dan replikasi membuat client sepakat.
    // Overlay tidak menyelesaikan hold pada 0,2 basi dan
    // press yang sama tidak memulai ulang sebelum lepas.
    await setDuration(0.2);
    await update(0);
    expect(overlay.visibleIds).toContain(padAId);
    expect(overlay.keyDown('KeyE')).toBe(true);
    await update(0.001); // frame pertama: clamp
    await update(0.1);
    expect(overlay.holdProgress).toBeCloseTo(0.5);
    await setDuration(1);
    await update(0.1);
    expect(overlay.holdProgress).toBe(0);
    await update(1);
    expect(captured).toEqual([]);
    expect(overlay.pinKeyTarget('KeyE')).toBeNull();
    overlay.keyUp('KeyE');
    // Snapshot aktivasi dibawa sampai dispatch: hold
    // selesai di overlay pada 0,2, lalu konfigurasi kedua
    // konteks berubah konvergen ke 1 sebelum dispatch =
    // dispatch menolak, nol Triggered dua konteks.
    await setDuration(0.2);
    await update(0);
    expect(overlay.keyDown('KeyE')).toBe(true);
    await update(0.001);
    await update(0.11);
    await update(0.11);
    expect(captured).toHaveLength(1);
    expect(captured[0]?.accepted.holdDuration).toBe(0.2);
    overlay.keyUp('KeyE');
    await setDuration(1);
    expect(await dispatchPromptTrigger(
      contexts, padAId, captured[0]?.accepted,
    )).toBe(false);
    await frames(2);
    expect(triggered()).toEqual([]);
    // Kontrol positif tak berubah: konfigurasi sama dari
    // aktivasi sampai dispatch = Triggered tepat sekali
    // di kedua konteks. Snapshot id lain ditolak.
    await setDuration(0.2);
    await update(0);
    expect(overlay.keyDown('KeyE')).toBe(true);
    await update(0.001);
    await update(0.11);
    await update(0.11);
    expect(captured).toHaveLength(2);
    overlay.keyUp('KeyE');
    expect(await dispatchPromptTrigger(
      contexts, padAId,
      { ...captured[1]!.accepted, id: 'prompt-lain' },
    )).toBe(false);
    expect(await dispatchPromptTrigger(
      contexts, padAId, captured[1]?.accepted,
    )).toBe(true);
    await frames(2);
    expect(triggered()).toEqual([
      ['server-triggered', 'PadA'],
      ['client-triggered', 'PadA'],
    ]);
    // Prompt runtime pemilik tunggal juga menilai snapshot
    // aktivasi: konfigurasi terkini beda dari accepted =
    // tolak, sama = dispatch jalan.
    await contexts.client.run(`
      local prompt = Instance.new("ProximityPrompt")
      prompt.Name = "RuntimeLoop6"
      prompt.Parent = workspace.PadA
    `, 'loop6-runtime');
    const runtime = (await contexts.client.promptSnapshot())
      .find((e) => e.name === 'RuntimeLoop6');
    expect(runtime?.id).toMatch(/^runtime:client:/);
    expect(await dispatchPromptTrigger(
      contexts, runtime!.id, { ...runtime!, holdDuration: 9 },
    )).toBe(false);
    expect(await dispatchPromptTrigger(
      contexts, runtime!.id, runtime,
    )).toBe(true);
    overlay.dispose();
  });
});

describe('loop7 fingerprint otoritas sebelum emit (Dot PR85 P2-2)', () => {
  it('snapshot ditahan + update normal ubah HoldDuration = nol Triggered/TriggerEnded (bundle + runtime); batas non-atomik = server saja', async () => {
    const { contexts, records, frames } = await makeWorld();
    for (const [ctx, label] of [
      [contexts.server, 'server'], [contexts.client, 'client'],
    ] as const) {
      await ctx.run(`
        local prompt = workspace.PadA:FindFirstChildOfClass("ProximityPrompt")
        prompt.Triggered:Connect(function()
          record("${label}-triggered", "PadA")
        end)
        prompt.TriggerEnded:Connect(function()
          record("${label}-ended", "PadA")
        end)
      `, `loop7-${label}`);
    }
    const padAId = 'game/workspace/pada/prompt';
    const setDuration = async (seconds: number) => {
      await contexts.server.run(`
        workspace.PadA:FindFirstChildOfClass("ProximityPrompt")
          .HoldDuration = ${seconds}
      `, 'loop7-duration');
      await contexts.syncReplication();
    };
    // Tahan respons snapshot satu konteks: dispatch menerima
    // entry lama sesudah gate dibuka, sementara update normal
    // di konteks pemilik mengubah konfigurasi di celah await.
    const holdSnapshot = (
      ctx: typeof contexts.client,
      oldEntries: PromptEntry[],
    ) => {
      let releaseGate!: () => void;
      let markEntered!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseGate = resolve;
      });
      const entered = new Promise<void>((resolve) => {
        markEntered = resolve;
      });
      const original = ctx.promptSnapshot.bind(ctx);
      ctx.promptSnapshot = async () => {
        markEntered();
        await gate;
        return oldEntries;
      };
      return {
        entered,
        release: () => {
          ctx.promptSnapshot = original;
          releaseGate();
        },
      };
    };

    // Bundle: host sudah membaca snapshot server lama lalu
    // menunggu snapshot client; update server normal mengubah
    // HoldDuration 0,2->1 di celah itu. Perbandingan entry
    // lama lolos, tapi fingerprint accepted dicek ulang
    // otoritas server tepat sebelum emit: nol Triggered dan
    // nol TriggerEnded di kedua konteks.
    await setDuration(0.2);
    const accepted = (await contexts.server.promptSnapshot())
      .find((e) => e.id === padAId);
    expect(accepted?.holdDuration).toBe(0.2);
    const oldClientEntries = await contexts.client.promptSnapshot();
    const heldBundle = holdSnapshot(contexts.client, oldClientEntries);
    const bundleDispatch = dispatchPromptTrigger(
      contexts, padAId, accepted);
    await heldBundle.entered;
    await contexts.server.run(`
      workspace.PadA:FindFirstChildOfClass("ProximityPrompt")
        .HoldDuration = 1
    `, 'loop7-bundle-race');
    heldBundle.release();
    expect(await bundleDispatch).toBe(false);
    await frames(2);
    expect(records).toEqual([]);

    // Kontrol positif tak berubah: Triggered+TriggerEnded
    // tepat sekali di kedua konteks.
    await setDuration(0.2);
    const acceptedFresh = (await contexts.server.promptSnapshot())
      .find((e) => e.id === padAId);
    expect(await dispatchPromptTrigger(
      contexts, padAId, acceptedFresh)).toBe(true);
    await frames(2);
    expect(records).toEqual([
      ['server-triggered', 'PadA'],
      ['client-triggered', 'PadA'],
      ['server-ended', 'PadA'],
      ['client-ended', 'PadA'],
    ]);

    // Runtime pemilik tunggal, celah yang sama antara
    // snapshot pemilik dan fire: respons snapshot client
    // ditahan, update normal client mengubah HoldDuration
    // prompt runtime, entry lama yang dibandingkan lolos,
    // fingerprint otoritas pemilik menolak sebelum emit.
    await contexts.client.run(`
      local prompt = Instance.new("ProximityPrompt")
      prompt.Name = "RuntimeLoop7"
      prompt.HoldDuration = 0.2
      prompt.Parent = workspace.PadA
      prompt.Triggered:Connect(function()
        record("client-runtime-triggered", "RuntimeLoop7")
      end)
      prompt.TriggerEnded:Connect(function()
        record("client-runtime-ended", "RuntimeLoop7")
      end)
    `, 'loop7-runtime');
    const setRuntimeDuration = async (seconds: number) => {
      await contexts.client.run(`
        for _, child in workspace.PadA:GetChildren() do
          if child.Name == "RuntimeLoop7" then
            child.HoldDuration = ${seconds}
          end
        end
      `, 'loop7-runtime-duration');
    };
    const runtime = (await contexts.client.promptSnapshot())
      .find((e) => e.name === 'RuntimeLoop7');
    expect(runtime?.id).toMatch(/^runtime:client:/);
    expect(runtime?.holdDuration).toBe(0.2);
    const heldRuntime = holdSnapshot(
      contexts.client, await contexts.client.promptSnapshot());
    const runtimeDispatch = dispatchPromptTrigger(
      contexts, runtime!.id, runtime);
    await heldRuntime.entered;
    await setRuntimeDuration(1);
    heldRuntime.release();
    expect(await runtimeDispatch).toBe(false);
    await frames(2);
    expect(records).toHaveLength(4);
    // Kontrol positif runtime tak berubah.
    await setRuntimeDuration(0.2);
    expect(await dispatchPromptTrigger(
      contexts, runtime!.id, runtime)).toBe(true);
    await frames(2);
    expect(records.slice(4)).toEqual([
      ['client-runtime-triggered', 'RuntimeLoop7'],
      ['client-runtime-ended', 'RuntimeLoop7'],
    ]);

    // Batas jaminan non-atomik antar konteks (persis):
    // atomik per konteks, bukan antar bundle. Perubahan
    // salinan client sesudah server meng-emit Triggered
    // tapi sebelum cek client menolak emit client saja;
    // server yang sudah ter-emit tidak bisa ditarik, jadi
    // hasilnya Triggered+TriggerEnded server saja, client
    // nol. Perubahan sebelum cek server (kasus bundle di
    // atas) tetap nol di kedua konteks.
    await setDuration(0.2);
    const acceptedBoundary = (await contexts.server.promptSnapshot())
      .find((e) => e.id === padAId);
    const originalClientFire = contexts.client.firePrompt
      .bind(contexts.client);
    contexts.client.firePrompt = async (id, acceptedArg) => {
      await contexts.client.run(`
        workspace.PadA:FindFirstChildOfClass("ProximityPrompt")
          .HoldDuration = 1
      `, 'loop7-boundary-client-change');
      return originalClientFire(id, acceptedArg);
    };
    try {
      expect(await dispatchPromptTrigger(
        contexts, padAId, acceptedBoundary)).toBe(true);
    } finally {
      contexts.client.firePrompt = originalClientFire;
    }
    await frames(2);
    expect(records.slice(6)).toEqual([
      ['server-triggered', 'PadA'],
      ['server-ended', 'PadA'],
    ]);
  });
});
