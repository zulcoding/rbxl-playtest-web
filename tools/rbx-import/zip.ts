/**
 * Minimal read-only ZIP reader for .rbx archives (ADR-0011).
 *
 * Real spec (create.roblox.com/docs/format/rbx, read 2026-12-13):
 * ZIP with STORE (no compression), ZIP64, UTF-8 entry names, `/`
 * separator, max path length 128, case-sensitive names, `.`/`..`
 * segments prohibited. Anything else fails loud: compression,
 * encryption, CRC mismatch, duplicate names, traversal, zip-bomb
 * limits. No new dependencies.
 */

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

export interface ZipLimits {
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntries: 10_000,
  maxEntryBytes: 64 * 1024 * 1024,
  maxTotalBytes: 256 * 1024 * 1024,
};

/** Spec: maximum path length 128 (interpreted as characters). */
export const MAX_PATH_LENGTH = 128;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Spec path rules: relative, `/` separator, max 128 chars, no `.` or
 * `..` segments. Also rejects backslashes, drive letters and empty
 * segments (defence in depth for untrusted archives).
 */
export function assertSafeEntryName(name: string): void {
  if (name.length === 0) throw new Error("empty zip entry name");
  if (name.length > MAX_PATH_LENGTH) {
    throw new Error(
      `zip entry name exceeds spec max path length ${MAX_PATH_LENGTH}: '${name}'`,
    );
  }
  if (
    name.startsWith("/") ||
    name.includes("\\") ||
    /^[a-zA-Z]:/.test(name) ||
    name.split("/").some((seg) => seg === ".." || seg === "." || seg === "")
  ) {
    throw new Error(`unsafe zip entry name (path traversal guard): '${name}'`);
  }
}

function u16(view: DataView, off: number): number {
  return view.getUint16(off, true);
}
function u32(view: DataView, off: number): number {
  return view.getUint32(off, true);
}
function u64(view: DataView, off: number): number {
  const value = view.getBigUint64(off, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("zip64 value exceeds safe integer range");
  }
  return Number(value);
}

/** Parse a ZIP64 extra field (0x0001); values appear only for sentinel fields, in fixed order. */
function zip64Extra(
  bytes: Uint8Array,
  extraStart: number,
  extraLen: number,
  fields: { size: number; compressedSize: number; localOffset: number },
): { size: number; compressedSize: number; localOffset: number } {
  let off = extraStart;
  const end = extraStart + extraLen;
  if (extraStart < 0 || end > bytes.length) {
    throw new Error("corrupt zip extra field bounds");
  }
  while (off < end) {
    if (off + 4 > end) {
      throw new Error("corrupt zip extra field: truncated block header");
    }
    const tag = bytes[off]! | (bytes[off + 1]! << 8);
    const len = bytes[off + 2]! | (bytes[off + 3]! << 8);
    if (off + 4 + len > end) {
      throw new Error(
        `corrupt zip extra field: block 0x${tag.toString(16)} length ${len} exceeds extra field bounds`,
      );
    }
    if (tag === 0x0001) {
      const sentinelCount =
        (fields.size === 0xffffffff ? 1 : 0) +
        (fields.compressedSize === 0xffffffff ? 1 : 0) +
        (fields.localOffset === 0xffffffff ? 1 : 0);
      if (len < sentinelCount * 8) {
        throw new Error(
          `corrupt zip64 extra field: length ${len} too short for ${sentinelCount} sentinel field(s) (needs ${sentinelCount * 8})`,
        );
      }
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      let p = off + 4;
      const out = { ...fields };
      if (out.size === 0xffffffff) { out.size = u64(view, p); p += 8; }
      if (out.compressedSize === 0xffffffff) { out.compressedSize = u64(view, p); p += 8; }
      if (out.localOffset === 0xffffffff) { out.localOffset = u64(view, p); p += 8; }
      return out;
    }
    off += 4 + len;
  }
  return fields;
}

