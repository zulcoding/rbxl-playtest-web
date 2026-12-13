/** Minimal node: module declarations (no @types/node dependency, ADR-0011). */
declare module "node:crypto" {
  export function createHash(algorithm: string): {
    update(data: Uint8Array): { digest(encoding: "hex"): string };
  };
}
declare module "node:zlib" {
  export function deflateRawSync(data: Uint8Array): Uint8Array;
}
declare module "node:fs" {
  export function readFileSync(path: string): Uint8Array;
  export function writeFileSync(path: string, data: string): void;
  export function existsSync(path: string): boolean;
}
declare module "node:fs/promises" {
  export function mkdtemp(prefix: string): Promise<string>;
  export function readFile(path: string, encoding: "utf8"): Promise<string>;
  export function rm(path: string, options: { recursive: boolean; force: boolean }): Promise<void>;
  export function writeFile(path: string, data: Uint8Array): Promise<void>;
}
declare module "node:child_process" {
  export function execFile(
    file: string,
    args: string[],
    options: { maxBuffer: number },
    callback: (error: Error | null, stdout: string, stderr: string) => void,
  ): void;
}
declare module "node:os" {
  export function tmpdir(): string;
  export function homedir(): string;
}
declare module "node:path" {
  export function basename(path: string): string;
  export function dirname(path: string): string;
  export function join(...parts: string[]): string;
}
declare module "node:url" {
  export function fileURLToPath(url: string): string;
}
declare const process: {
  argv: string[];
  env: Record<string, string | undefined>;
  exit(code: number): never;
};
