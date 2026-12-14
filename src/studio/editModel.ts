import type {
  BundleInstance,
  PlaytestBundle,
} from '../bundle/validateBundle';
import {
  readPartTransform, snapTransform,
  type PartTransform, type SnapConfig, type UDim2Tuple,
} from './gizmo';

/**
 * S1 studio edit model (issue #21): logika murni di atas clone
 * bundle. State Edit tidak pernah dibagi dengan Play — playBundle()
 * mengembalikan deep clone, mutasi runtime Luau/bridge di clone
 * itu tidak bisa mengotori bundle edit, collider, atau undo stack.
 * Undo/redo snapshot bundle edit (cap 50), deterministik, tanpa DOM.
 */

export const STUDIO_UNDO_CAP = 50;

/** Kelas yang bisa dibuat dari Explorer S1 (Instance.new). */
export const CREATABLE_CLASSES = [
  'Part', 'WedgePart', 'CornerWedgePart', 'TrussPart', 'Model',
  'Folder', 'SpawnLocation', 'ProximityPrompt', 'Script',
  'LocalScript', 'ModuleScript', 'RemoteEvent', 'TextLabel',
  'TextButton', 'Frame', 'PointLight', 'Humanoid',
] as const;

const clone = <T>(value: T): T => structuredClone(value);

export interface StudioState {
  bundle: PlaytestBundle;
  selectedId: string | null;
  undo: PlaytestBundle[];
  redo: PlaytestBundle[];
}

