import { CAPTURE_DEFAULT, IMAGE_CONTRACT_VERSION, typedExtents, typedPosition } from './roplayMcp.mjs';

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

const PILOT_NAMES = Object.freeze({ Bali: 'AnjunganBali', SumateraBarat: 'AnjunganSumateraBarat',
  KeretaGantung: 'KeretaGantung', Aceh: 'AnjunganAceh', SumateraUtara: 'AnjunganSumateraUtara' });
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonEmpty = (value) => typeof value === 'string' && value.trim().length > 0;
const count = (n) => Number.isSafeInteger(n) && n >= 0;
const vec3 = (v) => Array.isArray(v) && v.length === 3 && [...v].every(Number.isFinite);
const validBounds = (b) => vec3(b?.min) && vec3(b?.max) && b.min.every((n, i) => n <= b.max[i]);
const inSubtree = (id, root) => nonEmpty(id) && id.startsWith(`${root}/`) && id.length > root.length + 1;
const isRoot = (inst) => inst.className === 'Folder' && inst.parentId === ZONES;
const matchesPilot = (key, inst) => isRoot(inst) && inst.id === PILOT_TARGETS[key]
  && inst.name === PILOT_NAMES[key];

function inventory(bundle) {
  if (!isObject(bundle) || !Array.isArray(bundle.instances)) throw new Error('Invalid bundle instances');
  const byId = new Map();
  const children = new Map();
  for (const inst of bundle.instances) {
    if (!isObject(inst) || ![inst.id, inst.name, inst.className].every(nonEmpty)
      || (inst.parentId != null && typeof inst.parentId !== 'string')) {
      throw new Error('Invalid bundle instance');
    }
    if (byId.has(inst.id)) throw new Error(`Duplicate instance ID: ${inst.id}`);
    byId.set(inst.id, inst);
    if (!children.has(inst.parentId)) children.set(inst.parentId, []);
    children.get(inst.parentId).push(inst);
  }
  const checked = new Set();
  for (const inst of byId.values()) {
    const path = new Set();
    for (let id = inst.id; id != null && !checked.has(id); id = byId.get(id).parentId) {
      if (!byId.has(id)) throw new Error(`Dangling parent ID: ${id}`);
      if (path.has(id)) throw new Error(`Parent cycle at: ${id}`);
      path.add(id);
    }
    for (const id of path) checked.add(id);
  }
  return { byId, children };
}

// Targets map gate keys to exact IDs; names are never a fallback.
export function buildManifest(bundle, targets) {
  return buildTargets(inventory(bundle), targets);
}

