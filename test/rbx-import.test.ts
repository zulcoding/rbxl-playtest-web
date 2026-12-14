import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PlaytestBundle } from "../src/bundle/validateBundle";
import { validateBundleSemantics } from "../src/bundle/validateBundle";
import { blake3Hex } from "../tools/rbx-import/blake3";
import {
  buildRbxFixture,
  buildZip,
  FIXTURE_ASSET_ID,
  FIXTURE_SCRIPT_SOURCE,
} from "../tools/rbx-import/makeFixture";
import { parseRbxCliArgs } from "../tools/rbx-import/cliArgs";
import {
  digestHex,
  importRbx,
  parseRbxArchive,
} from "../tools/rbx-import/rbxImport";

const placeBytes = new Uint8Array(
  readFileSync(new URL("../tools/rbx-import/fixture/Place.rbxl", import.meta.url).pathname),
);

function manifestLines(mutate: (lines: Record<string, unknown>[]) => void): string[] {
  const placeDigest = digestHex("sha256", placeBytes);
  const scriptDigest = digestHex("sha256", new TextEncoder().encode(FIXTURE_SCRIPT_SOURCE));
  const lines: Record<string, unknown>[] = [
    { kind: "header", version: 1, digestAlgorithm: "sha256" },
    { kind: "package", type: "place", place: "Place.rbxl" },
    { kind: "content", path: "Place.rbxl", objectDigest: placeDigest },
    { kind: "content", path: "scripts/Main.server.luau", objectDigest: scriptDigest },
    { kind: "content", path: "assets/poster.png", asset: { id: FIXTURE_ASSET_ID } },
  ];
  mutate(lines);
  return lines.map((l) => JSON.stringify(l));
}

describe("blake3 (hash verification primitive)", () => {
  it("matches known vectors incl. multi-chunk", () => {
    expect(blake3Hex(new Uint8Array(0))).toBe(
      "af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262",
    );
    expect(blake3Hex(new TextEncoder().encode("abc"))).toBe(
      "6437b3ac38465133ffb63b75273a8db548c558465d79db03fd359c6cd5bd9d85",
    );
    // Vektor resmi BLAKE3 (test_vectors.json, input i % 251):
    // len 1 dan len 1024 (batas satu chunk -> tree hashing),
    // independen dari implementasi kita (Dot T10 fold-in T11).
    const pattern = (n: number) =>
      Uint8Array.from({ length: n }, (_, i) => i % 251);
    expect(blake3Hex(pattern(1))).toBe(
      "2d3adedff11b61f14c886e35afa036736dcd87a74d27b5c1510225d0f592e213",
    );
    expect(blake3Hex(pattern(1024))).toBe(
      "42214739f095a406f3fc83deb889744ac00df831c10daa55189b5d121c855af7",
    );
    expect(blake3Hex(pattern(1024), 16)).toBe(
      "42214739f095a406f3fc83deb889744a",
    );
  });
});

