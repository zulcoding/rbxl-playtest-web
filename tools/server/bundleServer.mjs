// bundleServer.mjs — RoPlay file-source + bundle server (issue #25).
//
// Client+server yang cukup saja (keputusan Rizky 2026-12-13):
// file source game (.rbxl/.rbxlx) tinggal di server, exporter Lune
// jalan SEBELUM player main, bundle siap-main disimpan per content
// hash (ETag), player fetch latest, file berubah -> rebuild ->
// SSE hot-reload. Script server game tetap jalan di browser WASM;
// ini BUKAN server simulasi/multiplayer.
//
// Node stdlib saja, tanpa dependency baru. Keamanan internal:
// bind loopback secara default (CLI), token opsional untuk API,
// sandbox path traversal (realpath harus di dalam sourceDir),
// timeout exporter, batas ukuran bundle, atomic rename tmp->final
// supaya player tidak pernah membaca bundle setengah tertulis,
// build single-flight per place (race build/fetch tertutup).

import { spawn } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream, watch } from 'node:fs';
import {
  access, copyFile, mkdir, mkdtemp, open, readFile, readdir, realpath,
  rename, rm, stat, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { constants as fsConstants } from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  exportBundle, exportBundleDiff, saveBackToSource, SaveBackError,
} from '../save-back/saveBack.mjs';

const PLACE_EXTS = ['.rbxl', '.rbxlx'];
const PLACE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/;
const BUNDLE_ID_RE = /^[a-f0-9]{64}$/;
const DEFAULT_MAX_BUNDLE_BYTES = 64 * 1024 * 1024;
const DEFAULT_BUILD_TIMEOUT_MS = 120_000;
const MAX_BODY_BYTES = 16 * 1024;
// Save-back S4 menerima bundle edit utuh (Desa ~16MB).
const DEFAULT_MAX_SAVE_BACK_BODY_BYTES = 64 * 1024 * 1024;
const STDERR_CAP = 8 * 1024;
// Client beda origin (?server=) membaca x-bundle-id/etag dari
// respons fetch: tanpa expose-headers browser menyembunyikannya
// walau allow-origin ada (fix loop 2 Dot PR#35).
const CORS_EXPOSE_HEADERS = 'etag, x-bundle-id, x-source-sha256, '
  + 'content-disposition, '
  + 'x-roundtrip-instances, x-roundtrip-scripts, x-roundtrip-warnings';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
};

export class BundleServerError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function isInside(parent, child) {
  return child === parent || child.startsWith(parent + sep);
}

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function safeEqual(a, b) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/**
 * Exporter default: Lune menjalankan tools/exporter/export.luau.
 * Deterministic supaya hash bundle stabil untuk source yang sama.
 */
export function luneExporter({ lunePath = 'lune', exporterPath, timeoutMs }) {
  return (inputPath, tmpOutPath) => new Promise((resolvePromise, reject) => {
    const child = spawn(
      lunePath,
      ['run', exporterPath, '--', inputPath, tmpOutPath, '--deterministic'],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      if (stderr.length < STDERR_CAP) stderr += chunk.toString();
    });
    child.stdout.on('data', () => {});
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new BundleServerError(
        504, 'exporter-timeout',
        `exporter melebihi timeout ${timeoutMs}ms`,
      ));
    }, timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new BundleServerError(
        502, 'exporter-spawn-failed',
        `exporter tidak bisa dijalankan: ${error.message}`,
      ));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolvePromise();
      else {
        reject(new BundleServerError(
          502, 'exporter-failed',
          `exporter exit ${code}: ${stderr.trim().slice(0, 500)}`,
        ));
      }
    });
  });
}

