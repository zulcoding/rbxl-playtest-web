// saveBack.mjs — pipeline export S4 (issue #24): bundle edit ->
// proyek Rojo file-first -> rojo build .rbxl -> Lune pasang
// source script + strip atribut Rojo_* -> Lune re-export ->
// verifikasi round-trip -> .rbxl / .rbx.
//
// File-first, lokal, tanpa auto-publish: pipeline ini hanya
// menulis file yang diminta pemanggil (download / save-back
// eksplisit ke source dir dengan backup). Tidak ada jaringan,
// tidak ada cookie/akun Roblox, tidak ada kode GPL — Rojo dan
// Lune adalah binary eksternal yang dipanggil sebagai proses.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { diffBundles } from './bundleDiff.mjs';
import {
  bundleToRojoProject, compareBundles, validateSaveBackBundle,
} from './rojoProject.mjs';
import { writeZipStore } from './zipStore.mjs';

export class SaveBackError extends Error {
  constructor(status, code, message, report = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.report = report;
  }
}

const HERE = dirname(fileURLToPath(import.meta.url));
const STDERR_CAP = 8 * 1024;

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function runTool(command, args, { cwd, timeoutMs, label }) {
  return new Promise((resolvePromise, reject) => {
    const child = execFile(
      command, args,
      { cwd, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        clearTimeout(timer);
        if (!error) {
          resolvePromise({ stdout, stderr });
          return;
        }
        if (error.code === 'ENOENT') {
          reject(new SaveBackError(
            502, 'saveback-tool-missing',
            `${label} tidak ditemukan (${command}); `
            + 'pasang Rojo/Lune atau set ROJO_BIN/LUNE_BIN'));
          return;
        }
        reject(new SaveBackError(
          502, 'saveback-tool-failed',
          `${label} gagal: ${(stderr || stdout || error.message)
            .trim().slice(0, STDERR_CAP)}`));
      },
    );
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new SaveBackError(
        504, 'saveback-timeout',
        `${label} melebihi timeout ${timeoutMs}ms`));
    }, timeoutMs);
  });
}

/**
 * Pack .rbx (Roblox Archives) dari Place.rbxl + file script:
 * manifest.jsonl (header sha256, package place, content) +
 * objects/<digest> STORE. digestAlgorithm "sha256" adalah
 * asumsi terdokumentasi ADR-0011 (spesifikasi placeholder);
 * importer kita sendiri menerima + memverifikasinya.
 */
export function packRbx(placeBytes, scriptFiles) {
  const objects = new Map(); // digest -> bytes
  const records = [
    { kind: 'header', version: 1, digestAlgorithm: 'sha256' },
    { kind: 'package', type: 'place', place: 'Place.rbxl' },
  ];
  const addContent = (path, bytes) => {
    const digest = sha256Hex(bytes);
    if (!objects.has(digest)) objects.set(digest, bytes);
    records.push({ kind: 'content', path, objectDigest: digest });
  };
  addContent('Place.rbxl', placeBytes);
  for (const script of scriptFiles) {
    addContent(script.path, script.bytes);
  }
  const manifest = `${records.map((r) => JSON.stringify(r)).join('\n')}\n`;
  return writeZipStore([
    { name: 'manifest.jsonl', data: new TextEncoder().encode(manifest) },
    ...[...objects.entries()].map(([digest, bytes]) => ({
      name: `objects/${digest}`,
      data: bytes,
    })),
  ]);
}

/**
 * Export bundle edit jadi .rbxl/.rbx terverifikasi round-trip.
 * Return { bytes, report }. Verifikasi gagal = SaveBackError
 * 422 dengan report.errors; file hasil tidak dikembalikan.
 */
