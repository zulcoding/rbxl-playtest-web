import { worldAabb, vec3, type Collider } from '../character/aabb';
import type {
  CharacterController,
  CharacterInput,
} from '../character/controller';
import type { ProxyRenderer } from '../render/ProxyRenderer';
import type {
  AvatarState,
  DirtyEntry,
  GuiWorldOverride,
  PlaytestContexts,
} from './DataModel';

/**
 * WorldBridge (T08, ADR-0008) — satu frame host:
 *
 *   1. contexts.step(dt)      Luau server+client maju (Remote antar
 *                             di dalam step, tween update fase raw)
 *   2. flushDirty() SEKALI    drain dirty server (+client visual)
 *                             -> Three proxy + AABB collider;
 *                             WalkSpeed/JumpHeight Humanoid ->
 *                             controller; teleport HRP Luau ->
 *                             controller (origin Luau, tepat sekali)
 *   3. controller.advance()   avatar fisik T05
 *   4. setAvatarState         posisi controller -> HRP kedua konteks
 *                             (origin controller, tanpa dirty echo)
 *   5. Touched/TouchEnded     controller -> sinyal Luau server
 *      respawn controller     -> Character baru kedua konteks,
 *                             event Touched basi dibuang
 *
 * Server = otoritas world (Three + AABB). Dirty client diterapkan
 * ke visual saja sesudah server (efek lokal), tidak mengubah AABB.
 */
export interface BridgeStats {
  frames: number;
  flushes: number;
  entriesApplied: number;
  lastFlushEntries: number;
  teleports: number;
  respawns: number;
  touchForwarded: number;
  guiSyncs: number;
}

export class WorldBridge {
  readonly stats: BridgeStats = {
    frames: 0,
    flushes: 0,
    entriesApplied: 0,
    lastFlushEntries: 0,
    teleports: 0,
    respawns: 0,
    touchForwarded: 0,
    guiSyncs: 0,
  };
  /**
   * Dipanggil sesudah flush bila ada dirty GUI client (T09) ATAU
   * part berubah CFrame/Size/ancestry/destroy (B1 Dot PR#9: label
   * Billboard/Surface tidak boleh basi hanya karena tidak ada
   * mutasi GUI — kamera diam, part menjauh melewati MaxDistance
   * harus menyembunyikan label).
   */
  onGuiDirty: (() => void) | null = null;
  /**
   * Keadaan live part dari dirty server+client untuk DomHud:
   * snapshot GUI client tidak melihat gerakan part server
   * (antar konteks hanya Remote), jadi posisi/ukuran/rotasi +
   * inWorkspace terbaru ditimpakan host saat refresh HUD.
   */
  readonly guiWorldOverrides = new Map<string, GuiWorldOverride>();
  avatar: AvatarState | null = null;
  private lastRespawnCount: number;

  constructor(
    readonly contexts: PlaytestContexts,
    readonly renderer: ProxyRenderer | null,
    readonly controller: CharacterController,
  ) {
    this.lastRespawnCount = controller.respawnCount;
  }

