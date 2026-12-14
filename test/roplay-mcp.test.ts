import {
  mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createHttpServer, makePingImage, redactLogText,
  RoPlayMcpService, TOOL_DEFINITIONS,
} from '../tools/mcp/roplayMcp.mjs';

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

describe('RoPlay MCP read-only MVP (ADR-0030)', () => {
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
