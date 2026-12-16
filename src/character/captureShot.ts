import type { BundleInstance } from '../bundle/validateBundle';
import { resolveCaptureTarget, type CaptureOptions } from './captureModes';
import { serializeShots } from './shotQueue';

export type CameraSpec = CaptureOptions & {
  position: [number, number, number]; lookAt: [number, number, number];
  fov?: number; shadows?: boolean;
};
export type FrameOptions = CaptureOptions & {
  azimuthDeg?: number; elevationDeg?: number; margin?: number;
  fov?: number; shadows?: boolean;
};

export function createCaptureEntrypoints<State extends Record<string, unknown>>(deps: {
  applySpec(spec: CameraSpec): void;
  waitReady(signal: AbortSignal): Promise<void>;
  render(): void;
  captureState(): State;
  instances: BundleInstance[];
  deadlineMs?: number;
  absoluteDeadlineMs?: number;
  // Jam monotonik bersama antrean (default performance.now di shotQueue);
  // dapat diinjeksi agar tes memajukan waktu tanpa mendispatch timer.
  now?: () => number;
}) {
  const { instances } = deps;
  const setCamera = serializeShots(async (spec: CameraSpec, context) => {
    // Cek elapsed di setiap batas: sebelum mutasi, sesudah applySpec
    // (stall sinkron), sesudah readiness (timer tertunda di belakang
    // continuation), sesudah render (stall sinkron renderer), dan
    // sesudah captureState sebelum sukses dikembalikan.
    context.assertCurrent();
    deps.applySpec(spec);
    context.assertCurrent();
    await deps.waitReady(context.signal);
    context.assertCurrent();
    deps.render();
    context.assertCurrent();
    const state = deps.captureState();
    context.assertCurrent();
    return state;
  }, deps.deadlineMs, deps.absoluteDeadlineMs, deps.now);
  return {
    setCamera,
    frameNode: async (instanceId: string, options: FrameOptions = {}) => {
      const byId = new Map(instances.map((i) => [i.id, i]));
      const root = resolveCaptureTarget(instances, instanceId);
      const children = new Map<string | null, typeof instances>();
      for (const inst of instances) {
        const list = children.get(inst.parentId) ?? [];
        list.push(inst);
        children.set(inst.parentId, list);
      }
      const stack = [root];
      const seen = new Set<string>();
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      while (stack.length && seen.size < 5000) {
        const inst = stack.pop()!;
        if (seen.has(inst.id)) continue;
        seen.add(inst.id);
        const pos = (inst.properties?.CFrame as {
          value?: { position?: number[] };
        } | undefined)?.value?.position;
        const size = (inst.properties?.Size as {
          value?: number[];
        } | undefined)?.value ?? [0, 0, 0];
        const rotation = (inst.properties?.CFrame as {
          value?: { rotation?: number[] };
        } | undefined)?.value?.rotation
          ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
        if (pos) {
          for (let a = 0; a < 3; a++) {
            const extent = (
              Math.abs(rotation[a * 3] ?? 0) * Math.abs(size[0] ?? 0)
              + Math.abs(rotation[a * 3 + 1] ?? 0) * Math.abs(size[1] ?? 0)
              + Math.abs(rotation[a * 3 + 2] ?? 0) * Math.abs(size[2] ?? 0)
            ) / 2;
            min[a] = Math.min(min[a]!, pos[a]! - extent);
            max[a] = Math.max(max[a]!, pos[a]! + extent);
          }
        }
        stack.push(...(children.get(inst.id) ?? []));
      }
      if (!Number.isFinite(min[0])) {
        // GUI tanpa CFrame: bounds dari Adornee Ref subtree, lalu
        // ancestor berposisi terdekat (Billboard di bawah Part).
        const extra: typeof instances = [];
        for (const id of seen) {
          const ref = (byId.get(id)?.properties?.Adornee as {
            value?: string | null;
          } | undefined)?.value;
          const adornee = ref ? byId.get(ref) : undefined;
          if (adornee) extra.push(adornee);
        }
        let cursor = root.parentId ? byId.get(root.parentId) : undefined;
        while (cursor && !extra.length) {
          const pos = (cursor.properties?.CFrame as {
            value?: { position?: number[] };
          } | undefined)?.value?.position;
          if (pos) extra.push(cursor);
          cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
        }
        const extraStack = [...extra];
        const extraSeen = new Set<string>();
        while (extraStack.length && extraSeen.size < 5000) {
          const inst = extraStack.pop()!;
          if (extraSeen.has(inst.id)) continue;
          extraSeen.add(inst.id);
          const pos = (inst.properties?.CFrame as {
            value?: { position?: number[] };
          } | undefined)?.value?.position;
          const size = (inst.properties?.Size as {
            value?: number[];
          } | undefined)?.value ?? [0, 0, 0];
          const rotation = (inst.properties?.CFrame as {
            value?: { rotation?: number[] };
          } | undefined)?.value?.rotation
            ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
          if (pos) {
            for (let a = 0; a < 3; a++) {
              const extent = (
                Math.abs(rotation[a * 3] ?? 0) * Math.abs(size[0] ?? 0)
                + Math.abs(rotation[a * 3 + 1] ?? 0) * Math.abs(size[1] ?? 0)
                + Math.abs(rotation[a * 3 + 2] ?? 0) * Math.abs(size[2] ?? 0)
              ) / 2;
              min[a] = Math.min(min[a]!, pos[a]! - extent);
              max[a] = Math.max(max[a]!, pos[a]! + extent);
            }
          }
          extraStack.push(...(children.get(inst.id) ?? []));
        }
      }
      if (!Number.isFinite(min[0])) {
        throw new Error(`frameNode tanpa posisi: ${instanceId}`);
      }
      const center = min.map((v, a) => (v + max[a]!) / 2) as
        [number, number, number];
      const span = Math.max(
        max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!, 8);
      const azimuth = (options.azimuthDeg ?? 0) * Math.PI / 180;
      const elevation = (options.elevationDeg ?? 28) * Math.PI / 180;
      const distance = span * (options.margin ?? 1.7);
      const position: [number, number, number] = [
        center[0] + Math.sin(azimuth) * Math.cos(elevation) * distance,
        center[1] + Math.sin(elevation) * distance,
        center[2] + Math.cos(azimuth) * Math.cos(elevation) * distance,
      ];
      return {
        ...await setCamera({
          ...options, position, lookAt: center, targetPath: root.id,
        }),
        framed: {
          id: root.id, name: root.name, className: root.className,
          descendantCount: seen.size, bounds: { min, max },
        },
      };
    },
  };
}
