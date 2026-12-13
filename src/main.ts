import { ProxyRenderer } from './render/ProxyRenderer';
import type { PlaytestBundle } from './bundle/validateBundle';
import fixtureBundle from '../test/fixtures/renderer-fixture-bundle.json';
import starObjUrl from '../test/fixtures/assets-local/star.obj?url';

/**
 * T04 demo: render the explicit-CFrame renderer fixture bundle.
 * Counts + warnings surfaced in panel (never silent), mirrored to
 * console.warn. body[data-ready=1] once local meshes settled.
 */
const viewEl = document.querySelector<HTMLDivElement>('#view');
const panelEl = document.querySelector<HTMLDivElement>('#panel');
if (!viewEl || !panelEl) throw new Error('#view/#panel tidak ditemukan');

const assetUrls: Record<string, string> = { 'assets-local/star.obj': starObjUrl };
const renderer = new ProxyRenderer(viewEl);
const bundle = fixtureBundle as unknown as PlaytestBundle;

try {
  const report = await renderer.loadBundle(bundle, {
    resolveAssetUrl: (localPath) => assetUrls[localPath] ?? localPath,
  });
  renderer.start();
  panelEl.textContent = [
    `bundle: ${bundle.meta.gameName} — ${report.total} instance`,
    `rendered ${report.rendered} · fallback ${report.fallback} · non-rendered ${report.nonRendered}`,
    `shapes: ${report.shapesUsed.join(', ')}`,
    `materials (${report.materialsUsed.length}): ${report.materialsUsed.join(', ')}`,
    `local meshes loaded: ${report.localMeshesLoaded}`,
    `warnings (${report.warnings.length}):`,
    ...report.warnings.map((w) => `  [${w.code}] ${w.instanceId ?? '-'}: ${w.detail}`),
  ].join('\n');
  for (const w of report.warnings) console.warn(`[renderer:${w.code}] ${w.instanceId ?? '-'}: ${w.detail}`);
  document.body.dataset.ready = '1';
} catch (err) {
  panelEl.textContent = `ERROR: ${err instanceof Error ? err.message : String(err)}`;
  document.body.dataset.ready = 'error';
  throw err;
}
