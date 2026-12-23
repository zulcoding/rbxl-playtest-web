#!/usr/bin/env node
/** Audit mutasi checkpoint: satu edit sementara per run Vitest. */
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  rmdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const runner = 'tools/checkpoint-runner.mjs';
const judge = 'tools/checkpoint-judge.mjs';
const manifest = [
  {
    label: 'runner-skip-walk-baseline-tracker', file: runner,
    find: 'const walkStart = tracker.note(await state())?.position',
    replace: 'const walkStart = (await state())?.position',
  },
  {
    label: 'runner-skip-walk-stop-tracker', file: runner,
    find: "const walked = tracker.note(\n    await waitFor('walk stop', (s) => s.grounded, 60_000));",
    replace: "const walked = await waitFor('walk stop', (s) => s.grounded, 60_000);",
  },
  {
    label: 'runner-skip-landed-tracker', file: runner,
    find: "const landed = tracker.note(\n    await waitFor('landed', (s) => s.grounded, 60_000));",
    replace: "const landed = await waitFor('landed', (s) => s.grounded, 60_000);",
  },
  {
    label: 'runner-skip-jump-polling-tracker', file: runner,
    find: 'const s = tracker.note(await state().catch(() => null));',
    replace: 'const s = await state().catch(() => null);',
  },
  // Kontrol yang sudah tertangkap pada slice107.
  {
    label: 'judge-target-prefix', file: judge,
    find: 'lastDispatchedPromptId === targetId',
    replace: "typeof lastDispatchedPromptId === 'string' && targetId.startsWith(lastDispatchedPromptId)",
  },
  {
    label: 'judge-census-reject-equal', file: judge,
    find: 'census.enabled > census.total',
    replace: 'census.enabled >= census.total',
  },
  {
    label: 'runner-skip-before-tracker', file: runner,
    find: 'const before = tracker.note(await state());',
    replace: 'const before = await state();',
  },
];
const specs = ['test/checkpoint-runner.test.ts', 'test/hud-prompt-proof.test.ts'];

/** Manifest memakai path relatif POSIX tanpa traversal atau drive Windows. */
export function resolveTargetPath(root, file) {
  if (typeof file !== 'string' || /[\\:\x00-\x1f]/.test(file)
    || file.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error(`path target tidak aman: ${file}`);
  }
  return resolve(root, file);
}

export function validateManifest(entries) {
  if (!Array.isArray(entries) || entries.length === 0) throw new Error('manifest kosong');
  const labels = new Set();
  for (const mutant of entries) {
    if (!mutant || typeof mutant.label !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(mutant.label)
      || labels.has(mutant.label) || typeof mutant.find !== 'string' || !mutant.find
      || typeof mutant.replace !== 'string' || mutant.find === mutant.replace) {
      throw new Error(`entri manifest tidak valid: ${mutant?.label}`);
    }
    resolveTargetPath('.', mutant.file);
    labels.add(mutant.label);
  }
}

/** Mengganti literal, termasuk bila replacement berisi $& atau kosong. */
export function applyMutant(source, { label, find, replace }) {
  const start = source.indexOf(find);
  // Mulai dari +1 agar duplikat yang tumpang tindih juga ditolak.
  if (!find || start === -1 || source.indexOf(find, start + 1) !== -1) {
    throw new Error(`${label}: find wajib muncul tepat sekali`);
  }
  return source.slice(0, start) + replace + source.slice(start + find.length);
}

function git(root, ...args) {
  return execFileSync('git', ['--literal-pathspecs', '-C', root, ...args], { encoding: 'utf8' });
}

function safeTarget(root, file) {
  const path = resolveTargetPath(root, file);
  const info = lstatSync(path);
  // Jangan menulis lewat symlink (termasuk parent) atau hard link.
  if (!info.isFile() || info.nlink !== 1 || realpathSync(path) !== path) {
    throw new Error(`target bukan file reguler tunggal di repo: ${file}`);
  }
  return path;
}

