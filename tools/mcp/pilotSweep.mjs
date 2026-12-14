import { IMAGE_CONTRACT_VERSION, typedExtents, typedPosition } from './roplayMcp.mjs';

const ZONES = 'game/workspace/tamannusantara/map/zones';
const IDENTITY = ['Aceh', 'SumateraUtara'];
export const PILOT_TARGETS = Object.freeze({
  Bali: `${ZONES}/anjunganbali`,
  SumateraBarat: `${ZONES}/anjungansumaterabarat`,
  KeretaGantung: `${ZONES}/keretagantung`,
  Aceh: `${ZONES}/anjunganaceh`,
  SumateraUtara: `${ZONES}/anjungansumaterautara`,
});
const byIdOrder = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

// targets maps gate keys to exact IDs; names are never a fallback.
export function buildManifest(bundle, targets) {
  const byId = new Map();
  const children = new Map();
  for (const inst of bundle.instances) {
    if (byId.has(inst.id)) throw new Error(`Duplicate instance ID: ${inst.id}`);
    byId.set(inst.id, inst);
    if (!children.has(inst.parentId)) children.set(inst.parentId, []);
    children.get(inst.parentId).push(inst);
  }
  return { targets: Object.entries(targets).map(([key, id]) => {
    const root = byId.get(id);
    if (!root) {
      const matches = bundle.instances.filter((inst) => inst.name === id).sort(byIdOrder);
      if (matches.length > 1) {
        throw new Error(`Ambiguous name ${id}: ${matches.map((inst) => inst.id).join(', ')}`);
      }
      throw new Error(`Missing exact target ID: ${id}`);
    }
    const stack = [root];
    const seen = new Set();
    const labelRoots = [];
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    while (stack.length) {
      const inst = stack.pop();
      if (seen.has(inst.id)) continue;
      seen.add(inst.id);
      if (inst.className === 'SurfaceGui' || inst.className === 'BillboardGui') {
        const ref = inst.properties?.Adornee;
        labelRoots.push({ id: inst.id, className: inst.className,
          adorneeId: ref?.$type === 'Ref' && typeof ref.value === 'string' ? ref.value : null });
      }
      const pos = typedPosition(inst);
      if (pos) {
        const extent = typedExtents(inst);
        for (let a = 0; a < 3; a++) {
          min[a] = Math.min(min[a], pos[a] - extent[a]);
          max[a] = Math.max(max[a], pos[a] + extent[a]);
        }
      }
      stack.push(...(children.get(inst.id) ?? []));
    }
    // Station 2 is the pilot's representative view; the three station signs
    // are hundreds of studs apart, so averaging their positions won't frame one.
    const stationLabel = key === 'KeretaGantung'
      && labelRoots.find((label) => label.id === `${id}/papanstasiun2/surfacegui`);
    const stationAdornee = stationLabel
      && byId.get(stationLabel.adorneeId ?? byId.get(stationLabel.id)?.parentId);
    return { key, id, name: root.name, descendantCount: seen.size - 1,
      ...(stationAdornee ? { stationAnchor: typedPosition(stationAdornee) } : {}),
      labelRoots: labelRoots.sort(byIdOrder),
      bounds: [...min, ...max].every(Number.isFinite) ? { min, max } : null };
  }) };
}

// Look from the signed side of each site, with an oblique offset.
const AZIMUTH_DEG = { Bali: -162, SumateraBarat: 51, KeretaGantung: -16,
  Aceh: 48, SumateraUtara: 108 };

function pilotCamera({ key, bounds, stationAnchor }) {
  if (!bounds && !stationAnchor) return {};
  // Aim partway into the station, not directly at the sign in front of it.
  const lookAt = stationAnchor
    ? [stationAnchor[0] - 27, stationAnchor[1] + 10, stationAnchor[2] - 8]
    : bounds.min.map((min, i) => (min + bounds.max[i]) / 2);
  const distance = stationAnchor ? 62 : Math.min(140,
    Math.max(8, ...bounds.min.map((min, i) => bounds.max[i] - min)) * 0.72);
  const azimuth = (AZIMUTH_DEG[key] ?? 20) * Math.PI / 180;
  const elevation = 26 * Math.PI / 180;
  const horizontal = distance * Math.cos(elevation);
  const camera = [lookAt[0] + horizontal * Math.sin(azimuth),
    lookAt[1] + distance * Math.sin(elevation), lookAt[2] + horizontal * Math.cos(azimuth)];
  return { camera, lookAt, fov: stationAnchor ? 66 : 58 };
}

