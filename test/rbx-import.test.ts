import { describe, expect, it } from "vitest";
import { validateBundleSemantics } from "../src/bundle/validateBundle";
import { blake3Hex } from "../tools/rbx-import/blake3";
import { buildRbxFixture, buildZip, FIXTURE_SCRIPT_SOURCE } from "../tools/rbx-import/makeFixture";
import { importRbx } from "../tools/rbx-import/rbxImport";

describe("blake3 (hash verification primitive)", () => {
  it("matches known vectors incl. multi-chunk", () => {
    expect(blake3Hex(new Uint8Array(0))).toBe(
      "af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262",
    );
    expect(blake3Hex(new TextEncoder().encode("abc"))).toBe(
      "6437b3ac38465133ffb63b75273a8db548c558465d79db03fd359c6cd5bd9d85",
    );
    // Multi-chunk (>1024 bytes) runs and is deterministic; exact official
    // vector not asserted (not verified from a primary source here).
    const input = Uint8Array.from({ length: 5000 }, (_, i) => i % 251);
    expect(blake3Hex(input, 16)).toHaveLength(32);
    expect(blake3Hex(input, 16)).toBe(blake3Hex(input, 16));
  });
});

describe(".rbx importer (provisional layout, ADR-0011)", () => {
  it("parses fixture -> schema-shaped bundle, script sources resolved", () => {
    const bundle = importRbx(buildRbxFixture(), { deterministic: true, sourceName: "Fixture.rbx" });
    expect(bundle.schemaVersion).toBe(1);
    expect(bundle.meta.gameName).toBe("FixtureRbx");
    expect(bundle.instances).toHaveLength(7);
    expect(validateBundleSemantics(bundle)).toEqual([]);
    const server = bundle.scripts.find((s) => s.runContext === "server");
    expect(server?.source).toBe(FIXTURE_SCRIPT_SOURCE);
    const module = bundle.scripts.find((s) => s.runContext === "module");
    expect(module?.source).toBe("return {}\n"); // BLAKE3-128 hash-addressed
    const baseplate = bundle.instances.find((i) => i.name === "Baseplate");
    expect(baseplate?.properties?.["Size"]).toEqual({ $type: "Vector3", value: [64, 1, 64] });
    expect(baseplate?.attributes?.["ScoreValue"]).toBe(10);
    expect(bundle.warnings?.map((w) => w.code)).toContain("rbx-spec-provisional");
  });

  it("rejects hash mismatch", () => {
    const bad = buildRbxFixture({ scriptHash: "0".repeat(64) });
    expect(() => importRbx(bad)).toThrow(/hash mismatch/);
  });

  it("rejects path traversal entries", () => {
    const evil = buildRbxFixture({
      extraEntries: [{ name: "../evil.luau", data: new TextEncoder().encode("x") }],
    });
    expect(() => importRbx(evil)).toThrow(/path traversal/);
  });

  it("rejects unknown/unreferenced entries instead of dropping them", () => {
    const extra = buildRbxFixture({
      extraEntries: [{ name: "mystery.bin", data: new Uint8Array([1, 2, 3]) }],
    });
    expect(() => importRbx(extra)).toThrow(/unknown\/unreferenced/);
  });

  it("rejects unsupported format version", () => {
    const encoder = new TextEncoder();
    const zip = buildZip([
      { name: "manifest.json", data: encoder.encode(JSON.stringify({ formatVersion: 99 })) },
      {
        name: "instances.jsonl",
        data: encoder.encode(JSON.stringify({ id: "game", className: "DataModel", name: "DataModel", parentId: null })),
      },
    ]);
    expect(() => importRbx(zip)).toThrow(/unsupported .rbx format version/);
  });

  it("rejects archives without JSONL instance records", () => {
    const zip = buildZip([{ name: "manifest.json", data: new TextEncoder().encode("{}") }]);
    expect(() => importRbx(zip)).toThrow(/no .jsonl/);
  });
});