function buildTargets({ byId, children }, targets) {
  const ids = new Set();
  return { targets: Object.entries(targets).map(([key, id]) => {
    if (ids.has(id)) throw new Error(`Duplicate target ID: ${id}`);
    ids.add(id);
    const root = byId.get(id);
    if (!root) {
      const matches = [...byId.values()].filter((inst) => inst.name === id).sort(byIdOrder);
      if (matches.length > 1) {
        throw new Error(`Ambiguous name ${id}: ${matches.map((inst) => inst.id).join(', ')}`);
      }
      throw new Error(`Missing exact target ID: ${id}`);
    }
    if (!isRoot(root) || (Object.hasOwn(PILOT_TARGETS, key) && !matchesPilot(key, root))) {
      throw new Error(`${key}: invalid target identity`);
    }
    const stack = [root];
    const seen = new Set();
    const labelRoots = [];
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    while (stack.length) {
      const inst = stack.pop();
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
    for (const { id: labelId, adorneeId } of labelRoots) {
      if (!inSubtree(labelId, id)) throw new Error(`Label ID outside target subtree: ${labelId}`);
      if (adorneeId !== null) {
        if (!byId.has(adorneeId)) throw new Error(`Missing label Adornee: ${adorneeId}`);
        if (!seen.has(adorneeId) || !inSubtree(adorneeId, id)) {
          throw new Error(`Label Adornee outside target subtree: ${adorneeId}`);
        }
      }
    }
    // Station 2 is the pilot's representative view; the three station signs
    // are hundreds of studs apart, so averaging their positions won't frame one.
    const stationLabel = key === 'KeretaGantung'
      && labelRoots.find((label) => label.id === `${id}/papanstasiun2/surfacegui`);
    const stationAdornee = stationLabel
      && byId.get(stationLabel.adorneeId ?? byId.get(stationLabel.id)?.parentId);
    return { key, id, name: root.name, className: root.className, parentId: root.parentId,
      descendantCount: seen.size - 1,
      ...(stationAdornee ? { stationAnchor: typedPosition(stationAdornee) } : {}),
      labelRoots: labelRoots.sort(byIdOrder),
      bounds: validBounds({ min, max }) ? { min, max } : null };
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
  const graph = inventory(bundle);
  const roots = [...graph.byId.values()].filter((inst) => inst.parentId === ZONES
    && inst.className === 'Folder' && inst.name.startsWith('Anjungan')).sort(byIdOrder);
  const ids = roots.map((inst) => inst.id);
  const expectedCount = 33;
  if (ids.length !== expectedCount) {
    throw new Error(`Sweep expected ${expectedCount}, found ${ids.length}: ${JSON.stringify(ids)}`);
  }
  const names = new Set();
  for (const { name } of roots) {
    if (names.has(name)) throw new Error(`Duplicate sweep root name: ${name}`);
    names.add(name);
  }
  for (const { id, name } of roots) {
    if (id.split('/').at(-1) !== name.toLowerCase()) {
      throw new Error(`Sweep root ID/name mismatch: ${id} / ${name}`);
    }
  }
  const manifest = buildTargets(graph, Object.fromEntries(ids.map((id) => [id, id])));
  for (const target of manifest.targets) {
    if (!target.labelRoots.length || !target.bounds) {
      throw new Error(`Sweep target missing labels or bounds: ${target.id}`);
    }
  }
  return { expectedCount, count: ids.length, ...manifest };
}

const sha256 = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/i.test(s);

export function buildFrozenManifest(bundle, bundleSha256) {
  if (!sha256(bundleSha256)) throw new Error('Invalid bundle hash');
  const pilot = buildManifest(bundle, PILOT_TARGETS);
  const manifest = { schemaVersion: 1, bundleSha256, instanceCount: bundle.instances.length, pilot };
  try { manifest.sweep = sweepManifest(bundle); }
  catch (error) { manifest.sweepError = error.message; }
  return manifest;
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map((key) =>
    `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

export function verifyFrozenManifest(manifest, bundle, bundleSha256) {
  if (!isObject(manifest) || manifest.schemaVersion !== 1 || !sha256(manifest.bundleSha256)
    || manifest.bundleSha256 !== bundleSha256) {
    throw new Error('Frozen manifest version or bundle hash mismatch');
  }
  if (stableJson(manifest) !== stableJson(buildFrozenManifest(bundle, bundleSha256))) {
    throw new Error('Frozen manifest inventory mismatch');
  }
}

function validTargetEvidence(target) {
  const labels = target.labelRoots;
  const ids = new Set();
  return validBounds(target.bounds) && (target.stationAnchor == null || vec3(target.stationAnchor))
    && count(target.descendantCount) && Array.isArray(labels) && labels.length > 0
    && labels.length <= target.descendantCount && [...labels].every((label) => {
      if (!inSubtree(label?.id, target.id) || ids.has(label.id)
        || !['SurfaceGui', 'BillboardGui'].includes(label.className)
        || (label.adorneeId !== null && !inSubtree(label.adorneeId, target.id))) return false;
      ids.add(label.id);
      return true;
    });
}

const sameVec = (a, b) => vec3(a) && vec3(b) && a.every((n, i) => n === b[i]);

export function evaluatePilot(index, manifest) {
  const reasons = [];
  const keys = Object.keys(PILOT_TARGETS);
  if (!Array.isArray(manifest?.targets) || manifest.targets.length !== keys.length) {
    return { pass: false, reasons: ['Unexpected manifest target count'], targets: [] };
  }
  for (const key of keys) {
    const entries = manifest.targets.filter((t) => t?.key === key);
    if (entries.length !== 1 || !matchesPilot(key, entries[0])) {
      reasons.push(`${key}: invalid manifest identity`);
    } else if (!validTargetEvidence(entries[0])) {
      reasons.push(`${key}: invalid manifest target evidence`);
    }
  }
  if (reasons.length) return { pass: false, reasons, targets: [] };
  const shots = pilotShots(manifest);
  if (!Array.isArray(index)) return { pass: false, reasons: ['Invalid capture index'], targets: [] };
  if (index.length !== shots.length) reasons.push(`Expected ${shots.length} capture rows`);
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
          // The renderer's resolveTarget counts the root; the manifest does not.
          if (row.target?.name !== target.name || row.target?.className !== target.className
            || (row.target && Object.hasOwn(row.target, 'descendantCount')
              && row.target.descendantCount !== target.descendantCount + 1)) {
            failures.push('Wrong capture target identity');
          }
          const expectedFilter = shot.billboards === 'off' ? false : shot.billboards;
          if (row.mode !== shot.mode || image?.mode !== shot.mode
            || row.billboards !== expectedFilter) failures.push('Wrong capture mode or label filter');
          if (image?.scriptErrorCount !== 0) failures.push('Script error count must be zero');
          if (image?.schemaVersion !== IMAGE_CONTRACT_VERSION
            || image.mimeType !== 'image/webp' || typeof image.sha256 !== 'string'
            || !/^[a-f0-9]{64}$/.test(image.sha256)
            || ![image.width, image.height, image.byteSize].every((n) => Number.isSafeInteger(n) && n > 0)
            || row.bytes !== image.byteSize || image.width !== CAPTURE_DEFAULT.width
            || image.height !== CAPTURE_DEFAULT.height || image.viewport?.width !== image.width
            || image.viewport?.height !== image.height || !nonEmpty(image.place)
            || !(image.renderMs === null || (Number.isFinite(image.renderMs) && image.renderMs >= 0))
            || !(image.buildSha === null || (typeof image.buildSha === 'string'
              && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(image.buildSha)))) {
            failures.push('Missing image evidence or invalid metadata');
          }
          if (!sameVec(row.camera, shot.camera) || !sameVec(row.lookAt, shot.lookAt)
            || row.fov !== shot.fov || !sameVec(image?.camera?.position, shot.camera)
            || !sameVec(image?.camera?.lookAt, shot.lookAt) || image?.camera?.fov !== shot.fov) {
            failures.push('Wrong capture camera');
          }
          const { visible, labels } = row.overlap ?? {};
          const allowed = new Set(target.labelRoots.map(({ id }) => id));
          const seen = new Set();
          if (!Array.isArray(labels) || visible !== labels.length
            || (shot.mode === 'clean-geometry' ? visible !== 0 : visible === 0)
            || ![...labels].every((label) => {
              if (!allowed.has(label?.id) || seen.has(label.id)) return false;
              seen.add(label.id);
              return true;
            }) || ['total', 'moved'].some((key) => Object.hasOwn(row.overlap, key) && !count(row.overlap[key]))
            || (Object.hasOwn(row.overlap, 'overlaps') && !Array.isArray(row.overlap.overlaps))) {
            failures.push('Unexpected or missing visible label proof');
          }
        }
        return { name: shot.name, pass: failures.length === 0, reasons: failures };
      });
    return { key: target.key, id: target.id, pass: target.id === PILOT_TARGETS[target.key]
      && results.length > 0 && results.every((shot) => shot.pass), shots: results };
  });
  return { pass: reasons.length === 0 && targets.every((target) => target.pass), reasons, targets };
}