export function createBundleServer(options) {
  const {
    sourceDir,
    cacheDir,
    staticDir = null,
    token = null,
    maxBundleBytes = DEFAULT_MAX_BUNDLE_BYTES,
    buildTimeoutMs = DEFAULT_BUILD_TIMEOUT_MS,
    watchDebounceMs = 300,
    exporter = null,
    lunePath = 'lune',
    rojoPath = process.env.ROJO_BIN ?? 'rojo',
    // Injeksi tes: (bundle, {format}) -> {bytes, report}.
    saveBackRunner = null,
    maxSaveBackBodyBytes = DEFAULT_MAX_SAVE_BACK_BODY_BYTES,
    exporterPath = join(
      dirname(fileURLToPath(import.meta.url)), '..', 'exporter', 'export.luau',
    ),
    // Versi exporter eksplisit (injeksi tes / exporter kustom):
    // ikut fingerprint cache bersama isi export.luau (issue #71).
    exporterVersion = null,
    // Direktori induk snapshot exporter/Lune per build.
    // Default tmpdir sistem; operator dengan TMPDIR noexec
    // mengarahkannya ke mount yang mendukung eksekusi —
    // snapshot tidak pernah fallback ke biner/script hidup.
    exporterSnapshotDir = null,
    logger = () => {},
  } = options;
  if (!sourceDir || !cacheDir) {
    throw new Error('createBundleServer: sourceDir dan cacheDir wajib');
  }
  // Exporter default dijalankan dari snapshot immutable
  // export.luau per build (lihat buildNow): deploy exporter
  // di tengah build tidak mengubah artefak yang sedang jalan.
  const runExporter = exporter ?? ((inputPath, tmpOutPath, opts) =>
    luneExporter({
      lunePath: opts?.luneSnapshotPath ?? lunePath,
      exporterPath: opts?.exporterSnapshotPath ?? exporterPath,
      timeoutMs: buildTimeoutMs,
    })(inputPath, tmpOutPath));

  const inflight = new Map(); // place -> Promise<meta>
  // place -> sourceChangedAt paling awal yang belum ter-build
  // (source berubah selagi build aktif).
  const followUp = new Map();
  const latestCache = new Map(); // place -> meta
  const saveBackInflight = new Set(); // place
  const sseClients = new Map(); // place -> Set<res>
  // place -> { timer, sourceChangedAt } debounce watcher;
  // timestamp perubahan pertama dipertahankan supaya pipeline
  // hot-reload terukur dari edit, bukan dari SSE tiba.
  const watchPending = new Map();
  let watcher = null;
  let heartbeat = null;

  async function realSourceDir() {
    return realpath(resolve(sourceDir));
  }

  /** Nama place -> path source terverifikasi di dalam sandbox. */
  async function resolvePlace(place) {
    if (typeof place !== 'string' || !PLACE_NAME_RE.test(place)
      || place.includes('..')) {
      throw new BundleServerError(400, 'bad-place', 'nama place tidak valid');
    }
    const root = await realSourceDir();
    for (const ext of PLACE_EXTS) {
      const candidate = join(root, place + ext);
      try {
        const real = await realpath(candidate);
        if (!isInside(root, real)) {
          throw new BundleServerError(
            403, 'place-escapes-sandbox', 'place di luar source dir',
          );
        }
        const info = await stat(real);
        if (info.isFile()) return { place, sourcePath: real };
      } catch (error) {
        if (error instanceof BundleServerError) throw error;
        // ENOENT: coba ekstensi berikutnya.
      }
    }
    throw new BundleServerError(404, 'place-not-found', `place ${place} tidak ada`);
  }

  async function listPlaces() {
    const root = await realSourceDir();
    const names = await readdir(root);
    const places = [];
    for (const name of names.sort()) {
      if (PLACE_EXTS.includes(extname(name).toLowerCase())) {
        places.push(basename(name, extname(name)));
      }
    }
    return places;
  }

  function placeCacheDir(place) {
    // Nama place sudah lolos regex tanpa separator/`..`.
    return join(resolve(cacheDir), place);
  }

  async function readLatestMeta(place) {
    if (latestCache.has(place)) return latestCache.get(place);
    try {
      const raw = await readFile(join(placeCacheDir(place), 'latest.json'), 'utf8');
      const meta = JSON.parse(raw);
      if (meta && BUNDLE_ID_RE.test(meta.bundleId ?? '')) {
        latestCache.set(place, meta);
        return meta;
      }
    } catch { /* belum pernah build */ }
    return null;
  }

  // Meta revisi IMMUTABLE per (bundleId, sourceFingerprint):
  // bundleId meng-hash JSON hasil ekspor, sourceFingerprint
  // meng-hash file place asli — dua revisi source berbeda bisa
  // menghasilkan bundleId sama (edit di luar allowlist exporter).
  // Meta lama per bundleId saja tertimpa revisi terbaru, sesi
  // Studio terpaku lama bisa menerima SHA yang bukan asalnya
  // (fix Dot PR#40 loop2). Karena itu file meta dikunci kedua
  // nilai dan tidak pernah ditimpa.
  function revisionMetaPath(place, bundleId, sourceFingerprint) {
    return join(
      placeCacheDir(place),
      `${bundleId}.${sourceFingerprint}.meta.json`,
    );
  }

  async function readBundleMeta(place, bundleId, sourceFingerprint) {
    if (!BUNDLE_ID_RE.test(bundleId ?? '')) return null;
    if (sourceFingerprint !== undefined
      && sourceFingerprint !== null) {
      if (!BUNDLE_ID_RE.test(sourceFingerprint)) return null;
      try {
        const meta = JSON.parse(await readFile(
          revisionMetaPath(place, bundleId, sourceFingerprint),
          'utf8'));
        return meta?.bundleId === bundleId
          && meta?.sourceFingerprint === sourceFingerprint
          ? meta : null;
      } catch {
        return null;
      }
    }
    // Tanpa pin SHA: hanya jawab bila tepat satu revisi meta
    // untuk bundleId ini. Ambigu (>1 revisi) = null, client
    // tidak menerima SHA tebakan; save-back wajib pin ganda.
    const dir = placeCacheDir(place);
    const names = await readdir(dir).catch(() => []);
    const matches = names.filter((name) => name.startsWith(`${bundleId}.`)
      && name.endsWith('.meta.json'));
    if (matches.length !== 1) {
      const latest = await readLatestMeta(place);
      return matches.length === 0 && latest?.bundleId === bundleId
        ? latest : null;
    }
    try {
      const meta = JSON.parse(
        await readFile(join(dir, matches[0]), 'utf8'));
      return meta?.bundleId === bundleId ? meta : null;
    } catch {
      return null;
    }
  }

  async function atomicWrite(path, bytes) {
    const tmp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
    try {
      await writeFile(tmp, bytes);
      await rename(tmp, path);
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => {});
      throw error;
    }
  }

  /** Fingerprint isi source saat ini (hash, bukan mtime). */
  async function sourceFingerprint(place) {
    const { sourcePath } = await resolvePlace(place);
    return sha256Hex(await readFile(sourcePath));
  }

  async function bundleFilePresent(place, meta) {
    if (!meta || !BUNDLE_ID_RE.test(meta.bundleId ?? '')) return false;
    const info = await stat(
      join(placeCacheDir(place), `${meta.bundleId}.json`),
    ).catch(() => null);
    return Boolean(info?.isFile()
      && (typeof meta.bytes !== 'number' || info.size === meta.bytes));
  }

  /**
   * Fingerprint exporter saat ini (issue #71): hash isi
   * export.luau + versi eksplisit + isi biner Lune executable
   * ter-resolve (hash streaming) + sumber fungsi
   * exporter kustom bila diinjeksi. Cache bundle hanya sah
   * untuk exporter yang sama — upgrade allowlist exporter
   * (mis. props Sky/Atmosphere baru) dengan source tidak
   * berubah wajib rebuild sekali, bukan melayani bundle lama
   * tanpa props baru tanpa batas waktu. Dihitung segar tiap
   * validasi/build supaya perubahan file exporter saat server
   * hidup juga terdeteksi; export.luau kecil (~33KB) dibanding
   * hash source+bundle yang sudah dibaca jalur latest.
   */
  /**
   * Executable Lune yang benar-benar diluncurkan spawn,
   * dengan semantik PATH POSIX: segmen kosong berarti
   * direktori kerja (`./lune`), file non-executable dilewati
   * pencarian executable (Sol review loop1+loop2 P2).
   * Hasil resolve yang sama dipakai fingerprint dan spawn
   * snapshot supaya keduanya tidak mengukur biner berbeda.
   */
  async function resolveLuneExecutable() {
    // PATH unset != PATH='': spawn Unix memakai PATH bawaan
    // execvp (/bin:/usr/bin) bila PATH tidak ada, sedangkan
    // PATH='' hanya segmen kosong = direktori kerja.
    const pathEnv = process.env.PATH === undefined
      ? '/bin:/usr/bin' : process.env.PATH;
    const candidates = lunePath.includes(sep)
      ? [lunePath]
      : pathEnv.split(':')
        .map((dir) => (dir === '' ? `./${lunePath}` : join(dir, lunePath)));
    for (const candidate of candidates) {
      const info = await stat(candidate).catch(() => null);
      if (!info?.isFile()) continue;
      const executable = await access(candidate, fsConstants.X_OK)
        .then(() => true).catch(() => false);
      if (executable) return candidate;
    }
    return null;
  }

  /**
   * File exporter + dependensi relatifnya (require("./...")
   * rekursif, .luau/.lua/init.luau): snapshot dan fingerprint
   * mencakup semuanya, bukan hanya entrypoint, supaya
   * exporterPath kustom dua file tetap jalan dari snapshot
   * dan perubahan helper menginvalidasi cache (Sol loop5 P2).
   * Mengembalikan { files: Map<absPath, Buffer>, missing }.
   */
  /**
   * Ekstrak require relatif level token Luau (Sol loop6/7
   * P2): komentar baris/blok berlevel (--[=[ ]=]) dan isi
   * string/long-string bukan require; require ("./x") dan
   * require"./x" dikenali.
   */
  function extractRelativeRequires(text) {
    const specs = [];
    let i = 0;
    let prevToken = '';
    const longBracket = (pos) => {
      const match = /^\[(=*)\[/.exec(text.slice(pos));
      return match ? match[1].length : -1;
    };
    const skipLong = (pos, level) => {
      const close = `]${'='.repeat(level)}]`;
      const end = text.indexOf(close, pos);
      return end === -1 ? text.length : end + close.length;
    };
    const skipSpaceAndComments = (pos) => {
      for (;;) {
        while (pos < text.length && /\s/.test(text[pos])) pos++;
        if (text.startsWith('--', pos)) {
          const level = longBracket(pos + 2);
          if (level >= 0) { pos = skipLong(pos + 2, level); continue; }
          const end = text.indexOf('\n', pos);
          pos = end === -1 ? text.length : end + 1;
          continue;
        }
        return pos;
      }
    };
    const readString = (pos) => {
      const quote = text[pos];
      if (quote === '"' || quote === "'" || quote === '`') {
        let j = pos + 1;
        let value = '';
        while (j < text.length && text[j] !== quote) {
          if (text[j] === '\\' && j + 1 < text.length) {
            value += text[j + 1];
            j += 2;
          } else {
            value += text[j];
            j++;
          }
        }
        return { value, end: Math.min(j + 1, text.length) };
      }
      const level = longBracket(pos);
      if (level >= 0) {
        const startContent = pos + level + 2;
        const close = `]${'='.repeat(level)}]`;
        const end = text.indexOf(close, startContent);
        return {
          value: text.slice(
            startContent, end === -1 ? text.length : end),
          end: end === -1 ? text.length : end + close.length,
        };
      }
      return null;
    };
    while (i < text.length) {
      if (text.startsWith('--', i)) {
        i = skipSpaceAndComments(i);
        continue;
      }
      const ch = text[i];
      if (ch === '"' || ch === "'" || ch === '`'
        || longBracket(i) >= 0) {
        i = readString(i).end;
        prevToken = 'string';
        continue;
      }
      if (/[A-Za-z_]/.test(ch)) {
        let j = i;
        while (j < text.length && /[A-Za-z0-9_]/.test(text[j])) j++;
        const ident = text.slice(i, j);
        const prev = prevToken;
        i = j;
        prevToken = ident;
        // hooks.require(...) / obj:require(...) adalah method,
        // bukan import Lune; operator .. bukan member access
        // (token sebelumnya, bukan karakter: Sol loop8/9 P2).
        if (ident !== 'require' || prev === '.' || prev === ':') continue;
        let pos = skipSpaceAndComments(i);
        if (text[pos] === '(') pos = skipSpaceAndComments(pos + 1);
        const str = readString(pos);
        if (str && str.value.startsWith('.')) specs.push(str.value);
        if (str) { i = str.end; prevToken = 'string'; }
        continue;
      }
      if (text.startsWith('...', i)) { prevToken = '...'; i += 3; continue; }
      if (text.startsWith('..', i)) { prevToken = '..'; i += 2; continue; }
      if (!/\s/.test(ch)) prevToken = ch;
      i++;
    }
    return specs;
  }

  async function collectExporterFiles(entryBytes = null) {
    const entry = resolve(exporterPath);
    const files = new Map();
    const missing = [];
    const queue = [entry];
    while (queue.length) {
      const file = queue.shift();
      if (files.has(file)) continue;
      const bytes = file === entry && entryBytes
        ? entryBytes : await readFile(file).catch(() => null);
      if (!bytes) {
        missing.push(file);
        continue;
      }
      files.set(file, bytes);
      for (const spec of extractRelativeRequires(
        bytes.toString('utf8'))) {
        const base = join(dirname(file), spec);
        const candidates = [
          base, `${base}.luau`, `${base}.lua`,
          join(base, 'init.luau'),
        ];
        let resolved = null;
        for (const candidate of candidates) {
          const info = await stat(candidate).catch(() => null);
          if (info?.isFile()) { resolved = candidate; break; }
        }
        if (resolved) queue.push(resolved);
        else missing.push(base);
      }
    }
    return { files, missing };
  }

  /**
   * File runtime Lune yang ikut snapshot+fingerprint:
   * biner mandiri cukup dirinya; wrapper script (shebang)
   * bisa bergantung pada file pendamping di direktori yang
   * sama (dirname "$0"/lune-real), jadi seluruh direktori
   * wrapper ikut disalin/dihash dengan cap wajar
   * (Sol loop6 P2). Mengembalikan [{path, rel}].
   */
  async function collectLuneFiles(resolved, excludeDirs = []) {
    const head = await (async () => {
      const handle = await open(resolved, 'r').catch(() => null);
      if (!handle) return '';
      try {
        const buf = Buffer.alloc(2);
        const { bytesRead } = await handle.read(buf, 0, 2, 0);
        return buf.subarray(0, bytesRead).toString('utf8');
      } finally {
        await handle.close().catch(() => {});
      }
    })();
    if (head !== '#!') return [{ path: resolved, rel: basename(resolved) }];
    const root = dirname(resolve(resolved));
    const out = [];
    // Cache di bawah direktori wrapper bukan dependensi
    // runtime: memasukkannya membuat cache menginvalidasi
    // dirinya sendiri tiap publikasi latest (Sol loop7 P2).
    // Exclusion kanonik (realpath) menutup alias symlink ke
    // cache; executable terpilih selalu ikut snapshot walau
    // tinggal di sourceDir/cache root (Sol loop8 P2).
    const cacheReal = await realpath(resolve(cacheDir))
      .catch(() => resolve(cacheDir));
    const rootReal = await realpath(root).catch(() => root);
    const excludedReal = [];
    for (const dir of excludeDirs) {
      excludedReal.push(await realpath(resolve(dir))
        .catch(() => resolve(dir)));
    }
    const resolvedAbs = resolve(resolved);
    const walk = async (dir) => {
      for (const name of (await readdir(dir)).sort()) {
        const path = join(dir, name);
        if (path !== resolvedAbs) {
          const real = await realpath(path).catch(() => path);
          const inCache = real === cacheReal
            || real.startsWith(cacheReal + sep);
          const cacheArtifact = cacheReal === rootReal
            && (name === 'latest.json'
              || name.endsWith('.meta.json')
              || /^[a-f0-9]{64}\.json$/.test(name)
              || name.startsWith('.build-'));
          const inExcluded = excludedReal.some((ex) => real === ex
            || real.startsWith(ex + sep));
          if (inExcluded
            || (inCache && cacheReal !== rootReal)
            || cacheArtifact) continue;
        }
        const info = await stat(path).catch(() => null);
        if (!info) continue;
        if (info.isDirectory()) await walk(path);
        else if (info.isFile()) {
          out.push({ path, rel: path.slice(root.length + 1) });
        }
        if (out.length > 512) {
          throw new BundleServerError(
            502, 'exporter-snapshot-failed',
            'direktori wrapper Lune terlalu besar untuk snapshot');
        }
      }
    };
    await walk(root);
    return out;
  }

  async function exporterFingerprint(
    exporterBytes = null, luneHashPath = undefined,
    exporterFiles = null, luneExcludeDirs = [],
  ) {
    const hash = createHash('sha256');
    hash.update('roplay-exporter-fingerprint-v1\0');
    hash.update(`version:${exporterVersion ?? ''}\0`);
    hash.update(`lune:${lunePath}\0`);
    const luneCandidate = luneHashPath === undefined
      ? await resolveLuneExecutable() : luneHashPath;
    if (luneCandidate) {
      // Hash ISI biner/wrapper+pendamping (streaming), bukan
      // size/mtime/path: penggantian ukuran+mtime sama tetap
      // terdeteksi, snapshot menghasilkan fingerprint sama.
      const luneFiles = Array.isArray(luneCandidate)
        ? luneCandidate
        : await collectLuneFiles(luneCandidate, luneExcludeDirs)
          .catch(() => [{ path: luneCandidate, rel: basename(luneCandidate) }]);
      for (const file of luneFiles) {
        hash.update(`lune-bin:${file.rel}\0`);
        await new Promise((resolveHash, rejectHash) => {
          const stream = createReadStream(file.path);
          stream.on('data', (chunk) => hash.update(chunk));
          stream.on('end', resolveHash);
          stream.on('error', rejectHash);
        }).catch(() => hash.update('lune-bin:unreadable'));
      }
    }
    const collected = exporterFiles
      ?? await collectExporterFiles(exporterBytes);
    if (collected.files.size === 0) {
      hash.update('exporter-file:missing');
    }
    for (const file of [...collected.files.keys()].sort()) {
      hash.update(`exporter-file:${file}\0`);
      hash.update(collected.files.get(file));
    }
    for (const file of collected.missing.sort()) {
      hash.update(`exporter-missing:${file}\0`);
    }
    if (exporter) hash.update(`\0custom:${exporter.toString()}`);
    return hash.digest('hex');
  }

  /**
   * Latest yang masih sah untuk source SEKARANG. Cache di disk
   * bisa basi sesudah restart: source berubah selagi server mati
   * (watcher tidak melihatnya) atau file bundle terhapus manual
   * sementara latest.json tertinggal. Meta tanpa fingerprint
   * (cache format lama) juga dianggap basi -> rebuild sekali.
   */
  async function validatedLatest(place) {
    const meta = await readLatestMeta(place);
    if (!meta || typeof meta.sourceFingerprint !== 'string') return null;
    if (meta.sourceFingerprint !== await sourceFingerprint(place)) {
      return null;
    }
    // Cache format lama tanpa fingerprint exporter, atau
    // exporter berubah sejak build: basi -> rebuild sekali
    // (issue #71). Pin bundleId+source sesi Studio/save-back
    // tidak lewat sini dan tetap melayani revisi asalnya.
    if (meta.exporterFingerprint !== await exporterFingerprint()) {
      return null;
    }
    return await bundleFilePresent(place, meta) ? meta : null;
  }

  function broadcast(place, event, data) {
    const clients = sseClients.get(place);
    if (!clients) return;
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(frame);
  }

  async function buildNow(place, sourceChangedAt = null) {
    const { sourcePath } = await resolvePlace(place);
    const dir = placeCacheDir(place);
    await mkdir(dir, { recursive: true });
    const tmpOut = join(dir, `.build-${process.pid}-${Date.now()}.json`);
    try {
      // Boundary source immutable (Dot PR74 P2): byte source
      // dibaca SEKALI, fingerprint = hash byte persis itu, dan
      // exporter hanya menerima snapshot byte yang sama (di
      // bawah) — bukan path hidup. Source hidup berubah
      // sesudah boundary (termasuk A->B->A di tengah build)
      // tidak lagi menghasilkan bundle B yang tercatat dengan
      // fingerprint A; perubahan itu membuat meta basi untuk
      // latest berikutnya / build susulan watcher.
      let sourceBytes = await readFile(sourcePath);
      const fingerprint = sha256Hex(sourceBytes);
      // Snapshot export.luau SEKALI: fingerprint dihitung dari
      // byte yang sama dengan artefak immutable yang dijalankan
      // exporter default, jadi deploy/rollback exporter di
      // tengah build (A->B->A) tidak bisa mencatat output B
      // sebagai fingerprint A (Sol review batch #67-#71 P3).
      const exporterBytes = await readFile(exporterPath)
        .catch(() => null);
      if (!exporter && !exporterBytes) {
        // File exporter hilang sesaat saat deploy tidak boleh
        // membuat runner jatuh balik ke path hidup yang bisa
        // berganti A->B->A di tengah build (Sol loop4 P2).
        throw new BundleServerError(
          502, 'exporter-snapshot-failed',
          `exporter ${exporterPath} tidak bisa dibaca; `
          + 'build tidak menjalankan script hidup tanpa snapshot');
      }
      // Snapshot di direktori temp privat, BUKAN cache:
      // cache bisa di mount noexec sehingga salinan Lune
      // gagal spawn walau biner asal bisa jalan (Sol loop4 P2).
      const collectedExporter = await collectExporterFiles(exporterBytes);
      if (!exporter && collectedExporter.missing.length) {
        throw new BundleServerError(
          502, 'exporter-snapshot-failed',
          'dependensi exporter tidak bisa dibaca: '
          + collectedExporter.missing.join(', '));
      }
      let snapshotDir = null;
      let sourceSnapshotPath = null;
      let exporterSnapshotPath = null;
      let luneSnapshotPath = null;
      let luneSnapshotFiles = null;
      let buildExporterFp = null;
      try {
        // Snapshot wajib untuk SEMUA exporter (default maupun
        // kustom): tanpa snapshot source, fingerprint dan
        // byte yang diekspor bisa beda. Gagal = build gagal,
        // tidak pernah fallback ke source/script hidup.
        snapshotDir = await mkdtemp(join(
          exporterSnapshotDir ?? tmpdir(), 'roplay-exporter-'))
          .catch((error) => {
            throw new BundleServerError(
              502, 'exporter-snapshot-failed',
              `direktori snapshot build gagal: ${error.message}`);
          });
        // Snapshot source: basename dipertahankan persis
        // karena exporter menurunkan gameName/sourceRbxl dari
        // nama file input. Byte yang ditulis adalah byte yang
        // di-hash di atas; sesudah tertulis buffer dilepas.
        sourceSnapshotPath = join(
          snapshotDir, 'source', basename(sourcePath));
        try {
          await mkdir(dirname(sourceSnapshotPath), { recursive: true });
          await writeFile(sourceSnapshotPath, sourceBytes);
        } catch (error) {
          throw new BundleServerError(
            502, 'source-snapshot-failed',
            `snapshot source gagal: ${error.message}; `
            + 'build tidak mengekspor source hidup tanpa snapshot');
        }
        sourceBytes = null;
        if (exporterBytes && snapshotDir) {
          // Layout snapshot mencerminkan path absolut asal
          // (snapshotDir/root/<abs>) supaya require relatif
          // entrypoint/helper tetap resolve persis.
          exporterSnapshotPath = join(
            snapshotDir, 'root', resolve(exporterPath));
          try {
            for (const [file, bytes] of collectedExporter.files) {
              const dest = join(snapshotDir, 'root', file);
              await mkdir(dirname(dest), { recursive: true });
              await writeFile(dest, bytes);
            }
          } catch (error) {
            exporterSnapshotPath = null;
            if (!exporter) {
              throw new BundleServerError(
                502, 'exporter-snapshot-failed',
                `snapshot exporter gagal: ${error.message}`);
            }
          }
        }
        if (!exporter) {
          // Snapshot biner Lune (salinan privat mengikuti
          // symlink): penggantian/overwrite biner asal di
          // tengah build tidak mengubah artefak yang
          // dijalankan. Gagal snapshot = build gagal, bukan
          // publish latest yang identitasnya tak terjamin.
          const luneResolved = await resolveLuneExecutable();
          if (!luneResolved) {
            throw new BundleServerError(
              502, 'exporter-snapshot-failed',
              `executable Lune '${lunePath}' tidak ditemukan; `
              + 'build tidak menjalankan command hidup tanpa snapshot');
          }
          const luneFiles = await collectLuneFiles(
            luneResolved, [snapshotDir]);
          luneSnapshotPath = join(
            snapshotDir, 'lune-bin', basename(luneResolved));
          try {
            for (const file of luneFiles) {
              const dest = join(snapshotDir, 'lune-bin', file.rel);
              await mkdir(dirname(dest), { recursive: true });
              await copyFile(file.path, dest);
            }
          } catch (error) {
            throw new BundleServerError(
              502, 'exporter-snapshot-failed',
              `snapshot Lune gagal: ${error.message}`);
          }
          luneSnapshotFiles = luneFiles.map((file) => ({
            path: join(snapshotDir, 'lune-bin', file.rel),
            rel: file.rel,
          }));
        }
        const exporterFp = await exporterFingerprint(
          exporterBytes, luneSnapshotFiles ?? undefined,
          collectedExporter, [snapshotDir]);
        await runExporter(sourceSnapshotPath, tmpOut, {
          exporterSnapshotPath, luneSnapshotPath, sourceSnapshotPath,
        });
        // Fingerprint sesudah build dicek di bawah memakai
        // exporterFp dari snapshot yang sama.
        buildExporterFp = exporterFp;
      } finally {
        if (snapshotDir) {
          await rm(snapshotDir, { recursive: true, force: true })
            .catch(() => {});
        }
      }
      const exporterFp = buildExporterFp;
      const info = await stat(tmpOut).catch(() => null);
      if (!info) {
        throw new BundleServerError(
          502, 'exporter-no-output', 'exporter tidak menulis bundle',
        );
      }
      if (info.size > maxBundleBytes) {
        throw new BundleServerError(
          413, 'bundle-too-large',
          `bundle ${info.size} byte melebihi batas ${maxBundleBytes}`,
        );
      }
      const bytes = await readFile(tmpOut);
      let bundle;
      try {
        bundle = JSON.parse(bytes.toString('utf8'));
      } catch {
        throw new BundleServerError(
          502, 'bundle-not-json', 'output exporter bukan JSON valid',
        );
      }
      if (bundle?.schemaVersion !== 1
        || typeof bundle?.meta?.gameName !== 'string'
        || !Array.isArray(bundle?.instances)
        || !Array.isArray(bundle?.scripts)) {
        throw new BundleServerError(
          502, 'bundle-schema', 'output exporter bukan playtest-bundle v1',
        );
      }
      const bundleId = sha256Hex(bytes);
      const finalPath = join(dir, `${bundleId}.json`);
      // Atomic rename: pembaca hanya melihat bundle utuh. Rename
      // gagal hanya boleh dianggap dedupe bila dest terbukti ada
      // dengan isi persis hash ini; selain itu error dan latest
      // lama tidak disentuh (fix loop 2 Dot PR#35).
      try {
        await rename(tmpOut, finalPath);
      } catch (renameError) {
        const existing = await readFile(finalPath).catch(() => null);
        if (!existing || sha256Hex(existing) !== bundleId) {
          throw new BundleServerError(
            502, 'bundle-store-failed',
            `gagal menyimpan bundle ke cache: ${renameError.message}`,
          );
        }
        await rm(tmpOut, { force: true });
      }
      // Exporter berubah DI TENGAH build (deploy A->B lalu
      // rollback B->A sebelum validasi berikut): output tidak
      // boleh dicatat sebagai fingerprint A. Meta ditandai
      // unstable sehingga latest berikutnya rebuild, walau
      // bundle ini tetap dilayani sekali sebagai hasil build.
      const exporterFpAfter = await exporterFingerprint();
      const meta = {
        place,
        bundleId,
        etag: `"${bundleId}"`,
        sourceFingerprint: fingerprint,
        exporterFingerprint: exporterFpAfter === exporterFp
          ? exporterFp : `unstable:${exporterFp}:${exporterFpAfter}`,
        exporterVersion: bundle.meta.exporterVersion ?? null,
        bytes: bytes.length,
        gameName: bundle.meta.gameName,
        instances: bundle.instances.length,
        scripts: bundle.scripts.length,
        builtAt: new Date().toISOString(),
        // Awal pipeline hot-reload (watcher melihat source
        // berubah); null untuk build trigger/latest biasa.
        sourceChangedAt,
      };
      const previous = await readLatestMeta(place);
      await atomicWrite(
        join(dir, 'latest.json'),
        Buffer.from(JSON.stringify(meta)),
      );
      // Meta revisi immutable per (bundleId, fingerprint):
      // sesi Studio terpaku lama tetap tahu SHA source asalnya
      // untuk optimistic concurrency save-back, walau latest
      // sudah pindah dan bundleId sama terbit dari revisi lain.
      // File yang sudah ada TIDAK ditimpa (isi inti sama);
      // builtAt/sourceChangedAt build pertama yang berlaku.
      const revisionPath = revisionMetaPath(place, bundleId, fingerprint);
      const existingMeta = await readFile(revisionPath, 'utf8')
        .then((raw) => JSON.parse(raw)).catch(() => null);
      if (!existingMeta
        || existingMeta.bundleId !== bundleId
        || existingMeta.sourceFingerprint !== fingerprint) {
        await atomicWrite(
          revisionPath, Buffer.from(JSON.stringify(meta)));
      }
      latestCache.set(place, meta);
      logger(`build ${place} -> ${bundleId.slice(0, 12)} (${meta.bytes} byte)`);
      if (previous?.bundleId !== bundleId) {
        // serverNow: client mengoreksi beda jam server/client
        // saat menghitung edit->ready dari sourceChangedAt.
        broadcast(place, 'bundle', { ...meta, serverNow: Date.now() });
      }
      return meta;
    } catch (error) {
      await rm(tmpOut, { force: true }).catch(() => {});
      const failure = error instanceof BundleServerError
        ? error
        : new BundleServerError(502, 'build-failed', String(error?.message ?? error));
      // Latest lama tetap utuh; client diberi tahu lewat SSE.
      broadcast(place, 'build-error', {
        place, code: failure.code, message: failure.message,
      });
      throw failure;
    }
  }

  /**
   * Single-flight: build bersamaan untuk place sama = satu exporter.
   * Pengecualian watcher (followUpIfBusy): source berubah selagi
   * build aktif berarti bundle yang sedang dibangun sudah basi —
   * tandai per place, build susulan jalan begitu yang aktif
   * selesai (sukses/gagal), tanpa menunggu edit berikutnya.
   * Trigger/latest biasa tetap coalesce ke build aktif.
   */
  function build(place, { followUpIfBusy = false, sourceChangedAt = null } = {}) {
    const current = inflight.get(place);
    if (current) {
      if (followUpIfBusy) {
        const pending = followUp.get(place);
        followUp.set(place, pending == null
          ? sourceChangedAt
          : Math.min(pending, sourceChangedAt ?? pending));
      }
      return current;
    }
    const promise = (async () => {
      try {
        return await buildNow(place, sourceChangedAt);
      } finally {
        if (inflight.get(place) === promise) inflight.delete(place);
        if (followUp.has(place)) {
          const followUpChangedAt = followUp.get(place);
          followUp.delete(place);
          build(place, { sourceChangedAt: followUpChangedAt })
            .catch((error) => {
              logger(`build susulan ${place} gagal: ${error.message}`);
            });
        }
      }
    })();
    inflight.set(place, promise);
    return promise;
  }

  async function ensureLatest(place) {
    let previous = await readLatestMeta(place);
    // Validasi fingerprint + keberadaan bundle tiap latest:
    // cache basi sesudah restart / bundle hilang -> rebuild.
    // Loop terbatas menutup source yang berubah di tengah build
    // yang ter-coalesce. Build gagal tetap melayani latest lama
    // bila file-nya masih ada (prinsip issue #25); tanpa bundle
    // lama yang bisa dilayani, error diteruskan apa adanya.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const valid = await validatedLatest(place);
      if (valid) return valid;
      try {
        previous = await build(place);
      } catch (error) {
        if (await bundleFilePresent(place, previous)) return previous;
        throw error;
      }
    }
    return previous;
  }

  function authorized(req, url) {
    if (!token) return true;
    const header = req.headers.authorization ?? '';
    const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
    const presented = bearer
      || req.headers['x-roplay-token']
      || url.searchParams.get('token')
      || '';
    return typeof presented === 'string' && safeEqual(presented, token);
  }

  function sendJson(res, status, body, headers = {}) {
    const bytes = Buffer.from(JSON.stringify(body));
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': bytes.length,
      'access-control-allow-origin': '*',
      'access-control-expose-headers': CORS_EXPOSE_HEADERS,
      ...headers,
    });
    res.end(bytes);
  }

  async function serveBundle(req, res, place, bundleId, sourceSha) {
    // Pin ganda sesi Studio: ?source=<sha256> memilih meta
    // revisi persis itu. Pin SHA yang tidak dikenal untuk
    // bundleId ini = 409, bukan diam-diam SHA revisi lain.
    let pinnedMeta = null;
    if (bundleId && sourceSha) {
      pinnedMeta = await readBundleMeta(place, bundleId, sourceSha);
      if (!pinnedMeta) {
        throw new BundleServerError(
          409, 'bundle-revision-unknown',
          'revisi bundle+source sesi Studio tidak ada di cache; '
          + 'muat ulang Studio dari source terbaru');
      }
    }
    const meta = bundleId
      ? {
        bundleId,
        etag: `"${bundleId}"`,
        sourceFingerprint: pinnedMeta?.sourceFingerprint
          ?? (await readBundleMeta(place, bundleId))?.sourceFingerprint,
      }
      : await ensureLatest(place);
    const sourceHeaders = typeof meta.sourceFingerprint === 'string'
      ? { 'x-source-sha256': meta.sourceFingerprint } : {};
    if (req.headers['if-none-match'] === meta.etag) {
      res.writeHead(304, {
        etag: meta.etag,
        'x-bundle-id': meta.bundleId,
        ...sourceHeaders,
        'access-control-allow-origin': '*',
        'access-control-expose-headers': CORS_EXPOSE_HEADERS,
      });
      res.end();
      return;
    }
    let bytes;
    try {
      bytes = await readFile(join(placeCacheDir(place), `${meta.bundleId}.json`));
    } catch {
      throw new BundleServerError(404, 'bundle-not-found', 'bundle tidak ada di cache');
    }
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': bytes.length,
      etag: meta.etag,
      'x-bundle-id': meta.bundleId,
      ...sourceHeaders,
      'cache-control': bundleId
        ? 'public, max-age=31536000, immutable'
        : 'no-cache',
      'access-control-allow-origin': '*',
      'access-control-expose-headers': CORS_EXPOSE_HEADERS,
    });
    res.end(bytes);
  }

  async function serveStatic(req, res, pathname) {
    if (!staticDir) return false;
    const root = await realpath(resolve(staticDir)).catch(() => null);
    if (!root) return false;
    let rel = decodeURIComponent(pathname);
    if (rel === '/') rel = '/index.html';
    const candidate = resolve(root, `.${rel}`);
    if (!isInside(root, candidate)) {
      throw new BundleServerError(403, 'static-escapes', 'path di luar static dir');
    }
    let filePath = candidate;
    let info = await stat(filePath).catch(() => null);
    if (!info?.isFile()) {
      if (extname(rel)) return false;
      // SPA fallback hanya untuk route tanpa ekstensi.
      filePath = join(root, 'index.html');
      info = await stat(filePath).catch(() => null);
      if (!info?.isFile()) return false;
    }
    const real = await realpath(filePath);
    if (!isInside(root, real)) {
      throw new BundleServerError(403, 'static-escapes', 'path di luar static dir');
    }
    const bytes = await readFile(real);
    res.writeHead(200, {
      'content-type': MIME[extname(real).toLowerCase()] ?? 'application/octet-stream',
      'content-length': bytes.length,
      'cache-control': extname(real) === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    res.end(req.method === 'HEAD' ? undefined : bytes);
    return true;
  }

  async function readBody(req, limit = MAX_BODY_BYTES) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) {
        throw new BundleServerError(413, 'body-too-large', 'body terlalu besar');
      }
      chunks.push(chunk);
    }
    if (size === 0) return {};
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new BundleServerError(400, 'bad-json', 'body bukan JSON valid');
    }
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const { pathname } = url;

      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-allow-headers': 'authorization, content-type, x-roplay-token, if-none-match',
          'access-control-expose-headers': CORS_EXPOSE_HEADERS,
        });
        res.end();
        return;
      }

      if (pathname === '/api/health' && req.method === 'GET') {
        sendJson(res, 200, {
          ok: true,
          service: 'roplay-bundle-server',
          places: await listPlaces().catch(() => []),
        });
        return;
      }

      if (pathname.startsWith('/api/')) {
        if (!authorized(req, url)) {
          sendJson(res, 401, { error: 'unauthorized', message: 'token internal wajib' });
          return;
        }
        if (pathname === '/api/bundles/latest' && req.method === 'GET') {
          const place = url.searchParams.get('place') ?? '';
          await resolvePlace(place);
          await serveBundle(req, res, place, null);
          return;
        }
        const byId = pathname.match(/^\/api\/bundles\/([a-f0-9]{64})$/);
        if (byId && req.method === 'GET') {
          const place = url.searchParams.get('place') ?? '';
          await resolvePlace(place);
          await serveBundle(
            req, res, place, byId[1],
            url.searchParams.get('source'));
          return;
        }
        if (pathname === '/api/build/trigger' && req.method === 'POST') {
          const body = await readBody(req);
          const place = body.place ?? url.searchParams.get('place') ?? '';
          await resolvePlace(place);
          const meta = await build(place);
          sendJson(res, 200, meta);
          return;
        }
        if (pathname === '/api/save-back' && req.method === 'POST') {
          // S4: bundle edit Studio -> .rbxl/.rbx terverifikasi
          // round-trip (Rojo+Lune lokal). mode download = file
          // rekonstruksi bundle ke browser (warning lossy);
          // mode save = diff diterapkan ke place ASLI (data di
          // luar bundle utuh) + optimistic concurrency SHA
          // source, lalu save file-first dengan backup. Tanpa
          // auto-publish. (Fix Dot PR#40 P1-01/P1-02.)
          const body = await readBody(req, maxSaveBackBodyBytes);
          const place = body.place ?? '';
          const { sourcePath } = await resolvePlace(place);
          const format = body.format ?? 'rbxl';
          const mode = body.mode ?? 'download';
          if (format !== 'rbxl' && format !== 'rbx') {
            throw new BundleServerError(
              400, 'saveback-format', 'format harus rbxl/rbx');
          }
          if (mode !== 'download' && mode !== 'save') {
            throw new BundleServerError(
              400, 'saveback-mode', 'mode harus download/save');
          }
          if (mode === 'save' && format !== 'rbxl') {
            throw new BundleServerError(
              400, 'saveback-mode',
              'save-back ke source hanya .rbxl (watcher source)');
          }
          if (!body.bundle || typeof body.bundle !== 'object') {
            throw new BundleServerError(
              400, 'saveback-bundle', 'bundle edit wajib');
          }
          let originalBundle = null;
          if (mode === 'save') {
            const { expectedBundleId, expectedSourceSha256 } = body;
            if (!BUNDLE_ID_RE.test(expectedBundleId ?? '')
              || !BUNDLE_ID_RE.test(expectedSourceSha256 ?? '')) {
              throw new BundleServerError(
                400, 'saveback-expected-revision',
                'save-back wajib expectedBundleId + '
                + 'expectedSourceSha256 sesi Studio; muat ulang '
                + 'Studio lalu coba lagi');
            }
            const currentSourceSha256 = sha256Hex(
              await readFile(sourcePath));
            if (currentSourceSha256 !== expectedSourceSha256) {
              throw new BundleServerError(
                409, 'saveback-stale-source',
                'source berubah sejak sesi Studio dibuka; '
                + 'save ditolak, muat ulang Studio dari '
                + 'source terbaru');
            }
            // Bundle asli cache wajib berasal dari revisi source
            // yang sama: bundleId sesi A + SHA source B tidak
            // boleh dicampur (diff A diterapkan ke place B).
            const originalMeta = await readBundleMeta(
              place, expectedBundleId, expectedSourceSha256);
            if (originalMeta?.sourceFingerprint
              !== expectedSourceSha256) {
              throw new BundleServerError(
                409, 'saveback-stale-source',
                'bundle asli sesi Studio tidak berasal dari '
                + 'revisi source ini; muat ulang Studio lalu '
                + 'coba lagi');
            }
            const originalBytes = await readFile(join(
              placeCacheDir(place), `${expectedBundleId}.json`,
            )).catch(() => null);
            if (!originalBytes
              || sha256Hex(originalBytes) !== expectedBundleId) {
              throw new BundleServerError(
                409, 'saveback-original-bundle-missing',
                'bundle asli sesi Studio tidak ada di cache; '
                + 'muat ulang Studio lalu coba lagi');
            }
            try {
              originalBundle = JSON.parse(originalBytes.toString('utf8'));
            } catch {
              throw new BundleServerError(
                409, 'saveback-original-bundle-missing',
                'bundle asli sesi Studio rusak di cache; '
                + 'muat ulang Studio lalu coba lagi');
            }
          }
          if (saveBackInflight.has(place)) {
            throw new BundleServerError(
              409, 'saveback-busy',
              'save-back/export place ini sedang berjalan');
          }
          saveBackInflight.add(place);
          try {
            let result;
            try {
              const runnerOptions = {
                format,
                mode,
                originalBundle,
                sourcePath,
                expectedBundleId: body.expectedBundleId ?? null,
                expectedSourceSha256:
                  body.expectedSourceSha256 ?? null,
              };
              result = saveBackRunner
                ? await saveBackRunner(body.bundle, runnerOptions)
                : mode === 'save'
                  ? await exportBundleDiff(body.bundle, {
                    originalBundle,
                    originalPlacePath: sourcePath,
                    lunePath,
                    timeoutMs: buildTimeoutMs,
                  })
                  : await exportBundle(body.bundle, {
                    format, rojoPath, lunePath,
                    timeoutMs: buildTimeoutMs,
                  });
            } catch (error) {
              if (error instanceof SaveBackError) {
                sendJson(res, error.status, {
                  error: error.code,
                  message: error.message,
                  ...(error.report ?? {}),
                });
                return;
              }
              throw error;
            }
            if (mode === 'save') {
              let saved;
              try {
                saved = await saveBackToSource({
                  sourceDir: await realSourceDir(),
                  place,
                  bytes: result.bytes,
                  expectedSourceSha256: body.expectedSourceSha256,
                });
              } catch (error) {
                if (error instanceof SaveBackError) {
                  sendJson(res, error.status, {
                    error: error.code, message: error.message,
                  });
                  return;
                }
                throw error;
              }
              logger(`save-back ${place} -> ${saved.savedFile} `
                + `(${saved.bytes} byte, backup ${saved.backups.length})`);
              sendJson(res, 200, { ...result.report, ...saved, place });
              return;
            }
            res.writeHead(200, {
              'content-type': 'application/octet-stream',
              'content-length': result.bytes.length,
              'content-disposition':
                `attachment; filename="${place}.${format}"`,
              'x-roundtrip-instances': String(result.report.instances),
              'x-roundtrip-scripts': String(result.report.scripts),
              'x-roundtrip-warnings':
                String(result.report.warnings?.length ?? 0),
              'access-control-allow-origin': '*',
              'access-control-expose-headers': CORS_EXPOSE_HEADERS,
            });
            res.end(result.bytes);
            return;
          } finally {
            saveBackInflight.delete(place);
          }
        }
        if (pathname === '/api/events' && req.method === 'GET') {
          const place = url.searchParams.get('place') ?? '';
          await resolvePlace(place);
          res.writeHead(200, {
            'content-type': 'text/event-stream',
            'cache-control': 'no-cache',
            connection: 'keep-alive',
            'access-control-allow-origin': '*',
          });
          // Daftarkan client SEBELUM hello: build yang selesai di
          // sela baca meta tidak boleh terlewat broadcast-nya.
          if (!sseClients.has(place)) sseClients.set(place, new Set());
          sseClients.get(place).add(res);
          // Hello hanya ID yang sah untuk source sekarang; cache
          // basi (restart) tidak diklaim sebagai versi terbaru —
          // build jalan dan event bundle menyusul ke client ini.
          const meta = await validatedLatest(place).catch(() => null);
          res.write(`event: hello\ndata: ${JSON.stringify({
            place,
            bundleId: meta?.bundleId ?? null,
            sourceChangedAt: meta?.sourceChangedAt ?? null,
            serverNow: Date.now(),
          })}\n\n`);
          if (!meta) {
            build(place).catch((error) => {
              logger(`build hello ${place} gagal: ${error.message}`);
            });
          }
          req.on('close', () => sseClients.get(place)?.delete(res));
          return;
        }
        sendJson(res, 404, { error: 'not-found', message: 'route API tidak ada' });
        return;
      }

      if ((req.method === 'GET' || req.method === 'HEAD')
        && await serveStatic(req, res, pathname)) {
        return;
      }
      sendJson(res, 404, { error: 'not-found', message: 'tidak ditemukan' });
    } catch (error) {
      const failure = error instanceof BundleServerError
        ? error
        : new BundleServerError(500, 'internal', 'kesalahan server internal');
      if (!res.headersSent) {
        sendJson(res, failure.status, {
          error: failure.code, message: failure.message,
        });
      } else {
        res.end();
      }
    }
  });

  function startWatching() {
    if (watcher) return;
    watcher = watch(resolve(sourceDir), (eventType, filename) => {
      if (!filename) return;
      const name = filename.toString();
      if (!PLACE_EXTS.includes(extname(name).toLowerCase())) return;
      const place = basename(name, extname(name));
      if (!PLACE_NAME_RE.test(place)) return;
      // Timestamp perubahan pertama dalam jendela debounce:
      // awal pipeline hot-reload yang diukur client.
      const pending = watchPending.get(place);
      const sourceChangedAt = pending?.sourceChangedAt ?? Date.now();
      clearTimeout(pending?.timer);
      const timer = setTimeout(() => {
        watchPending.delete(place);
        build(place, { followUpIfBusy: true, sourceChangedAt })
          .catch((error) => {
            logger(`watch build ${place} gagal: ${error.message}`);
          });
      }, watchDebounceMs);
      watchPending.set(place, { timer, sourceChangedAt });
    });
    watcher.on('error', (error) => logger(`watcher error: ${error.message}`));
  }

  return {
    server,
    build,
    listPlaces,
    resolvePlace,
    readLatestMeta,
    async listen(port = 8787, host = '127.0.0.1', { watchSource = true } = {}) {
      await mkdir(resolve(cacheDir), { recursive: true });
      await realSourceDir();
      await new Promise((resolvePromise) => {
        server.listen(port, host, resolvePromise);
      });
      if (watchSource) startWatching();
      heartbeat = setInterval(() => {
        for (const clients of sseClients.values()) {
          for (const res of clients) res.write(': heartbeat\n\n');
        }
      }, 25_000);
      heartbeat.unref?.();
      return server.address();
    },
    async close() {
      clearInterval(heartbeat);
      for (const pending of watchPending.values()) clearTimeout(pending.timer);
      watcher?.close();
      for (const clients of sseClients.values()) {
        for (const res of clients) res.end();
      }
      await new Promise((resolvePromise) => server.close(resolvePromise));
    },
  };
}
