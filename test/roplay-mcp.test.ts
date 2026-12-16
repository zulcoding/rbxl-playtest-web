const NodeBuffer = (globalThis as unknown as {
  Buffer: {
    from(data: string, encoding: string): Uint8Array & {
      readUInt32BE(offset: number): number; subarray(a: number, b?: number): Uint8Array;
    };
    alloc(size: number): Uint8Array;
  };
}).Buffer;
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CapturePool, CdpClient, createHttpServer, imageMetadata,
  IMAGE_CONTRACT_VERSION, makePingImage, parseImageHeader,
  redactLogText,
  RoPlayMcpService, TOOL_DEFINITIONS, validateImageMetadata,
} from '../tools/mcp/roplayMcp.mjs';

// WebP lossless asli (solid color) dimensi persis capture/sheet:
// stub capture tidak boleh lagi mengembalikan PNG berlabel WebP.
const WEBP_800x450 = NodeBuffer.from(
  'UklGRjIAAABXRUJQVlA4TCUAAAAvH0NwAAdQrXoUtP8BAEX6/58i+p/63//+97///e9///vf/9ADAA==',
  'base64');
const WEBP_1280x720 = NodeBuffer.from(
  'UklGRk4AAABXRUJQVlA4TEEAAAAv/8SzAAdQrXoUtP8BBW3bMOUPvzuO6H+G//znP//5z3/+85///Oc///nPf/7zn//85z//+c9//vOf//znP/+rAQA=',
  'base64');
const WEBP_1200x247 = NodeBuffer.from(
  'UklGRjAAAABXRUJQVlA4TCQAAAAvr4Q9AAdQrXoUtP8BIUHi//NGIvqf8Z///Oc///nPf/7z/wA=',
  'base64');
const WEBP_VP8_64x32 = NodeBuffer.from(
  'UklGRk4AAABXRUJQVlA4IEIAAADQAwCdASpAACAAPm02l0ikIyIhJAgAgA2JZwDRroB+AAAyZQomWAAA+47//NgVzXPv9//00jxpHjSPlVFy4aQoAAA=',
  'base64');
const WEBP_VP8X_64x32 = NodeBuffer.from(
  'UklGRm4AAABXRUJQVlA4WAoAAAAQAAAAPwAAHwAAQUxQSAoAAAABB1DAiAhERP8DVlA4ID4AAAAQAwCdASpAACAAPm02l0ikIyIhJAgAgA2JZwAAH2BD/9AA/vRRH//7B3//oO//9B3+1X/1VT1+CfX8PAAAAA==',
  'base64');
const JPEG_64x32 = NodeBuffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABsSFBcUERsXFhceHBsgKEIrKCUlKFE6PTBCYFVlZF9VXVtqeJmBanGQc1tdhbWGkJ6jq62rZ4C8ybqmx5moq6T/2wBDARweHigjKE4rK06kbl1upKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKT/wAARCAAgAEADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAQF/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AjATtcAAAAAAAAAAAAAB//9k=',
  'base64');

const services: RoPlayMcpService[] = [];
const roots: string[] = [];

