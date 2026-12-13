/** Minimal node: module declarations (no @types/node dependency, ADR-0011). */
declare module "node:crypto" {
  export function createHash(algorithm: string): {
    update(data: Uint8Array): { digest(encoding: "hex"): string };
  };
}
declare module "node:zlib" {
  export function inflateRawSync(
    data: Uint8Array,
    options?: { maxOutputLength?: number },
  ): Uint8Array;
  export function deflateRawSync(data: Uint8Array): Uint8Array;
}
declare module "node:fs" {
  export function readFileSync(path: string): Uint8Array;
  export function writeFileSync(path: string, data: string): void;
}
declare module "node:path" {
  export function basename(path: string): string;
}
declare const process: { argv: string[]; exit(code: number): never };
