/** Tipe publik bundleServer.mjs (tanpa @types/node, pola ADR-0011). */
export interface BundleMeta {
  place: string;
  bundleId: string;
  etag: string;
  bytes: number;
  sourceFingerprint?: string;
  exporterFingerprint?: string;
  exporterVersion?: string | null;
  exporterSnapshotDir?: string | null;
  gameName: string;
  instances: number;
  scripts: number;
  builtAt: string;
}

export interface BundleServerOptions {
  sourceDir: string;
  cacheDir: string;
  staticDir?: string | null;
  token?: string | null;
  maxBundleBytes?: number;
  buildTimeoutMs?: number;
  watchDebounceMs?: number;
  exporter?: ((
    inputPath: string, tmpOutPath: string,
    opts?: {
      exporterSnapshotPath: string | null;
      luneSnapshotPath: string | null;
      /** Snapshot immutable source; inputPath menunjuk ke sini. */
      sourceSnapshotPath: string;
    },
  ) => Promise<void>) | null;
  lunePath?: string;
  rojoPath?: string;
  saveBackRunner?: ((
    bundle: unknown,
    opts: {
      format: string;
      mode: string;
      originalBundle: unknown;
      sourcePath: string;
      expectedBundleId: string | null;
      expectedSourceSha256: string | null;
    },
  ) => Promise<{ bytes: Uint8Array; report: Record<string, unknown> }>) | null;
  maxSaveBackBodyBytes?: number;
  exporterPath?: string;
  exporterVersion?: string | null;
  exporterSnapshotDir?: string | null;
  logger?: (line: string) => void;
}

export interface BundleServer {
  build(place: string): Promise<BundleMeta>;
  listPlaces(): Promise<string[]>;
  readLatestMeta(place: string): Promise<BundleMeta | null>;
  listen(
    port?: number,
    host?: string,
    options?: { watchSource?: boolean },
  ): Promise<{ port: number }>;
  close(): Promise<void>;
}

export class BundleServerError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string);
}

export function createBundleServer(options: BundleServerOptions): BundleServer;