  /**
   * Catat keadaan live part dari entry dirty (server lalu client)
   * dengan merge PER-PROPERTY dari `entry.changed` (Dot PR#9
   * loop 2 B1): hanya CFrame/Size/Parent yang benar-benar ditulis
   * konteks asal yang menimpa override. Entry Color client saja
   * membawa CFrame/Size/inWorkspace basi konteks client dan tidak
   * boleh menghidupkan label yang server jauhkan / pindahkan ke
   * storage / destroy. Destroy tidak pernah dibatalkan entry
   * non-destroyed berikutnya (part hancur tidak bisa dimutasi di
   * konteks asalnya; entry client sesudah destroy server adalah
   * salinan client yang masih hidup, bukan kebangkitan).
   */
  private recordGuiWorldOverrides(entries: DirtyEntry[]): void {
    for (const entry of entries) {
      const prev = this.guiWorldOverrides.get(entry.id);
      if (entry.destroyed) {
        this.guiWorldOverrides.set(entry.id, prev
          ? { ...prev, destroyed: true, inWorkspace: false }
          : {
              // Part belum pernah tercatat lalu destroyed: tandai
              // supaya label adornee-nya sembunyi, posisi tak relevan.
              position: [0, 0, 0], size: [0, 0, 0],
              rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
              inWorkspace: false, destroyed: true,
            });
        continue;
      }
      if (prev?.destroyed) continue;
      const changed = new Set(entry.changed ?? []);
      const relevant =
        changed.has('CFrame') || changed.has('Size') || changed.has('Parent');
      // Tanpa override sebelumnya dan tanpa perubahan relevan
      // (mis. Color saja) tidak ada yang perlu dicatat: snapshot
      // client masih akurat untuk part ini.
      if (!prev && !relevant) continue;
      const next: GuiWorldOverride = prev ? { ...prev } : {
        // Seed dari props penuh entry pertama yang relevan
        // (ancestry/CFrame/Size): nilai konteks asal saat itu.
        position: entry.props.CFrame?.position ?? [0, 0, 0],
        size: entry.props.Size ?? [0, 0, 0],
        rotation: entry.props.CFrame?.rotation ??
          [1, 0, 0, 0, 1, 0, 0, 0, 1],
        inWorkspace: entry.inWorkspace,
        destroyed: false,
      };
      if (changed.has('CFrame') && entry.props.CFrame) {
        next.position = entry.props.CFrame.position;
        next.rotation = entry.props.CFrame.rotation;
      }
      if (changed.has('Size') && entry.props.Size) {
        next.size = entry.props.Size;
      }
      if (changed.has('Parent')) {
        next.inWorkspace = entry.inWorkspace;
      }
      next.destroyed = false;
      this.guiWorldOverrides.set(entry.id, next);
    }
  }

  /** Refresh HUD perlu bila GUI berubah atau part berubah
   *  CFrame/Size/ancestry/destroy (bukan mutasi visual saja). */
  private static needsGuiRefresh(entries: DirtyEntry[]): boolean {
    return entries.some((entry) => {
      if (entry.gui || entry.destroyed) return true;
      const changed = entry.changed ?? [];
      return changed.includes('CFrame') || changed.includes('Size') ||
        changed.includes('Parent');
    });
  }

  /** Sinkron awal: HRP Luau ke posisi spawn controller. */
  async syncInitial(): Promise<AvatarState> {
    const p = this.controller.position;
    await this.contexts.server.setAvatarState(p.x, p.y, p.z, this.controller.facingYaw);
    await this.contexts.client.setAvatarState(p.x, p.y, p.z, this.controller.facingYaw);
    // Dirty awal server diterapkan ke collider saja (terfilter
    // inWorkspace di applyCollider), bukan dibuang membabi buta:
    // collider awal sudah terfilter ancestry di collidersFromBundle,
    // dan mutasi sebelum syncInitial (mis. part ReplicatedStorage
    // dipindah ke Workspace) tetap konsisten. Dirty client visual
    // dibuang supaya flush pertama bersih.
    const initialServer = await this.contexts.server.drainDirty();
    for (const entry of initialServer) {
      this.applyCollider(entry);
    }
    const initialClient = await this.contexts.client.drainDirty();
    this.recordGuiWorldOverrides(initialServer);
    this.recordGuiWorldOverrides(initialClient);
    if (
      WorldBridge.needsGuiRefresh(initialServer) ||
      WorldBridge.needsGuiRefresh(initialClient)
    ) {
      this.stats.guiSyncs++;
      this.onGuiDirty?.();
    }
    this.avatar = await this.contexts.server.getAvatarState();
    return this.avatar;
  }

  private applyCollider(entry: DirtyEntry): void {
    const colliders = this.controller.colliders;
    const index = colliders.findIndex((c) => c.instanceId === entry.id);
    if (entry.destroyed || !entry.inWorkspace) {
      // Keluar Workspace (atau destroy): collider dicabut, part
      // unparented/ReplicatedStorage bukan dinding tak terlihat.
      if (index >= 0) colliders.splice(index, 1);
      return;
    }
    if (entry.characterPart || entry.className === 'Humanoid') return;
    const cf = entry.props.CFrame;
    const size = entry.props.Size;
    if (!cf || !size) return;
    const { box, rotated } = worldAabb(
      vec3(cf.position[0], cf.position[1], cf.position[2]),
      vec3(size[0], size[1], size[2]),
      cf.rotation,
    );
    const collider: Collider = {
      instanceId: entry.id,
      name: entry.name,
      className: entry.className,
      box,
      canCollide: entry.props.CanCollide ?? true,
      canTouch: entry.props.CanTouch ?? true,
      rotated,
    };
    if (index >= 0) colliders[index] = collider;
    else colliders.push(collider);
  }

