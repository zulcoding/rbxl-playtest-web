import type { Server } from 'node:http';

export const MCP_PROTOCOL_VERSIONS: string[];
export const CAPTURE_DEFAULT: { width: number; height: number; quality: number };
export const CAPTURE_HI_RES: { width: number; height: number; quality: number };
export const TOOL_DEFINITIONS: Array<Record<string, unknown>>;
export class McpToolError extends Error {}
export function redactLogText(text: string, secrets?: Array<string | null>): string;
export function makePingImage(options?: {
  code?: string; colorIndex?: number;
}): {
  png: Buffer; code: string; colorName: string;
  width: number; height: number;
};
export function bundleSummary(
  bundle: unknown, bundleHash: string | null,
): Record<string, unknown>;
export function cameraPresets(bundle: unknown): Array<Record<string, unknown>>;
export function findChromium(explicit?: string | null): string | null;

export interface RoPlayMcpOptions {
  bundleDir?: string | null;
  bundleFile?: string | null;
  sourceDir?: string | null;
  serverUrl?: string | null;
  serverToken?: string | null;
  staticDir?: string;
  outputDir?: string;
  chromiumPath?: string | null;
  idleTtlMs?: number;
  captureTimeoutMs?: number;
  cdpTimeoutMs?: number;
  fetchImpl?: (url: string, init?: unknown) => Promise<unknown>;
  cdpClientFactory?: (url: string) => Record<string, unknown>;
  pingCode?: string | null;
  pingColorIndex?: number | null;
  logger?: (line: string) => void;
}

export class CdpClient {
  constructor(wsUrl: string, options?: { timeoutMs?: number });
  closed: boolean;
  send(
    method: string, params?: Record<string, unknown>, timeoutMs?: number,
    options?: { fatalTimeout?: boolean },
  ): Promise<Record<string, unknown>>;
  evaluate(
    expression: string, timeoutMs?: number,
    options?: { fatalTimeout?: boolean },
  ): Promise<unknown>;
  close(): void;
}

export class CapturePool {
  constructor(options: RoPlayMcpOptions & Record<string, unknown>);
  warmPlaces(): Array<Record<string, unknown>>;
  close(): Promise<void>;
}

export class RoPlayMcpService {
  constructor(options?: RoPlayMcpOptions);
  pool: CapturePool;
  callTool(name: string, args?: unknown): Promise<{
    content: Array<Record<string, unknown>>;
    structuredContent: Record<string, unknown>;
    isError: boolean;
  }>;
  handleMessage(message: unknown): Promise<Record<string, unknown> | null>;
  close(): Promise<void>;
}

export function createHttpServer(
  service: RoPlayMcpService,
  options?: { secretPath?: string | null; maxBodyBytes?: number },
): Server;
