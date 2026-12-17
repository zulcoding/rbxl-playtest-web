// bundleDiff.mjs — diff bundle asli -> bundle edit Studio (S4
// fix loop 1 Dot PR#40 P1-01).
//
// Mode save TIDAK merekonstruksi place dari bundle edit (bundle
// hanya membawa property allowlist exporter: property di luar
// allowlist + voxel Terrain place asli akan hilang). Sebagai
// gantinya diff ini diterapkan Lune ke file place ASLI
// (apply-bundle-diff.luau): hanya instance/property/atribut/tag/
// script yang benar-benar berubah disentuh, data asli lain utuh.
// Download tetap rekonstruksi Rojo dengan warning lossy eksplisit.

import {
  canonicalProperties, validateSaveBackBundle,
} from './rojoProject.mjs';

const SCRIPT_CLASSES = new Set(['Script', 'LocalScript', 'ModuleScript']);
const SUPPORTED_TYPES = new Set([
  'Vector3', 'Vector2', 'Color3', 'CFrame', 'UDim2', 'UDim',
  'Enum', 'BrickColor', 'NumberRange', 'Rect', 'Ref',
]);

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(message) {
  throw new Error(`save-back diff: ${message}`);
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
  }
  return value;
}

function valuesEqual(a, b) {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

function checkValue(value, where, { attribute = false } = {}) {
  if (value === null) fail(`${where} null tidak bisa ditulis diff`);
  if (typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail(`${where} bukan angka finite`);
    return;
  }
  if (!isRecord(value) || typeof value.$type !== 'string'
    || !SUPPORTED_TYPES.has(value.$type)) {
    fail(`${where} bentuk nilai tidak didukung diff save-back`);
  }
  if (attribute && (value.$type === 'Ref' || value.$type === 'Enum')) {
    fail(`${where} atribut $type '${value.$type}' tidak bisa disimpan`);
  }
}

function checkMap(map, where, options) {
  for (const [key, value] of Object.entries(map ?? {})) {
    checkValue(value, `${where} ${key}`, options);
  }
}

/**
 * Diff original -> edited. Return plan JSON untuk
 * apply-bundle-diff.luau:
 * { version, originalIds, creates, updates, deletes, counts }
 * creates/updates membawa hanya field yang berubah; property
 * yang ada di asli tapi hilang di edit masuk propertyResets
 * (Lune mengembalikan default class), atribut/tag di-diff
 * per nama supaya data asli tak ter-ekspor tidak ikut terhapus.
 */
export function diffBundles(original, edited) {
  const orig = validateSaveBackBundle(original);
  const edit = validateSaveBackBundle(edited);
  if (orig.root.id !== edit.root.id) {
    fail(`root bundle berubah '${orig.root.id}' -> '${edit.root.id}'`);
  }
  // Terrain dirty (ADR-0047): terrainProxy adalah reduksi
  // heightfield dari voxel SmoothGrid; mengubahnya di bundle edit
  // tidak bisa ditulis balik menjadi voxel. Dulu diff mengabaikan
  // terrainProxy diam-diam (edit hilang, save terasa sukses).
  // Sekarang perubahan terrainProxy ditolak jelas; yang tidak
  // berubah aman karena diff diterapkan ke file place asli yang
  // voxelnya utuh, dan plan mencatat statusnya.
  const terrainOf = (bundle) => bundle.terrainProxy ?? null;
  if (!valuesEqual(terrainOf(original), terrainOf(edited))) {
    fail('terrainProxy berubah: voxel Terrain tidak bisa ditulis '
      + 'save-back dari heightfield; edit terrain di Studio, '
      + 'atau kembalikan terrainProxy bundle edit ke nilai asli');
  }
  const terrainProxyStatus = terrainOf(original) ? 'unchanged' : 'absent';
  // Instance Terrain singleton (fix Dot PR#77 P2): terrainProxy
  // yang disalin utuh TIDAK cukup — menghapus/menduplikat/
  // me-reparent instance Terrain di bundle edit akan menghancurkan
  // voxel SmoothGrid file asli saat diff diterapkan, sementara
  // plan mengaku 'unchanged'. Set instance Terrain (id + parent)
  // wajib identik asli vs edit; property air boleh berubah,
  // rename boleh (id/parent tetap). Verifikasi reimpor mode save
  // juga strict (compareBundles terrainProxy:'strict') sebagai
  // pertahanan kedua bila voxel tetap hilang di jalur Lune.
  const terrainSet = (bundle) => bundle.instances
    .filter((inst) => inst.className === 'Terrain')
    .map((inst) => `${inst.id}\u0000${inst.parentId ?? ''}`)
    .sort();
  if (!valuesEqual(terrainSet(original), terrainSet(edited))) {
    fail('instance Terrain berubah (dihapus/diduplikat/di-reparent): '
      + 'voxel Terrain file asli tidak bisa dibuat ulang dari '
      + 'terrainProxy; kembalikan instance Terrain bundle edit '
      + 'persis seperti bundle asli, atau edit terrain di Studio');
  }
  const origScripts = new Map(
    original.scripts.map((s) => [s.instanceId, s.source]));
  const editScripts = new Map(
    edited.scripts.map((s) => [s.instanceId, s.source]));

  // Urutan DFS bundle edit: parent sebelum anak, untuk create +
  // reparent yang aman di Lune.
  const editChildren = new Map();
  for (const inst of edited.instances) {
    if (!editChildren.has(inst.parentId)) editChildren.set(inst.parentId, []);
    editChildren.get(inst.parentId).push(inst);
  }
  const editOrder = [];
  const walk = (inst) => {
    editOrder.push(inst);
    for (const child of editChildren.get(inst.id) ?? []) walk(child);
  };
  walk(edit.root);

  const creates = [];
  const updates = [];
  for (const inst of editOrder) {
    const before = orig.byId.get(inst.id);
    const scriptSource = SCRIPT_CLASSES.has(inst.className)
      ? (editScripts.get(inst.id) ?? '') : undefined;
    if (!before) {
      checkMap(inst.properties, `property instance baru '${inst.id}'`, {});
      checkMap(
        inst.attributes, `atribut instance baru '${inst.id}'`,
        { attribute: true });
      // Alias lama (Sparkles.Color) dinormalisasi sebelum diff
      // ditulis ke place asli: tanpa ini diff bisa me-reset
      // SparkleColor ke default sesudah menulis aliasnya.
      const properties = { ...canonicalProperties(inst) };
      if (scriptSource !== undefined) delete properties.Source;
      creates.push({
        id: inst.id,
        className: inst.className,
        name: inst.name,
        parentId: inst.parentId,
        properties,
        attributes: { ...(inst.attributes ?? {}) },
        tags: [...(inst.tags ?? [])],
        ...(scriptSource !== undefined ? { scriptSource } : {}),
      });
      continue;
    }
    if (before.className !== inst.className) {
      fail(
        `kelas instance '${inst.id}' berubah `
        + `${before.className} -> ${inst.className}; `
        + 'save-back diff tidak mengganti kelas');
    }
    const update = { id: inst.id };
    let changed = false;
    if (before.name !== inst.name) {
      update.name = inst.name;
      changed = true;
    }
    if (before.parentId !== inst.parentId) {
      update.parentId = inst.parentId;
      changed = true;
    }
    const beforeProps = canonicalProperties(before);
    const afterProps = { ...canonicalProperties(inst) };
    if (scriptSource !== undefined) delete afterProps.Source;
    const properties = {};
    for (const [key, value] of Object.entries(afterProps)) {
      if (!(key in beforeProps) || !valuesEqual(beforeProps[key], value)) {
        checkValue(value, `property ${key} instance '${inst.id}'`, {});
        properties[key] = value;
      }
    }
    const propertyResets = Object.keys(beforeProps)
      .filter((key) => !(key in afterProps)
        && !(scriptSource !== undefined && key === 'Source'));
    if (Object.keys(properties).length) {
      update.properties = properties;
      changed = true;
    }
    if (propertyResets.length) {
      update.propertyResets = propertyResets;
      changed = true;
    }
    const beforeAttrs = before.attributes ?? {};
    const afterAttrs = inst.attributes ?? {};
    const attributes = {};
    for (const [key, value] of Object.entries(afterAttrs)) {
      if (!(key in beforeAttrs) || !valuesEqual(beforeAttrs[key], value)) {
        checkValue(
          value, `atribut ${key} instance '${inst.id}'`,
          { attribute: true });
        attributes[key] = value;
      }
    }
    const attributeRemovals = Object.keys(beforeAttrs)
      .filter((key) => !(key in afterAttrs));
    if (Object.keys(attributes).length) {
      update.attributes = attributes;
      changed = true;
    }
    if (attributeRemovals.length) {
      update.attributeRemovals = attributeRemovals;
      changed = true;
    }
    const beforeTags = new Set(before.tags ?? []);
    const afterTags = new Set(inst.tags ?? []);
    const tagsAdd = [...afterTags].filter((t) => !beforeTags.has(t));
    const tagsRemove = [...beforeTags].filter((t) => !afterTags.has(t));
    if (tagsAdd.length) {
      update.tagsAdd = tagsAdd;
      changed = true;
    }
    if (tagsRemove.length) {
      update.tagsRemove = tagsRemove;
      changed = true;
    }
    if (scriptSource !== undefined
      && (origScripts.get(inst.id) ?? '') !== scriptSource) {
      update.scriptSource = scriptSource;
      changed = true;
    }
    if (changed) updates.push(update);
  }

  const deletedIds = new Set(
    original.instances
      .filter((inst) => !edit.byId.has(inst.id))
      .map((inst) => inst.id));
  if (deletedIds.has(orig.root.id)) fail('root DataModel tidak bisa dihapus');
  // Hanya akar subtree terhapus: Destroy() Lune menghapus anaknya.
  // Instance yang dipindah keluar subtree terhapus sudah jadi
  // update parentId dan diterapkan sebelum delete.
  const deletes = original.instances
    .filter((inst) => deletedIds.has(inst.id)
      && !deletedIds.has(inst.parentId))
    .map((inst) => inst.id);

  return {
    version: 1,
    terrainProxy: terrainProxyStatus,
    originalIds: original.instances.map((inst) => inst.id),
    originalInstances: original.instances.map((inst) => ({
      id: inst.id, parentId: inst.parentId,
      name: inst.name, className: inst.className,
    })),
    creates,
    updates,
    deletes,
    counts: {
      creates: creates.length,
      updates: updates.length,
      deletes: deletes.length,
    },
  };
}
