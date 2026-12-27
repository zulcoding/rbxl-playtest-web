#!/usr/bin/env node
/**
 * Launcher lokal slice118: mainkan playtest-bundle.json hasil
 * exporter sendiri tanpa deploy. Bundle disajikan read-only di
 * /local-bundle.json dari path yang diberikan; server hanya
 * bind 127.0.0.1.
 * Pakai: npm run play:local -- <path/playtest-bundle.json> [--port N]
 *        npm run play:local -- <path> --check   (validasi saja)
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateBundleSemantics }
  from '../src/bundle/validateBundle.ts';

export function parseArgs(argv) {
  let bundlePath = null;
  let port = 5173;
  let checkOnly = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--check') checkOnly = true;
    else if (arg === '--port') {
      port = Number(argv[++i]);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error('--port harus integer 0-65535');
      }
    } else if (arg.startsWith('--')) {
      throw new Error(`opsi tidak dikenal: ${arg}`);
    } else if (bundlePath === null) bundlePath = arg;
    else throw new Error(`argumen berlebih: ${arg}`);
  }
  if (!bundlePath) {
    throw new Error(
      'usage: npm run play:local -- <path/playtest-bundle.json> '
      + '[--port N] [--check]');
  }
  return { bundlePath, port, checkOnly };
}

export function validateBundle(bundle) {
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
    throw new Error('bundle bukan objek JSON');
  }
  if (bundle.schemaVersion !== 1) {
    throw new Error(
      `schemaVersion bundle harus 1, dapat ${bundle.schemaVersion}`);
  }
  if (!Array.isArray(bundle.instances) || bundle.instances.length === 0) {
    throw new Error('bundle.instances harus array tidak kosong');
  }
  if (!Array.isArray(bundle.scripts)) {
    throw new Error('bundle.scripts harus array');
  }
  if (!Array.isArray(bundle.assets)) {
    throw new Error('bundle.assets harus array');
  }
  if (!bundle.meta || typeof bundle.meta !== 'object'
    || typeof bundle.meta.gameName !== 'string') {
    throw new Error('bundle.meta.gameName harus string');
  }
  const ids = new Set();
  for (const inst of bundle.instances) {
    if (!inst || typeof inst.id !== 'string'
      || typeof inst.className !== 'string'
      || typeof inst.name !== 'string'
      || (inst.parentId !== null && typeof inst.parentId !== 'string')) {
      throw new Error('instance bundle tidak valid (id/className/name/parentId)');
    }
    if (ids.has(inst.id)) {
      throw new Error(`duplicate instance id '${inst.id}'`);
    }
    ids.add(inst.id);
  }
  for (const inst of bundle.instances) {
    if (inst.parentId !== null && !ids.has(inst.parentId)) {
      throw new Error(
        `instance '${inst.id}' references missing parent '${inst.parentId}'`);
    }
  }
  for (const asset of bundle.assets) {
    if (!asset || typeof asset !== 'object'
      || typeof asset.assetId !== 'string'
      || typeof asset.placeholder !== 'boolean') {
      throw new Error('asset bundle tidak valid (assetId/placeholder)');
    }
  }
  const parentOf = new Map(
    bundle.instances.map((i) => [i.id, i.parentId]));
  for (const inst of bundle.instances) {
    const seen = new Set();
    let cur = inst.id;
    while (cur !== null) {
      if (seen.has(cur)) {
        throw new Error(`parent cycle at instance '${cur}'`);
      }
      seen.add(cur);
      cur = parentOf.get(cur) ?? null;
    }
  }
  for (const script of bundle.scripts) {
    if (!script || typeof script.instanceId !== 'string'
      || typeof script.source !== 'string'
      || !['server', 'client', 'module'].includes(script.runContext)) {
      throw new Error('script bundle tidak valid (instanceId/source/runContext)');
    }
    if (!ids.has(script.instanceId)) {
      throw new Error(
        `script references missing instance '${script.instanceId}'`);
    }
  }
  if (bundle.warnings !== undefined) {
    if (!Array.isArray(bundle.warnings) || bundle.warnings.some(
      (w) => !w || typeof w !== 'object'
        || typeof w.code !== 'string' || typeof w.detail !== 'string'
        || (w.instanceId !== null && typeof w.instanceId !== 'string'))) {
      throw new Error('bundle.warnings harus array {code,detail,instanceId}');
    }
  }
  if (bundle.terrainProxy !== undefined
    && bundle.terrainProxy !== null
    && typeof bundle.terrainProxy !== 'object') {
    throw new Error('bundle.terrainProxy harus objek atau null');
  }
  // Semantik player yang sama persis (duplicate script, ref,
  // cycle, aset) supaya --check tidak beda dari runtime.
  const semanticErrors = validateBundleSemantics(bundle);
  if (semanticErrors.length > 0) {
    throw new Error(`bundle ditolak player: ${semanticErrors.join('; ')}`);
  }
  return {
    instances: bundle.instances.length,
    scripts: bundle.scripts.length,
    gameName: bundle.meta?.gameName ?? null,
  };
}

export async function loadBundle(bundlePath) {
  const text = await readFile(resolve(bundlePath), 'utf8');
  let bundle;
  try { bundle = JSON.parse(text); } catch (e) {
    throw new Error(`bundle bukan JSON valid: ${e.message}`);
  }
  return { bundle, summary: validateBundle(bundle) };
}

async function main() {
  const { bundlePath, port, checkOnly } = parseArgs(process.argv.slice(2));
  const absPath = resolve(bundlePath);
  const { summary } = await loadBundle(absPath);
  console.log(
    `bundle OK: ${summary.gameName ?? '(tanpa nama)'} — `
    + `${summary.instances} instance, ${summary.scripts} script`);
  if (checkOnly) return;
  const { createServer } = await import('vite');
  const root = fileURLToPath(new URL('..', import.meta.url));
  const server = await createServer({
    root,
    server: { host: '127.0.0.1', port, strictPort: false },
    plugins: [{
      name: 'roplay-local-bundle',
      configureServer(viteServer) {
        viteServer.middlewares.use('/local-bundle.json',
          async (req, res) => {
            try {
              // Baca ulang tiap request: export ulang langsung
              // terlihat sesudah reload, tanpa restart launcher.
              const { bundle } = await loadBundle(absPath);
              res.setHeader('content-type', 'application/json');
              res.setHeader('cache-control', 'no-store');
              res.end(JSON.stringify(bundle));
            } catch (e) {
              res.statusCode = 500;
              res.end(JSON.stringify({ error: String(e.message ?? e) }));
            }
          });
      },
    }],
  });
  await server.listen();
  const address = server.httpServer.address();
  console.log(
    `RoPlay lokal: http://127.0.0.1:${address.port}/`
    + '?bundle=/local-bundle.json');
  console.log('Ctrl+C untuk berhenti.');
}

if (process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(String(e.message ?? e));
    process.exit(2);
  });
}
