/**
 * Strict argument parsing for the .rbx importer CLI (ADR-0011).
 *
 * Option values are consumed as values, never mistaken for positional
 * paths: `cli.ts sample.rbx --game-name Demo` has ONE positional
 * (sample.rbx) and must fail for missing output instead of treating
 * "Demo" as the output file. Exactly two positionals (input, output)
 * are required, they must be distinct paths, and every validation
 * here runs before any file is read or written.
 */
import { resolve } from "node:path";

export interface RbxCliArgs {
  input: string;
  output: string;
  deterministic: boolean;
  gameName?: string;
  lunePath?: string;
}

export const RBX_CLI_USAGE =
  "usage: cli.ts <input.rbx> <output.json> [--deterministic] [--game-name Name] [--lune path]";

const VALUE_OPTIONS = new Map<string, "gameName" | "lunePath">([
  ["--game-name", "gameName"],
  ["--lune", "lunePath"],
]);

export function parseRbxCliArgs(args: string[]): RbxCliArgs {
  const positional: string[] = [];
  const values: Partial<Record<"gameName" | "lunePath", string>> = {};
  let deterministic = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--deterministic") {
      if (deterministic) throw new Error("duplicate option --deterministic");
      deterministic = true;
      continue;
    }
    const valueKey = VALUE_OPTIONS.get(arg);
    if (valueKey) {
      if (values[valueKey] !== undefined) {
        throw new Error(`duplicate option ${arg}`);
      }
      const value = args[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`option ${arg} requires a value`);
      }
      values[valueKey] = value;
      i++; // consume the value; it is never a positional path
      continue;
    }
    if (arg.startsWith("--")) {
      throw new Error(`unknown option '${arg}'`);
    }
    positional.push(arg);
  }

  if (positional.length !== 2) {
    throw new Error(
      `expected exactly 2 positional arguments <input.rbx> <output.json>, got ${positional.length}`,
    );
  }
  const [input, output] = positional as [string, string];
  if (resolve(input) === resolve(output)) {
    throw new Error(
      `input and output must be distinct paths (both resolve to '${resolve(input)}')`,
    );
  }
  return {
    input,
    output,
    deterministic,
    ...(values.gameName !== undefined ? { gameName: values.gameName } : {}),
    ...(values.lunePath !== undefined ? { lunePath: values.lunePath } : {}),
  };
}
