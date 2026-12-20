import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PlaytestBundle } from '../src/bundle/validateBundle';
import { requestSaveBack, saveBackFilename } from '../src/studio/saveBack';
import {
  bundleToRojoProject, classPropertyDefault, compareBundles,
} from '../tools/save-back/rojoProject.mjs';
import { diffBundles } from '../tools/save-back/bundleDiff.mjs';
import {
  exportBundle, exportBundleDiff, packRbx, saveBackToSource,
} from '../tools/save-back/saveBack.mjs';
import { parseRbxArchive } from '../tools/rbx-import/rbxImport';
import { createBundleServer } from '../tools/server/bundleServer.mjs';
import spikegame from './fixtures/spikegame-bundle.json';
import avatarFixture from './fixtures/avatar-fidelity-bundle.json';
import particlesBeamsFixture from './fixtures/particles-beams-bundle.json';
import fireSmokeSparklesFixture from './fixtures/fire-smoke-sparkles-bundle.json';

/**
 * S4 save-back (issue #24): bundle edit -> proyek Rojo file-first
 * -> rojo build -> Lune pasang script + strip Rojo_* -> reimpor
 * verifikasi round-trip -> .rbxl/.rbx. Gate: edit -> export ->
 * reimpor tanpa korupsi bentuk/properti inti.
 */

const spike = (): PlaytestBundle =>
  structuredClone(spikegame) as unknown as PlaytestBundle;

const rojoPath = process.env.ROJO_PATH
  ?? join(homedir(), 'workspace/tools/rojo-lune/rojo');
const lunePath = process.env.LUNE_PATH
  ?? join(homedir(), 'workspace/tools/rojo-lune/lune');
