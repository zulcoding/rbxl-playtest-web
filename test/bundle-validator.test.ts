import { describe, expect, it } from "vitest";
import validMinimal from "../schemas/fixtures/valid-minimal.json";
import duplicateId from "../schemas/fixtures/semantic-duplicate-id.json";
import parentCycle from "../schemas/fixtures/semantic-parent-cycle.json";
import selfParent from "../schemas/fixtures/semantic-self-parent.json";
import danglingParent from "../schemas/fixtures/semantic-dangling-parent.json";
import refMissing from "../schemas/fixtures/semantic-ref-missing.json";
import scriptTargetMissing from "../schemas/fixtures/semantic-script-target-missing.json";
import spikeGameBundle from "./fixtures/spikegame-bundle.json";
import edgeCasesBundle from "./fixtures/exporter-edge-cases-bundle.json";
import {
  validateBundleSemantics,
  type PlaytestBundle,
} from "../src/bundle/validateBundle";

function load(bundle: unknown): PlaytestBundle {
  // Deep copy so tests can mutate without touching the imported fixture.
  return JSON.parse(JSON.stringify(bundle)) as PlaytestBundle;
}

describe("bundle semantic validation (T03)", () => {
  it("accepts the schema valid-minimal fixture", () => {
    expect(
      validateBundleSemantics(load(validMinimal)),
    ).toEqual([]);
  });

  // Each negative fixture is schema-valid (CI python check proves it)
  // but semantically invalid; rejection must name the offending id.
  const negatives: Array<[string, unknown, string]> = [
    ["semantic-duplicate-id.json", duplicateId, "duplicate instance id 'part-1'"],
    ["semantic-parent-cycle.json", parentCycle, "parent cycle detected at instance"],
    ["semantic-self-parent.json", selfParent, "parent cycle detected at instance 'part-1'"],
    [
      "semantic-dangling-parent.json",
      danglingParent,
      "instance 'part-1' has dangling parentId 'no-such-id'",
    ],
    [
      "semantic-ref-missing.json",
      refMissing,
      "property 'Target' of instance 'part-1' references missing instance 'ghost-id'",
    ],
    [
      "semantic-script-target-missing.json",
      scriptTargetMissing,
      "scripts[].instanceId 'ghost-script' has no target instance",
    ],
  ];
  for (const [file, fixture, expected] of negatives) {
    it(`rejects ${file} naming the id`, () => {
      const errors = validateBundleSemantics(load(fixture));
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.join("\n")).toContain(expected);
    });
  }

  it("rejects placeholder rule violations (Dot PR#1 P3 fold-in)", () => {
    const bundle = load(validMinimal);
    bundle.assets = [
      { assetId: "rbxassetid://1", placeholder: true, localPath: "x.png" },
      { assetId: "rbxassetid://2", placeholder: false },
    ];
    const errors = validateBundleSemantics(bundle).join("\n");
    expect(errors).toContain(
      "asset 'rbxassetid://1' placeholder=true must not carry localPath",
    );
    expect(errors).toContain(
      "asset 'rbxassetid://2' placeholder=false requires non-empty localPath",
    );
  });
});

