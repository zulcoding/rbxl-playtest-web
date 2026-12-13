/**
 * CLI: .rbx -> playtest-bundle.json (ADR-0011, real spec layout).
 * Extracts the embedded Place.rbxl and runs the Lune exporter on it.
 * Usage: node --experimental-strip-types tools/rbx-import/cli.ts Game.rbx out.json
 *        [--deterministic] [--game-name Name] [--lune /path/to/lune]
 *
 * Arguments are validated strictly (see cliArgs.ts) before any file
 * is read or written: exactly <input> <output>, distinct paths,
 * option values never counted as positionals.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { parseRbxCliArgs, RBX_CLI_USAGE } from "./cliArgs.ts";
import { importRbx } from "./rbxImport.ts";

let parsed;
try {
  parsed = parseRbxCliArgs(process.argv.slice(2));
} catch (error) {
  console.error(`rbx-import: ${error instanceof Error ? error.message : String(error)}`);
  console.error(RBX_CLI_USAGE);
  process.exit(2);
}
const { input, output, deterministic, gameName, lunePath } = parsed;
const bundle = await importRbx(new Uint8Array(readFileSync(input)), {
  deterministic,
  sourceName: basename(input),
  ...(gameName ? { gameName } : {}),
  ...(lunePath ? { lunePath } : {}),
});
writeFileSync(output, JSON.stringify(bundle, null, 2) + "\n");
console.log(
  `rbx-import: ${bundle.instances.length} instances, ${bundle.scripts.length} scripts, ` +
    `${bundle.assets.length} assets, ${bundle.warnings?.length ?? 0} warnings -> ${output}`,
);