const hasTools = existsSync(rojoPath) && existsSync(lunePath);
// CI memasang Rojo+Lune ter-pin dan menyetel flag ini: tes
// native save-back WAJIB jalan di sana, bukan skip diam-diam
// (fix Dot PR#40 loop2 — fitur menimpa file asli tidak boleh
// lolos tanpa regresi native).
if (process.env.ROPLAY_REQUIRE_NATIVE === '1' && !hasTools) {
  throw new Error(
    `ROPLAY_REQUIRE_NATIVE=1 tapi Rojo/Lune tidak ada: `
    + `${rojoPath} / ${lunePath}`);
}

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

  it('MaxVisibleGraphemes non-default dipertahankan, '
    + 'default -1 dikenal round-trip (slice48)', () => {
    const labelOf = (bundle: PlaytestBundle) =>
      bundle.instances.find(
        (i) => i.id === 'game/startergui/spikehud/scorelabel')!;
    const withValue = spike();
    labelOf(withValue).properties = {
      ...labelOf(withValue).properties, MaxVisibleGraphemes: 5,
    };
    const kept = bundleToRojoProject(withValue);
    expect([...kept.files.values()].join('\n'))
      .toContain('"MaxVisibleGraphemes": 5');
    // Default dikenal pembanding round-trip: bundle tanpa
    // prop == reimpor -1, bukan mismatch palsu.
    for (const className of ['TextLabel', 'TextButton', 'TextBox']) {
      expect(classPropertyDefault(className, 'MaxVisibleGraphemes'))
        .toBe(-1);
    }
  });

  it('BorderMode non-default dipertahankan, default Outline '
    + 'dikenal round-trip (slice49)', () => {
    const labelOf = (bundle: PlaytestBundle) =>
      bundle.instances.find(
        (i) => i.id === 'game/startergui/spikehud/scorelabel')!;
    const withValue = spike();
    labelOf(withValue).properties = {
      ...labelOf(withValue).properties,
      BorderMode: { $type: 'Enum', value: { enum: 'BorderMode', name: 'Inset' } },
    };
    const kept = bundleToRojoProject(withValue);
    // Parse file objek yang benar (Dot PR121 P3): nilai pada
    // instance itu harus Inset, bukan sekadar nama properti
    // muncul di gabungan output.
    const findByName = (value: unknown, name: string): any => {
      if (Array.isArray(value)) {
        for (const item of value) {
          const hit = findByName(item, name);
          if (hit) return hit;
        }
      } else if (value && typeof value === 'object') {
        const obj = value as Record<string, unknown>;
        if (obj.Name === name) return obj;
        for (const item of Object.values(obj)) {
          const hit = findByName(item, name);
          if (hit) return hit;
        }
      }
      return undefined;
    };
    const labelIn = (files: Map<string, string>) => {
      for (const [path, text] of files) {
        if (!path.endsWith('.model.json')) continue;
        const hit = findByName(JSON.parse(text), 'ScoreLabel');
        if (hit) return hit;
      }
      return undefined;
    };
    expect(labelIn(kept.files)?.Properties?.BorderMode)
      .toBe('Inset');
    // Default Outline terpisah: tanpa prop, save-back tidak
    // menulis BorderMode (default dikenal round-trip di bawah).
    const plain = bundleToRojoProject(spike());
    expect(labelIn(plain.files)?.Properties?.BorderMode)
      .toBeUndefined();
    for (const className of ['Frame', 'TextLabel', 'TextButton']) {
      expect(classPropertyDefault(className, 'BorderMode'))
        .toEqual({
          $type: 'Enum',
          value: { enum: 'BorderMode', name: 'Outline' },
        });
    }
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

  it('property hilang hanya warning bila persis default class', () => {
    const coinpadOf = (bundle: PlaytestBundle) => bundle.instances
      .find((i) => i.id === 'game/workspace/coinpad')!;

    // Anchored=true BUKAN default Part (false): hilang = korupsi,
    // bukan warning (Dot PR#40 P2-01).
    const noAnchored = spike();
    delete coinpadOf(noAnchored).properties!.Anchored;
    const anchoredResult = compareBundles(spike(), noAnchored);
    expect(anchoredResult.errors.join()).toContain('Anchored hilang');
    expect(anchoredResult.warnings.join()).not.toContain('Anchored');

    // Anchored=false = default: hilang konsisten exporter
    // non-default-only = warning saja.
    const defaultAnchored = spike();
    coinpadOf(defaultAnchored).properties!.Anchored = false;
    const omitted = structuredClone(defaultAnchored);
    delete coinpadOf(omitted).properties!.Anchored;
    const defaultResult = compareBundles(defaultAnchored, omitted);
    expect(defaultResult.errors).toEqual([]);
    expect(defaultResult.warnings.join()).toContain('Anchored hilang');

    // CanCollide=false / Disabled=true / Transparency=0.5 hilang
    // = error; nilai default-nya hilang = warning.
    for (const [key, nonDefault, def] of [
      ['CanCollide', false, true],
      ['Transparency', 0.5, 0],
    ] as const) {
      const expected = spike();
      coinpadOf(expected).properties![key] = nonDefault;
      const missing = structuredClone(expected);
      delete coinpadOf(missing).properties![key];
      expect(compareBundles(expected, missing).errors.join())
        .toContain(`${key} hilang`);
      const expectedDefault = spike();
      coinpadOf(expectedDefault).properties![key] = def;
      const missingDefault = structuredClone(expectedDefault);
      delete coinpadOf(missingDefault).properties![key];
      expect(compareBundles(expectedDefault, missingDefault).errors)
        .toEqual([]);
    }
    const disabled = spike();
    disabled.instances.find((i) => i.className === 'Script')!
      .properties = { Disabled: true };
    const disabledMissing = structuredClone(disabled);
    delete disabledMissing.instances
      .find((i) => i.className === 'Script')!.properties!.Disabled;
    expect(compareBundles(disabled, disabledMissing).errors.join())
      .toContain('Disabled hilang');

    // Property di luar allowlist/default tidak dikenal hilang
    // atau muncul non-default = error, bukan warning.
    const unknown = spike();
    coinpadOf(unknown).properties!.CollisionGroup = 'Custom';
    const unknownMissing = spike();
    expect(compareBundles(unknown, unknownMissing).errors.join())
      .toContain('CollisionGroup hilang');
    expect(compareBundles(unknownMissing, unknown).errors.join())
      .toContain('CollisionGroup muncul');

    const noCFrame = spike();
    delete coinpadOf(noCFrame).properties!.CFrame;
    expect(compareBundles(spike(), noCFrame).errors.join())
      .toContain('CFrame hilang');
  });

  it('sibling duplikat dicocokkan rekursif + identitas Ref', () => {
    const makeBundle = (order: string[], refTarget: string) => {
      const model = (id: string, label: string) => ([
        {
          id, className: 'Model', name: 'Sama',
          parentId: 'game/workspace',
        },
        {
          id: `${id}/anak`, className: 'StringValue', name: 'Label',
          parentId: id, properties: { Value: label },
        },
      ]);
      return {
        schemaVersion: 1,
        meta: { gameName: 'Dup', exportedAt: '', exporterVersion: 't' },
        instances: [
          {
            id: 'game', className: 'DataModel', name: 'Dup',
            parentId: null,
          },
          {
            id: 'game/workspace', className: 'Workspace',
            name: 'Workspace', parentId: 'game',
          },
          ...order.flatMap((which) => model(
            `game/workspace/sama-${which}`, which)),
          {
            id: 'game/workspace/penunjuk', className: 'ObjectValue',
            name: 'Penunjuk', parentId: 'game/workspace',
            properties: {
              Value: { $type: 'Ref', value: refTarget },
            },
          },
        ],
        scripts: [], assets: [],
      } as unknown as PlaytestBundle;
    };
    const expected = makeBundle(
      ['a', 'b'], 'game/workspace/sama-b');
    // Reimpor: urutan sibling tertukar + id beda, Ref tetap ke
    // subtree 'b' (anak Label=b) = bersih.
    const reordered = makeBundle(
      ['b', 'a'], 'game/workspace/sama-b');
    expect(compareBundles(expected, reordered))
      .toEqual({ errors: [], warnings: [] });
    // Ref dialihkan ke sibling duplikat lain ('a') = error
    // identitas, walau nama/kelas target sama.
    const wrongRef = makeBundle(
      ['b', 'a'], 'game/workspace/sama-a');
    expect(compareBundles(expected, wrongRef).errors.join())
      .toContain('Ref');
  });
  it('60 sibling duplikat distinct terbalik tetap bersih', () => {
    const make = (ids: number[]) => ({
      schemaVersion: 1,
      meta: { gameName: 'Dup', exportedAt: '', exporterVersion: 't' },
      instances: [
        {
          id: 'game', className: 'DataModel', name: 'Dup',
          parentId: null,
        },
        {
          id: 'game/workspace', className: 'Workspace',
          name: 'Workspace', parentId: 'game',
        },
        ...ids.map((n) => ({
          id: `game/workspace/part-${n}`, className: 'Part',
          name: 'Part', parentId: 'game/workspace',
          properties: {
            Anchored: true,
            CFrame: {
              $type: 'CFrame',
              value: {
                position: [n, 1, 0],
                rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
              },
            },
            Size: { $type: 'Vector3', value: [1, 1, 1] },
          },
        })),
      ],
      scripts: [], assets: [],
    }) as unknown as PlaytestBundle;
    const ids = Array.from({ length: 60 }, (_, i) => i);
    expect(compareBundles(make(ids), make([...ids].reverse())))
      .toEqual({ errors: [], warnings: [] });
  });
});