describe(".rbx archive parsing (real spec, ADR-0011)", () => {
  it("parses manifest+objects, extracts embedded Place.rbxl, script + asset-only surfaced", () => {
    const parsed = parseRbxArchive(buildRbxFixture(placeBytes));
    expect(parsed.header).toEqual({ kind: "header", version: 1, digestAlgorithm: "sha256" });
    expect(parsed.pkg).toEqual({ kind: "package", type: "place", place: "Place.rbxl" });
    expect(parsed.placeBytes).toEqual(placeBytes);
    expect(parsed.scriptContents).toHaveLength(1);
    expect(parsed.scriptContents[0]?.source).toBe(FIXTURE_SCRIPT_SOURCE);
    expect(parsed.assetOnly).toHaveLength(1);
    expect(parsed.assetOnly[0]?.asset?.id).toBe(FIXTURE_ASSET_ID);
    const codes = parsed.warnings.map((w) => w.code);
    expect(codes).toContain("rbx-spec-assumptions");
    expect(codes).toContain("rbx-script-content");
    expect(codes).toContain("rbx-asset-placeholder");
  });

  it("accepts blake3-128 spelling and ZIP64 archives", () => {
    const blake = parseRbxArchive(buildRbxFixture(placeBytes, { digestAlgorithm: "BLAKE3-128" }));
    expect(blake.digestAlgorithm).toBe("blake3-128");
    expect(blake.placeBytes).toEqual(placeBytes);
    const zip64 = parseRbxArchive(buildRbxFixture(placeBytes, { zip64: true }));
    expect(zip64.placeBytes).toEqual(placeBytes);
  });

  it("rejects hash mismatch (tampered object bytes)", () => {
    const bad = buildRbxFixture(placeBytes, { tamperPlaceObject: true });
    expect(() => parseRbxArchive(bad)).toThrow(/hash mismatch/);
  });

  it("rejects path traversal in entries and content paths", () => {
    const evilEntry = buildRbxFixture(placeBytes, {
      extraEntries: [{ name: "../evil.luau", data: new TextEncoder().encode("x") }],
    });
    expect(() => parseRbxArchive(evilEntry)).toThrow(/path traversal/);
    const evilPath = buildRbxFixture(placeBytes, {
      manifestLines: manifestLines((lines) => {
        lines[3] = { ...lines[3], path: "../evil.luau" };
      }),
    });
    expect(() => parseRbxArchive(evilPath)).toThrow(/path traversal/);
  });

  it("rejects duplicate content paths", () => {
    const dup = buildRbxFixture(placeBytes, {
      manifestLines: manifestLines((lines) => {
        lines.push({ kind: "content", path: "Place.rbxl", asset: { id: 1 } });
      }),
    });
    expect(() => parseRbxArchive(dup)).toThrow(/duplicate content path/);
  });

  it("rejects missing manifest.jsonl (case-sensitive)", () => {
    expect(() => parseRbxArchive(buildRbxFixture(placeBytes, { omitManifest: true })))
      .toThrow(/missing required root entry 'manifest\.jsonl'/);
    const wrongCase = buildZip([
      { name: "Manifest.jsonl", data: new TextEncoder().encode("{}\n") },
    ]);
    expect(() => parseRbxArchive(wrongCase)).toThrow(/missing required root entry/);
  });

  it("rejects wrong record order (package first, duplicate header)", () => {
    const swapped = buildRbxFixture(placeBytes, {
      manifestLines: manifestLines((lines) => {
        [lines[0], lines[1]] = [lines[1]!, lines[0]!];
      }),
    });
    expect(() => parseRbxArchive(swapped)).toThrow(/first record must be the header/);
    const dupHeader = buildRbxFixture(placeBytes, {
      manifestLines: manifestLines((lines) => {
        lines.push({ kind: "header", version: 1, digestAlgorithm: "sha256" });
      }),
    });
    expect(() => parseRbxArchive(dupHeader)).toThrow(/duplicate\/out-of-order/);
  });

  it("rejects unknown digestAlgorithm and unsupported version", () => {
    const unknown = buildRbxFixture(placeBytes, { digestAlgorithm: "md5" });
    expect(() => parseRbxArchive(unknown)).toThrow(/unsupported digestAlgorithm 'md5'/);
    const v2 = buildRbxFixture(placeBytes, {
      manifestLines: manifestLines((lines) => {
        lines[0] = { ...lines[0], version: 2 };
      }),
    });
    expect(() => parseRbxArchive(v2)).toThrow(/unsupported .rbx manifest version '2'/);
  });

  it("enforces STORE (no compression)", () => {
    const deflated = buildRbxFixture(placeBytes, { deflateManifest: true });
    expect(() => parseRbxArchive(deflated)).toThrow(/requires STORE/);
  });

  it("rejects unknown entries, unreferenced objects, content without digest/asset, model packages", () => {
    const unknown = buildRbxFixture(placeBytes, {
      extraEntries: [{ name: "mystery.bin", data: new Uint8Array([1, 2, 3]) }],
    });
    expect(() => parseRbxArchive(unknown)).toThrow(/unknown .rbx entry/);
    const orphan = buildRbxFixture(placeBytes, {
      extraEntries: [{ name: `objects/${"0".repeat(64)}`, data: new Uint8Array([1]) }],
    });
    expect(() => parseRbxArchive(orphan)).toThrow(/unreferenced object/);
    const empty = buildRbxFixture(placeBytes, {
      manifestLines: manifestLines((lines) => {
        lines.push({ kind: "content", path: "nothing.txt" });
      }),
    });
    expect(() => parseRbxArchive(empty)).toThrow(/at least objectDigest or asset/);
    const model = buildRbxFixture(placeBytes, {
      manifestLines: manifestLines((lines) => {
        lines[1] = { kind: "package", type: "model" };
      }),
    });
    expect(() => parseRbxArchive(model)).toThrow(/model .rbx packages are not supported/);
  });
});