  /**
   * Drain + terapkan dirty queue tepat sekali. Mutasi Luau berkali-
   * kali dalam satu frame ter-coalesce jadi satu entry per instance
   * di sisi Luau; flush kedua tanpa mutasi baru = 0 entry.
   */
  async flushDirty(): Promise<number> {
    const serverEntries = await this.contexts.server.drainDirty();
    const clientEntries = await this.contexts.client.drainDirty();
    this.stats.flushes++;
    this.stats.lastFlushEntries = serverEntries.length + clientEntries.length;

    const avatar = await this.contexts.server.getAvatarState();
    this.avatar = avatar;
    this.controller.walkSpeed = avatar.walkSpeed;
    this.controller.jumpHeight = avatar.jumpHeight;

    for (const entry of serverEntries) {
      this.applyCollider(entry);
      if (
        entry.id === avatar.hrpId &&
        !entry.destroyed &&
        entry.positionChanged &&
        entry.props.CFrame
      ) {
        // Teleport Luau hanya bila Position/CFrame benar-benar
        // ditulis script frame ini; mutasi visual HRP saja
        // (Transparency/Color) tidak mengosongkan velocity.
        const [x, y, z] = entry.props.CFrame.position;
        this.controller.teleport(vec3(x, y, z));
        this.stats.teleports++;
      }
    }
    // Override server dicatat dulu: entry client untuk part yang
    // sudah destroyed (server) tidak boleh membuat ulang proxy
    // Three / menghidupkan label (Dot PR#9 loop 2 B1).
    this.recordGuiWorldOverrides(serverEntries);
    const liveClientEntries = clientEntries.filter(
      (entry) => !this.guiWorldOverrides.get(entry.id)?.destroyed,
    );
    let applied = 0;
    if (this.renderer) {
      applied += this.renderer.applyWorldDirty(serverEntries);
      applied += this.renderer.applyWorldDirty(liveClientEntries);
    } else {
      applied = serverEntries.filter(
        (e) => !e.characterPart && e.className !== 'Humanoid',
      ).length;
    }
    this.stats.entriesApplied += applied;
    this.recordGuiWorldOverrides(liveClientEntries);
    if (
      WorldBridge.needsGuiRefresh(serverEntries) ||
      WorldBridge.needsGuiRefresh(clientEntries)
    ) {
      this.stats.guiSyncs++;
      this.onGuiDirty?.();
    }
    return applied;
  }

  /** Satu frame penuh host (lihat urutan di header). */
  async frame(dt: number, input: CharacterInput): Promise<void> {
    this.stats.frames++;
    await this.contexts.step(dt);
    await this.flushDirty();

    this.controller.advance(dt, input);

    if (this.controller.respawnCount !== this.lastRespawnCount) {
      this.lastRespawnCount = this.controller.respawnCount;
      // Event Touched dari respawn itu sendiri basi: buang, jangan
      // diteruskan ke Character baru.
      this.controller.drainTouchEvents();
      const p = this.controller.position;
      await this.contexts.server.respawnCharacter(p.x, p.y, p.z);
      await this.contexts.client.respawnCharacter(p.x, p.y, p.z);
      this.stats.respawns++;
      this.avatar = await this.contexts.server.getAvatarState();
    }

    const p = this.controller.position;
    await this.contexts.server.setAvatarState(p.x, p.y, p.z, this.controller.facingYaw);
    await this.contexts.client.setAvatarState(p.x, p.y, p.z, this.controller.facingYaw);

    for (const event of this.controller.drainTouchEvents()) {
      await this.contexts.server.fireTouched(event.instanceId, event.phase);
      this.stats.touchForwarded++;
    }
  }
}
