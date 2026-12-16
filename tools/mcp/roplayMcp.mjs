// roplayMcp.mjs — RoPlay MCP read-only MVP (ADR-0032).
//
// Transport: stdio (lokal) + Streamable HTTP stateless (POST JSON,
// untuk custom connector Gemini di belakang HTTPS reverse proxy).
// Tool TIDAK mengubah source game/place: satu-satunya tulisan
// adalah artefak capture di outputDir yang dikonfigurasi operator
// dan cache bundle turunan milik bundle server bila mode serverUrl
// dipakai. Edit sandbox/export = Phase 2 HOLD (butuh kontrak
// auth/rebuild/diff terpisah; lihat docs/mcp-gemini-loop.md).
//
// Tanpa dependency baru: JSON-RPC MCP, HTTP statis bundle/dist,
// dan CDP Chromium headless semuanya Node stdlib + WebSocket global
// (Node >= 22). stdout stdio khusus protokol; log ke stderr dan
// selalu ter-redact (path rahasia/token tidak pernah dicatat).

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync, readdirSync } from 'node:fs';
import {
  mkdir, readFile, readdir, realpath, stat, writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import {
  basename, extname, join, resolve, sep,
} from 'node:path';
import { deflateSync } from 'node:zlib';

export const MCP_PROTOCOL_VERSIONS = [
  '2025-06-18', '2025-03-26', '2024-11-05',
];
export const CAPTURE_DEFAULT = { width: 800, height: 450, quality: 80 };
export const CAPTURE_HI_RES = { width: 1280, height: 720, quality: 85 };
// Kontrak metadata gambar MCP v1 (Gemini 62 Step 1): setiap image
// content disertai structuredContent.image yang bisa diverifikasi
// client tanpa menebak mime/dimensi/integritas dari base64 saja.
export const IMAGE_CONTRACT_VERSION = 1;
const IMAGE_MIME_TYPES = ['image/png', 'image/webp', 'image/jpeg'];
const PLACE_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/;
const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;
// Porsi maksimum sisa budget capture untuk discovery alias
// (cek entri remote bernama persis alias): sisanya direservasi
// render supaya health lambat tidak menelan deadline total
// (Dot PR74 loop3 P2). Loop4: lewat sub-deadline itu identitas
// AMBIGU — alias lokal dunia lain tidak lagi dilayani diam-diam
// hanya karena health lambat; caller wajib pin expectedBundleId
// atau opt-in allowAliasSubstitution.
const ALIAS_DISCOVERY_BUDGET_FRACTION = 0.25;
// Snapshot bytes bundle lokal terpilih discovery (Dot PR74
// loop5 P2): record hasil parse discovery disimpan
// non-enumerable di entri place, jadi load/render operasi
// yang sama memakai byte persis yang identitasnya dipilih
// discovery — file lokal yang berganti di antara discovery
// dan load (mis. Harbor -> Downtown) tidak lagi merender
// dunia lain tanpa pin. Non-enumerable + Symbol supaya
// snapshot tidak ikut terserialisasi list_places/health.
const LOCAL_SNAPSHOT = Symbol('roplayLocalSnapshot');
function attachLocalSnapshot(entry, record) {
  Object.defineProperty(entry, LOCAL_SNAPSHOT, {
    value: record, enumerable: false, configurable: true,
  });
}
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
};

export class McpToolError extends Error {}