export async function exportBundle(bundle, options = {}) {
  const format = options.format ?? 'rbxl';
  if (format !== 'rbxl' && format !== 'rbx') {
    throw new SaveBackError(
      400, 'saveback-format', `format '${format}' tidak dikenal`);
  }
  const rojoPath = options.rojoPath ?? process.env.ROJO_BIN ?? 'rojo';
  const lunePath = options.lunePath
    ?? process.env.LUNE_BIN ?? process.env.RBXL_LUNE ?? 'lune';
  const timeoutMs = options.timeoutMs ?? 120_000;
  const maxOutputBytes = options.maxOutputBytes ?? 256 * 1024 * 1024;

  let project;
  try {
    validateSaveBackBundle(bundle);
    project = bundleToRojoProject(bundle);
  } catch (error) {
    throw new SaveBackError(400, 'saveback-bundle', error.message);
  }

  const keepProject = Boolean(options.projectDir);
  const projectDir = options.projectDir
    ?? await mkdtemp(join(tmpdir(), 'roplay-save-back-'));
  try {
    await mkdir(projectDir, { recursive: true });
    for (const [rel, content] of project.files) {
      const path = join(projectDir, rel);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content);
    }
    const builtPath = join(projectDir, 'build.rbxl');
    const placePath = join(projectDir, 'Place.rbxl');
    await runTool(
      rojoPath,
      ['build', 'default.project.json', '-o', 'build.rbxl'],
      { cwd: projectDir, timeoutMs, label: 'rojo build' });
    await runTool(
      lunePath,
      [
        'run', join(HERE, 'apply-scripts.luau'), '--',
        builtPath, projectDir, placePath,
      ],
      { cwd: projectDir, timeoutMs, label: 'lune apply-scripts' });
    const reimportPath = join(projectDir, 'reimport.json');
    await runTool(
      lunePath,
      [
        'run', join(HERE, '..', 'exporter', 'export.luau'), '--',
        placePath, reimportPath,
        '--deterministic', '--game-name', bundle.meta.gameName,
      ],
      { cwd: projectDir, timeoutMs, label: 'lune exporter (verifikasi)' });

    const placeBytes = await readFile(placePath);
    if (placeBytes.length > maxOutputBytes) {
      throw new SaveBackError(
        413, 'saveback-too-large',
        `.rbxl ${placeBytes.length} byte melebihi batas ${maxOutputBytes}`);
    }
    let reimported;
    try {
      reimported = JSON.parse(await readFile(reimportPath, 'utf8'));
    } catch {
      throw new SaveBackError(
        502, 'saveback-verify', 'hasil reimpor Lune bukan JSON valid');
    }
    // Download Rojo = lossy terpisah: terrainProxy hilang pada
    // reimpor hanya warning (voxel memang tidak direkonstruksi).
    const comparison = compareBundles(
      bundle, reimported, { terrainProxy: 'lossy' });
    const report = {
      format,
      gameName: bundle.meta.gameName,
      instances: bundle.instances.length,
      scripts: bundle.scripts.length,
      warnings: [
        // Download = rekonstruksi dari bundle (lossy terhadap
        // place asli): property di luar allowlist exporter +
        // voxel Terrain source asli tidak ikut. Mode save tidak
        // memakai jalur ini — diff diterapkan ke place asli
        // (exportBundleDiff, fix Dot PR#40 P1-01).
        'lossy-reconstruction: file download direkonstruksi dari '
        + 'bundle; property di luar allowlist exporter dan voxel '
        + 'Terrain place asli tidak ikut',
        ...project.warnings.map((w) => `${w.code}: ${w.detail}`),
        ...comparison.warnings,
      ],
      errors: comparison.errors,
    };
    if (comparison.errors.length) {
      throw new SaveBackError(
        422, 'saveback-roundtrip',
        'verifikasi round-trip gagal: bentuk/properti inti berubah '
        + `(${comparison.errors.length} beda)`,
        report);
    }
    const bytes = format === 'rbxl'
      ? placeBytes
      : packRbx(placeBytes, project.manifest.scripts.map((s) => ({
        path: `Scripts/${basename(s.file)}`,
        bytes: new TextEncoder().encode(project.files.get(s.file)),
      })));
    report.bytes = bytes.length;
    report.sha256 = sha256Hex(bytes);
    return { bytes, report };
  } finally {
    if (!keepProject) {
      await rm(projectDir, { recursive: true, force: true })
        .catch(() => {});
    }
  }
}


