/**
 * Self-made .rbx fixture builder (tests only). Writes a minimal ZIP with
 * stored/deflate entries in the PROVISIONAL layout the importer accepts —
 * NOT a Studio-produced archive (official spec unreachable, ADR-0011).
 */
import { createHash } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { blake3Hex } from "./blake3.ts";
import { crc32 } from "./zip.ts";

export interface FixtureEntry {
  name: string;
  data: Uint8Array;
  deflate?: boolean;
}

export function buildZip(entries: FixtureEntry[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const encoder = new TextEncoder();
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const method = entry.deflate ? 8 : 0;
    const compressed = entry.deflate ? new Uint8Array(deflateRawSync(entry.data)) : entry.data;
    const crc = crc32(entry.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(8, method, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, compressed.length, true);
    local.setUint32(22, entry.data.length, true);
    local.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(local.buffer), name, compressed);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(10, method, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, compressed.length, true);
    cd.setUint32(24, entry.data.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + compressed.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, entries.length, true);
  eocd.setUint16(10, entries.length, true);
  eocd.setUint32(12, cdSize, true);
  eocd.setUint32(16, offset, true);
  const all = [...chunks, ...central, new Uint8Array(eocd.buffer)];
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
  let pos = 0;
  for (const c of all) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

export const FIXTURE_SCRIPT_SOURCE = 'print("halo dari arsip .rbx")\n';

/** Provisional-layout .rbx: manifest + instances.jsonl + script resource. */
export function buildRbxFixture(overrides: { scriptHash?: string; extraEntries?: FixtureEntry[] } = {}): Uint8Array {
  const encoder = new TextEncoder();
  const scriptBytes = encoder.encode(FIXTURE_SCRIPT_SOURCE);
  const sha = createHash("sha256").update(scriptBytes).digest("hex");
  const moduleBytes = encoder.encode("return {}\n");
  const blake = blake3Hex(moduleBytes, 16);
  const records = [
    { id: "game", className: "DataModel", name: "DataModel", parentId: null },
    { id: "game/workspace", className: "Workspace", name: "Workspace", parentId: "game" },
    {
      id: "game/workspace/baseplate",
      className: "Part",
      name: "Baseplate",
      parentId: "game/workspace",
      properties: {
        Anchored: true,
        Size: { $type: "Vector3", value: [64, 1, 64] },
        CFrame: { $type: "CFrame", value: { position: [0, 0, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
        Material: { $type: "Enum", value: { enum: "Material", name: "Grass" } },
      },
      attributes: { ScoreValue: 10 },
      tags: ["ground"],
    },
    { id: "game/serverscriptservice", className: "ServerScriptService", name: "ServerScriptService", parentId: "game" },
    {
      id: "game/serverscriptservice/main",
      className: "Script",
      name: "Main",
      parentId: "game/serverscriptservice",
      source: {
        $type: "Resource",
        path: "resources/main.luau",
        hash: overrides.scriptHash ?? sha,
        algorithm: "sha256",
      },
    },
    {
      id: "game/replicatedstorage",
      className: "ReplicatedStorage",
      name: "ReplicatedStorage",
      parentId: "game",
    },
    {
      id: "game/replicatedstorage/util",
      className: "ModuleScript",
      name: "Util",
      parentId: "game/replicatedstorage",
      source: { $type: "Resource", hash: blake, algorithm: "blake3-128" },
    },
  ];
  return buildZip([
    { name: "manifest.json", data: encoder.encode(JSON.stringify({ formatVersion: 1, gameName: "FixtureRbx" })) },
    {
      name: "instances.jsonl",
      data: encoder.encode(records.map((r) => JSON.stringify(r)).join("\n") + "\n"),
      deflate: true,
    },
    { name: "resources/main.luau", data: scriptBytes },
    { name: `resources/${blake}`, data: moduleBytes },
    ...(overrides.extraEntries ?? []),
  ]);
}