export function readZip(
  bytes: Uint8Array,
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Find End Of Central Directory (scan last 64KiB + 22).
  let eocd = -1;
  const scanStart = Math.max(0, bytes.length - (22 + 0xffff));
  for (let i = bytes.length - 22; i >= scanStart; i--) {
    if (u32(view, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip archive: EOCD record not found");
  let count = u16(view, eocd + 10);
  let cdSize = u32(view, eocd + 12);
  let cdOffset = u32(view, eocd + 16);
  let cdEndLimit = eocd; // central directory must end before EOCD records
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    // ZIP64: locator (20 bytes) sits immediately before the EOCD.
    const locator = eocd - 20;
    if (locator < 0 || u32(view, locator) !== 0x07064b50) {
      throw new Error("zip64 EOCD locator not found");
    }
    const eocd64 = u64(view, locator + 8);
    if (eocd64 + 56 > bytes.length || u32(view, eocd64) !== 0x06064b50) {
      throw new Error("corrupt zip64 EOCD record");
    }
    count = u64(view, eocd64 + 32);
    cdSize = u64(view, eocd64 + 40);
    cdOffset = u64(view, eocd64 + 48);
    cdEndLimit = Math.min(cdEndLimit, eocd64);
  }
  if (count > limits.maxEntries) {
    throw new Error(`zip entry count ${count} exceeds limit ${limits.maxEntries}`);
  }
  if (cdOffset + cdSize > bytes.length || cdOffset + cdSize > cdEndLimit) {
    throw new Error("corrupt zip central directory bounds");
  }
  const cdEnd = cdOffset + cdSize;

  const entries: ZipEntry[] = [];
  const seen = new Set<string>(); // case-sensitive per spec
  let total = 0;
  let off = cdOffset;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (let i = 0; i < count; i++) {
    if (off + 46 > cdEnd || u32(view, off) !== 0x02014b50) {
      throw new Error(`corrupt zip central directory at entry ${i}`);
    }
    const flags = u16(view, off + 8);
    const method = u16(view, off + 10);
    const crc = u32(view, off + 16);
    const nameLen = u16(view, off + 28);
    const extraLen = u16(view, off + 30);
    const commentLen = u16(view, off + 32);
    if (off + 46 + nameLen + extraLen + commentLen > cdEnd) {
      throw new Error(
        `corrupt zip central directory bounds at entry ${i}: name/extra/comment exceed central directory`,
      );
    }
    let name: string;
    try {
      name = decoder.decode(bytes.subarray(off + 46, off + 46 + nameLen));
    } catch {
      throw new Error(`zip entry ${i} name is not valid UTF-8 (spec requires UTF-8)`);
    }
    const fields = zip64Extra(bytes, off + 46 + nameLen, extraLen, {
      size: u32(view, off + 24),
      compressedSize: u32(view, off + 20),
      localOffset: u32(view, off + 42),
    });
    off += 46 + nameLen + extraLen + commentLen;

    const isDirectory = name.endsWith("/");
    assertSafeEntryName(isDirectory ? name.slice(0, -1) : name);
    if (seen.has(name)) throw new Error(`duplicate zip entry '${name}'`);
    seen.add(name);
    if (isDirectory) continue;
    if (flags & 0x1) throw new Error(`zip entry '${name}' is encrypted`);
    // Spec: STORE, no compression.
    if (method !== 0) {
      throw new Error(
        `zip entry '${name}' uses compression method ${method}; .rbx spec requires STORE (no compression)`,
      );
    }
    if (fields.compressedSize !== fields.size) {
      throw new Error(
        `zip entry '${name}' stored size mismatch: compressed ${fields.compressedSize} != uncompressed ${fields.size}`,
      );
    }
    if (fields.size > limits.maxEntryBytes) {
      throw new Error(`zip entry '${name}' size ${fields.size} exceeds limit ${limits.maxEntryBytes}`);
    }
    total += fields.size;
    if (total > limits.maxTotalBytes) {
      throw new Error(`zip total size exceeds limit ${limits.maxTotalBytes} (zip bomb guard)`);
    }

    // Local header: name/extra lengths may differ from central directory.
    const localOffset = fields.localOffset;
    if (localOffset + 30 > bytes.length || u32(view, localOffset) !== 0x04034b50) {
      throw new Error(`corrupt zip local header for '${name}'`);
    }
    const dataStart =
      localOffset + 30 + u16(view, localOffset + 26) + u16(view, localOffset + 28);
    if (dataStart > bytes.length || dataStart + fields.size > bytes.length) {
      throw new Error(`zip entry '${name}' is truncated`);
    }
    const stored = bytes.subarray(dataStart, dataStart + fields.size);
    if (stored.length !== fields.size) {
      throw new Error(`zip entry '${name}' is truncated`);
    }
    const data = new Uint8Array(stored);
    if (crc32(data) !== crc) {
      throw new Error(`zip entry '${name}' CRC32 mismatch`);
    }
    entries.push({ name, data });
  }
  if (off !== cdEnd) {
    throw new Error("corrupt zip central directory bounds: trailing bytes after last entry");
  }
  return entries;
}
