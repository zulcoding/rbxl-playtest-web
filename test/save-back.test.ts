import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PlaytestBundle } from '../src/bundle/validateBundle';
import { requestSaveBack, saveBackFilename } from '../src/studio/saveBack';
import {
  bundleToRojoProject, compareBundles,
} from '../tools/save-back/rojoProject.mjs';
import {
  exportBundle, packRbx, saveBackToSource,
} from '../tools/save-back/saveBack.mjs';
import { parseRbxArchive } from '../tools/rbx-import/rbxImport';
import { createBundleServer } from '../tools/server/bundleServer.mjs';
import spikegame from './fixtures/spikegame-bundle.json';

/**
 * S4 save-back (issue #24): bundle edit -> proyek Rojo file-first
 * -> rojo build -> Lune pasang script + strip Rojo_* -> reimpor
 * verifikasi round-trip -> .rbxl/.rbx. Gate: edit -> export ->
 * reimpor tanpa korupsi bentuk/properti inti.
 */

const spike = (): PlaytestBundle =>
  structuredClone(spikegame) as unknown as PlaytestBundle;

const rojoPath = join(homedir(), 'workspace/tools/rojo-lune/rojo');
const lunePath = join(homedir(), 'workspace/tools/rojo-lune/lune');
const hasTools = existsSync(rojoPath) && existsSync(lunePath);

describe('S4 konverter bundle -> proyek Rojo', () => {
  it('file-first: project + model per service + file script + manifest', () => {
    const { files, manifest, warnings } = bundleToRojoProject(spike());
    expect(warnings).toEqual([]);
    expect(files.has('default.project.json')).toBe(true);
    expect(files.has('src/workspace.model.json')).toBe(true);
    expect(files.has('save-back-manifest.json')).toBe(true);
    expect(manifest.scripts).toHaveLength(2);
    for (const script of manifest.scripts) {
      expect(files.get(script.file)).toContain('print');
    }
    const project = JSON.parse(files.get('default.project.json')!);
    expect(project.tree.Workspace.$path).toBe('src/workspace.model.json');
    // Ref WeldConstraint jadi Rojo_Target_* + Rojo_Id target,
    // tercatat untuk di-strip Lune sesudah build.
    const workspace = files.get('src/workspace.model.json')!;
    expect(workspace).toContain('Rojo_Target_Part0');
    expect(workspace).toContain('roplay:game/workspace/signpost');
    const stripNames = manifest.stripAttributes
      .flatMap((entry) => entry.names);
    expect(stripNames).toContain('Rojo_Target_Part0');
    expect(stripNames).toContain('Rojo_Id');
    // Atribut + tags CoinPad ter-encode variant Rojo.
    expect(workspace).toContain('"Float64": 10');
    expect(workspace).toContain('SpikeCoin');
  });

  it('nama sibling duplikat utuh sebagai Children array', () => {
    const bundle = spike();
    const coinpad = bundle.instances
      .find((i) => i.id === 'game/workspace/coinpad')!;
    bundle.instances.push({
      ...structuredClone(coinpad),
      id: 'game/workspace/coinpad-copy',
      name: 'CoinPad',
    });
    const { files } = bundleToRojoProject(bundle);
    const workspace = JSON.parse(files.get('src/workspace.model.json')!);
    const names = workspace.Children.map((c: { Name: string }) => c.Name);
    expect(names.filter((n: string) => n === 'CoinPad')).toHaveLength(2);
  });

  it('nilai tak ter-encode gagal jelas, bukan hilang diam', () => {
    const bundle = spike();
    bundle.instances[1]!.attributes = {
      Buruk: { $type: 'Ref', value: 'game/workspace' },
    };
    expect(() => bundleToRojoProject(bundle)).toThrow('tidak bisa disimpan');
    const bundle2 = spike();
    bundle2.instances.push({
      id: 'game/workspace/hantu', className: 'Part', name: 'Hantu',
      parentId: 'game/tidak-ada',
    });
    expect(() => bundleToRojoProject(bundle2)).toThrow('menggantung');
  });
});

describe('S4 compare round-trip', () => {
  it('identik = bersih; script/atribut/struktur berubah = error inti', () => {
    expect(compareBundles(spike(), spike()))
      .toEqual({ errors: [], warnings: [] });

    const scriptChanged = spike();
    scriptChanged.scripts[0]!.source += '-- beda\n';
    expect(compareBundles(spike(), scriptChanged).errors.join())
      .toContain('source script berubah');

    const attrChanged = spike();
    attrChanged.instances
      .find((i) => i.id === 'game/workspace/coinpad')!
      .attributes!.ScoreValue = 99;
    expect(compareBundles(spike(), attrChanged).errors.join())
      .toContain('atribut ScoreValue');

    const missing = spike();
    missing.instances = missing.instances
      .filter((i) => i.id !== 'game/workspace/targetref');
    expect(compareBundles(spike(), missing).errors.length)
      .toBeGreaterThan(0);
  });

  it('property default hilang = warning; CFrame hilang = error', () => {
    const noAnchored = spike();
    delete noAnchored.instances
      .find((i) => i.id === 'game/workspace/coinpad')!
      .properties!.Anchored;
    const result = compareBundles(spike(), noAnchored);
    expect(result.errors).toEqual([]);
    expect(result.warnings.join()).toContain('Anchored hilang');

    const noCFrame = spike();
    delete noCFrame.instances
      .find((i) => i.id === 'game/workspace/coinpad')!
      .properties!.CFrame;
    expect(compareBundles(spike(), noCFrame).errors.join())
      .toContain('CFrame hilang');
  });
});