function bundle() {
  return {
    schemaVersion: 1,
    meta: {
      gameName: 'TMII-Test', exportedAt: '2026-12-14T00:00:00Z',
      exporterVersion: 'test',
    },
    instances: [
      {
        id: 'game', name: 'game', className: 'DataModel',
        parentId: null,
      },
      {
        id: 'game/workspace', name: 'Workspace',
        className: 'Workspace', parentId: 'game',
      },
      {
        id: 'game/workspace/spawn', name: 'SpawnLocation',
        className: 'SpawnLocation', parentId: 'game/workspace',
        properties: {
          CFrame: {
            $type: 'CFrame',
            value: { position: [0, 1, 100], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
          },
          Size: { $type: 'Vector3', value: [12, 1, 12] },
        },
      },
      {
        id: 'game/workspace/bali', name: 'AnjunganBali',
        className: 'Folder', parentId: 'game/workspace',
      },
      {
        id: 'game/workspace/bali/roof', name: 'AtapBali',
        className: 'Part', parentId: 'game/workspace/bali',
        properties: {
          CFrame: {
            $type: 'CFrame',
            value: { position: [50, 10, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
          },
          Size: { $type: 'Vector3', value: [20, 4, 16] },
        },
      },
      {
        id: 'game/workspace/bali/pad', name: 'PadBali',
        className: 'Part', parentId: 'game/workspace/bali',
        properties: {
          CFrame: {
            $type: 'CFrame',
            value: { position: [50, 1, 20], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
          },
          Size: { $type: 'Vector3', value: [10, 1, 10] },
        },
      },
      {
        id: 'game/workspace/bali/pad/prompt', name: 'PromptBali',
        className: 'ProximityPrompt',
        parentId: 'game/workspace/bali/pad',
        properties: { ObjectText: 'Bali', ActionText: 'Susun Bunga' },
      },
    ],
    scripts: [{
      instanceId: 'game/workspace/bali/pad/prompt',
      runContext: 'server', source: 'print("halo")',
    }],
    assets: [{ assetId: 'rbxassetid://1', placeholder: true }],
    warnings: [{ code: 'x', instanceId: null, detail: 'contoh' }],
  };
}

function service(options: Record<string, unknown> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'roplay-mcp-test-'));
  roots.push(root);
  const file = join(root, 'tmii.json');
  writeFileSync(file, JSON.stringify(bundle()));
  const svc = new RoPlayMcpService({
    bundleFile: file,
    staticDir: join(root, 'dist'),
    outputDir: join(root, 'captures'),
    pingCode: 'K7QX2M',
    pingColorIndex: 1,
    ...options,
  });
  services.push(svc);
  return svc;
}

afterEach(async () => {
  while (services.length) await services.pop()!.close();
  while (roots.length) {
    rmSync(roots.pop()!, { recursive: true, force: true });
  }
});

describe('RoPlay MCP read-only MVP (ADR-0032)', () => {
  it('tool list read-only, Phase 2 edit/export tidak diekspos', () => {
    const names = TOOL_DEFINITIONS.map((t) => t.name);
    expect(names).toEqual([
      'health', 'ping_image', 'list_places', 'get_context',
      'scene_tree', 'diagnostics', 'capture', 'capture_batch',
    ]);
    for (const tool of TOOL_DEFINITIONS) {
      const annotations = tool.annotations as Record<string, unknown>;
      expect(annotations.readOnlyHint).toBe(true);
      expect(annotations.destructiveHint).toBe(false);
    }
    expect(names).not.toContain('edit_sandbox');
    expect(names).not.toContain('export_place');
  });

  it('initialize + tools/list + ping JSON-RPC', async () => {
    const svc = service();
    const init = await svc.handleMessage({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {} },
    }) as { result: Record<string, unknown> };
    expect(init.result.protocolVersion).toBe('2025-06-18');
    const list = await svc.handleMessage({
      jsonrpc: '2.0', id: 2, method: 'tools/list', params: {},
    }) as { result: { tools: unknown[] } };
    expect(list.result.tools).toHaveLength(8);
    expect(await svc.handleMessage({
      jsonrpc: '2.0', method: 'notifications/initialized',
    })).toBeNull();
  });

  it('Spike 0 ping_image PNG 128x128 tanpa jawaban di teks', async () => {
    const direct = makePingImage({ code: 'K7QX2M', colorIndex: 1 });
    expect([...direct.png.subarray(0, 8)]).toEqual(
      [137, 80, 78, 71, 13, 10, 26, 10]);
    expect(direct.png.readUInt32BE(16)).toBe(128);
    expect(direct.png.readUInt32BE(20)).toBe(128);

    const svc = service();
    const result = await svc.callTool('ping_image', {});
    const image = result.content.find((c) => c.type === 'image')!;
    expect(image.mimeType).toBe('image/png');
    expect(atob(String(image.data)).length).toBeGreaterThan(200);
    const visible = JSON.stringify({
      content: result.content.filter((c) => c.type === 'text'),
      structured: result.structuredContent,
    });
    expect(visible).not.toContain('K7QX2M');
    expect(visible).not.toContain('biru');
  });

  it('image contract v1: ping live-client sha/dimensi cocok, tamper ditolak', async () => {
    const svc = service({ buildSha: '47cbc85' });
    const reply = await svc.handleMessage({
      jsonrpc: '2.0', id: 9, method: 'tools/call',
      params: { name: 'ping_image', arguments: {} },
    }) as { result: {
      content: Array<Record<string, unknown>>;
      structuredContent: { image: Record<string, unknown> };
    } };
    const image = reply.result.content.find((c) => c.type === 'image')!;
    const bytes = NodeBuffer.from(String(image.data), 'base64');
    const meta = reply.result.structuredContent.image;
    expect(meta).toMatchObject({
      schemaVersion: IMAGE_CONTRACT_VERSION, mimeType: 'image/png',
      width: 128, height: 128, byteSize: bytes.length,
      place: null, mode: 'ping', camera: null, viewport: null,
      renderMs: null, scriptErrorCount: null, buildSha: '47cbc85',
    });
    expect(bytes.readUInt32BE(16)).toBe(meta.width);
    expect(validateImageMetadata(meta, bytes).sha256).toBe(meta.sha256);
    // Negative: truncate, sha karangan, mime/dimensi/schema salah.
    expect(() => validateImageMetadata(meta, bytes.subarray(0, -1)))
      .toThrow('byteSize');
    expect(() => validateImageMetadata(
      { ...meta, sha256: '0'.repeat(64) }, bytes)).toThrow('sha256');
    expect(() => validateImageMetadata(
      { ...meta, mimeType: 'image/gif' }, bytes)).toThrow('mimeType');
    expect(() => validateImageMetadata(
      { ...meta, width: 0 }, bytes)).toThrow('dimensi tidak cocok');
    expect(() => validateImageMetadata(
      { ...meta, schemaVersion: 99 }, bytes)).toThrow('schemaVersion');
    expect(() => imageMetadata({
      bytes: NodeBuffer.alloc(0), width: 1, height: 1,
    })).toThrow('bytes');
    expect(() => imageMetadata({
      bytes, mimeType: 'image/png', width: 128, height: 128,
      buildSha: 'bad sha!',
    })).toThrow('buildSha');
    const health = await svc.callTool('health', {});
    expect(health.structuredContent.imageContract).toMatchObject({
      schemaVersion: 1,
    });
    expect(health.structuredContent.buildSha).toBe('47cbc85');
  });

  it('image header aktual: PNG/WebP/JPEG mismatch fail loud', () => {
    const png = makePingImage().png;
    expect(parseImageHeader(png)).toEqual(
      { mimeType: 'image/png', width: 128, height: 128 });
    expect(parseImageHeader(WEBP_800x450)).toEqual(
      { mimeType: 'image/webp', width: 800, height: 450 });
    expect(parseImageHeader(WEBP_VP8_64x32)).toEqual(
      { mimeType: 'image/webp', width: 64, height: 32 });
    expect(parseImageHeader(WEBP_VP8X_64x32)).toEqual(
      { mimeType: 'image/webp', width: 64, height: 32 });
    expect(parseImageHeader(JPEG_64x32)).toEqual(
      { mimeType: 'image/jpeg', width: 64, height: 32 });
    // Mime deklarasi != format aktual (dua arah + jpeg).
    expect(() => imageMetadata({
      bytes: png, mimeType: 'image/webp', width: 128, height: 128,
    })).toThrow('mimeType tidak cocok');
    expect(() => imageMetadata({
      bytes: WEBP_800x450, mimeType: 'image/png',
      width: 800, height: 450,
    })).toThrow('mimeType tidak cocok');
    expect(() => imageMetadata({
      bytes: JPEG_64x32, mimeType: 'image/webp', width: 64, height: 32,
    })).toThrow('mimeType tidak cocok');
    // Dimensi deklarasi != header aktual.
    expect(() => imageMetadata({
      bytes: WEBP_800x450, width: 801, height: 450,
    })).toThrow('dimensi tidak cocok');
    expect(() => imageMetadata({
      bytes: png, mimeType: 'image/png', width: 128, height: 64,
    })).toThrow('dimensi tidak cocok');
    const meta = imageMetadata({
      bytes: WEBP_800x450, width: 800, height: 450,
    });
    expect(() => validateImageMetadata(
      { ...meta, width: 1024 }, WEBP_800x450))
      .toThrow('dimensi tidak cocok');
    expect(() => validateImageMetadata(
      { ...meta, mimeType: 'image/png' }, WEBP_800x450))
      .toThrow('mimeType tidak cocok');
    // Header rusak/terpotong/format asing.
    const badCrc = new Uint8Array(png);
    badCrc[20] = (badCrc[20] ?? 0) ^ 0xff;
    expect(() => parseImageHeader(badCrc)).toThrow('CRC IHDR');
    expect(() => parseImageHeader(png.subarray(0, 20)))
      .toThrow('terpotong');
    const badVp8 = new Uint8Array(WEBP_VP8_64x32);
    badVp8[23] = 0;
    expect(() => parseImageHeader(badVp8)).toThrow('key frame VP8');
    const badRiff = new Uint8Array(WEBP_800x450);
    badRiff[4] = 0xff;
    badRiff[5] = 0xff;
    expect(() => parseImageHeader(badRiff)).toThrow('ukuran RIFF');
    expect(() => parseImageHeader(JPEG_64x32.subarray(0, 10)))
      .toThrow('JPEG');
    expect(() => parseImageHeader(
      new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0])))
      .toThrow('tidak dikenali');
  });

  it('capture/batch image metadata provenance + isolasi mode deterministik', async () => {
    const svc = service({ buildSha: '47cbc85' });
    const bytes = WEBP_800x450;
    Object.assign(svc.pool, {
      async capture() {
        return {
          bytes, coldBootMs: 3, captureMs: 7, overlap: {},
          errors: { scriptErrors: [{ instanceId: 'x' }] },
        };
      },
      async contactSheet() { return WEBP_1200x247; },
    });
    const place = 'TMII-Test';
    const targetPath = 'AnjunganBali';
    const shots = [
      { targetPath, mode: 'clean-geometry' },
      { targetPath, mode: 'clean-labels', billboards: 'target' },
      { targetPath, mode: 'gameplay-hud' },
    ];
    const forward = await svc.callTool('capture_batch', { place, shots });
    const reversed = await svc.callTool('capture_batch', {
      place, shots: [...shots].reverse(),
    });
    const strip = (rows: Array<Record<string, unknown>>) => rows.map((r) => {
      const image = r.image as Record<string, unknown>;
      return {
        mode: r.mode, hud: r.hud, prompts: r.prompts,
        avatar: r.avatar, billboards: r.billboards,
        imageMode: image.mode, sha256: image.sha256,
        scriptErrorCount: image.scriptErrorCount,
        camera: image.camera, viewport: image.viewport,
      };
    });
    // Urutan shot dibalik: hasil per-mode identik (tidak ada leak
    // state antar-mode/shot), index mengikuti urutan input.
    expect(strip(reversed.structuredContent.index as never).reverse())
      .toEqual(strip(forward.structuredContent.index as never));
    expect(forward.structuredContent.image).toMatchObject({
      schemaVersion: 1, mimeType: 'image/webp', width: 1200,
      height: 247, mode: 'contact-sheet', place,
      scriptErrorCount: 3, buildSha: '47cbc85',
    });
    const single = await svc.callTool('capture', {
      place, targetPath, mode: 'clean-labels', billboards: 'target',
    });
    expect(single.structuredContent.image).toMatchObject({
      width: 800, height: 450, mode: 'clean-labels', place,
      viewport: { width: 800, height: 450 }, renderMs: 7,
      scriptErrorCount: 1,
    });
    const content = single.content.find((c) => c.type === 'image')!;
    expect(validateImageMetadata(
      single.structuredContent.image,
      NodeBuffer.from(String(content.data), 'base64'),
    ).byteSize).toBe(bytes.length);
    // Default sesudah mode bersih kembali gameplay (no leak).
    const after = await svc.callTool('capture', { place, targetPath });
    expect(after.structuredContent.shot).toMatchObject({
      hud: true, avatar: true, billboards: true,
    });
    expect(after.structuredContent.image).toMatchObject({
      mode: 'gameplay-hud',
    });
  });

  it('get_context/list/scene/diagnostics bounded + preset POI', async () => {
    const svc = service();
    const places = await svc.callTool('list_places', {});
    const listed = (places.structuredContent.places as Array<
      Record<string, unknown>>)[0]!;
    expect(listed.place).toBe('TMII-Test');
    expect(listed.instanceCount).toBe(7);
    expect(listed.bundleHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(listed.cameraPresets)).toContain('Bali');

    const context = await svc.callTool('get_context', {});
    expect(JSON.stringify(context.structuredContent))
      .toContain('Bukan scheduled task');
    expect(JSON.stringify(context.structuredContent))
      .toContain('Phase 2 HOLD');

    const tree = await svc.callTool('scene_tree', {
      place: 'TMII-Test', path: 'game/workspace/bali', limit: 2,
    });
    expect(tree.structuredContent.total).toBe(4);
    expect(tree.structuredContent.nextOffset).toBe(2);
    await expect(svc.callTool('scene_tree', {
      place: 'TMII-Test', limit: 101,
    })).rejects.toThrow('1..100');
    await expect(svc.callTool('scene_tree', {
      place: '../secret',
    })).rejects.toThrow('place tidak valid');

    const diag = await svc.callTool('diagnostics', {
      place: 'TMII-Test',
    });
    expect(diag.structuredContent.semanticErrors).toEqual([]);
    expect(JSON.stringify(diag.structuredContent))
      .not.toContain('print("halo")');
  });

  it('targetPath auto-framing deterministik', async () => {
    const svc = service() as unknown as {
      normalizeShot: (
        bundle: unknown, raw: unknown, hiRes: boolean,
      ) => Record<string, unknown>;
    };
    const shot = svc.normalizeShot(bundle(), {
      targetPath: 'game/workspace/bali',
      azimuthDeg: 0, elevationDeg: 30, margin: 2,
    }, false);
    expect(shot.width).toBe(800);
    expect(shot.height).toBe(450);
    expect(shot.quality).toBe(80);
    expect(shot.lookAt).toEqual([50, 6.25, 8.5]);
    expect((shot.camera as number[])[2]).toBeGreaterThan(8.5);
  });

  it('GUI target: kamera eksplisit tanpa bounds, satu sisi dari Adornee, nama ambigu', () => {
    const svc = service() as unknown as {
      normalizeShot: (
        bundle: unknown, raw: unknown, hiRes: boolean,
      ) => Record<string, unknown>;
    };
    const b = bundle() as { instances: Array<Record<string, unknown>> };
    b.instances.push(
      {
        id: 'game/workspace/bali/sign', name: 'SignGui',
        className: 'BillboardGui', parentId: 'game/workspace/bali',
        properties: {
          Adornee: { $type: 'Ref', value: 'game/workspace/bali/roof' },
        },
      },
      {
        id: 'game/startergui', name: 'StarterGui',
        className: 'StarterGui', parentId: 'game',
      },
      {
        id: 'game/startergui/hud', name: 'HudGui',
        className: 'ScreenGui', parentId: 'game/startergui',
      },
      {
        id: 'game/workspace/dup1', name: 'Dup',
        className: 'Folder', parentId: 'game/workspace',
      },
      {
        id: 'game/workspace/dup2', name: 'Dup',
        className: 'Folder', parentId: 'game/workspace',
      },
    );
    // ScreenGui + camera+lookAt eksplisit + billboards target:
    // identity saja, bounds null, kamera tidak digeser framing.
    const explicit = svc.normalizeShot(b, {
      camera: [1, 2, 30], lookAt: [1, 2, 0],
      targetPath: 'HudGui', billboards: 'target',
    }, false);
    expect(explicit.camera).toEqual([1, 2, 30]);
    expect(explicit.lookAt).toEqual([1, 2, 0]);
    expect(explicit.target).toMatchObject({
      id: 'game/startergui/hud', bounds: null,
    });
    // Camera saja: lookAt = pusat bounds Adornee (roof 50,10,0).
    const camOnly = svc.normalizeShot(b, {
      camera: [50, 20, 60], targetPath: 'SignGui', billboards: 'target',
    }, false);
    expect(camOnly.camera).toEqual([50, 20, 60]);
    expect(camOnly.lookAt).toEqual([50, 10, 0]);
    // lookAt saja: camera dibingkai dari bounds Adornee.
    const lookOnly = svc.normalizeShot(b, {
      lookAt: [50, 10, 0], targetPath: 'SignGui', billboards: 'target',
    }, false);
    expect(lookOnly.lookAt).toEqual([50, 10, 0]);
    expect((lookOnly.camera as number[])[2]).toBeGreaterThan(0);
    // Nama duplikat ambigu; ID persis tetap bisa.
    expect(() => svc.normalizeShot(b, { targetPath: 'Dup' }, false))
      .toThrow(/ambigu/);
    expect(svc.normalizeShot(b, {
      camera: [0, 5, 30], lookAt: [0, 5, 0],
      targetPath: 'game/workspace/dup2', billboards: 'target',
    }, false).target).toMatchObject({ id: 'game/workspace/dup2' });
  });

  it('capture tunggal: place/hiRes bukan field shot normalizeShot', async () => {
    const svc = service();
    const seen: Array<Record<string, unknown>> = [];
    (svc as unknown as { pool: unknown }).pool = {
      close: async () => {},
      capture: async (
        place: string, _record: unknown, shot: Record<string, unknown>,
      ) => {
        seen.push({ place, ...shot });
        return {
          bytes: WEBP_1280x720,
          coldBootMs: 1, captureMs: 2,
          overlap: {}, errors: [],
        };
      },
    };
    const result = await svc.callTool('capture', {
      place: 'TMII-Test', hiRes: true, name: 'bali',
      targetPath: 'game/workspace/bali',
    });
    expect(result.isError).toBe(false);
    expect(seen[0]?.place).toBe('TMII-Test');
    expect(seen[0]?.width).toBe(1280);
    expect(seen[0]?.height).toBe(720);
    expect(result.structuredContent.place).toBe('TMII-Test');
  });

  it('capture dan batch meneruskan preset/override dan reset default', async () => {
    const svc = service();
    const shots: Array<Record<string, unknown>> = [];
    Object.assign(svc.pool, {
      async capture(_place: string, _record: unknown, shot: Record<string, unknown>) {
        shots.push(shot);
        return {
          bytes: shot.width === 1280 ? WEBP_1280x720 : WEBP_800x450,
          overlap: {}, errors: {},
        };
      },
      async contactSheet() { return WEBP_1200x247; },
    });
    const place = 'TMII-Test';
    const targetPath = 'AnjunganBali';
    const single = await svc.callTool('capture', {
      place, hiRes: true, targetPath, mode: 'clean-geometry', avatar: true,
    });
    expect(single.structuredContent.shot).toMatchObject({
      width: 1280, hud: false, prompts: false, avatar: true, billboards: false,
    });
    const batch = await svc.callTool('capture_batch', {
      place, mode: 'clean-labels', hud: true, shots: [
        { targetPath, billboards: 'target' },
        { targetPath, mode: 'gameplay-hud', hud: false, billboards: 'off' },
        { targetPath, prompts: true, billboards: false },
      ],
    });
    expect(batch.structuredContent.index).toMatchObject([
      { mode: 'clean-labels', hud: true, prompts: false, avatar: false,
        billboards: 'target', target: { id: 'game/workspace/bali' } },
      { mode: 'gameplay-hud', hud: false, prompts: true, avatar: true, billboards: false },
      { mode: 'clean-labels', hud: true, prompts: true, avatar: false, billboards: false },
    ]);
    await svc.callTool('capture', { place, targetPath });
    expect(shots).toHaveLength(5);
    expect(shots[1]?.billboards).toBe('target');
    expect(shots[4]).toMatchObject({ width: 800, hud: true, prompts: false, avatar: true, billboards: true });
    expect(shots[4]).not.toHaveProperty('place');
  });

  it('capture dan batch menerima FPS per shot tanpa mengubah hasil shot biasa', async () => {
    const svc = service();
    const fpsStats = { samples: 2, fpsMedian: 60 };
    Object.assign(svc.pool, {
      async capture(_place: string, _record: unknown, shot: Record<string, unknown>) {
        return {
          bytes: WEBP_800x450, overlap: {}, errors: {},
          ...(shot.fps === undefined ? {} : { fpsStats }),
        };
      },
      async contactSheet() { return WEBP_1200x247; },
    });
    const place = 'TMII-Test';
    const targetPath = 'AnjunganBali';
    const single = await svc.callTool('capture', { place, targetPath, fps: true });
    expect(single.structuredContent).toMatchObject({ fpsStats, shot: { fps: true } });
    expect(single.content[0]?.text).toContain('FPS:');
    const ordinary = await svc.callTool('capture', { place, targetPath });
    expect(ordinary.structuredContent).not.toHaveProperty('fpsStats');
    expect(ordinary.structuredContent.shot).not.toHaveProperty('fps');
    expect(ordinary.content[0]?.text).not.toContain('FPS:');
    const fps = { warmupFrames: 0, sampleFrames: 2 };
    const batch = await svc.callTool('capture_batch', { place, shots: [{ targetPath, fps }, { targetPath }] });
    const index = batch.structuredContent.index as Array<Record<string, unknown>>;
    expect(index[0]).toMatchObject({ fps, fpsStats });
    expect(index[1]).not.toHaveProperty('fpsStats');
  });

  it('menolak opsi FPS tidak valid sebelum capture', async () => {
    const svc = service();
    Object.assign(svc.pool, { capture() { throw new Error('unexpected render'); } });
    const place = 'TMII-Test';
    for (const fps of [false, null, [], 'true', { bogus: 1 }, { sampleFrames: 0 },
      { sampleFrames: 601 }, { sampleFrames: 1.5 }, { sampleFrames: '2' },
      { warmupFrames: -1 }, { warmupFrames: 301 }, { warmupFrames: null }]) {
      await expect(svc.callTool('capture', { place, fps })).rejects.toThrow('fps');
      await expect(svc.callTool('capture_batch', { place, shots: [{ fps }] })).rejects.toThrow('fps');
    }
  });

  it('menolak tipe/nilai salah di capture, batch dan item sebelum render', async () => {
    const svc = service();
    const place = 'TMII-Test';
    Object.assign(svc.pool, { capture() { throw new Error('unexpected render'); } });
    for (const options of [{ mode: 'bad' }, { hud: 0 }, { prompts: null },
      { avatar: 'false' }, { billboards: 'all' }, { billboards: 1 }, { unknown: true }]) {
      const key = Object.keys(options)[0]!;
      await expect(svc.callTool('capture', { place, ...options })).rejects.toThrow(key);
      await expect(svc.callTool('capture_batch', { place, ...options, shots: [{}] })).rejects.toThrow(key);
      await expect(svc.callTool('capture_batch', { place, shots: [{}, options] })).rejects.toThrow(key);
    }
    for (const targetPath of [undefined, ' ', 2, 'no-such-node']) {
      await expect(svc.callTool('capture', { place, targetPath, billboards: 'target' }))
        .rejects.toThrow('targetPath');
    }
    await expect(svc.callTool('capture_batch', {
      place, billboards: 'target', shots: [{ targetPath: 'AnjunganBali' }, {}],
    })).rejects.toThrow('targetPath');
    await expect(svc.callTool('capture_batch', { place, shots: [{ place }] }))
      .rejects.toThrow('place');
  });

  it('HTTP secret path + log redaction tanpa URL/token', async () => {
    const logs: string[] = [];
    const svc = service({ logger: (line: string) => logs.push(line) });
    const secret = 's'.repeat(40);
    const server = createHttpServer(svc, { secretPath: `mcp/${secret}` });
    await new Promise<void>((resolvePromise) => {
      server.listen(0, '127.0.0.1', resolvePromise);
    });
    try {
      const address = server.address() as { port: number };
      const ok = await fetch(
        `http://127.0.0.1:${address.port}/mcp/${secret}?token=abc123`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0', id: 1, method: 'tools/call',
            params: { name: 'health', arguments: {} },
          }),
        });
      expect(ok.status).toBe(200);
      const denied = await fetch(
        `http://127.0.0.1:${address.port}/mcp/wrong`,
        { method: 'POST', body: '{}' });
      expect(denied.status).toBe(404);
    } finally {
      await new Promise<void>((resolvePromise) => {
        server.close(() => resolvePromise());
      });
    }
    expect(logs.join('\n')).not.toContain(secret);
    expect(logs.join('\n')).not.toContain('abc123');
    expect(redactLogText(
      `/mcp/${secret}?token=abc123 Authorization: Bearer xyz`,
      [secret],
    )).not.toMatch(/abc123|xyz|ssss/);
  });

  it('capture contract terpasang di player source', () => {
    const main = new TextDecoder().decode(
      readFileSync(join(process.cwd(), 'src/main.ts')));
    expect(main).toContain('window.__ROPLAY_CAPTURE__');
    expect(main).toContain('whenReady');
    expect(main).toContain('frameNode');
    expect(main).toContain('getOverlapReport');
    expect(main).toContain("characterControl: captureMode ? 'disabled'");
    expect(main).toContain("simulation: captureMode ? 'frozen-after-load'");
  });
});


