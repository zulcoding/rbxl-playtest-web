// cli.mjs — export bundle edit jadi .rbxl/.rbx terverifikasi (S4).
//
// Usage:
//   node tools/save-back/cli.mjs <bundle.json> <out.rbxl|out.rbx>
//     [--project-dir <dir>] [--rojo <path>] [--lune <path>]
//
// --project-dir mempertahankan proyek Rojo file-first hasil
// serialisasi (default: temp dir yang dibersihkan). Laporan
// round-trip dicetak JSON; verifikasi gagal = exit 1 + daftar
// beda, file output tidak ditulis. Tanpa auto-publish.

import { readFile, writeFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { exportBundle, SaveBackError } from './saveBack.mjs';

const args = process.argv.slice(2);
const positional = [];
const opts = {};
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--project-dir' || arg === '--rojo' || arg === '--lune') {
    i += 1;
    if (i >= args.length) {
      console.error(`${arg} butuh nilai`);
      process.exit(2);
    }
    opts[arg.slice(2)] = args[i];
  } else if (arg === '--help' || arg === '-h') {
    console.log('usage: node tools/save-back/cli.mjs <bundle.json> '
      + '<out.rbxl|out.rbx> [--project-dir <dir>] [--rojo <path>] '
      + '[--lune <path>]');
    process.exit(0);
  } else if (arg.startsWith('--')) {
    console.error(`argumen tidak dikenal: ${arg}`);
    process.exit(2);
  } else {
    positional.push(arg);
  }
}
const [bundlePath, outPath] = positional;
const format = extname(outPath ?? '').slice(1).toLowerCase();
if (!bundlePath || !outPath || (format !== 'rbxl' && format !== 'rbx')) {
  console.error('wajib: <bundle.json> <out.rbxl|out.rbx>');
  process.exit(2);
}

try {
  const bundle = JSON.parse(await readFile(bundlePath, 'utf8'));
  const { bytes, report } = await exportBundle(bundle, {
    format,
    ...(opts['project-dir'] ? { projectDir: opts['project-dir'] } : {}),
    ...(opts.rojo ? { rojoPath: opts.rojo } : {}),
    ...(opts.lune ? { lunePath: opts.lune } : {}),
  });
  await writeFile(outPath, bytes);
  console.log(JSON.stringify({ ...report, out: outPath }, null, 2));
} catch (error) {
  if (error instanceof SaveBackError && error.report) {
    console.error(JSON.stringify(
      { error: error.code, message: error.message, ...error.report },
      null, 2));
  } else {
    console.error(error instanceof Error ? error.message : String(error));
  }
  process.exit(1);
}