describe("manifest processing bounds + per-digest cache (Dot loop 1 B2)", () => {
  it("two script paths sharing one object are hashed/decoded once", () => {
    const shared = buildRbxFixture(placeBytes, {
      manifestLines: manifestLines((lines) => {
        lines.splice(4, 0, {
          kind: "content",
          path: "scripts/Copy.server.luau",
          objectDigest: (lines[3] as Record<string, unknown>).objectDigest,
        });
      }),
    });
    const parsed = parseRbxArchive(shared);
    expect(parsed.scriptContents).toHaveLength(2);
    expect(parsed.scriptContents[0]?.source).toBe(FIXTURE_SCRIPT_SOURCE);
    expect(parsed.scriptContents[1]?.source).toBe(FIXTURE_SCRIPT_SOURCE);
    // Place object + shared script object = 2 hashes, 1 script decode.
    expect(parsed.processingStats.hashVerifications).toBe(2);
    expect(parsed.processingStats.scriptDecodes).toBe(1);
    expect(parsed.processingStats.scriptTextBytes).toBe(
      new TextEncoder().encode(FIXTURE_SCRIPT_SOURCE).length,
    );
  });

  it("caps record count, manifest bytes, and total script text bytes", () => {
    const fixture = buildRbxFixture(placeBytes);
    expect(() => parseRbxArchive(fixture, { maxRecords: 4 })).toThrow(
      /record count 5 exceeds limit 4/,
    );
    expect(() => parseRbxArchive(fixture, { maxManifestBytes: 16 })).toThrow(
      /manifest\.jsonl size .* exceeds limit 16/,
    );
    expect(() => parseRbxArchive(fixture, { maxScriptTextBytes: 4 })).toThrow(
      /total script text .* exceeds limit 4/,
    );
  });
});

describe("zip metadata bounds (Dot loop 1 P2)", () => {
  function findCentral(bytes: Uint8Array): number {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i + 4 <= bytes.length; i++) {
      if (view.getUint32(i, true) === 0x02014b50) return i;
    }
    throw new Error("central directory not found in fixture");
  }

  it("rejects ZIP64 extra block shorter than its sentinel fields", () => {
    const bytes = buildRbxFixture(placeBytes, { zip64: true });
    const cd = findCentral(bytes);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const nameLen = view.getUint16(cd + 28, true);
    // Extra starts after name: tag(2) + length(2); shrink 24 -> 8.
    view.setUint16(cd + 46 + nameLen + 2, 8, true);
    expect(() => parseRbxArchive(bytes)).toThrow(/zip64 extra field: length 8 too short/);
  });

  it("rejects extra block length exceeding the extra field", () => {
    const bytes = buildRbxFixture(placeBytes, { zip64: true });
    const cd = findCentral(bytes);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const nameLen = view.getUint16(cd + 28, true);
    view.setUint16(cd + 46 + nameLen + 2, 0xfff0, true);
    expect(() => parseRbxArchive(bytes)).toThrow(/exceeds extra field bounds/);
  });

  it("rejects central-directory name/comment lengths beyond CD bounds", () => {
    const badComment = buildRbxFixture(placeBytes);
    const cd1 = findCentral(badComment);
    new DataView(badComment.buffer, badComment.byteOffset, badComment.byteLength)
      .setUint16(cd1 + 32, 0xfff0, true);
    expect(() => parseRbxArchive(badComment)).toThrow(/central directory bounds at entry 0/);
    const badName = buildRbxFixture(placeBytes);
    const cd2 = findCentral(badName);
    new DataView(badName.buffer, badName.byteOffset, badName.byteLength)
      .setUint16(cd2 + 28, 0xfff0, true);
    expect(() => parseRbxArchive(badName)).toThrow(/central directory bounds at entry 0/);
  });
});