describe('RoPlay MCP cold boot cleanup + CDP retry (Dot PR#50)', () => {
  function fakePool(scenarios: Array<Record<string, unknown>>,
    captureTimeoutMs = 80) {
    const closed: string[] = [];
    const factoryTimeouts: Array<number | undefined> = [];
    const evaluateTimeouts: number[] = [];
    const sendTimeouts: Array<[string, number | undefined]> = [];
    let screenshotCalls = 0;
    let created = 0;
    let activeCapture = 0;
    let maxActiveCapture = 0;
    const cameraSpecs: Array<Record<string, unknown>> = [];
    const pool = new CapturePool({
      staticDir: '/tmp', idleTtlMs: 60_000, captureTimeoutMs,
      cdpTimeoutMs: 20,
      fetchImpl: async (url: string) => {
        if (url.includes('/json/new')) {
          created++;
          const id = created;
          const delay = Number(scenarios[0]?.createDelay ?? 0);
          if (scenarios[0]) scenarios[0].createDelay = 0;
          if (delay) {
            await new Promise((r) => setTimeout(r, delay));
          }
          return {
            json: async () => ({
              id: `target-${id}`,
              webSocketDebuggerUrl: `ws://fake/${id}`,
            }),
          };
        }
        if (url.includes('/json/close/')) {
          closed.push(url.split('/').pop()!);
          const delay = Number(scenarios[0]?.closeDelay ?? 0);
          if (delay) {
            await new Promise((r) => setTimeout(r, delay));
          }
          return { json: async () => ({}) };
        }
        throw new Error(`fetch tak terduga ${url}`);
      },
      cdpClientFactory: (_url: string, timeoutMs?: number) => {
        factoryTimeouts.push(timeoutMs);
        const scenario = scenarios.shift() ?? {};
        return {
          closed: false,
          close() { this.closed = true; },
          async send(method: string, _params?: unknown,
            timeoutMs?: number) {
            sendTimeouts.push([method, timeoutMs]);
            if (scenario.failSend === method) {
              const error = new Error(`CDP ${method} putus`) as
                Error & { retryableCdp?: boolean };
              error.retryableCdp = true;
              throw error;
            }
            if (method === 'Page.captureScreenshot') {
              screenshotCalls++;
              activeCapture--;
              return { data: 'd2VicA==' }; // base64 "webp"
            }
            return {};
          },
          async evaluate(expression: string, timeoutMs = 20) {
            evaluateTimeouts.push(timeoutMs);
            if (expression.includes('whenReady')) {
              if (scenario.whenReady === 'reject') {
                throw new Error('whenReady meledak');
              }
              if (scenario.whenReady === 'hang') {
                // Tiru timeout CdpClient asli pada evaluate, settle
                // 2ms SEBELUM deadline: granularitas clock CI bisa
                // begitu, dan retry tidak boleh sukses target-2
                // melewati budget (flaky PR#51).
                return new Promise((_, reject) => setTimeout(() => {
                  const error = new Error(
                    `CDP Runtime.evaluate timeout ${timeoutMs}ms`) as
                    Error & {
                      retryableCdp?: boolean; cdpTimeout?: boolean;
                    };
                  error.retryableCdp = true;
                  error.cdpTimeout = true;
                  reject(error);
                }, Math.max(1, timeoutMs - 2)));
              }
              return true;
            }
            if (expression.includes('.setCamera(')) {
              cameraSpecs.push(JSON.parse(expression.split('.setCamera(')[1]!.slice(0, -1)));
              activeCapture++;
              maxActiveCapture = Math.max(
                maxActiveCapture, activeCapture);
              await new Promise((r) => setTimeout(
                r, Number(scenario.setCameraDelay ?? 10)));
              return {};
            }
            if (expression.includes('getOverlapReport')) return {};
            if (expression.includes('getErrors')) return [];
            if (expression.includes('requestAnimationFrame')) return true;
            if (scenario.stateDelay) {
              await new Promise((r) => setTimeout(
                r, Number(scenario.stateDelay)));
            }
            return scenario.state ?? {
              ready: '1', capture: true, panel: '',
            };
          },
        };
      },
    }) as unknown as CapturePool & {
      ensureStaticServer: () => Promise<string>;
      ensureBrowser: () => Promise<{ port: number }>;
      warmPage: (
        place: string, record: unknown, viewport: unknown,
      ) => Promise<Record<string, unknown>>;
      capture: (
        place: string, record: unknown, shot: unknown,
      ) => Promise<Record<string, unknown>>;
      withPlaceLock: <T>(
        place: string, fn: () => Promise<T>, deadline?: number,
      ) => Promise<T>;
      pages: Map<string, Record<string, unknown>>;
    };
    pool.ensureStaticServer = async () => 'http://127.0.0.1:1';
    pool.ensureBrowser = async () => ({ port: 9222 });
    return {
      pool, closed, cameraSpecs, created: () => created,
      factoryTimeouts, evaluateTimeouts, sendTimeouts,
      screenshotCalls: () => screenshotCalls,
      maxActiveCapture: () => maxActiveCapture,
    };
  }
  const record = { hash: 'hash-1', bytes: new Uint8Array([123, 125]) };
  const viewport = { width: 800, height: 450 };

  it('sampling FPS di warm tab sesudah setCamera dan sebelum screenshot, dalam sisa deadline', async () => {
    const { pool } = fakePool([{}], 500);
    try {
      const page = await pool.warmPage('TMII', record, viewport);
      const calls: string[] = [];
      const cdp = page.cdp as {
        evaluate: (expression: string, timeoutMs: number) => Promise<unknown>;
        send: (method: string, params: unknown, timeoutMs: number) => Promise<unknown>;
      };
      const evaluate = cdp.evaluate.bind(cdp);
      const send = cdp.send.bind(cdp);
      cdp.evaluate = async (expression, timeoutMs) => {
        calls.push(expression);
        if (expression.includes('measureFps')) {
          expect(timeoutMs).toBeGreaterThan(0);
          expect(timeoutMs).toBeLessThanOrEqual(500);
          return { samples: 2 };
        }
        return evaluate(expression, timeoutMs);
      };
      cdp.send = async (method, params, timeoutMs) => {
        calls.push(method);
        return send(method, params, timeoutMs);
      };
      const shot = { ...viewport, camera: [0, 0, 5], lookAt: [0, 0, 0], fov: 70, quality: 80 };
      const result = await pool.capture('TMII', record, { ...shot, fps: { sampleFrames: 2 } });
      expect(result.fpsStats).toEqual({ samples: 2 });
      const measure = calls.findIndex((call) => call.includes('measureFps({"sampleFrames":2})'));
      expect(calls.findIndex((call) => call.includes('setCamera'))).toBeLessThan(measure);
      expect(measure).toBeLessThan(calls.findIndex((call) => call.includes('getOverlapReport')));
      expect(measure).toBeLessThan(calls.indexOf('Page.captureScreenshot'));
      calls.length = 0;
      expect(await pool.capture('TMII', record, shot)).not.toHaveProperty('fpsStats');
      expect(calls.some((call) => call.includes('measureFps'))).toBe(false);
    } finally { await pool.close(); }
  });

  it('ready=1 tanpa capture API timeout, tab dibersihkan, retry sukses', async () => {
    const { pool, closed } = fakePool([
      { state: { ready: '1', capture: false, panel: 'belum' } },
      {},
    ]);
    await expect(pool.warmPage('TMII', record, viewport))
      .rejects.toThrow('ready+capture handshake');
    expect(closed).toEqual(['target-1']);
    expect(pool.warmPlaces()).toEqual([]);
    const page = await pool.warmPage('TMII', record, viewport);
    expect(page.targetId).toBe('target-2');
    expect(pool.warmPlaces()).toHaveLength(1);
    await pool.close();
  });

  it('whenReady reject/hang tidak meng-cache halaman gagal', async () => {
    const rejected = fakePool([{ whenReady: 'reject' }, {}]);
    await expect(rejected.pool.warmPage('TMII', record, viewport))
      .rejects.toThrow('whenReady gagal');
    expect(rejected.closed).toEqual(['target-1']);
    expect(rejected.pool.warmPlaces()).toEqual([]);
    await rejected.pool.warmPage('TMII', record, viewport);
    await rejected.pool.close();

    const hanging = fakePool([{ whenReady: 'hang' }, {}]);
    await expect(hanging.pool.warmPage('TMII', record, viewport))
      .rejects.toThrow('Runtime.evaluate timeout');
    expect(hanging.closed).toEqual(['target-1']);
    // Timeout whenReady = budget habis: tidak ada retry target-2
    // dalam operasi yang sama, walau timer settle sebelum deadline.
    expect(hanging.created()).toBe(1);
    expect(hanging.pool.warmPlaces()).toEqual([]);
    const page = await hanging.pool.warmPage('TMII', record, viewport);
    expect(page.targetId).toBe('target-2');
    await hanging.pool.close();
  });

  it('CDP putus saat cold boot: tab lama ditutup, satu retry bersih', async () => {
    const { pool, closed, created } = fakePool([
      { failSend: 'Page.enable' }, {},
    ]);
    const page = await pool.warmPage('TMII', record, viewport);
    expect(created()).toBe(2);
    expect(closed).toEqual(['target-1']);
    expect(page.targetId).toBe('target-2');
    await pool.close();
  });

  it('warm tab mati saat resize dibersihkan lalu cold boot ulang', async () => {
    const { pool, closed } = fakePool([{}, {}]);
    const first = await pool.warmPage('TMII', record, viewport);
    const cdp = first.cdp as { send: (m: string) => Promise<unknown> };
    cdp.send = async () => {
      const error = new Error('socket mati') as
        Error & { retryableCdp?: boolean };
      error.retryableCdp = true;
      throw error;
    };
    const second = await pool.warmPage('TMII', record, viewport);
    expect(closed).toEqual(['target-1']);
    expect(second.targetId).toBe('target-2');
    await pool.close();
  });

  it('CdpClient send timeout menolak pending dan menutup socket', async () => {
    const original = globalThis.WebSocket;
    class FakeWebSocket {
      listeners = new Map<string, Array<() => void>>();
      sent: string[] = [];
      closed = false;
      constructor() {
        queueMicrotask(() => this.emit('open'));
      }
      addEventListener(name: string, fn: () => void) {
        this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn]);
      }
      emit(name: string) {
        for (const fn of this.listeners.get(name) ?? []) fn();
      }
      send(data: string) { this.sent.push(data); }
      close() { this.closed = true; this.emit('close'); }
    }
    globalThis.WebSocket = FakeWebSocket as never;
    try {
      const client = new CdpClient('ws://fake', { timeoutMs: 20 });
      await expect(client.send('Page.enable'))
        .rejects.toThrow('CDP Page.enable timeout 20ms');
      expect(client.closed).toBe(true);
      await expect(client.send('Runtime.enable'))
        .rejects.toThrow('tertutup');
    } finally {
      globalThis.WebSocket = original;
    }
  });

  it('tail lock tidak hilang saat page entry diganti cold boot', async () => {
    const { pool } = fakePool([{}]);
    const events: string[] = [];
    let active = 0;
    let maxActive = 0;
    const gates = new Map<string, () => void>();
    const job = (name: string, replacePage = false) =>
      pool.withPlaceLock('TMII', async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        events.push(`${name}:start`);
        await new Promise<void>((resolvePromise) => {
          gates.set(name, resolvePromise);
        });
        if (replacePage) {
          // coldBootPage sukses mengganti entry placeholder queue
          // dengan page CDP baru di tengah lock pertama.
          pool.pages.set('TMII', {
            cdp: { close() {} }, targetId: 'target-1',
          });
        }
        events.push(`${name}:end`);
        active--;
      });
    const tick = () => new Promise((r) => setTimeout(r, 0));
    const a = job('A', true);
    await tick();
    const b = job('B');
    const c = job('C');
    gates.get('A')!();
    await a;
    await tick();
    // D datang sesudah A selesai, saat B berjalan dan C antre.
    const d = job('D');
    await tick();
    expect(events).toEqual(['A:start', 'A:end', 'B:start']);
    gates.get('B')!();
    await b;
    await tick();
    expect(events).toEqual(
      ['A:start', 'A:end', 'B:start', 'B:end', 'C:start']);
    gates.get('C')!();
    await c;
    await tick();
    gates.get('D')!();
    await d;
    expect(events).toEqual([
      'A:start', 'A:end', 'B:start', 'B:end',
      'C:start', 'C:end', 'D:start', 'D:end',
    ]);
    expect(maxActive).toBe(1);
    await pool.close();
  });

  it('tail lock tidak hilang saat job pertama gagal tanpa page', async () => {
    const { pool } = fakePool([{}]);
    const events: string[] = [];
    let releaseB!: () => void;
    const a = pool.withPlaceLock('TMII', async () => {
      events.push('A:start');
      throw new Error('cold boot gagal');
    });
    const b = pool.withPlaceLock('TMII', async () => {
      events.push('B:start');
      await new Promise<void>((resolvePromise) => {
        releaseB = resolvePromise;
      });
      events.push('B:end');
    });
    await expect(a).rejects.toThrow('cold boot gagal');
    await new Promise((r) => setTimeout(r, 0));
    const c = pool.withPlaceLock('TMII', async () => {
      events.push('C:start');
      events.push('C:end');
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(events).toEqual(['A:start', 'B:start']);
    releaseB();
    await Promise.all([b, c]);
    expect(events).toEqual(['A:start', 'B:start', 'B:end', 'C:start', 'C:end']);
    await pool.close();
  });

  it('CDP setCamera menerima layer lengkap dan ID target kanonis', async () => {
    const { pool, cameraSpecs } = fakePool([{}], 500);
    await pool.capture('TMII', record, {
      ...viewport, camera: [0, 10, 20], lookAt: [0, 0, 0], fov: 50,
      mode: 'clean-labels', hud: false, prompts: false, avatar: true,
      billboards: 'target', target: { id: 'game/bali' },
    });
    expect(cameraSpecs[0]).toMatchObject({
      mode: 'clean-labels', hud: false, prompts: false, avatar: true,
      billboards: 'target', targetPath: 'game/bali',
    });
    await pool.close();
  });

  it('capture paralel satu place: satu tab, kamera+screenshot atomik', async () => {
    // Budget longgar: antre 3 capture memang memakan budget.
    const { pool, created, maxActiveCapture } = fakePool([{}], 500);
    const shot = {
      width: 800, height: 450, quality: 80, waitMs: 0,
      camera: [0, 10, 20], lookAt: [0, 0, 0], fov: 50,
      billboards: 'off', shadows: false,
    };
    const results = await Promise.all([
      pool.capture('TMII', record, shot),
      pool.capture('TMII', record, shot),
      pool.capture('TMII', record, shot),
    ]);
    expect(results).toHaveLength(3);
    expect(created()).toBe(1);
    expect(maxActiveCapture()).toBe(1);
    await pool.close();
  });

  it('cold boot + capture memakai deadline capture, bukan CDP 30s', async () => {
    const { pool, factoryTimeouts, evaluateTimeouts } = fakePool([{}]);
    const shot = {
      width: 800, height: 450, quality: 80, waitMs: 0,
      camera: [0, 10, 20], lookAt: [0, 0, 0], fov: 50,
      billboards: 'off', shadows: false,
    };
    await pool.capture('TMII', record, shot);
    // captureTimeoutMs fake = 80, cdpTimeoutMs = 20: ready websocket
    // harus menerima sisa deadline capture (~80), bukan default CDP.
    expect(factoryTimeouts[0]).toBeGreaterThan(20);
    expect(factoryTimeouts[0]).toBeLessThanOrEqual(80);
    // Langkah capture menerima sisa budget (<=80), bukan reset 80.
    expect(Math.max(...evaluateTimeouts)).toBeLessThanOrEqual(80);
    await pool.close();
  });

  it('budget: antre lock memakan deadline, fn tidak jalan saat habis', async () => {
    const { pool, created } = fakePool([{}]);
    let release!: () => void;
    const holder = pool.withPlaceLock('TMII', async () => {
      await new Promise<void>((r) => { release = r; });
    });
    await new Promise((r) => setTimeout(r, 0));
    const shot = {
      width: 800, height: 450, quality: 80, waitMs: 0,
      camera: [0, 10, 20], lookAt: [0, 0, 0], fov: 50,
      billboards: 'off', shadows: false,
    };
    // captureTimeoutMs fake 80; holder tidak dilepas -> budget
    // habis saat antre, cold boot tidak pernah dimulai.
    await expect(pool.capture('TMII', record, shot))
      .rejects.toThrow('budget habis saat antre lock');
    expect(created()).toBe(0);
    release();
    await holder;
    // Tail tidak teracuni job yang abandon: capture berikut jalan.
    const result = await pool.capture('TMII', record, shot);
    expect(result.bytes).toBeDefined();
    expect(created()).toBe(1);
    await pool.close();
  });

  it('budget: cold boot memakan deadline langkah capture', async () => {
    const { pool, evaluateTimeouts, sendTimeouts } = fakePool([
      { stateDelay: 120 },
    ], 200);
    const shot = {
      width: 800, height: 450, quality: 80, waitMs: 0,
      camera: [0, 10, 20], lookAt: [0, 0, 0], fov: 50,
      billboards: 'off', shadows: false,
    };
    await pool.capture('TMII', record, shot);
    // Cold boot ~120ms dari budget 200: timeout langkah terakhir
    // dan screenshot harus sisa ~<=85, bukan reset 200.
    const screenshot = sendTimeouts.find(
      ([m]) => m === 'Page.captureScreenshot');
    expect(screenshot?.[1]).toBeLessThanOrEqual(85);
    expect(evaluateTimeouts.at(-1)).toBeLessThanOrEqual(85);
    await pool.close();
  });

  it('budget: langkah capture berbagi deadline, waitMs bisa menghabiskan', async () => {
    const { pool, screenshotCalls } = fakePool([
      { setCameraDelay: 120 },
    ], 200);
    const shot = {
      width: 800, height: 450, quality: 80, waitMs: 100,
      camera: [0, 10, 20], lookAt: [0, 0, 0], fov: 50,
      billboards: 'off', shadows: false,
    };
    // setCamera 120 + waitMs 100 > budget 200: gagal sebelum screenshot,
    // bukan lanjut dengan timeout penuh per langkah.
    await expect(pool.capture('TMII', record, shot))
      .rejects.toThrow('budget habis saat waitMs');
    expect(screenshotCalls()).toBe(0);
    await pool.close();
  });

  it('waiter timeout tidak menghapus tail: job baru tidak menyalip holder', async () => {
    const { pool } = fakePool([{}]);
    const events: string[] = [];
    let releaseA!: () => void;
    const a = pool.withPlaceLock('TMII', async () => {
      events.push('A:start');
      await new Promise<void>((r) => { releaseA = r; });
      events.push('A:end');
    });
    await new Promise((r) => setTimeout(r, 0));
    // B antre dengan deadline pendek lalu timeout; fn tidak jalan.
    await expect(pool.withPlaceLock('TMII', async () => {
      events.push('B:start');
    }, Date.now() + 30)).rejects.toThrow('budget habis saat antre lock');
    // C datang sesudah B timeout, saat A masih memegang lock:
    // C harus tetap antre di belakang A, bukan jalan paralel.
    const c = pool.withPlaceLock('TMII', async () => {
      events.push('C:start');
      events.push('C:end');
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(events).toEqual(['A:start']);
    releaseA();
    await Promise.all([a, c]);
    expect(events).toEqual(['A:start', 'A:end', 'C:start', 'C:end']);
    await pool.close();
  });

  it('target yang dibuat telat sesudah deadline ditutup, tidak yatim', async () => {
    const { pool, closed, created } = fakePool([
      { createDelay: 150 }, {},
    ]);
    // Budget 80, buat tab butuh 150: operasi gagal di deadline,
    // tetapi tab yang akhirnya tercipta tetap ditutup.
    await expect(pool.warmPage('TMII', record, viewport))
      .rejects.toThrow('budget habis saat cold boot buat tab');
    expect(closed).toEqual([]);
    await new Promise((r) => setTimeout(r, 200));
    expect(created()).toBe(1);
    expect(closed).toEqual(['target-1']);
    expect(pool.warmPlaces()).toEqual([]);
    const page = await pool.warmPage('TMII', record, viewport);
    expect(page.targetId).toBe('target-2');
    await pool.close();
  });

  it('grace cleanup tidak melewati deadline operasi', async () => {
    const { pool, closed } = fakePool([
      { whenReady: 'hang' }, { closeDelay: 5_000 },
    ]);
    const started = Date.now();
    await expect(pool.warmPage('TMII', record, viewport))
      .rejects.toThrow('Runtime.evaluate timeout');
    // Budget 80ms: cleanup dimulai tetapi grace menunggu berhenti
    // di deadline, bukan menambah 5 detik di atas budget.
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(closed).toEqual(['target-1']);
    await pool.close();
  });

  it('evaluate polling timeout non-fatal tidak membunuh socket', async () => {
    const original = globalThis.WebSocket;
    class FakeWebSocket {
      listeners = new Map<string, Array<(e?: unknown) => void>>();
      sent: string[] = [];
      closed = false;
      constructor() {
        queueMicrotask(() => this.emit('open'));
      }
      addEventListener(name: string, fn: (e?: unknown) => void) {
        this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn]);
      }
      emit(name: string, event?: unknown) {
        for (const fn of this.listeners.get(name) ?? []) fn(event);
      }
      send(data: string) {
        this.sent.push(data);
        const msg = JSON.parse(data) as { id: number; method: string };
        // Request pertama (polling) tidak pernah dibalas; berikutnya
        // dibalas normal — socket harus tetap hidup sesudah timeout.
        if (msg.method === 'Runtime.enable') {
          queueMicrotask(() => this.emit('message', {
            data: JSON.stringify({ id: msg.id, result: {} }),
          }));
        }
      }
      close() { this.closed = true; this.emit('close'); }
    }
    globalThis.WebSocket = FakeWebSocket as never;
    try {
      const client = new CdpClient('ws://fake', { timeoutMs: 20 });
      await expect(client.evaluate('poll', 10, { fatalTimeout: false }))
        .rejects.toThrow('timeout 10ms');
      expect(client.closed).toBe(false);
      await expect(client.send('Runtime.enable')).resolves.toEqual({});
    } finally {
      globalThis.WebSocket = original;
    }
  });
});