function isRecord(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
function imageDim(v, name) {
  if (!Number.isInteger(v) || v < 1 || v > 16384) {
    throw new McpToolError(`image ${name} harus integer 1..16384`);
  }
  return v;
}
function nullableCount(v, name) {
  if (v === null || v === undefined) return null;
  if (!Number.isInteger(v) || v < 0) {
    throw new McpToolError(`image ${name} harus integer >=0 atau null`);
  }
  return v;
}
export function scriptErrorCount(errors) {
  return Array.isArray(errors?.scriptErrors)
    ? errors.scriptErrors.length : null;
}
// Header aktual dari bytes (Dot PR54): mime/dimensi deklarasi caller
// tidak dipercaya — PNG IHDR+CRC, WebP VP8X/VP8/VP8L, JPEG SOF
// diparse dan dicocokkan di imageMetadata. Format lain/terpotong
// fail loud, bukan metadata karangan yang lolos.
function checkedImageHeader(mimeType, width, height) {
  if (width < 1 || height < 1) {
    throw new McpToolError(
      `dimensi image tidak valid dari bytes: ${width}x${height}`);
  }
  return { mimeType, width, height };
}
const PNG_SIGNATURE = Buffer.from(
  [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function parsePngHeader(bytes) {
  if (bytes.length < 33) {
    throw new McpToolError('header PNG terpotong');
  }
  if (bytes.readUInt32BE(8) !== 13
    || bytes.toString('latin1', 12, 16) !== 'IHDR') {
    throw new McpToolError(
      'chunk pertama PNG harus IHDR dengan panjang 13 byte');
  }
  if (crc32(bytes.subarray(12, 29)) !== bytes.readUInt32BE(29)) {
    throw new McpToolError('CRC IHDR PNG tidak cocok dengan bytes');
  }
  return checkedImageHeader(
    'image/png', bytes.readUInt32BE(16), bytes.readUInt32BE(20));
}
function parseWebPHeader(bytes) {
  if (bytes.length < 20
    || bytes.toString('latin1', 8, 12) !== 'WEBP') {
    throw new McpToolError('header RIFF/WEBP tidak valid atau terpotong');
  }
  const riffEnd = 8 + bytes.readUInt32LE(4);
  if (riffEnd < 20 || riffEnd > bytes.length) {
    throw new McpToolError('ukuran RIFF WebP tidak cocok dengan bytes');
  }
  const chunkType = bytes.toString('latin1', 12, 16);
  const chunkSize = bytes.readUInt32LE(16);
  // Padding chunk ganjil ada di dalam ukuran RIFF; bytes sesudah
  // riffEnd tidak boleh menambal chunk yang terpotong.
  if (20 + chunkSize + (chunkSize & 1) > riffEnd) {
    throw new McpToolError('chunk pertama WebP terpotong');
  }
  let width;
  let height;
  if (chunkType === 'VP8X') {
    if (chunkSize < 10) throw new McpToolError('header VP8X terpotong');
    width = bytes.readUIntLE(24, 3) + 1;
    height = bytes.readUIntLE(27, 3) + 1;
  } else if (chunkType === 'VP8 ') {
    if (chunkSize < 10) throw new McpToolError('header VP8 terpotong');
    if ((bytes.readUIntLE(20, 3) & 1) !== 0
      || bytes[23] !== 0x9d || bytes[24] !== 0x01
      || bytes[25] !== 0x2a) {
      throw new McpToolError('header key frame VP8 tidak valid');
    }
    width = bytes.readUInt16LE(26) & 0x3fff;
    height = bytes.readUInt16LE(28) & 0x3fff;
  } else if (chunkType === 'VP8L') {
    if (chunkSize < 5) throw new McpToolError('header VP8L terpotong');
    if (bytes[20] !== 0x2f) {
      throw new McpToolError('signature VP8L tidak valid');
    }
    const packed = bytes.readUInt32LE(21);
    width = (packed & 0x3fff) + 1;
    height = ((packed >>> 14) & 0x3fff) + 1;
  } else {
    throw new McpToolError(
      'chunk pertama WebP harus VP8X, VP8, atau VP8L');
  }
  return checkedImageHeader('image/webp', width, height);
}
function parseJpegHeader(bytes) {
  let offset = 2;
  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      throw new McpToolError('segmen JPEG tidak valid dari bytes');
    }
    let marker = bytes[offset + 1];
    while (marker === 0xff && offset + 2 < bytes.length) {
      offset += 1;
      marker = bytes[offset + 1];
    }
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      offset += 2;
      continue;
    }
    if (offset + 3 >= bytes.length) {
      throw new McpToolError('header JPEG terpotong');
    }
    const segmentSize = bytes.readUInt16BE(offset + 2);
    if (segmentSize < 2 || offset + 2 + segmentSize > bytes.length) {
      throw new McpToolError('segmen JPEG terpotong');
    }
    const isSof = marker >= 0xc0 && marker <= 0xcf
      && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (segmentSize < 7) {
        throw new McpToolError('header SOF JPEG terpotong');
      }
      return checkedImageHeader(
        'image/jpeg',
        bytes.readUInt16BE(offset + 7),
        bytes.readUInt16BE(offset + 5));
    }
    offset += 2 + segmentSize;
  }
  throw new McpToolError('header SOF JPEG tidak ditemukan di bytes');
}
export function parseImageHeader(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    throw new McpToolError('image bytes harus Uint8Array tidak kosong');
  }
  const buf = Buffer.from(bytes);
  if (buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return parsePngHeader(buf);
  }
  if (buf.toString('latin1', 0, 4) === 'RIFF') {
    return parseWebPHeader(buf);
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    return parseJpegHeader(buf);
  }
  throw new McpToolError('format image tidak dikenali dari bytes');
}
// Metadata provenance satu image content. bytes wajib Buffer asli
// supaya sha256/byteSize tidak bisa dikarang caller; field yang
// tidak diketahui eksplisit null, bukan hilang (schema stabil).
export function imageMetadata({
  bytes, mimeType = 'image/webp', width, height,
  place = null, mode = null, camera = null, viewport = null,
  renderMs = null, scriptErrors = null, buildSha = null,
} = {}) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    throw new McpToolError('image bytes harus Uint8Array tidak kosong');
  }
  bytes = Buffer.from(bytes);
  if (!IMAGE_MIME_TYPES.includes(mimeType)) {
    throw new McpToolError(`image mimeType tidak didukung: ${mimeType}`);
  }
  const actual = parseImageHeader(bytes);
  if (actual.mimeType !== mimeType) {
    throw new McpToolError(
      'image mimeType tidak cocok dengan bytes: '
      + `aktual ${actual.mimeType}, deklarasi ${mimeType}`);
  }
  if (actual.width !== width || actual.height !== height) {
    throw new McpToolError(
      'image dimensi tidak cocok dengan bytes: '
      + `aktual ${actual.width}x${actual.height}, `
      + `deklarasi ${String(width)}x${String(height)}`);
  }
  imageDim(actual.width, 'width');
  imageDim(actual.height, 'height');
  renderMs ??= null;
  if (renderMs !== null && (!Number.isFinite(renderMs) || renderMs < 0)) {
    throw new McpToolError('image renderMs harus angka >=0 atau null');
  }
  if (buildSha !== null && (typeof buildSha !== 'string'
    || !/^[A-Za-z0-9._-]{1,64}$/.test(buildSha))) {
    throw new McpToolError('image buildSha tidak valid');
  }
  return {
    schemaVersion: IMAGE_CONTRACT_VERSION,
    mimeType: actual.mimeType,
    width: actual.width,
    height: actual.height,
    byteSize: bytes.length,
    sha256: sha256(bytes),
    place: place ?? null,
    mode: mode ?? null,
    camera: camera ? {
      position: vec3(camera.position, 'camera.position'),
      lookAt: vec3(camera.lookAt, 'camera.lookAt'),
      fov: camera.fov ?? null,
    } : null,
    viewport: viewport ? {
      width: imageDim(viewport.width, 'viewport.width'),
      height: imageDim(viewport.height, 'viewport.height'),
    } : null,
    renderMs: renderMs === null ? null : Math.round(renderMs),
    scriptErrorCount: nullableCount(scriptErrors, 'scriptErrorCount'),
    buildSha: buildSha ?? null,
  };
}
// Verifikasi sisi client: metadata harus cocok dengan bytes yang
// benar-benar diterima (tamper/truncate/mime salah = fail loud).
export function validateImageMetadata(meta, bytes) {
  if (!isRecord(meta)) throw new McpToolError('image metadata harus object');
  if (meta.schemaVersion !== IMAGE_CONTRACT_VERSION) {
    throw new McpToolError(
      `image schemaVersion tidak didukung: ${meta.schemaVersion}`);
  }
  const rebuilt = imageMetadata({
    bytes, mimeType: meta.mimeType, width: meta.width,
    height: meta.height, place: meta.place, mode: meta.mode,
    camera: meta.camera, viewport: meta.viewport,
    renderMs: meta.renderMs, scriptErrors: meta.scriptErrorCount,
    buildSha: meta.buildSha,
  });
  if (rebuilt.byteSize !== meta.byteSize) {
    throw new McpToolError('image byteSize tidak cocok dengan bytes');
  }
  if (rebuilt.sha256 !== meta.sha256) {
    throw new McpToolError('image sha256 tidak cocok dengan bytes');
  }
  return rebuilt;
}
function clampInt(v, min, max, fallback) {
  if (v === undefined) return fallback;
  if (!Number.isInteger(v) || v < min || v > max) {
    throw new McpToolError(`nilai harus integer ${min}..${max}`);
  }
  return v;
}
function vec3(v, name) {
  if (!Array.isArray(v) || v.length !== 3
    || v.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
    throw new McpToolError(`${name} harus [x,y,z] angka finite`);
  }
  return v;
}
function strictArgs(args, allowed) {
  if (args === undefined) return {};
  if (!isRecord(args)) throw new McpToolError('arguments harus object');
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) {
      throw new McpToolError(`argument tidak dikenal: ${key}`);
    }
  }
  return args;
}
// Pin identitas caller (Dot PR74 loop4 P2): expectedBundleId
// dari list_places/get_context harus cocok persis dengan bundle
// yang benar-benar dibaca/dirender, atau operasi gagal eksplisit
// tanpa gambar pengganti. allowAliasSubstitution adalah satu-
// satunya opt-in melayani alias lokal (dunia kanonik berbeda)
// saat entri remote bernama persis alias tidak dapat dipastikan
// (health timeout/gagal/malformed).
const identitySchema = {
  expectedBundleId: { type: 'string', minLength: 1, maxLength: 128 },
  allowAliasSubstitution: { type: 'boolean' },
};
function identityOptions(args, normalized = false) {
  let { expectedBundleId, allowAliasSubstitution } = args ?? {};
  // Bentuk ternormalisasi internal memakai null/false; dari
  // caller MCP, null eksplisit tetap ditolak di bawah.
  if (normalized && expectedBundleId === null) {
    expectedBundleId = undefined;
  }
  if (expectedBundleId !== undefined
    && (typeof expectedBundleId !== 'string'
      || !expectedBundleId.trim() || expectedBundleId.length > 128)) {
    throw new McpToolError(
      'expectedBundleId harus string 1..128 (pin dari '
      + 'list_places/get_context)');
  }
  if (allowAliasSubstitution !== undefined
    && typeof allowAliasSubstitution !== 'boolean') {
    throw new McpToolError('allowAliasSubstitution harus boolean');
  }
  return {
    expectedBundleId: expectedBundleId ?? null,
    allowAliasSubstitution: allowAliasSubstitution === true,
  };
}
function slug(v, fallback = 'shot') {
  const s = String(v ?? '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return s || fallback;
}
export function redactLogText(text, secrets = []) {
  let out = String(text);
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join('[redacted]');
  }
  // Defense-in-depth: path MCP dan query token tidak masuk log
  // walau caller lupa mendaftarkan secret-nya.
  out = out.replace(/\/mcp\/[^\s"'?]+/g, '/mcp/[redacted]');
  out = out.replace(/([?&](?:token|secret|key)=)[^&\s"']+/gi, '$1[redacted]');
  out = out.replace(/(authorization:\s*bearer\s+)[^\s"']+/gi, '$1[redacted]');
  return out;
}

// ----------------------------------------------------------------
// Spike 0 ping_image: PNG 128x128 dibuat murni (zlib stdlib),
// kode acak 6 karakter + warna latar. Jawaban TIDAK dikembalikan
// di text/structuredContent — Gemini harus membaca gambarnya.
// ----------------------------------------------------------------
const FONT_5X7 = {
  A: [0x7e, 0x11, 0x11, 0x11, 0x7e], B: [0x7f, 0x49, 0x49, 0x49, 0x36],
  C: [0x3e, 0x41, 0x41, 0x41, 0x22], D: [0x7f, 0x41, 0x41, 0x22, 0x1c],
  E: [0x7f, 0x49, 0x49, 0x49, 0x41], F: [0x7f, 0x48, 0x48, 0x48, 0x40],
  G: [0x3e, 0x41, 0x49, 0x49, 0x2e], H: [0x7f, 0x08, 0x08, 0x08, 0x7f],
  J: [0x02, 0x01, 0x41, 0x3e, 0x40], K: [0x7f, 0x08, 0x14, 0x22, 0x41],
  L: [0x7f, 0x01, 0x01, 0x01, 0x01], M: [0x7f, 0x20, 0x10, 0x20, 0x7f],
  N: [0x7f, 0x10, 0x08, 0x04, 0x7f], P: [0x7f, 0x48, 0x48, 0x48, 0x30],
  Q: [0x3e, 0x41, 0x51, 0x21, 0x5e], R: [0x7f, 0x48, 0x4c, 0x4a, 0x31],
  S: [0x32, 0x49, 0x49, 0x49, 0x26], T: [0x40, 0x40, 0x7f, 0x40, 0x40],
  U: [0x7e, 0x01, 0x01, 0x01, 0x7e], V: [0x7c, 0x02, 0x01, 0x02, 0x7c],
  W: [0x7e, 0x01, 0x0e, 0x01, 0x7e], X: [0x63, 0x14, 0x08, 0x14, 0x63],
  Y: [0x60, 0x10, 0x0f, 0x10, 0x60], Z: [0x61, 0x51, 0x49, 0x45, 0x43],
  2: [0x42, 0x61, 0x51, 0x49, 0x46], 3: [0x22, 0x41, 0x49, 0x49, 0x36],
  4: [0x18, 0x14, 0x12, 0x7f, 0x10], 5: [0x7a, 0x49, 0x49, 0x49, 0x32],
  6: [0x3e, 0x49, 0x49, 0x49, 0x26], 7: [0x40, 0x47, 0x48, 0x50, 0x60],
  8: [0x36, 0x49, 0x49, 0x49, 0x36], 9: [0x32, 0x49, 0x49, 0x49, 0x3e],
};
const PING_COLORS = [
  ['merah', [220, 38, 38]], ['biru', [37, 99, 235]],
  ['hijau', [22, 163, 74]], ['kuning', [234, 179, 8]],
  ['ungu', [147, 51, 234]], ['oranye', [234, 88, 12]],
];
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
export function makePingImage({ code, colorIndex } = {}) {
  const alphabet = Object.keys(FONT_5X7).join('');
  const bytes = randomBytes(6);
  const finalCode = (code
    ?? [...bytes].map((b) => alphabet[b % alphabet.length]).join('')
  ).toUpperCase();
  const [colorName, bg] = PING_COLORS[
    (colorIndex ?? randomBytes(1)[0]) % PING_COLORS.length];
  const size = 128;
  const raw = Buffer.alloc(size * (1 + size * 3));
  const fg = colorName === 'kuning' ? [17, 24, 39] : [255, 255, 255];
  const scale = 3;
  const textW = finalCode.length * 6 * scale - scale;
  const x0 = Math.floor((size - textW) / 2);
  const y0 = Math.floor((size - 7 * scale) / 2);
  for (let y = 0; y < size; y++) {
    const row = y * (1 + size * 3);
    raw[row] = 0;
    for (let x = 0; x < size; x++) {
      let rgb = bg;
      const gx = Math.floor((x - x0) / scale);
      const gy = Math.floor((y - y0) / scale);
      if (gx >= 0 && gy >= 0 && gy < 7 && gx % 6 < 5) {
        const glyph = FONT_5X7[finalCode[Math.floor(gx / 6)]];
        if (glyph && (glyph[gx % 6] >> (6 - gy)) & 1) rgb = fg;
      }
      raw.set(rgb, row + 1 + x * 3);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return { png, code: finalCode, colorName, width: size, height: size };
}

// ----------------------------------------------------------------
// Bundle access (operator-configured sources only; tool args never
// carry arbitrary paths/URLs -> no traversal/SSRF surface).
// ----------------------------------------------------------------
export function typedPosition(inst) {
  const p = inst?.properties?.CFrame?.value?.position;
  return Array.isArray(p) && p.length === 3
    && p.every((n) => Number.isFinite(n)) ? p : null;
}
function typedSize(inst) {
  const s = inst?.properties?.Size?.value;
  return Array.isArray(s) && s.length === 3
    && s.every((n) => Number.isFinite(n)) ? s : null;
}
export function typedExtents(inst) {
  const size = typedSize(inst) ?? [0, 0, 0];
  const r = inst?.properties?.CFrame?.value?.rotation
    ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
  // AABB part terotasi: |R| * size/2. Tanpa ini silinder danau
  // TMII (Size Y=260 terotasi) membuat bounds Y +-130 palsu.
  return [0, 1, 2].map((a) => (
    Math.abs(r[a * 3] ?? 0) * Math.abs(size[0])
    + Math.abs(r[a * 3 + 1] ?? 0) * Math.abs(size[1])
    + Math.abs(r[a * 3 + 2] ?? 0) * Math.abs(size[2])
  ) / 2);
}
export function bundleSummary(bundle, bundleHash) {
  const classes = {};
  let min = [Infinity, Infinity, Infinity];
  let max = [-Infinity, -Infinity, -Infinity];
  let positioned = 0;
  for (const inst of bundle.instances ?? []) {
    classes[inst.className] = (classes[inst.className] ?? 0) + 1;
    const p = typedPosition(inst);
    if (!p) continue;
    positioned++;
    const extent = typedExtents(inst);
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a], p[a] - extent[a]);
      max[a] = Math.max(max[a], p[a] + extent[a]);
    }
  }
  const spawn = (bundle.instances ?? [])
    .find((i) => i.className === 'SpawnLocation');
  const warningCodes = {};
  for (const w of bundle.warnings ?? []) {
    warningCodes[w.code] = (warningCodes[w.code] ?? 0) + 1;
  }
  return {
    gameName: bundle.meta?.gameName ?? null,
    exportedAt: bundle.meta?.exportedAt ?? null,
    exporterVersion: bundle.meta?.exporterVersion ?? null,
    bundleHash,
    instanceCount: bundle.instances?.length ?? 0,
    scriptCount: bundle.scripts?.length ?? 0,
    assetCount: bundle.assets?.length ?? 0,
    placeholderAssets: (bundle.assets ?? [])
      .filter((a) => a.placeholder).length,
    warningCount: bundle.warnings?.length ?? 0,
    warningCodes,
    classes: Object.fromEntries(Object.entries(classes)
      .sort((a, b) => b[1] - a[1]).slice(0, 24)),
    bounds: positioned ? { min, max } : null,
    spawn: spawn ? {
      id: spawn.id, name: spawn.name, position: typedPosition(spawn),
    } : null,
  };
}
export function cameraPresets(bundle) {
  const byId = new Map((bundle.instances ?? []).map((i) => [i.id, i]));
  const summary = bundleSummary(bundle, null);
  const presets = [];
  if (summary.spawn?.position) {
    const [x, y, z] = summary.spawn.position;
    // Kamera di sisi dalam map menghadap spawn: preset lama
    // di belakang spawn TMII masuk papan gerbang (dogfood).
    const center = summary.bounds
      ? summary.bounds.min.map(
        (v, a) => (v + summary.bounds.max[a]) / 2)
      : [x, y, z - 1];
    const dx = center[0] - x;
    const dz = center[2] - z;
    const len = Math.hypot(dx, dz) || 1;
    const inward = [dx / len, dz / len];
    presets.push({
      name: 'spawn',
      lookAt: [x + inward[0] * 8, y + 6, z + inward[1] * 8],
      camera: [
        x + inward[0] * 32 - inward[1] * 14, y + 18,
        z + inward[1] * 32 + inward[0] * 14,
      ],
      fov: 70,
    });
  }
  if (summary.bounds) {
    const { min, max } = summary.bounds;
    const center = min.map((v, a) => (v + max[a]) / 2);
    const span = Math.max(max[0] - min[0], max[2] - min[2], 40);
    const groundY = summary.spawn?.position?.[1] ?? min[1];
    presets.push({
      name: 'overview', lookAt: [center[0], groundY + 4, center[2]],
      camera: [center[0], groundY + span * 0.34, center[2] + span * 0.42],
      fov: 70,
    });
  }
  for (const inst of bundle.instances ?? []) {
    if (presets.length >= 40) break;
    if (inst.className !== 'ProximityPrompt') continue;
    const parent = byId.get(inst.parentId);
    const p = parent ? typedPosition(parent) : null;
    if (!p) continue;
    const label = inst.properties?.ObjectText
      ?? inst.properties?.ActionText ?? inst.name;
    presets.push({
      name: slug(label, inst.name), label: String(label),
      targetPath: parent.id, lookAt: [p[0], p[1] + 5, p[2]],
      camera: [p[0], p[1] + 24, p[2] + 42], fov: 70,
    });
  }
  return presets;
}
function semanticErrors(bundle) {
  const errors = [];
  const byId = new Map();
  for (const inst of bundle.instances ?? []) {
    if (byId.has(inst.id)) errors.push(`duplicate instance id '${inst.id}'`);
    byId.set(inst.id, inst);
  }
  for (const inst of bundle.instances ?? []) {
    if (inst.parentId !== null && inst.parentId !== undefined
      && !byId.has(inst.parentId)) {
      errors.push(`dangling parentId '${inst.parentId}' on '${inst.id}'`);
    }
  }
  const scriptTargets = new Set();
  for (const script of bundle.scripts ?? []) {
    if (!byId.has(script.instanceId)) {
      errors.push(`script target missing '${script.instanceId}'`);
    }
    if (scriptTargets.has(script.instanceId)) {
      errors.push(`duplicate script entry '${script.instanceId}'`);
    }
    scriptTargets.add(script.instanceId);
  }
  return errors;
}

// ----------------------------------------------------------------
// Chromium CDP warm pool: 1 browser, 1 warm tab per place,
// idle TTL, per-place lock queue (atomic set-camera+screenshot),
// concurrency 1/place. deviceScaleFactor=1 selalu.
// ----------------------------------------------------------------
export function findChromium(explicit) {
  const candidates = [
    explicit, process.env.ROPLAY_MCP_CHROMIUM, process.env.CHROME_BIN,
    '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
  ].filter(Boolean);
  for (const c of candidates) if (existsSync(c)) return c;
  const cache = join(homedir(), '.cache', 'ms-playwright');
  if (existsSync(cache)) {
    for (const dir of readdirSync(cache)) {
      for (const rel of [
        'chrome-headless-shell-linux64/chrome-headless-shell',
        'chrome-linux64/chrome', 'chrome-linux/chrome',
      ]) {
        const p = join(cache, dir, rel);
        if (existsSync(p)) return p;
      }
    }
  }
  return null;
}
export class CdpClient {
  constructor(wsUrl, options = {}) {
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    this.closed = false;
    this.ready = new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        const error = new McpToolError(
          `CDP websocket timeout ${this.timeoutMs}ms`);
        error.retryableCdp = true;
        error.cdpTimeout = true;
        this.fail(error);
        reject(error);
      }, this.timeoutMs);
      this.ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolvePromise();
      }, { once: true });
      this.ws.addEventListener('error', () => {
        clearTimeout(timer);
        const error = new McpToolError('CDP websocket error');
        error.retryableCdp = true;
        this.fail(error);
        reject(error);
      }, { once: true });
    });
    // Kegagalan ready ditangani caller send(); cegah unhandled
    // rejection bila socket gagal sebelum send pertama.
    this.ready.catch(() => {});
    this.ws.addEventListener('close', () => {
      const error = new McpToolError('CDP websocket tertutup');
      error.retryableCdp = true;
      this.fail(error);
    });
    this.ws.addEventListener('message', (event) => {
      let msg;
      try { msg = JSON.parse(String(event.data)); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const pending = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(pending.timer);
        if (msg.error) {
          const error = new McpToolError(
            msg.error.message ?? 'CDP error');
          error.retryableCdp = true;
          pending.reject(error);
        } else pending.resolvePromise(msg.result ?? {});
      } else if (msg.method) {
        this.events.push(msg);
        if (this.events.length > 200) this.events.shift();
      }
    });
  }
  fail(error) {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    try { this.ws.close(); } catch { /* sudah tutup */ }
  }
  async send(method, params = {}, timeoutMs = this.timeoutMs,
    options = {}) {
    await this.ready;
    if (this.closed) {
      const error = new McpToolError('CDP websocket tertutup');
      error.retryableCdp = true;
      throw error;
    }
    const id = this.nextId++;
    const result = new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const error = new McpToolError(
          `CDP ${method} timeout ${timeoutMs}ms`);
        error.retryableCdp = true;
        error.cdpTimeout = true;
        // State protokol sesudah timeout tidak pasti; tutup socket
        // supaya caller membersihkan tab dan retry dari cold boot.
        // Pengecualian polling handshake (fatalTimeout=false): main
        // thread SwiftShader yang sibuk load bundle besar membuat
        // evaluate antre >timeout polling, padahal socket sehat dan
        // deadline capture masih panjang — membunuh socket di sini
        // menggagalkan cold boot yang sebenarnya akan ready.
        if (options.fatalTimeout !== false) this.fail(error);
        reject(error);
      }, Math.max(1, timeoutMs));
      this.pending.set(id, { resolvePromise, reject, timer });
    });
    try {
      this.ws.send(JSON.stringify({ id, method, params }));
    } catch (cause) {
      const pending = this.pending.get(id);
      this.pending.delete(id);
      if (pending) clearTimeout(pending.timer);
      const error = new McpToolError(
        `CDP ${method} gagal kirim: ${cause.message ?? cause}`);
      error.retryableCdp = true;
      this.fail(error);
      throw error;
    }
    return result;
  }
  async evaluate(expression, timeoutMs = this.timeoutMs, options = {}) {
    const r = await this.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true,
    }, timeoutMs, options);
    if (r.exceptionDetails) {
      throw new McpToolError(
        `evaluate gagal: ${r.exceptionDetails.text ?? 'exception'}`);
    }
    return r.result?.value;
  }
  close() {
    const error = new McpToolError('CDP websocket ditutup caller');
    error.retryableCdp = true;
    this.fail(error);
  }
}

