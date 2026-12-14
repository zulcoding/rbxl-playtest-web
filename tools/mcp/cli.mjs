#!/usr/bin/env node
// cli.mjs — RoPlay MCP read-only (ADR-0032).
//
// Stdio lokal (default):
//   npm run build
//   node tools/mcp/cli.mjs --bundle-dir <dir-bundle-json> --static dist
//
// Streamable HTTP untuk custom connector Gemini (di belakang HTTPS
// reverse proxy; secret path dari env, tidak pernah di-log):
//   ROPLAY_MCP_SECRET_PATH=<path-rahasia> \
//   node tools/mcp/cli.mjs --http --host 127.0.0.1 --port 8790 \
//     --server-url http://127.0.0.1:8787 --static dist
//
// Sumber bundle operator saja (tool tidak menerima path/URL):
//   --bundle-file <file.json> | --bundle-dir <dir> |
//   --server-url <bundle-server> | --source-dir <dir-rbxl>
import { createInterface } from 'node:readline';
import {
  createHttpServer, redactLogText, RoPlayMcpService,
} from './roplayMcp.mjs';

const args = process.argv.slice(2);
const envMs = (name) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
};
const opts = {
  http: false, host: '127.0.0.1', port: 8790,
  bundleDir: process.env.ROPLAY_MCP_BUNDLE_DIR ?? null,
  bundleFile: process.env.ROPLAY_MCP_BUNDLE_FILE ?? null,
  sourceDir: process.env.ROPLAY_MCP_SOURCE_DIR ?? null,
  serverUrl: process.env.ROPLAY_MCP_SERVER_URL ?? null,
  serverToken: process.env.ROPLAY_TOKEN ?? null,
  staticDir: process.env.ROPLAY_MCP_STATIC_DIR ?? 'dist',
  outputDir: process.env.ROPLAY_MCP_OUTPUT_DIR ?? '.roplay-mcp/captures',
  chromiumPath: process.env.ROPLAY_MCP_CHROMIUM ?? null,
  // Host deploy SwiftShader lambat: capture deadline bisa dinaikkan
  // operator tanpa ubah kode (default service 120 detik).
  buildSha: process.env.ROPLAY_BUILD_SHA ?? null,
  captureTimeoutMs: envMs('ROPLAY_MCP_CAPTURE_TIMEOUT_MS'),
  cdpTimeoutMs: envMs('ROPLAY_MCP_CDP_TIMEOUT_MS'),
};
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  const next = () => {
    i++;
    if (i >= args.length) throw new Error(`${arg} butuh nilai`);
    return args[i];
  };
  if (arg === '--http') opts.http = true;
  else if (arg === '--host') opts.host = next();
  else if (arg === '--port') opts.port = Number(next());
  else if (arg === '--bundle-dir') opts.bundleDir = next();
  else if (arg === '--bundle-file') opts.bundleFile = next();
  else if (arg === '--source-dir') opts.sourceDir = next();
  else if (arg === '--server-url') opts.serverUrl = next();
  else if (arg === '--static') opts.staticDir = next();
  else if (arg === '--output') opts.outputDir = next();
  else if (arg === '--chromium') opts.chromiumPath = next();
  else if (arg === '--help' || arg === '-h') {
    console.log('usage: node tools/mcp/cli.mjs [--bundle-dir DIR|--bundle-file FILE|--server-url URL] [--static dist] [--output DIR] [--http --host 127.0.0.1 --port 8790]');
    process.exit(0);
  } else {
    console.error(`argumen tidak dikenal: ${arg}`);
    process.exit(2);
  }
}
if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) {
  console.error('--port tidak valid');
  process.exit(2);
}
const secretPath = process.env.ROPLAY_MCP_SECRET_PATH ?? null;
const loopback = ['127.0.0.1', 'localhost', '::1'].includes(opts.host);
if (opts.http && !loopback && (!secretPath || secretPath.length < 32)) {
  console.error(
    'HTTP non-loopback wajib ROPLAY_MCP_SECRET_PATH >=32 karakter '
    + '(di belakang HTTPS reverse proxy; log proxy wajib redact /mcp/*)');
  process.exit(2);
}

const service = new RoPlayMcpService({
  ...opts,
  logger: (line) => console.error(
    `[roplay-mcp] ${redactLogText(line, [secretPath, opts.serverToken])}`),
});

async function shutdown() {
  await service.close().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

if (opts.http) {
  const server = createHttpServer(service, { secretPath });
  await new Promise((resolvePromise) => {
    server.listen(opts.port, opts.host, resolvePromise);
  });
  console.error(
    `[roplay-mcp] http ${opts.host}:${server.address().port} `
    + `secretPath=${secretPath ? 'on' : 'off (loopback saja)'} readOnly=true`);
} else {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      process.stdout.write(`${JSON.stringify({
        jsonrpc: '2.0', id: null,
        error: { code: -32700, message: 'Parse error' },
      })}\n`);
      continue;
    }
    const response = await service.handleMessage(message);
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
  }
  await service.close();
}
