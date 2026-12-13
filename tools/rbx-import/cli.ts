/**
 * CLI: .rbx -> playtest-bundle.json (ADR-0011, provisional layout).
 * Usage: node --experimental-strip-types tools/rbx-import/cli.ts Game.rbx out.json [--deterministic] [--game-name Name]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { importRbx } from "./rbxImport.ts";

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith("--"));
const [input, output] = positional;
if (!input || !output) {
  console.error("usage: cli.ts <input.rbx> <output.json> [--deterministic] [--game-name Name]");
  process.exit(2);
}
const gameNameIdx = args.indexOf("--game-name");
const bundle = importRbx(new Uint8Array(readFileSync(input)), {
  deterministic: args.includes("--deterministic"),
  sourceName: basename(input),
  ...(gameNameIdx >= 0 && args[gameNameIdx + 1] ? { gameName: args[gameNameIdx + 1] } : {}),
});
writeFileSync(output, JSON.stringify(bundle, null, 2) + "\n");
console.log(
  `rbx-import: ${bundle.instances.length} instances, ${bundle.scripts.length} scripts, ` +
    `${bundle.assets.length} assets, ${bundle.warnings?.length ?? 0} warnings -> ${output}`,
);