/**
 * Save-back mode save: terapkan diff bundle asli -> bundle edit
 * ke file place ASLI via Lune, lalu reimpor + verifikasi
 * round-trip terhadap bundle edit. Data place asli yang tidak
 * pernah masuk bundle (property luar allowlist, voxel Terrain)
 * utuh karena tidak disentuh diff (Dot PR#40 P1-01).
 * Return { bytes, report } .rbxl binary.
 */
export async function exportBundleDiff(bundle, options = {}) {
  const {
    originalBundle, originalPlacePath,
    lunePath = process.env.LUNE_BIN ?? process.env.RBXL_LUNE ?? 'lune',
    timeoutMs = 120_000,
    maxOutputBytes = 256 * 1024 * 1024,
  } = options;
  if (!originalBundle || !originalPlacePath) {
    throw new SaveBackError(
      400, 'saveback-original',
      'save-back butuh bundle asli + path place asli '
      + '(diff diterapkan ke place asli, bukan rekonstruksi)');
  }
  let plan;
  try {
    validateSaveBackBundle(bundle);
    plan = diffBundles(originalBundle, bundle);
  } catch (error) {
    throw new SaveBackError(400, 'saveback-bundle', error.message);
  }
  const workDir = await mkdtemp(join(tmpdir(), 'roplay-save-diff-'));
  try {
    const diffPath = join(workDir, 'diff.json');
    const placePath = join(workDir, 'Place.rbxl');
    const reimportPath = join(workDir, 'reimport.json');
    await writeFile(diffPath, JSON.stringify(plan));
    await runTool(
      lunePath,
      [
        'run', join(HERE, 'apply-bundle-diff.luau'), '--',
        originalPlacePath, diffPath, placePath,
      ],
      { cwd: workDir, timeoutMs, label: 'lune apply-bundle-diff' });
    await runTool(
      lunePath,
      [
        'run', join(HERE, '..', 'exporter', 'export.luau'), '--',
        placePath, reimportPath,
        '--deterministic', '--game-name', bundle.meta.gameName,
      ],
      { cwd: workDir, timeoutMs, label: 'lune exporter (verifikasi)' });
    const bytes = await readFile(placePath);
    if (bytes.length > maxOutputBytes) {
      throw new SaveBackError(
        413, 'saveback-too-large',
        `.rbxl ${bytes.length} byte melebihi batas ${maxOutputBytes}`);
    }
    let reimported;
    try {
      reimported = JSON.parse(await readFile(reimportPath, 'utf8'));
    } catch {
      throw new SaveBackError(
        502, 'saveback-verify', 'hasil reimpor Lune bukan JSON valid');
    }
    // Mode save file asli = strict (fix Dot PR#77 P2):
    // terrainProxy hasil reimpor wajib sama persis; voxel
    // Terrain yang hilang/berubah menggagalkan save, bukan
    // warning seperti jalur download Rojo yang lossy.
    const comparison = compareBundles(
      bundle, reimported, { terrainProxy: 'strict' });
    const report = {
      format: 'rbxl',
      gameName: bundle.meta.gameName,
      instances: bundle.instances.length,
      scripts: bundle.scripts.length,
      preservedOriginalData: true,
      terrainProxy: plan.terrainProxy,
      diff: plan.counts,
      warnings: comparison.warnings,
      errors: comparison.errors,
    };
    if (comparison.errors.length) {
      throw new SaveBackError(
        422, 'saveback-roundtrip',
        'verifikasi round-trip gagal: bentuk/properti inti berubah '
        + `(${comparison.errors.length} beda)`,
        report);
    }
    report.bytes = bytes.length;
    report.sha256 = sha256Hex(bytes);
    return { bytes, report };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

const PLACE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/;

/**
 * Save-back file-first ke source dir: tulis <place>.rbxl secara
 * atomik (tmp + rename), file source lama di-backup ke
 * .roplay-backups/ (tidak dihapus). .rbxlx lama dipindah jadi
 * backup sesudah .rbxl baru terpasang supaya tidak ada dua
 * source ambigu untuk place yang sama.
 */
export async function saveBackToSource({
  sourceDir, place, bytes, expectedSourceSha256 = null,
}) {
  if (typeof place !== 'string' || !PLACE_NAME_RE.test(place)
    || place.includes('..')) {
    throw new SaveBackError(400, 'bad-place', 'nama place tidak valid');
  }
  // Optimistic concurrency (Dot PR#40 P1-02): source yang
  // berubah sejak sesi Studio dibuka tidak boleh ditimpa.
  // Dicek sebelum backup dan lagi tepat sebelum rename commit.
  const assertExpectedSource = async () => {
    if (!expectedSourceSha256) return;
    for (const ext of ['.rbxl', '.rbxlx']) {
      const existing = join(sourceDir, place + ext);
      const info = await stat(existing).catch(() => null);
      if (!info?.isFile()) continue;
      const current = sha256Hex(await readFile(existing));
      if (current !== expectedSourceSha256) {
        throw new SaveBackError(
          409, 'saveback-stale-source',
          'source berubah sejak sesi Studio dibuka '
          + `(expected ${expectedSourceSha256.slice(0, 12)}, `
          + `sekarang ${current.slice(0, 12)}); save ditolak, `
          + 'muat ulang Studio dari source terbaru');
      }
      return;
    }
    throw new SaveBackError(
      409, 'saveback-stale-source',
      'source asli hilang sejak sesi Studio dibuka; save ditolak');
  };
  await assertExpectedSource();
  const backupDir = join(sourceDir, '.roplay-backups');
  await mkdir(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backups = [];
  const saveWarnings = [];
  const backupName = (ext, hash) =>
    `${place}-${stamp}-${hash.slice(0, 8)}${ext}`;

  const tmpPath = join(
    sourceDir, `.save-back-${process.pid}-${Date.now()}.tmp`);
  await writeFile(tmpPath, bytes);
  try {
    for (const ext of ['.rbxl', '.rbxlx']) {
      const existing = join(sourceDir, place + ext);
      const info = await stat(existing).catch(() => null);
      if (!info?.isFile()) continue;
      const oldBytes = await readFile(existing);
      const name = backupName(ext, sha256Hex(oldBytes));
      if (ext === '.rbxl') {
        // Salin dulu; file asli baru diganti rename atomik di bawah.
        await copyFile(existing, join(backupDir, name));
      }
      backups.push({ ext, name, path: join(backupDir, name) });
    }
    await assertExpectedSource();
    await rename(tmpPath, join(sourceDir, `${place}.rbxl`));
    // .rbxlx lama jadi backup (pindah, bukan hapus) sesudah
    // .rbxl baru terpasang. Gagal pindah di titik ini bukan
    // gagal save (.rbxl baru sudah terpasang + terverifikasi):
    // laporkan warning, jangan klaim save gagal.
    for (const backup of backups) {
      if (backup.ext === '.rbxlx') {
        try {
          await rename(join(sourceDir, `${place}.rbxlx`), backup.path);
        } catch (error) {
          saveWarnings.push(
            `.rbxlx lama gagal dipindah ke backup: ${error.message}`);
          backup.failed = true;
        }
      }
    }
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw error instanceof SaveBackError ? error : new SaveBackError(
      500, 'saveback-write', `gagal menulis source: ${error.message}`);
  }
  return {
    savedFile: `${place}.rbxl`,
    backups: backups.filter((b) => !b.failed)
      .map((b) => `.roplay-backups/${b.name}`),
    warnings: saveWarnings,
    sha256: sha256Hex(bytes),
    bytes: bytes.length,
  };
}