describe('S4 diff bundle asli -> edit', () => {
  it('create/update/delete/reset/atribut/tag/script per nama', () => {
    const edited = spike();
    const coinpad = edited.instances
      .find((i) => i.id === 'game/workspace/coinpad')!;
    (coinpad.properties!.CFrame as { value: { position: number[] } })
      .value.position = [9, 3, 9];
    delete coinpad.properties!.Anchored;
    coinpad.attributes!.Baru = 'x';
    delete coinpad.attributes!.ScoreValue;
    coinpad.tags = ['TagBaru'];
    edited.scripts[0]!.source += '-- edit\n';
    edited.instances.push({
      id: 'game/workspace/baru', className: 'Part', name: 'Baru',
      parentId: 'game/workspace',
      properties: { Anchored: true },
    });
    edited.instances = edited.instances
      .filter((i) => i.id !== 'game/workspace/targetref');
    const plan = diffBundles(spike(), edited);
    expect(plan.counts).toEqual({ creates: 1, updates: 2, deletes: 1 });
    expect(plan.creates[0]).toMatchObject({ id: 'game/workspace/baru' });
    const coinpadUpdate = plan.updates
      .find((u) => u.id === 'game/workspace/coinpad')!;
    expect(coinpadUpdate.propertyResets).toEqual(['Anchored']);
    expect(coinpadUpdate.attributeRemovals).toEqual(['ScoreValue']);
    expect(coinpadUpdate.attributes).toEqual({ Baru: 'x' });
    expect(coinpadUpdate.tagsAdd).toEqual(['TagBaru']);
    expect(coinpadUpdate.tagsRemove).toContain('SpikeCoin');
    expect(plan.deletes).toEqual(['game/workspace/targetref']);
    // Kelas berubah ditolak jelas.
    const classChanged = spike();
    classChanged.instances
      .find((i) => i.id === 'game/workspace/coinpad')!
      .className = 'WedgePart';
    expect(() => diffBundles(spike(), classChanged))
      .toThrow('tidak mengganti kelas');
  });
});