describe('RoPlay MCP bundle-server timeout + body cap (issue #69)', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });

  function serverService(captureTimeoutMs = 60) {
    const svc = new RoPlayMcpService({
      serverUrl: 'http://bundle-server.invalid',
      staticDir: '/tmp', captureTimeoutMs,
    });
    services.push(svc);
    return svc;
  }
  const healthOk = () => new Response(
    JSON.stringify({ ok: true, places: ['Demo'] }),
    { status: 200, headers: { 'content-type': 'application/json' } });
  const bundleOk = () => new Response(JSON.stringify({
    schemaVersion: 1,
    meta: { gameName: 'Demo', exporterVersion: 'test' },
    instances: [], scripts: [], assets: [], warnings: [],
  }), {
    status: 200,
    headers: { 'x-bundle-id': 'abc', 'x-source-sha256': 'def' },
  });

  it('health server hang: timeout bounded, signal ter-abort', async () => {
    let signal: AbortSignal | undefined;
    globalThis.fetch = ((_url: string, init?: { signal?: AbortSignal }) => {
      signal = init?.signal;
      return new Promise(() => {}); // tidak pernah settle
    }) as never;
    const svc = serverService(300);
    const started = Date.now();
    const result = await svc.callTool('health', {});
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(result.structuredContent.places).toEqual([]);
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal!.aborted).toBe(true);
  });

  it('capture: download bundle hang di dalam budget capture', async () => {
    let bundleSignal: AbortSignal | undefined;
    globalThis.fetch = ((url: string, init?: { signal?: AbortSignal }) => {
      if (url.includes('/api/health')) return Promise.resolve(healthOk());
      bundleSignal = init?.signal;
      return new Promise(() => {});
    }) as never;
    const svc = serverService(300);
    const started = Date.now();
    await expect(svc.callTool('capture', { place: 'Demo' }))
      .rejects.toThrow(/timeout/);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(bundleSignal).toBeInstanceOf(AbortSignal);
    expect(bundleSignal!.aborted).toBe(true);
  });

  it('body bundle slow-loris: deadline memutus stream', async () => {
    let cancelled = false;
    globalThis.fetch = ((url: string) => {
      if (url.includes('/api/health')) return Promise.resolve(healthOk());
      const stream = new ReadableStream({
        pull() { /* tidak pernah enqueue/close: slow-loris */ },
        cancel() { cancelled = true; },
      });
      return Promise.resolve(new Response(stream, { status: 200 }));
    }) as never;
    const svc = serverService(300);
    const started = Date.now();
    await expect(svc.callTool('get_context', { place: 'Demo' }))
      .rejects.toThrow(/timeout/);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(cancelled).toBe(true);
  });

  it('body bundle melebihi 64MiB: stream diputus di cap, bukan dibuffer penuh', async () => {
    let pulls = 0;
    let cancelled = false;
    globalThis.fetch = ((url: string) => {
      if (url.includes('/api/health')) return Promise.resolve(healthOk());
      const stream = new ReadableStream({
        pull(controller) {
          pulls++;
          // 16MiB per chunk tanpa content-length: cap harus
          // memutus sesudah chunk ke-5 (80MiB > 64MiB).
          controller.enqueue(new Uint8Array(16 * 1024 * 1024));
        },
        cancel() { cancelled = true; },
      });
      return Promise.resolve(new Response(stream, { status: 200 }));
    }) as never;
    const svc = serverService(5_000);
    await expect(svc.callTool('get_context', { place: 'Demo' }))
      .rejects.toThrow(/64MiB/);
    expect(cancelled).toBe(true);
    expect(pulls).toBeLessThanOrEqual(6);
  });

  it('content-length melebihi cap ditolak sebelum body dibaca', async () => {
    let pulls = 0;
    globalThis.fetch = ((url: string) => {
      if (url.includes('/api/health')) return Promise.resolve(healthOk());
      const stream = new ReadableStream({
        pull(controller) {
          pulls++;
          controller.enqueue(new Uint8Array(1024));
        },
      });
      return Promise.resolve(new Response(stream, {
        status: 200,
        headers: { 'content-length': String(65 * 1024 * 1024) },
      }));
    }) as never;
    const svc = serverService(5_000);
    await expect(svc.callTool('get_context', { place: 'Demo' }))
      .rejects.toThrow(/64MiB/);
    expect(pulls).toBeLessThanOrEqual(1);
  });

  it('bundle server sehat tetap jalan (signal terpasang)', async () => {
    const signals: unknown[] = [];
    globalThis.fetch = ((url: string, init?: { signal?: unknown }) => {
      signals.push(init?.signal);
      return Promise.resolve(
        url.includes('/api/health') ? healthOk() : bundleOk());
    }) as never;
    const svc = serverService(5_000);
    const result = await svc.callTool('get_context', { place: 'Demo' });
    expect(result.structuredContent.place).toBe('Demo');
    expect(result.structuredContent.bundleId).toBe('abc');
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);
  });
});

