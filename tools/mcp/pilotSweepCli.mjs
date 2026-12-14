import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { RoPlayMcpService, validateImageMetadata } from './roplayMcp.mjs';
import { buildManifest, evaluatePilot, PILOT_TARGETS, pilotShots, sweepManifest } from './pilotSweep.mjs';

async function main([command, bundleFile, manifestFile, outputDir, chromiumPath, ...extra]) {
  if (!bundleFile || !manifestFile || extra.length
    || !(command === 'manifest' && !outputDir || command === 'pilot' && outputDir)) {
    throw new Error('Usage: node tools/mcp/pilotSweepCli.mjs manifest BUNDLE MANIFEST\n'
      + '   or: node tools/mcp/pilotSweepCli.mjs pilot BUNDLE MANIFEST OUTPUT_DIR [CHROMIUM]');
  }
  const bytes = await readFile(bundleFile);
  const bundleSha256 = createHash('sha256').update(bytes).digest('hex');
  if (command === 'manifest') {
    const bundle = JSON.parse(bytes);
    const manifest = { schemaVersion: 1, bundleSha256, instanceCount: bundle.instances.length,
      pilot: buildManifest(bundle, PILOT_TARGETS) };
    let sweepError;
    try { manifest.sweep = sweepManifest(bundle); }
    catch (error) { sweepError = error; }
    if (sweepError) manifest.sweepError = sweepError.message;
    await mkdir(dirname(manifestFile), { recursive: true });
    await writeFile(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
    console.log(`Pilot: ${manifest.pilot.targets.length} targets, ${pilotShots(manifest.pilot).length} shots`);
    if (sweepError) throw sweepError;
    console.log(`Sweep: ${manifest.sweep.count} targets`);
    return;
  }

  const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
  if (manifest.schemaVersion !== 1 || manifest.bundleSha256 !== bundleSha256) {
    throw new Error('Frozen manifest version or bundle hash mismatch');
  }
  const service = new RoPlayMcpService({ bundleFile, outputDir, chromiumPath,
    captureTimeoutMs: 300_000, logger: (message) => console.error(message) });
  const start = performance.now();
  try {
    const [{ place }] = await service.configuredPlaces();
    const { structuredContent: batch, content } = await service.callTool('capture_batch', {
      place, shots: pilotShots(manifest.pilot),
    });
    if (batch.bundleHash !== bundleSha256) throw new Error('Captured bundle hash mismatch');
    const sheet = content.find((item) => item.type === 'image');
    if (!sheet) throw new Error('Missing contact sheet image');
    validateImageMetadata(batch.image, Buffer.from(sheet.data, 'base64'));
    const verdict = { ...evaluatePilot(batch.index, manifest.pilot), bundleSha256,
      elapsedMs: Math.round(performance.now() - start), batch };
    const path = join(dirname(batch.artifact.file), 'verdict.json');
    await writeFile(path, `${JSON.stringify(verdict, null, 2)}\n`);
    console.log(`${verdict.pass ? 'PASS' : 'FAIL'} in ${verdict.elapsedMs}ms\n${batch.artifact.file}\n${path}`);
    if (!verdict.pass) process.exitCode = 1;
  } finally {
    await service.close();
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
