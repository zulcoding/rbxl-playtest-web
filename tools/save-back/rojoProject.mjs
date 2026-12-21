// rojoProject.mjs — bundle edit -> proyek Rojo file-first (S4, issue #24).
//
// Serialisasi file-first: bundle hasil edit Studio ditulis jadi
// proyek Rojo di disk (default.project.json + satu .model.json per
// service + file .luau per script + manifest), lalu `rojo build`
// membuat .rbxl dan Lune memasang source script dari file .luau
// itu (apply-scripts.luau) sebelum verifikasi round-trip.
//
// Kenapa .model.json: Children adalah array, jadi nama sibling
// duplikat (ribuan "Part" di Desa) utuh — pohon direktori/meta
// Rojo memakai nama file sebagai Name dan tidak bisa duplikat.
// Format nilai terverifikasi eksperimen Rojo 7.7.1:
// - Enum = string nama member ("Neon").
// - UDim/UDim2/BrickColor/NumberRange = wrapper typed
//   ({UDim2: [[xs,xo],[ys,yo]]} dst); Vector3/Vector2/Color3/
//   CFrame = array polos.
// - Attributes = Properties.Attributes map variant
//   ({Score: {Float64: 10}, Label: {String: "hi"}}).
// - Tags = Properties.Tags array string.
// - Ref tidak bisa ditulis langsung: konvensi Rojo
//   atribut Rojo_Target_<Prop> di pemegang Ref menunjuk nilai
//   atribut Rojo_Id di target. Atribut Rojo_* yang KITA tambah
//   dicatat di manifest dan dibuang lagi oleh Lune sesudah build
//   (apply-scripts.luau), jadi .rbxl final bersih; atribut
//   Rojo_* asli game tidak disentuh.
//
// Tidak ada yang hilang diam-diam: nilai typed tak dikenal /
// atribut tak ter-encode = error jelas; terrainProxy dan aset
// placeholder = warning di laporan (bentuk/properti inti tetap
// terverifikasi round-trip, lihat compareBundles).

const SCRIPT_CLASSES = new Set(['Script', 'LocalScript', 'ModuleScript']);
// Property yang selalu diekspor exporter Lune walau = default
// (ALWAYS di tools/exporter/export.luau): hilang di reimpor =
// korupsi inti, bukan sekadar default yang dihilangkan.
const CORE_PROPERTIES = new Set(['CFrame', 'Size', 'Position', 'Text', 'Value']);

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(message) {
  throw new Error(`save-back: ${message}`);
}

function finiteNumbers(value, count, where) {
  if (!Array.isArray(value) || value.length !== count
    || value.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
    fail(`${where} harus ${count} angka finite`);
  }
  return [...value];
}

/** Font typed bundle -> bentuk implisit Rojo FontFace
 *  {family, weight, style} (nama enum, slice44). */
const FONT_WEIGHTS = new Set([
  'Thin', 'ExtraLight', 'Light', 'Regular', 'Medium',
  'SemiBold', 'Bold', 'ExtraBold', 'Heavy',
]);
const FONT_STYLES = new Set(['Normal', 'Italic']);
function encodeRojoFont(value, where) {
  const v = value.value;
  if (!isRecord(v) || typeof v.family !== 'string'
      || !FONT_WEIGHTS.has(v.weight) || !FONT_STYLES.has(v.style)) {
    fail(`${where} Font butuh {family string, weight FontWeight, `
      + 'style FontStyle}');
  }
  return { family: v.family, weight: v.weight, style: v.style };
}

/** Nilai typed bundle -> nilai property Rojo (bukan Ref/Attributes). */
export function encodeRojoProperty(value, where) {
  if (value === null || typeof value === 'string'
    || typeof value === 'boolean') {
    if (value === null) fail(`${where} null tidak bisa ditulis Rojo`);
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail(`${where} bukan angka finite`);
    return value;
  }
  if (!isRecord(value) || typeof value.$type !== 'string') {
    fail(`${where} bentuk nilai tidak dikenal`);
  }
  switch (value.$type) {
    case 'Vector3': return finiteNumbers(value.value, 3, where);
    case 'Vector2': return finiteNumbers(value.value, 2, where);
    case 'Color3': return finiteNumbers(value.value, 3, where);
    case 'CFrame': {
      const v = value.value;
      if (!isRecord(v)) fail(`${where} CFrame tanpa position/rotation`);
      return [
        ...finiteNumbers(v.position, 3, `${where}.position`),
        ...finiteNumbers(v.rotation, 9, `${where}.rotation`),
      ];
    }
    case 'UDim2': {
      const [xs, xo, ys, yo] = finiteNumbers(value.value, 4, where);
      return { UDim2: [[xs, xo], [ys, yo]] };
    }
    case 'UDim': return { UDim: finiteNumbers(value.value, 2, where) };
    case 'Enum': {
      const v = value.value;
      if (!isRecord(v) || typeof v.name !== 'string' || !v.name) {
        fail(`${where} Enum tanpa nama member`);
      }
      return v.name;
    }
    case 'BrickColor': {
      if (!Number.isInteger(value.value)) {
        fail(`${where} BrickColor harus integer`);
      }
      return { BrickColor: value.value };
    }
    case 'NumberRange': {
      const v = value.value;
      if (!isRecord(v)) fail(`${where} NumberRange tanpa min/max`);
      return {
        NumberRange: finiteNumbers([v.min, v.max], 2, where),
      };
    }
    case 'Rect': {
      const v = value.value;
      if (!isRecord(v)) fail(`${where} Rect tanpa min/max`);
      return {
        Rect: [
          finiteNumbers(v.min, 2, `${where}.min`),
          finiteNumbers(v.max, 2, `${where}.max`),
        ],
      };
    }
    case 'ColorSequence': {
      // Bundle: [{time,color:[r,g,b]}]; default lama: [[time,[r,g,b]]].
      if (!Array.isArray(value.value) || value.value.length === 0) {
        fail(`${where} ColorSequence tanpa keypoint`);
      }
      return {
        ColorSequence: {
          keypoints: value.value.map((kp, i) => {
            const time = Array.isArray(kp) ? kp[0] : kp?.time;
            const color = Array.isArray(kp) ? kp[1] : kp?.color;
            const [t] = finiteNumbers([time], 1, `${where}[${i}].time`);
            return {
              time: t,
              color: finiteNumbers(color, 3, `${where}[${i}].color`),
            };
          }),
        },
      };
    }
    case 'NumberSequence': {
      // Bundle: [{time,value,envelope}]; default lama: [[t,v,e]].
      if (!Array.isArray(value.value) || value.value.length === 0) {
        fail(`${where} NumberSequence tanpa keypoint`);
      }
      return {
        NumberSequence: {
          keypoints: value.value.map((kp, i) => {
            const time = Array.isArray(kp) ? kp[0] : kp?.time;
            const val = Array.isArray(kp) ? kp[1] : kp?.value;
            const envelope = Array.isArray(kp) ? kp[2] ?? 0 : kp?.envelope ?? 0;
            const [t, v, e] = finiteNumbers(
              [time, val, envelope], 3, `${where}[${i}]`);
            return { time: t, value: v, envelope: e };
          }),
        },
      };
    }
    case 'Font': return encodeRojoFont(value, where);
    default:
      fail(`${where} $type '${value.$type}' tidak didukung save-back`);
  }
}

/** Nilai atribut bundle -> variant Attributes Rojo. */
export function encodeRojoAttribute(value, where) {
  if (typeof value === 'string') return { String: value };
  if (typeof value === 'boolean') return { Bool: value };
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail(`${where} bukan angka finite`);
    return { Float64: value };
  }
  if (!isRecord(value) || typeof value.$type !== 'string') {
    fail(`${where} atribut bentuk tidak dikenal`);
  }
  switch (value.$type) {
    case 'Vector3':
      return { Vector3: finiteNumbers(value.value, 3, where) };
    case 'Vector2':
      return { Vector2: finiteNumbers(value.value, 2, where) };
    case 'Color3':
      return { Color3: finiteNumbers(value.value, 3, where) };
    case 'CFrame': {
      const v = value.value;
      if (!isRecord(v)) fail(`${where} CFrame tanpa position/rotation`);
      return {
        CFrame: [
          ...finiteNumbers(v.position, 3, `${where}.position`),
          ...finiteNumbers(v.rotation, 9, `${where}.rotation`),
        ],
      };
    }
    case 'UDim2': {
      const [xs, xo, ys, yo] = finiteNumbers(value.value, 4, where);
      return { UDim2: [[xs, xo], [ys, yo]] };
    }
    case 'UDim': return { UDim: finiteNumbers(value.value, 2, where) };
    case 'BrickColor': {
      if (!Number.isInteger(value.value)) {
        fail(`${where} BrickColor harus integer`);
      }
      return { BrickColor: value.value };
    }
    case 'NumberRange': {
      const v = value.value;
      if (!isRecord(v)) fail(`${where} NumberRange tanpa min/max`);
      return { NumberRange: finiteNumbers([v.min, v.max], 2, where) };
    }
    case 'Rect': {
      const v = value.value;
      if (!isRecord(v)) fail(`${where} Rect tanpa min/max`);
      return {
        Rect: [
          finiteNumbers(v.min, 2, `${where}.min`),
          finiteNumbers(v.max, 2, `${where}.max`),
        ],
      };
    }
    case 'Font': return { Font: encodeRojoFont(value, where) };
    default:
      // Atribut Roblox memang tidak bisa Ref/Enum; bundle yang
      // memuatnya tidak bisa disimpan tanpa korupsi -> gagal jelas.
      fail(`${where} atribut $type '${value.$type}' tidak bisa disimpan`);
  }
}

function slug(text) {
  const s = String(text).toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s || 'instance';
}

/**
 * Validasi bundle sebelum serialisasi (server menerima bundle
 * dari client: jangan percaya bentuknya). Batas ukuran menjaga
 * pipeline lokal dari bundle raksasa tak sengaja.
 */
