// cli.mjs — jalankan RoPlay bundle server (issue #25).
//
// Usage:
//   ROPLAY_TOKEN=... node tools/server/cli.mjs --source <dir-game> \
//     [--cache <dir>] [--port 8787] [--host 127.0.0.1] \
//     [--static dist] [--lune /path/to/lune] [--build <place>] [--no-watch]
//
// Token dibaca dari env ROPLAY_TOKEN (bukan argumen, supaya tidak
// bocor lewat daftar proses). Tanpa token API terbuka — hanya aman
// di loopback/jaringan internal tepercaya. Player: buka
// http://127.0.0.1:8787/?place=<NamaPlace> (static dist disajikan
// server yang sama, fetch latest + SSE hot-reload same-origin).

import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createBundleServer } from './bundleServer.mjs';

const args = process.argv.slice(2);
const opts = {
  source: null,
  cache: '.roplay-cache',
  port: 8787,
  host: '127.0.0.1',
  staticDir: 'dist',
  lune: process.env.LUNE_BIN ?? 'lune',
  rojo: process.env.ROJO_BIN ?? 'rojo',
  build: null,
  watch: true,
  snapshotDir: process.env.ROPLAY_EXPORTER_SNAPSHOT_DIR ?? null,
};
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  const next = () => {
    i += 1;
    if (i >= args.length) throw new Error(`${arg} butuh nilai`);
    return args[i];
  };
  if (arg === '--source') opts.source = next();
  else if (arg === '--cache') opts.cache = next();
  else if (arg === '--port') opts.port = Number(next());
  else if (arg === '--host') opts.host = next();
  else if (arg === '--static') opts.staticDir = next();
  else if (arg === '--no-static') opts.staticDir = null;
  else if (arg === '--lune') opts.lune = next();
  else if (arg === '--rojo') opts.rojo = next();
  else if (arg === '--build') opts.build = next();
  else if (arg === '--snapshot-dir') opts.snapshotDir = next();
  else if (arg === '--no-watch') opts.watch = false;
  else if (arg === '--help' || arg === '-h') {
    console.log('usage: node tools/server/cli.mjs --source <dir-game> [--cache <dir>] [--port 8787] [--host 127.0.0.1] [--static dist|--no-static] [--lune <path>] [--rojo <path>] [--build <place>] [--snapshot-dir <dir-exec>] [--no-watch]');
    process.exit(0);
  } else {
    console.error(`argumen tidak dikenal: ${arg}`);
    process.exit(2);
  }
}
if (!opts.source || !Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) {
  console.error('wajib: --source <dir-game> dan --port valid');
  process.exit(2);
}
if (opts.staticDir && !existsSync(join(resolve(opts.staticDir), 'index.html'))) {
  console.error(`static ${opts.staticDir} belum ada index.html — jalankan npm run build dulu, atau --no-static`);
  process.exit(2);
}

const app = createBundleServer({
  sourceDir: resolve(opts.source),
  cacheDir: resolve(opts.cache),
  staticDir: opts.staticDir ? resolve(opts.staticDir) : null,
  token: process.env.ROPLAY_TOKEN ?? null,
  lunePath: opts.lune,
  rojoPath: opts.rojo,
  exporterSnapshotDir: opts.snapshotDir ? resolve(opts.snapshotDir) : null,
  logger: (line) => console.log(`[roplay-server] ${line}`),
});
const address = await app.listen(opts.port, opts.host, { watchSource: opts.watch });
console.log(
  `[roplay-server] http://${opts.host}:${address.port} source=${resolve(opts.source)} `
  + `watch=${opts.watch} auth=${process.env.ROPLAY_TOKEN ? 'token' : 'off (loopback/internal saja)'}`,
);
console.log(`[roplay-server] places: ${(await app.listPlaces()).join(', ') || '(kosong)'}`);
if (opts.build) {
  const meta = await app.build(opts.build);
  console.log(`[roplay-server] build ${opts.build} -> ${meta.bundleId.slice(0, 12)}`);
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    await app.close();
    process.exit(0);
  });
}