function defaultProperties(className: string): Record<string, unknown> {
  const part = {
    Anchored: true,
    CFrame: {
      $type: 'CFrame',
      value: { position: [0, 3, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
    },
    Size: { $type: 'Vector3', value: [4, 1, 2] },
    Color: { $type: 'Color3', value: [0.64, 0.64, 0.65] },
    Material: { $type: 'Enum', value: { enum: 'Material', name: 'Plastic' } },
  };
  switch (className) {
    case 'Part': case 'WedgePart': case 'CornerWedgePart':
    case 'TrussPart': case 'SpawnLocation':
      return clone(part);
    case 'ProximityPrompt':
      return { ActionText: 'Interaksi', ObjectText: '', MaxActivationDistance: 10 };
    case 'TextLabel': case 'TextButton':
      return {
        Text: className, TextSize: 18,
        Size: { $type: 'UDim2', value: [0, 200, 0, 40] },
        Position: { $type: 'UDim2', value: [0, 16, 0, 16] },
      };
    case 'Frame':
      return {
        Size: { $type: 'UDim2', value: [0, 200, 0, 120] },
        Position: { $type: 'UDim2', value: [0, 16, 0, 16] },
      };
    case 'PointLight':
      return { Brightness: 1, Range: 12 };
    case 'Humanoid':
      return { WalkSpeed: 16, JumpHeight: 7.2, Health: 100, MaxHealth: 100 };
    default:
      return {};
  }
}

export class StudioEditModel {
  bundle: PlaytestBundle;
  selectedId: string | null = null;
  private undoStack: PlaytestBundle[] = [];
  private redoStack: PlaytestBundle[] = [];
  /** Drag gizmo/UI: satu checkpoint untuk seluruh drag. */
  private transactionOpen = false;

  constructor(bundle: PlaytestBundle) {
    this.bundle = clone(bundle);
  }

  static fromState(state: StudioState): StudioEditModel {
    const model = new StudioEditModel(state.bundle);
    model.selectedId = state.selectedId;
    model.undoStack = clone(state.undo).slice(-STUDIO_UNDO_CAP);
    model.redoStack = clone(state.redo).slice(-STUDIO_UNDO_CAP);
    return model;
  }

  toState(): StudioState {
    return clone({
      bundle: this.bundle,
      selectedId: this.selectedId,
      undo: this.undoStack,
      redo: this.redoStack,
    });
  }

  get canUndo(): boolean { return this.undoStack.length > 0; }
  get canRedo(): boolean { return this.redoStack.length > 0; }

  byId(id: string): BundleInstance | undefined {
    return this.bundle.instances.find((i) => i.id === id);
  }

  childrenOf(parentId: string | null): BundleInstance[] {
    return this.bundle.instances.filter((i) => i.parentId === parentId);
  }

  get selected(): BundleInstance | null {
    return this.selectedId ? this.byId(this.selectedId) ?? null : null;
  }

  select(id: string | null): void {
    this.selectedId = id !== null && this.byId(id) ? id : null;
  }

  /** Deep clone untuk Play; mutasi runtime tidak menyentuh Edit. */
  playBundle(): PlaytestBundle {
    return clone(this.bundle);
  }

  private checkpoint(): void {
    if (this.transactionOpen) return;
    this.undoStack.push(clone(this.bundle));
    if (this.undoStack.length > STUDIO_UNDO_CAP) this.undoStack.shift();
    this.redoStack = [];
  }

  undo(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.redoStack.push(clone(this.bundle));
    this.bundle = prev;
    if (this.selectedId && !this.byId(this.selectedId)) {
      this.selectedId = null;
    }
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(clone(this.bundle));
    this.bundle = next;
    if (this.selectedId && !this.byId(this.selectedId)) {
      this.selectedId = null;
    }
    return true;
  }

  private uniqueId(base: string): string {
    const taken = new Set(this.bundle.instances.map((i) => i.id));
    if (!taken.has(base)) return base;
    let n = 2;
    while (taken.has(`${base}-${n}`)) n += 1;
    return `${base}-${n}`;
  }

  /** Instance.new: buat di bawah parent (default Workspace/root). */
  createInstance(className: string, parentId?: string | null): string {
    if (!(CREATABLE_CLASSES as readonly string[]).includes(className)) {
      throw new Error(`kelas tidak bisa dibuat di S1: ${className}`);
    }
    const parent = parentId !== undefined && parentId !== null
      ? this.byId(parentId)
      : this.bundle.instances.find((i) => i.className === 'Workspace')
        ?? this.bundle.instances.find((i) => i.parentId === null);
    if (!parent) throw new Error('parent tidak ditemukan');
    this.checkpoint();
    const slug = className.toLowerCase();
    const id = this.uniqueId(`${parent.id}/${slug}`);
    const siblings = this.childrenOf(parent.id)
      .filter((i) => i.name.startsWith(className)).length;
    this.bundle.instances.push({
      id,
      className,
      name: siblings ? `${className}${siblings + 1}` : className,
      parentId: parent.id,
      properties: defaultProperties(className),
    });
    if (className === 'Script' || className === 'LocalScript'
      || className === 'ModuleScript') {
      this.bundle.scripts.push({
        instanceId: id,
        runContext: className === 'Script' ? 'server'
          : className === 'LocalScript' ? 'client' : 'module',
        source: '-- script baru (S1 studio)\n',
      });
    }
    this.selectedId = id;
    return id;
  }

  /** Hapus subtree + script-nya. Root DataModel tidak bisa dihapus. */
  deleteInstance(id: string): boolean {
    const target = this.byId(id);
    if (!target || target.parentId === null) return false;
    this.checkpoint();
    const doomed = new Set<string>([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const inst of this.bundle.instances) {
        if (inst.parentId && doomed.has(inst.parentId)
          && !doomed.has(inst.id)) {
          doomed.add(inst.id);
          grew = true;
        }
      }
    }
    this.bundle.instances = this.bundle.instances
      .filter((i) => !doomed.has(i.id));
    this.bundle.scripts = this.bundle.scripts
      .filter((s) => !doomed.has(s.instanceId));
    // Ref dari instance yang tersisa ke subtree terhapus
    // dibersihkan jadi null (bukan dangling): bundle edit tetap
    // valid semantik; undo snapshot mengembalikan Ref asli.
    const cleanRefs = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(cleanRefs);
      if (value && typeof value === 'object') {
        const rec = value as Record<string, unknown>;
        if (rec.$type === 'Ref' && typeof rec.value === 'string'
          && doomed.has(rec.value)) {
          return { ...rec, value: null };
        }
        return Object.fromEntries(
          Object.entries(rec).map(([k, v]) => [k, cleanRefs(v)]));
      }
      return value;
    };
    for (const inst of this.bundle.instances) {
      if (inst.properties) {
        inst.properties = cleanRefs(inst.properties) as
          Record<string, unknown>;
      }
      if (inst.attributes) {
        inst.attributes = cleanRefs(inst.attributes) as
          Record<string, unknown>;
      }
    }
    if (this.selectedId && doomed.has(this.selectedId)) {
      this.selectedId = target.parentId;
    }
    return true;
  }

  /**
   * Duplikat subtree: id baru unik, parent internal + Ref internal
   * di-remap ke salinan, Ref ke luar subtree tetap menunjuk asli,
   * script ikut tersalin.
   */
  duplicateInstance(id: string): string | null {
    const target = this.byId(id);
    if (!target || target.parentId === null) return null;
    this.checkpoint();
    const subtree: BundleInstance[] = [];
    const inTree = new Set<string>([id]);
    subtree.push(target);
    let grew = true;
    while (grew) {
      grew = false;
      for (const inst of this.bundle.instances) {
        if (inst.parentId && inTree.has(inst.parentId)
          && !inTree.has(inst.id)) {
          inTree.add(inst.id);
          subtree.push(inst);
          grew = true;
        }
      }
    }
    const idMap = new Map<string, string>();
    for (const inst of subtree) {
      idMap.set(inst.id, this.uniqueId(`${inst.id}-copy`));
      // uniqueId cek bundle lama; tandai sementara agar salinan
      // berikutnya tidak tabrakan sebelum benar-benar ditambah.
      this.bundle.instances.push({
        id: idMap.get(inst.id)!, className: '__pending__',
        name: '', parentId: null,
      });
    }
    this.bundle.instances = this.bundle.instances
      .filter((i) => i.className !== '__pending__');
    const remapRefs = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(remapRefs);
      if (value && typeof value === 'object') {
        const rec = value as Record<string, unknown>;
        if (rec.$type === 'Ref' && typeof rec.value === 'string'
          && idMap.has(rec.value)) {
          return { ...rec, value: idMap.get(rec.value) };
        }
        return Object.fromEntries(
          Object.entries(rec).map(([k, v]) => [k, remapRefs(v)]));
      }
      return value;
    };
    for (const inst of subtree) {
      const copy = clone(inst);
      copy.id = idMap.get(inst.id)!;
      copy.parentId = inst.id === id
        ? inst.parentId
        : idMap.get(inst.parentId!) ?? inst.parentId;
      if (inst.id === id) copy.name = `${inst.name} Copy`;
      if (copy.properties) {
        copy.properties = remapRefs(copy.properties) as
          Record<string, unknown>;
      }
      if (copy.attributes) {
        copy.attributes = remapRefs(copy.attributes) as
          Record<string, unknown>;
      }
      this.bundle.instances.push(copy);
    }
    for (const script of [...this.bundle.scripts]) {
      if (idMap.has(script.instanceId)) {
        this.bundle.scripts.push({
          ...clone(script), instanceId: idMap.get(script.instanceId)!,
        });
      }
    }
    this.selectedId = idMap.get(id)!;
    return this.selectedId;
  }

  rename(id: string, name: string): boolean {
    const target = this.byId(id);
    const trimmed = name.trim();
    if (!target || !trimmed || trimmed === target.name) return false;
    this.checkpoint();
    target.name = trimmed;
    return true;
  }

  setProperty(id: string, key: string, value: unknown): boolean {
    const target = this.byId(id);
    if (!target) return false;
    this.checkpoint();
    target.properties = { ...(target.properties ?? {}), [key]: clone(value) };
    return true;
  }

  /**
   * Transaksi drag (S2): checkpoint sekali di awal drag, semua
   * apply selama drag tanpa checkpoint — satu Ctrl+Z mengembalikan
   * posisi sebelum drag, bukan langkah per-frame.
   */
  beginTransaction(): void {
    if (this.transactionOpen) return;
    this.checkpoint();
    this.transactionOpen = true;
  }

  endTransaction(): void {
    this.transactionOpen = false;
  }

  get inTransaction(): boolean { return this.transactionOpen; }

  /** Beberapa property sekaligus = satu langkah undo. */
  setProperties(id: string, values: Record<string, unknown>): boolean {
    const target = this.byId(id);
    if (!target) return false;
    this.checkpoint();
    target.properties = {
      ...(target.properties ?? {}), ...clone(values),
    };
    return true;
  }

  /**
   * Terapkan transform gizmo ke part terpilih: CFrame + Size
   * ditulis atomik (satu undo di luar transaksi), snap diterapkan
   * di sini supaya scene/collider/bundle tidak pernah beda nilai.
   */
  applyTransform(
    id: string, transform: PartTransform, snap: SnapConfig,
  ): PartTransform | null {
    const target = this.byId(id);
    if (!target || !readPartTransform(target)) return null;
    const next = snapTransform(transform, snap);
    this.setProperties(id, {
      CFrame: {
        $type: 'CFrame',
        value: { position: next.position, rotation: next.rotation },
      },
      Size: { $type: 'Vector3', value: next.size },
    });
    return next;
  }

  /** Terapkan Position+Size UDim2 hasil drag UI (satu undo). */
  applyGuiLayout(
    id: string, position: UDim2Tuple, size: UDim2Tuple,
  ): boolean {
    return this.setProperties(id, {
      Position: { $type: 'UDim2', value: [...position] },
      Size: { $type: 'UDim2', value: [...size] },
    });
  }
}