export function validateSaveBackBundle(bundle, limits = {}) {
  const maxInstances = limits.maxInstances ?? 200_000;
  const maxScriptBytes = limits.maxScriptBytes ?? 64 * 1024 * 1024;
  if (!isRecord(bundle) || bundle.schemaVersion !== 1
    || !isRecord(bundle.meta)
    || typeof bundle.meta.gameName !== 'string'
    || !Array.isArray(bundle.instances)
    || !Array.isArray(bundle.scripts)
    || !Array.isArray(bundle.assets)) {
    fail('bundle bukan playtest-bundle v1');
  }
  if (bundle.instances.length > maxInstances) {
    fail(`instance ${bundle.instances.length} melebihi batas ${maxInstances}`);
  }
  const byId = new Map();
  for (const inst of bundle.instances) {
    if (!isRecord(inst) || typeof inst.id !== 'string' || !inst.id
      || typeof inst.className !== 'string' || !inst.className
      || typeof inst.name !== 'string'
      || (inst.parentId !== null && typeof inst.parentId !== 'string')) {
      fail('instance bundle bentuk tidak valid');
    }
    if (byId.has(inst.id)) fail(`id instance duplikat '${inst.id}'`);
    byId.set(inst.id, inst);
  }
  const roots = bundle.instances.filter((i) => i.parentId === null);
  if (roots.length !== 1 || roots[0].className !== 'DataModel') {
    fail('bundle harus punya tepat satu root DataModel');
  }
  for (const inst of bundle.instances) {
    if (inst.parentId !== null && !byId.has(inst.parentId)) {
      fail(`instance '${inst.id}' parentId menggantung '${inst.parentId}'`);
    }
    // Siklus parent membuat pohon Rojo tak berujung.
    const seen = new Set();
    let cursor = inst;
    while (cursor) {
      if (seen.has(cursor.id)) fail(`siklus parent di '${cursor.id}'`);
      seen.add(cursor.id);
      cursor = cursor.parentId !== null
        ? byId.get(cursor.parentId) : undefined;
    }
    for (const map of [inst.properties, inst.attributes]) {
      if (map === undefined) continue;
      if (!isRecord(map)) fail(`instance '${inst.id}' properties/attributes bukan objek`);
      for (const [key, value] of Object.entries(map)) {
        if (isRecord(value) && value.$type === 'Ref'
          && value.value !== null
          && (typeof value.value !== 'string' || !byId.has(value.value))) {
          fail(`Ref '${key}' instance '${inst.id}' menunjuk instance hilang`);
        }
      }
    }
    if (inst.tags !== undefined
      && (!Array.isArray(inst.tags)
        || inst.tags.some((t) => typeof t !== 'string'))) {
      fail(`instance '${inst.id}' tags bukan array string`);
    }
  }
  let scriptBytes = 0;
  const scriptIds = new Set();
  for (const script of bundle.scripts) {
    if (!isRecord(script) || typeof script.instanceId !== 'string'
      || typeof script.source !== 'string'
      || !byId.has(script.instanceId)) {
      fail('entri scripts[] tidak valid');
    }
    if (scriptIds.has(script.instanceId)) {
      fail(`script duplikat untuk '${script.instanceId}'`);
    }
    scriptIds.add(script.instanceId);
    scriptBytes += Buffer.byteLength(script.source, 'utf8');
  }
  if (scriptBytes > maxScriptBytes) {
    fail(`total source script ${scriptBytes} byte melebihi batas ${maxScriptBytes}`);
  }
  return { byId, root: roots[0] };
}

/**
 * Bundle -> file proyek Rojo.
 * Return { files: Map<pathRelatif, string>, manifest, warnings }.
 * manifest dipakai apply-scripts.luau: script file per Rojo_Id +
 * daftar atribut Rojo_* tambahan yang harus dibuang sesudah build.
 */
export function bundleToRojoProject(bundle) {
  const { byId, root } = validateSaveBackBundle(bundle);
  const warnings = [];
  if (bundle.terrainProxy) {
    warnings.push({
      code: 'terrain-proxy-not-saved',
      detail: 'terrainProxy bundle tidak ditulis ke .rbxl hasil '
        + 'rekonstruksi Rojo (heightfield tidak bisa jadi voxel; '
        + 'mode save ke file asli mempertahankan voxel Terrain '
        + 'selama terrainProxy tidak diedit, ADR-0047)',
    });
  }
  for (const asset of bundle.assets) {
    if (asset.placeholder) {
      warnings.push({
        code: 'asset-placeholder',
        detail: `aset ${asset.assetId} placeholder: id dipertahankan `
          + 'di property, isi aset tidak ikut file',
      });
    }
  }

  const childrenOf = new Map();
  for (const inst of bundle.instances) {
    if (!childrenOf.has(inst.parentId)) childrenOf.set(inst.parentId, []);
    childrenOf.get(inst.parentId).push(inst);
  }
  const scriptById = new Map(
    bundle.scripts.map((s) => [s.instanceId, s]),
  );

  // Rojo_Id per instance yang jadi target Ref / script / pemegang
  // Ref: pakai atribut Rojo_Id asli bila ada (konvensi Rojo),
  // selain itu "roplay:<id>" yang kita tambah + catat untuk strip.
  const rojoIdByInstance = new Map();
  const addedAttributes = new Map(); // instanceId -> [nama atribut]
  const noteAdded = (id, name) => {
    if (!addedAttributes.has(id)) addedAttributes.set(id, []);
    addedAttributes.get(id).push(name);
  };
  const rojoIdFor = (inst) => {
    if (rojoIdByInstance.has(inst.id)) return rojoIdByInstance.get(inst.id);
    const existing = inst.attributes?.Rojo_Id;
    let rojoId;
    if (typeof existing === 'string' && existing) {
      rojoId = existing;
    } else {
      rojoId = `roplay:${inst.id}`;
      noteAdded(inst.id, 'Rojo_Id');
    }
    rojoIdByInstance.set(inst.id, rojoId);
    return rojoId;
  };
  // Tabrakan Rojo_Id asli antar instance membuat Ref ambigu.
  const seenRojoIds = new Map();
  for (const inst of bundle.instances) {
    const existing = inst.attributes?.Rojo_Id;
    if (existing !== undefined
      && (typeof existing !== 'string' || !existing)) {
      fail(`atribut Rojo_Id instance '${inst.id}' harus string `
        + 'non-kosong untuk save-back');
    }
    if (typeof existing === 'string' && existing) {
      if (seenRojoIds.has(existing)) {
        fail(`atribut Rojo_Id duplikat '${existing}' `
          + `(${seenRojoIds.get(existing)} dan ${inst.id})`);
      }
      seenRojoIds.set(existing, inst.id);
    }
  }

  // Pra-pass Rojo_Id: target Ref bisa leluhur pemegang Ref
  // (WeldConstraint di dalam SignBoard menunjuk SignPost), jadi
  // semua kebutuhan Rojo_Id ditentukan SEBELUM pohon dikonversi;
  // kalau tidak, atribut leluhur terlewat karena node-nya sudah
  // selesai dibangun saat anaknya diproses.
  for (const inst of bundle.instances) {
    if (SCRIPT_CLASSES.has(inst.className)) rojoIdFor(inst);
    for (const value of Object.values(inst.properties ?? {})) {
      if (isRecord(value) && value.$type === 'Ref'
        && value.value !== null && value.value !== undefined) {
        rojoIdFor(inst);
        rojoIdFor(byId.get(value.value));
      }
    }
  }

  const files = new Map();
  const manifestScripts = [];
  let scriptIndex = 0;

  const convert = (inst) => {
    const properties = {};
    const attributes = {};
    for (const [name, value] of Object.entries(inst.attributes ?? {})) {
      attributes[name] = encodeRojoAttribute(
        value, `atribut ${name} instance '${inst.id}'`);
    }
    for (const [name, value] of Object.entries(canonicalProperties(inst))) {
      if (isRecord(value) && value.$type === 'Ref') {
        if (value.value === null || value.value === undefined) continue;
        const target = byId.get(value.value);
        const attrName = `Rojo_Target_${name}`;
        if (attributes[attrName] !== undefined
          && inst.attributes?.[attrName] !== rojoIdFor(target)) {
          fail(`atribut ${attrName} instance '${inst.id}' sudah ada `
            + 'dan menunjuk target lain');
        }
        if (inst.attributes?.[attrName] === undefined) {
          noteAdded(inst.id, attrName);
        }
        attributes[attrName] = { String: rojoIdFor(target) };
        // Pemegang Ref juga perlu Rojo_Id supaya Lune bisa
        // menemukan + membuang atribut tambahan ini sesudah build.
        rojoIdFor(inst);
        continue;
      }
      properties[name] = encodeRojoProperty(
        value, `property ${name} instance '${inst.id}'`);
    }
    if (SCRIPT_CLASSES.has(inst.className)) {
      const entry = scriptById.get(inst.id);
      if (!entry) {
        warnings.push({
          code: 'script-source-missing',
          detail: `script '${inst.id}' tanpa entri scripts[]: `
            + 'source kosong ditulis',
        });
      }
      scriptIndex += 1;
      const file = `src/scripts/${String(scriptIndex).padStart(4, '0')}`
        + `-${slug(inst.name)}.luau`;
      files.set(file, entry?.source ?? '');
      manifestScripts.push({
        rojoId: rojoIdFor(inst),
        instanceId: inst.id,
        file,
      });
      // Source asli hidup di file .luau; model.json placeholder
      // kosong, Lune memasang isi file sesudah rojo build.
      properties.Source = '';
    }
    if (inst.tags?.length) {
      properties.Tags = [...inst.tags];
    }
    // Atribut Rojo_Id tambahan (target Ref/script/pemegang Ref).
    if (rojoIdByInstance.has(inst.id)
      && attributes.Rojo_Id === undefined) {
      attributes.Rojo_Id = { String: rojoIdByInstance.get(inst.id) };
    }
    if (Object.keys(attributes).length) {
      properties.Attributes = attributes;
    }
    const node = { Name: inst.name, ClassName: inst.className };
    if (Object.keys(properties).length) node.Properties = properties;
    const children = (childrenOf.get(inst.id) ?? []).map(convert);
    if (children.length) node.Children = children;
    return node;
  };

  const topLevel = childrenOf.get(root.id) ?? [];
  const tree = { $className: 'DataModel' };
  const usedTopNames = new Set();
  const renames = [];
  for (const inst of topLevel) {
    // Kunci pohon proyek Rojo = Name, jadi nama top-level
    // duplikat (service internal Studio: FilteredSelection x4
    // di Desa) memakai kunci unik sementara; Lune mengembalikan
    // Name asli sesudah build lewat manifest.renames.
    let key = inst.name;
    if (usedTopNames.has(key)) {
      let n = 2;
      while (usedTopNames.has(`${inst.name}-${n}`)) n += 1;
      key = `${inst.name}-${n}`;
    }
    usedTopNames.add(key);
    if (key !== inst.name) {
      renames.push({ rojoId: rojoIdFor(inst), name: inst.name });
    }
    let file = `src/${slug(key)}.model.json`;
    if (files.has(file)) {
      let n = 2;
      while (files.has(`src/${slug(key)}-${n}.model.json`)) n += 1;
      file = `src/${slug(key)}-${n}.model.json`;
    }
    files.set(file, `${JSON.stringify(convert(inst), null, 2)}\n`);
    tree[key] = { $path: file };
  }
  // Property root DataModel (jarang): Rojo tree $properties.
  const rootProps = {};
  for (const [name, value] of Object.entries(root.properties ?? {})) {
    if (isRecord(value) && value.$type === 'Ref') {
      fail(`property Ref root '${name}' tidak didukung save-back`);
    }
    rootProps[name] = encodeRojoProperty(value, `property root ${name}`);
  }
  if (Object.keys(rootProps).length) tree.$properties = rootProps;

  const project = {
    name: slug(bundle.meta.gameName) || 'roplay-place',
    tree,
  };
  files.set(
    'default.project.json', `${JSON.stringify(project, null, 2)}\n`);

  const manifest = {
    version: 1,
    gameName: bundle.meta.gameName,
    scripts: manifestScripts,
    renames,
    // Atribut tambahan per Rojo_Id instance, dibuang Lune
    // sesudah build. Instance tanpa Rojo_Id asli memakai
    // "roplay:<id>"; yang asli dicari lewat nilai aslinya.
    stripAttributes: [...addedAttributes.entries()].map(
      ([instanceId, names]) => ({
        rojoId: rojoIdByInstance.get(instanceId),
        names,
      }),
    ),
  };
  files.set(
    'save-back-manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);
  return { files, manifest, warnings };
}

// ---------------------------------------------------- round-trip compare

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
  }
  return value;
}