export class CapturePool {
  constructor(options) {
    this.options = options;
    this.browser = null; // { child, port, version }
    this.browserPromise = null;
    this.pages = new Map(); // place -> { cdp, targetId, lastUsed, bundleHash }
    // Tail lock per place HIDUP TERPISAH dari entry page: cold boot
    // mengganti/menghapus entry page di tengah lock, dan tail yang
    // disimpan di entry itu hilang sehingga waiter berikutnya
    // ter-fork dan capture jalan paralel (Dot PR#50 fix loop 2).
    this.locks = new Map(); // place -> tail Promise (tidak pernah reject)
    this.staticServer = null;
    this.staticBase = null;
    this.staticPromise = null;
    this.bundleBytes = new Map(); // place -> Buffer (disajikan internal)
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.createCdpClient = options.cdpClientFactory
      ?? ((url, timeoutMs) => new CdpClient(url, {
        timeoutMs: timeoutMs ?? options.cdpTimeoutMs ?? 30_000,
      }));
  }
  async ensureStaticServer() {
    if (this.staticServer) return this.staticBase;
    if (this.staticPromise) return this.staticPromise;
    this.staticPromise = this.startStaticServer().catch((error) => {
      // Kegagalan startup tidak di-cache; panggilan berikut retry.
      this.staticPromise = null;
      this.staticServer = null;
      this.staticBase = null;
      throw error;
    });
    return this.staticPromise;
  }
  async startStaticServer() {
    const staticDir = resolve(this.options.staticDir);
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (url.pathname === '/__roplay_mcp_bundle.json') {
          const place = url.searchParams.get('place') ?? '';
          const bytes = this.bundleBytes.get(place);
          if (!bytes) { res.writeHead(404).end(); return; }
          res.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          });
          res.end(bytes);
          return;
        }
        let rel = decodeURIComponent(url.pathname);
        if (rel === '/') rel = '/index.html';
        const file = resolve(staticDir, `.${rel}`);
        if (file !== staticDir && !file.startsWith(staticDir + sep)) {
          res.writeHead(403).end(); return;
        }
        const info = await stat(file).catch(() => null);
        if (!info?.isFile()) { res.writeHead(404).end(); return; }
        res.writeHead(200, {
          'content-type': MIME[extname(file).toLowerCase()]
            ?? 'application/octet-stream',
          'cache-control': 'no-store',
        });
        createReadStream(file).pipe(res);
      } catch {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      }
    });
    await new Promise((resolvePromise) => {
      server.listen(0, '127.0.0.1', resolvePromise);
    });
    this.staticServer = server;
    this.staticBase = `http://127.0.0.1:${server.address().port}`;
    return this.staticBase;
  }
  async ensureBrowser() {
    if (this.browser) return this.browser;
    if (this.browserPromise) return this.browserPromise;
    this.browserPromise = this.startBrowser().catch((error) => {
      // Startup gagal tidak di-cache; panggilan berikut spawn ulang.
      this.browserPromise = null;
      this.browser = null;
      throw error;
    });
    return this.browserPromise;
  }
  async startBrowser() {
    const executable = findChromium(this.options.chromiumPath);
    if (!executable) {
      throw new McpToolError(
        'Chromium headless tidak ditemukan; set ROPLAY_MCP_CHROMIUM');
    }
    const child = spawn(executable, [
      '--headless=new', '--no-sandbox', '--disable-gpu-sandbox',
      '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0', '--no-first-run',
      '--disable-dev-shm-usage', 'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    try {
      const port = await new Promise((resolvePromise, reject) => {
        let buf = '';
        let settled = false;
        const settle = (fn, value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          fn(value);
        };
        const timer = setTimeout(() => settle(reject, new McpToolError(
          'Chromium tidak membuka DevTools port dalam 30 detik')),
        30_000);
        child.stderr.on('data', (chunk) => {
          buf += chunk.toString();
          const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(buf);
          if (m) settle(resolvePromise, Number(m[1]));
        });
        child.on('error', (e) => settle(reject, e));
        child.on('exit', (code) => {
          if (!settled) {
            settle(reject, new McpToolError(
              `Chromium exit ${code} sebelum siap`));
          } else if (this.browser?.child === child) {
            this.browser = null;
            this.browserPromise = null;
            for (const page of this.pages.values()) page.cdp?.close();
            this.pages.clear();
            // locks sengaja dipertahankan: waiter yang antre tetap
            // serial dan cold boot ulang di browser berikutnya.
          }
        });
      });
      const version = await (await this.fetchImpl(
        `http://127.0.0.1:${port}/json/version`)).json()
        .catch(() => ({}));
      this.browser = { child, port, version: version.Browser ?? null };
      return this.browser;
    } catch (error) {
      try { child.kill('SIGTERM'); } catch { /* sudah exit */ }
      throw error;
    }
  }
  // Satu budget deadline per operasi capture/diagnostics: antre
  // lock, startup, cold boot, dan semua langkah CDP berbagi
  // captureTimeoutMs yang sama — bukan timeout penuh per langkah.
  budgetError(place, label) {
    return new McpToolError(
      `capture ${place} timeout ${this.options.captureTimeoutMs}ms `
      + `budget habis saat ${label}`);
  }
  remainingMs(deadline, place, label) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw this.budgetError(place, label);
    return remaining;
  }
  async withDeadline(promise, deadline, place, label) {
    const remaining = this.remainingMs(deadline, place, label);
    let timer;
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(this.budgetError(place, label)), remaining);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  async closeTarget(port, targetId, cdp, deadline = null) {
    try { cdp?.close(); } catch { /* sudah tutup */ }
    if (!targetId) return;
    // Cleanup selalu dimulai, tetapi grace menunggu tidak boleh
    // melewati deadline operasi: sesudah deadline grace = 0 dan
    // fetch close lanjut di background (best-effort), bukan
    // menambah sampai 5 detik di atas budget capture.
    const graceMs = deadline
      ? Math.min(5_000, Math.max(0, deadline - Date.now()))
      : 5_000;
    let closing;
    try {
      closing = Promise.resolve(this.fetchImpl(
        `http://127.0.0.1:${port}/json/close/${targetId}`))
        .catch(() => {});
    } catch {
      closing = Promise.resolve();
    }
    if (graceMs <= 0) return;
    await Promise.race([
      closing,
      new Promise((r) => { setTimeout(r, graceMs); }),
    ]);
  }
  // Buat target CDP dalam deadline. Bila deadline menang race
  // tetapi Chromium tetap membuat tab sesudahnya, target telat
  // itu ditutup begitu promise-nya settle — tidak yatim.
  async createTarget(port, deadline, place, label) {
    this.remainingMs(deadline, place, label);
    let abandoned = false;
    const creating = (async () => {
      const response = await this.fetchImpl(
        `http://127.0.0.1:${port}/json/new?about:blank`,
        { method: 'PUT' });
      return response.json();
    })();
    creating.then((late) => {
      if (abandoned && late?.id) {
        void this.closeTarget(port, late.id, null);
      }
    }, () => { /* kegagalan telat tidak ada target untuk ditutup */ });
    try {
      return await this.withDeadline(creating, deadline, place, label);
    } catch (error) {
      abandoned = true;
      throw error;
    }
  }
  async invalidatePage(place, port, page, deadline = null) {
    const current = this.pages.get(place);
    if (current && current !== page && current.cdp) return;
    await this.closeTarget(port, page?.targetId, page?.cdp, deadline);
    // Hapus entry hanya bila masih entry yang sama (atau placeholder
    // tanpa CDP); tail lock tidak tinggal di sini lagi.
    const after = this.pages.get(place);
    if (after === page || (after && !after.cdp)) {
      this.pages.delete(place);
    }
  }
  async withPlaceLock(place, fn, deadline = null) {
    const previous = this.locks.get(place) ?? Promise.resolve();
    let release;
    const gate = new Promise((r) => { release = r; });
    // Tail milik job ini: selesai hanya sesudah job ini melepas
    // gate, apa pun hasil fn (sukses/gagal). Waiter berikutnya
    // mengantre di tail ini, bukan di entry page.
    const tail = previous.catch(() => {}).then(() => gate);
    this.locks.set(place, tail);
    // Tail yang settle membersihkan dirinya hanya bila masih
    // terdaftar atas namanya sendiri (ownership).
    tail.then(() => {
      if (this.locks.get(place) === tail) this.locks.delete(place);
    });
    let acquired = false;
    try {
      // Waktu antre memakan budget yang sama. Bila budget habis
      // saat antre, fn tidak jalan; finally melepas gate supaya
      // waiter berikutnya tetap serial sesudah job sebelumnya.
      if (deadline) {
        await this.withDeadline(
          previous.catch(() => {}), deadline, place, 'antre lock');
      } else {
        await previous.catch(() => {});
      }
      acquired = true;
      return await fn();
    } finally {
      release();
      // Ownership: hapus hanya bila job ini benar-benar memegang
      // lock dan tail terdaftar masih miliknya. Waiter yang
      // timeout saat antre TIDAK boleh menghapus tail-nya:
      // previous masih berjalan, dan job baru yang datang
      // sesudahnya harus tetap mengantre di tail ini, bukan
      // menyalip holder yang masih aktif. Tail waiter timeout
      // settle sesudah previous selesai lalu membersihkan
      // dirinya lewat handler di atas.
      if (acquired && this.locks.get(place) === tail) {
        this.locks.delete(place);
      }
    }
  }
  async coldBootPage(place, bundleRecord, viewport, base, port, deadline) {
    let created = null;
    let cdp = null;
    try {
      created = await this.createTarget(
        port, deadline, place, 'cold boot buat tab');
      if (!created?.id || !created?.webSocketDebuggerUrl) {
        const error = new McpToolError(
          'Chromium tidak memberi target CDP valid');
        error.retryableCdp = true;
        throw error;
      }
      // Ready websocket + enable mengikuti deadline capture, bukan
      // default CDP 30 detik: di host deploy SwiftShader cold boot
      // bundle besar bisa melewati 30 detik sebelum ready.
      const remainingMs = () => Math.max(1, deadline - Date.now());
      cdp = this.createCdpClient(
        created.webSocketDebuggerUrl, remainingMs());
      await cdp.send('Page.enable', {}, remainingMs());
      await cdp.send('Runtime.enable', {}, remainingMs());
      await cdp.send('Log.enable', {}, remainingMs()).catch(() => {});
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: viewport.width, height: viewport.height,
        deviceScaleFactor: 1, mobile: false,
      }, remainingMs());
      const bundleUrl = `/__roplay_mcp_bundle.json?place=${
        encodeURIComponent(place)}`;
      const url = `${base}/?bundle=${encodeURIComponent(bundleUrl)}`
        + '&capture=1&debug=0';
      const started = Date.now();
      await cdp.send('Page.navigate', { url },
        Math.max(1, deadline - Date.now()));
      let state = null;
      let lastEvaluateError = null;
      while (Date.now() < deadline) {
        const remaining = deadline - Date.now();
        try {
          state = await cdp.evaluate(`(() => ({
            ready: document.body?.dataset.ready ?? null,
            capture: Boolean(window.__ROPLAY_CAPTURE__),
            panel: document.querySelector('#panel')?.textContent ?? '',
          }))()`, Math.min(5_000, Math.max(1, remaining)),
          { fatalTimeout: false });
          lastEvaluateError = null;
        } catch (error) {
          // Navigasi dapat menghancurkan execution context sesaat;
          // polling handshake di-retry sampai deadline yang sama.
          // Socket yang benar-benar mati gagal cepat di evaluate
          // berikutnya karena CdpClient menolak pending/closed.
          lastEvaluateError = error;
          state = null;
          if (cdp.closed) throw error;
        }
        if (state?.ready === '1' && state.capture) break;
        if (state?.ready === 'error') {
          throw new McpToolError(
            `RoPlay gagal load ${place}: ${state.panel.slice(0, 300)}`);
        }
        await new Promise((r) => {
          setTimeout(r, Math.min(500, Math.max(0, deadline - Date.now())));
        });
      }
      if (state?.ready !== '1' || !state.capture) {
        throw new McpToolError(
          `capture ${place} timeout ${this.options.captureTimeoutMs}ms `
          + 'menunggu ready+capture handshake '
          + `(cold boot SwiftShader; panel: ${state?.panel?.slice(0, 200) ?? '-'}`
          + `${lastEvaluateError ? `; evaluate: ${lastEvaluateError.message}` : ''})`);
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new McpToolError(
          `capture ${place} timeout ${this.options.captureTimeoutMs}ms `
          + 'menunggu whenReady handshake');
      }
      try {
        await cdp.evaluate(
          'window.__ROPLAY_CAPTURE__.whenReady()', remaining);
      } catch (error) {
        if (error.retryableCdp) throw error;
        throw new McpToolError(
          `capture ${place} whenReady gagal: ${error.message ?? error}`);
      }
      const page = {
        cdp, targetId: created.id,
        bundleHash: bundleRecord.hash, coldBootMs: Date.now() - started,
        lastUsed: Date.now(),
      };
      // Cache HANYA sesudah ready+capture+whenReady terbukti.
      // Mengganti entry di sini aman: tail lock hidup di this.locks.
      this.pages.set(place, page);
      return page;
    } catch (error) {
      await this.closeTarget(port, created?.id, cdp, deadline);
      const current = this.pages.get(place);
      if (current && !current.cdp) this.pages.delete(place);
      throw error;
    }
  }
  async warmPage(place, bundleRecord, viewport, deadline = null) {
    // Deadline dibuat pemanggil (capture/diagnostics) sebelum antre
    // lock; panggilan langsung warmPage membuat budgetnya sendiri.
    deadline ??= Date.now() + this.options.captureTimeoutMs;
    const base = await this.withDeadline(
      this.ensureStaticServer(), deadline, place, 'startup static');
    const { port } = await this.withDeadline(
      this.ensureBrowser(), deadline, place, 'startup browser');
    this.bundleBytes.set(place, bundleRecord.bytes);
    let page = this.pages.get(place);
    const stale = page?.cdp
      && Date.now() - page.lastUsed > this.options.idleTtlMs;
    if (stale || (page?.cdp && page.bundleHash !== bundleRecord.hash)) {
      await this.invalidatePage(place, port, page, deadline);
      page = this.pages.get(place);
    }
    if (page?.cdp) {
      try {
        await page.cdp.send('Emulation.setDeviceMetricsOverride', {
          width: viewport.width, height: viewport.height,
          deviceScaleFactor: 1, mobile: false,
        }, this.remainingMs(deadline, place, 'resize tab warm'));
        page.coldBootMs = 0;
        page.lastUsed = Date.now();
        return page;
      } catch (error) {
        if (!error.retryableCdp) throw error;
        // Warm tab mati/timeout: bersihkan, lalu cold boot retry
        // dalam sisa budget yang sama.
        await this.invalidatePage(place, port, page, deadline);
        page = this.pages.get(place);
      }
    }
    try {
      return await this.coldBootPage(
        place, bundleRecord, viewport, base, port, deadline);
    } catch (error) {
      if (!error.retryableCdp) {
        if (this.bundleBytes.get(place) === bundleRecord.bytes) {
          this.bundleBytes.delete(place);
        }
        throw error;
      }
      // Satu retry CDP dari tab bersih. Timeout/load error tidak
      // di-retry supaya captureTimeoutMs tetap batas yang jujur.
      // Timeout CDP cold boot memakai sisa budget sebagai
      // timeout-nya, jadi timeout itu sendiri berarti budget
      // habis — jangan bergantung pada Date.now() >= deadline:
      // timer bisa settle ~1ms sebelum deadline (granularitas
      // clock) dan retry tab bersih lalu sukses melewati budget
      // (flaky CI whenReady hang -> target-2).
      if (error.cdpTimeout || Date.now() >= deadline) {
        if (this.bundleBytes.get(place) === bundleRecord.bytes) {
          this.bundleBytes.delete(place);
        }
        throw error;
      }
      try {
        return await this.coldBootPage(
          place, bundleRecord, viewport, base, port, deadline);
      } catch (retryError) {
        if (this.bundleBytes.get(place) === bundleRecord.bytes) {
          this.bundleBytes.delete(place);
        }
        throw retryError;
      }
    }
  }
  async capture(place, bundleRecord, shot, deadline = null) {
    // Budget dimulai sebelum antre lock: antre + cold boot +
    // setCamera/wait/rAF/overlap/errors/screenshot berbagi satu
    // deadline captureTimeoutMs, bukan timeout penuh per langkah.
    // Pemanggil boleh meneruskan deadline yang sudah mencakup
    // loadPlace bundle-server (issue #69) supaya download bundle
    // tidak berada di luar budget capture.
    deadline ??= Date.now() + this.options.captureTimeoutMs;
    return this.withPlaceLock(place, async () => {
      const viewport = {
        width: shot.width, height: shot.height,
      };
      const page = await this.warmPage(
        place, bundleRecord, viewport, deadline);
      try {
      const started = Date.now();
      const camera = await page.cdp.evaluate(`window.__ROPLAY_CAPTURE__
        .setCamera(${JSON.stringify({
          position: shot.camera, lookAt: shot.lookAt, fov: shot.fov,
          ...shotLayers(shot), targetPath: shot.target?.id, shadows: shot.shadows,
        })})`, this.remainingMs(deadline, place, 'setCamera'));
      if (shot.waitMs) {
        await this.withDeadline(
          new Promise((r) => { setTimeout(r, shot.waitMs); }),
          deadline, place, 'waitMs');
      }
      // Dua frame rAF supaya HUD projection + label layout final
      // sebelum piksel diambil (atomik di dalam lock place).
      await page.cdp.evaluate(
        'new Promise(r => requestAnimationFrame('
        + '() => requestAnimationFrame(r)))',
        this.remainingMs(deadline, place, 'rAF'));
      const fpsStats = shot.fps === undefined ? undefined : await page.cdp.evaluate(
        `window.__ROPLAY_CAPTURE__.measureFps(${JSON.stringify(shot.fps === true ? {} : shot.fps)})`,
        this.remainingMs(deadline, place, 'measureFps'));
      const overlap = await page.cdp.evaluate(
        'window.__ROPLAY_CAPTURE__.getOverlapReport()',
        this.remainingMs(deadline, place, 'getOverlapReport'));
      const errors = await page.cdp.evaluate(
        'window.__ROPLAY_CAPTURE__.getErrors()',
        this.remainingMs(deadline, place, 'getErrors'));
      const shotResult = await page.cdp.send('Page.captureScreenshot', {
        format: 'webp', quality: shot.quality,
        captureBeyondViewport: false, fromSurface: true,
      }, this.remainingMs(deadline, place, 'screenshot'));
      if (!shotResult.data) {
        const error = new McpToolError('CDP screenshot tanpa data');
        error.retryableCdp = true;
        throw error;
      }
      const bytes = Buffer.from(shotResult.data, 'base64');
      page.lastUsed = Date.now();
      return {
        bytes, camera, overlap, errors,
        ...(fpsStats === undefined ? {} : { fpsStats }),
        coldBootMs: page.coldBootMs ?? 0,
        captureMs: Date.now() - started,
      };
      } catch (error) {
        if (error.retryableCdp && this.browser) {
          await this.invalidatePage(place, this.browser.port, page, deadline);
        }
        throw error;
      }
    }, deadline);
  }
  async runtimeDiagnostics(place, bundleRecord, deadline = null) {
    deadline ??= Date.now() + this.options.captureTimeoutMs;
    return this.withPlaceLock(place, async () => {
      const page = await this.warmPage(
        place, bundleRecord, CAPTURE_DEFAULT, deadline);
      try {
      // Tiga evaluate paralel berbagi sisa budget yang sama.
      const timeoutMs = this.remainingMs(deadline, place, 'diagnostics');
      const [errors, overlap, state] = await Promise.all([
        page.cdp.evaluate(
          'window.__ROPLAY_CAPTURE__.getErrors()', timeoutMs),
        page.cdp.evaluate(
          'window.__ROPLAY_CAPTURE__.getOverlapReport()', timeoutMs),
        page.cdp.evaluate(
          'window.__ROPLAY_CAPTURE__.getState()', timeoutMs),
      ]);
      page.lastUsed = Date.now();
      return {
        errors, overlap, state, coldBootMs: page.coldBootMs ?? 0,
      };
      } catch (error) {
        if (error.retryableCdp && this.browser) {
          await this.invalidatePage(place, this.browser.port, page, deadline);
        }
        throw error;
      }
    }, deadline);
  }
  async contactSheet(images, labels) {
    const deadline = Date.now() + this.options.captureTimeoutMs;
    const { port } = await this.withDeadline(
      this.ensureBrowser(), deadline, 'contact-sheet', 'startup browser');
    const created = await this.createTarget(
      port, deadline, 'contact-sheet', 'buat tab');
    const cdp = this.createCdpClient(
      created.webSocketDebuggerUrl,
      this.remainingMs(deadline, 'contact-sheet', 'websocket'));
    try {
      await cdp.send('Page.enable', {},
        this.remainingMs(deadline, 'contact-sheet', 'Page.enable'));
      const dataUrls = images.map(
        (b) => `data:image/webp;base64,${b.toString('base64')}`);
      const result = await cdp.evaluate(`(async () => {
        const urls = ${JSON.stringify(dataUrls)};
        const labels = ${JSON.stringify(labels)};
        const cols = 3, cellW = 400, cellH = 225, labelH = 22;
        const rows = Math.ceil(urls.length / cols);
        const canvas = document.createElement('canvas');
        canvas.width = cols * cellW;
        canvas.height = rows * (cellH + labelH);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#111827';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        for (let i = 0; i < urls.length; i++) {
          const img = new Image();
          await new Promise((res, rej) => {
            img.onload = res; img.onerror = rej; img.src = urls[i];
          });
          const x = (i % cols) * cellW;
          const y = Math.floor(i / cols) * (cellH + labelH);
          ctx.drawImage(img, x, y, cellW, cellH);
          ctx.fillStyle = '#f9fafb';
          ctx.font = '14px sans-serif';
          ctx.fillText(labels[i] ?? String(i + 1), x + 8, y + cellH + 16);
        }
        return canvas.toDataURL('image/webp', 0.8).split(',')[1];
      })()`, this.remainingMs(deadline, 'contact-sheet', 'render'));
      return Buffer.from(result, 'base64');
    } finally {
      await this.closeTarget(port, created.id, cdp, deadline);
    }
  }
  warmPlaces() {
    return [...this.pages.entries()]
      .filter(([, p]) => p.cdp)
      .map(([place, p]) => ({
        place, bundleHash: p.bundleHash,
        idleMs: Date.now() - p.lastUsed,
      }));
  }
  async close() {
    for (const page of this.pages.values()) page.cdp?.close();
    this.pages.clear();
    if (this.browser) {
      this.browser.child.kill('SIGTERM');
      this.browser = null;
    }
    this.browserPromise = null;
    if (this.staticServer) {
      await new Promise((r) => this.staticServer.close(r));
      this.staticServer = null;
      this.staticBase = null;
    }
    this.staticPromise = null;
  }
}