describe('S4 pipeline Rojo+Lune asli', () => {
  it.skipIf(!hasTools)(
    'edit -> export .rbxl -> reimpor terverifikasi, Rojo_* bersih',
    async () => {
      const bundle = spike();
      // Edit seperti Studio: pindah CoinPad, ubah script, part baru.
      const coinpad = bundle.instances
        .find((i) => i.id === 'game/workspace/coinpad')!;
      (coinpad.properties!.CFrame as { value: { position: number[] } })
        .value.position = [7, 3, -2];
      bundle.scripts[0]!.source += 'print("[S4] edit tersimpan")\n';
      bundle.instances.push({
        id: 'game/workspace/part-baru', className: 'Part',
        name: 'PartBaru', parentId: 'game/workspace',
        properties: {
          Anchored: true,
          CFrame: {
            $type: 'CFrame',
            value: { position: [1, 5, 1], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
          },
          Size: { $type: 'Vector3', value: [2, 2, 2] },
        },
        attributes: { Baru: true },
        tags: ['S4'],
      });
      const { bytes, report } = await exportBundle(bundle, {
        format: 'rbxl', rojoPath, lunePath,
      });
      expect(report.errors).toEqual([]);
      expect(report.instances).toBe(21);
      expect(bytes.length).toBeGreaterThan(0);
      // .rbxl final tidak membawa atribut konverter.
      expect(new TextDecoder('latin1').decode(bytes))
        .not.toContain('roplay:game/');
      // .rbxl binary, bukan XML .rbxlx.
      expect(new TextDecoder('latin1').decode(bytes.slice(0, 8)))
        .toBe('<roblox!');
    },
    60_000,
  );

  it.skipIf(!hasTools)(
    'export .rbx bisa diimpor lagi importer .rbx yang ada',
    async () => {
      const { bytes, report } = await exportBundle(spike(), {
        format: 'rbx', rojoPath, lunePath,
      });
      expect(report.errors).toEqual([]);
      const parsed = parseRbxArchive(bytes);
      expect(parsed.placePath).toBe('Place.rbxl');
      expect(parsed.placeBytes.length).toBeGreaterThan(0);
      expect(parsed.scriptContents).toHaveLength(2);
      expect(parsed.scriptContents[0]!.source).toContain('print');
    },
    60_000,
  );

  it('packRbx deterministik + dedupe objek script sama', () => {
    const place = new TextEncoder().encode('place-bytes');
    const script = new TextEncoder().encode('print(1)\n');
    const a = packRbx(place, [
      { path: 'Scripts/a.luau', bytes: script },
      { path: 'Scripts/b.luau', bytes: script },
    ]);
    const b = packRbx(place, [
      { path: 'Scripts/a.luau', bytes: script },
      { path: 'Scripts/b.luau', bytes: script },
    ]);
    expect(a).toEqual(b);
    const parsed = parseRbxArchive(a);
    expect(parsed.scriptContents).toHaveLength(2);
  });
});

describe('S4 save-back ke source + endpoint server', () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
  });

  it('saveBackToSource atomik + backup rbxl/rbxlx lama', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-s4-'));
    cleanups.push(async () => rmSync(root, { recursive: true, force: true }));
    writeFileSync(join(root, 'Desa.rbxlx'), 'xml-lama');
    const saved = await saveBackToSource({
      sourceDir: root, place: 'Desa',
      bytes: new TextEncoder().encode('rbxl-baru'),
    });
    expect(saved.savedFile).toBe('Desa.rbxl');
    expect(new TextDecoder().decode(readFileSync(join(root, 'Desa.rbxl')))).toBe('rbxl-baru');
    expect(existsSync(join(root, 'Desa.rbxlx'))).toBe(false);
    expect(saved.backups).toHaveLength(1);
    expect(new TextDecoder().decode(readFileSync(join(root, saved.backups[0]!))))
      .toBe('xml-lama');
    // Save kedua: .rbxl lama ikut di-backup, tidak hilang.
    const saved2 = await saveBackToSource({
      sourceDir: root, place: 'Desa',
      bytes: new TextEncoder().encode('rbxl-baru-2'),
    });
    expect(new TextDecoder().decode(readFileSync(join(root, saved2.backups[0]!))))
      .toBe('rbxl-baru');
  });

  it('endpoint download + save + auth + verifikasi gagal tidak menulis', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-s4-server-'));
    const sourceDir = join(root, 'games');
    mkdirSync(sourceDir, { recursive: true });
    writeFileSync(join(sourceDir, 'Desa.rbxl'), 'lama');
    let failVerify = false;
    const app = createBundleServer({
      sourceDir,
      cacheDir: join(root, 'cache'),
      token: 'rahasia',
      exporter: async (_input: string, out: string) => {
        writeFileSync(out, JSON.stringify(spike()));
      },
      saveBackRunner: async (bundle: unknown, opts: { format: string }) => {
        if (failVerify) {
          const { SaveBackError } = await import(
            '../tools/save-back/saveBack.mjs');
          throw new SaveBackError(422, 'saveback-roundtrip',
            'verifikasi round-trip gagal', {
              format: opts.format, gameName: 'Desa', instances: 20,
              scripts: 2, warnings: [], errors: ['CoinPad berubah'],
            });
        }
        void bundle;
        return {
          bytes: new TextEncoder().encode(`hasil-${opts.format}`),
          report: {
            format: opts.format, gameName: 'Desa', instances: 20,
            scripts: 2, warnings: [], errors: [],
          },
        };
      },
    } as never);
    const address = await app.listen(0, '127.0.0.1', {
      watchSource: false,
    });
    cleanups.push(async () => {
      await app.close();
      rmSync(root, { recursive: true, force: true });
    });
    const base = `http://127.0.0.1:${address.port}`;
    const post = (body: unknown, token?: string) => fetch(
      `${base}/api/save-back`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      });

    // Tanpa token: 401, tidak ada file berubah.
    expect((await post({
      place: 'Desa', format: 'rbxl', mode: 'save', bundle: spike(),
    })).status).toBe(401);

    const download = await post({
      place: 'Desa', format: 'rbx', mode: 'download', bundle: spike(),
    }, 'rahasia');
    expect(download.status).toBe(200);
    expect(download.headers.get('content-disposition'))
      .toContain('Desa.rbx');
    expect(download.headers.get('x-roundtrip-instances')).toBe('20');
    expect(await download.text()).toBe('hasil-rbx');

    const save = await post({
      place: 'Desa', format: 'rbxl', mode: 'save', bundle: spike(),
    }, 'rahasia');
    expect(save.status).toBe(200);
    const saveReport = await save.json();
    expect(saveReport.savedFile).toBe('Desa.rbxl');
    expect(saveReport.backups).toHaveLength(1);
    expect(new TextDecoder().decode(readFileSync(join(sourceDir, 'Desa.rbxl'))))
      .toBe('hasil-rbxl');

    // Verifikasi gagal: 422 + source tidak disentuh.
    failVerify = true;
    const failed = await post({
      place: 'Desa', format: 'rbxl', mode: 'save', bundle: spike(),
    }, 'rahasia');
    expect(failed.status).toBe(422);
    expect((await failed.json()).errors).toEqual(['CoinPad berubah']);
    expect(new TextDecoder().decode(readFileSync(join(sourceDir, 'Desa.rbxl'))))
      .toBe('hasil-rbxl');
  });
});

