/**
 * Minimal read-only ZIP reader for .rbx archives (ADR-0011).
 * Stored (0) + deflate (8, via node:zlib) only; no new dependencies.
 * Fail-loud: zip64, encryption, unknown compression, CRC mismatch,
 * duplicate names, path traversal, zip-bomb limits.
 */
import { inflateRawSync } from "node:zlib";

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

export interface ZipLimits {
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
  maxRatio: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntries: 10_000,
  maxEntryBytes: 64 * 1024 * 1024,
  maxTotalBytes: 256 * 1024 * 1024,
  maxRatio: 100,
};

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

/** Reject absolute paths, drive letters, backslashes and `..` segments. */
export function assertSafeEntryName(name: string): void {
  if (
    name.length === 0 ||
    name.startsWith("/") ||
    name.includes("\\") ||
    /^[a-zA-Z]:/.test(name) ||
    name.split("/").some((seg) => seg === ".." || seg === ".")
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
  const count = u16(view, eocd + 10);
  const cdSize = u32(view, eocd + 12);
  const cdOffset = u32(view, eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error("zip64 archives are not supported by the .rbx importer");
  }
  if (count > limits.maxEntries) {
    throw new Error(`zip entry count ${count} exceeds limit ${limits.maxEntries}`);
  }

  const entries: ZipEntry[] = [];
  const seen = new Set<string>();
  let total = 0;
  let off = cdOffset;
  const decoder = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (off + 46 > bytes.length || u32(view, off) !== 0x02014b50) {
      throw new Error(`corrupt zip central directory at entry ${i}`);
    }
    const flags = u16(view, off + 8);
    const method = u16(view, off + 10);
    const crc = u32(view, off + 16);
    const compressedSize = u32(view, off + 20);
    const size = u32(view, off + 24);
    const nameLen = u16(view, off + 28);
    const extraLen = u16(view, off + 30);
    const commentLen = u16(view, off + 32);
    const localOffset = u32(view, off + 42);
    const name = decoder.decode(bytes.subarray(off + 46, off + 46 + nameLen));
    off += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith("/")) continue; // directory entry
    assertSafeEntryName(name);
    if (seen.has(name)) throw new Error(`duplicate zip entry '${name}'`);
    seen.add(name);
    if (flags & 0x1) throw new Error(`zip entry '${name}' is encrypted`);
    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error(`zip64 entry '${name}' is not supported`);
    }
    if (size > limits.maxEntryBytes) {
      throw new Error(`zip entry '${name}' uncompressed ${size} exceeds limit ${limits.maxEntryBytes}`);
    }
    total += size;
    if (total > limits.maxTotalBytes) {
      throw new Error(`zip total uncompressed size exceeds limit ${limits.maxTotalBytes} (zip bomb guard)`);
    }
    if (compressedSize > 0 && size / compressedSize > limits.maxRatio) {
      throw new Error(`zip entry '${name}' compression ratio exceeds ${limits.maxRatio} (zip bomb guard)`);
    }

    // Local header: name/extra lengths may differ from central directory.
    if (localOffset + 30 > bytes.length || u32(view, localOffset) !== 0x04034b50) {
      throw new Error(`corrupt zip local header for '${name}'`);
    }
    const dataStart =
      localOffset + 30 + u16(view, localOffset + 26) + u16(view, localOffset + 28);
    const compressed = bytes.subarray(dataStart, dataStart + compressedSize);
    if (compressed.length !== compressedSize) {
      throw new Error(`zip entry '${name}' is truncated`);
    }
    let data: Uint8Array;
    if (method === 0) {
      data = new Uint8Array(compressed);
    } else if (method === 8) {
      data = new Uint8Array(
        inflateRawSync(compressed, { maxOutputLength: limits.maxEntryBytes }),
      );
    } else {
      throw new Error(`zip entry '${name}' uses unsupported compression method ${method}`);
    }
    if (data.length !== size) {
      throw new Error(`zip entry '${name}' size mismatch: ${data.length} != ${size}`);
    }
    if (crc32(data) !== crc) {
      throw new Error(`zip entry '${name}' CRC32 mismatch`);
    }
    entries.push({ name, data });
  }
  return entries;
}
