import { describe, expect, it } from 'vitest';
import {
  collidersFromBundle, effectiveTransparency, raycastAabb,
  raycastObb, raycastWedge, vec3, type Collider,
} from '../src/character/aabb';
import { isCameraOccluder } from '../src/character/camera';
import { CharacterController } from '../src/character/controller';
import { WorldBridge } from '../src/luau/WorldBridge';
import {
  captureLayers, parseCaptureOptions,
} from '../src/character/captureModes';
import {
  OcclusionGrid, OcclusionGridCache, selectAerialLabels,
} from '../src/gui/worldLabels';
import {
  captureCameraDistance, captureFogRange,
} from '../src/render/lighting';
import { PlaytestContexts } from '../src/luau/DataModel';
import type { ProxyRenderer } from '../src/render/ProxyRenderer';
import {
  applyDirtyToScene, buildScene, disposeScene,
} from '../src/render/scene';
import type { PlaytestBundle } from '../src/bundle/validateBundle';
import { RoPlayMcpService } from '../tools/mcp/roplayMcp.mjs';
import fixtureJson from './fixtures/aerial-banten-bundle.json';

/**
 * Slice9 (ADR-0046): regresi Banten papan bertumpuk rotated,
 * occlusion visual + ancestor sendiri, capture fog off/scale,
 * preset aerial + label overlay deterministik (player + MCP).
 */

const fixture = fixtureJson as unknown as PlaytestBundle;

// Kamera proof Banten: sisi Back papan utama (yaw 35 derajat),
// bergeser sepanjang sumbu papan seperti capture 2026-12-14.
const BANTEN_CAMERA: [number, number, number] = [7.9, 16, 46.1];
const BANTEN_ANCHOR: [number, number, number] = [0.17, 11, 0.25];
const BANTEN_BOARD =
  'game/workspace/anjunganbanten/papangerbangbanten';
const BANTEN_STACKED = 'game/workspace/anjunganbanten/papanbanten';

function collider(
  id: string,
  min: [number, number, number],
  max: [number, number, number],
  extra: Partial<Collider> = {},
): Collider {
  return {
    instanceId: id, name: id, className: 'Part',
    canCollide: true, canTouch: true, rotated: false,
    box: {
      min: { x: min[0], y: min[1], z: min[2] },
      max: { x: max[0], y: max[1], z: max[2] },
    },
    ...extra,
  };
}

describe('occlusion Banten (ADR-0046)', () => {
  it('fixture: AABB papan bertumpuk memblokir, OBB tidak', () => {
    const { colliders } = collidersFromBundle(fixture);
    const stacked = colliders.find(
      (c) => c.instanceId === BANTEN_STACKED)!;
    expect(stacked.canCollide).toBe(false);
    expect(stacked.oriented).toBeDefined();
    const eye = vec3(...BANTEN_CAMERA);
    const target = vec3(...BANTEN_ANCHOR);
    const dist = Math.hypot(
      target.x - eye.x, target.y - eye.y, target.z - eye.z);
    const dir = vec3(
      (target.x - eye.x) / dist,
      (target.y - eye.y) / dist,
      (target.z - eye.z) / dist);
    // Perilaku lama: sudut AABB kosong papan depan menutup
    // sinar ke anchor papan utama (visible=0 Banten).
    const aabbHit = raycastAabb(eye, dir, stacked.box, dist);
    expect(aabbHit).not.toBeNull();
    expect(aabbHit!).toBeLessThan(dist - 0.5);
    // OBB persis: badan papan depan tidak di jalur sinar.
    const obbHit = raycastObb(eye, dir, stacked.oriented!, dist);
    expect(obbHit === null || obbHit >= dist - 0.5).toBe(true);
    // Grid penuh fixture: label Banten tidak ter-occlude.
    const grid = new OcclusionGrid(colliders);
    expect(grid.isOccluded(
      BANTEN_CAMERA, BANTEN_ANCHOR, BANTEN_BOARD)).toBe(false);
  });

  it('papan opaque CanCollide=false tepat di depan tetap memblokir', () => {
    const grid = new OcclusionGrid([
      collider('front-board', [-8, 8, 4], [8, 14, 4.6],
        { canCollide: false }),
      collider('sign', [-1, 10, -1], [1, 12, -0.4],
        { canCollide: false }),
    ]);
    expect(grid.isOccluded([0, 11, 30], [0, 11, -0.4], 'sign'))
      .toBe(true);
  });

  it('transparan / CanQuery=false tidak memblokir, billboard anchor sama', () => {
    const grid = new OcclusionGrid([
      collider('glass', [-8, 0, 4], [8, 20, 5], { transparency: 0.5 }),
      collider('noquery', [-8, 0, 8], [8, 20, 9], { canQuery: false }),
      collider('invisible-wall', [-8, 0, 12], [8, 20, 13],
        { transparency: 1 }),
    ]);
    // Anchor billboard di atas pad, jalur melewati ketiganya.
    expect(grid.isOccluded([0, 7, 30], [0, 7, 0], 'pad')).toBe(false);
  });

  it('ancestor sendiri diabaikan, struktur tetangga tetap memblokir', () => {
    const grid = new OcclusionGrid([
      // Beton gerbang mengelilingi sign (ancestor adornee).
      collider('gerbang-beton', [-10, 0, -3], [10, 16, 3]),
      collider('sign', [-4, 9, -0.3], [4, 13, 0.3],
        { canCollide: false }),
    ]);
    const exclude = new Set([
      'sign/surfacegui', 'sign', 'gerbang-beton',
      'game/workspace/anjunganbanten',
    ]);
    expect(grid.isOccluded([0, 11, 30], [0, 11, 0.3], exclude))
      .toBe(false);
    // Tanpa ancestor di exclude: beton yang sama memblokir.
    expect(grid.isOccluded([0, 11, 30], [0, 11, 0.3], 'sign'))
      .toBe(true);
  });

  it('raycastObb: papan rotated hanya kena di badannya', () => {
    const yaw = Math.PI / 4;
    const oriented = {
      center: vec3(0, 0, 0), size: vec3(20, 4, 0.6),
      rotation: [
        Math.cos(yaw), 0, Math.sin(yaw),
        0, 1, 0,
        -Math.sin(yaw), 0, Math.cos(yaw),
      ],
    };
    // Sinar sepanjang normal muka (+Z lokal) ke pusat: kena.
    const normal = vec3(Math.sin(yaw), 0, Math.cos(yaw));
    const eye = vec3(normal.x * 30, 0, normal.z * 30);
    const dir = vec3(-normal.x, 0, -normal.z);
    expect(raycastObb(eye, dir, oriented, 60)).toBeCloseTo(29.7, 5);
    // Sinar sejajar normal tapi bergeser 15 stud sepanjang sumbu
    // papan (di luar badan 20/2=10): lolos, walau AABB kena.
    const axis = vec3(Math.cos(yaw), 0, -Math.sin(yaw));
    const eye2 = vec3(
      eye.x + axis.x * 15, 0, eye.z + axis.z * 15);
    expect(raycastObb(eye2, dir, oriented, 60)).toBeNull();
  });
});

