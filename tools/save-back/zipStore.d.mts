/** Tipe publik zipStore.mjs (tanpa @types/node, pola ADR-0011). */
export function crc32(data: Uint8Array): number;
export function writeZipStore(
  entries: { name: string; data: Uint8Array }[],
): Uint8Array;