function valuesEqual(a, b) {
  if (typeof a === 'number' && typeof b === 'number') {
    return Math.abs(a - b) <= 1e-4 * Math.max(1, Math.abs(a), Math.abs(b));
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length
      && a.every((v, i) => valuesEqual(v, b[i]));
  }
  if (isRecord(a) && isRecord(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    return keysA.length === keysB.length
      && keysA.every((k) => k in b && valuesEqual(a[k], b[k]));
  }
  return a === b;
}

// Default class Roblox untuk property allowlist exporter
// (diverifikasi Lune Instance.new, pola exporter non-default-only).
// Property hilang/muncul di reimpor HANYA warning bila nilai yang
// ada persis default class-nya; selain itu (termasuk default tidak
// dikenal, mis. property di luar allowlist atau ClockTime/Health
// yang default-nya tidak terbaca Lune) = error korupsi. Tanpa ini
// CanCollide=false / Anchored=true / Disabled=true yang hilang
// lolos sebagai "warning default" (Dot PR#40 P2-01).
const dV2 = (x, y) => ({ $type: 'Vector2', value: [x, y] });
const dV3 = (x, y, z) => ({ $type: 'Vector3', value: [x, y, z] });
const dBrick = (value) => ({ $type: 'BrickColor', value });
const dColor = (r, g, b) => ({ $type: 'Color3', value: [r, g, b] });
const dEnum = (enumName, name) => ({
  $type: 'Enum', value: { enum: enumName, name },
});
const dUDim = (scale, offset) => ({ $type: 'UDim', value: [scale, offset] });
const dUDim2 = (xs, xo, ys, yo) => ({
  $type: 'UDim2', value: [xs, xo, ys, yo],
});
const dRefNull = () => ({ $type: 'Ref', value: null });
const dCFrameIdentity = () => ({
  $type: 'CFrame',
  value: { position: [0, 0, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
});
const GREY = dColor(0.6392157, 0.63529414, 0.64705884);
const DARK = dColor(0.105882354, 0.16470589, 0.20784314);
const WHITE = dColor(1, 1, 1);
const dColorSeqWhite = () => ({
  $type: 'ColorSequence',
  value: [[0, [1, 1, 1]], [1, [1, 1, 1]]],
});
const dNumberSeq = (v) => ({
  $type: 'NumberSequence',
  value: [[0, v, 0], [1, v, 0]],
});
const dRange = (min, max) => ({ $type: 'NumberRange', value: { min, max } });

const BASE_PART_DEFAULTS = {
  Color: GREY, Material: dEnum('Material', 'Plastic'),
  Transparency: 0, Reflectance: 0, Anchored: false,
  CanCollide: true, CanQuery: true, CanTouch: true,
  CastShadow: true, Massless: false,
  Velocity: dV3(0, 0, 0), RotVelocity: dV3(0, 0, 0),
};
const GUI_OBJECT_DEFAULTS = {
  AnchorPoint: dV2(0, 0), BackgroundColor3: GREY,
  BackgroundTransparency: 0, BorderSizePixel: 1,
  BorderMode: dEnum('BorderMode', 'Outline'),
  BorderColor3: DARK, Visible: true, ZIndex: 1, Rotation: 0,
  LayoutOrder: 0, ClipsDescendants: false, Active: false,
  AutomaticSize: dEnum('AutomaticSize', 'None'),
  SizeConstraint: dEnum('SizeConstraint', 'RelativeXY'),
  Selectable: false,
};
const TEXT_DEFAULTS = {
  TextColor3: DARK, TextSize: 8, TextScaled: false,
  TextWrapped: false, TextXAlignment: dEnum('TextXAlignment', 'Center'),
  TextYAlignment: dEnum('TextYAlignment', 'Center'),
  TextDirection: dEnum('TextDirection', 'Auto'),
  TextTransparency: 0, RichText: false,
  Font: dEnum('Font', 'Legacy'),
  FontFace: {
    $type: 'Font',
    value: {
      family: 'rbxasset://fonts/families/LegacyArial.json',
      weight: 'Regular', style: 'Normal',
    },
  },
  LineHeight: 1, MaxVisibleGraphemes: -1,
  TextStrokeTransparency: 1, TextStrokeColor3: dColor(0, 0, 0),
};
const LAYER_GUI_DEFAULTS = {
  Enabled: true, ResetOnSpawn: true,
  ZIndexBehavior: dEnum('ZIndexBehavior', 'Global'),
};
const LIGHT_DEFAULTS = {
  Brightness: 1, Color: WHITE, Shadows: false, Enabled: true,
};

const CLASS_DEFAULTS = {
  Part: { Shape: dEnum('PartType', 'Block') },
  SpawnLocation: {
    Shape: dEnum('PartType', 'Block'), Neutral: true, Enabled: true,
    Duration: 10, TeamColor: { $type: 'BrickColor', value: 194 },
    AllowTeamChangeOnTouch: false,
  },
  MeshPart: {
    Size: dV3(4, 1.2, 2), MeshId: '', TextureID: '', DoubleSided: false,
    CollisionFidelity: dEnum('CollisionFidelity', 'Default'),
    RenderFidelity: dEnum('RenderFidelity', 'Automatic'),
  },
  SpecialMesh: { MeshId: '', TextureId: '', MeshType: dEnum('MeshType', 'Head') },
  SoundGroup: { Volume: 0.5 },
  SoundService: {
    AmbientReverb: dEnum('ReverbType', 'NoReverb'),
    DistanceFactor: 3.33, DopplerScale: 1, RolloffScale: 1,
    RespectFilteringEnabled: false,
  },
  Shirt: { ShirtTemplate: '' }, Pants: { PantsTemplate: '' }, ShirtGraphic: { Graphic: '' },
  Accessory: { AccessoryType: dEnum('AccessoryType', 'Unknown') },
  // Default BodyColors terverifikasi Lune Instance.new (Dot
  // PR65): *Color3 modern di bawah; *Color BrickColor tidak
  // terbaca refleksi Lune dan diturunkan exporter dari *Color3.
  BodyColors: {
    HeadColor: dBrick(226), HeadColor3: dColor(253 / 255, 234 / 255, 141 / 255),
    TorsoColor: dBrick(28), TorsoColor3: dColor(40 / 255, 127 / 255, 71 / 255),
    LeftArmColor: dBrick(226), LeftArmColor3: dColor(253 / 255, 234 / 255, 141 / 255),
    RightArmColor: dBrick(226), RightArmColor3: dColor(253 / 255, 234 / 255, 141 / 255),
    LeftLegColor: dBrick(23), LeftLegColor3: dColor(13 / 255, 105 / 255, 172 / 255),
    RightLegColor: dBrick(23), RightLegColor3: dColor(13 / 255, 105 / 255, 172 / 255),
  },
  Decal: {
    Texture: '', Transparency: 0, Color3: WHITE,
    Face: dEnum('NormalId', 'Front'), ZIndex: 1, Rotation: 0,
  },
  Texture: {
    Texture: '', Transparency: 0, Color3: WHITE,
    Face: dEnum('NormalId', 'Front'), StudsPerTileU: 2,
    StudsPerTileV: 2, OffsetStudsU: 0, OffsetStudsV: 0, ZIndex: 1, Rotation: 0,
  },
  Workspace: { Gravity: 196.2 },
  Lighting: {
    Brightness: 1.981249213218689, Ambient: dColor(0.5, 0.5, 0.5),
    OutdoorAmbient: dColor(0.5, 0.5, 0.5),
    FogColor: dColor(0.75, 0.75, 0.75), FogStart: 0, FogEnd: 100000,
    GlobalShadows: false, EnvironmentDiffuseScale: 0,
    EnvironmentSpecularScale: 0, GeographicLatitude: 41.733299255371094,
    ShadowSoftness: 0.5, ExposureCompensation: 0,
  },
  // Default Sky/Atmosphere terverifikasi Lune Instance.new
  // (ADR-0043); ClockTime Lighting tidak terbaca refleksi Lune
  // sehingga tetap di luar tabel (hilang = error, bukan warning).
  Sky: {
    SkyboxBk: 'rbxasset://textures/sky/sky512_bk.tex',
    SkyboxDn: 'rbxasset://textures/sky/sky512_dn.tex',
    SkyboxFt: 'rbxasset://textures/sky/sky512_ft.tex',
    SkyboxLf: 'rbxasset://textures/sky/sky512_lf.tex',
    SkyboxRt: 'rbxasset://textures/sky/sky512_rt.tex',
    SkyboxUp: 'rbxasset://textures/sky/sky512_up.tex',
    SunTextureId: 'rbxasset://sky/sun.jpg',
    MoonTextureId: 'rbxasset://sky/moon.jpg',
    SunAngularSize: 21, MoonAngularSize: 11,
    CelestialBodiesShown: true, StarCount: 3000,
  },
  Atmosphere: {
    Density: 0.39500001072883606, Offset: 0,
    Color: dColor(0.7843137383460999, 0.6666666865348816, 0.42352941632270813),
    Decay: dColor(0.3607843220233917, 0.23529411852359772, 0.054901961237192154),
    Glare: 0, Haze: 0,
  },
  // Default PostEffect terverifikasi Lune Instance.new (ADR-0044).
  ColorCorrectionEffect: {
    Enabled: true, Brightness: 0, Contrast: 0, Saturation: 0,
    TintColor: WHITE,
  },
  BloomEffect: {
    Enabled: true, Intensity: 0.4000000059604645, Size: 24,
    Threshold: 0.949999988079071,
  },
  BlurEffect: { Enabled: true, Size: 24 },
  DepthOfFieldEffect: {
    Enabled: true, FarIntensity: 0.75,
    FocusDistance: 0.05000000074505806, InFocusRadius: 10,
    NearIntensity: 0.75,
  },
  SunRaysEffect: { Enabled: true, Intensity: 0.25, Spread: 1 },
  Model: { PrimaryPart: dRefNull() },
  Humanoid: {
    MaxHealth: 100, WalkSpeed: 16, JumpHeight: 7.2, JumpPower: 50,
    UseJumpPower: true, DisplayName: '', HipHeight: 0,
    RigType: dEnum('HumanoidRigType', 'R6'),
  },
  ProximityPrompt: {
    ActionText: 'Interact', ObjectText: '',
    MaxActivationDistance: 10, HoldDuration: 0,
    RequiresLineOfSight: true, Enabled: true,
    KeyboardKeyCode: dEnum('KeyCode', 'E'),
    Style: dEnum('ProximityPromptStyle', 'Default'),
  },
  ScreenGui: {
    DisplayOrder: 0, IgnoreGuiInset: false,
  },
  Frame: { Style: dEnum('FrameStyle', 'Custom') },
  TextLabel: { ...TEXT_DEFAULTS },
  TextButton: {
    ...TEXT_DEFAULTS, Active: true, AutoButtonColor: true, Modal: false,
    Style: dEnum('ButtonStyle', 'Custom'),
  },
  TextBox: {
    ...TEXT_DEFAULTS, Active: true, PlaceholderText: '',
    PlaceholderColor3: GREY, ClearTextOnFocus: true,
    MultiLine: false, TextEditable: true,
  },
  ImageLabel: {
    Image: '', ImageColor3: WHITE, ImageTransparency: 0,
    ScaleType: dEnum('ScaleType', 'Stretch'),
    SliceScale: 1, TileSize: dUDim2(1, 0, 1, 0),
    SliceCenter: { $type: 'Rect', value: { min: [0, 0], max: [0, 0] } },
    ImageRectOffset: dV2(0, 0), ImageRectSize: dV2(0, 0),
    ResampleMode: dEnum('ResamplerMode', 'Default'),
  },
  ImageButton: {
    Image: '', HoverImage: '', PressedImage: '',
    ImageColor3: WHITE, ImageTransparency: 0,
    ScaleType: dEnum('ScaleType', 'Stretch'), Active: true,
    SliceScale: 1, TileSize: dUDim2(1, 0, 1, 0),
    SliceCenter: { $type: 'Rect', value: { min: [0, 0], max: [0, 0] } },
    ImageRectOffset: dV2(0, 0), ImageRectSize: dV2(0, 0),
    ResampleMode: dEnum('ResamplerMode', 'Default'),
    AutoButtonColor: true, Modal: false,
    Style: dEnum('ButtonStyle', 'Custom'),
  },
  UICorner: { CornerRadius: dUDim(0, 8) },
  UIStroke: {
    Color: dColor(0, 0, 0), Thickness: 1, Transparency: 0,
    ApplyStrokeMode: dEnum('ApplyStrokeMode', 'Contextual'),
    LineJoinMode: dEnum('LineJoinMode', 'Round'),
    Enabled: true, ZIndex: 1,
  },
  UIPadding: {
    PaddingLeft: dUDim(0, 0), PaddingRight: dUDim(0, 0),
    PaddingTop: dUDim(0, 0), PaddingBottom: dUDim(0, 0),
  },
  UIListLayout: {
    FillDirection: dEnum('FillDirection', 'Vertical'),
    Padding: dUDim(0, 0),
    HorizontalAlignment: dEnum('HorizontalAlignment', 'Left'),
    VerticalAlignment: dEnum('VerticalAlignment', 'Top'),
    SortOrder: dEnum('SortOrder', 'Name'), Wraps: false,
    ItemLineAlignment: dEnum('ItemLineAlignment', 'Automatic'),
  },
  UIGridLayout: {
    CellSize: dUDim2(0, 100, 0, 100),
    CellPadding: dUDim2(0, 5, 0, 5),
    FillDirection: dEnum('FillDirection', 'Horizontal'),
    HorizontalAlignment: dEnum('HorizontalAlignment', 'Left'),
    VerticalAlignment: dEnum('VerticalAlignment', 'Top'),
    SortOrder: dEnum('SortOrder', 'Name'),
    FillDirectionMaxCells: 0,
    StartCorner: dEnum('StartCorner', 'TopLeft'),
  },
  UITableLayout: {
    FillDirection: dEnum('FillDirection', 'Vertical'),
    Padding: dUDim2(0, 0, 0, 0),
    HorizontalAlignment: dEnum('HorizontalAlignment', 'Left'),
    VerticalAlignment: dEnum('VerticalAlignment', 'Top'),
    SortOrder: dEnum('SortOrder', 'Name'),
    FillEmptySpaceColumns: false, FillEmptySpaceRows: false,
    MajorAxis: dEnum('TableMajorAxis', 'RowMajor'),
  },
  UIPageLayout: {
    // CurrentPage read-only di Roblox: tidak ditulis.
    Animated: true, Circular: false, TweenTime: 1,
    FillDirection: dEnum('FillDirection', 'Horizontal'),
    Padding: dUDim(0, 0),
    HorizontalAlignment: dEnum('HorizontalAlignment', 'Left'),
    VerticalAlignment: dEnum('VerticalAlignment', 'Top'),
    SortOrder: dEnum('SortOrder', 'LayoutOrder'),
    EasingDirection: dEnum('EasingDirection', 'Out'),
    EasingStyle: dEnum('EasingStyle', 'Quad'),
    GamepadInputEnabled: true,
    ScrollWheelInputEnabled: true,
    TouchInputEnabled: true,
  },
  UIFlexItem: {
    FlexMode: dEnum('UIFlexMode', 'None'),
    GrowRatio: 1, ShrinkRatio: 1,
    ItemLineAlignment: dEnum('ItemLineAlignment', 'Automatic'),
  },
  UIGradient: {
    Color: {
      $type: 'ColorSequence',
      value: [[0, [1, 1, 1]], [1, [1, 1, 1]]],
    },
    Transparency: {
      $type: 'NumberSequence',
      value: [[0, 0, 0], [1, 0, 0]],
    },
    Rotation: 0, Enabled: true, Offset: dV2(0, 0),
  },
  UIScale: { Scale: 1 },
  CanvasGroup: {
    ClipsDescendants: true, GroupTransparency: 0, GroupColor3: WHITE,
  },
  ScrollingFrame: {
    ClipsDescendants: true, CanvasSize: dUDim2(0, 0, 2, 0),
    CanvasPosition: dV2(0, 0), ScrollBarThickness: 12,
    ScrollingEnabled: true,
    AutomaticCanvasSize: dEnum('AutomaticSize', 'None'),
    ScrollingDirection: dEnum('ScrollingDirection', 'XY'),
    ElasticBehavior: dEnum('ElasticBehavior', 'WhenScrollable'),
    ScrollBarImageColor3: WHITE, ScrollBarImageTransparency: 0,
    TopImage: 'rbxasset://textures/ui/Scroll/scroll-top.png',
    MidImage: 'rbxasset://textures/ui/Scroll/scroll-middle.png',
    BottomImage: 'rbxasset://textures/ui/Scroll/scroll-bottom.png',
    VerticalScrollBarPosition:
      dEnum('VerticalScrollBarPosition', 'Right'),
    VerticalScrollBarInset: dEnum('ScrollBarInset', 'None'),
    HorizontalScrollBarInset: dEnum('ScrollBarInset', 'None'),
  },
  // ViewportFrame/WorldModel/Camera (ADR-0054; default Lune).
  ViewportFrame: {
    CurrentCamera: dRefNull(),
    Ambient: dColor(0.78431374, 0.78431374, 0.78431374),
    LightColor: dColor(0.54901963, 0.54901963, 0.54901963),
    LightDirection: dV3(-1, -1, -1),
    ImageColor3: WHITE, ImageTransparency: 0,
  },
  WorldModel: {},
  Camera: {
    FieldOfView: 70, CameraType: dEnum('CameraType', 'Fixed'),
  },
  UIAspectRatioConstraint: {
    AspectRatio: 1,
    AspectType: dEnum('AspectType', 'FitWithinMaxSize'),
    DominantAxis: dEnum('DominantAxis', 'Width'),
  },
  UISizeConstraint: {
    MaxSize: { $type: 'Vector2', value: [Infinity, Infinity] },
    MinSize: dV2(0, 0),
  },
  UITextSizeConstraint: { MaxTextSize: 100, MinTextSize: 1 },
  Script: {
    Disabled: false, RunContext: dEnum('RunContext', 'Legacy'),
  },
  LocalScript: { Disabled: false },
  ModuleScript: {},
  Sound: {
    SoundId: '', Volume: 0.5, Looped: false, PlaybackSpeed: 1,
    Playing: false, TimePosition: 0,
    RollOffMode: dEnum('RollOffMode', 'Inverse'),
    RollOffMinDistance: 10, RollOffMaxDistance: 10000,
    SoundGroup: { $type: 'Ref', value: null },
  },
  // Default animasi terverifikasi Lune Instance.new (ADR-0052).
  Animation: { AnimationId: '' },
  Animator: {},
  AnimationController: {},
  KeyframeSequence: {
    Loop: true, Priority: dEnum('AnimationPriority', 'Action'),
    AuthoredHipHeight: 2,
  },
  Keyframe: { Time: 0 },
  Pose: {
    CFrame: dCFrameIdentity(), Weight: 1,
    EasingStyle: dEnum('PoseEasingStyle', 'Linear'),
    EasingDirection: dEnum('PoseEasingDirection', 'In'),
  },
  KeyframeMarker: { Value: '' },
  Attachment: {
    CFrame: dCFrameIdentity(), Position: dV3(0, 0, 0), Visible: false,
  },
  PointLight: { Range: 8, Enabled: true },
  SpotLight: {
    Enabled: true, Range: 16, Angle: 90, Face: dEnum('NormalId', 'Front'),
  },
  SurfaceLight: {
    Enabled: true, Range: 16, Angle: 90, Face: dEnum('NormalId', 'Front'),
  },
  // Default efek terverifikasi Lune Instance.new (ADR-0049).
  ParticleEmitter: {
    Enabled: true, Rate: 20, Lifetime: dRange(5, 10),
    Speed: dRange(5, 5), SpreadAngle: dV2(0, 0),
    Acceleration: dV3(0, 0, 0), Drag: 0, LockedToPart: false,
    VelocityInheritance: 0,
    EmissionDirection: dEnum('NormalId', 'Top'),
    Shape: dEnum('ParticleEmitterShape', 'Box'),
    ShapeStyle: dEnum('ParticleEmitterShapeStyle', 'Volume'),
    ShapeInOut: dEnum('ParticleEmitterShapeInOut', 'Outward'),
    ShapePartial: 1,
    Texture: 'rbxasset://textures/particles/sparkles_main.dds',
    Color: dColorSeqWhite(), Size: dNumberSeq(1),
    Squash: dNumberSeq(0), Transparency: dNumberSeq(0),
    Rotation: dRange(0, 0), RotSpeed: dRange(0, 0),
    LightEmission: 0, LightInfluence: 0, ZOffset: 0, TimeScale: 1,
    FlipbookLayout: dEnum('ParticleFlipbookLayout', 'None'),
    FlipbookMode: dEnum('ParticleFlipbookMode', 'Loop'),
    FlipbookStartRandom: false, WindAffectsDrag: false,
  },
  Beam: {
    Enabled: true, Attachment0: dRefNull(), Attachment1: dRefNull(),
    Width0: 1, Width1: 1, CurveSize0: 0, CurveSize1: 0,
    Segments: 10, Texture: '', TextureLength: 1, TextureSpeed: 1,
    TextureMode: dEnum('TextureMode', 'Stretch'),
    Color: dColorSeqWhite(), Transparency: dNumberSeq(0.5),
    FaceCamera: false, LightEmission: 0, LightInfluence: 0,
    ZOffset: 0, Brightness: 1,
  },
  Trail: {
    Enabled: true, Attachment0: dRefNull(), Attachment1: dRefNull(),
    Lifetime: 2, MinLength: 0.10000000149011612, MaxLength: 0,
    Texture: '', TextureLength: 1,
    TextureMode: dEnum('TextureMode', 'Stretch'),
    Color: dColorSeqWhite(), Transparency: dNumberSeq(0.5),
    WidthScale: dNumberSeq(1), FaceCamera: false,
    LightEmission: 0, LightInfluence: 0, Brightness: 1,
  },
  // Default preset terverifikasi Lune Instance.new (ADR-0056).
  Fire: {
    Enabled: true, Heat: 9, Size: 5, TimeScale: 1,
    Color: dColor(0.92549026, 0.54509807, 0.27450982),
    SecondaryColor: dColor(0.54509807, 0.3137255, 0.21568629),
  },
  Smoke: {
    Enabled: true, Opacity: 0.5, RiseVelocity: 1, Size: 1,
    TimeScale: 1, Color: dColor(1, 1, 1),
  },
  Sparkles: {
    Enabled: true, TimeScale: 1,
    SparkleColor: dColor(0.5647059, 0.098039225, 1),
  },
  BillboardGui: {
    StudsOffset: dV3(0, 0, 0),
    // Default MaxDistance = inf: tidak bisa ada di bundle JSON,
    // jadi nilai finite yang hilang selalu error.
    MaxDistance: { $type: 'NonFinite', value: 'Infinity' },
    AlwaysOnTop: false, LightInfluence: 0, Brightness: 1,
    ClipsDescendants: false, Active: false, Adornee: dRefNull(),
  },
  SurfaceGui: {
    Face: dEnum('NormalId', 'Front'), CanvasSize: dV2(800, 600),
    AlwaysOnTop: false, LightInfluence: 0, PixelsPerStud: 50,
    Brightness: 1, ClipsDescendants: false, Active: true,
    MaxDistance: 0, Adornee: dRefNull(),
  },
  // Default constraint terverifikasi Lune (ADR-0053). Cap inf
  // Roblox tidak bisa di bundle JSON: NonFinite Infinity, nilai
  // finite yang hilang selalu error (pola BillboardGui).
  WeldConstraint: {
    Enabled: true,
    Part0: dRefNull(), Part1: dRefNull(),
  },
  HingeConstraint: {
    Enabled: true, Visible: false,
    Attachment0: dRefNull(), Attachment1: dRefNull(),
    ActuatorType: dEnum('ActuatorType', 'None'),
    AngularSpeed: 0, LimitsEnabled: false,
    LowerAngle: -45, UpperAngle: 45, MotorMaxTorque: 0,
    MotorMaxAcceleration: 500000, Restitution: 0,
    ServoMaxTorque: 0, TargetAngle: 0,
    AngularResponsiveness: 45, Radius: 0.15,
  },
  SpringConstraint: {
    Enabled: true, Visible: false,
    Attachment0: dRefNull(), Attachment1: dRefNull(),
    Coils: 3, Damping: 0, FreeLength: 1, LimitsEnabled: false,
    MaxForce: { $type: 'NonFinite', value: 'Infinity' },
    MaxLength: 5, MinLength: 0, Radius: 0.4, Stiffness: 0,
    Thickness: 0.1,
  },
  RopeConstraint: {
    Enabled: true, Visible: false,
    Attachment0: dRefNull(), Attachment1: dRefNull(),
    Length: 5, Restitution: 0, Thickness: 0.1,
    WinchEnabled: false, WinchForce: 10000,
    WinchResponsiveness: 45, WinchSpeed: 2, WinchTarget: 5,
  },
  RodConstraint: {
    Enabled: true, Visible: false,
    Attachment0: dRefNull(), Attachment1: dRefNull(),
    Length: 5, LimitAngle0: 90, LimitAngle1: 90,
    LimitsEnabled: false, Thickness: 0.1,
  },
  BallSocketConstraint: {
    Enabled: true, Visible: false,
    Attachment0: dRefNull(), Attachment1: dRefNull(),
    LimitsEnabled: false, MaxFrictionTorque: 0, Radius: 0.15,
    Restitution: 0, TwistLimitsEnabled: false, UpperAngle: 45,
    TwistLowerAngle: -45, TwistUpperAngle: 45,
  },
  PrismaticConstraint: {
    Enabled: true, Visible: false,
    Attachment0: dRefNull(), Attachment1: dRefNull(),
    ActuatorType: dEnum('ActuatorType', 'None'),
    LimitsEnabled: false, LowerLimit: 0, UpperLimit: 5,
    MotorMaxForce: 0,
    MotorMaxAcceleration: { $type: 'NonFinite', value: 'Infinity' },
    Restitution: 0, ServoMaxForce: 0, Size: 0.15, Speed: 0,
    TargetPosition: 0,
  },
  CylindricalConstraint: {
    Enabled: true, Visible: false,
    Attachment0: dRefNull(), Attachment1: dRefNull(),
    ActuatorType: dEnum('ActuatorType', 'None'),
    AngularActuatorType: dEnum('ActuatorType', 'None'),
    AngularLimitsEnabled: false, AngularRestitution: 0,
    AngularSpeed: 0, InclinationAngle: 0, LimitsEnabled: false,
    LowerAngle: -45, LowerLimit: 0,
    MotorMaxAngularAcceleration: 500000, MotorMaxForce: 0,
    MotorMaxTorque: 0,
    MotorMaxAcceleration: { $type: 'NonFinite', value: 'Infinity' },
    Restitution: 0, ServoMaxForce: 0, ServoMaxTorque: 0,
    Size: 0.15, Speed: 0, TargetAngle: 0, TargetPosition: 0,
    UpperAngle: 45, UpperLimit: 5, AngularResponsiveness: 45,
  },
  Torque: {
    Enabled: true, Visible: false,
    Attachment0: dRefNull(), Attachment1: dRefNull(),
    RelativeTo: dEnum('ActuatorRelativeTo', 'Attachment0'),
    Torque: dV3(0, 0, 0),
  },
  // Default mover terverifikasi Lune (ADR-0057). Legacy
  // BodyMover tanpa Enabled; cap inf MaxVelocity/
  // MaxAngularVelocity = NonFinite Infinity.
  BodyVelocity: {
    Velocity: dV3(0, 2, 0),
    MaxForce: dV3(4000, 4000, 4000), P: 1250,
  },
  BodyForce: { Force: dV3(0, 1, 0) },
  BodyGyro: {
    CFrame: dCFrameIdentity(),
    MaxTorque: dV3(400000, 0, 400000), P: 3000, D: 500,
  },
  BodyPosition: {
    Position: dV3(0, 50, 0),
    MaxForce: dV3(4000, 4000, 4000), P: 10000, D: 1250,
  },
  AlignPosition: {
    Enabled: true, Visible: false,
    Attachment0: dRefNull(), Attachment1: dRefNull(),
    Mode: dEnum('PositionAlignmentMode', 'TwoAttachment'),
    Position: dV3(0, 0, 0), MaxForce: 10000,
    MaxVelocity: { $type: 'NonFinite', value: 'Infinity' },
    Responsiveness: 10, RigidityEnabled: false,
    ReactionForceEnabled: false, ApplyAtCenterOfMass: false,
  },
  AlignOrientation: {
    Enabled: true, Visible: false,
    Attachment0: dRefNull(), Attachment1: dRefNull(),
    Mode: dEnum('OrientationAlignmentMode', 'TwoAttachment'),
    CFrame: dCFrameIdentity(), MaxTorque: 10000,
    MaxAngularVelocity: { $type: 'NonFinite', value: 'Infinity' },
    Responsiveness: 10, RigidityEnabled: false,
    ReactionTorqueEnabled: false, PrimaryAxisOnly: false,
    AlignType: dEnum('AlignType', 'AllAxes'),
  },
  LinearVelocity: {
    Enabled: true, Visible: false,
    Attachment0: dRefNull(), Attachment1: dRefNull(),
    VectorVelocity: dV3(0, 0, 0), PlaneVelocity: dV2(0, 0),
    LineVelocity: 0,
    VelocityConstraintMode: dEnum('VelocityConstraintMode', 'Vector'),
    MaxForce: 1000, MaxAxesForce: dV3(1000, 1000, 1000),
    MaxPlanarAxesForce: dV2(1000, 1000),
    ForceLimitsEnabled: true,
    ForceLimitMode: dEnum('ForceLimitMode', 'Magnitude'),
    RelativeTo: dEnum('ActuatorRelativeTo', 'World'),
    LineDirection: dV3(1, 0, 0),
    PrimaryTangentAxis: dV3(1, 0, 0),
    SecondaryTangentAxis: dV3(0, 1, 0),
    ReactionForceEnabled: true,
  },
  AngularVelocity: {
    Enabled: true, Visible: false,
    Attachment0: dRefNull(), Attachment1: dRefNull(),
    AngularVelocity: dV3(0, 0, 0), MaxTorque: 0,
    RelativeTo: dEnum('ActuatorRelativeTo', 'World'),
    ReactionTorqueEnabled: false,
  },
  // Pathfinding lokal (ADR-0058): default Lune.
  PathfindingLink: {
    Attachment0: dRefNull(), Attachment1: dRefNull(),
    Label: '', IsBidirectional: true,
  },
  PathfindingModifier: { Label: '', PassThrough: false },
  PathfindingService: { EmptyCutoff: 0.16 },
  Workspace: { Gravity: 196.2, FallenPartsDestroyHeight: -500 },
  Weld: {
    Part0: dRefNull(), Part1: dRefNull(), Enabled: true,
    C0: dCFrameIdentity(), C1: dCFrameIdentity(),
  },
  Motor6D: {
    Part0: dRefNull(), Part1: dRefNull(), Enabled: true,
    C0: dCFrameIdentity(), C1: dCFrameIdentity(),
  },
  ObjectValue: {},
  StringValue: {},
  NumberValue: {},
  IntValue: {},
  BoolValue: {},
  Color3Value: {},
  Vector3Value: {},
  CFrameValue: {},
  BrickColorValue: {},
};

const CLASS_GROUPS = [
  [new Set([
    'Part', 'SpawnLocation', 'MeshPart', 'WedgePart',
    'CornerWedgePart', 'TrussPart', 'Seat', 'VehicleSeat',
    'Terrain',
  ]), BASE_PART_DEFAULTS],
  [new Set(['DataModelMesh', 'BevelMesh', 'SpecialMesh', 'BlockMesh', 'CylinderMesh']),
    { Scale: dV3(1, 1, 1), Offset: dV3(0, 0, 0), VertexColor: dV3(1, 1, 1) }],
  [new Set(['BevelMesh', 'BlockMesh', 'CylinderMesh']), { Bevel: 0, Bulge: 0 }],
  [new Set([
    'Frame', 'ScrollingFrame', 'CanvasGroup', 'TextLabel',
    'TextButton', 'TextBox', 'ImageLabel', 'ImageButton',
    'ViewportFrame',
  ]), GUI_OBJECT_DEFAULTS],
  [new Set(['ScreenGui', 'BillboardGui', 'SurfaceGui']),
    LAYER_GUI_DEFAULTS],
  [new Set(['PointLight', 'SpotLight', 'SurfaceLight']),
    LIGHT_DEFAULTS],
];

/** Default property class, atau undefined bila tidak dikenal. */
const mergedDefaultsCache = new Map();
export function classPropertyDefault(className, property) {
  if (className === 'MeshPart' && property === 'TextureId') property = 'TextureID';
  let merged = mergedDefaultsCache.get(className);
  if (!merged) {
    merged = {};
    for (const [classes, defaults] of CLASS_GROUPS) {
      if (classes.has(className)) Object.assign(merged, defaults);
    }
    Object.assign(merged, CLASS_DEFAULTS[className] ?? {});
    mergedDefaultsCache.set(className, merged);
  }
  return merged[property];
}

/**
 * Property kanonis sebelum tulis proyek / diff / banding
 * round-trip: alias lama tidak boleh ikut tertulis atau jadi
 * mismatch palsu lawan reimpor exporter (yang hanya menulis
 * nama kanonis). MeshPart TextureId -> TextureID; Sparkles
 * Color (alias deprecated, ADR-0056) -> SparkleColor, dan
 * SparkleColor menang bila bundle membawa keduanya konflik.
 * Input tidak dimutasi.
 */
const FONT_FROM_ENUM = {
  Legacy: ['LegacyArial', 'Regular'],
  Arial: ['Arial', 'Regular'],
  ArialBold: ['Arial', 'Bold'],
  SourceSans: ['SourceSansPro', 'Regular'],
  SourceSansBold: ['SourceSansPro', 'Bold'],
  SourceSansLight: ['SourceSansPro', 'Light'],
  SourceSansSemibold: ['SourceSansPro', 'SemiBold'],
  SourceSansItalic: ['SourceSansPro', 'Regular', 'Italic'],
  Gotham: ['GothamSSm', 'Regular'],
  GothamMedium: ['GothamSSm', 'Medium'],
  GothamBold: ['GothamSSm', 'Bold'],
  GothamBlack: ['GothamSSm', 'Heavy'],
  Code: ['Inconsolata', 'Regular'],
  Montserrat: ['Montserrat', 'Regular'],
  FredokaOne: ['FredokaOne', 'Regular'],
  Nunito: ['Nunito', 'Regular'],
  BuilderSans: ['BuilderSans', 'Regular'],
  BuilderSansMedium: ['BuilderSans', 'Medium'],
  BuilderSansBold: ['BuilderSans', 'Bold'],
  BuilderSansExtraBold: ['BuilderSans', 'ExtraBold'],
  Arimo: ['Arimo', 'Regular'],
  ArimoBold: ['Arimo', 'Bold'],
};
const TEXT_CLASSES = new Set(['TextLabel', 'TextButton', 'TextBox']);

export function canonicalProperties(inst) {
  const props = inst.properties ?? {};
  if (TEXT_CLASSES.has(inst.className) && 'Font' in props) {
    // Font legacy -> FontFace kanonis (slice44): exporter
    // reimpor hanya menulis FontFace; FontFace authored
    // menang bila bundle membawa keduanya. Nama legacy tak
    // dikenal dibiarkan apa adanya (error jelas di Rojo,
    // bukan hilang diam-diam).
    const font = props.Font;
    const name = isRecord(font) && font.$type === 'Enum'
      && isRecord(font.value) && font.value.enum === 'Font'
      ? font.value.name : null;
    const spec = name ? FONT_FROM_ENUM[name] : undefined;
    if (spec || 'FontFace' in props) {
      const { Font, ...canonical } = props;
      canonical.FontFace ??= {
        $type: 'Font',
        value: {
          family: `rbxasset://fonts/families/${spec[0]}.json`,
          weight: spec[1], style: spec[2] ?? 'Normal',
        },
      };
      return canonical;
    }
  }
  if (inst.className === 'MeshPart' && 'TextureId' in props) {
    const { TextureId, ...canonical } = props;
    canonical.TextureID ??= TextureId;
    return canonical;
  }
  if (inst.className === 'Sparkles' && 'Color' in props) {
    const { Color, ...canonical } = props;
    canonical.SparkleColor ??= Color;
    return canonical;
  }
  return props;
}

function isRefValue(value) {
  return isRecord(value) && value.$type === 'Ref';
}

// Hash cepat (cyrb53) untuk bucketing subtree; kecocokan persis
// tetap diverifikasi rekursif, hash hanya memilih kandidat.
function hashString(text) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507)
    ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507)
    ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16)}-${(h1 >>> 0).toString(16)}`;
}

/**
 * Bandingkan bundle edit vs bundle hasil reimpor .rbxl (Lune
 * exporter). Return { errors, warnings }:
 * - errors: korupsi inti (struktur, CFrame/Size/Text/Value,
 *   script, atribut, tags, target Ref, nilai property berubah,
 *   property hilang/muncul yang BUKAN default class-nya).
 * - warnings: property hilang/muncul yang persis default class
 *   (konsisten exporter non-default-only).
 *
 * Sibling duplikat (nama+kelas sama) dicocokkan rekursif per
 * subtree utuh — bukan urutan/indeks sibling — dengan pemetaan
 * identitas expected->actual yang konsisten untuk target Ref:
 * Ref ke sibling duplikat tertentu harus menunjuk instance yang
 * terpetakan dari target itu, bukan sibling sejenis lain
 * (Dot PR#40 P2-02).
 */
export function compareBundles(expected, actual, options = {}) {
  const canonicalBundle = (bundle) => ({ ...bundle, instances: bundle.instances.map((inst) =>
    inst.className === 'MeshPart' || inst.className === 'Sparkles'
      || TEXT_CLASSES.has(inst.className)
      ? { ...inst, properties: canonicalProperties(inst) } : inst) });
  expected = canonicalBundle(expected);
  actual = canonicalBundle(actual);
  const index = (bundle) => {
    const byId = new Map(bundle.instances.map((i) => [i.id, i]));
    const children = new Map();
    for (const inst of bundle.instances) {
      if (!children.has(inst.parentId)) children.set(inst.parentId, []);
      children.get(inst.parentId).push(inst);
    }
    const scripts = new Map(
      bundle.scripts.map((s) => [s.instanceId, s.source]));
    const root = bundle.instances.find((i) => i.parentId === null);
    // Hash struktural subtree (Ref = nama/kelas target saja,
    // anti-siklus), lalu hash sadar-Ref yang memasukkan hash
    // struktural target Ref: sibling duplikat yang subtree-nya
    // beda — atau menunjuk target Ref yang beda — terpisah bucket.
    const structuralHash = new Map();
    const refAwareHash = new Map();
    const propForHash = (value, withRefTarget) => {
      if (isRefValue(value)) {
        if (value.value === null || value.value === undefined) {
          return { $type: 'Ref', value: null };
        }
        const target = byId.get(value.value);
        return {
          $type: 'Ref',
          target: target
            ? `${target.name} ${target.className}` : 'missing',
          ...(withRefTarget && target
            ? { targetHash: structuralHash.get(target.id) } : {}),
        };
      }
      return value;
    };
    const hashValue = (value) => {
      if (typeof value === 'number') {
        return Number(value.toPrecision(6));
      }
      if (Array.isArray(value)) return value.map(hashValue);
      if (isRecord(value)) {
        return Object.fromEntries(Object.entries(value).map(
          ([k, v]) => [k, hashValue(v)]));
      }
      return value;
    };
    const mapForHash = (inst, map, kind, withRefTarget) => {
      const entries = [];
      for (const k of Object.keys(map ?? {}).sort()) {
        const v = map[k];
        // Property = default class setara dengan tidak ada
        // (exporter non-default-only): samakan hash-nya supaya
        // bucketing tidak memisahkan subtree yang setara.
        if (kind === 'property' && inst.className === 'ViewportFrame'
          && k === 'CurrentCamera') continue;
        if (kind === 'property' && !CORE_PROPERTIES.has(k)) {
          const def = classPropertyDefault(inst.className, k);
          if (def !== undefined && valuesEqual(v, def)) continue;
        }
        entries.push(
          `${k}=${JSON.stringify(hashValue(propForHash(v, withRefTarget)))}`);
      }
      return entries.join(';');
    };
    const subtreeHasRef = new Map();
    const computeStructural = (inst) => {
      if (structuralHash.has(inst.id)) return structuralHash.get(inst.id);
      structuralHash.set(inst.id, 'cycle');
      const childList = children.get(inst.id) ?? [];
      const childHashes = childList.map(computeStructural).sort();
      const ownRef = [...Object.values(inst.properties ?? {}),
        ...Object.values(inst.attributes ?? {})].some(isRefValue);
      subtreeHasRef.set(inst.id, ownRef
        || childList.some((c) => subtreeHasRef.get(c.id)));
      const hash = hashString([
        inst.name, inst.className,
        mapForHash(inst, inst.properties, 'property', false),
        mapForHash(inst, inst.attributes, 'atribut', false),
        [...(inst.tags ?? [])].sort().join(','),
        scripts.get(inst.id) ?? '',
        childHashes.join(','),
      ].join('|'));
      structuralHash.set(inst.id, hash);
      return hash;
    };
    const computeRefAware = (inst) => {
      if (refAwareHash.has(inst.id)) return refAwareHash.get(inst.id);
      // Subtree tanpa Ref sama sekali: hash struktural sudah
      // cukup membedakan, tidak perlu hash kedua — tapi semua
      // descendant tetap wajib terisi refAwareHash-nya, kalau
      // tidak mereka jatuh ke bucket undefined yang sama.
      if (!subtreeHasRef.get(inst.id)) {
        const assign = (node) => {
          refAwareHash.set(node.id, structuralHash.get(node.id));
          for (const child of children.get(node.id) ?? []) {
            assign(child);
          }
        };
        assign(inst);
        return structuralHash.get(inst.id);
      }
      refAwareHash.set(inst.id, 'cycle');
      const childHashes = (children.get(inst.id) ?? [])
        .map(computeRefAware).sort();
      const hash = hashString([
        structuralHash.get(inst.id),
        mapForHash(inst, inst.properties, 'property', true),
        mapForHash(inst, inst.attributes, 'atribut', true),
        childHashes.join(','),
      ].join('|'));
      refAwareHash.set(inst.id, hash);
      return hash;
    };
    if (root) {
      computeStructural(root);
      computeRefAware(root);
    }
    return {
      byId, children, scripts, root, structuralHash, refAwareHash,
    };
  };
  const exp = index(expected);
  const act = index(actual);
  if (!exp.root || !act.root) {
    return {
      errors: ['root DataModel hilang di salah satu bundle'],
      warnings: [],
    };
  }

  // Pemetaan identitas expected id -> actual id (+ kebalikannya),
  // jurnal untuk rollback percobaan kandidat duplikat yang gagal.
  const mapping = new Map();
  const reverseMapping = new Map();
  const journal = [];
  const mapPair = (eId, aId) => {
    mapping.set(eId, aId);
    reverseMapping.set(aId, eId);
    journal.push([eId, aId]);
  };
  const rollback = (mark) => {
    while (journal.length > mark) {
      const [eId, aId] = journal.pop();
      if (mapping.get(eId) === aId) mapping.delete(eId);
      if (reverseMapping.get(aId) === eId) reverseMapping.delete(aId);
    }
  };

  const compareValueMap = (e, a, eMap, aMap, path, kind, out) => {
    const keys = Object.keys(eMap);
    for (const key of Object.keys(aMap)) {
      if (!(key in eMap)) keys.push(key);
    }
    for (const key of keys) {
      const inE = key in eMap;
      const inA = key in aMap;
      if (kind === 'atribut') {
        if (!inE || !inA) {
          out.errors.push(`${path}: atribut ${key} berubah/hilang`);
          continue;
        }
      } else if (inE && !inA) {
        // CollisionFidelity tersimpan di .rbxl via Rojo, tetapi
        // refleksi Lune 0.11 tidak bisa membacanya kembali
        // (malformed property info): lossy ter-warning, bukan korupsi.
        // CurrentCamera ViewportFrame tersimpan di .rbxl via
        // Rojo, tetapi refleksi Lune gagal membacanya kembali
        // ("CurrentCamera is not a valid member of Workspace",
        // ADR-0054): lossy ter-warning; host memakai Camera
        // descendant pertama sebagai fallback.
        if (e.className === 'ViewportFrame' && key === 'CurrentCamera') {
          out.warnings.push(
            `${path}: property ${key} tidak terbaca exporter Lune `
            + '(lossy reimpor; retensi di .rbxl tidak terverifikasi refleksi Lune)');
          continue;
        }
        if (e.className === 'MeshPart' && key === 'CollisionFidelity') {
          out.warnings.push(
            `${path}: property ${key} tidak terbaca exporter Lune `
            + '(lossy reimpor; retensi di .rbxl tidak terverifikasi refleksi Lune)');
          continue;
        }
        const def = classPropertyDefault(e.className, key);
        if (!CORE_PROPERTIES.has(key) && def !== undefined
          && valuesEqual(eMap[key], def)) {
          out.warnings.push(
            `${path}: property ${key} hilang di reimpor `
            + '(nilai = default class)');
        } else {
          out.errors.push(
            `${path}: property ${key} hilang di reimpor `
            + '(bukan default class: korupsi)');
        }
        continue;
      } else if (!inE && inA) {
        const def = classPropertyDefault(a.className, key);
        // BodyColors *Color (BrickColor) diturunkan exporter dari
        // *Color3 pasangannya (refleksi Lune tidak bisa membaca
        // BrickColor-nya): kemunculannya deterministik dari
        // Color3 yang sudah dibandingkan, jadi warning (Dot PR65).
        const derivedBrick = a.className === 'BodyColors'
          && /Color$/.test(key) && `${key}3` in aMap;
        if (derivedBrick) {
          out.warnings.push(
            `${path}: property ${key} muncul di reimpor `
            + '(BrickColor turunan Color3 pasangan)');
        } else if (!CORE_PROPERTIES.has(key) && def !== undefined
          && valuesEqual(aMap[key], def)) {
          out.warnings.push(
            `${path}: property ${key} muncul di reimpor `
            + '(nilai = default class)');
        } else {
          out.errors.push(
            `${path}: property ${key} muncul di reimpor `
            + '(bukan default class: korupsi)');
        }
        continue;
      }
      const eValue = eMap[key];
      const aValue = aMap[key];
      if (isRefValue(eValue) || isRefValue(aValue)) {
        const eTarget = isRefValue(eValue) ? eValue.value : undefined;
        const aTarget = isRefValue(aValue) ? aValue.value : undefined;
        if (eTarget === null || eTarget === undefined
          || aTarget === null || aTarget === undefined) {
          const eNull = eTarget === null || eTarget === undefined;
          const aNull = aTarget === null || aTarget === undefined;
          if (eNull !== aNull) {
            out.errors.push(
              `${path}: ${kind} ${key} Ref berubah null<->target`);
          }
          continue;
        }
        // Identitas target harus konsisten dengan pemetaan
        // subtree: target yang sudah terpetakan wajib sama;
        // yang belum terpetakan dipaku sekarang dan diverifikasi
        // saat subtree target dicocokkan.
        if ((mapping.has(eTarget) && mapping.get(eTarget) !== aTarget)
          || (reverseMapping.has(aTarget)
            && reverseMapping.get(aTarget) !== eTarget)) {
          out.errors.push(
            `${path}: ${kind} ${key} Ref menunjuk instance lain `
            + 'dari yang terpetakan (identitas sibling duplikat)');
        } else if (!mapping.has(eTarget)) {
          mapPair(eTarget, aTarget);
        }
        continue;
      }
      if (!valuesEqual(eValue, aValue)) {
        out.errors.push(
          `${path}: ${kind} ${key} berubah `
          + `${JSON.stringify(canonical(eValue))} -> `
          + `${JSON.stringify(canonical(aValue))}`);
      }
    }
  };

  const matchInstance = (e, a, path) => {
    const out = { errors: [], warnings: [] };
    if ((mapping.has(e.id) && mapping.get(e.id) !== a.id)
      || (reverseMapping.has(a.id) && reverseMapping.get(a.id) !== e.id)) {
      out.errors.push(
        `${path}: identitas instance bertabrakan dengan pemetaan Ref`);
      return out;
    }
    if (!mapping.has(e.id)) mapPair(e.id, a.id);
    if (e.name !== a.name || e.className !== a.className) {
      out.errors.push(
        `${path}: nama/kelas berubah ${e.name}/${e.className} -> `
        + `${a.name}/${a.className}`);
    }
    compareValueMap(
      e, a, e.properties ?? {}, a.properties ?? {}, path, 'property', out);
    compareValueMap(
      e, a, e.attributes ?? {}, a.attributes ?? {}, path, 'atribut', out);
    const eTags = [...(e.tags ?? [])].sort();
    const aTags = [...(a.tags ?? [])].sort();
    if (!valuesEqual(eTags, aTags)) {
      out.errors.push(`${path}: tags berubah ${eTags} -> ${aTags}`);
    }
    if (SCRIPT_CLASSES.has(e.className)
      && exp.scripts.get(e.id) !== act.scripts.get(a.id)) {
      out.errors.push(`${path}: source script berubah`);
    }
    // Anak: kelompok nama+kelas; kandidat diurut hash subtree
    // sadar-Ref persis dulu, lalu hash struktural, lalu sisanya.
    const groupChildren = (side, parent) => {
      const groups = new Map();
      for (const child of side.children.get(parent.id) ?? []) {
        const key = `${child.name} ${child.className}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(child);
      }
      return groups;
    };
    const eGroups = groupChildren(exp, e);
    const aGroups = groupChildren(act, a);
    for (const key of new Set([...eGroups.keys(), ...aGroups.keys()])) {
      const eList = eGroups.get(key) ?? [];
      const aList = aGroups.get(key) ?? [];
      if (eList.length !== aList.length) {
        out.errors.push(
          `${path}: jumlah anak '${key}' `
          + `${eList.length} -> ${aList.length}`);
        continue;
      }
      if (eList.length === 1) {
        const child = eList[0];
        const result = matchInstance(
          child, aList[0], `${path}/${child.name}[${child.className}]`);
        out.errors.push(...result.errors);
        out.warnings.push(...result.warnings);
        continue;
      }
      const used = new Set();
      const buckets = new Map();
      for (const candidate of aList) {
        const hash = act.refAwareHash.get(candidate.id);
        if (!buckets.has(hash)) buckets.set(hash, []);
        buckets.get(hash).push(candidate);
      }
      const bucketPointer = new Map();
      for (const child of eList) {
        const childPath = `${path}/${child.name}[${child.className}]`;
        const hash = exp.refAwareHash.get(child.id);
        const bucket = buckets.get(hash) ?? [];
        let pointer = bucketPointer.get(hash) ?? 0;
        while (pointer < bucket.length && used.has(bucket[pointer].id)) {
          pointer += 1;
        }
        bucketPointer.set(hash, pointer);
        let committed = null;
        let bestDiagnostic = null;
        const tryCandidate = (candidate) => {
          const mark = journal.length;
          const result = matchInstance(child, candidate, childPath);
          if (result.errors.length === 0) {
            committed = { candidate, result };
            return true;
          }
          rollback(mark);
          if (!bestDiagnostic
            || result.errors.length < bestDiagnostic.result.errors.length) {
            bestDiagnostic = { candidate, result };
          }
          return false;
        };
        // Fase 1: kandidat hash subtree persis (bucket). Ini
        // jalur umum ribuan sibling duplikat identik: kandidat
        // pertama langsung persis, tanpa scan seluruh grup.
        for (let i = pointer; i < bucket.length && !committed; i += 1) {
          if (!used.has(bucket[i].id)) tryCandidate(bucket[i]);
        }
        // Fase 2 (hanya bila tidak ada yang persis): kandidat
        // hash struktural sama, lalu sisanya, untuk diagnostik.
        if (!committed) {
          const fallback = aList.filter((c) => !used.has(c.id)
            && act.refAwareHash.get(c.id) !== hash);
          fallback.sort((x, y) => {
            const xSame = act.structuralHash.get(x.id)
              === exp.structuralHash.get(child.id) ? 0 : 1;
            const ySame = act.structuralHash.get(y.id)
              === exp.structuralHash.get(child.id) ? 0 : 1;
            return xSame - ySame;
          });
          for (const candidate of fallback) {
            if (tryCandidate(candidate)) break;
            // Beda hash tidak akan persis kecuali beda hanya
            // default-omitted; satu diagnostik terbaik cukup
            // kecuali kandidat berikutnya hash struktural sama.
            if (act.structuralHash.get(candidate.id)
              !== exp.structuralHash.get(child.id)) break;
          }
        }
        if (!committed && bestDiagnostic) {
          // Tidak ada kandidat persis: commit diagnostik terbaik
          // (pemetaan + error) supaya laporan menunjuk beda nyata.
          const mark = journal.length;
          const result = matchInstance(
            child, bestDiagnostic.candidate, childPath);
          committed = { candidate: bestDiagnostic.candidate, result };
          void mark;
        }
        if (committed) {
          used.add(committed.candidate.id);
          out.errors.push(...committed.result.errors);
          out.warnings.push(...committed.result.warnings);
        }
      }
    }
    return out;
  };

  const result = matchInstance(exp.root, act.root, exp.root.name);
  // Terrain (ADR-0047 + fix Dot PR#77 P2): dua mode terpisah.
  // - 'lossy' (default, download rekonstruksi Rojo): voxel tidak
  //   ikut rekonstruksi, terrainProxy reimpor kosong/berbeda =
  //   warning eksplisit, bukan error dan bukan dianggap sama.
  // - 'strict' (mode save ke file asli, exportBundleDiff): diff
  //   diterapkan ke place asli yang voxelnya wajib utuh, jadi
  //   terrainProxy reimpor yang berbeda/hilang (mis. instance
  //   Terrain terhapus di jalur Lune) = ERROR, save gagal —
  //   tidak boleh lolos sebagai warning sambil mengklaim data
  //   asli terpreservasi.
  const expectedTerrain = expected.terrainProxy ?? null;
  const actualTerrain = actual.terrainProxy ?? null;
  if (!valuesEqual(expectedTerrain, actualTerrain)) {
    if (options.terrainProxy === 'strict') {
      result.errors.push(
        'terrainProxy berubah/hilang pada reimpor mode save '
        + 'file asli: voxel Terrain tidak utuh terpreservasi, '
        + 'save ditolak (terrainProxy bundle edit wajib sama '
        + 'persis dengan hasil reimpor place asli)');
    } else {
      result.warnings.push(
        'terrainProxy berubah/hilang pada reimpor '
        + '(voxel Terrain tidak ikut rekonstruksi Rojo; '
        + 'mode save ke file asli mempertahankan voxel bila '
        + 'terrainProxy tidak diedit)');
    }
  }
  if (expected.instances.length !== actual.instances.length) {
    result.errors.push(
      `jumlah instance ${expected.instances.length} -> `
      + `${actual.instances.length}`);
  }
  return result;
}