describe('RoPlay MCP budget gabungan + lokal/remote (Sol review #69)', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });
  const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const healthOk = () => new Response(
    JSON.stringify({ ok: true, places: ['Demo'] }),
    { status: 200, headers: { 'content-type': 'application/json' } });
  const bundleOk = () => new Response(JSON.stringify({
    schemaVersion: 1,
    meta: { gameName: 'Demo', exporterVersion: 'test' },
    instances: [], scripts: [], assets: [], warnings: [],
  }), { status: 200, headers: { 'x-bundle-id': 'abc' } });

  it('health+download menghabiskan budget: pool menerima deadline awal', async () => {
    globalThis.fetch = (async (url: string) => {
      await delay(100);
      return url.includes('/api/health') ? healthOk() : bundleOk();
    }) as never;
    const svc = new RoPlayMcpService({
      serverUrl: 'http://bundle-server.invalid',
      staticDir: '/tmp', outputDir: '/tmp/roplay-mcp-test-out',
      captureTimeoutMs: 300,
    });
    services.push(svc);
    let poolDeadline: number | null = null;
    let poolAt = 0;
    (svc.pool as unknown as { capture: unknown }).capture =
      async (_p: string, _r: unknown, _s: unknown, deadline: number) => {
        poolDeadline = deadline;
        poolAt = Date.now();
        return {
          bytes: NodeBuffer.from('webp', 'utf8'), camera: {}, overlap: {},
          errors: {}, coldBootMs: 0, captureMs: 1,
        };
      };
    const started = Date.now();
    // normalizeShot butuh kamera eksplisit untuk bundle kosong.
    await svc.callTool('capture', {
      place: 'Demo', camera: [0, 5, 10], lookAt: [0, 0, 0],
    }).catch(() => null);
    expect(poolDeadline).not.toBeNull();
    // Deadline pool = awal operasi + 300, bukan poolAt + 300:
    // sisa budget saat pool dipanggil jauh di bawah 300.
    expect(poolDeadline! - started).toBeLessThanOrEqual(320);
    expect(poolDeadline! - poolAt).toBeLessThan(200);
  });

  it('health menghabiskan budget: download tidak dimulai', async () => {
    let bundleFetches = 0;
    globalThis.fetch = ((url: string) => {
      if (url.includes('/api/health')) return new Promise(() => {});
      bundleFetches++;
      return Promise.resolve(bundleOk());
    }) as never;
    const svc = new RoPlayMcpService({
      serverUrl: 'http://bundle-server.invalid',
      staticDir: '/tmp', captureTimeoutMs: 300,
    });
    services.push(svc);
    await expect(svc.callTool('capture', { place: 'Demo' }))
      .rejects.toThrow(/timeout/);
    expect(bundleFetches).toBe(0);
  });

  it('place lokal tetap jalan saat discovery remote hang; places malformed ditolak', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-mcp-local-'));
    roots.push(root);
    writeFileSync(join(root, 'Local.json'), JSON.stringify({
      schemaVersion: 1,
      meta: { gameName: 'Local', exporterVersion: 'test' },
      instances: [], scripts: [], assets: [], warnings: [],
    }));
    globalThis.fetch = (() => new Promise(() => {})) as never;
    const svc = new RoPlayMcpService({
      bundleDir: root,
      serverUrl: 'http://bundle-server.invalid',
      staticDir: '/tmp', captureTimeoutMs: 300,
    });
    services.push(svc);
    const ctx = await svc.callTool('get_context', { place: 'Local' });
    expect(ctx.structuredContent.place).toBe('Local');
    const health = await svc.callTool('health', {});
    expect(health.structuredContent.places).toContain('Local');

    // places bukan array string: tidak diiterasi per karakter.
    globalThis.fetch = (() => Promise.resolve(new Response(
      JSON.stringify({ ok: true, places: 'Demo' }),
      { status: 200 }))) as never;
    const svc2 = new RoPlayMcpService({
      serverUrl: 'http://bundle-server.invalid',
      staticDir: '/tmp', captureTimeoutMs: 300,
    });
    services.push(svc2);
    const health2 = await svc2.callTool('health', {});
    expect(health2.structuredContent.places).toEqual([]);
  });
});

describe('RoPlay MCP capture lokal + discovery sekali (Sol loop2)', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });
  const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('capture place lokal: remote hang tidak menghabiskan budget render', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-mcp-local-'));
    roots.push(root);
    writeFileSync(join(root, 'Local.json'), JSON.stringify({
      schemaVersion: 1,
      meta: { gameName: 'Local', exporterVersion: 'test' },
      instances: [], scripts: [], assets: [], warnings: [],
    }));
    let healthFetches = 0;
    globalThis.fetch = (() => {
      healthFetches++;
      return new Promise(() => {});
    }) as never;
    const svc = new RoPlayMcpService({
      bundleDir: root,
      serverUrl: 'http://bundle-server.invalid',
      staticDir: '/tmp', outputDir: '/tmp/roplay-mcp-test-out',
      captureTimeoutMs: 300,
    });
    services.push(svc);
    let poolDeadline: number | null = null;
    let poolAt = 0;
    (svc.pool as unknown as { capture: unknown }).capture =
      async (_p: string, _r: unknown, _s: unknown, deadline: number) => {
        poolDeadline = deadline;
        poolAt = Date.now();
        return {
          bytes: NodeBuffer.from('webp', 'utf8'), camera: {},
          overlap: {}, errors: {}, coldBootMs: 0, captureMs: 1,
        };
      };
    await svc.callTool('capture', {
      place: 'Local', camera: [0, 5, 10], lookAt: [0, 0, 0],
    }).catch(() => null);
    expect(healthFetches).toBe(0);
    expect(poolDeadline).not.toBeNull();
    expect(poolDeadline! - poolAt).toBeGreaterThan(200);
  });

  it('get_context tanpa place: satu health discovery dalam satu budget', async () => {
    let healthFetches = 0;
    globalThis.fetch = (async (url: string) => {
      await delay(100);
      if (url.includes('/api/health')) {
        healthFetches++;
        return new Response(
          JSON.stringify({ ok: true, places: ['Demo'] }),
          { status: 200 });
      }
      return new Response(JSON.stringify({
        schemaVersion: 1,
        meta: { gameName: 'Demo', exporterVersion: 'test' },
        instances: [], scripts: [], assets: [], warnings: [],
      }), { status: 200, headers: { 'x-bundle-id': 'abc' } });
    }) as never;
    const svc = new RoPlayMcpService({
      serverUrl: 'http://bundle-server.invalid',
      staticDir: '/tmp', captureTimeoutMs: 300,
    });
    services.push(svc);
    const result = await svc.callTool('get_context', {});
    expect(result.structuredContent.place).toBe('Demo');
    expect(healthFetches).toBe(1);
  });
});

describe('RoPlay MCP source-only timeout (Sol loop3 #69)', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });
  it('capture source-only + health hang: error timeout, bukan konfigurasi', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-mcp-source-'));
    roots.push(root);
    writeFileSync(join(root, 'Demo.rbxl'), 'v1');
    globalThis.fetch = (() => new Promise(() => {})) as never;
    const svc = new RoPlayMcpService({
      sourceDir: root,
      serverUrl: 'http://bundle-server.invalid',
      staticDir: '/tmp', captureTimeoutMs: 300,
    });
    services.push(svc);
    await expect(svc.callTool('capture', { place: 'Demo' }))
      .rejects.toThrow(/timeout/);
  });
});

describe('RoPlay MCP get_context source-only timeout (Sol loop4 #69)', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });
  it('get_context tanpa place + source-only + health hang: timeout', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-mcp-source-'));
    roots.push(root);
    writeFileSync(join(root, 'Demo.rbxl'), 'v1');
    globalThis.fetch = (() => new Promise(() => {})) as never;
    const svc = new RoPlayMcpService({
      sourceDir: root,
      serverUrl: 'http://bundle-server.invalid',
      staticDir: '/tmp', captureTimeoutMs: 300,
    });
    services.push(svc);
    await expect(svc.callTool('get_context', {}))
      .rejects.toThrow(/timeout/);
  });
});

describe('RoPlay MCP presedensi lokal vs remote (Sol loop5 #69)', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });
  it('get_context{} dan capture membaca revisi lokal yang sama', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-mcp-local-'));
    roots.push(root);
    writeFileSync(join(root, 'Demo.json'), JSON.stringify({
      schemaVersion: 1,
      meta: { gameName: 'Demo', exporterVersion: 'local-A' },
      instances: [], scripts: [], assets: [], warnings: [],
    }));
    globalThis.fetch = ((url: string) => Promise.resolve(
      url.includes('/api/health')
        ? new Response(JSON.stringify({ ok: true, places: ['Demo'] }),
          { status: 200 })
        : new Response(JSON.stringify({
          schemaVersion: 1,
          meta: { gameName: 'Demo', exporterVersion: 'remote-B' },
          instances: [], scripts: [], assets: [], warnings: [],
        }), { status: 200, headers: { 'x-bundle-id': 'remote-b' } }),
    )) as never;
    const svc = new RoPlayMcpService({
      bundleDir: root,
      serverUrl: 'http://bundle-server.invalid',
      staticDir: '/tmp', outputDir: '/tmp/roplay-mcp-test-out',
      captureTimeoutMs: 5_000,
    });
    services.push(svc);
    const ctx = await svc.callTool('get_context', {});
    expect(ctx.structuredContent.source).not.toBe('bundle-server');
    expect(ctx.structuredContent.bundleId).not.toBe('remote-b');
    let captureHash: string | null = null;
    (svc.pool as unknown as { capture: unknown }).capture =
      async (_p: string, record: { hash: string }) => {
        captureHash = record.hash;
        return {
          bytes: NodeBuffer.from('webp', 'utf8'), camera: {},
          overlap: {}, errors: {}, coldBootMs: 0, captureMs: 1,
        };
      };
    await svc.callTool('capture', {
      place: 'Demo', camera: [0, 5, 10], lookAt: [0, 0, 0],
    }).catch(() => null);
    expect(captureHash).toBe(ctx.structuredContent.bundleId);
  });
});

describe('RoPlay MCP lokal rusak fallback remote (Sol loop6 #69)', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });
  it('get_context{} + capture memakai remote sehat saat lokal terpotong', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-mcp-local-'));
    roots.push(root);
    writeFileSync(join(root, 'Demo.json'), '{"schemaVersion":1,"inst');
    globalThis.fetch = ((url: string) => Promise.resolve(
      url.includes('/api/health')
        ? new Response(JSON.stringify({ ok: true, places: ['Demo'] }),
          { status: 200 })
        : new Response(JSON.stringify({
          schemaVersion: 1,
          meta: { gameName: 'Demo', exporterVersion: 'remote-B' },
          instances: [], scripts: [], assets: [], warnings: [],
        }), { status: 200, headers: { 'x-bundle-id': 'remote-b' } }),
    )) as never;
    const svc = new RoPlayMcpService({
      bundleDir: root,
      serverUrl: 'http://bundle-server.invalid',
      staticDir: '/tmp', outputDir: '/tmp/roplay-mcp-test-out',
      captureTimeoutMs: 5_000,
    });
    services.push(svc);
    const ctx = await svc.callTool('get_context', {});
    expect(ctx.structuredContent.source).toBe('bundle-server');
    expect(ctx.structuredContent.bundleId).toBe('remote-b');
    let captureId: string | null = null;
    (svc.pool as unknown as { capture: unknown }).capture =
      async (_p: string, record: { bundleId: string }) => {
        captureId = record.bundleId;
        return {
          bytes: NodeBuffer.from('webp', 'utf8'), camera: {},
          overlap: {}, errors: {}, coldBootMs: 0, captureMs: 1,
        };
      };
    await svc.callTool('capture', {
      place: 'Demo', camera: [0, 5, 10], lookAt: [0, 0, 0],
    }).catch(() => null);
    expect(captureId).toBe('remote-b');
  });
});

describe('RoPlay MCP fallback tanpa health kedua (Sol loop7 #69)', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });
  it('get_context{} lokal rusak: satu health, satu download', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-mcp-local-'));
    roots.push(root);
    writeFileSync(join(root, 'Demo.json'), '{"schemaVersion":1,"inst');
    let healthFetches = 0;
    let bundleFetches = 0;
    globalThis.fetch = ((url: string) => {
      if (url.includes('/api/health')) {
        healthFetches++;
        if (healthFetches > 1) return new Promise(() => {});
        return Promise.resolve(new Response(
          JSON.stringify({ ok: true, places: ['Demo'] }),
          { status: 200 }));
      }
      bundleFetches++;
      return Promise.resolve(new Response(JSON.stringify({
        schemaVersion: 1,
        meta: { gameName: 'Demo', exporterVersion: 'remote-B' },
        instances: [], scripts: [], assets: [], warnings: [],
      }), { status: 200, headers: { 'x-bundle-id': 'remote-b' } }));
    }) as never;
    const svc = new RoPlayMcpService({
      bundleDir: root,
      serverUrl: 'http://bundle-server.invalid',
      staticDir: '/tmp', captureTimeoutMs: 5_000,
    });
    services.push(svc);
    const ctx = await svc.callTool('get_context', {});
    expect(ctx.structuredContent.bundleId).toBe('remote-b');
    expect(healthFetches).toBe(1);
    expect(bundleFetches).toBe(1);
  });
});

describe('RoPlay MCP discovery negatif tidak diulang (Sol loop8)', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });
  it('health places kosong + lokal rusak: satu health, error lokal', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-mcp-local-'));
    roots.push(root);
    writeFileSync(join(root, 'Demo.json'), '{"schemaVersion":1,"inst');
    let healthFetches = 0;
    let bundleFetches = 0;
    globalThis.fetch = ((url: string) => {
      if (url.includes('/api/health')) {
        healthFetches++;
        if (healthFetches > 1) return new Promise(() => {});
        return Promise.resolve(new Response(
          JSON.stringify({ ok: true, places: [] }), { status: 200 }));
      }
      bundleFetches++;
      return Promise.resolve(new Response('{}', { status: 200 }));
    }) as never;
    const svc = new RoPlayMcpService({
      bundleDir: root,
      serverUrl: 'http://bundle-server.invalid',
      staticDir: '/tmp', captureTimeoutMs: 5_000,
    });
    services.push(svc);
    await expect(svc.callTool('get_context', {}))
      .rejects.toThrow(/bukan JSON valid/);
    expect(healthFetches).toBe(1);
    expect(bundleFetches).toBe(0);
  });
});