describe('capture fog + aerial (ADR-0046)', () => {
  it('captureFogRange on/off/scale deterministik', () => {
    expect(captureFogRange(220, 950, 'on', 1200))
      .toEqual({ near: 220, far: 950 });
    const off = captureFogRange(220, 950, 'off', 1200);
    expect(off.near).toBeGreaterThan(100_000);
    expect(off.far).toBeGreaterThan(off.near);
    const scaled = captureFogRange(220, 950, 'scale', 1200);
    expect(scaled.near).toBeCloseTo(1020, 6);
    expect(scaled.far).toBeCloseTo(2640, 6);
    // Kamera dekat: scale tidak mengecilkan fog dasar.
    expect(captureFogRange(220, 950, 'scale', 100))
      .toEqual({ near: 220, far: 950 });
    expect(captureFogRange(220, 950, 'scale', Number.NaN))
      .toEqual({ near: 220, far: 950 });
  });

  it('preset aerial + override eksplisit menang, URL invalid ditolak', () => {
    const layers = (q: string) => captureLayers(
      parseCaptureOptions(new URLSearchParams(q)), true);
    expect(layers('aerial=1')).toEqual({
      mode: null, hud: false, prompts: false, avatar: false,
      billboards: 'on', post: true, fog: 'scale', aerial: true,
      labelOverlay: true,
    });
    expect(layers('aerial=1&fog=off&labelOverlay=0&hud=1')).toMatchObject({
      hud: true, fog: 'off', aerial: true, labelOverlay: false,
    });
    expect(layers('fog=off')).toMatchObject({
      fog: 'off', aerial: false, labelOverlay: false, hud: true,
    });
    expect(layers('labelOverlay=1&fog=scale')).toMatchObject({
      fog: 'scale', aerial: false, labelOverlay: true,
    });
    for (const q of ['fog=0', 'fog=auto', 'aerial=2',
      'labelOverlay=yes', 'fog=off&fog=on']) {
      expect(() => layers(q)).toThrow(/capture:/);
    }
  });

  it('selectAerialLabels deterministik, declutter, cap, dedupe', () => {
    const viewport = { width: 1280, height: 720 };
    const candidates = [
      { id: 'b', text: 'BALI', x: 100, y: 100 },
      { id: 'a', text: 'BANTEN', x: 110, y: 105 },
      { id: 'c', text: 'RIAU', x: 400, y: 100 },
      { id: 'd', text: 'RIAU', x: 400, y: 100 },
      { id: 'e', text: '  ', x: 600, y: 100 },
      { id: 'f', text: 'JAUH', x: 2000, y: 100 },
    ];
    const first = selectAerialLabels(candidates, viewport);
    const second = selectAerialLabels(
      [...candidates].reverse(), viewport);
    expect(first).toEqual(second);
    // a menang atas b (id stabil) walau b lebih dulu di input;
    // b ter-declutter (<48px), d dedupe, e/f terfilter.
    expect(first.map((l) => l.id)).toEqual(['a', 'c']);
    const many = Array.from({ length: 200 }, (_, i) => ({
      id: `id-${String(i).padStart(3, '0')}`, text: `Z${i}`,
      x: (i % 20) * 60, y: Math.floor(i / 20) * 60,
    }));
    expect(selectAerialLabels(many, viewport)).toHaveLength(64);
  });

  it('MCP normalizeShot fog/aerial efektif + validasi', async () => {
    const svc = new RoPlayMcpService({
      bundleFile: new URL(
        './fixtures/aerial-banten-bundle.json', import.meta.url).pathname,
      staticDir: '/tmp', outputDir: '/tmp',
    }) as unknown as {
      normalizeShot: (
        bundle: unknown, raw: unknown, hiRes: boolean,
      ) => Record<string, unknown>;
      close: () => Promise<void>;
    };
    try {
      const aerial = svc.normalizeShot(fixture, {
        camera: [0, 1100, 0], lookAt: [0, 0, 0], aerial: true,
      }, false);
      expect(aerial).toMatchObject({
        hud: false, prompts: false, avatar: false,
        billboards: true, fog: 'scale', aerial: true,
        labelOverlay: true,
      });
      const explicit = svc.normalizeShot(fixture, {
        camera: [0, 1100, 0], lookAt: [0, 0, 0],
        aerial: true, fog: 'off', labelOverlay: false, hud: true,
      }, false);
      expect(explicit).toMatchObject({
        hud: true, fog: 'off', aerial: true, labelOverlay: false,
      });
      const plain = svc.normalizeShot(fixture, {
        camera: [0, 20, 60], lookAt: [0, 10, 0],
      }, false);
      expect(plain).toMatchObject({
        fog: 'on', aerial: false, labelOverlay: false,
      });
      expect(() => svc.normalizeShot(fixture, {
        camera: [0, 20, 60], lookAt: [0, 10, 0], fog: 'auto',
      }, false)).toThrow(/fog/);
      expect(() => svc.normalizeShot(fixture, {
        camera: [0, 20, 60], lookAt: [0, 10, 0], aerial: 'yes',
      }, false)).toThrow(/aerial/);
    } finally {
      await svc.close();
    }
  });
});

