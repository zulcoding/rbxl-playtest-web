/** Shim node tambahan untuk tes server (tanpa @types/node). */
declare module "node:fs" {
  export function mkdirSync(
    path: string,
    options: { recursive: boolean },
  ): void;
  export function chmodSync(path: string, mode: number): void;
  export function symlinkSync(target: string, path: string): void;
  export function statSync(path: string): {
    size: number; mtimeMs: number;
  };
  export function utimesSync(
    path: string, atime: Date, mtime: Date,
  ): void;
  export function rmSync(
    path: string,
    options: { recursive: boolean; force: boolean },
  ): void;
}
