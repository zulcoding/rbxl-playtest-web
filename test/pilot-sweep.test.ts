import { describe, expect, it } from 'vitest';
import { buildManifest, evaluatePilot, PILOT_TARGETS, pilotShots, sweepManifest } from '../tools/mcp/pilotSweep.mjs';

const instances = Object.entries(PILOT_TARGETS).map(([name, id]) => ({
  name, id, className: 'Folder', parentId: id.slice(0, id.lastIndexOf('/')),
}));
const part = { id: 'part', name: 'Part', className: 'Part', parentId: PILOT_TARGETS.Bali,
  properties: { CFrame: { $type: 'CFrame', value: { position: [1, 2, 3] } },
    Size: { $type: 'Vector3', value: [2, 2, 2] } } };
const label = { id: 'label', name: 'Label', className: 'SurfaceGui', parentId: part.id,
  properties: { Adornee: { $type: 'Ref', value: part.id } } };
const bundle = { instances: [...instances, part, label] };
const manifest = buildManifest(bundle, PILOT_TARGETS);

function captureIndex() {
  return pilotShots(manifest).map((shot) => ({
    name: shot.name, target: { id: shot.targetPath }, mode: shot.mode,
    billboards: shot.billboards === 'off' ? false : shot.billboards,
    bytes: 100, overlap: { visible: shot.name === 'bali-labels' ? 1 : 0 },
    image: { schemaVersion: 1, mimeType: 'image/webp', width: 800, height: 450,
      byteSize: 100, sha256: 'a'.repeat(64), scriptErrorCount: 0, mode: shot.mode },
  }));
}