function cleanTarget(root, file) {
  const path = safeTarget(root, file);
  // H = tracked normal (bukan skip-worktree/assume-unchanged).
  if (git(root, 'ls-files', '-v', '-z', '--', file) !== `H ${file}\0`
    || git(root, 'status', '--porcelain=v1', '-z', '--', file)) {
    throw new Error(`target harus tracked dan bersih di index/worktree: ${file}`);
  }
  return path;
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function parseVitestReport(report) {
  const { success, numPassedTests: passed, numFailedTests: failed, numTotalTests: total } = report ?? {};
  if (![passed, failed, total].every((count) => Number.isSafeInteger(count) && count >= 0)
    || passed + failed > total) {
    throw new Error('jumlah tes pada laporan Vitest tidak konsisten');
  }
  if (success !== (failed === 0)) {
    throw new Error('success pada laporan Vitest tidak cocok dengan jumlah tes gagal');
  }
  return { passed, failed, total };
}

const formatTestCounts = ({ passed, failed, total }) => `${passed} lulus, ${failed} gagal, ${total} total`;

async function runTests(root, reportPath, signal) {
  signal.throwIfAborted();
  rmSync(reportPath, { force: true });
  const code = await new Promise((done, fail) => {
    const child = spawn(process.execPath, [
      'node_modules/vitest/vitest.mjs', 'run', ...specs,
      '--reporter=json', `--outputFile=${reportPath}`,
    ], { cwd: root, signal, timeout: 120_000, killSignal: 'SIGKILL', stdio: ['ignore', 'ignore', 'inherit'] });
    let error;
    child.on('error', (err) => { error = err; });
    child.once('close', (status, killedBy) => {
      if (error || killedBy) fail(error ?? new Error(`Vitest dihentikan: ${killedBy}`));
      else done(status);
    });
  });
  signal.throwIfAborted();
  // Exit 1 saja juga bisa berarti startup/collection error. Wajib ada
  // hasil tes dari kedua file sebelum mengklasifikasikan mutan.
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  const counts = parseVitestReport(report);
  if (!specs.every((spec) => report.testResults?.some((file) =>
    file.name === resolve(root, spec) && !file.message
    && file.assertionResults?.some(({ status }) => status === 'passed' || status === 'failed')))) {
    throw new Error('laporan Vitest tidak lengkap atau file tes gagal dimuat');
  }
  if (code === (counts.failed === 0 ? 0 : 1)) return counts;
  throw new Error(`exit Vitest ${code} tidak cocok dengan hasil tes`);
}

async function runMutation(root, { file, original, mutated }, run) {
  const path = cleanTarget(root, file);
  const hash = sha256(original);
  if (sha256(readFileSync(path)) !== hash) throw new Error(`target berubah sejak preflight: ${file}`);
  try {
    writeFileSync(path, mutated);
    return await run();
  } finally {
    // Byte asli, bukan hasil re-encode atau checkout dari Git.
    writeFileSync(safeTarget(root, file), original);
    if (sha256(readFileSync(path)) !== hash) throw new Error(`verifikasi pemulihan gagal: ${file}`);
  }
}

async function main(args) {
  const counts = { KILLED: 0, SURVIVED: 0, ERROR: 0 };
  const controller = new AbortController();
  const stop = (name) => controller.abort(new Error(`batch dihentikan: ${name}`));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  let lock, temp, phase = 'preflight';
  const reportError = (error) => {
    counts.ERROR++;
    console.error(`ERROR ${phase}: ${error.message}`);
  };
  try {
    if (args.length !== 0 && !(args.length === 2 && args[0] === '--only')) {
      throw new Error('pakai: node tools/mutation-batch.mjs [--only label]');
    }
    validateManifest(manifest);
    const entries = args.length ? manifest.filter(({ label }) => label === args[1]) : manifest;
    if (!entries.length) throw new Error(`label tidak dikenal: ${args[1]}`);
    const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
    const lockPath = git(root, 'rev-parse', '--path-format=absolute', '--git-path', 'roplay-mutation-batch.lock').trimEnd();
    mkdirSync(lockPath); // Per worktree: dua batch tidak boleh saling menimpa.
    lock = lockPath;
    const plans = entries.map((mutant) => {
      phase = mutant.label;
      const original = readFileSync(cleanTarget(root, mutant.file));
      const source = original.toString('utf8');
      if (!Buffer.from(source).equals(original)) throw new Error('target bukan UTF-8 valid');
      return { ...mutant, original, mutated: applyMutant(source, mutant) };
    });
    phase = 'baseline';
    temp = mkdtempSync(join(tmpdir(), 'roplay-mutation-'));
    const run = () => runTests(root, join(temp, 'vitest.json'), controller.signal);
    const baseline = await run();
    if (baseline.failed) throw new Error(`tes gagal tanpa mutasi (${formatTestCounts(baseline)})`);
    console.log(`Baseline: ${formatTestCounts(baseline)}`);
    for (const plan of plans) {
      phase = plan.label;
      controller.signal.throwIfAborted();
      const result = await runMutation(root, plan, run);
      const verdict = result.failed ? 'KILLED' : 'SURVIVED';
      counts[verdict]++;
      console.log(`${verdict} ${plan.label} (${formatTestCounts(result)})`);
    }
  } catch (error) {
    reportError(error);
  } finally {
    phase = 'cleanup';
    try { if (temp) rmSync(temp, { recursive: true, force: true }); } catch (error) { reportError(error); }
    try { if (lock) rmdirSync(lock); } catch (error) { reportError(error); }
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
  console.log(`Summary: ${counts.KILLED} KILLED, ${counts.SURVIVED} SURVIVED, ${counts.ERROR} ERROR`);
  return counts.SURVIVED || counts.ERROR ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = await main(process.argv.slice(2));
}