/** Teks panel Properties -> nilai typed bundle, ikut bentuk lama. */
export function parsePropertyInput(existing: unknown, text: string): unknown {
  const trimmed = text.trim();
  if (typeof existing === 'boolean') {
    if (trimmed === 'true') return true;
    if (trimmed === 'false') return false;
    throw new Error('boolean harus true/false');
  }
  if (typeof existing === 'number') {
    const n = Number(trimmed);
    if (!Number.isFinite(n)) throw new Error('bukan angka');
    return n;
  }
  if (typeof existing === 'string') return text;
  if (existing && typeof existing === 'object') {
    const rec = existing as { $type?: string; value?: unknown };
    const nums = () => {
      const parts = trimmed.split(',').map((p) => Number(p.trim()));
      if (parts.some((n) => !Number.isFinite(n))) {
        throw new Error('daftar angka dipisah koma');
      }
      return parts;
    };
    switch (rec.$type) {
      case 'Vector3': case 'Vector2': case 'Color3': case 'UDim2': {
        const want = (rec.value as unknown[]).length;
        const parts = nums();
        if (parts.length !== want) throw new Error(`perlu ${want} angka`);
        return { $type: rec.$type, value: parts };
      }
      case 'CFrame': {
        const parts = nums();
        if (parts.length !== 3) throw new Error('CFrame: x, y, z');
        const old = rec.value as { rotation: number[] };
        return {
          $type: 'CFrame',
          value: { position: parts, rotation: [...old.rotation] },
        };
      }
      case 'Enum': {
        const old = rec.value as { enum: string; name: string };
        if (!trimmed) throw new Error('nama enum kosong');
        return { $type: 'Enum', value: { enum: old.enum, name: trimmed } };
      }
      case 'UDim': {
        const parts = nums();
        if (parts.length !== 2) throw new Error('UDim: scale, offset');
        return { $type: 'UDim', value: parts };
      }
      default:
        break;
    }
  }
  // Nilai baru/tidak dikenal: coba angka/boolean, sisanya teks.
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  const n = Number(trimmed);
  return trimmed !== '' && Number.isFinite(n) ? n : text;
}

/** Nilai typed bundle -> teks panel Properties. */
export function formatPropertyValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const rec = value as { $type?: string; value?: unknown };
    if (rec.$type === 'CFrame') {
      const v = rec.value as { position: number[] };
      return v.position.map((n) => round(n)).join(', ');
    }
    if (rec.$type === 'Enum') {
      return (rec.value as { name: string }).name;
    }
    if (Array.isArray(rec.value)) {
      return rec.value.map((n) => round(Number(n))).join(', ');
    }
    if (rec.$type === 'Ref') return String(rec.value ?? 'nil');
  }
  return String(value);
}

function round(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}
