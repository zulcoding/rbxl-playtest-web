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
      detail: 'terrainProxy bundle tidak ditulis ke .rbxl '
        + '(voxel Terrain di luar scope save-back v1)',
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
    for (const [name, value] of Object.entries(inst.properties ?? {})) {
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

/**
 * Bandingkan bundle edit vs bundle hasil reimpor .rbxl (Lune
 * exporter). Struktur dicocokkan per pohon (nama+kelas, sibling
 * duplikat sebagai multiset kanonis) karena id hasil ekspor ulang
 * bisa beda dari id edit. Return { errors, warnings }:
 * - errors: korupsi inti (struktur, CFrame/Size/Text/Value,
 *   script, atribut, tags, target Ref, nilai property berubah).
 * - warnings: property hilang/muncul yang konsisten dengan
 *   exporter non-default-only (nilai = default dihilangkan).
 */
export function compareBundles(expected, actual) {
  const errors = [];
  const warnings = [];
  const index = (bundle) => {
    const byId = new Map(bundle.instances.map((i) => [i.id, i]));
    const children = new Map();
    for (const inst of bundle.instances) {
      if (!children.has(inst.parentId)) children.set(inst.parentId, []);
      children.get(inst.parentId).push(inst);
    }
    const scripts = new Map(
      bundle.scripts.map((s) => [s.instanceId, s.source]));
    // Jalur struktural per instance untuk membandingkan target Ref
    // tanpa bergantung id: segmen nama+kelas+indeks sibling sejenis.
    const pathOf = new Map();
    const assign = (inst, prefix) => {
      pathOf.set(inst.id, prefix);
      const groups = new Map();
      for (const child of children.get(inst.id) ?? []) {
        const key = `${child.name} ${child.className}`;
        const n = groups.get(key) ?? 0;
        groups.set(key, n + 1);
        assign(child, `${prefix}/${child.name}[${child.className}#${n}]`);
      }
    };
    const root = bundle.instances.find((i) => i.parentId === null);
    if (root) assign(root, root.name);
    return { byId, children, scripts, pathOf, root };
  };
  const exp = index(expected);
  const act = index(actual);
  if (!exp.root || !act.root) {
    return { errors: ['root DataModel hilang di salah satu bundle'], warnings };
  }

  const normalizeValue = (value, side) => {
    if (isRecord(value) && value.$type === 'Ref') {
      return {
        $type: 'Ref',
        value: value.value === null || value.value === undefined
          ? null
          : side.pathOf.get(value.value) ?? `missing:${value.value}`,
      };
    }
    return value;
  };

  const compareInstance = (e, a, path) => {
    const eProps = e.properties ?? {};
    const aProps = a.properties ?? {};
    for (const key of new Set([...Object.keys(eProps), ...Object.keys(aProps)])) {
      const inE = key in eProps;
      const inA = key in aProps;
      if (inE && !inA) {
        const msg = `${path}: property ${key} hilang di reimpor`;
        if (CORE_PROPERTIES.has(key)) errors.push(msg);
        else warnings.push(`${msg} (default/tidak ter-ekspor)`);
        continue;
      }
      if (!inE && inA) {
        const msg = `${path}: property ${key} muncul di reimpor`;
        if (CORE_PROPERTIES.has(key)) errors.push(msg);
        else warnings.push(msg);
        continue;
      }
      if (!valuesEqual(
        normalizeValue(eProps[key], exp),
        normalizeValue(aProps[key], act),
      )) {
        errors.push(
          `${path}: property ${key} berubah `
          + `${JSON.stringify(canonical(eProps[key]))} -> `
          + `${JSON.stringify(canonical(aProps[key]))}`);
      }
    }
    const eAttrs = e.attributes ?? {};
    const aAttrs = a.attributes ?? {};
    for (const key of new Set([...Object.keys(eAttrs), ...Object.keys(aAttrs)])) {
      if (!(key in eAttrs) || !(key in aAttrs)
        || !valuesEqual(
          normalizeValue(eAttrs[key], exp),
          normalizeValue(aAttrs[key], act))) {
        errors.push(`${path}: atribut ${key} berubah/hilang`);
      }
    }
    const eTags = [...(e.tags ?? [])].sort();
    const aTags = [...(a.tags ?? [])].sort();
    if (!valuesEqual(eTags, aTags)) {
      errors.push(`${path}: tags berubah ${eTags} -> ${aTags}`);
    }
    const eScript = exp.scripts.get(e.id);
    const aScript = act.scripts.get(a.id);
    if (SCRIPT_CLASSES.has(e.className) && eScript !== aScript) {
      errors.push(`${path}: source script berubah`);
    }
    // Anak: kelompok nama+kelas, urut kanonis subtree supaya
    // sibling duplikat yang tertukar urutan tidak jadi error palsu.
    const group = (side, parent) => {
      const map = new Map();
      for (const child of side.children.get(parent.id) ?? []) {
        const key = `${child.name} ${child.className}`;
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(child);
      }
      for (const list of map.values()) {
        list.sort((x, y) => JSON.stringify(canonical({
          p: x.properties ?? {}, a: x.attributes ?? {},
          t: x.tags ?? [], s: side.scripts.get(x.id) ?? '',
        })).localeCompare(JSON.stringify(canonical({
          p: y.properties ?? {}, a: y.attributes ?? {},
          t: y.tags ?? [], s: side.scripts.get(y.id) ?? '',
        }))));
      }
      return map;
    };
    const eGroups = group(exp, e);
    const aGroups = group(act, a);
    for (const key of new Set([...eGroups.keys(), ...aGroups.keys()])) {
      const eList = eGroups.get(key) ?? [];
      const aList = aGroups.get(key) ?? [];
      if (eList.length !== aList.length) {
        errors.push(
          `${path}: jumlah anak '${key.replace(' ', ' ')}' `
          + `${eList.length} -> ${aList.length}`);
        continue;
      }
      eList.forEach((child, i) => {
        compareInstance(
          child, aList[i], `${path}/${child.name}[${child.className}]`);
      });
    }
  };
  compareInstance(exp.root, act.root, exp.root.name);
  if (expected.instances.length !== actual.instances.length) {
    errors.push(
      `jumlah instance ${expected.instances.length} -> `
      + `${actual.instances.length}`);
  }
  return { errors, warnings };
}