// ----------------------------------------------------------------
// Service + tool definitions
// ----------------------------------------------------------------
const vec3Schema = {
  type: 'array', items: { type: 'number' },
  minItems: 3, maxItems: 3,
};
const labelModes = ['on', 'off', 'target'];
const fogModes = ['on', 'off', 'scale'];
const layerSchema = {
  mode: { type: 'string', enum: ['clean-geometry', 'clean-labels', 'gameplay-hud'] },
  hud: { type: 'boolean' }, prompts: { type: 'boolean' }, avatar: { type: 'boolean' },
  billboards: {
    anyOf: [{ type: 'boolean' }, { type: 'string', enum: labelModes }],
    description: 'BillboardGui + SurfaceGui; target perlu targetPath per shot.',
  },
  fog: {
    type: 'string', enum: fogModes,
    description: 'Fog capture per shot: on=bundle, off=tanpa fog, scale=diskala jarak kamera (aerial).',
  },
  aerial: {
    type: 'boolean',
    description: 'Preset aerial: hud/prompts/avatar off, billboards on, fog scale, labelOverlay on; override eksplisit menang.',
  },
  labelOverlay: {
    type: 'boolean',
    description: 'Chip nama sign dunia (bypass MaxDistance/backface/occlusion) untuk labeled aerial.',
  },
};
function shotLayers({ mode, hud, prompts, avatar, billboards, fog, aerial, labelOverlay }) {
  return { mode, hud, prompts, avatar, billboards, fog, aerial, labelOverlay };
}
function validateLayers(options) {
  for (const key of ['hud', 'prompts', 'avatar', 'aerial', 'labelOverlay']) {
    if (options[key] !== undefined && typeof options[key] !== 'boolean') {
      throw new McpToolError(`${key} harus boolean`);
    }
  }
  if (options.mode !== undefined && !layerSchema.mode.enum.includes(options.mode)) {
    throw new McpToolError('mode tidak valid');
  }
  const b = options.billboards;
  if (b !== undefined && typeof b !== 'boolean' && !labelModes.includes(b)) {
    throw new McpToolError('billboards harus boolean/on/off/target');
  }
  if (options.fog !== undefined && !fogModes.includes(options.fog)) {
    throw new McpToolError('fog harus on/off/scale');
  }
}
const fpsFields = {
  warmupFrames: { type: 'integer', minimum: 0, maximum: 300 },
  sampleFrames: { type: 'integer', minimum: 1, maximum: 600 },
};
function validateShotFps(fps) {
  if (fps === undefined || fps === true) return;
  if (!isRecord(fps)) throw new McpToolError('fps harus true atau objek opsi');
  for (const [key, value] of Object.entries(fps)) {
    if (!Object.hasOwn(fpsFields, key)) throw new McpToolError(`fps.${key} tidak dikenal`);
    const { minimum, maximum } = fpsFields[key];
    if (!Number.isInteger(value) || value < minimum || value > maximum) {
      throw new McpToolError(`fps.${key} harus integer ${minimum}..${maximum}`);
    }
  }
}
const shotSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    name: { type: 'string', maxLength: 80 },
    camera: vec3Schema, lookAt: vec3Schema,
    targetPath: { type: 'string', maxLength: 512 },
    azimuthDeg: { type: 'number', minimum: -360, maximum: 360 },
    elevationDeg: { type: 'number', minimum: -80, maximum: 85 },
    margin: { type: 'number', minimum: 1, maximum: 4 },
    fov: { type: 'number', minimum: 10, maximum: 120 },
    ...layerSchema,
    shadows: { type: 'boolean' },
    waitMs: { type: 'integer', minimum: 0, maximum: 5000 },
    fps: { anyOf: [
      { type: 'boolean', const: true },
      { type: 'object', additionalProperties: false, properties: fpsFields },
    ] },
  },
};
export const TOOL_DEFINITIONS = [
  {
    name: 'health',
    title: 'RoPlay MCP health',
    description: 'Status server, sumber bundle, warm tab, dan batas '
      + 'Phase 1 read-only. Tidak mengubah apa pun.',
    inputSchema: { type: 'object', additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'ping_image',
    title: 'Spike 0 image ping',
    description: 'Mengembalikan gambar PNG 128x128 berisi kode acak '
      + 'dan warna latar. Baca kode + warna dari gambar (jawaban '
      + 'tidak ada di teks) untuk membuktikan image content MCP '
      + 'sampai ke model.',
    inputSchema: { type: 'object', additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'list_places',
    title: 'List RoPlay places',
    description: 'Place/bundle yang dikonfigurasi operator + hash, '
      + 'jumlah instance, preset kamera/POI, status warm/cold. '
      + 'bundleId di sini adalah pin untuk expectedBundleId '
      + 'capture/batch; discoveryError non-null berarti daftar '
      + 'remote belum terkonfirmasi (jangan anggap lengkap).',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { includePresets: { type: 'boolean' } },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'get_context',
    title: 'Get RoPlay project context',
    description: 'Brief proyek + ringkasan place terpilih: aturan '
      + 'kerja, gate, batas read-only Phase 1, metadata bundle, '
      + 'preset kamera. Panggil pertama dalam loop on-demand.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        place: { type: 'string', maxLength: 64 }, ...identitySchema,
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'scene_tree',
    title: 'Inspect scene tree',
    description: 'Instance bundle terfilter path/kelas/query, '
      + 'maks 100 baris, properti kunci + bounds opsional. '
      + 'Source script tidak dikembalikan.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      required: ['place'],
      properties: {
        place: { type: 'string', maxLength: 64 },
        path: { type: 'string', maxLength: 512 },
        className: { type: 'string', maxLength: 80 },
        query: { type: 'string', maxLength: 120 },
        depth: { type: 'integer', minimum: 0, maximum: 12 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        offset: { type: 'integer', minimum: 0, maximum: 100000 },
        includeBounds: { type: 'boolean' },
        includeProperties: { type: 'boolean' },
        ...identitySchema,
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'diagnostics',
    title: 'RoPlay diagnostics',
    description: 'Validasi bundle, warning exporter, aset '
      + 'placeholder, inventaris script; runtime=true menambah '
      + 'error Luau/console, overlap BillboardGui screen-space, '
      + 'dan status kontrol karakter dari warm tab.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      required: ['place'],
      properties: {
        place: { type: 'string', maxLength: 64 },
        runtime: { type: 'boolean' },
        ...identitySchema,
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'capture',
    title: 'Capture one RoPlay screenshot',
    description: 'Screenshot WebP q80 800x450 (hiRes=1280x720) '
      + 'dari warm tab. expectedBundleId memaku identitas dari '
      + 'list_places/get_context (mismatch = gagal, tanpa gambar '
      + 'pengganti); alias ambigu timeout/gagal discovery juga '
      + 'gagal kecuali allowAliasSubstitution=true. Kamera '
      + 'eksplisit atau targetPath '
      + 'auto-framing azimuth/elevation/margin. Metadata kamera '
      + '+ overlap + error ikut sebagai teks terstruktur.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      required: ['place'],
      properties: {
        place: { type: 'string', maxLength: 64 },
        hiRes: { type: 'boolean' },
        ...identitySchema,
        ...shotSchema.properties,
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'capture_batch',
    title: 'Capture contact sheet batch',
    description: 'Maks 9 shot per halaman menjadi SATU contact '
      + 'sheet WebP 3x3 + indeks JSON (tidak pernah 33 gambar). '
      + 'expectedBundleId/allowAliasSubstitution sama seperti '
      + 'capture: identitas mismatch/ambigu = gagal tanpa sheet '
      + 'pengganti. '
      + 'page untuk halaman berikutnya dari daftar yang sama.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      required: ['place', 'shots'],
      properties: {
        place: { type: 'string', maxLength: 64 },
        ...identitySchema,
        ...layerSchema,
        shots: {
          type: 'array', minItems: 1, maxItems: 36, items: shotSchema,
        },
        page: { type: 'integer', minimum: 0, maximum: 3 },
        hiRes: { type: 'boolean' },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
];

export class RoPlayMcpService {
  constructor(options = {}) {
    this.options = {
      bundleDir: options.bundleDir ? resolve(options.bundleDir) : null,
      bundleFile: options.bundleFile ? resolve(options.bundleFile) : null,
      sourceDir: options.sourceDir ? resolve(options.sourceDir) : null,
      serverUrl: options.serverUrl?.replace(/\/$/, '') ?? null,
      serverToken: options.serverToken ?? null,
      staticDir: resolve(options.staticDir ?? 'dist'),
      outputDir: resolve(options.outputDir ?? '.roplay-mcp/captures'),
      chromiumPath: options.chromiumPath ?? null,
      idleTtlMs: options.idleTtlMs ?? 15 * 60_000,
      captureTimeoutMs: options.captureTimeoutMs ?? 120_000,
      cdpTimeoutMs: options.cdpTimeoutMs ?? 30_000,
      fetchImpl: options.fetchImpl,
      cdpClientFactory: options.cdpClientFactory,
      buildSha: options.buildSha ?? null,
      pingCode: options.pingCode ?? null,
      pingColorIndex: options.pingColorIndex ?? null,
      logger: options.logger ?? (() => {}),
    };
    this.pool = new CapturePool(this.options);
    this.bundleCache = new Map();
    this.challenges = new Map();
  }
  log(message) {
    this.options.logger(redactLogText(message, [
      this.options.serverToken,
    ]));
  }
  async configuredPlaces(deadline = null, options = {}) {
    const places = new Map();
    // Discovery terpisah dari validasi (Dot PR74 P2): parse
    // --bundle-file eksplisit saat enumerasi untuk tahu nama
    // place (meta.gameName) + snapshot bytes-nya (loop5);
    // file rusak/hilang TIDAK boleh throw di sini dan
    // menutupi bundle server sehat (bundle-dir dienumerasi
    // namanya; hanya entri terpilih place yang diminta yang
    // di-parse+snapshot di bawah). File rusak dicatat
    // localInvalid dengan nama file sebagai place, discovery
    // remote tetap jalan, dan loadPlace mencoba lokal dulu
    // lalu fallback remote
    // dalam deadline yang sama. Tanpa server, error lokal
    // asli tetap diteruskan loadPlace.
    let bundleFileAlias = null;
    let bundleFileEntry = null;
    if (this.options.bundleFile) {
      bundleFileAlias = basename(
        this.options.bundleFile, extname(this.options.bundleFile));
      try {
        const record = await this.loadBundleFile(
          bundleFileAlias, this.options.bundleFile);
        bundleFileEntry = {
          place: record.place, source: 'bundle-file',
          bundleId: record.bundleId,
        };
        // Same bytes discovery -> load (loop5): parse ini
        // bukan hanya untuk nama/bundleId; record-nya adalah
        // snapshot yang dilayani loadPlace operasi ini.
        attachLocalSnapshot(bundleFileEntry, record);
      } catch {
        if (PLACE_RE.test(bundleFileAlias)) {
          bundleFileEntry = {
            place: bundleFileAlias,
            source: 'bundle-file',
            localInvalid: true,
          };
        }
      }
      if (bundleFileEntry) {
        // Dua identitas bundle-file: place kanonik meta.gameName
        // dan alias basename file. Alias hanya resolusi
        // eksplisit bila tidak ada entri berbeda yang memiliki
        // nama itu persis (Dot PR74 loop2 P2: entri "City"
        // berbeda tidak boleh tertelan alias file "City.json"
        // yang gameName-nya "Harbor").
        bundleFileEntry.fileAlias = bundleFileAlias;
        bundleFileEntry.aliases = bundleFileAlias !== bundleFileEntry.place
          && PLACE_RE.test(bundleFileAlias) ? [bundleFileAlias] : [];
        places.set(bundleFileEntry.place, bundleFileEntry);
      }
    }
    if (this.options.bundleDir && existsSync(this.options.bundleDir)) {
      // Enumerasi dir gagal (race hapus/izin) tidak menutupi
      // discovery remote; validasi per place di loadPlace.
      const names = await readdir(this.options.bundleDir)
        .catch(() => []);
      for (const name of names.sort()) {
        if (extname(name).toLowerCase() === '.json') {
          const place = basename(name, extname(name));
          if (!PLACE_RE.test(place)) continue;
          const existing = places.get(place);
          if (existing) {
            // --bundle-file eksplisit menang atas bundle-dir
            // untuk place sama; dir hanya fallback bila file
            // eksplisit rusak saat load.
            if (existing.source === 'bundle-file') {
              existing.dirFallbackPlace = place;
            }
            continue;
          }
          // Nama sama dengan alias basename file eksplisit
          // tetapi beda dari place kanoniknya adalah entri
          // BERBEDA, bukan fallback/duplikat: pertahankan
          // sebagai place bundle-dir sendiri (Dot PR74 loop2).
          // Fallback dir hanya untuk nama kanonik yang sama
          // (cabang existing di atas).
          places.set(place, { place, source: 'bundle-dir' });
        }
      }
    }
    if (this.options.sourceDir && existsSync(this.options.sourceDir)) {
      const names = await readdir(this.options.sourceDir)
        .catch(() => []);
      for (const name of names.sort()) {
        if (['.rbxl', '.rbxlx'].includes(extname(name).toLowerCase())) {
          const place = basename(name, extname(name));
          if (PLACE_RE.test(place) && !places.has(place)) {
            places.set(place, { place, source: 'source-only' });
          }
        }
      }
    }
    // Snapshot bundle lokal yang dipilih untuk place yang
    // diminta (Dot PR74 loop5 P2): bundle-file valid sudah
    // ter-snapshot di atas (termasuk jalur alias); entri
    // bundle-dir bernama persis dan fallback bundle-dir dari
    // bundle-file rusak baru dienumerasi namanya, jadi parse
    // + snapshot SEKARANG di discovery — load/render tidak
    // membaca ulang file yang bisa sudah berganti dunia/
    // revisi di antara tahap. Parse ini menggantikan parse
    // loadPlace (total baca tetap sekali), bukan tambahan.
    // Isi yang place kanoniknya bukan entri terpilih (mis.
    // Harbor.json berisi Downtown) bukan snapshot usable:
    // ditandai localInvalid supaya discovery remote jalan,
    // dan loadPlace menolak identitas itu eksplisit (lihat
    // revalidasi di loadPlace), bukan merendernya diam-diam.
    const wantedExact = options.wantedPlace
      ? places.get(options.wantedPlace) : null;
    if (wantedExact && !wantedExact[LOCAL_SNAPSHOT]) {
      const snapshotPlace = wantedExact.source === 'bundle-dir'
        ? wantedExact.place
        : wantedExact.source === 'bundle-file'
          && wantedExact.localInvalid
          ? wantedExact.dirFallbackPlace : null;
      if (snapshotPlace) {
        try {
          const record = await this.loadBundleDirPlace(snapshotPlace);
          if (record.place === wantedExact.place) {
            wantedExact.bundleId = record.bundleId;
            attachLocalSnapshot(wantedExact, record);
          } else {
            wantedExact.localInvalid = true;
          }
        } catch {
          // Bundle-dir terpilih terbukti rusak: bukan usable
          // lokal, discovery remote wajib jalan (fallback
          // server diketahui tanpa health kedua). Fallback
          // dir yang rusak mempertahankan perilaku lama:
          // loadPlace mencoba file+dir lalu remote dalam
          // deadline yang sama.
          if (wantedExact.source === 'bundle-dir') {
            wantedExact.localInvalid = true;
          }
        }
      }
    }
    const wantedLocal = wantedExact;
    // Bundle lokal yang sudah terbukti rusak/misnamed saat
    // discovery bukan usable lokal: discovery remote wajib
    // jalan supaya fallback server diketahui tanpa health
    // kedua. Fallback bundle-dir (belum divalidasi) tetap
    // dianggap usable.
    const wantedUsableLocal = wantedLocal
      && wantedLocal.source !== 'source-only'
      && (!wantedLocal.localInvalid || wantedLocal.dirFallbackPlace);
    // Alias basename usable tanpa entri lokal bernama persis:
    // discovery remote di sini hanya cek apakah ada entri
    // berbeda bernama persis alias itu (nama persis menang
    // atas alias). Untuk jalur render (capture/batch/
    // diagnostics runtime) cek itu dibatasi sub-deadline
    // ALIAS_DISCOVERY_BUDGET_FRACTION dari sisa budget total,
    // sisanya direservasi render — health lambat/hang tidak
    // lagi menghabiskan deadline capture sampai render
    // kelaparan, dan total tidak diperpanjang (Dot PR74
    // loop3 P2). Loop4 P2: health yang melewati sub-deadline
    // (atau gagal/malformed) membuat identitas AMBIGU — place
    // yang sama tidak boleh merender dunia alias lokal hanya
    // karena latensi, sementara health cepat merender entri
    // remote persis. Tanpa pin expectedBundleId yang cocok
    // dengan alias lokal atau opt-in allowAliasSubstitution,
    // operasi gagal eksplisit ambigu/timeout tanpa gambar
    // pengganti. Pin yang cocok dengan bundleId alias lokal
    // adalah identitas eksplisit caller: discovery dilewati
    // dan loadPlace tetap memverifikasi pin pada bundle yang
    // benar-benar dibaca. Jalur non-render tetap deadline
    // penuh sebelum menyatakan ambigu.
    const wantedAlias = !wantedLocal && options.wantedPlace
      ? [...places.values()].find(
        (p) => p.aliases?.includes(options.wantedPlace))
      : null;
    const wantedAliasUsable = wantedAlias
      && wantedAlias.source !== 'source-only'
      && (!wantedAlias.localInvalid || wantedAlias.dirFallbackPlace);
    const aliasPinnedLocal = Boolean(wantedAliasUsable
      && options.expectedBundleId
      && wantedAlias.bundleId === options.expectedBundleId);
    let discoveryDeadline = deadline;
    if (options.reserveRender && wantedAliasUsable && !aliasPinnedLocal) {
      const now = Date.now();
      const totalDeadline = deadline
        ?? now + this.options.captureTimeoutMs;
      const remainingMs = totalDeadline - now;
      discoveryDeadline = remainingMs <= 0
        ? totalDeadline
        : now + Math.max(1, Math.floor(
          remainingMs * ALIAS_DISCOVERY_BUDGET_FRACTION));
    }
    let discoveryError = null;
    if (this.options.serverUrl && !options.localOnly
      && !wantedUsableLocal && !aliasPinnedLocal) {
      // Place yang diminta sudah tersedia sebagai bundle
      // lokal bernama persis (atau alias ter-pin bundleId-nya):
      // discovery remote dilewati seluruhnya supaya health
      // remote yang hang tidak menghabiskan deadline capture
      // place lokal (Sol review loop2 P2). Bundle lokal
      // eksplisit menang atas discovery server untuk nama
      // yang sama; source-only tetap butuh server. Health
      // hang tidak boleh me-wedge MCP: timeout bounded
      // deadline pemanggil / captureTimeoutMs (issue #69).
      let health = null;
      let healthError = null;
      try {
        health = await this.serverFetchJson(
          '/api/health', false, discoveryDeadline);
      } catch (error) {
        healthError = error;
      }
      const healthValid = Array.isArray(health?.places)
        && health.places.every((place) => typeof place === 'string');
      if (!healthValid) {
        discoveryError = healthError
          ? (healthError.message ?? String(healthError))
          : 'bundle server /api/health respons tidak valid '
            + '(places bukan array string)';
        if (wantedAliasUsable
          && options.allowAliasSubstitution !== true) {
          const error = new McpToolError(
            `place '${options.wantedPlace}' ambigu: discovery `
            + `bundle server ${healthError?.serverTimeout
              ? 'timeout' : 'gagal'} (${discoveryError}); entri `
            + `remote bernama persis '${options.wantedPlace}' `
            + `tidak dapat dipastikan, jadi alias lokal `
            + `'${wantedAlias.place}' tidak dilayani sebagai `
            + 'pengganti dunia lain. Pin expectedBundleId dari '
            + 'list_places/get_context yang sama, atau opt-in '
            + 'allowAliasSubstitution=true untuk menerima alias '
            + 'lokal itu secara eksplisit.');
          error.ambiguousPlace = true;
          if (healthError?.serverTimeout) error.serverTimeout = true;
          throw error;
        }
        // Timeout diteruskan jujur bila place yang diminta
        // memang butuh server (remote/source-only; timeout
        // tidak boleh tersamarkan menjadi error konfigurasi,
        // Sol loop3 P3). Alias usable hanya sampai sini bila
        // caller opt-in substitusi: degradasi ke alias lokal
        // dengan discoveryError tercatat, reserve render utuh.
        if (healthError?.serverTimeout && !wantedAliasUsable) {
          throw healthError;
        }
      }
      const remotePlaces = healthValid ? health.places : [];
      // Discovery sudah dicoba: tandai semua entri lokal sudah
      // dicek, supaya fallback lokal rusak tidak mengulang
      // health yang hasilnya sudah diketahui (Sol loop8/9 P2).
      for (const entry of places.values()) entry.remoteChecked = true;
      for (const place of remotePlaces) {
        if (!PLACE_RE.test(place)) continue;
        // Bundle lokal usable menang atas discovery remote
        // untuk nama sama di SEMUA tool: get_context{} dan
        // capture{place} tidak boleh membaca revisi berbeda
        // (Sol loop5 P2). Remote hanya menggantikan
        // source-only / mengisi place yang belum ada lokal.
        // Hanya nama kanonik persis yang berarti place sama.
        // Remote bernama sama dengan alias basename file
        // eksplisit adalah entri berbeda dan dipertahankan
        // sebagai place bundle-server sendiri, bukan tertelan
        // sebagai fallback alias (Dot PR74 loop2 P2).
        const existing = places.get(place);
        if (existing && existing.source !== 'source-only') {
          // Ingat ketersediaan remote untuk fallback lokal
          // rusak tanpa health kedua (Sol loop7 P2).
          existing.remoteAvailable = true;
          existing.remotePlace = place;
          continue;
        }
        places.set(place, { place, source: 'bundle-server' });
      }
    }
    const result = [...places.values()];
    // Daftar tanpa discovery terkonfirmasi tidak boleh tampak
    // lengkap: list_places/health meneruskan ini apa adanya.
    result.discoveryError = discoveryError;
    return result;
  }
  serverTimeoutError(path) {
    const error = new McpToolError(
      `bundle server ${path.split('?')[0]} timeout `
      + `(budget ${this.options.captureTimeoutMs}ms habis)`);
    error.serverTimeout = true;
    return error;
  }
  /**
   * Fetch bundle server dengan deadline keras (issue #69):
   * AbortSignal membatalkan koneksi nyata, dan race timeout
   * memastikan promise settle walau implementasi fetch
   * mengabaikan signal (server menerima koneksi lalu diam /
   * slow-loris tidak lagi me-wedge MCP stdio serial).
   * Deadline default = captureTimeoutMs dari sekarang;
   * pemanggil capture meneruskan deadline budget-nya supaya
   * health + download bundle berbagi budget yang sama.
   */
  async serverRequest(path, auth, deadline) {
    const limit = deadline ?? Date.now() + this.options.captureTimeoutMs;
    const remaining = limit - Date.now();
    if (remaining <= 0) throw this.serverTimeoutError(path);
    const headers = {};
    if (auth && this.options.serverToken) {
      headers.authorization = `Bearer ${this.options.serverToken}`;
    }
    const controller = new AbortController();
    let timer;
    try {
      const response = await Promise.race([
        fetch(`${this.options.serverUrl}${path}`, {
          headers, signal: controller.signal,
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(this.serverTimeoutError(path));
          }, remaining);
        }),
      ]);
      if (!response.ok) {
        controller.abort();
        try { response.body?.cancel?.()?.catch?.(() => {}); } catch { /* abaikan */ }
        throw new McpToolError(
          `bundle server ${path.split('?')[0]} -> HTTP ${response.status}`);
      }
      return { response, controller, deadline: limit };
    } catch (error) {
      if (error instanceof McpToolError) throw error;
      if (controller.signal.aborted) throw this.serverTimeoutError(path);
      throw new McpToolError(
        `bundle server ${path.split('?')[0]} gagal: ${error?.message ?? error}`);
    } finally {
      clearTimeout(timer);
    }
  }
  /**
   * Baca body respons streaming dengan cap + deadline yang
   * sama (issue #69): content-length di atas cap ditolak
   * sebelum dibaca, chunk yang melewati cap memutus stream,
   * dan slow-loris diputus deadline — body raksasa tidak
   * lagi dibuffer penuh sebelum cek 64MiB parseBundle.
   */
  async readServerBody(path, response, controller, deadline, cap) {
    const capError = () => new McpToolError(
      `bundle server ${path.split('?')[0]} melebihi `
      + `${Math.round(cap / (1024 * 1024))}MiB`);
    const declared = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > cap) {
      controller.abort();
      try { response.body?.cancel?.()?.catch?.(() => {}); } catch { /* abaikan */ }
      throw capError();
    }
    const reader = response.body?.getReader?.();
    if (!reader) {
      // Fallback tanpa stream (stub lama): tetap race deadline
      // + abort, cap dicek pada hasil.
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        controller.abort();
        throw this.serverTimeoutError(path);
      }
      let timer;
      try {
        const bytes = Buffer.from(await Promise.race([
          response.arrayBuffer(),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              controller.abort();
              reject(this.serverTimeoutError(path));
            }, remaining);
          }),
        ]));
        if (bytes.length > cap) throw capError();
        return bytes;
      } catch (error) {
        if (error instanceof McpToolError) throw error;
        if (controller.signal.aborted) throw this.serverTimeoutError(path);
        throw error;
      } finally {
        clearTimeout(timer);
      }
    }
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          controller.abort();
          try { reader.cancel()?.catch?.(() => {}); } catch { /* abaikan */ }
          throw this.serverTimeoutError(path);
        }
        let timer;
        let result;
        let timedOut = false;
        try {
          result = await Promise.race([
            reader.read(),
            new Promise((_, reject) => {
              timer = setTimeout(() => {
                timedOut = true;
                controller.abort();
                // Reject DULU baru cancel: cancel membuat
                // read() pending resolve {done:true} dan bisa
                // memenangkan race, mengembalikan body kosong
                // seolah sukses (bukan timeout).
                reject(this.serverTimeoutError(path));
                try { reader.cancel()?.catch?.(() => {}); } catch { /* abaikan */ }
              }, remaining);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
        if (timedOut) throw this.serverTimeoutError(path);
        if (result.done) break;
        total += result.value.byteLength;
        if (total > cap) {
          controller.abort();
          try { reader.cancel()?.catch?.(() => {}); } catch { /* abaikan */ }
          throw capError();
        }
        chunks.push(Buffer.from(result.value));
      }
    } catch (error) {
      if (error instanceof McpToolError) throw error;
      if (controller.signal.aborted) throw this.serverTimeoutError(path);
      throw new McpToolError(
        `bundle server ${path.split('?')[0]} gagal baca body: `
        + `${error?.message ?? error}`);
    } finally {
      try { reader.releaseLock(); } catch { /* read pending sesudah cancel */ }
    }
    return Buffer.concat(chunks, total);
  }
  async serverFetchJson(path, auth = true, deadline = null) {
    const { response, controller, deadline: limit } =
      await this.serverRequest(path, auth, deadline);
    const bytes = await this.readServerBody(
      path, response, controller, limit, 1024 * 1024);
    return JSON.parse(bytes.toString('utf8'));
  }
  async serverFetchBytes(path, auth = true, deadline = null,
    cap = MAX_BUNDLE_BYTES) {
    const { response, controller, deadline: limit } =
      await this.serverRequest(path, auth, deadline);
    const bytes = await this.readServerBody(
      path, response, controller, limit, cap);
    return { bytes, headers: response.headers };
  }
  async loadBundleFile(place, file) {
    const info = await stat(file);
    if (!info.isFile() || info.size > MAX_BUNDLE_BYTES) {
      throw new McpToolError(`bundle ${place} tidak valid/terlalu besar`);
    }
    const bytes = await readFile(file);
    return this.parseBundle(place, bytes, 'bundle-file');
  }
  parseBundle(place, bytes, source, headers = {}) {
    if (bytes.length > MAX_BUNDLE_BYTES) {
      throw new McpToolError(`bundle ${place} melebihi 64MiB`);
    }
    let bundle;
    try { bundle = JSON.parse(bytes.toString('utf8')); } catch {
      throw new McpToolError(`bundle ${place} bukan JSON valid`);
    }
    if (bundle?.schemaVersion !== 1 || !Array.isArray(bundle.instances)) {
      throw new McpToolError(`bundle ${place} bukan playtest-bundle v1`);
    }
    const hash = sha256(bytes);
    const record = {
      place: bundle.meta?.gameName && source === 'bundle-file'
        ? bundle.meta.gameName : place,
      requestedPlace: place, bundle, bytes, hash, source,
      bundleId: headers.bundleId ?? hash,
      sourceSha256: headers.sourceSha256 ?? null,
    };
    this.bundleCache.set(place, record);
    this.bundleCache.set(record.place, record);
    return record;
  }
  async loadServerPlace(place, deadline = null) {
    const { bytes, headers } = await this.serverFetchBytes(
      `/api/bundles/latest?place=${encodeURIComponent(place)}`,
      true, deadline);
    return this.parseBundle(place, bytes, 'bundle-server', {
      bundleId: headers.get('x-bundle-id'),
      sourceSha256: headers.get('x-source-sha256'),
    });
  }
  async loadBundleDirPlace(place) {
    const root = await realpath(this.options.bundleDir);
    const file = await realpath(join(root, `${place}.json`));
    if (!file.startsWith(root + sep)) {
      throw new McpToolError('bundle keluar sandbox bundleDir');
    }
    return this.loadBundleFile(place, file);
  }
  /** Validasi+load lokal: file eksplisit, lalu fallback dir. */
  async loadLocalPlace(found, place) {
    // Same bytes discovery -> load (Dot PR74 loop5 P2):
    // snapshot terpilih discovery dilayani apa adanya tanpa
    // membaca ulang file — perubahan file sesudah discovery
    // (dunia/revisi lain, rusak, hilang) tidak mengubah
    // identitas operasi ini; operasi berikutnya discovery
    // ulang dan memilih identitas terbaru.
    if (found[LOCAL_SNAPSHOT]) return found[LOCAL_SNAPSHOT];
    if (found.source === 'bundle-dir') {
      return this.loadBundleDirPlace(place);
    }
    try {
      return await this.loadBundleFile(place, this.options.bundleFile);
    } catch (fileError) {
      if (!found.dirFallbackPlace) throw fileError;
      try {
        return await this.loadBundleDirPlace(found.dirFallbackPlace);
      } catch (dirError) {
        throw new McpToolError(
          `bundle lokal ${place} rusak (${fileError.message}; `
          + `fallback bundle-dir: ${dirError.message})`);
      }
    }
  }
  async loadPlace(
    place, deadline = null, prefetchedPlaces = null, options = {},
  ) {
    if (typeof place !== 'string' || !PLACE_RE.test(place)
      || place.includes('..')) {
      throw new McpToolError('place tidak valid');
    }
    const identity = identityOptions(options, true);
    let places = prefetchedPlaces;
    if (!places) {
      try {
        places = await this.configuredPlaces(deadline, {
          wantedPlace: place,
          // Jalur render: discovery alias sub-deadline,
          // reserve render dalam total yang sama.
          reserveRender: options.reserveRender === true,
          ...identity,
        });
      } catch (error) {
        // Ambigu alias (loop4) tidak pernah di-degradasi di
        // sini: itu justru substitusi dunia lain yang dilarang
        // tanpa pin/opt-in caller.
        if (error?.ambiguousPlace || !error?.serverTimeout) throw error;
        // Discovery remote hang: identitas lokal persis yang
        // usable tetap dilayani dari enumerasi lokal. Alias
        // hanya bila caller opt-in substitusi atau pin-nya
        // cocok dengan bundleId alias lokal itu.
        const local = await this.configuredPlaces(
          deadline, { localOnly: true });
        const exact = local.find((p) => p.place === place);
        const alias = exact ? null
          : local.find((p) => p.aliases?.includes(place));
        const usable = exact ?? (alias
          && (identity.allowAliasSubstitution
            || (identity.expectedBundleId
              && alias.bundleId === identity.expectedBundleId))
          ? alias : null);
        if (!usable || usable.source === 'source-only'
          || (usable.localInvalid && !usable.dirFallbackPlace)) {
          throw error;
        }
        local.discoveryError = error.message ?? String(error);
        places = local;
      }
    }
    // Resolusi eksplisit: nama persis menang; alias basename
    // bundle-file hanya bila tidak ada entri berbeda yang
    // memiliki nama itu (Dot PR74 loop2 P2).
    const found = places.find((p) => p.place === place)
      ?? places.find((p) => p.aliases?.includes(place));
    if (!found) {
      throw new McpToolError(
        `place '${place}' tidak dikonfigurasi; tersedia: ${
          places.map((p) => p.place).join(', ') || '(kosong)'}`);
    }
    const resolvedViaAlias = found.place !== place;
    if (resolvedViaAlias && this.options.serverUrl
      && places.discoveryError
      && !identity.allowAliasSubstitution
      && identity.expectedBundleId !== found.bundleId) {
      // Jalur prefetched (list/default) dengan discovery belum
      // terkonfirmasi: aturan ambigu yang sama, tidak ada
      // substitusi alias diam-diam.
      const error = new McpToolError(
        `place '${place}' ambigu: discovery bundle server belum `
        + `terkonfirmasi (${places.discoveryError}); alias lokal `
        + `'${found.place}' tidak dilayani sebagai pengganti `
        + 'dunia lain. Pin expectedBundleId dari '
        + 'list_places/get_context yang sama, atau opt-in '
        + 'allowAliasSubstitution=true.');
      error.ambiguousPlace = true;
      throw error;
    }
    let record = null;
    if (found.source === 'bundle-server') {
      record = await this.loadServerPlace(place, deadline);
    } else if (found.source === 'bundle-file'
      || found.source === 'bundle-dir') {
      try {
        record = await this.loadLocalPlace(found, place);
      } catch (localError) {
        // Bundle lokal valid menang atas remote, tetapi lokal
        // RUSAK tidak menutupi remote sehat dalam deadline
        // yang sama (Sol loop6 P2). Tanpa server, error lokal
        // diteruskan apa adanya. Pin caller tetap diverifikasi
        // pada hasil fallback di bawah: revisi remote berbeda
        // dari pin = gagal eksplisit, bukan pengganti.
        if (!this.options.serverUrl) throw localError;
        if (!found.remoteAvailable && found.remoteChecked) {
          throw localError;
        }
        if (!found.remoteAvailable) {
          const health = await this.serverFetchJson(
            '/api/health', false, deadline).catch((error) => {
            if (error?.serverTimeout) throw error;
            return null;
          });
          const remotePlaces = Array.isArray(health?.places)
            && health.places.every((p) => typeof p === 'string')
            ? health.places : [];
          // Fallback remote hanya nama kanonik persis; remote
          // bernama alias basename adalah entri berbeda,
          // bukan revisi place ini (Dot PR74 loop2 P2).
          const remotePlace = remotePlaces.includes(found.place)
            ? found.place : null;
          if (!remotePlace) throw localError;
          found.remotePlace = remotePlace;
        }
        try {
          record = await this.loadServerPlace(
            found.remotePlace ?? found.place, deadline);
        } catch (remoteError) {
          if (remoteError?.serverTimeout) throw remoteError;
          throw new McpToolError(
            `bundle lokal ${place} rusak (${localError.message}); `
            + `bundle server juga gagal (${remoteError.message})`);
        }
      }
    }
    if (!record) {
      throw new McpToolError(
        `place '${place}' hanya source .rbxl; sediakan bundleDir `
        + 'atau bundle server supaya MCP read-only tidak menjalankan exporter');
    }
    // Revalidasi identitas terpilih (Dot PR74 loop5 P2):
    // jalur tanpa snapshot discovery (entri bundle-dir dari
    // enumerasi list/default, fallback lokal rusak -> remote,
    // prefetched places) tetap harus melayani place+bundleId
    // yang dipilih discovery. File lokal yang berganti di
    // antara discovery dan load (Harbor -> Downtown, atau
    // revisi bundleId lain dari entri yang sudah diketahui
    // bundleId-nya) ditolak eksplisit di sini — sebelum
    // render, tanpa fallback/gambar dunia lain, dan opt-in
    // alias tidak menimpa penolakan ini. Fallback remote dari
    // lokal rusak yang bundleId-nya belum diketahui discovery
    // tetap sah selama place-nya persis entri terpilih.
    if (record.place !== found.place
      || (found.bundleId && record.bundleId !== found.bundleId)) {
      const error = new McpToolError(
        `identitas bundle berubah antara discovery dan load `
        + `untuk place '${place}': discovery memilih `
        + `'${found.place}'${found.bundleId
          ? ` bundleId '${found.bundleId}'` : ''} tetapi load `
        + `membaca '${record.place}' bundleId `
        + `'${record.bundleId}' — operasi dihentikan tanpa `
        + 'fallback/gambar pengganti; ulangi operasi untuk '
        + 'discovery terbaru.');
      error.localIdentityChanged = true;
      throw error;
    }
    // Pin identitas (loop4): bundle yang benar-benar dibaca
    // harus persis bundleId yang caller paku dari
    // list_places/get_context sebelumnya — health yang berubah
    // antar-call sekuensial (entri persis muncul/hilang, revisi
    // remote berganti, fallback lokal rusak) menghasilkan
    // gagal eksplisit di sini, sebelum render, tanpa gambar
    // pengganti dunia/revisi lain.
    if (identity.expectedBundleId
      && record.bundleId !== identity.expectedBundleId) {
      const error = new McpToolError(
        `bundleId tidak cocok untuk place '${place}': `
        + `expectedBundleId '${identity.expectedBundleId}' `
        + `tetapi identitas ter-resolve '${record.place}' `
        + `bundleId '${record.bundleId}' — operasi dihentikan `
        + 'tanpa fallback/gambar pengganti; ulangi '
        + 'list_places/get_context untuk pin terbaru.');
      error.bundleIdMismatch = true;
      throw error;
    }
    return {
      ...record,
      requestedPlace: place,
      resolvedViaAlias,
      discoveryError: places.discoveryError ?? null,
    };
  }
  async defaultPlace(place, deadline = null) {
    return (await this.resolveDefaultPlace(place, deadline)).place;
  }
  /**
   * Seperti defaultPlace, tetapi hasil discovery diteruskan
   * ke loadPlace supaya satu budget tidak membayar health
   * discovery dua kali (Sol review loop2 P3).
   */
  async resolveDefaultPlace(place, deadline = null) {
    if (place) return { place, places: null };
    let places;
    try {
      places = await this.configuredPlaces(deadline);
    } catch (error) {
      if (!error?.serverTimeout) throw error;
      // Discovery remote hang: satu place lokal tetap bisa
      // dipakai tanpa menunggu remote.
      const local = await this.configuredPlaces(
        deadline, { localOnly: true });
      // Hanya bundle lokal usable yang boleh menggantikan
      // discovery remote; source-only tetap butuh server,
      // jadi timeout aslinya yang diteruskan (Sol loop4 P3).
      if (local.length === 1 && local[0].source !== 'source-only') {
        local.discoveryError = error.message ?? String(error);
        return { place: local[0].place, places: local };
      }
      throw error;
    }
    if (places.length === 1) return { place: places[0].place, places };
    throw new McpToolError(
      'place wajib (lebih dari satu/kosong): '
      + (places.map((p) => p.place).join(', ') || '(kosong)'));
  }
  resolveTarget(bundle, targetPath) {
    const byId = new Map(bundle.instances.map((i) => [i.id, i]));
    const exact = byId.get(targetPath);
    if (exact) return { root: exact, byId };
    const byName = bundle.instances.filter((i) => i.name === targetPath);
    if (byName.length > 1) {
      throw new McpToolError(
        `targetPath ambigu: ${targetPath} (${byName.map((i) => i.id).join(', ')})`);
    }
    if (!byName[0]) {
      throw new McpToolError(`targetPath tidak ada: ${targetPath}`);
    }
    return { root: byName[0], byId };
  }
  frameTarget(bundle, targetPath, shot, requireBounds = true) {
    const { root, byId } = this.resolveTarget(bundle, targetPath);
    const children = new Map();
    for (const inst of bundle.instances) {
      if (!children.has(inst.parentId)) children.set(inst.parentId, []);
      children.get(inst.parentId).push(inst);
    }
    const collect = (roots) => {
      const stack = [...roots];
      const seen = new Set();
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      while (stack.length && seen.size < 5000) {
        const inst = stack.pop();
        if (!inst || seen.has(inst.id)) continue;
        seen.add(inst.id);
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
      return { seen, min, max };
    };
    let { seen, min, max } = collect([root]);
    const descendantCount = seen.size;
    if (!Number.isFinite(min[0])) {
      // GUI tanpa CFrame: Adornee Ref subtree, lalu ancestor
      // berposisi terdekat. ScreenGui tetap tanpa bounds dunia.
      const extra = [];
      for (const id of seen) {
        const ref = byId.get(id)?.properties?.Adornee?.value;
        const adornee = typeof ref === 'string' ? byId.get(ref) : undefined;
        if (adornee) extra.push(adornee);
      }
      let cursor = root.parentId ? byId.get(root.parentId) : undefined;
      while (cursor && !extra.length) {
        if (typedPosition(cursor)) extra.push(cursor);
        cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
      }
      ({ min, max } = collect(extra));
    }
    const target = {
      id: root.id, name: root.name, className: root.className,
      descendantCount,
      bounds: Number.isFinite(min[0]) ? { min, max } : null,
    };
    if (!target.bounds) {
      if (requireBounds) {
        throw new McpToolError(`targetPath tanpa posisi: ${targetPath}`);
      }
      return { camera: null, lookAt: null, target };
    }
    const center = min.map((v, a) => (v + max[a]) / 2);
    const span = Math.max(
      max[0] - min[0], max[1] - min[1], max[2] - min[2], 8);
    const azimuth = (shot.azimuthDeg ?? 0) * Math.PI / 180;
    const elevation = (shot.elevationDeg ?? 28) * Math.PI / 180;
    const distance = span * (shot.margin ?? 1.7);
    return {
      lookAt: center,
      camera: [
        center[0] + Math.sin(azimuth) * Math.cos(elevation) * distance,
        center[1] + Math.sin(elevation) * distance,
        center[2] + Math.cos(azimuth) * Math.cos(elevation) * distance,
      ],
      target,
    };
  }
  normalizeShot(bundle, raw, hiRes, index = 0, defaults = {}) {
    const shot = { ...defaults, ...strictArgs(raw, Object.keys(shotSchema.properties)) };
    validateLayers(shot);
    validateShotFps(shot.fps);
    if (shot.targetPath !== undefined && (typeof shot.targetPath !== 'string'
      || !shot.targetPath.trim() || shot.targetPath.length > 512)) {
      throw new McpToolError('targetPath harus string 1..512');
    }
    if (shot.billboards === 'target' && !shot.targetPath) {
      throw new McpToolError('billboards=target perlu targetPath');
    }
    let camera = shot.camera ? vec3(shot.camera, 'camera') : null;
    let lookAt = shot.lookAt ? vec3(shot.lookAt, 'lookAt') : null;
    let target = null;
    if (shot.targetPath) {
      // Kamera+lookAt eksplisit: targetPath hanya identity/filter
      // billboards, bounds GUI tidak wajib ada. Satu sisi kosong:
      // bounds mengisi sisi itu saja.
      const framed = this.frameTarget(
        bundle, shot.targetPath, shot, !(camera && lookAt));
      camera ??= framed.camera;
      lookAt ??= framed.lookAt;
      target = framed.target;
    }
    if (!camera || !lookAt) {
      const preset = cameraPresets(bundle)[0];
      if (!preset) {
        throw new McpToolError(
          'camera+lookAt atau targetPath wajib (tidak ada preset)');
      }
      camera ??= preset.camera;
      lookAt ??= preset.lookAt;
    }
    if (camera.every((v, i) => v === lookAt[i])) {
      throw new McpToolError('camera dan lookAt tidak boleh sama');
    }
    const fov = shot.fov ?? 70;
    if (typeof fov !== 'number' || fov < 10 || fov > 120) {
      throw new McpToolError('fov harus 10..120');
    }
    const dims = hiRes ? CAPTURE_HI_RES : CAPTURE_DEFAULT;
    const clean = shot.mode === 'clean-geometry' || shot.mode === 'clean-labels';
    const aerial = shot.aerial ?? false;
    const labels = shot.billboards ??
      (aerial ? true : shot.mode !== 'clean-geometry');
    return {
      name: slug(shot.name ?? target?.name ?? `shot-${index + 1}`),
      camera, lookAt, fov, target, mode: shot.mode,
      hud: shot.hud ?? (aerial ? false : !clean),
      avatar: shot.avatar ?? (aerial ? false : !clean),
      prompts: shot.prompts ??
        (aerial ? false : shot.mode === 'gameplay-hud'),
      billboards: labels === 'target' ? labels : labels === true || labels === 'on',
      fog: shot.fog ?? (aerial ? 'scale' : 'on'),
      aerial,
      labelOverlay: shot.labelOverlay ?? aerial,
      shadows: shot.shadows ?? false,
      waitMs: clampInt(shot.waitMs, 0, 5000, 0),
      ...(shot.fps === undefined ? {} : { fps: shot.fps }),
      ...dims,
    };
  }
  async saveArtifact(place, name, bytes, ext = 'webp') {
    const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${
      randomBytes(3).toString('hex')}`;
    const dir = join(this.options.outputDir, slug(place), runId);
    await mkdir(dir, { recursive: true });
    const file = join(dir, `${slug(name)}.${ext}`);
    await writeFile(file, bytes);
    return { runId, file };
  }
  result(structured, text, images = []) {
    return {
      content: [
        { type: 'text', text: text ?? JSON.stringify(structured, null, 2) },
        ...images.map((image) => ({
          type: 'image', data: image.bytes.toString('base64'),
          mimeType: image.mimeType ?? 'image/webp',
        })),
      ],
      structuredContent: structured,
      isError: false,
    };
  }
  async callTool(name, rawArgs) {
    switch (name) {
      case 'health': {
        strictArgs(rawArgs, []);
        let discoveryError = null;
        const places = await this.configuredPlaces().catch(
          async (error) => {
            discoveryError = error?.message ?? String(error);
            const local = await this.configuredPlaces(
              null, { localOnly: true }).catch(() => []);
            local.discoveryError = discoveryError;
            return local;
          });
        return this.result({
          ok: true, service: 'roplay-mcp', phase: 1, readOnly: true,
          phase2: 'HOLD — edit/export sandbox belum diekspos',
          places: places.map((p) => p.place),
          discoveryError: places.discoveryError ?? discoveryError,
          warm: this.pool.warmPlaces(),
          buildSha: this.options.buildSha,
          imageContract: {
            schemaVersion: IMAGE_CONTRACT_VERSION,
            mimeTypes: IMAGE_MIME_TYPES,
            fields: [
              'schemaVersion', 'mimeType', 'width', 'height',
              'byteSize', 'sha256', 'place', 'mode', 'camera',
              'viewport', 'renderMs', 'scriptErrorCount', 'buildSha',
            ],
          },
          capture: {
            default: CAPTURE_DEFAULT, hiRes: CAPTURE_HI_RES,
            contactSheet: '3x3 per page, max 36 shots paginated',
            idleTtlMs: this.options.idleTtlMs,
          },
          staticReady: existsSync(join(this.options.staticDir, 'index.html')),
          chromiumReady: Boolean(findChromium(this.options.chromiumPath)),
        });
      }
      case 'ping_image': {
        strictArgs(rawArgs, []);
        const ping = makePingImage({
          code: this.options.pingCode ?? undefined,
          colorIndex: this.options.pingColorIndex ?? undefined,
        });
        const challengeId = randomBytes(8).toString('hex');
        this.challenges.set(challengeId, {
          code: ping.code, colorName: ping.colorName,
          createdAt: Date.now(),
        });
        return this.result({
          challengeId, width: ping.width, height: ping.height,
          mimeType: 'image/png',
          image: imageMetadata({
            bytes: ping.png, mimeType: 'image/png',
            width: ping.width, height: ping.height,
            mode: 'ping', buildSha: this.options.buildSha,
          }),
          instruction: 'Baca kode 6 karakter dan warna latar dari gambar.',
        }, 'Spike 0: baca kode 6 karakter dan warna latar dari gambar '
          + 'ini, lalu sebutkan keduanya. Jawaban tidak ada di teks.',
        [{ bytes: ping.png, mimeType: 'image/png' }]);
      }
      case 'list_places': {
        const args = strictArgs(rawArgs, ['includePresets']);
        // Discovery sekali, bounded: server hang tidak
        // menutupi place lokal; hasil discovery diteruskan
        // ke loadPlace supaya fallback lokal rusak memakai
        // remoteAvailable yang sama tanpa health per place,
        // dan tiap load fallback bounded captureTimeoutMs.
        let places;
        let discoveryError = null;
        try {
          places = await this.configuredPlaces(
            Date.now() + this.options.captureTimeoutMs);
          discoveryError = places.discoveryError ?? null;
        } catch (error) {
          if (!error?.serverTimeout) throw error;
          // Daftar lokal saja TIDAK lengkap: discoveryError
          // eksplisit supaya caller tidak memin/menganggap
          // entri remote persis tidak ada (loop4).
          discoveryError = error.message ?? String(error);
          places = await this.configuredPlaces(
            null, { localOnly: true });
          places.discoveryError = discoveryError;
        }
        const warm = new Map(this.pool.warmPlaces().map((w) => [w.place, w]));
        const out = [];
        for (const entry of places) {
          let summary = null;
          let bundleId = null;
          let presets = [];
          let error = null;
          try {
            const record = await this.loadPlace(
              entry.place,
              Date.now() + this.options.captureTimeoutMs,
              places);
            bundleId = record.bundleId;
            summary = bundleSummary(record.bundle, record.hash);
            if (args.includePresets !== false) {
              presets = cameraPresets(record.bundle).slice(0, 12);
            }
          } catch (e) { error = e.message; }
          out.push({
            ...entry, warm: warm.has(entry.place),
            bundleId,
            bundleHash: summary?.bundleHash ?? null,
            instanceCount: summary?.instanceCount ?? null,
            scriptCount: summary?.scriptCount ?? null,
            bounds: summary?.bounds ?? null,
            spawn: summary?.spawn ?? null,
            cameraPresets: presets, error,
          });
        }
        return this.result({ places: out, discoveryError });
      }
      case 'get_context': {
        const args = strictArgs(rawArgs, [
          'place', ...Object.keys(identitySchema),
        ]);
        const deadline = Date.now() + this.options.captureTimeoutMs;
        const { place, places } = await this.resolveDefaultPlace(
          args.place, deadline);
        const record = await this.loadPlace(
          place, deadline, places, identityOptions(args));
        return this.result({
          place: record.place, requestedPlace: place,
          resolvedViaAlias: record.resolvedViaAlias,
          discoveryError: record.discoveryError,
          source: record.source, bundleId: record.bundleId,
          sourceSha256: record.sourceSha256,
          summary: bundleSummary(record.bundle, record.hash),
          cameraPresets: cameraPresets(record.bundle).slice(0, 16),
          project: {
            name: 'RoPlay',
            purpose: 'Internal single-player web playtest: Three.js '
              + 'proxy renderer + real Luau WASM, bundle hasil Lune '
              + 'exporter. Bukan near-Roblox parity eksternal.',
            rules: [
              'Best practice, sederhana; bentuk/siluet objek tidak '
                + 'berubah saat kualitas didegradasi.',
              'Script game tidak punya cabang khusus web; paritas '
                + 'Studio PC adalah gate akhir.',
              'Phase 1 MCP read-only: diagnosa + capture saja. '
                + 'Edit sandbox/export Phase 2 HOLD.',
              'Tidak ada publish/deploy/merge dari MCP. Patch '
                + 'masuk PR + CI + Dot >=90; publish hanya Rizky.',
              'Satu run on-demand: get_context -> capture_batch -> '
                + 'diagnosa -> (Phase 2: edit sandbox -> recapture '
                + '-> export_place) -> lapor mailbox muse -> selesai. '
                + 'Bukan scheduled task/cadence.',
              'Gemini default Andromax u/1; Neon hanya review/'
                + 'diagnosa lalu picker kembali Auto. Scheduled '
                + 'task tidak bisa memaksa Neon dan hourly Andromax '
                + 'pernah tidak tersedia — jangan asumsikan.',
            ],
            loop: [
              'get_context', 'capture_batch', 'diagnostics',
              'scene_tree', 'capture (verifikasi sudut sempit)',
              'lapor mailbox recipient=muse',
            ],
          },
        });
      }
      case 'scene_tree': {
        const args = strictArgs(rawArgs, [
          'place', 'path', 'className', 'query', 'depth', 'limit',
          'offset', 'includeBounds', 'includeProperties',
          ...Object.keys(identitySchema),
        ]);
        const record = await this.loadPlace(
          args.place, null, null, identityOptions(args));
        const limit = clampInt(args.limit, 1, 100, 80);
        const offset = clampInt(args.offset, 0, 100000, 0);
        const depth = clampInt(args.depth, 0, 12, 12);
        const byId = new Map(record.bundle.instances.map((i) => [i.id, i]));
        const depthOf = (inst) => {
          let d = 0; let cur = inst; const seen = new Set();
          while (cur?.parentId && byId.has(cur.parentId)
            && !seen.has(cur.id)) {
            seen.add(cur.id); d++; cur = byId.get(cur.parentId);
          }
          return d;
        };
        const rootDepth = args.path && byId.has(args.path)
          ? depthOf(byId.get(args.path)) : 0;
        const q = args.query?.toLowerCase();
        const filtered = record.bundle.instances.filter((inst) => {
          if (args.path && inst.id !== args.path
            && !inst.id.startsWith(`${args.path}/`)) return false;
          if (depthOf(inst) - rootDepth > depth) return false;
          if (args.className && inst.className !== args.className) {
            return false;
          }
          if (q && !`${inst.id} ${inst.name} ${inst.className}`
            .toLowerCase().includes(q)) return false;
          return true;
        });
        const childCounts = new Map();
        for (const inst of record.bundle.instances) {
          childCounts.set(
            inst.parentId, (childCounts.get(inst.parentId) ?? 0) + 1);
        }
        const rows = filtered.slice(offset, offset + limit).map((inst) => {
          const row = {
            id: inst.id, name: inst.name, className: inst.className,
            parentId: inst.parentId,
            childCount: childCounts.get(inst.id) ?? 0,
            tags: inst.tags ?? [],
            attributes: inst.attributes ?? {},
          };
          if (args.includeBounds !== false) {
            row.position = typedPosition(inst);
            row.size = typedSize(inst);
          }
          if (args.includeProperties) {
            row.properties = Object.fromEntries(
              Object.entries(inst.properties ?? {}).slice(0, 40));
          }
          return row;
        });
        return this.result({
          place: record.place, requestedPlace: args.place,
          resolvedViaAlias: record.resolvedViaAlias,
          discoveryError: record.discoveryError,
          bundleId: record.bundleId, bundleHash: record.hash,
          total: filtered.length, offset, limit,
          nextOffset: offset + rows.length < filtered.length
            ? offset + rows.length : null,
          instances: rows,
        });
      }
      case 'diagnostics': {
        const args = strictArgs(rawArgs, [
          'place', 'runtime', ...Object.keys(identitySchema),
        ]);
        const deadline = Date.now() + this.options.captureTimeoutMs;
        const record = await this.loadPlace(
          args.place, deadline, null,
          { reserveRender: args.runtime === true,
            ...identityOptions(args) });
        const summary = bundleSummary(record.bundle, record.hash);
        const out = {
          place: record.place, requestedPlace: args.place,
          resolvedViaAlias: record.resolvedViaAlias,
          discoveryError: record.discoveryError,
          bundleId: record.bundleId, bundleHash: record.hash,
          summary, semanticErrors: semanticErrors(record.bundle),
          scripts: record.bundle.scripts.map((s) => ({
            instanceId: s.instanceId, runContext: s.runContext,
            sourceBytes: Buffer.byteLength(s.source ?? ''),
          })),
          placeholderAssets: record.bundle.assets
            .filter((a) => a.placeholder).slice(0, 50),
          warnings: (record.bundle.warnings ?? []).slice(0, 10),
          runtime: null,
        };
        if (args.runtime) {
          out.runtime = await this.pool.runtimeDiagnostics(
            args.place, record, deadline);
        }
        return this.result(out);
      }
      case 'capture': {
        const { place, hiRes, expectedBundleId,
          allowAliasSubstitution, ...options } = strictArgs(rawArgs, [
          'place', 'hiRes', ...Object.keys(identitySchema),
          ...Object.keys(shotSchema.properties),
        ]);
        const identity = identityOptions({
          expectedBundleId, allowAliasSubstitution,
        });
        // Budget capture dimulai SEBELUM loadPlace: health +
        // download bundle server berbagi deadline yang sama
        // dengan cold boot + screenshot (issue #69).
        // reserveRender: discovery alias sub-deadline supaya
        // health lambat tidak menelan reserve render; lewat
        // sub-deadline identitas ambigu = gagal eksplisit
        // tanpa gambar pengganti kecuali pin/opt-in (loop4).
        const deadline = Date.now() + this.options.captureTimeoutMs;
        const record = await this.loadPlace(
          place, deadline, null, { reserveRender: true, ...identity });
        const shot = this.normalizeShot(record.bundle, options, hiRes ?? false);
        const captured = await this.pool.capture(
          place, record, shot, deadline);
        const artifact = await this.saveArtifact(place, shot.name, captured.bytes);
        const structured = {
          place: record.place, requestedPlace: place,
          resolvedViaAlias: record.resolvedViaAlias,
          discoveryError: record.discoveryError,
          bundleId: record.bundleId, bundleHash: record.hash,
          shot: {
            name: shot.name, camera: shot.camera, lookAt: shot.lookAt,
            fov: shot.fov, width: shot.width, height: shot.height,
            quality: shot.quality, ...shotLayers(shot),
            shadows: shot.shadows, target: shot.target,
            ...(shot.fps === undefined ? {} : { fps: shot.fps }),
          },
          bytes: captured.bytes.length, artifact,
          image: imageMetadata({
            bytes: captured.bytes, mimeType: 'image/webp',
            width: shot.width, height: shot.height,
            place: record.place, mode: shot.mode ?? 'gameplay-hud',
            camera: {
              position: shot.camera, lookAt: shot.lookAt, fov: shot.fov,
            },
            viewport: { width: shot.width, height: shot.height },
            renderMs: captured.captureMs,
            scriptErrors: scriptErrorCount(captured.errors),
            buildSha: this.options.buildSha,
          }),
          coldBootMs: captured.coldBootMs,
          captureMs: captured.captureMs,
          overlap: captured.overlap, errors: captured.errors,
          ...(captured.fpsStats === undefined ? {} : { fpsStats: captured.fpsStats }),
        };
        return this.result(structured,
          `Capture ${shot.name} ${shot.width}x${shot.height} WebP q${
            shot.quality}, ${captured.bytes.length} byte, kamera ${
            JSON.stringify(shot.camera)} -> ${JSON.stringify(shot.lookAt)}`
          + ` fov ${shot.fov}. Overlap: ${JSON.stringify(captured.overlap)}`
          + ` Errors: ${JSON.stringify(captured.errors)}`
          + (captured.fpsStats === undefined ? '' : ` FPS: ${JSON.stringify(captured.fpsStats)}`),
          [{ bytes: captured.bytes }]);
      }
      case 'capture_batch': {
        const args = strictArgs(rawArgs, [
          'place', 'shots', 'page', 'hiRes',
          ...Object.keys(identitySchema), ...Object.keys(layerSchema),
        ]);
        const identity = identityOptions(args);
        validateLayers(args);
        const defaults = shotLayers(args);
        if (!Array.isArray(args.shots) || args.shots.length < 1
          || args.shots.length > 36) {
          throw new McpToolError('shots harus 1..36');
        }
        const page = clampInt(args.page, 0, 3, 0);
        const deadline = Date.now() + this.options.captureTimeoutMs;
        // reserveRender melindungi shot pertama (yang berbagi
        // budget ini) + contact sheet sesudahnya; identitas
        // ambigu/mismatch gagal sebelum shot pertama (loop4).
        const record = await this.loadPlace(
          args.place, deadline, null,
          { reserveRender: true, ...identity });
        const all = args.shots.map((raw, i) => this.normalizeShot(
          record.bundle, raw, args.hiRes ?? false, i, defaults));
        const pageShots = all.slice(page * 9, page * 9 + 9);
        if (!pageShots.length) {
          throw new McpToolError(`page ${page} kosong`);
        }
        const captures = [];
        for (const [index, shot] of pageShots.entries()) {
          // Shot pertama berbagi budget dengan loadPlace;
          // shot berikutnya budget capture masing-masing
          // (semantik per-shot yang sudah ada).
          captures.push(await this.pool.capture(
            args.place, record, shot, index === 0 ? deadline : null));
        }
        const sheet = await this.pool.contactSheet(
          captures.map((c) => c.bytes),
          pageShots.map((s, i) => `${page * 9 + i + 1}. ${s.name}`));
        const artifact = await this.saveArtifact(
          args.place, `contact-sheet-page-${page}`, sheet);
        const index = pageShots.map((shot, i) => ({
          index: page * 9 + i, name: shot.name,
          camera: shot.camera, lookAt: shot.lookAt, fov: shot.fov,
          ...shotLayers(shot), target: shot.target, bytes: captures[i].bytes.length,
          image: imageMetadata({
            bytes: captures[i].bytes, mimeType: 'image/webp',
            width: shot.width, height: shot.height,
            place: record.place, mode: shot.mode ?? 'gameplay-hud',
            camera: {
              position: shot.camera, lookAt: shot.lookAt, fov: shot.fov,
            },
            viewport: { width: shot.width, height: shot.height },
            renderMs: captures[i].captureMs,
            scriptErrors: scriptErrorCount(captures[i].errors),
            buildSha: this.options.buildSha,
          }),
          coldBootMs: captures[i].coldBootMs,
          captureMs: captures[i].captureMs,
          overlap: captures[i].overlap, errors: captures[i].errors,
          ...(shot.fps === undefined ? {} : { fps: shot.fps }),
          ...(captures[i].fpsStats === undefined ? {} : { fpsStats: captures[i].fpsStats }),
        }));
        const sheetRows = Math.ceil(pageShots.length / 3);
        const counts = captures.map((c) => scriptErrorCount(c.errors));
        const structured = {
          place: record.place, requestedPlace: args.place,
          resolvedViaAlias: record.resolvedViaAlias,
          discoveryError: record.discoveryError,
          bundleId: record.bundleId, bundleHash: record.hash,
          page, pageCount: Math.ceil(all.length / 9),
          shotCount: all.length, contactSheetBytes: sheet.length,
          image: imageMetadata({
            bytes: sheet, mimeType: 'image/webp',
            width: 3 * 400, height: sheetRows * (225 + 22),
            place: record.place, mode: 'contact-sheet',
            viewport: { width: 3 * 400, height: sheetRows * (225 + 22) },
            renderMs: captures.every((c) => Number.isFinite(c.captureMs))
              ? captures.reduce((s, c) => s + c.captureMs, 0) : null,
            scriptErrors: counts.every((n) => n !== null)
              ? counts.reduce((s, n) => s + n, 0) : null,
            buildSha: this.options.buildSha,
          }),
          artifact, index,
        };
        return this.result(structured,
          `Contact sheet page ${page + 1}/${structured.pageCount}, `
          + `${pageShots.length} shot WebP q80 800x450. Indeks: `
          + JSON.stringify(index),
          [{ bytes: sheet }]);
      }
      default:
        throw new McpToolError(`tool tidak dikenal: ${name}`);
    }
  }
  async handleMessage(message) {
    if (!isRecord(message) || message.jsonrpc !== '2.0'
      || typeof message.method !== 'string') {
      return {
        jsonrpc: '2.0', id: message?.id ?? null,
        error: { code: -32600, message: 'Invalid Request' },
      };
    }
    const isNotification = message.id === undefined;
    try {
      let result;
      switch (message.method) {
        case 'initialize': {
          const requested = message.params?.protocolVersion;
          result = {
            protocolVersion: MCP_PROTOCOL_VERSIONS.includes(requested)
              ? requested : MCP_PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'roplay-mcp', version: '0.1.0' },
            instructions: 'RoPlay Phase 1 read-only. Mulai '
              + 'get_context, lalu capture_batch/diagnostics. '
              + 'Edit/export sandbox Phase 2 HOLD.',
          };
          break;
        }
        case 'notifications/initialized':
        case 'notifications/cancelled':
          return null;
        case 'ping':
          result = {};
          break;
        case 'tools/list':
          result = { tools: TOOL_DEFINITIONS };
          break;
        case 'tools/call': {
          const name = message.params?.name;
          if (typeof name !== 'string') {
            throw new McpToolError('tools/call butuh name');
          }
          try {
            result = await this.callTool(name, message.params.arguments);
          } catch (error) {
            result = {
              content: [{
                type: 'text',
                text: redactLogText(error.message ?? String(error), [
                  this.options.serverToken,
                ]),
              }],
              isError: true,
            };
          }
          break;
        }
        default:
          if (isNotification) return null;
          return {
            jsonrpc: '2.0', id: message.id,
            error: { code: -32601, message: 'Method not found' },
          };
      }
      if (isNotification) return null;
      return { jsonrpc: '2.0', id: message.id, result };
    } catch (error) {
      if (isNotification) return null;
      return {
        jsonrpc: '2.0', id: message.id,
        error: {
          code: -32602,
          message: redactLogText(error.message ?? String(error), [
            this.options.serverToken,
          ]),
        },
      };
    }
  }
  async close() { await this.pool.close(); }
}

export function createHttpServer(service, options = {}) {
  const secretPath = options.secretPath
    ? `/${String(options.secretPath).replace(/^\/+|\/+$/g, '')}` : '/mcp';
  const maxBody = options.maxBodyBytes ?? 1024 * 1024;
  const server = createServer(async (req, res) => {
    const started = Date.now();
    let status = 500;
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== secretPath) {
        status = 404;
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'not-found' }));
        return;
      }
      if (req.method !== 'POST') {
        status = 405;
        res.writeHead(status, {
          allow: 'POST', 'content-type': 'application/json',
        });
        res.end(JSON.stringify({
          jsonrpc: '2.0', id: null,
          error: { code: -32000, message: 'Method not allowed' },
        }));
        return;
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > maxBody) throw new McpToolError('body terlalu besar');
        chunks.push(chunk);
      }
      const message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const response = await service.handleMessage(message);
      if (!response) {
        status = 202;
        res.writeHead(status).end();
        return;
      }
      status = 200;
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(JSON.stringify(response));
    } catch (error) {
      status = error instanceof McpToolError ? 413 : 400;
      if (!res.headersSent) {
        res.writeHead(status, { 'content-type': 'application/json' });
      }
      res.end(JSON.stringify({
        jsonrpc: '2.0', id: null,
        error: { code: -32700, message: 'Parse error' },
      }));
    } finally {
      // Log TANPA URL/path/query/header: secret-path tidak bocor.
      service.log(
        `mcp http ${req.method} status=${status} ms=${Date.now() - started}`);
    }
  });
  return server;
}
