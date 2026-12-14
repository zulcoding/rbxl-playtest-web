import { describe, expect, it } from 'vitest';
import { buildFrozenManifest, buildManifest, evaluatePilot, PILOT_TARGETS, pilotShots,
  sweepManifest, verifyFrozenManifest } from '../tools/mcp/pilotSweep.mjs';

const zones = PILOT_TARGETS.Bali.slice(0, PILOT_TARGETS.Bali.lastIndexOf('/'));
const ancestors = zones.split('/').map((name, i, segments) => ({ name, className: 'Folder',
  id: segments.slice(0, i + 1).join('/'), parentId: i ? segments.slice(0, i).join('/') : null }));
const instances = Object.entries(PILOT_TARGETS).map(([key, id]) => ({
  name: key === 'KeretaGantung' ? key : `Anjungan${key}`, id, className: 'Folder', parentId: zones,
}));
const part = { id: `${PILOT_TARGETS.Bali}/part`, name: 'Part', className: 'Part', parentId: PILOT_TARGETS.Bali,
  properties: { CFrame: { $type: 'CFrame', value: { position: [1, 2, 3] } },
    Size: { $type: 'Vector3', value: [2, 2, 2] } } };
const label = { id: `${part.id}/label`, name: 'Label', className: 'SurfaceGui', parentId: part.id,
  properties: { Adornee: { $type: 'Ref', value: part.id } } };
function evidence(id: string) {
  const partId = `${id}/part`;
  return [{ ...part, id: partId, parentId: id }, { ...label, id: `${partId}/label`, parentId: partId,
    properties: { Adornee: { $type: 'Ref', value: partId } } }];
}
const bundle = { instances: [...ancestors, ...instances, ...instances.flatMap(({ id }) => evidence(id))] };
const roots = Array.from({ length: 33 }, (_, i) => ({
  id: `${zones}/anjungan${i}`, name: `Anjungan${i}`, parentId: zones, className: 'Folder',
}));
const sweepBundle = { instances: [...ancestors, ...roots, ...roots.flatMap(({ id }) => evidence(id))] };
const manifest = buildManifest(bundle, PILOT_TARGETS);

function captureIndex() {
  return pilotShots(manifest).map((shot) => {
    const { id, name, className, descendantCount, labelRoots } = manifest.targets.find((t) => t.id === shot.targetPath)!;
    const labels = shot.mode === 'clean-labels' ? labelRoots.map(({ id }) => ({ id })) : [];
    return {
      name: shot.name, target: { id, name, className, descendantCount: descendantCount + 1 }, mode: shot.mode,
      camera: shot.camera, lookAt: shot.lookAt, fov: shot.fov,
      billboards: shot.billboards === 'off' ? false : shot.billboards,
      bytes: 100, overlap: { visible: labels.length, labels, total: labels.length, moved: 0, overlaps: [] },
      image: { schemaVersion: 1, mimeType: 'image/webp', width: 800, height: 450,
        byteSize: 100, sha256: 'a'.repeat(64), scriptErrorCount: 0, mode: shot.mode,
        camera: { position: shot.camera, lookAt: shot.lookAt, fov: shot.fov },
        viewport: { width: 800, height: 450 }, place: 'pilot-test', renderMs: 10, buildSha: 'b'.repeat(40) },
    };
  });
}

type CaptureRow = ReturnType<typeof captureIndex>[number];