/** Bundle avatar typed (Dot PR65 P3): Enum/Color3/BrickColor/Vector3/CFrame/string. */
const typedAvatarBundle = (): PlaytestBundle => {
  const bundle = structuredClone(avatarFixture) as unknown as PlaytestBundle;
  const colors = bundle.instances.find((i) => i.id === 'npc1colors')!;
  colors.properties = {
    ...colors.properties,
    HeadColor3: { $type: 'Color3', value: [1, 0.5, 0.25] },
    LeftLegColor: { $type: 'BrickColor', value: 21 },
    LeftLegColor3: { $type: 'Color3', value: [196 / 255, 40 / 255, 28 / 255] },
  };
  return bundle;
};

describe('S4 bundle avatar typed (Dot PR65)', () => {
  it('save-back menulis encoding typed yang bisa dibuka lagi persis', () => {
    const { files, warnings } = bundleToRojoProject(typedAvatarBundle());
    expect(warnings.map((w) => w.code)).toEqual(['asset-placeholder']);
    // Buka lagi file proyek hasil save-back (parse ulang dari disk-format).
    const workspace = JSON.parse(files.get('src/workspace.model.json')!);
    const npc1 = workspace.Children.find(
      (c: { Name: string }) => c.Name === 'npc1');
    const child = (name: string) => npc1.Children.find(
      (c: { Name: string }) => c.Name === name);
    expect(child('Shirt').Properties).toEqual(
      { ShirtTemplate: 'rbxassetid://fixture-shirt' });
    expect(child('Pants').Properties).toEqual(
      { PantsTemplate: 'rbxassetid://fixture-pants' });
    expect(child('ShirtGraphic').Properties).toEqual(
      { Graphic: 'rbxassetid://fixture-graphic' });
    expect(child('Hat').Properties).toEqual({ AccessoryType: 'Hat' });
    expect(child('Backpack').Properties).toEqual({ AccessoryType: 'Back' });
    expect(child('BodyColors').Properties).toEqual({
      TorsoColor3: [0.2, 0.4, 0.7],
      HeadColor3: [1, 0.5, 0.25],
      LeftLegColor: { BrickColor: 21 },
      LeftLegColor3: [196 / 255, 40 / 255, 28 / 255],
    });
    const handle = child('Backpack').Children.find(
      (c: { Name: string }) => c.Name === 'Handle');
    expect(handle.ClassName).toBe('MeshPart');
    expect(handle.Properties.MeshId).toBe('rbxassetid://fixture-mesh');
    expect(handle.Properties.Size).toEqual([0.9, 1.3, 0.5]);
    expect(handle.Properties.CFrame).toEqual(
      [-3, 2.65, 0.65, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
  });

  it.skipIf(!hasTools)(
    'bundle avatar typed -> .rbxl -> dibuka lagi Lune tanpa error inti',
    async () => {
      const { bytes, report } = await exportBundle(typedAvatarBundle(), {
        format: 'rbxl', rojoPath, lunePath,
      });
      expect(report.errors).toEqual([]);
      expect(report.instances).toBe(31);
      expect(report.warnings.join()).toContain('asset-placeholder');
      expect(report.warnings.join()).toContain('BrickColor turunan Color3');
      expect(new TextDecoder('latin1').decode(bytes.slice(0, 8)))
        .toBe('<roblox!');
    },
    60_000,
  );
});

const lightParent = 'game/workspace/coinpad';
const normalFace = (name: string) => ({ $type: 'Enum', value: { enum: 'NormalId', name } });
const lightClasses = ['SpotLight', 'SurfaceLight'] as const;

describe('S4 round-trip lampu terarah', () => {
  it.each(lightClasses)('%s: default boleh tidak diekspor, non-default wajib utuh', (className) => {
    const expected = spike();
    const defaults = { Range: 16, Angle: 90, Face: normalFace('Front'), Shadows: false,
      Enabled: true, Brightness: 1, Color: { $type: 'Color3', value: [1, 1, 1] } };
    expected.instances.push({ id: `${lightParent}/lamp`, name: 'Lamp', className, parentId: lightParent, properties: defaults });
    const omitted = structuredClone(expected);
    delete omitted.instances.at(-1)!.properties;
    const defaultResult = compareBundles(expected, omitted);
    expect(defaultResult.errors).toEqual([]);
    for (const key of Object.keys(defaults)) expect(defaultResult.warnings.join()).toContain(`${key} hilang`);
    expected.instances.at(-1)!.properties = { Range: 8, Angle: 35, Face: normalFace('Bottom'), Shadows: true, Enabled: false };
    const nonDefaultResult = compareBundles(expected, omitted);
    for (const key of ['Range', 'Angle', 'Face', 'Shadows', 'Enabled']) {
      expect(nonDefaultResult.errors.join()).toContain(`${key} hilang`);
    }
  });

  it.skipIf(!hasTools)('Rojo + Lune menjaga properti non-default SpotLight dan SurfaceLight', async () => {
    const bundle = spike();
    for (const [i, className] of lightClasses.entries()) {
      bundle.instances.push({
        id: `${lightParent}/${className.toLowerCase()}`, name: className, className, parentId: lightParent,
        properties: { Range: i + 21, Angle: i + 34, Face: normalFace(i === 0 ? 'Right' : 'Bottom'), Shadows: true,
          Enabled: false, Brightness: 2.5, Color: { $type: 'Color3', value: [0.25, 0.5, 0.75] } },
      });
    }
    const { report } = await exportBundle(bundle, { format: 'rbxl', rojoPath, lunePath });
    expect(report.errors).toEqual([]);
    expect(report.instances).toBe(bundle.instances.length);
  }, 60_000);
});

describe('S4 round-trip efek (ADR-0049)', () => {
  it.skipIf(!hasTools)(
    'Rojo + Lune menjaga ParticleEmitter/Beam/Trail + sequence + Ref attachment',
    async () => {
      const bundle = structuredClone(
        particlesBeamsFixture) as unknown as PlaytestBundle;
      const { report } = await exportBundle(
        bundle, { format: 'rbxl', rojoPath, lunePath });
      expect(report.errors).toEqual([]);
      expect(report.instances).toBe(bundle.instances.length);
    }, 60_000);

  it.skipIf(!hasTools)(
    'Rojo + Lune menjaga Fire/Smoke/Sparkles preset (ADR-0056)',
    async () => {
      const bundle = structuredClone(
        fireSmokeSparklesFixture) as unknown as PlaytestBundle;
      const { report } = await exportBundle(
        bundle, { format: 'rbxl', rojoPath, lunePath });
      expect(report.errors).toEqual([]);
      expect(report.instances).toBe(bundle.instances.length);
    }, 60_000);

  it('Sparkles Color legacy dinormalisasi sebelum tulis proyek/diff/banding (Dot PR86 P2)', () => {
    const color3 = (value: number[]) => ({ $type: 'Color3', value });
    const withSparkles = (properties: Record<string, unknown>) => {
      const bundle = structuredClone(
        fireSmokeSparklesFixture) as unknown as PlaytestBundle;
      bundle.instances.find((i) => i.className === 'Sparkles')!
        .properties = properties;
      return bundle;
    };
    const legacy = withSparkles(
      { Enabled: true, TimeScale: 1, Color: color3([0, 1, 0]) });
    const canonical = withSparkles(
      { Enabled: true, TimeScale: 1, SparkleColor: color3([0, 1, 0]) });
    const dual = withSparkles({
      Enabled: true, TimeScale: 1,
      Color: color3([1, 0, 0]), SparkleColor: color3([0, 0, 1]),
    });
    const dualCanonical = withSparkles(
      { Enabled: true, TimeScale: 1, SparkleColor: color3([0, 0, 1]) });

    // Tulis proyek: legacy jadi SparkleColor; dual konflik
    // SparkleColor menang, Color tidak ikut tertulis.
    const sparklesProps = (bundle: PlaytestBundle) => {
      const workspace = JSON.parse(
        bundleToRojoProject(bundle).files.get('src/workspace.model.json')!);
      const find = (node: {
        ClassName: string;
        Properties?: Record<string, unknown>;
        Children?: unknown[];
      }): Record<string, unknown> | undefined => node.ClassName === 'Sparkles'
        ? node.Properties
        : (node.Children ?? [])
          .map((child) => find(child as typeof node)).find(Boolean);
      return find(workspace);
    };
    expect(sparklesProps(legacy)).toEqual(
      { Enabled: true, TimeScale: 1, SparkleColor: [0, 1, 0] });
    expect(sparklesProps(dual)).toEqual(
      { Enabled: true, TimeScale: 1, SparkleColor: [0, 0, 1] });
    // Input tidak dimutasi normalisasi.
    expect(dual.instances.find((i) => i.className === 'Sparkles')!
      .properties).toHaveProperty('Color');

    // Banding lawan reimpor kanonis exporter: tanpa mismatch
    // palsu, tapi beda warna nyata tetap error.
    expect(compareBundles(legacy, canonical))
      .toEqual({ errors: [], warnings: [] });
    expect(compareBundles(dual, dualCanonical))
      .toEqual({ errors: [], warnings: [] });
    expect(compareBundles(legacy, dualCanonical).errors.join())
      .toContain('SparkleColor berubah');

    // Diff ke place asli: legacy warna sama = tanpa update
    // (bukan tulis Color + reset SparkleColor ke default);
    // dual konflik hanya menulis SparkleColor kanonis.
    expect(diffBundles(canonical, legacy).updates).toEqual([]);
    expect(diffBundles(canonical, dual).updates).toEqual([{
      id: 'game/workspace/sparkle-pedestal/sparkles',
      properties: { SparkleColor: color3([0, 0, 1]) },
    }]);
  });

  it.skipIf(!hasTools)(
    'save-back asli Sparkles legacy-only + dual konflik: dibuka lagi warna kanonis, tanpa mismatch palsu',
    async () => {
      const color3 = (value: number[]) => ({ $type: 'Color3', value });
      const bundle = structuredClone(
        fireSmokeSparklesFixture) as unknown as PlaytestBundle;
      const legacy = bundle.instances
        .find((i) => i.className === 'Sparkles')!;
      legacy.properties = {
        Enabled: true, TimeScale: 1, Color: color3([0, 1, 0]),
      };
      bundle.instances.push({
        ...structuredClone(legacy),
        id: 'game/workspace/fire-pedestal/sparkles-konflik',
        name: 'KilauKonflik',
        parentId: 'game/workspace/fire-pedestal',
        properties: {
          Enabled: true, TimeScale: 1,
          Color: color3([1, 0, 0]), SparkleColor: color3([0, 0, 1]),
        },
      });
      const { bytes, report } = await exportBundle(
        bundle, { format: 'rbxl', rojoPath, lunePath });
      expect(report.errors).toEqual([]);
      expect(report.instances).toBe(bundle.instances.length);
      // Buka lagi .rbxl hasil save-back dengan Lune: warna
      // legacy hijau utuh, konflik biru (SparkleColor menang).
      const root = mkdtempSync(join(tmpdir(), 'roplay-sparkles-legacy-'));
      try {
        const placePath = join(root, 'out.rbxl');
        writeFileSync(placePath, bytes);
        const inspectPath = join(root, 'inspect.luau');
        writeFileSync(inspectPath, `
local fs = require("@lune/fs")
local roblox = require("@lune/roblox")
local game = roblox.deserializePlace(fs.readFile("${placePath}"))
for _, inst in game:GetDescendants() do
  if inst.ClassName == "Sparkles" then
    local c = inst.SparkleColor
    print(string.format("%s=%g,%g,%g", inst.Name, c.R, c.G, c.B))
  end
end
`);
        const inspected = execFileSync(
          lunePath, ['run', inspectPath], { encoding: 'utf8' });
        expect(inspected).toContain('Kilau=0,1,0');
        expect(inspected).toContain('KilauKonflik=0,0,1');
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 60_000);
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
      expect(report.warnings.join()).toContain('lossy-reconstruction');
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

  it.skipIf(!hasTools)(
    'diff ke place asli mempertahankan property luar allowlist + voxel Terrain',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'roplay-s4-diff-'));
      try {
        const { bytes } = await exportBundle(spike(), {
          format: 'rbxl', rojoPath, lunePath,
        });
        const originalPath = join(root, 'Spike.rbxl');
        writeFileSync(originalPath, bytes);
        // Suntik data yang TIDAK masuk bundle: CollisionGroup
        // (di luar allowlist exporter) + voxel Terrain asli
        // (SmoothGrid = encoding voxel material/occupancy;
        // pola run deterministik 8192 byte, hash-nya wajib
        // persis sama sebelum vs sesudah save-back).
        const injectPath = join(root, 'inject.luau');
        writeFileSync(injectPath, `
local fs = require("@lune/fs")
local roblox = require("@lune/roblox")
local game = roblox.deserializePlace(fs.readFile("${originalPath}"))
local coinpad = game.Workspace:FindFirstChild("CoinPad")
coinpad.CollisionGroup = "RoPlayCustom"
local terrain = roblox.Instance.new("Terrain")
terrain.Name = "Terrain"
local parts = {}
for i = 1, 8192 do parts[i] = string.char((i * 37 + math.floor(i / 64)) % 256) end
terrain.SmoothGrid = table.concat(parts)
terrain.Parent = game.Workspace
fs.writeFile("${originalPath}", roblox.serializePlace(game, false))
`);
        execFileSync(lunePath, ['run', injectPath]);
        // Hash voxel SEBELUM save-back (baca ulang dari file).
        const voxelHash = (path: string) => {
          const probe = join(root, 'voxel-probe.luau');
          writeFileSync(probe, `
local fs = require("@lune/fs")
local roblox = require("@lune/roblox")
local game = roblox.deserializePlace(fs.readFile("${path}"))
local terrain = game.Workspace:FindFirstChildOfClass("Terrain")
local grid = terrain.SmoothGrid
local sum = 0
for i = 1, #grid do sum = (sum * 31 + string.byte(grid, i)) % 4294967296 end
print(string.format("voxel=%d:%d", #grid, sum))
`);
          return execFileSync(lunePath, ['run', probe],
            { encoding: 'utf8' }).trim();
        };
        const voxelBefore = voxelHash(originalPath);
        expect(voxelBefore).toMatch(/^voxel=8192:\d+$/);
        // Bundle asli = hasil exporter Lune sesudah suntik:
        // Terrain ikut sebagai instance, CollisionGroup tidak.
        const originalJson = join(root, 'original.json');
        execFileSync(lunePath, [
          'run', join(process.cwd(), 'tools/exporter/export.luau'),
          '--', originalPath, originalJson,
          '--deterministic', '--game-name', 'SpikeGame',
        ]);
        const original = JSON.parse(
          new TextDecoder().decode(readFileSync(originalJson))) as PlaytestBundle;
        expect(original.instances.some(
          (i) => i.className === 'Terrain')).toBe(true);
        expect(JSON.stringify(original)).not.toContain('RoPlayCustom');
        const edited = structuredClone(original);
        const coinpad = edited.instances
          .find((i) => i.id === 'game/workspace/coinpad')!;
        (coinpad.properties!.CFrame as { value: { position: number[] } })
          .value.position = [7, 3, -2];
        edited.scripts[0]!.source += 'print("[S4-diff]")\n';
        const result = await exportBundleDiff(edited, {
          originalBundle: original,
          originalPlacePath: originalPath,
          lunePath,
        });
        expect(result.report.errors).toEqual([]);
        expect(result.report.preservedOriginalData).toBe(true);
        expect(result.report.diff).toEqual({
          creates: 0, updates: 2, deletes: 0,
        });
        const outPath = join(root, 'out.rbxl');
        writeFileSync(outPath, result.bytes);
        const inspectPath = join(root, 'inspect.luau');
        writeFileSync(inspectPath, `
local fs = require("@lune/fs")
local roblox = require("@lune/roblox")
local game = roblox.deserializePlace(fs.readFile("${outPath}"))
local coinpad = game.Workspace:FindFirstChild("CoinPad")
print("collision=" .. coinpad.CollisionGroup)
print("terrain=" .. tostring(game.Workspace:FindFirstChild("Terrain") ~= nil))
print("pos=" .. tostring(coinpad.CFrame.Position))
`);
        const inspected = execFileSync(
          lunePath, ['run', inspectPath], { encoding: 'utf8' });
        expect(inspected).toContain('collision=RoPlayCustom');
        expect(inspected).toContain('terrain=true');
        expect(inspected).toContain('pos=7, 3, -2');
        // Voxel Terrain SESUDAH save-back: byte persis sama.
        expect(voxelHash(outPath)).toBe(voxelBefore);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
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
    // Expected SHA basi: ditolak 409, source tidak ditimpa.
    await expect(saveBackToSource({
      sourceDir: root, place: 'Desa',
      bytes: new TextEncoder().encode('timpa-jahat'),
      expectedSourceSha256: '0'.repeat(64),
    })).rejects.toMatchObject({ status: 409 });
    expect(new TextDecoder().decode(readFileSync(join(root, 'Desa.rbxl'))))
      .toBe('rbxl-baru-2');
  });

  it('endpoint download + save + auth + verifikasi gagal tidak menulis', async () => {
    const root = mkdtempSync(join(tmpdir(), 'roplay-s4-server-'));
    const sourceDir = join(root, 'games');
    mkdirSync(sourceDir, { recursive: true });
    writeFileSync(join(sourceDir, 'Desa.rbxl'), 'lama');
    let failVerify = false;
    let runnerOpts: Record<string, unknown> | null = null;
    const app = createBundleServer({
      sourceDir,
      cacheDir: join(root, 'cache'),
      token: 'rahasia',
      exporter: async (_input: string, out: string) => {
        writeFileSync(out, JSON.stringify(spike()));
      },
      saveBackRunner: async (
        bundle: unknown,
        opts: { format: string; [key: string]: unknown },
      ) => {
        runnerOpts = opts;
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

    // Sesi Studio: fetch latest memberi bundleId + SHA source.
    const latest = await fetch(
      `${base}/api/bundles/latest?place=Desa`,
      { headers: { authorization: 'Bearer rahasia' } });
    expect(latest.status).toBe(200);
    const expectedBundleId = latest.headers.get('x-bundle-id')!;
    const expectedSourceSha256 = latest.headers.get('x-source-sha256')!;
    expect(expectedBundleId).toMatch(/^[a-f0-9]{64}$/);
    expect(expectedSourceSha256).toBe(
      createHash('sha256').update('lama').digest('hex'));
    await latest.text();

    // Save tanpa revisi sesi: 400, source utuh.
    expect((await post({
      place: 'Desa', format: 'rbxl', mode: 'save', bundle: spike(),
    }, 'rahasia')).status).toBe(400);
    // Save dengan SHA basi (source berubah eksternal): 409.
    const stale = await post({
      place: 'Desa', format: 'rbxl', mode: 'save', bundle: spike(),
      expectedBundleId, expectedSourceSha256: '0'.repeat(64),
    }, 'rahasia');
    expect(stale.status).toBe(409);
    expect(new TextDecoder().decode(readFileSync(join(sourceDir, 'Desa.rbxl'))))
      .toBe('lama');

    // Verifikasi gagal: 422 + source tidak disentuh.
    failVerify = true;
    const failed = await post({
      place: 'Desa', format: 'rbxl', mode: 'save', bundle: spike(),
      expectedBundleId, expectedSourceSha256,
    }, 'rahasia');
    expect(failed.status).toBe(422);
    expect((await failed.json()).errors).toEqual(['CoinPad berubah']);
    expect(new TextDecoder().decode(readFileSync(join(sourceDir, 'Desa.rbxl'))))
      .toBe('lama');
    failVerify = false;

    const save = await post({
      place: 'Desa', format: 'rbxl', mode: 'save', bundle: spike(),
      expectedBundleId, expectedSourceSha256,
    }, 'rahasia');
    expect(save.status).toBe(200);
    const saveReport = await save.json();
    expect(saveReport.savedFile).toBe('Desa.rbxl');
    expect(saveReport.backups).toHaveLength(1);
    expect(new TextDecoder().decode(readFileSync(join(sourceDir, 'Desa.rbxl'))))
      .toBe('hasil-rbxl');
    // Runner save menerima bundle asli cache + path place asli
    // untuk diff, bukan rekonstruksi bundle edit.
    expect(runnerOpts).toMatchObject({
      mode: 'save', expectedBundleId, expectedSourceSha256,
    });
    expect((runnerOpts!.originalBundle as PlaytestBundle)
      .instances.length).toBe(20);
    expect(String(runnerOpts!.sourcePath)).toContain('Desa.rbxl');

    // Source berubah eksternal sesudah sesi: save berikutnya
    // dengan revisi lama ditolak 409, file eksternal utuh.
    writeFileSync(join(sourceDir, 'Desa.rbxl'), 'edit-eksternal');
    const staleAfterExternal = await post({
      place: 'Desa', format: 'rbxl', mode: 'save', bundle: spike(),
      expectedBundleId, expectedSourceSha256,
    }, 'rahasia');
    expect(staleAfterExternal.status).toBe(409);
    expect(new TextDecoder().decode(readFileSync(join(sourceDir, 'Desa.rbxl'))))
      .toBe('edit-eksternal');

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

    // Save tanpa revisi sesi ditolak client sebelum request.
    await expect(requestSaveBack({
      serverBase: 'http://x', place: 'Desa', format: 'rbxl',
      mode: 'save', bundle: spike(), fetchFn: downloadFetch,
    })).rejects.toThrow('revisi source sesi Studio');
    // Save mengirim expectedBundleId + expectedSourceSha256.
    let sentBody: Record<string, unknown> = {};
    const saveFetch = (async (_url: string, init: { body: string }) => {
      sentBody = JSON.parse(init.body);
      return new Response(JSON.stringify({
        format: 'rbxl', gameName: 'Desa', instances: 20,
        scripts: 2, warnings: [], errors: [],
        savedFile: 'Desa.rbxl', backups: [],
      }));
    }) as unknown as typeof fetch;
    const saved = await requestSaveBack({
      serverBase: 'http://x', place: 'Desa', format: 'rbxl',
      mode: 'save', bundle: spike(), fetchFn: saveFetch,
      expectedBundleId: 'a'.repeat(64),
      expectedSourceSha256: 'b'.repeat(64),
    });
    expect(saved.kind).toBe('save');
    expect(sentBody.expectedBundleId).toBe('a'.repeat(64));
    expect(sentBody.expectedSourceSha256).toBe('b'.repeat(64));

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
      expectedBundleId: 'a'.repeat(64),
      expectedSourceSha256: 'b'.repeat(64),
    })).rejects.toThrow('CoinPad CFrame berubah');
  });
});
