// zipStore.mjs — penulis ZIP STORE deterministik untuk .rbx (S4).
//
// Spesifikasi .rbx (docs/rbx-archive-format.md, ADR-0011): ZIP
// tanpa kompresi (STORE), nama UTF-8, separator `/`, path maks
// 128. Timestamp DOS dipaku 1980-01-01 supaya arsip dari isi
// yang sama byte-identik. Tanpa dependency baru; pembaca +
// validatornya sudah ada di tools/rbx-import/zip.ts.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * entries: [{name, data: Uint8Array}] -> Uint8Array ZIP STORE.
 * Nama divalidasi aturan .rbx (relatif, tanpa `..`, maks 128).
 */
export function writeZipStore(entries) {
  if (entries.length > 0xffff) {
    throw new Error('save-back: entri zip melebihi batas 65535');
  }
  const encoder = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  const seen = new Set();
  for (const entry of entries) {
    const { name, data } = entry;
    if (typeof name !== 'string' || !name || name.length > 128
      || name.startsWith('/') || name.includes('\\')
      || name.split('/').some((seg) => seg === '..' || seg === '.' || seg === '')) {
      throw new Error(`save-back: nama entri zip tidak aman '${name}'`);
    }
    if (seen.has(name)) {
      throw new Error(`save-back: entri zip duplikat '${name}'`);
    }
    seen.add(name);
    if (!(data instanceof Uint8Array)) {
      throw new Error(`save-back: data entri '${name}' bukan Uint8Array`);
    }
    if (data.length > 0xffffffff) {
      throw new Error(`save-back: entri '${name}' terlalu besar`);
    }
    const nameBytes = encoder.encode(name);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true); // version needed
    local.setUint16(6, 0x0800, true); // UTF-8 flag
    local.setUint16(8, 0, true); // STORE
    local.setUint16(10, 0, true); // DOS time
    local.setUint16(12, 0x21, true); // DOS date 1980-01-01
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    chunks.push(new Uint8Array(local.buffer), nameBytes, data);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true); // version made by
    cd.setUint16(6, 20, true); // version needed
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, 0, true);
    cd.setUint16(12, 0, true);
    cd.setUint16(14, 0x21, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, data.length, true);
    cd.setUint32(24, data.length, true);
    cd.setUint16(28, nameBytes.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const cdSize = central.reduce((sum, c) => sum + c.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, entries.length, true);
  eocd.setUint16(10, entries.length, true);
  eocd.setUint32(12, cdSize, true);
  eocd.setUint32(16, offset, true);
  const all = [...chunks, ...central, new Uint8Array(eocd.buffer)];
  const out = new Uint8Array(all.reduce((sum, c) => sum + c.length, 0));
  let pos = 0;
  for (const chunk of all) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}