describe('pilot and sweep gates', () => {
  it('uses exact IDs even if names duplicate and records subtree evidence', () => {
    const duplicate = { ...instances[0]!, id: 'other-bali' };
    const data = { instances: [...bundle.instances, duplicate] };
    expect(buildManifest(data, { Bali: PILOT_TARGETS.Bali }).targets[0]).toMatchObject({
      id: PILOT_TARGETS.Bali, descendantCount: 2,
      labelRoots: [{ id: 'label', className: 'SurfaceGui', adorneeId: 'part' }],
      bounds: { min: [0, 1, 2], max: [2, 3, 4] },
    });
    expect(manifest.targets.find((t) => t.key === 'Aceh')?.bounds).toBeNull();
    expect(() => buildManifest(data, { Bali: 'Bali' })).toThrow(/Ambiguous name/);
  });

  it('rejects missing IDs, unique names and duplicate instance IDs', () => {
    for (const id of ['missing', 'Bali']) {
      expect(() => buildManifest(bundle, { Bali: id })).toThrow(/Missing exact target ID/);
    }
    expect(() => buildManifest({ instances: [...bundle.instances, part] }, PILOT_TARGETS))
      .toThrow(/Duplicate instance ID/);
  });

  it('shares an oblique close camera and caps distance for oversized bounds', () => {
    const [bali] = manifest.targets;
    const bounded = (span: number) => pilotShots({ targets: [{ ...bali!,
      bounds: { min: [0, 0, 0], max: [span, 10, 20] } }] });
    for (const [span, expected] of [[100, 72], [1000, 140]] as const) {
      const [geometry, labels] = bounded(span);
      expect(labels).toMatchObject({ camera: geometry!.camera,
        lookAt: geometry!.lookAt, fov: geometry!.fov });
      const [x, y, z] = labels!.camera!.map((v, i) => v - labels!.lookAt![i]!) as [number, number, number];
      const distance = Math.hypot(x, y, z);
      expect(distance).toBeCloseTo(expected);
      expect(Math.asin(y / distance) * 180 / Math.PI).toBeCloseTo(26);
      expect(Math.abs(x)).toBeGreaterThan(0);
      expect(z).toBeLessThan(0);
    }
  });

  it('frames KeretaGantung from its station label Adornee or parent, not cable bounds', () => {
    const id = PILOT_TARGETS.KeretaGantung;
    const sign = { ...part, id: `${id}/papanstasiun2`, parentId: id };
    const cable = { ...part, id: 'cable', parentId: id, properties: {
      ...part.properties, Size: { $type: 'Vector3', value: [2000, 2, 2] },
    } };
    for (const explicit of [false, true]) {
      const stationLabel = { ...label, id: `${sign.id}/surfacegui`,
        parentId: explicit ? id : sign.id,
        properties: explicit ? { Adornee: { $type: 'Ref', value: sign.id } } : {} };
      const data = { instances: [...instances, sign, stationLabel] };
      const target = { KeretaGantung: id };
      const baseline = buildManifest(data, target);
      const outlier = buildManifest({ instances: [...data.instances, cable] }, target);
      expect(outlier.targets[0]!.stationAnchor).toEqual([1, 2, 3]);
      expect(outlier.targets[0]!.bounds).not.toEqual(baseline.targets[0]!.bounds);
      expect(pilotShots(outlier)).toEqual(pilotShots(baseline));
      const [geometry] = pilotShots(outlier);
      expect(geometry!.lookAt).toEqual([-26, 12, -5]);
      expect(Math.hypot(...geometry!.camera!.map((v, i) => v - geometry!.lookAt![i]!)))
        .toBeCloseTo(62);
    }
  });

  it('evaluates eight shots and keeps Aceh and Sumut distinct', () => {
    const index = captureIndex();
    expect(index).toHaveLength(8);
    expect(index.find((row) => row.name === 'aceh-labels')?.target.id).toBe(PILOT_TARGETS.Aceh);
    expect(PILOT_TARGETS.Aceh).not.toBe(PILOT_TARGETS.SumateraUtara);
    expect(evaluatePilot(index, manifest).pass).toBe(true);
    const alias = buildManifest(bundle, { ...PILOT_TARGETS, Aceh: PILOT_TARGETS.SumateraUtara });
    expect(evaluatePilot(index, alias).reasons).toContain('Aceh: invalid manifest identity');
  });

  it('rejects wrong targets, metadata-only rows and script errors', () => {
    const index = captureIndex();
    const aceh = index.find((row) => row.name === 'aceh-labels')!;
    aceh.target.id = PILOT_TARGETS.SumateraUtara;
    const [first, second, ...rest] = index;
    const verdict = evaluatePilot([
      { ...first, bytes: undefined },
      { ...second, image: { ...second!.image, scriptErrorCount: 1 } }, ...rest,
    ], manifest);
    expect(verdict.pass).toBe(false);
    expect(verdict.targets.flatMap((t) => t.shots.flatMap((s) => s.reasons))).toEqual([
      'Missing image evidence or invalid metadata', 'Script error count must be zero', 'Wrong target ID',
    ]);
  });

  it('rejects bad modes, hashes, label counts and duplicate or missing rows', () => {
    const [first, second, third, ...rest] = captureIndex();
    const verdict = evaluatePilot([
      { ...first, mode: 'clean-labels', overlap: { visible: 1 } },
      { ...second, image: { ...second!.image, sha256: 'bad' }, overlap: { visible: 0 } },
      third, third, ...rest.slice(1),
    ], manifest);
    expect(verdict.pass).toBe(false);
    expect(verdict.targets.flatMap((t) => t.shots.flatMap((s) => s.reasons))).toEqual([
      'Wrong capture mode or label filter', 'Unexpected or missing visible label count',
      'Missing image evidence or invalid metadata', 'Unexpected or missing visible label count',
      'Duplicate shot', 'Missing shot',
    ]);
  });

  it('discovers only direct Anjungan folders, sorts by ID and reports actual count on drift', () => {
    const zones = instances[0]!.parentId;
    const roots = Array.from({ length: 33 }, (_, i) => ({
      id: `${zones}/anjungan${i}`, name: `Anjungan${i}`, parentId: zones, className: 'Folder',
    }));
    const scan = sweepManifest({ instances: [
      ...roots.slice().reverse(), { ...roots[0]!, id: 'nested', parentId: roots[1]!.id },
      { ...roots[0]!, id: 'model', className: 'Model' },
    ] });
    expect(scan.count).toBe(33);
    expect(scan.targets.map((t) => t.id)).toEqual(roots.map((x) => x.id).sort());
    expect(() => sweepManifest({ instances: roots.slice(1) }))
      .toThrow(/expected 33, found 32: .*\/anjungan1/);
  });
});
