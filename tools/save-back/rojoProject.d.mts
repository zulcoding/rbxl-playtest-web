/** Tipe publik rojoProject.mjs (tanpa @types/node, pola ADR-0011). */
import type { PlaytestBundle } from '../../src/bundle/validateBundle';

export interface RojoProjectResult {
  files: Map<string, string>;
  manifest: {
    version: 1;
    gameName: string;
    scripts: { rojoId: string; instanceId: string; file: string }[];
    renames: { rojoId: string; name: string }[];
    stripAttributes: { rojoId: string; names: string[] }[];
  };
  warnings: { code: string; detail: string }[];
}

export function encodeRojoProperty(value: unknown, where: string): unknown;
export function encodeRojoAttribute(value: unknown, where: string): unknown;
export function validateSaveBackBundle(
  bundle: PlaytestBundle,
  limits?: { maxInstances?: number; maxScriptBytes?: number },
): { byId: Map<string, unknown>; root: unknown };
export function bundleToRojoProject(
  bundle: PlaytestBundle,
): RojoProjectResult;
export function canonicalProperties(inst: {
  className: string;
  properties?: Record<string, unknown>;
}): Record<string, unknown>;
export function classPropertyDefault(
  className: string, property: string,
): unknown;
export function compareBundles(
  expected: PlaytestBundle,
  actual: PlaytestBundle,
  options?: {
    /** 'lossy' (default, download Rojo): terrainProxy hilang =
     *  warning. 'strict' (save file asli): mismatch = error. */
    terrainProxy?: 'lossy' | 'strict';
  },
): { errors: string[]; warnings: string[] };
