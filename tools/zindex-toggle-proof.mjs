#!/usr/bin/env node
/**
 * Bukti browser slice55 r2 (Dot PR127 R1 P2): toggle
 * ZIndexBehavior Sibling<->Global saat mengetik di TextBox
 * bersarang ClearTextOnFocus tidak boleh memancarkan
 * FocusLost/Focused sintetis atau menghapus draft.
 * Pakai: npm run proof:zindex-toggle
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { findChromium } from './mcp/roplayMcp.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const chromium = findChromium();
if (!chromium) {
  console.error('Chromium tidak ditemukan (ROPLAY_MCP_CHROMIUM)');
  process.exit(2);
}

const outDir = await mkdtemp(join(tmpdir(), 'roplay-zindex-toggle-'));
try {
  await build({
    configFile: false,
    root,
    logLevel: 'warn',
    build: {
      outDir,
      emptyOutDir: true,
      lib: {
        entry: resolve(
          root, 'tools/fixtures/zindex-toggle-proof-entry.ts'),
        formats: ['iife'],
        name: 'ZIndexToggleProof',
        fileName: () => 'proof.js',
      },
    },
  });
  const js = await readFile(join(outDir, 'proof.js'), 'utf8');
  const html = '<!doctype html><meta charset="utf-8">'
    + '<body style="margin:0"><script>'
    + js.replaceAll('</script', '<\\/script')
    + '</script></body>';
  const htmlPath = join(outDir, 'proof.html');
  await writeFile(htmlPath, html);
  const dom = execFileSync(chromium, [
    '--headless', '--disable-gpu', '--no-sandbox',
    '--window-size=820,640', '--virtual-time-budget=5000',
    '--dump-dom', `file://${htmlPath}`,
  ], { encoding: 'utf8', timeout: 60_000 });
  const match = dom.match(/<pre id="result">([^<]+)<\/pre>/);
  if (!match) throw new Error('result JSON tidak ada di dump-dom');
  const result = JSON.parse(match[1]
    .replaceAll('&quot;', '"').replaceAll('&amp;', '&'));
  console.log(JSON.stringify(result, null, 2));

  const failures = [];
  const check = (name, ok) => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
    if (!ok) failures.push(name);
  };
  const sameEvents = (a, b) =>
    JSON.stringify(a.events) === JSON.stringify(b.events);
  const preserved = (m) => m.value === 'draft!'
    && m.selectionStart === 1 && m.selectionEnd === 4
    && m.selectionDirection === 'backward'
    && m.activeIsEditor === true;
  check('fokus pertama ClearTextOnFocus mengosongkan awal',
    result.afterFocus.value === ''
      && result.afterFocus.activeIsEditor === true);
  check('mengetik draft + seleksi backward tercatat',
    preserved(result.typing)
      && result.typing.wrapperParent === 'plain');
  check('toggle Sibling->Global: wrapper ke akar ScreenGui',
    result.toGlobal.wrapperParent === 'gui');
  check('toggle ke Global tanpa event sintetis, draft/'
    + 'seleksi/fokus bertahan',
    sameEvents(result.toGlobal, result.typing)
      && preserved(result.toGlobal));
  check('toggle Global->Sibling: wrapper kembali ke plain',
    result.toSibling.wrapperParent === 'plain');
  check('toggle ke Sibling tanpa event sintetis, draft/'
    + 'seleksi/fokus bertahan',
    sameEvents(result.toSibling, result.typing)
      && preserved(result.toSibling));
  check('blur nyata sesudah toggle = satu FocusLost draft',
    result.afterRealBlur.events.length
        === result.typing.events.length + 1
      && JSON.stringify(result.afterRealBlur.events.at(-1))
        === JSON.stringify(['focusLost', 'draft!']));
  if (failures.length > 0) {
    console.error(`GAGAL: ${failures.join('; ')}`);
    process.exit(1);
  }
  console.log('zindex-toggle proof OK');
} finally {
  await rm(outDir, { recursive: true, force: true });
}