describe('regresi review Sol slice9', () => {
  it('transparansi sekecil apa pun tidak meng-occlude', () => {
    const grid = new OcclusionGrid([
      collider('panel', [-8, 0, 4], [8, 20, 5],
        { transparency: 0.0005 }),
    ]);
    expect(grid.isOccluded([0, 7, 30], [0, 7, 0], 'pad')).toBe(false);
  });

  it('wedge: sinar di atas slope lolos, menembus solid kena', () => {
    const wedge = {
      center: vec3(0, 0, 0), size: vec3(8, 8, 8),
      rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    };
    // Di atas slope (y=3 di z=-3: permukaan slope y=-3): lolos
    // walau OBB wedge kena.
    expect(raycastWedge(
      vec3(-10, 3, -3), vec3(1, 0, 0), wedge, 30)).toBeNull();
    // Menembus badan wedge di z=3 (slope y=3, sinar y=0): kena.
    expect(raycastWedge(
      vec3(-10, 0, 3), vec3(1, 0, 0), wedge, 30)).toBeCloseTo(6, 6);
    const grid = new OcclusionGrid([
      collider('wedge', [-4, -4, -4], [4, 4, 4],
        { canCollide: false, wedge, oriented: wedge }),
    ]);
    expect(grid.isOccluded([-10, 3, -3], [10, 3, -3], 'sign'))
      .toBe(false);
    expect(grid.isOccluded([-10, 0, 3], [10, 0, 3], 'sign'))
      .toBe(true);
  });

  it('cache: flip CanQuery dan yaw +theta ke -theta terdeteksi', () => {
    const yaw = Math.PI / 6;
    const oriented = (sign: number) => ({
      center: vec3(0, 5, 0), size: vec3(20, 4, 0.6),
      rotation: [
        Math.cos(yaw), 0, sign * Math.sin(yaw), 0, 1, 0,
        -sign * Math.sin(yaw), 0, Math.cos(yaw),
      ],
    });
    // AABB sama persis untuk yaw +/-; OBB beda.
    const box = {
      min: { x: -9, y: 3, z: -5.3 }, max: { x: 9, y: 7, z: 5.3 },
    };
    const colliders: Collider[] = [{
      ...collider('board', [-9, 3, -5.3], [9, 7, 5.3],
        { canCollide: false }),
      box, oriented: oriented(1),
    }];
    const cache = new OcclusionGridCache();
    const cam: [number, number, number] = [0, 5, 30];
    const target: [number, number, number] = [0, 5, -10];
    expect(cache.get(colliders).isOccluded(cam, target, 'sign'))
      .toBe(true);
    // Flip CanQuery saja (box sama): bebas.
    colliders[0] = { ...colliders[0]!, canQuery: false };
    expect(cache.get(colliders).isOccluded(cam, target, 'sign'))
      .toBe(false);
    // Yaw dibalik (AABB sama): grid harus upsert, tetap memblokir
    // di jalur pusat dan signature tidak basi.
    colliders[0] = {
      ...colliders[0]!, canQuery: true, oriented: oriented(-1),
    };
    expect(cache.get(colliders).isOccluded(cam, target, 'sign'))
      .toBe(true);
  });

  it('fog scale: lookAt dekat kamera tidak mengecilkan jarak', () => {
    const d = captureCameraDistance(
      [0, 1500, 0], [0, 1400, 0], [0, 0, 0]);
    expect(d).toBe(1500);
    const range = captureFogRange(220, 950, 'scale', d);
    expect(range.far).toBeGreaterThan(1500);
    expect(captureCameraDistance([0, 10, 30], [0, 10, 0], [0, 0, 0]))
      .toBeCloseTo(Math.hypot(10, 30), 6);
  });

  it('ancestor: parent GUI bukan ancestor Adornee eksplisit tidak ter-exclude', async () => {
    const part = (
      id: string, name: string, pos: [number, number, number],
    ) => ({
      id, className: 'Part', name,
      parentId: 'game/workspace',
      properties: {
        CFrame: {
          $type: 'CFrame',
          value: { position: pos, rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
        },
        Size: { $type: 'Vector3', value: [8, 8, 1] },
        Anchored: true,
      },
    });
    const ctx = await PlaytestContexts.create({
      schemaVersion: 1,
      meta: {
        gameName: 'AncestorFixture',
        exportedAt: '2026-12-17T00:00:00Z', exporterVersion: 'fixture',
      },
      instances: [
        { id: 'game', className: 'DataModel', name: 'game', parentId: null },
        {
          id: 'game/workspace', className: 'Workspace',
          name: 'Workspace', parentId: 'game',
        },
        part('game/workspace/wall', 'Wall', [0, 5, 10]),
        part('game/workspace/signpart', 'SignPart', [0, 5, 0]),
        {
          id: 'game/workspace/wall/billboardgui',
          className: 'BillboardGui', name: 'BillboardGui',
          parentId: 'game/workspace/wall',
          properties: {
            Adornee: {
              $type: 'Ref', value: 'game/workspace/signpart',
            },
            Size: { $type: 'UDim2', value: [4, 0, 1, 0] },
          },
        },
        {
          id: 'game/workspace/wall/billboardgui/textlabel',
          className: 'TextLabel', name: 'TextLabel',
          parentId: 'game/workspace/wall/billboardgui',
          properties: {
            Text: 'DI BALIK DINDING',
            Size: { $type: 'UDim2', value: [1, 0, 1, 0] },
          },
        },
      ],
      scripts: [], assets: [],
    } as never);
    try {
      const snapshot = await ctx.client.guiSnapshot();
      expect(snapshot.world).toHaveLength(1);
      const node = snapshot.world[0]!;
      expect(node.adorneeId).toBe('game/workspace/signpart');
      expect(node.adorneeAncestorIds).toContain('game/workspace');
      expect(node.adorneeAncestorIds)
        .not.toContain('game/workspace/wall');
    } finally {
      ctx.destroy();
    }
  });
});

describe('Dot PR76 P2: CanQuery dirty + LTM occlusion', () => {
  const WALL_ID = 'game/workspace/wall';
  const CAM: [number, number, number] = [0, 7, 30];
  const ANCHOR: [number, number, number] = [0, 7, 0];

  function wallBundle(
    wallProps: Record<string, unknown> = {},
  ): PlaytestBundle {
    const part = (
      id: string, name: string,
      pos: [number, number, number],
      size: [number, number, number],
      extra: Record<string, unknown> = {},
    ) => ({
      id, className: 'Part', name, parentId: 'game/workspace',
      properties: {
        CFrame: {
          $type: 'CFrame',
          value: { position: pos, rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
        },
        Size: { $type: 'Vector3', value: size },
        Anchored: true, ...extra,
      },
    });
    return {
      schemaVersion: 1,
      meta: {
        gameName: 'DotPr76Fixture',
        exportedAt: '2026-12-17T00:00:00Z',
        exporterVersion: 'fixture',
      },
      instances: [
        { id: 'game', className: 'DataModel', name: 'game', parentId: null },
        {
          id: 'game/workspace', className: 'Workspace',
          name: 'Workspace', parentId: 'game',
        },
        part(WALL_ID, 'Wall', [0, 7, 5], [16, 20, 1], wallProps),
        part('game/workspace/sign', 'Sign', [0, 7, 0], [4, 4, 1],
          { CanCollide: false }),
      ],
      scripts: [], assets: [],
    } as unknown as PlaytestBundle;
  }

  async function makeBridge() {
    const bundle = wallBundle();
    const contexts = await PlaytestContexts.create(bundle);
    const controller = new CharacterController(bundle);
    const bridge = new WorldBridge(contexts, null, controller);
    await bridge.syncInitial();
    const cache = new OcclusionGridCache();
    const occluded = () =>
      cache.get(controller.colliders).isOccluded(
        CAM, ANCHOR, 'game/workspace/sign');
    const wall = () => controller.colliders.find(
      (c) => c.instanceId === WALL_ID)!;
    return { contexts, controller, bridge, occluded, wall };
  }

  it('Luau bridge: toggle CanQuery saja (tanpa CFrame) mengubah grid', async () => {
    const { contexts, bridge, occluded, wall } = await makeBridge();
    try {
      expect(wall().canQuery).toBe(true);
      expect(occluded()).toBe(true);
      const boxBefore = structuredClone(wall().box);

      // Server toggle CanQuery saja: sebelum fix key ini
      // terfilter DIRTY_KEYS, entry tidak pernah sampai bridge
      // dan grid basi selamanya.
      await contexts.server.run(
        'workspace.Wall.CanQuery = false', 'canquery-off');
      await bridge.flushDirty();
      expect(bridge.stats.lastFlushEntries).toBeGreaterThan(0);
      expect(wall().canQuery).toBe(false);
      expect(wall().box).toEqual(boxBefore);
      expect(occluded()).toBe(false);

      await contexts.server.run(
        'workspace.Wall.CanQuery = true', 'canquery-on');
      await bridge.flushDirty();
      expect(wall().canQuery).toBe(true);
      expect(occluded()).toBe(true);

      // Toggle lokal client juga eligibility visual lokal.
      await contexts.client.run(
        'workspace.Wall.CanQuery = false', 'canquery-client-off');
      await bridge.flushDirty();
      expect(occluded()).toBe(false);
      // Gerak server (CFrame saja, props CanQuery server=true
      // ikut terbawa) tidak boleh menghidupkan occlusion lokal.
      await contexts.server.run(
        'workspace.Wall.Position = Vector3.new(0, 7, 6)',
        'canquery-server-move');
      await bridge.flushDirty();
      expect(wall().box.min.z).toBeCloseTo(5.5);
      expect(wall().canQuery).toBe(false);
      expect(occluded()).toBe(false);
      await contexts.client.run(
        'workspace.Wall.CanQuery = true', 'canquery-client-on');
      await bridge.flushDirty();
      expect(occluded()).toBe(true);
    } finally {
      contexts.destroy();
    }
  });

  it('LTM: label normal bebas, collider fisik tidak berubah', async () => {
    const {
      contexts, controller, bridge, occluded, wall,
    } = await makeBridge();
    try {
      expect(occluded()).toBe(true);
      const countBefore = controller.colliders.length;
      const boxBefore = structuredClone(wall().box);

      // Fade lokal client (LocalTransparencyModifier): opacity
      // renderer <1 + depthWrite mati, jadi label normal
      // (non-AlwaysOnTop) di belakangnya tidak ter-occlude.
      await contexts.client.run(
        'workspace.Wall.LocalTransparencyModifier = 0.5',
        'ltm-client-half');
      await bridge.flushDirty();
      expect(occluded()).toBe(false);
      // Fisika collider persis sama: tetap ada, solid, box sama.
      expect(controller.colliders).toHaveLength(countBefore);
      expect(wall().canCollide).toBe(true);
      expect(wall().canTouch).toBe(true);
      expect(wall().canQuery).toBe(true);
      expect(wall().transparency).toBe(0);
      expect(wall().localTransparencyModifier).toBe(0.5);
      expect(wall().box).toEqual(boxBefore);

      await contexts.client.run(
        'workspace.Wall.LocalTransparencyModifier = 0',
        'ltm-client-off');
      await bridge.flushDirty();
      expect(occluded()).toBe(true);

      // Fade penuh lokal + gerak server CFrame saja: props LTM
      // server (0) yang ikut terbawa tidak boleh menimpa fade
      // lokal; box tetap mengikuti server.
      await contexts.client.run(
        'workspace.Wall.LocalTransparencyModifier = 1',
        'ltm-client-full');
      await bridge.flushDirty();
      expect(occluded()).toBe(false);
      await contexts.server.run(
        'workspace.Wall.Position = Vector3.new(0, 7, 6)',
        'ltm-server-move');
      await bridge.flushDirty();
      expect(wall().box.min.z).toBeCloseTo(5.5);
      expect(wall().localTransparencyModifier).toBe(1);
      expect(wall().canCollide).toBe(true);
      expect(occluded()).toBe(false);
      await contexts.client.run(
        'workspace.Wall.LocalTransparencyModifier = 0',
        'ltm-client-restore');
      await bridge.flushDirty();
      expect(occluded()).toBe(true);

      // LTM dari server juga sampai ke collider lewat dirty.
      await contexts.server.run(
        'workspace.Wall.LocalTransparencyModifier = 1',
        'ltm-server-on');
      await bridge.flushDirty();
      expect(wall().localTransparencyModifier).toBe(1);
      expect(occluded()).toBe(false);
      await contexts.server.run(
        'workspace.Wall.LocalTransparencyModifier = 0',
        'ltm-server-off');
      await bridge.flushDirty();
      expect(occluded()).toBe(true);
    } finally {
      contexts.destroy();
    }
  });

  it('client Destroy/Parent-out: grid+kamera+renderer bebas, fisika server tetap, reappearance sah reset', async () => {
    const bundle = wallBundle();
    const contexts = await PlaytestContexts.create(bundle);
    const controller = new CharacterController(bundle);
    const built = buildScene(bundle);
    const rendererEntries: string[] = [];
    const renderer = {
      applyWorldDirty: (entries: readonly { id: string }[]) => {
        rendererEntries.push(...entries.map((e) => e.id));
        return applyDirtyToScene(
          built.scene, built.objectsById, entries as never);
      },
    } as unknown as ProxyRenderer;
    const bridge = new WorldBridge(contexts, renderer, controller);
    const cache = new OcclusionGridCache();
    const occluded = () =>
      cache.get(controller.colliders).isOccluded(
        CAM, ANCHOR, 'game/workspace/sign');
    const wall = () => controller.colliders.find(
      (c) => c.instanceId === WALL_ID);
    const wallRendered = () => {
      const obj = built.objectsById.get(WALL_ID);
      return obj !== undefined && obj.visible;
    };
    // Step replikasi tiap flush seperti frame produksi:
    // tanpa itu remove+create server ter-coalesce jadi delta
    // dan replica client yang hancur tidak pernah terbuat ulang.
    const flush = async () => {
      await contexts.step(1 / 60);
      await bridge.flushDirty();
    };
    try {
      await bridge.syncInitial();
      expect(occluded()).toBe(true);
      expect(wallRendered()).toBe(true);
      expect(isCameraOccluder(wall()!)).toBe(true);

      // LocalScript menghancurkan salinan client dinding:
      // visual (renderer/grid/kamera) hilang, tapi collider
      // fisik otoritas server TIDAK dicabut — avatar tetap
      // terblokir dinding yang server masih punya.
      await contexts.client.run(
        'workspace.Wall:Destroy()', 'wall-client-destroy');
      await flush();
      expect(wallRendered()).toBe(false);
      expect(occluded()).toBe(false);
      expect(wall()).toBeDefined();
      expect(wall()!.canCollide).toBe(true);
      expect(wall()!.canQuery).toBe(true);
      expect(isCameraOccluder(wall()!)).toBe(false);
      controller.teleport(vec3(0, 7, 8));
      for (let i = 0; i < 12; i++) {
        controller.step({ forward: 1, right: 0, jump: false, yaw: 0 });
      }
      // Muka dinding z=5.5 + setengah badan avatar 1 = 6.5;
      // tanpa collider avatar sudah di z=4.8 (di dalam dinding).
      expect(controller.position.z).toBeGreaterThan(6.4);

      // Gerak server sesudah client destroy: box fisik ikut
      // server, tapi visual/grid tidak bangkit — entry server
      // tidak boleh membuat ulang proxy renderer yang client
      // hancurkan, dan reparent di dalam Workspace juga bukan
      // reappearance (replikasi delta ke replica hilang diabaikan).
      rendererEntries.length = 0;
      await contexts.server.run(
        'workspace.Wall.Position = Vector3.new(0, 7, 6)',
        'wall-server-move-after-client-destroy');
      await flush();
      expect(wall()!.box.min.z).toBeCloseTo(5.5);
      expect(wall()!.canCollide).toBe(true);
      expect(occluded()).toBe(false);
      expect(wallRendered()).toBe(false);
      expect(rendererEntries).not.toContain(WALL_ID);
      await contexts.server.run(
        'workspace.Wall.Parent = workspace.Sign',
        'wall-server-reparent-inside');
      await flush();
      expect(occluded()).toBe(false);
      expect(wallRendered()).toBe(false);
      await contexts.server.run(
        'workspace.Sign.Wall.Parent = workspace',
        'wall-server-reparent-back');
      await flush();
      expect(occluded()).toBe(false);
      expect(wallRendered()).toBe(false);
      // Remove+create server ter-coalesce dalam satu flush
      // juga bukan reappearance: drain replikasi hanya
      // mengirim delta ke replica client yang sudah hancur
      // (diabaikan), jadi status visual tetap hilang.
      await contexts.server.run(
        '__wall = workspace.Wall\n' +
        '__wall.Parent = nil\n__wall.Parent = workspace',
        'wall-server-remove-create-coalesced');
      await flush();
      expect(wall()).toBeDefined();
      expect(occluded()).toBe(false);
      expect(wallRendered()).toBe(false);

      // Reappearance sah: server remove (keluar Workspace)
      // lalu create lagi (masuk Workspace) di flush terpisah
      // me-reset status visual client — grid/renderer/kamera
      // dan override label hidup lagi, collider fisik kembali.
      await contexts.server.run(
        '__wall = workspace.Wall\n__wall.Parent = nil',
        'wall-server-remove');
      await flush();
      expect(wall()).toBeUndefined();
      expect(occluded()).toBe(false);
      expect(wallRendered()).toBe(false);
      await contexts.server.run(
        '__wall.Parent = workspace', 'wall-server-recreate');
      await flush();
      expect(wall()).toBeDefined();
      expect(wall()!.box.min.z).toBeCloseTo(5.5);
      expect(wall()!.canCollide).toBe(true);
      expect(occluded()).toBe(true);
      expect(wallRendered()).toBe(true);
      expect(isCameraOccluder(wall()!)).toBe(true);
      expect(bridge.guiWorldOverrides.get(WALL_ID)?.destroyed)
        .toBe(false);
      expect(bridge.guiWorldOverrides.get(WALL_ID)?.inWorkspace)
        .toBe(true);

      // Parent-out lokal client (bukan Destroy): visual/grid
      // bebas + renderer sembunyi, fisika server tetap;
      // Parent kembali ke Workspace = reappearance sah client.
      await contexts.client.run(
        '__wallClient = workspace.Wall\n__wallClient.Parent = nil',
        'wall-client-parent-out');
      await flush();
      expect(occluded()).toBe(false);
      expect(wallRendered()).toBe(false);
      expect(wall()).toBeDefined();
      expect(wall()!.canCollide).toBe(true);
      expect(isCameraOccluder(wall()!)).toBe(false);
      // Gerak server saat client parent-out juga tidak
      // menghidupkan visual; box fisik tetap mengikuti server.
      await contexts.server.run(
        'workspace.Wall.Position = Vector3.new(0, 7, 5)',
        'wall-server-move-client-out');
      await flush();
      expect(wall()!.box.min.z).toBeCloseTo(4.5);
      expect(occluded()).toBe(false);
      expect(wallRendered()).toBe(false);
      await contexts.client.run(
        '__wallClient.Parent = workspace',
        'wall-client-parent-back');
      await flush();
      expect(occluded()).toBe(true);
      expect(wallRendered()).toBe(true);
      expect(isCameraOccluder(wall()!)).toBe(true);
    } finally {
      contexts.destroy();
      disposeScene(built.scene);
    }
  });

  it('parent-out lokal lalu server Destroy: teardown diteruskan, proxy+slot+collider bersih, visual lama tidak bangkit', async () => {
    const bundle = wallBundle();
    const contexts = await PlaytestContexts.create(bundle);
    const controller = new CharacterController(bundle);
    const built = buildScene(bundle);
    // Batch pertama tiap flush = entry server, kedua = client:
    // echo replikasi ke replica parent-out tetap sampai renderer
    // sebagai entry client, jadi filter server harus dibaca dari
    // batch-nya sendiri.
    const rendererBatches: string[][] = [];
    const renderer = {
      applyWorldDirty: (entries: readonly { id: string }[]) => {
        rendererBatches.push(entries.map((e) => e.id));
        return applyDirtyToScene(
          built.scene, built.objectsById, entries as never);
      },
    } as unknown as ProxyRenderer;
    const bridge = new WorldBridge(contexts, renderer, controller);
    const cache = new OcclusionGridCache();
    const occluded = () =>
      cache.get(controller.colliders).isOccluded(
        CAM, ANCHOR, 'game/workspace/sign');
    const wall = () => controller.colliders.find(
      (c) => c.instanceId === WALL_ID);
    const flush = async () => {
      rendererBatches.length = 0;
      await contexts.step(1 / 60);
      await bridge.flushDirty();
    };
    try {
      await bridge.syncInitial();
      expect(occluded()).toBe(true);
      const handle = built.objectsById.get(WALL_ID)!;
      const ref = handle.userData.instancedRef as {
        mesh: { getMatrixAt: (i: number, m: never) => void };
        index: number;
      } | undefined;
      // Dinding opaque ter-batch: teardown harus memutus slot
      // instanced-nya, bukan hanya menyembunyikan handle.
      expect(ref).toBeDefined();
      const slotDiagonal = () => {
        const m = handle.matrix.clone();
        ref!.mesh.getMatrixAt(ref!.index, m as never);
        return [m.elements[0], m.elements[5], m.elements[10]];
      };
      expect(slotDiagonal()).not.toEqual([0, 0, 0]);

      // Parent-out lokal client: visual/slot/grid hilang,
      // collider fisik server tetap solid (loop2).
      await contexts.client.run(
        '__wallClient = workspace.Wall\n__wallClient.Parent = nil',
        'wall-client-parent-out-before-server-destroy');
      await flush();
      expect(handle.visible).toBe(false);
      expect(slotDiagonal()).toEqual([0, 0, 0]);
      expect(occluded()).toBe(false);
      expect(wall()).toBeDefined();
      expect(wall()!.canCollide).toBe(true);

      // Update server in-Workspace (gerak) adalah resurrection
      // update: tetap terfilter dari renderer, box fisik ikut.
      await contexts.server.run(
        'workspace.Wall.Position = Vector3.new(0, 7, 6)',
        'wall-server-move-before-destroy');
      await flush();
      expect(rendererBatches[0]).not.toContain(WALL_ID);
      expect(wall()!.box.min.z).toBeCloseTo(5.5);
      expect(built.objectsById.get(WALL_ID)).toBe(handle);
      expect(handle.visible).toBe(false);

      // Destroy otoritatif server saat visual client hidden
      // (loop3 P2): teardown WAJIB diteruskan ke renderer —
      // proxy dibongkar + slot diputus — dan generasi hidden
      // dibersihkan. Sebelum fix entry ini ikut terfilter
      // bersama resurrection update, jadi proxy/slot lama
      // tertinggal selamanya di objectsById.
      await contexts.server.run(
        'workspace.Wall:Destroy()', 'wall-server-destroy-hidden');
      await flush();
      expect(rendererBatches[0]).toContain(WALL_ID);
      expect(built.objectsById.get(WALL_ID)).toBeUndefined();
      expect(handle.userData.instancedRef).toBeUndefined();
      expect(slotDiagonal()).toEqual([0, 0, 0]);
      expect(wall()).toBeUndefined();
      expect(occluded()).toBe(false);
      expect(bridge.guiWorldOverrides.get(WALL_ID)?.destroyed)
        .toBe(true);

      // Visual lama tidak bangkit: client mencoba mem-Parent
      // kembali replica lamanya (pcall: replica bisa sudah
      // terkunci/hancur oleh replikasi Destroy).
      await contexts.client.run(
        'pcall(function() __wallClient.Parent = workspace end)',
        'wall-client-parent-back-after-server-destroy');
      await flush();
      expect(built.objectsById.get(WALL_ID)).toBeUndefined();
      expect(wall()).toBeUndefined();
      expect(occluded()).toBe(false);

      // Generasi bersih: part baru server bernama sama tidak
      // tertekan status hidden/destroyed generasi lama —
      // proxy segar (bukan handle lama), collider + grid hidup.
      await contexts.server.run(
        'local w = Instance.new("Part")\n' +
        'w.Name = "Wall"\nw.Anchored = true\n' +
        'w.Size = Vector3.new(16, 20, 1)\n' +
        'w.Position = Vector3.new(0, 7, 5)\n' +
        'w.Parent = workspace',
        'wall-server-create-new-generation');
      await flush();
      const fresh = controller.colliders.find(
        (c) => c.name === 'Wall');
      expect(fresh).toBeDefined();
      expect(fresh!.canCollide).toBe(true);
      expect(fresh!.clientVisualHidden).toBe(false);
      expect(occluded()).toBe(true);
      const freshHandle = built.objectsById.get(fresh!.instanceId);
      expect(freshHandle).toBeDefined();
      expect(freshHandle).not.toBe(handle);
      expect(freshHandle!.visible).toBe(true);
    } finally {
      contexts.destroy();
      disposeScene(built.scene);
    }
  });

  it('effectiveTransparency + bundle LTM + cache flip + kamera', () => {
    expect(effectiveTransparency(
      { transparency: 0, localTransparencyModifier: 0 })).toBe(0);
    expect(effectiveTransparency(
      { transparency: 0.5, localTransparencyModifier: 0.5 }))
      .toBeCloseTo(0.75);
    expect(effectiveTransparency(
      { transparency: 0, localTransparencyModifier: 2 })).toBe(1);
    expect(effectiveTransparency(
      { transparency: -1, localTransparencyModifier: Number.NaN }))
      .toBe(0);

    // LTM authored di bundle terbaca collider sejak load.
    const { colliders } = collidersFromBundle(
      wallBundle({ LocalTransparencyModifier: 1 }));
    const authored = colliders.find((c) => c.instanceId === WALL_ID)!;
    expect(authored.localTransparencyModifier).toBe(1);
    expect(authored.canCollide).toBe(true);
    expect(new OcclusionGrid(colliders).isOccluded(
      CAM, ANCHOR, 'game/workspace/sign')).toBe(false);

    // Cache grid: flip LTM sekecil apa pun tanpa box berubah
    // terdeteksi signature transparansi efektif.
    const live: Collider[] = [
      collider('panel', [-8, 0, 4], [8, 20, 5]),
    ];
    const cache = new OcclusionGridCache();
    expect(cache.get(live).isOccluded(CAM, ANCHOR, 'sign'))
      .toBe(true);
    live[0] = { ...live[0]!, localTransparencyModifier: 0.0005 };
    expect(cache.get(live).isOccluded(CAM, ANCHOR, 'sign'))
      .toBe(false);
    live[0] = { ...live[0]!, localTransparencyModifier: 0 };
    expect(cache.get(live).isOccluded(CAM, ANCHOR, 'sign'))
      .toBe(true);

    // Kamera: atap CanCollide=false yang di-fade lokal penuh
    // tidak menarik kamera; tanpa fade tetap occluder.
    const roof = collider('roof', [-8, 10, -8], [8, 11.2, 8],
      { canCollide: false });
    expect(isCameraOccluder(roof)).toBe(true);
    expect(isCameraOccluder(
      { ...roof, localTransparencyModifier: 0.95 })).toBe(false);
    // Dinding solid yang di-fade tetap occluder kamera
    // (CanCollide + CanQuery), fisika/query tidak berubah.
    expect(isCameraOccluder({
      ...collider('wall', [-8, 0, 4], [8, 20, 5]),
      localTransparencyModifier: 1,
    })).toBe(true);
  });
});