describe('pilot and sweep gates', () => {
  it('uses exact IDs even if names duplicate and records subtree evidence', () => {
    const duplicate = { ...instances[0]!, id: 'other-bali' };
    const data = { instances: [...bundle.instances, duplicate] };
    expect(buildManifest(data, { Bali: PILOT_TARGETS.Bali }).targets[0]).toMatchObject({
      id: PILOT_TARGETS.Bali, descendantCount: 2,
      labelRoots: [{ id: label.id, className: 'SurfaceGui', adorneeId: part.id }],
      bounds: { min: [0, 1, 2], max: [2, 3, 4] },
    });
    expect(() => buildManifest(data, { Bali: 'AnjunganBali' })).toThrow(/Ambiguous name/);
  });

  it('rejects missing IDs, unique names and duplicate instance IDs', () => {
    for (const id of ['missing', 'AnjunganBali']) {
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
      const data = { instances: [...ancestors, ...instances, sign, stationLabel] };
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
    const alias = structuredClone(manifest);
    alias.targets.find((t) => t.key === 'Aceh')!.id = PILOT_TARGETS.SumateraUtara;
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
      'Wrong capture mode or label filter', 'Unexpected or missing visible label proof',
      'Missing image evidence or invalid metadata', 'Unexpected or missing visible label proof',
      'Duplicate shot', 'Missing shot',
    ]);
  });

  it.each([
    [{ parentId: 'missing' }, /Dangling parent/],
    [{ parentId: `${PILOT_TARGETS.Bali}/part` }, /Parent cycle/],
    [{ name: 'Bali' }, /invalid target identity/],
    [{ className: 'Model' }, /invalid target identity/],
    [{ parentId: 'game' }, /invalid target identity/],
    [{ name: '' }, /Invalid bundle instance/],
    [{ parentId: 1 }, /Invalid bundle instance/],
  ] as const)('rejects invalid bundle root patch %j', (patch, error) => {
    const data = { instances: bundle.instances.map((inst) => inst.id === PILOT_TARGETS.Bali
      ? { ...inst, ...patch } : inst) };
    expect(() => buildManifest(data as typeof bundle, PILOT_TARGETS)).toThrow(error);
  });

  it('rejects malformed bundles and duplicate target IDs', () => {
    expect(() => buildManifest(null as unknown as typeof bundle, PILOT_TARGETS)).toThrow(/Invalid bundle/);
    expect(() => buildManifest(bundle, { Bali: PILOT_TARGETS.Bali, other: PILOT_TARGETS.Bali }))
      .toThrow(/Duplicate target ID/);
  });

  it.each([
    ['missing', /Missing label Adornee/],
    [`${PILOT_TARGETS.Aceh}/part`, /Adornee outside target subtree/],
  ] as const)('rejects invalid label Adornee %s', (value, error) => {
    const data = { instances: bundle.instances.map((inst) => inst.id === label.id
      ? { ...label, properties: { Adornee: { $type: 'Ref', value } } } : inst) };
    expect(() => buildManifest(data, PILOT_TARGETS)).toThrow(error);
  });

  it.each([
    [{ name: 'Anjungan0' }, /Duplicate sweep root name/],
    [{ name: 'AnjunganWrong' }, /Sweep root ID\/name mismatch/],
  ] as const)('rejects invalid sweep identity %j', (patch, error) => {
    expect(() => sweepManifest({ instances: sweepBundle.instances.map((inst) =>
      inst.id === roots[1]!.id ? { ...inst, ...patch } : inst) })).toThrow(error);
  });

  it('requires labels and bounds on every sweep root', () => {
    const [part, label] = evidence(roots[0]!.id);
    expect(() => sweepManifest({ instances: sweepBundle.instances.filter((i) => i.id !== label!.id) }))
      .toThrow(/missing labels or bounds/);
    expect(() => sweepManifest({ instances: sweepBundle.instances.map((i) => i.id === part!.id
      ? { ...i, properties: {} } : i) })).toThrow(/missing labels or bounds/);
  });

  it('verifies exact frozen inventories independently of object key order', () => {
    const hash = 'a'.repeat(64);
    const frozen = buildFrozenManifest(bundle, hash);
    expect(frozen.sweepError).toMatch(/expected 33, found 4/);
    expect(() => verifyFrozenManifest(Object.fromEntries(Object.entries(frozen).reverse()), bundle, hash))
      .not.toThrow();
    const swapped = structuredClone(frozen);
    const aceh = swapped.pilot.targets.find((t) => t.key === 'Aceh')!;
    const sumut = swapped.pilot.targets.find((t) => t.key === 'SumateraUtara')!;
    [aceh.id, sumut.id] = [sumut.id, aceh.id];
    for (const tampered of [swapped, { ...frozen, instanceCount: 1 }, { ...frozen, extra: true },
      { ...frozen, sweepError: 'wrong' }, { ...frozen, sweep: {} }]) {
      expect(() => verifyFrozenManifest(tampered, bundle, hash)).toThrow(/inventory mismatch/);
    }
    expect(() => verifyFrozenManifest(frozen, bundle, 'b'.repeat(64))).toThrow(/hash mismatch/);
    const complete = { instances: [...bundle.instances, ...sweepBundle.instances.filter((i) =>
      !ancestors.some((ancestor) => ancestor.id === i.id) && !roots.slice(0, 4).some((root) =>
        i.id === root.id || i.id.startsWith(`${root.id}/`)))] };
    const success = buildFrozenManifest(complete, hash);
    expect(success.sweep?.count).toBe(33);
    expect(() => verifyFrozenManifest(success, complete, hash)).not.toThrow();
    expect(() => verifyFrozenManifest({ ...success, sweepError: 'unexpected' }, complete, hash))
      .toThrow(/inventory mismatch/);
  });

  it.each([
    ['wrong target label', (row: CaptureRow) => { row.overlap.labels[0]!.id = `${PILOT_TARGETS.SumateraUtara}/part/label`; }],
    ['visible mismatch', (row: CaptureRow) => { row.overlap.visible = 2; }],
    ['duplicate label', (row: CaptureRow) => { row.overlap.labels.push(row.overlap.labels[0]!); row.overlap.visible++; }],
    ['image camera', (row: CaptureRow) => { row.image.camera.position = [1, 2, 3]; }],
    ['viewport', (row: CaptureRow) => { row.image.viewport.width = 100; }],
    ['place', (row: CaptureRow) => { row.image.place = ''; }],
    ['build SHA', (row: CaptureRow) => { row.image.buildSha = 'latest'; }],
    ['render time', (row: CaptureRow) => { row.image.renderMs = -1; }],
    ['row camera', (row: CaptureRow) => { row.fov = 30; }],
    ['row target name', (row: CaptureRow) => { row.target.name = 'AnjunganSumateraUtara'; }],
    ['row descendant count', (row: CaptureRow) => { row.target.descendantCount--; }],
  ] as const)('rejects bad capture proof: %s', (_case, tamper) => {
    const index = captureIndex();
    tamper(index.find((row) => row.name === 'aceh-labels')!);
    expect(evaluatePilot(index, manifest).pass).toBe(false);
  });

  it('rejects non-array indexes, extra rows and geometry with a visible label', () => {
    const index = captureIndex();
    expect(evaluatePilot({ ...index }, manifest).pass).toBe(false);
    expect(evaluatePilot([...index, { name: 'unknown' }], manifest).reasons).toContain('Unexpected capture row');
    index[0]!.overlap = { ...index[1]!.overlap };
    expect(evaluatePilot(index, manifest).targets[0]?.shots[0]?.reasons)
      .toContain('Unexpected or missing visible label proof');
  });

  it('rejects invalid manifest bounds, ancestry and label inventories', () => {
    const bali = manifest.targets[0]!;
    for (const patch of [{ bounds: { min: [3, 0, 0], max: [2, 4, 4] } },
      { parentId: 'game' }, { labelRoots: [] }, { labelRoots: [bali.labelRoots[0]!, bali.labelRoots[0]!] },
      { labelRoots: [{ ...bali.labelRoots[0]!, adorneeId: 'game' }] }, { descendantCount: -1 }]) {
      expect(evaluatePilot(captureIndex(), { targets: [{ ...bali, ...patch }, ...manifest.targets.slice(1)] }).pass)
        .toBe(false);
    }
  });

  it('discovers only direct Anjungan folders, sorts by ID and reports actual count on drift', () => {
    const scan = sweepManifest({ instances: [
      ...sweepBundle.instances.slice().reverse(), { ...roots[0]!, id: 'nested', parentId: roots[1]!.id },
      { ...roots[0]!, id: 'model', className: 'Model' },
    ] });
    expect(scan.count).toBe(33);
    expect(scan.targets.map((t) => t.id)).toEqual(roots.map((x) => x.id).sort());
    expect(() => sweepManifest({ instances: [...ancestors, ...roots.slice(1)] }))
      .toThrow(/expected 33, found 32: .*\/anjungan1/);
  });
});