describe("CLI argument parsing (Dot loop 1 B1)", () => {
  it("option values are never positional; exactly input+output, distinct", () => {
    expect(parseRbxCliArgs(["sample.rbx", "out.json", "--game-name", "Demo"])).toEqual({
      input: "sample.rbx",
      output: "out.json",
      deterministic: false,
      gameName: "Demo",
    });
    expect(
      parseRbxCliArgs(["--game-name", "Demo", "sample.rbx", "--deterministic", "out.json"]),
    ).toMatchObject({ input: "sample.rbx", output: "out.json", deterministic: true });
    // The Dot repro: missing output must not promote "Demo" to output.
    expect(() => parseRbxCliArgs(["sample.rbx", "--game-name", "Demo"])).toThrow(
      /exactly 2 positional/,
    );
    expect(() => parseRbxCliArgs(["a.rbx", "b.json", "c.json"])).toThrow(/exactly 2 positional/);
    expect(() => parseRbxCliArgs(["same.rbx", "./same.rbx"])).toThrow(/distinct paths/);
    expect(() => parseRbxCliArgs(["a.rbx", "b.json", "--game-name"])).toThrow(/requires a value/);
    expect(() => parseRbxCliArgs(["a.rbx", "b.json", "--bogus"])).toThrow(/unknown option/);
  });

  it("incomplete CLI invocation fails before writing any file (no 'Demo' file)", () => {
    const dir = mkdtempSync(join(tmpdir(), "rbx-cli-"));
    writeFileSync(join(dir, "sample.rbx"), buildRbxFixture(placeBytes));
    const cli = new URL("../tools/rbx-import/cli.ts", import.meta.url).pathname;
    let status = 0;
    try {
      execFileSync(
        process.execPath,
        ["--experimental-strip-types", cli, "sample.rbx", "--game-name", "Demo"],
        { cwd: dir, stdio: "pipe" },
      );
    } catch (error) {
      status = (error as { status?: number }).status ?? -1;
    }
    expect(status).toBe(2);
    expect(existsSync(join(dir, "Demo"))).toBe(false);
    // Same input/output: rejected before read/write, input untouched.
    const before = readFileSync(join(dir, "sample.rbx"));
    let status2 = 0;
    try {
      execFileSync(
        process.execPath,
        ["--experimental-strip-types", cli, "sample.rbx", "sample.rbx"],
        { cwd: dir, stdio: "pipe" },
      );
    } catch (error) {
      status2 = (error as { status?: number }).status ?? -1;
    }
    expect(status2).toBe(2);
    expect(readFileSync(join(dir, "sample.rbx"))).toEqual(before);
    // Spawn dua proses node; timeout longgar untuk host sibuk (T11).
  }, 60_000);
});

describe(".rbx import -> bundle (Lune exporter path)", () => {
  it("merges archive warnings + placeholder asset into exporter bundle", async () => {
    let exportedPlace: Uint8Array | undefined;
    const bundle = await importRbx(buildRbxFixture(placeBytes), {
      sourceName: "Fixture.rbx",
      runExporter: async (bytes) => {
        exportedPlace = bytes;
        const fake: PlaytestBundle = {
          schemaVersion: 1,
          meta: {
            gameName: "RbxFixture",
            exportedAt: "1970-01-01T00:00:00.000Z",
            exporterVersion: "lune-exporter-test",
          },
          instances: [{ id: "game", className: "DataModel", name: "DataModel", parentId: null }],
          scripts: [],
          assets: [],
          warnings: [],
        };
        return fake;
      },
    });
    expect(exportedPlace).toEqual(placeBytes);
    expect(validateBundleSemantics(bundle)).toEqual([]);
    expect(bundle.meta.sourceRbxl).toBe("Fixture.rbx");
    expect(bundle.meta.exporterVersion).toContain("+rbx-import-");
    expect(bundle.assets).toEqual([{ assetId: String(FIXTURE_ASSET_ID), placeholder: true }]);
    expect(bundle.warnings?.map((w) => w.code)).toContain("rbx-asset-placeholder");
  });

  // Real Lune E2E: CI memasang Lune ter-pin (ROPLAY_REQUIRE_NATIVE
  // membuat skip jadi gagal bila binary hilang).
  const lunePath = process.env.LUNE_PATH
    ?? join(homedir(), "workspace/tools/rojo-lune/lune");
  if (process.env.ROPLAY_REQUIRE_NATIVE === "1"
    && !existsSync(lunePath)) {
    throw new Error(`ROPLAY_REQUIRE_NATIVE=1 tapi Lune tidak ada: ${lunePath}`);
  }
  it.skipIf(!existsSync(lunePath))(
    "real Lune exporter on embedded Place.rbxl produces the place bundle",
    async () => {
      const bundle = await importRbx(buildRbxFixture(placeBytes), {
        deterministic: true,
        gameName: "RbxFixture",
        sourceName: "Fixture.rbx",
        lunePath,
      });
      expect(validateBundleSemantics(bundle)).toEqual([]);
      expect(bundle.instances).toHaveLength(6);
      expect(bundle.scripts).toHaveLength(1);
      expect(bundle.scripts[0]?.source).toContain("halo dari Place.rbxl");
      expect(bundle.assets).toContainEqual({
        assetId: String(FIXTURE_ASSET_ID),
        placeholder: true,
      });
    },
    30_000,
  );
});