describe('RoPlay MCP health 503 tidak diulang (Sol loop9)', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });
  it('health pertama 503 + lokal rusak: satu health, error lokal', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-mcp-local-'));
    roots.push(root);
    writeFileSync(join(root, 'Demo.json'), '{"schemaVersion":1,"inst');
    let healthFetches = 0;
    let bundleFetches = 0;
    globalThis.fetch = ((url: string) => {
      if (url.includes('/api/health')) {
        healthFetches++;
        if (healthFetches > 1) return new Promise(() => {});
        return Promise.resolve(new Response('{}', { status: 503 }));
      }
      bundleFetches++;
      return Promise.resolve(new Response('{}', { status: 200 }));
    }) as never;
    const svc = new RoPlayMcpService({
      bundleDir: root,
      serverUrl: 'http://bundle-server.invalid',
      staticDir: '/tmp', captureTimeoutMs: 5_000,
    });
    services.push(svc);
    await expect(svc.callTool('get_context', {}))
      .rejects.toThrow(/bukan JSON valid/);
    expect(healthFetches).toBe(1);
    expect(bundleFetches).toBe(0);
  });
});

describe('RoPlay MCP discovery vs validasi lokal (Dot PR74 P2)', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });
  const bundleJson = (exporterVersion: string) => JSON.stringify({
    schemaVersion: 1,
    meta: { gameName: 'Demo', exporterVersion },
    instances: [], scripts: [], assets: [], warnings: [],
  });
  const namedJson = (gameName: string, exporterVersion: string) =>
    JSON.stringify({
      schemaVersion: 1,
      meta: { gameName, exporterVersion },
      instances: [], scripts: [], assets: [], warnings: [],
    });
  const BROKEN = '{"schemaVersion":1,"inst';
  type Kind = 'bundle-file' | 'bundle-dir';
  // Parameterized: sumber lokal eksplisit file DAN bundle-dir
  // harus berperilaku sama untuk rusak/valid/fallback.
  function makeService(
    kind: Kind,
    localContent: string | null,
    options: { captureTimeoutMs?: number; withDirFallback?: string } = {},
  ) {
    const root = mkdtempSync(join(tmpdir(), 'roplay-mcp-discovery-'));
    roots.push(root);
    const dir = join(root, 'bundles');
    const svcOptions: Record<string, unknown> = {
      serverUrl: 'http://bundle-server.invalid',
      staticDir: '/tmp',
      outputDir: '/tmp/roplay-mcp-test-out',
      captureTimeoutMs: options.captureTimeoutMs ?? 5_000,
    };
    if (kind === 'bundle-file') {
      if (localContent !== null) {
        writeFileSync(join(root, 'Demo.json'), localContent);
      }
      svcOptions.bundleFile = join(root, 'Demo.json');
      if (options.withDirFallback !== undefined) {
        // bundle-dir terpisah berisi Demo.json untuk fallback.
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'Demo.json'), options.withDirFallback);
        svcOptions.bundleDir = dir;
      }
    } else {
      mkdirSync(dir, { recursive: true });
      if (localContent !== null) {
        writeFileSync(join(dir, 'Demo.json'), localContent);
      }
      svcOptions.bundleDir = dir;
    }
    const svc = new RoPlayMcpService(svcOptions as never);
    services.push(svc);
    return svc;
  }
  function remoteFetch(places: string[] = ['Demo']) {
    const counters = { health: 0, bundle: 0 };
    globalThis.fetch = ((url: string) => {
      if (url.includes('/api/health')) {
        counters.health++;
        return Promise.resolve(new Response(
          JSON.stringify({ ok: true, places }), { status: 200 }));
      }
      counters.bundle++;
      return Promise.resolve(new Response(bundleJson('remote-B'), {
        status: 200, headers: { 'x-bundle-id': 'remote-b' },
      }));
    }) as never;
    return counters;
  }

  for (const kind of ['bundle-file', 'bundle-dir'] as Kind[]) {
    it(`${kind} rusak: enumerasi tidak menutupi server sehat`, async () => {
      const counters = remoteFetch();
      const svc = makeService(kind, BROKEN);
      // Enumerasi (health/list) tidak throw parse lokal.
      const health = await svc.callTool('health', {});
      expect(health.structuredContent.places).toContain('Demo');
      const listed = await svc.callTool('list_places', {});
      const entry = (listed.structuredContent.places as Array<
        Record<string, unknown>>).find((p) => p.place === 'Demo')!;
      expect(entry.error).toBeNull();
      expect(entry.bundleHash).toMatch(/^[a-f0-9]{64}$/);
      // get_context tanpa place + eksplisit: fallback remote.
      const ctx = await svc.callTool('get_context', {});
      expect(ctx.structuredContent.source).toBe('bundle-server');
      expect(ctx.structuredContent.bundleId).toBe('remote-b');
      const ctxPlace = await svc.callTool(
        'get_context', { place: 'Demo' });
      expect(ctxPlace.structuredContent.bundleId).toBe('remote-b');
      expect(counters.bundle).toBeGreaterThanOrEqual(3);
    });

    it(`${kind} valid: kontrol presedensi lokal atas remote`, async () => {
      const counters = remoteFetch();
      const svc = makeService(kind, bundleJson('local-A'));
      // Place eksplisit valid: discovery remote dilewati total.
      const ctxPlace = await svc.callTool(
        'get_context', { place: 'Demo' });
      expect(ctxPlace.structuredContent.source).not.toBe('bundle-server');
      expect(ctxPlace.structuredContent.bundleId).not.toBe('remote-b');
      expect(counters.health).toBe(0);
      expect(counters.bundle).toBe(0);
      // Tanpa place: discovery boleh jalan, lokal tetap menang
      // dan bundle remote tidak diunduh.
      const ctx = await svc.callTool('get_context', {});
      expect(ctx.structuredContent.bundleId)
        .toBe(ctxPlace.structuredContent.bundleId);
      expect(counters.bundle).toBe(0);
    });

    it(`${kind} rusak + remote tanpa place: error lokal, satu health`, async () => {
      const counters = remoteFetch([]);
      const svc = makeService(kind, BROKEN);
      await expect(svc.callTool('get_context', { place: 'Demo' }))
        .rejects.toThrow(/bukan JSON valid/);
      expect(counters.health).toBe(1);
      expect(counters.bundle).toBe(0);
    });

    it(`${kind} rusak: fallback remote bounded deadline sama`, async () => {
      let health = 0;
      let bundle = 0;
      globalThis.fetch = ((url: string) => {
        if (url.includes('/api/health')) {
          health++;
          return new Promise((resolvePromise) => {
            setTimeout(() => resolvePromise(new Response(
              JSON.stringify({ ok: true, places: ['Demo'] }),
              { status: 200 })), 100);
          });
        }
        bundle++;
        return new Promise(() => {}); // download hang
      }) as never;
      const svc = makeService(kind, BROKEN, { captureTimeoutMs: 300 });
      const started = Date.now();
      await expect(svc.callTool('get_context', { place: 'Demo' }))
        .rejects.toThrow(/timeout/);
      // Health 100ms + download hang berbagi budget 300ms,
      // bukan 100 + 300 budget baru untuk download.
      expect(Date.now() - started).toBeLessThan(550);
      expect(health).toBe(1);
      expect(bundle).toBe(1);
    });
  }

  it('bundle-file hilang: fallback remote, bukan error enumerasi', async () => {
    const counters = remoteFetch();
    const svc = makeService('bundle-file', null);
    const ctx = await svc.callTool('get_context', { place: 'Demo' });
    expect(ctx.structuredContent.bundleId).toBe('remote-b');
    expect(counters.health).toBe(1);
    expect(counters.bundle).toBe(1);
  });

  it('file eksplisit menang atas bundle-dir; rusak fallback ke dir', async () => {
    const counters = remoteFetch();
    const valid = makeService('bundle-file', bundleJson('file-A'), {
      withDirFallback: bundleJson('dir-B'),
    });
    const ctxValid = await valid.callTool(
      'get_context', { place: 'Demo' });
    expect(ctxValid.structuredContent.source).not.toBe('bundle-server');
    expect(counters.health).toBe(0);
    // Hash file-A, bukan dir-B: bandingkan dengan svc dir saja.
    const dirOnly = makeService('bundle-dir', bundleJson('dir-B'));
    const ctxDir = await dirOnly.callTool(
      'get_context', { place: 'Demo' });
    expect(ctxValid.structuredContent.bundleId)
      .not.toBe(ctxDir.structuredContent.bundleId);

    const broken = makeService('bundle-file', BROKEN, {
      withDirFallback: bundleJson('dir-B'),
    });
    const ctxBroken = await broken.callTool(
      'get_context', { place: 'Demo' });
    // Fallback dir valid menang sebelum remote; tanpa health.
    expect(ctxBroken.structuredContent.bundleId)
      .toBe(ctxDir.structuredContent.bundleId);
    expect(counters.health).toBe(0);
    expect(counters.bundle).toBe(0);
  });

  // Dot PR74 loop2 P2: basename file eksplisit "City" adalah
  // alias place kanonik gameName "Harbor"; entri berbeda
  // bernama persis "City" tidak boleh tertelan alias itu.
  function aliasService(options: Record<string, unknown> = {}) {
    const root = mkdtempSync(join(tmpdir(), 'roplay-mcp-alias-'));
    roots.push(root);
    writeFileSync(
      join(root, 'City.json'), namedJson('Harbor', 'file-harbor'));
    const svc = new RoPlayMcpService({
      bundleFile: join(root, 'City.json'),
      staticDir: '/tmp',
      outputDir: '/tmp/roplay-mcp-test-out',
      captureTimeoutMs: 5_000,
      ...options,
    } as never);
    services.push(svc);
    return { svc, root };
  }

  it('alias basename!=gameName: list + get_context dua identitas', async () => {
    const { svc } = aliasService();
    const listed = await svc.callTool('list_places', {});
    const places = listed.structuredContent.places as Array<
      Record<string, unknown>>;
    expect(places).toHaveLength(1);
    expect(places[0]!.place).toBe('Harbor');
    expect(places[0]!.aliases).toEqual(['City']);
    expect(places[0]!.bundleId).toMatch(/^[a-f0-9]{64}$/);
    expect(places[0]!.error).toBeNull();
    const byCanonical = await svc.callTool(
      'get_context', { place: 'Harbor' });
    const byAlias = await svc.callTool('get_context', { place: 'City' });
    expect(byAlias.structuredContent.place).toBe('Harbor');
    expect(byAlias.structuredContent.requestedPlace).toBe('City');
    expect(byAlias.structuredContent.bundleId)
      .toBe(byCanonical.structuredContent.bundleId);
    expect(byAlias.structuredContent.bundleId).toBe(places[0]!.bundleId);
  });

  it('entri bundle-dir City berbeda tidak tertelan alias Harbor', async () => {
    const { root } = aliasService();
    const dir = join(root, 'bundles');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'City.json'), namedJson('City', 'dir-city'));
    const withDir = new RoPlayMcpService({
      bundleFile: join(root, 'City.json'),
      bundleDir: dir,
      staticDir: '/tmp',
      outputDir: '/tmp/roplay-mcp-test-out',
      captureTimeoutMs: 5_000,
    } as never);
    services.push(withDir);
    const listed = await withDir.callTool('list_places', {});
    const places = listed.structuredContent.places as Array<
      Record<string, unknown>>;
    expect(places.map((p) => p.place).sort()).toEqual(['City', 'Harbor']);
    const city = places.find((p) => p.place === 'City')!;
    const harbor = places.find((p) => p.place === 'Harbor')!;
    expect(city.source).toBe('bundle-dir');
    expect(harbor.source).toBe('bundle-file');
    expect(city.bundleId).toMatch(/^[a-f0-9]{64}$/);
    expect(harbor.bundleId).toMatch(/^[a-f0-9]{64}$/);
    expect(city.bundleId).not.toBe(harbor.bundleId);
    // Nama persis menang atas alias: City = entri dir berbeda.
    const ctxCity = await withDir.callTool(
      'get_context', { place: 'City' });
    expect(ctxCity.structuredContent.place).toBe('City');
    expect(ctxCity.structuredContent.bundleId).toBe(city.bundleId);
    const ctxHarbor = await withDir.callTool(
      'get_context', { place: 'Harbor' });
    expect(ctxHarbor.structuredContent.bundleId).toBe(harbor.bundleId);
  });

  it('entri remote City berbeda tidak tertelan alias Harbor', async () => {
    let health = 0;
    let bundle = 0;
    globalThis.fetch = ((url: string) => {
      if (url.includes('/api/health')) {
        health++;
        return Promise.resolve(new Response(
          JSON.stringify({ ok: true, places: ['City'] }),
          { status: 200 }));
      }
      bundle++;
      return Promise.resolve(new Response(
        namedJson('City', 'remote-city'), {
          status: 200, headers: { 'x-bundle-id': 'remote-city' },
        }));
    }) as never;
    const { svc } = aliasService({
      serverUrl: 'http://bundle-server.invalid',
    });
    const listed = await svc.callTool('list_places', {});
    const places = listed.structuredContent.places as Array<
      Record<string, unknown>>;
    expect(places.map((p) => p.place).sort()).toEqual(['City', 'Harbor']);
    const city = places.find((p) => p.place === 'City')!;
    const harbor = places.find((p) => p.place === 'Harbor')!;
    expect(city.source).toBe('bundle-server');
    expect(city.bundleId).toBe('remote-city');
    expect(harbor.bundleId).toMatch(/^[a-f0-9]{64}$/);
    const ctxCity = await svc.callTool('get_context', { place: 'City' });
    expect(ctxCity.structuredContent.place).toBe('City');
    expect(ctxCity.structuredContent.bundleId).toBe('remote-city');
    const ctxHarbor = await svc.callTool(
      'get_context', { place: 'Harbor' });
    expect(ctxHarbor.structuredContent.bundleId).toBe(harbor.bundleId);
    expect(health).toBeGreaterThanOrEqual(1);
    expect(bundle).toBeGreaterThanOrEqual(1);
  });

  it('alias + health hang: ambigu eksplisit, opt-in/pin melayani', async () => {
    // Dot PR74 loop4 P2: health hang tidak boleh diam-diam
    // melayani dunia alias Harbor untuk place 'City' — health
    // cepat bisa saja membuktikan entri remote City berbeda.
    let healthFetches = 0;
    globalThis.fetch = (() => {
      healthFetches++;
      return new Promise(() => {});
    }) as never;
    const { svc } = aliasService({
      serverUrl: 'http://bundle-server.invalid',
      captureTimeoutMs: 300,
    });
    // list_places degradasi lokal TETAPI discoveryError eksplisit:
    // daftar tidak boleh tampak lengkap/terkonfirmasi.
    const listed = await svc.callTool('list_places', {});
    expect(listed.structuredContent.discoveryError)
      .toMatch(/timeout/);
    const harbor = (listed.structuredContent.places as Array<
      Record<string, unknown>>)[0]!;
    expect(harbor.place).toBe('Harbor');
    await expect(svc.callTool('get_context', { place: 'City' }))
      .rejects.toThrow(/ambigu.*timeout|timeout.*ambigu/s);
    // Opt-in eksplisit: substitusi alias dilayani + dilabeli.
    const optIn = await svc.callTool('get_context', {
      place: 'City', allowAliasSubstitution: true,
    });
    expect(optIn.structuredContent.place).toBe('Harbor');
    expect(optIn.structuredContent.requestedPlace).toBe('City');
    expect(optIn.structuredContent.resolvedViaAlias).toBe(true);
    expect(optIn.structuredContent.discoveryError).toMatch(/timeout/);
    expect(optIn.structuredContent.bundleId).toBe(harbor.bundleId);
    // Pin bundleId Harbor dari list: identitas eksplisit caller,
    // discovery hang dilewati seluruhnya (tanpa health baru).
    const before = healthFetches;
    const pinned = await svc.callTool('get_context', {
      place: 'City', expectedBundleId: harbor.bundleId,
    });
    expect(pinned.structuredContent.place).toBe('Harbor');
    expect(pinned.structuredContent.bundleId).toBe(harbor.bundleId);
    expect(healthFetches).toBe(before);
  });

  // Dot PR74 loop3+4 P2: discovery alias (cek entri remote
  // bernama persis) tidak boleh menghabiskan deadline capture
  // sampai render kelaparan, DAN place yang sama tidak boleh
  // merender dunia berbeda hanya karena latensi health.
  // Sub-deadline discovery menyisakan mayoritas budget total:
  // health cepat = entri remote persis; lewat sub-deadline =
  // ambigu eksplisit tanpa gambar pengganti, kecuali caller
  // pin expectedBundleId atau opt-in allowAliasSubstitution
  // (opt-in tetap memakai reserve render loop3).
  function stubAliasRender(
    svc: RoPlayMcpService, renderMs: number,
    seen: Array<Record<string, unknown>>,
  ) {
    Object.assign(svc.pool, {
      async capture(
        place: string, record: Record<string, unknown>,
        _shot: unknown, deadline: number | null,
      ) {
        seen.push({
          place, recordPlace: record.place, bundleId: record.bundleId,
          bundleHash: record.hash,
          exporterVersion: (record.bundle as {
            meta?: { exporterVersion?: string };
          }).meta?.exporterVersion,
          remainingMs: deadline === null ? null : deadline - Date.now(),
        });
        // Shot pertama render penuh; shot batch berikutnya
        // cepat (budget-nya memang segar, bukan yang diuji).
        const ms = seen.length === 1 ? renderMs : 10;
        await new Promise((r) => { setTimeout(r, ms); });
        if (deadline !== null && Date.now() >= deadline) {
          throw new Error('render melewati deadline capture');
        }
        return {
          bytes: WEBP_800x450, coldBootMs: 1, captureMs: ms,
          overlap: {}, errors: {},
        };
      },
      async contactSheet() { return WEBP_1200x247; },
    });
  }
  const aliasShot = { camera: [0, 5, 30], lookAt: [0, 5, 0] };

  it('capture alias opt-in: health lambat tidak menelan budget render', async () => {
    let bundleFetches = 0;
    let healthSignal: { aborted: boolean } | undefined;
    globalThis.fetch = ((url: string, init?: { signal?: never }) => {
      if (url.includes('/api/health')) {
        healthSignal = init?.signal;
        // Menjawab 900ms: di dalam total 1200ms tetapi jauh
        // melewati sub-deadline discovery alias.
        return new Promise((resolvePromise) => {
          setTimeout(() => resolvePromise(new Response(
            JSON.stringify({ ok: true, places: ['City'] }),
            { status: 200 })), 900);
        });
      }
      bundleFetches++;
      return Promise.resolve(new Response(
        namedJson('City', 'remote-city'), {
          status: 200, headers: { 'x-bundle-id': 'remote-city' },
        }));
    }) as never;
    const { svc } = aliasService({
      serverUrl: 'http://bundle-server.invalid',
      captureTimeoutMs: 1_200,
    });
    const seen: Array<Record<string, unknown>> = [];
    stubAliasRender(svc, 400, seen);
    const started = Date.now();
    const result = await svc.callTool('capture', {
      place: 'City', allowAliasSubstitution: true, ...aliasShot,
    });
    const elapsed = Date.now() - started;
    // Opt-in eksplisit: alias lokal Harbor yang dirender,
    // gambar benar-benar ada, substitusi dilabeli, dan total
    // tidak diperpanjang melewati budget capture.
    expect(result.structuredContent.place).toBe('Harbor');
    expect(result.structuredContent.requestedPlace).toBe('City');
    expect(result.structuredContent.resolvedViaAlias).toBe(true);
    expect(result.structuredContent.discoveryError).toMatch(/timeout/);
    expect(result.structuredContent.bundleId)
      .toMatch(/^[a-f0-9]{64}$/);
    const image = result.content.find((c) => c.type === 'image')!;
    expect(NodeBuffer.from(String(image.data), 'base64').length)
      .toBe(WEBP_800x450.length);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.recordPlace).toBe('Harbor');
    // Render mulai dengan mayoritas budget masih tersisa
    // (reserve), bukan sisa receh sesudah health lambat.
    expect(seen[0]!.remainingMs as number).toBeGreaterThan(650);
    expect(elapsed).toBeLessThan(1_200);
    expect(healthSignal?.aborted).toBe(true);
    expect(bundleFetches).toBe(0);
  });

  it('capture alias: remote persis menang bila health menjawab cepat', async () => {
    globalThis.fetch = ((url: string) => {
      if (url.includes('/api/health')) {
        return new Promise((resolvePromise) => {
          setTimeout(() => resolvePromise(new Response(
            JSON.stringify({ ok: true, places: ['City'] }),
            { status: 200 })), 80);
        });
      }
      return Promise.resolve(new Response(
        namedJson('City', 'remote-city'), {
          status: 200, headers: { 'x-bundle-id': 'remote-city' },
        }));
    }) as never;
    const { svc } = aliasService({
      serverUrl: 'http://bundle-server.invalid',
      captureTimeoutMs: 2_000,
    });
    const seen: Array<Record<string, unknown>> = [];
    stubAliasRender(svc, 50, seen);
    const result = await svc.callTool('capture', {
      place: 'City', expectedBundleId: 'remote-city', ...aliasShot,
    });
    expect(result.structuredContent.place).toBe('City');
    expect(result.structuredContent.bundleId).toBe('remote-city');
    expect(result.structuredContent.resolvedViaAlias).toBe(false);
    expect(result.structuredContent.discoveryError).toBeNull();
    expect(seen[0]!.recordPlace).toBe('City');
    expect(seen[0]!.bundleId).toBe('remote-city');
    expect(result.content.some((c) => c.type === 'image')).toBe(true);
  });

  it('capture_batch alias opt-in: shot pertama/contact sheet tidak kelaparan', async () => {
    globalThis.fetch = ((url: string) => {
      if (url.includes('/api/health')) {
        return new Promise((resolvePromise) => {
          setTimeout(() => resolvePromise(new Response(
            JSON.stringify({ ok: true, places: ['City'] }),
            { status: 200 })), 900);
        });
      }
      return Promise.resolve(new Response(
        namedJson('City', 'remote-city'), {
          status: 200, headers: { 'x-bundle-id': 'remote-city' },
        }));
    }) as never;
    const { svc } = aliasService({
      serverUrl: 'http://bundle-server.invalid',
      captureTimeoutMs: 1_200,
    });
    const seen: Array<Record<string, unknown>> = [];
    stubAliasRender(svc, 400, seen);
    const started = Date.now();
    const result = await svc.callTool('capture_batch', {
      place: 'City', allowAliasSubstitution: true,
      shots: [aliasShot, aliasShot],
    });
    const elapsed = Date.now() - started;
    expect(result.structuredContent.place).toBe('Harbor');
    expect(result.structuredContent.resolvedViaAlias).toBe(true);
    expect(result.structuredContent.discoveryError).toMatch(/timeout/);
    expect(result.structuredContent.bundleId)
      .toMatch(/^[a-f0-9]{64}$/);
    expect(result.structuredContent.image).toMatchObject({
      mode: 'contact-sheet', place: 'Harbor',
    });
    const image = result.content.find((c) => c.type === 'image')!;
    expect(NodeBuffer.from(String(image.data), 'base64').length)
      .toBe(WEBP_1200x247.length);
    // Shot pertama berbagi budget dengan discovery: reserve
    // render harus sudah berlaku di shot pertama, bukan hanya
    // shot berikutnya yang budget-nya segar (deadline null).
    expect(seen).toHaveLength(2);
    expect(seen[0]!.remainingMs as number).toBeGreaterThan(650);
    expect(seen[1]!.remainingMs).toBeNull();
    expect(elapsed).toBeLessThan(1_200);
  });

  // Dot PR74 loop4 P2 (inti): urutan sekuensial list/context
  // (health cepat, City remote) lalu capture/batch (health
  // lambat) tidak boleh menghasilkan gambar dunia Harbor
  // pengganti — pin bundleId yang sama atau gagal ambigu
  // eksplisit tanpa render sama sekali.
  it('sekuensial list/context -> capture/batch lambat: ambigu, tanpa gambar pengganti', async () => {
    let healthDelayMs = 0;
    let bundleFetches = 0;
    globalThis.fetch = ((url: string) => {
      if (url.includes('/api/health')) {
        return new Promise((resolvePromise) => {
          setTimeout(() => resolvePromise(new Response(
            JSON.stringify({ ok: true, places: ['City'] }),
            { status: 200 })), healthDelayMs);
        });
      }
      bundleFetches++;
      return Promise.resolve(new Response(
        namedJson('City', 'remote-city'), {
          status: 200, headers: { 'x-bundle-id': 'remote-city' },
        }));
    }) as never;
    const { svc } = aliasService({
      serverUrl: 'http://bundle-server.invalid',
      captureTimeoutMs: 1_200,
    });
    const seen: Array<Record<string, unknown>> = [];
    stubAliasRender(svc, 50, seen);
    const listed = await svc.callTool('list_places', {});
    expect(listed.structuredContent.discoveryError).toBeNull();
    const city = (listed.structuredContent.places as Array<
      Record<string, unknown>>).find((pl) => pl.place === 'City')!;
    expect(city.bundleId).toBe('remote-city');
    const ctx = await svc.callTool('get_context', { place: 'City' });
    expect(ctx.structuredContent.bundleId).toBe(city.bundleId);
    // Health yang sama kini lambat melewati sub-deadline render.
    healthDelayMs = 900;
    const bundlesBefore = bundleFetches;
    const started = Date.now();
    await expect(svc.callTool('capture', {
      place: 'City', expectedBundleId: 'remote-city', ...aliasShot,
    })).rejects.toThrow(/ambigu/);
    await expect(svc.callTool('capture_batch', {
      place: 'City', expectedBundleId: 'remote-city',
      shots: [aliasShot],
    })).rejects.toThrow(/ambigu/);
    // Tanpa pin pun ambigu — bukan Harbor diam-diam.
    await expect(svc.callTool('capture', {
      place: 'City', ...aliasShot,
    })).rejects.toThrow(/ambigu.*timeout|timeout.*ambigu/s);
    expect(seen).toHaveLength(0);
    expect(bundleFetches).toBe(bundlesBefore);
    // Tiga kegagalan ambigu di sub-deadline (~300ms), bukan
    // menunggu health 900ms / budget penuh 1200ms per call.
    expect(Date.now() - started).toBeLessThan(1_800);
  });

  it('pin mismatch: revisi remote berganti / entri persis hilang = gagal tanpa render', async () => {
    let remotePlaces: string[] = ['City'];
    let remoteId = 'remote-city-v2';
    globalThis.fetch = ((url: string) => {
      if (url.includes('/api/health')) {
        return Promise.resolve(new Response(
          JSON.stringify({ ok: true, places: remotePlaces }),
          { status: 200 }));
      }
      return Promise.resolve(new Response(
        namedJson('City', remoteId), {
          status: 200, headers: { 'x-bundle-id': remoteId },
        }));
    }) as never;
    const { svc } = aliasService({
      serverUrl: 'http://bundle-server.invalid',
      captureTimeoutMs: 2_000,
    });
    const seen: Array<Record<string, unknown>> = [];
    stubAliasRender(svc, 50, seen);
    // Health cepat + entri persis ada, tetapi bundleId berganti
    // dari pin context sebelumnya: mismatch eksplisit.
    await expect(svc.callTool('capture', {
      place: 'City', expectedBundleId: 'remote-city', ...aliasShot,
    })).rejects.toThrow(/bundleId tidak cocok/);
    await expect(svc.callTool('get_context', {
      place: 'City', expectedBundleId: 'remote-city',
    })).rejects.toThrow(/bundleId tidak cocok/);
    // Entri persis hilang: alias Harbor ter-resolve, tetapi pin
    // remote-city tetap mismatch — bukan gambar pengganti.
    // Opt-in substitusi pun tidak menimpa pin.
    remotePlaces = [];
    await expect(svc.callTool('capture_batch', {
      place: 'City', expectedBundleId: 'remote-city',
      allowAliasSubstitution: true, shots: [aliasShot],
    })).rejects.toThrow(/bundleId tidak cocok/);
    expect(seen).toHaveLength(0);
  });

  it('alias + health gagal/malformed: ambigu eksplisit, opt-in melayani', async () => {
    let mode: 'http' | 'malformed' = 'http';
    globalThis.fetch = (() => Promise.resolve(mode === 'http'
      ? new Response('{}', { status: 503 })
      : new Response(
        JSON.stringify({ ok: true, places: 'City' }),
        { status: 200 }))) as never;
    const { svc } = aliasService({
      serverUrl: 'http://bundle-server.invalid',
      captureTimeoutMs: 2_000,
    });
    // Server mati/malformed sama tidak membuktikan entri persis
    // City tidak ada: bukan alasan melayani dunia Harbor.
    await expect(svc.callTool('get_context', { place: 'City' }))
      .rejects.toThrow(/ambigu/);
    mode = 'malformed';
    await expect(svc.callTool('diagnostics', { place: 'City' }))
      .rejects.toThrow(/ambigu/);
    const optIn = await svc.callTool('get_context', {
      place: 'City', allowAliasSubstitution: true,
    });
    expect(optIn.structuredContent.place).toBe('Harbor');
    expect(optIn.structuredContent.resolvedViaAlias).toBe(true);
    expect(optIn.structuredContent.discoveryError)
      .toMatch(/tidak valid/);
  });

  it('argumen identitas tidak valid ditolak eksplisit', async () => {
    const { svc } = aliasService();
    const seen: Array<Record<string, unknown>> = [];
    stubAliasRender(svc, 10, seen);
    await expect(svc.callTool('capture', {
      place: 'City', expectedBundleId: '', ...aliasShot,
    })).rejects.toThrow(/expectedBundleId/);
    await expect(svc.callTool('capture', {
      place: 'City', expectedBundleId: null, ...aliasShot,
    })).rejects.toThrow(/expectedBundleId/);
    await expect(svc.callTool('capture_batch', {
      place: 'City', allowAliasSubstitution: 'yes',
      shots: [aliasShot],
    })).rejects.toThrow(/allowAliasSubstitution/);
    await expect(svc.callTool('get_context', {
      place: 'City', expectedBundleId: 123,
    })).rejects.toThrow(/expectedBundleId/);
    expect(seen).toHaveLength(0);
    // Skema tool mengekspos pin/opt-in di semua tool ber-place.
    for (const name of [
      'get_context', 'scene_tree', 'diagnostics',
      'capture', 'capture_batch',
    ]) {
      const tool = TOOL_DEFINITIONS.find((t) => t.name === name)!;
      const props = (tool.inputSchema as {
        properties: Record<string, unknown>;
      }).properties;
      expect(props.expectedBundleId).toBeDefined();
      expect(props.allowAliasSubstitution).toBeDefined();
    }
  });

  // Dot PR74 loop5 P2: file lokal berganti di antara tahap
  // discovery dan load dalam SATU operasi capture tanpa pin
  // tidak boleh merender dunia/revisi pengganti. Byte yang
  // identitasnya dipilih discovery adalah byte yang dirender
  // (snapshot same-bytes); jalur tanpa snapshot direvalidasi
  // identitas terpilihnya sebelum render dan ditolak tanpa
  // gambar bila berubah.
  function swapAfterDiscovery(
    svc: RoPlayMcpService, swap: () => void,
  ) {
    const target = svc as unknown as {
      configuredPlaces: (...args: never[]) => Promise<unknown>;
    };
    const original = target.configuredPlaces.bind(svc);
    let pending = true;
    target.configuredPlaces = async (...args: never[]) => {
      const places = await original(...args);
      if (pending) { pending = false; swap(); }
      return places;
    };
  }

  it('capture tanpa pin: alias Harbor->Downtown saat health = snapshot Harbor, operasi berikut Downtown', async () => {
    let swapped = false;
    const { svc, root } = aliasService({
      serverUrl: 'http://bundle-server.invalid',
    });
    globalThis.fetch = ((url: string) => {
      if (url.includes('/api/health')) {
        // Swap persis di antara discovery (parse Harbor +
        // cek entri remote City) dan load: file kini dunia
        // Downtown, health membuktikan City remote tidak ada.
        if (!swapped) {
          swapped = true;
          writeFileSync(join(root, 'City.json'),
            namedJson('Downtown', 'downtown-v1'));
        }
        return Promise.resolve(new Response(
          JSON.stringify({ ok: true, places: [] }),
          { status: 200 }));
      }
      throw new Error('bundle remote tidak boleh diunduh');
    }) as never;
    const seen: Array<Record<string, unknown>> = [];
    stubAliasRender(svc, 10, seen);
    const result = await svc.callTool('capture', {
      place: 'City', ...aliasShot,
    });
    // Tanpa pin pun yang dirender snapshot Harbor terpilih
    // discovery, bukan Downtown hasil baca ulang.
    expect(result.structuredContent.place).toBe('Harbor');
    expect(result.structuredContent.requestedPlace).toBe('City');
    expect(result.structuredContent.resolvedViaAlias).toBe(true);
    expect(result.structuredContent.bundleId)
      .toBe(result.structuredContent.bundleHash);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.recordPlace).toBe('Harbor');
    expect(seen[0]!.exporterVersion).toBe('file-harbor');
    expect(seen[0]!.bundleHash)
      .toBe(result.structuredContent.bundleId);
    expect(result.content.some((c) => c.type === 'image')).toBe(true);
    // Snapshot hanya per operasi, bukan cache basi: operasi
    // berikut discovery ulang memilih Downtown apa adanya.
    const next = await svc.callTool('capture_batch', {
      place: 'City', shots: [aliasShot],
    });
    expect(next.structuredContent.place).toBe('Downtown');
    expect(next.structuredContent.bundleId)
      .not.toBe(result.structuredContent.bundleId);
    expect(seen[1]!.recordPlace).toBe('Downtown');
    expect(seen[1]!.exporterVersion).toBe('downtown-v1');
    expect(next.content.some((c) => c.type === 'image')).toBe(true);
  });

  it('capture/batch tanpa pin: bundle-dir Harbor->Downtown lalu v2->v3 sesudah discovery = snapshot byte discovery', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-mcp-swap-dir-'));
    roots.push(root);
    const dir = join(root, 'bundles');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'Harbor.json');
    writeFileSync(file, namedJson('Harbor', 'harbor-v1'));
    const svc = new RoPlayMcpService({
      bundleDir: dir,
      staticDir: '/tmp',
      outputDir: '/tmp/roplay-mcp-test-out',
      captureTimeoutMs: 5_000,
    } as never);
    services.push(svc);
    const seen: Array<Record<string, unknown>> = [];
    stubAliasRender(svc, 10, seen);
    swapAfterDiscovery(svc, () => {
      writeFileSync(file, namedJson('Downtown', 'downtown-v1'));
    });
    const result = await svc.callTool('capture', {
      place: 'Harbor', ...aliasShot,
    });
    expect(result.structuredContent.place).toBe('Harbor');
    expect(seen[0]!.exporterVersion).toBe('harbor-v1');
    expect(result.content.some((c) => c.type === 'image')).toBe(true);
    // Revisi sama-nama pun dibekukan: v2 terpilih discovery,
    // swap ke v3 sesudahnya tidak ikut ter-render batch ini.
    writeFileSync(file, namedJson('Harbor', 'harbor-v2'));
    swapAfterDiscovery(svc, () => {
      writeFileSync(file, namedJson('Harbor', 'harbor-v3'));
    });
    const batch = await svc.callTool('capture_batch', {
      place: 'Harbor', shots: [aliasShot],
    });
    expect(batch.structuredContent.place).toBe('Harbor');
    expect(batch.structuredContent.bundleId)
      .not.toBe(result.structuredContent.bundleId);
    expect(seen).toHaveLength(2);
    expect(seen[1]!.exporterVersion).toBe('harbor-v2');
    expect(seen[1]!.bundleHash).toBe(batch.structuredContent.bundleId);
    expect(batch.content.some((c) => c.type === 'image')).toBe(true);
  });

  it('capture tanpa pin: fallback bundle-dir Harbor ter-snapshot walau file+dir berganti Downtown sesudah discovery', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-mcp-swap-fb-'));
    roots.push(root);
    const dir = join(root, 'bundles');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(root, 'Harbor.json'), BROKEN);
    writeFileSync(join(dir, 'Harbor.json'),
      namedJson('Harbor', 'dir-harbor'));
    let health = 0;
    globalThis.fetch = (() => {
      health++;
      return Promise.resolve(new Response(
        JSON.stringify({ ok: true, places: ['Harbor'] }),
        { status: 200 }));
    }) as never;
    const svc = new RoPlayMcpService({
      bundleFile: join(root, 'Harbor.json'),
      bundleDir: dir,
      serverUrl: 'http://bundle-server.invalid',
      staticDir: '/tmp',
      outputDir: '/tmp/roplay-mcp-test-out',
      captureTimeoutMs: 5_000,
    } as never);
    services.push(svc);
    const seen: Array<Record<string, unknown>> = [];
    stubAliasRender(svc, 10, seen);
    swapAfterDiscovery(svc, () => {
      // File eksplisit yang rusak kini valid Downtown dan
      // fallback dir pun Downtown: keduanya bukan identitas
      // Harbor yang dipilih discovery operasi ini.
      writeFileSync(join(root, 'Harbor.json'),
        namedJson('Downtown', 'file-downtown'));
      writeFileSync(join(dir, 'Harbor.json'),
        namedJson('Downtown', 'dir-downtown'));
    });
    const result = await svc.callTool('capture', {
      place: 'Harbor', ...aliasShot,
    });
    expect(result.structuredContent.place).toBe('Harbor');
    expect(seen[0]!.exporterVersion).toBe('dir-harbor');
    expect(result.content.some((c) => c.type === 'image')).toBe(true);
    expect(health).toBe(0);
  });

  it('revalidasi prefetched: list/default bundle-dir Harbor->Downtown antara enumerasi dan load ditolak, bukan summary Downtown', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-mcp-swap-list-'));
    roots.push(root);
    const dir = join(root, 'bundles');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'Harbor.json');
    writeFileSync(file, namedJson('Harbor', 'harbor-v1'));
    globalThis.fetch = ((url: string) => {
      if (url.includes('/api/health')) {
        // Enumerasi dir sudah memilih Harbor; isi berganti
        // Downtown sebelum load prefetched list/default.
        writeFileSync(file, namedJson('Downtown', 'downtown-v1'));
        return Promise.resolve(new Response(
          JSON.stringify({ ok: true, places: [] }),
          { status: 200 }));
      }
      throw new Error('bundle remote tidak boleh diunduh');
    }) as never;
    const svc = new RoPlayMcpService({
      bundleDir: dir,
      serverUrl: 'http://bundle-server.invalid',
      staticDir: '/tmp',
      outputDir: '/tmp/roplay-mcp-test-out',
      captureTimeoutMs: 5_000,
    } as never);
    services.push(svc);
    const listed = await svc.callTool('list_places', {});
    const entry = (listed.structuredContent.places as Array<
      Record<string, unknown>>).find((p) => p.place === 'Harbor')!;
    expect(entry.bundleId).toBeNull();
    expect(entry.bundleHash).toBeNull();
    expect(entry.instanceCount).toBeNull();
    expect(entry.error).toMatch(
      /berubah antara discovery dan load/);
    // Jalur default place yang sama: gagal eksplisit.
    writeFileSync(file, namedJson('Harbor', 'harbor-v1'));
    await expect(svc.callTool('get_context', {}))
      .rejects.toThrow(/berubah antara discovery dan load/);
  });

  it('bundle-dir misnamed Harbor.json=Downtown: capture tanpa pin ditolak sebelum render walau remote Harbor ada', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-mcp-misnamed-'));
    roots.push(root);
    const dir = join(root, 'bundles');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'Harbor.json'),
      namedJson('Downtown', 'downtown-v1'));
    let health = 0;
    let bundleFetches = 0;
    globalThis.fetch = ((url: string) => {
      if (url.includes('/api/health')) {
        health++;
        return Promise.resolve(new Response(
          JSON.stringify({ ok: true, places: ['Harbor'] }),
          { status: 200 }));
      }
      bundleFetches++;
      return Promise.resolve(new Response(
        namedJson('Harbor', 'remote-harbor'), {
          status: 200, headers: { 'x-bundle-id': 'remote-harbor' },
        }));
    }) as never;
    const svc = new RoPlayMcpService({
      bundleDir: dir,
      serverUrl: 'http://bundle-server.invalid',
      staticDir: '/tmp',
      outputDir: '/tmp/roplay-mcp-test-out',
      captureTimeoutMs: 5_000,
    } as never);
    services.push(svc);
    const seen: Array<Record<string, unknown>> = [];
    stubAliasRender(svc, 10, seen);
    await expect(svc.callTool('capture', {
      place: 'Harbor', ...aliasShot,
    })).rejects.toThrow(/berubah antara discovery dan load/);
    // Tanpa gambar/render dan tanpa substitusi remote diam-diam.
    expect(seen).toHaveLength(0);
    expect(bundleFetches).toBe(0);
    expect(health).toBe(1);
  });

  it('snapshot list_places tidak terserialisasi dan bundleId konsisten saat swap selama health', async () => {
    const { svc, root } = aliasService({
      serverUrl: 'http://bundle-server.invalid',
    });
    globalThis.fetch = ((url: string) => {
      if (url.includes('/api/health')) {
        writeFileSync(join(root, 'City.json'),
          namedJson('Downtown', 'downtown-v1'));
        return Promise.resolve(new Response(
          JSON.stringify({ ok: true, places: [] }),
          { status: 200 }));
      }
      throw new Error('bundle remote tidak boleh diunduh');
    }) as never;
    // Identitas Harbor sebelum swap (place persis usable
    // lokal: discovery remote dilewati, health belum jalan).
    const before = await svc.callTool(
      'get_context', { place: 'Harbor' });
    const listed = await svc.callTool('list_places', {});
    const places = listed.structuredContent.places as Array<
      Record<string, unknown>>;
    expect(places).toHaveLength(1);
    const harbor = places[0]!;
    expect(harbor.place).toBe('Harbor');
    expect(harbor.aliases).toEqual(['City']);
    expect(harbor.error).toBeNull();
    expect(harbor.bundleId).toMatch(/^[a-f0-9]{64}$/);
    // Bukan bundleId Downtown hasil baca ulang sesudah swap.
    expect(harbor.bundleId).toBe(before.structuredContent.bundleId);
    expect(harbor.bundleHash).toBe(harbor.bundleId);
    // Snapshot bytes/record internal tidak bocor ke output.
    expect(Object.keys(harbor)).not.toContain('bytes');
    expect(Object.keys(harbor)).not.toContain('bundle');
    const serialized = JSON.stringify(listed.structuredContent);
    expect(serialized).not.toContain('file-harbor');
    expect(serialized).not.toContain('Downtown');
  });
});