describe('S4 client helper', () => {
  it('filename aman + request download/save + error jelas', async () => {
    expect(saveBackFilename('Desa Hijau', 'rbxl')).toBe('Desa Hijau.rbxl');
    expect(saveBackFilename('../jahat', 'rbx')).toBe('-jahat.rbx');

    const downloadFetch = (async () => new Response('bytes', {
      headers: {
        'content-disposition': 'attachment; filename="Desa.rbxl"',
        'x-roundtrip-instances': '20',
        'x-roundtrip-scripts': '2',
        'x-roundtrip-warnings': '1',
      },
    })) as typeof fetch;
    const download = await requestSaveBack({
      serverBase: 'http://x/', place: 'Desa', format: 'rbxl',
      mode: 'download', bundle: spike(), fetchFn: downloadFetch,
    });
    expect(download.kind).toBe('download');
    if (download.kind === 'download') {
      expect(download.filename).toBe('Desa.rbxl');
      expect(download.warnings).toBe(1);
    }

    const errorFetch = (async () => new Response(
      JSON.stringify({
        message: 'verifikasi round-trip gagal',
        errors: ['CoinPad CFrame berubah'],
      }),
      { status: 422 },
    )) as typeof fetch;
    await expect(requestSaveBack({
      serverBase: 'http://x', place: 'Desa', format: 'rbxl',
      mode: 'save', bundle: spike(), fetchFn: errorFetch,
    })).rejects.toThrow('CoinPad CFrame berubah');
  });
});
