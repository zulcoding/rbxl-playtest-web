/** Shim node tambahan untuk tes server (tanpa @types/node). */
declare module "node:fs" {
  export function mkdirSync(
    path: string,
    options: { recursive: boolean },
  ): void;
  export function rmSync(
    path: string,
    options: { recursive: boolean; force: boolean },
  ): void;
}
