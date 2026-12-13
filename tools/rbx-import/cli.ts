/**
 * CLI: .rbx -> playtest-bundle.json (ADR-0011, real spec layout).
 * Extracts the embedded Place.rbxl and runs the Lune exporter on it.
 * Usage: node --experimental-strip-types tools/rbx-import/cli.ts Game.rbx out.json
 *        [--deterministic] [--game-name Name] [--lune /path/to/lune]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { importRbx } from "./rbxImport.ts";

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith("--"));
const [input, output] = positional;
if (!input || !output) {
  console.error(
    "usage: cli.ts <input.rbx> <output.json> [--deterministic] [--game-name Name] [--lune path]",
  );
  process.exit(2);
}
const flagValue = (flag: string): string | undefined => {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : undefined;
};
const gameName = flagValue("--game-name");
const lunePath = flagValue("--lune");
const bundle = await importRbx(new Uint8Array(readFileSync(input)), {
  deterministic: args.includes("--deterministic"),
  sourceName: basename(input),
  ...(gameName ? { gameName } : {}),
  ...(lunePath ? { lunePath } : {}),
});
writeFileSync(output, JSON.stringify(bundle, null, 2) + "\n");
console.log(
  `rbx-import: ${bundle.instances.length} instances, ${bundle.scripts.length} scripts, ` +
    `${bundle.assets.length} assets, ${bundle.warnings?.length ?? 0} warnings -> ${output}`,
);