function targetShots(target) {
  const { key, id } = target;
  const name = key.toLowerCase(); // Match MCP's normalized shot names.
  const framing = pilotCamera(target);
  const labels = { name: `${name}-labels`, targetPath: id, ...framing,
    mode: 'clean-labels', billboards: 'target' };
  return IDENTITY.includes(key) ? [labels] : [
    { name: `${name}-geometry`, targetPath: id, ...framing,
      mode: 'clean-geometry', billboards: 'off' },
    labels,
  ];
}

export function pilotShots(manifest) {
  return manifest.targets.flatMap(targetShots);
}

export function sweepManifest(bundle) {
  const roots = bundle.instances.filter((inst) => inst.parentId === ZONES
    && inst.className === 'Folder' && inst.name.startsWith('Anjungan')).sort(byIdOrder);
  const ids = roots.map((inst) => inst.id);
  const expectedCount = 33;
  if (ids.length !== expectedCount) {
    throw new Error(`Sweep expected ${expectedCount}, found ${ids.length}: ${JSON.stringify(ids)}`);
  }
  return { expectedCount, count: ids.length,
    ...buildManifest(bundle, Object.fromEntries(ids.map((id) => [id, id]))) };
}

export function evaluatePilot(index, manifest) {
  const shots = pilotShots(manifest);
  const reasons = [];
  for (const key of Object.keys(PILOT_TARGETS)) {
    const entries = manifest.targets.filter((t) => t.key === key);
    if (entries.length !== 1 || entries[0].id !== PILOT_TARGETS[key]) {
      reasons.push(`${key}: invalid manifest identity`);
    }
  }
  if (manifest.targets.length !== Object.keys(PILOT_TARGETS).length) {
    reasons.push('Unexpected manifest target count');
  }
  for (const row of index) {
    if (!shots.some((shot) => shot.name === row?.name)) reasons.push('Unexpected capture row');
  }
  const targets = manifest.targets.map((target) => {
    const results = targetShots(target).map((shot) => {
        const matches = index.filter((row) => row?.name === shot.name);
        const failures = [];
        if (matches.length !== 1) {
          failures.push(matches.length ? 'Duplicate shot' : 'Missing shot');
        } else {
          const [row] = matches;
          const image = row.image;
          if (row.target?.id !== shot.targetPath) failures.push('Wrong target ID');
          const expectedFilter = shot.billboards === 'off' ? false : shot.billboards;
          if (row.mode !== shot.mode || image?.mode !== shot.mode
            || row.billboards !== expectedFilter) failures.push('Wrong capture mode or label filter');
          if (image?.scriptErrorCount !== 0) failures.push('Script error count must be zero');
          if (image?.schemaVersion !== IMAGE_CONTRACT_VERSION
            || image.mimeType !== 'image/webp' || typeof image.sha256 !== 'string'
            || !/^[a-f0-9]{64}$/.test(image.sha256)
            || ![image.width, image.height, image.byteSize].every((n) => Number.isSafeInteger(n) && n > 0)
            || row.bytes !== image.byteSize) failures.push('Missing image evidence or invalid metadata');
          const visible = row.overlap?.visible;
          if (!Number.isSafeInteger(visible) || visible < 0
            || (shot.mode === 'clean-geometry' && visible !== 0)
            || (shot.mode === 'clean-labels' && target.labelRoots.length > 0 && visible === 0)) {
            failures.push('Unexpected or missing visible label count');
          }
        }
        return { name: shot.name, pass: failures.length === 0, reasons: failures };
      });
    return { key: target.key, id: target.id, pass: target.id === PILOT_TARGETS[target.key]
      && results.length > 0 && results.every((shot) => shot.pass), shots: results };
  });
  return { pass: reasons.length === 0 && targets.every((target) => target.pass), reasons, targets };
}