describe("exported SpikeGame bundle fixture (T03 gate, Lune run locally)", () => {
  const bundle = load(spikeGameBundle);
  const byId = new Map(bundle.instances.map((i) => [i.id, i]));

  it("is semantically valid with the full hierarchy", () => {
    expect(validateBundleSemantics(bundle)).toEqual([]);
    // DataModel root + 19 descendants from the preflight probe.
    expect(bundle.instances).toHaveLength(20);
    const classes = new Set(bundle.instances.map((i) => i.className));
    for (const cls of [
      "Workspace",
      "Part",
      "SpawnLocation",
      "ProximityPrompt",
      "RemoteEvent",
      "ScreenGui",
      "TextLabel",
      "UICorner",
      "ObjectValue",
      "WeldConstraint",
      "Script",
      "LocalScript",
    ]) {
      expect(classes.has(cls), cls).toBe(true);
    }
  });

  it("carries CFrame, attributes, tags and the ObjectValue Ref", () => {
    const coinPad = byId.get("game/workspace/coinpad");
    expect(coinPad?.attributes).toEqual({ PadName: "CoinPad", ScoreValue: 10 });
    expect(coinPad?.tags).toEqual(["Interactable", "SpikeCoin"]);
    const cframe = coinPad?.properties?.CFrame as {
      $type: string;
      value: { position: number[]; rotation: number[] };
    };
    expect(cframe.$type).toBe("CFrame");
    expect(cframe.value.position).toHaveLength(3);
    expect(cframe.value.rotation).toHaveLength(9);
    expect(byId.get("game/workspace/targetref")?.properties?.Value).toEqual({
      $type: "Ref",
      value: "game/workspace/coinpad",
    });
  });

  it("carries both script sources with run contexts", () => {
    expect(bundle.scripts).toHaveLength(2);
    const server = bundle.scripts.find((s) => s.runContext === "server");
    const client = bundle.scripts.find((s) => s.runContext === "client");
    expect(server?.source).toContain("ProximityPrompt");
    expect(client?.source).toContain("OnClientEvent");
    expect(server?.source.length).toBeGreaterThan(100);
  });

  it("records the cut-list WeldConstraint in warnings, never silently", () => {
    const codes = (bundle.warnings ?? []).map((w) => w.code);
    expect(codes).toContain("unsupported-class");
    const weld = bundle.warnings?.find((w) => w.code === "unsupported-class");
    expect(weld?.instanceId).toBe(
      "game/workspace/signpost/signboard/boardweld",
    );
    // Honest placement warning: Rojo authored Position, Lune cannot
    // read BasePart.Position, CFrame exported as stored (ADR-0004).
    expect(codes).toContain("cframe-position-unverified");
  });

  it("is deterministic-shaped: sorted keys, pinned exportedAt", () => {
    expect(bundle.meta.exportedAt).toBe("1970-01-01T00:00:00Z");
    const assertSorted = (value: unknown): void => {
      if (Array.isArray(value)) {
        value.forEach(assertSorted);
      } else if (value && typeof value === "object") {
        const keys = Object.keys(value);
        expect(keys).toEqual([...keys].sort());
        Object.values(value).forEach(assertSorted);
      }
    };
    assertSorted(bundle);
  });
});

// Dot PR #4 fix loop 1: exported locally by tools/exporter/
// test-exporter.luau --write-fixture (Lune not in CI, ADR-0004);
// CI covers the stored shape here + schema validation in ci.yml.
describe("exporter edge-case bundle fixture (Dot PR#4 loop 1)", () => {
  const bundle = load(edgeCasesBundle);
  const byId = new Map(bundle.instances.map((i) => [i.id, i]));

  it("is semantically valid; Part/Part/Part-2 siblings get distinct ids", () => {
    expect(validateBundleSemantics(bundle)).toEqual([]);
    const ids = bundle.instances.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(byId.get("game/workspace/part")?.attributes?.Marker).toBe("first");
    expect(byId.get("game/workspace/part-2")?.attributes?.Marker).toBe("second");
    expect(byId.get("game/workspace/part-2-2")?.attributes?.Marker).toBe("dash");
  });

  it("ObjectValue Refs resolve to the correct sibling each", () => {
    expect(byId.get("game/workspace/reffirst")?.properties?.Value).toEqual({
      $type: "Ref",
      value: "game/workspace/part",
    });
    expect(byId.get("game/workspace/refsecond")?.properties?.Value).toEqual({
      $type: "Ref",
      value: "game/workspace/part-2",
    });
    expect(byId.get("game/workspace/refdash")?.properties?.Value).toEqual({
      $type: "Ref",
      value: "game/workspace/part-2-2",
    });
  });

  it("marker-named attributes survive verbatim, not null/array", () => {
    expect(byId.get("game/workspace/attrholder")?.attributes).toEqual({
      Normal: "keep",
      __isArray: true,
      __isNull: true,
      items: 7,
    });
  });
});
