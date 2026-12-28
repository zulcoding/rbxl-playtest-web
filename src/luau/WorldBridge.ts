import { worldAabb, vec3, type Collider, type Vec3 } from '../character/aabb';
import {
  FIXED_DT,
  type CharacterController,
  type CharacterInput,
} from '../character/controller';
import {
  horizontalDistance, MOVE_TO_TIMEOUT, NpcMover,
} from '../character/moveto';
import type { ProxyRenderer } from '../render/ProxyRenderer';
import type {
  AvatarState,
  ContextName,
  DirtyEntry,
  GuiWorldOverride,
  MoveRequest,
  PlaytestContexts,
} from './DataModel';

/**
 * WorldBridge (T08, ADR-0008) — satu frame host:
 *
 *   1. contexts.step(dt)      Luau server+client maju (Remote antar
 *                             di dalam step, tween update fase raw)
 *   2. flushDirty() SEKALI    drain dirty server (+client visual)
 *                             -> Three proxy + AABB collider;
 *   2b. constraint physics    solver host fixed-step (ADR-0053)
 *                             -> pose Three/collider + readback
 *                             Luau kedua konteks (tanpa echo);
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
 * ke visual saja sesudah server (efek lokal), tidak mengubah
 * AABB/fisika; pengecualian sempit (Dot PR76 P2): eligibility
 * occlusion visual collider (CanQuery/Transparency/
 * LocalTransparencyModifier) mengikuti dirty client per-property,
 * karena label normal + kamera adalah visual lokal — dinding
 * yang di-fade lokal (LTM) tidak boleh tetap meng-occlude label,
 * tapi box/CanCollide/CanTouch-nya tetap otoritas server.
 * Lifecycle visual client (loop2 P2): salinan client yang
 * di-Destroy / di-Parent keluar Workspace lokal dicatat di
 * status visual terpisah (clientVisualHiddenIds, dicerminkan
 * ke Collider.clientVisualHidden untuk grid/kamera) — fisika
 * collider server tetap dipertahankan, entry server berikutnya
 * (gerak/reparent di dalam Workspace) tidak menghidupkan
 * visual/grid/renderer-nya, dan hanya reappearance sah yang
 * me-reset: Parent client kembali ke Workspace, atau transisi
 * server keluar->masuk Workspace (remove+create replikasi).
 * Teardown otoritatif server (Destroy / Parent keluar, loop3
 * P2) tidak ikut terfilter dari renderer — hanya resurrection
 * update in-Workspace yang difilter — dan Destroy server
 * membersihkan generasi hidden-nya.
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
  moveRequests: number;
  moveFinishedTrue: number;
  moveFinishedFalse: number;
}

/** MoveTo aktif yang disimulasikan host (T10). */
interface ActiveMove {
  request: MoveRequest;
  requester: ContextName;
  target: Vec3;
  walkSpeed: number;
  elapsed: number;
  mover: NpcMover | null; // null = player (controller utama)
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
    moveRequests: 0,
    moveFinishedTrue: 0,
    moveFinishedFalse: 0,
  };
  /** MoveTo aktif per humanoidId (NPC + player), T10. */
  private readonly activeMoves = new Map<string, ActiveMove>();
  private moveAccumulator = 0;

  get activeMoveCount(): number {
    return this.activeMoves.size;
  }

  /** Posisi NPC yang sedang MoveTo (panel/tes), atau null. */
  npcPosition(humanoidId: string): Vec3 | null {
    const move = this.activeMoves.get(humanoidId);
    return move?.mover ? { ...move.mover.position } : null;
  }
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
  /**
   * Key eligibility occlusion (CanQuery/Transparency/
   * LocalTransparencyModifier) per part yang terakhir ditulis
   * dirty client (Dot PR76 P2): entry server berikutnya yang
   * tidak menulis key itu (mis. gerak CFrame saja) tidak boleh
   * menimpa nilai lokal dengan props server yang basi; entry
   * server yang benar-benar menulis key itu menang dan
   * menghapus override-nya. Tanpa override client, props
   * server selalu otoritatif apa adanya.
   */
  private readonly clientVisualOverrides =
    new Map<string, Set<string>>();
  /**
   * Status visual lokal client terpisah dari fisika (Dot PR76
   * loop2 P2): id yang salinan client-nya di-Destroy /
   * di-Parent keluar Workspace oleh script lokal. Grid
   * occlusion + kamera membaca cerminannya di
   * Collider.clientVisualHidden; controller fisika
   * mengabaikannya (collider server tetap solid). Entry
   * server gerak/reparent-di-dalam tidak menghapus status
   * ini; hanya reappearance sah yang me-reset (Parent client
   * kembali masuk, atau transisi server keluar->masuk
   * Workspace = remove+create replikasi).
   */
  private readonly clientVisualHiddenIds = new Set<string>();
  /**
   * Ancestry Workspace sisi server per id yang terakhir
   * terlihat bridge, di-seed collider bundle (part Workspace
   * saat load). Membedakan transisi sah keluar->masuk
   * (remove+create, reset status visual client) dari
   * reparent di dalam Workspace / remove+create ter-coalesce
   * satu flush (replica client yang hancur tetap hancur,
   * delta replikasi diabaikan — status visual dipertahankan).
   */
  private readonly serverInWorkspaceIds: Set<string>;
  avatar: AvatarState | null = null;
  private lastRespawnCount: number;

  constructor(
    readonly contexts: PlaytestContexts,
    readonly renderer: ProxyRenderer | null,
    readonly controller: CharacterController,
  ) {
    this.lastRespawnCount = controller.respawnCount;
    this.serverInWorkspaceIds = new Set(
      controller.colliders.map((c) => c.instanceId));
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
   * salinan client yang masih hidup, bukan kebangkitan) —
   * satu-satunya reset adalah reappearance sah yang dideteksi
   * applyCollider (transisi server keluar->masuk Workspace,
   * loop2 P2) sebelum record ini berjalan.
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
      // Prompt (T10) ikut refresh overlay yang sama: Enabled/teks/
      // hold berubah atau part jangkar bergerak/destroy.
      if (entry.gui || entry.destroyed ||
        entry.className === 'ProximityPrompt') return true;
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
    // dibuang supaya flush pertama bersih, kecuali eligibility
    // occlusion visualnya (applyClientVisualState).
    const initialServer = await this.contexts.server.drainDirty();
    for (const entry of initialServer) {
      this.applyCollider(entry);
    }
    const initialClient = (await this.contexts.client.drainDirty()).filter((entry) => !entry.replicaRemoved);
    this.recordGuiWorldOverrides(initialServer);
    this.applyClientVisualState(initialClient);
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
    const wasServerInWorkspace =
      this.serverInWorkspaceIds.has(entry.id);
    if (entry.destroyed || !entry.inWorkspace) {
      // Keluar Workspace (atau destroy): collider dicabut, part
      // unparented/ReplicatedStorage bukan dinding tak terlihat.
      // Override visual lokal ikut dibuang: salinan client part
      // ini hilang/terbuat ulang dari server saat masuk lagi.
      // Status visual client (Destroy/Parent-out lokal) tidak
      // dibuang pada parent-out: reset-nya hanya pada transisi
      // masuk berikutnya di bawah, supaya urutan flush
      // server-remove + client-destroy (replikasi remove) tetap
      // ter-reset saat server create lagi (loop2 P2). Destroy
      // otoritatif server beda (loop3 P2): generasi instance ini
      // berakhir, jadi status hidden-nya dibersihkan di sini —
      // kalau tidak, id yang sama dipakai part baru berikutnya
      // tertekan status generasi lama, dan teardown-nya sendiri
      // ikut terfilter dari renderer (lihat flushDirty).
      if (entry.destroyed) {
        this.clientVisualHiddenIds.delete(entry.id);
      }
      this.serverInWorkspaceIds.delete(entry.id);
      if (index >= 0) colliders.splice(index, 1);
      this.clientVisualOverrides.delete(entry.id);
      return;
    }
    // Reappearance sah (loop2 P2): transisi server
    // keluar->masuk Workspace (Parent benar-benar berubah;
    // entry tanpa `changed` = snapshot penuh) adalah
    // remove+create replikasi — replica client terbuat ulang,
    // jadi status Destroy/Parent-out lokal + override label
    // destroyed di-reset. Gerak CFrame / reparent di dalam
    // Workspace (wasServerInWorkspace) BUKAN reappearance:
    // replica yang client hancurkan tetap hancur.
    if (!wasServerInWorkspace &&
      (!entry.changed || entry.changed.includes('Parent'))) {
      this.clientVisualHiddenIds.delete(entry.id);
      this.clientVisualOverrides.delete(entry.id);
      const guiOverride = this.guiWorldOverrides.get(entry.id);
      if (guiOverride) guiOverride.destroyed = false;
    }
    this.serverInWorkspaceIds.add(entry.id);
    if (entry.characterPart || entry.className === 'Humanoid') return;
    const cf = entry.props.CFrame;
    const size = entry.props.Size;
    if (!cf || !size) return;
    const { box, rotated } = worldAabb(
      vec3(cf.position[0], cf.position[1], cf.position[2]),
      vec3(size[0], size[1], size[2]),
      cf.rotation,
    );
    // Props server otoritatif apa adanya, kecuali key
    // eligibility yang sedang di-override visual lokal client
    // dan tidak ditulis entry ini (Dot PR76 P2): entry gerak
    // CFrame saja tidak boleh menghidupkan lagi occlusion
    // dinding yang client fade lokal (LocalTransparencyModifier)
    // / matikan CanQuery-nya, karena props server untuk key itu
    // basi terhadap visual lokal. Key yang benar-benar ditulis
    // server menang dan override lokalnya dihapus (replikasi
    // server memang menimpa salinan client).
    const existing = index >= 0 ? colliders[index] : undefined;
    const changed = entry.changed ? new Set(entry.changed) : null;
    const overrides = this.clientVisualOverrides.get(entry.id);
    const preserveLocal = (key: string): boolean => {
      if (!existing || !overrides?.has(key)) return false;
      if (changed === null || changed.has(key)) {
        overrides.delete(key);
        return false;
      }
      return true;
    };
    const collider: Collider = {
      instanceId: entry.id,
      name: entry.name,
      className: entry.className,
      box,
      canCollide: entry.props.CanCollide ?? true,
      canTouch: entry.props.CanTouch ?? true,
      canQuery: preserveLocal('CanQuery')
        ? existing!.canQuery ?? true
        : entry.props.CanQuery ?? true,
      transparency: preserveLocal('Transparency')
        ? existing!.transparency ?? 0
        : entry.props.Transparency ?? 0,
      localTransparencyModifier:
        preserveLocal('LocalTransparencyModifier')
          ? existing!.localTransparencyModifier ?? 0
          : entry.props.LocalTransparencyModifier ?? 0,
      // Cermin status visual client terpisah (loop2 P2):
      // gerak/props server memperbarui fisika collider ini
      // tanpa menghidupkan grid/kamera part yang salinan
      // client-nya hancur/keluar Workspace lokal.
      clientVisualHidden:
        this.clientVisualHiddenIds.has(entry.id),
      rotated,
      oriented: {
        center: vec3(cf.position[0], cf.position[1], cf.position[2]),
        size: vec3(size[0], size[1], size[2]),
        rotation: cf.rotation,
      },
      // P1: wedge slope surface follows runtime moves too.
      ...(entry.className === 'WedgePart'
        ? {
            wedge: {
              center: vec3(cf.position[0], cf.position[1], cf.position[2]),
              size: vec3(size[0], size[1], size[2]),
              rotation: cf.rotation,
            },
          }
        : {}),
    };
    if (index >= 0) colliders[index] = collider;
    else colliders.push(collider);
  }

  /**
   * Status + eligibility occlusion visual dari dirty client
   * (Dot PR76 P2 + loop2 P2): LocalTransparencyModifier memang
   * properti lokal client (fade quest), dan
   * CanQuery/Transparency yang diubah script lokal mengubah
   * apa yang client lihat/query — label normal dan kamera
   * harus mengikuti, walau fisika collider (box/CanCollide/
   * CanTouch) tetap otoritas server dan tidak disentuh di
   * sini. Destroy / Parent keluar Workspace lokal mencatat
   * status visual terpisah (clientVisualHiddenIds): grid +
   * kamera bebas dan entry server berikutnya tidak
   * menghidupkan renderer-nya, tapi collider fisik server
   * dipertahankan persis. Parent kembali masuk Workspace
   * client (atau snapshot penuh tanpa `changed`) adalah
   * reappearance sah yang me-reset status itu. Merge
   * eligibility per-property dari `changed`: entry
   * Color/CFrame client saja membawa props basi dan tidak
   * boleh menimpa eligibility server. Part yang baru masuk
   * Workspace di client menerapkan nilai visual lokal
   * terkininya sekaligus, karena toggle yang terjadi saat
   * part di storage client tidak pernah sampai ke sini.
   * Collider yang belum ada (part client-only) tidak dibuat:
   * itu akan mengubah fisika avatar.
   */
  private applyClientVisualState(entries: DirtyEntry[]): void {
    const colliders = this.controller.colliders;
    for (const entry of entries) {
      if (entry.characterPart) continue;
      const index = colliders.findIndex(
        (c) => c.instanceId === entry.id);
      if (entry.destroyed || !entry.inWorkspace) {
        // Visual lokal hilang: catat status terpisah, cerminkan
        // ke collider untuk grid/kamera, buang override
        // eligibility replica lama. Fisika tidak disentuh.
        this.clientVisualHiddenIds.add(entry.id);
        this.clientVisualOverrides.delete(entry.id);
        if (index >= 0 &&
          !colliders[index]!.clientVisualHidden) {
          colliders[index] = {
            ...colliders[index]!, clientVisualHidden: true,
          };
        }
        continue;
      }
      const changed = entry.changed ? new Set(entry.changed) : null;
      const reentered = changed === null || changed.has('Parent');
      const wasHidden = this.clientVisualHiddenIds.has(entry.id);
      if (reentered) this.clientVisualHiddenIds.delete(entry.id);
      // Mutasi in-Workspace tanpa Parent berubah saat status
      // visual masih hilang (snapshot basi / replica lama)
      // bukan reappearance: jangan hidupkan eligibility-nya.
      if (this.clientVisualHiddenIds.has(entry.id)) continue;
      if (index < 0) continue;
      const applies = (key: string): boolean =>
        reentered || changed!.has(key);
      const { CanQuery, Transparency, LocalTransparencyModifier } =
        entry.props;
      const next: Collider = {
        ...colliders[index]!, clientVisualHidden: false,
      };
      const touchedKeys: string[] = [];
      if (CanQuery !== undefined && applies('CanQuery')) {
        next.canQuery = CanQuery;
        touchedKeys.push('CanQuery');
      }
      if (Transparency !== undefined && applies('Transparency')) {
        next.transparency = Transparency;
        touchedKeys.push('Transparency');
      }
      if (LocalTransparencyModifier !== undefined &&
        applies('LocalTransparencyModifier')) {
        next.localTransparencyModifier = LocalTransparencyModifier;
        touchedKeys.push('LocalTransparencyModifier');
      }
      if (touchedKeys.length > 0 || wasHidden) {
        colliders[index] = next;
      }
      if (touchedKeys.length > 0) {
        // Catat override lokal: entry server berikutnya yang
        // tidak menulis key ini tidak boleh menimpanya dengan
        // props server basi (lihat applyCollider).
        let overrides = this.clientVisualOverrides.get(entry.id);
        if (!overrides) {
          overrides = new Set();
          this.clientVisualOverrides.set(entry.id, overrides);
        }
        for (const key of touchedKeys) overrides.add(key);
      }
    }
  }

  /**
   * Drain + terapkan dirty queue tepat sekali. Mutasi Luau berkali-
   * kali dalam satu frame ter-coalesce jadi satu entry per instance
   * di sisi Luau; flush kedua tanpa mutasi baru = 0 entry.
   */
  async flushDirty(): Promise<number> {
    // Dirty Luau diterapkan DULU (ADR-0051): Play() baru yang
    // masih pending membatalkan Ended lama ID sama lewat filter
    // drainEvents; sesudah itu event host ke kedua konteks, lalu
    // drain kedua untuk echo Playing/IsLoaded dari event.
    let applied = await this.#flushDirtyOnce();
    if (this.renderer) {
      const events = this.renderer.drainSoundEvents?.() ?? [];
      for (const [index, event] of events.entries()) {
        // Callback event sebelumnya bisa Play() baru: terapkan
        // dirty-nya dan validasi ulang event berikut.
        if (index > 0 && (this.contexts.server.dirtyPending
          || this.contexts.client.dirtyPending)) {
          applied += await this.#flushDirtyOnce();
        }
        if (this.renderer.validateSoundEvent
          && !this.renderer.validateSoundEvent(event)) continue;
        await this.contexts.server.fireSoundEvent(
          event.id, event.kind, event.timeLength, event.loopCount ?? 0, event.soundId, event.endPosition ?? 0);
        await this.contexts.client.fireSoundEvent(
          event.id, event.kind, event.timeLength, event.loopCount ?? 0, event.soundId, event.endPosition ?? 0);
      }
      if (events.length > 0) applied += await this.#flushDirtyOnce();
      // Event AnimationTrack host (ADR-0052): pola sama; track
      // logis server+client berbagi satu event dengan dua id
      // record, tiap konteks hanya menerima id miliknya.
      const animationEvents = this.renderer.drainAnimationEvents?.() ?? [];
      for (const [index, event] of animationEvents.entries()) {
        if (this.renderer.validateAnimationEvent
          && !this.renderer.validateAnimationEvent(event)) continue;
        if (index > 0 && (this.contexts.server.dirtyPending
          || this.contexts.client.dirtyPending)) {
          applied += await this.#flushDirtyOnce();
        }
        if (this.renderer.validateAnimationEvent
          && !this.renderer.validateAnimationEvent(event)) continue;
        const payload = JSON.stringify(event);
        if (event.kind === 'rejected') {
          // Satu dispatch per konteks untuk seluruh batch id.
          const firstId = event.ids[0];
          if (firstId) {
            await this.contexts.server.fireAnimationEvent(firstId, payload);
            await this.contexts.client.fireAnimationEvent(firstId, payload);
          }
        } else {
          for (const id of event.ids) {
            await this.contexts.server.fireAnimationEvent(id, payload);
            await this.contexts.client.fireAnimationEvent(id, payload);
          }
        }
      }
      if (animationEvents.length > 0) {
        return applied + await this.#flushDirtyOnce();
      }
    }
    return applied;
  }

  async #flushDirtyOnce(): Promise<number> {
    const serverEntries = await this.contexts.server.drainDirty();
    // Remove replikasi hanya menghapus replica di VM client. Dirty
    // server membawa Parent/Destroy asli; jangan batalkan MoveTo,
    // override visibilitas, atau buang rig karena remove yang sama.
    const clientEntries = (await this.contexts.client.drainDirty()).filter((entry) => !entry.replicaRemoved);
    this.stats.flushes++;
    this.stats.lastFlushEntries = serverEntries.length + clientEntries.length;

    const avatar = await this.contexts.server.getAvatarState();
    this.avatar = avatar;
    this.controller.walkSpeed = avatar.walkSpeed;
    this.controller.jumpHeight = avatar.jumpHeight;

    // MoveTo (T10): Destroy Humanoid/HRP/Model membatalkan gerak
    // diam (tanpa MoveToFinished); WalkSpeed NPC berubah live.
    for (const entry of [...serverEntries, ...clientEntries]) {
      if (entry.destroyed) {
        for (const [humanoidId, move] of [...this.activeMoves]) {
          if (entry.id === humanoidId ||
            entry.id === move.request.hrpId ||
            entry.id === move.request.modelId) {
            this.activeMoves.delete(humanoidId);
          }
        }
      }
      if (entry.className === 'Humanoid' &&
        entry.props.WalkSpeed !== undefined) {
        const move = this.activeMoves.get(entry.id);
        if (move) move.walkSpeed = entry.props.WalkSpeed;
      }
    }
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
      // Entry server in-Workspace untuk part yang visual
      // client-nya hilang (Destroy/Parent-out lokal, loop2 P2)
      // tidak diteruskan ke renderer: scene akan membuat ulang
      // proxy runtime dari snapshot server dan menghidupkan
      // visual yang client hancurkan. Fisika collider-nya sudah
      // diterapkan applyCollider di atas; reappearance sah
      // me-reset status di applyCollider sebelum filter ini,
      // jadi entry create-nya tetap sampai renderer. Yang
      // difilter hanya resurrection update itu (hidup +
      // in-Workspace): teardown otoritatif (Destroy server /
      // Parent keluar Workspace, loop3 P2) WAJIB diteruskan —
      // kalau ikut terfilter, proxy + slot instanced/merged
      // part yang sudah mati tertinggal selamanya di renderer
      // dan visual lama bisa bangkit dari handle basi.
      const visibleServerEntries = serverEntries.filter(
        (entry) => !this.clientVisualHiddenIds.has(entry.id) ||
          entry.destroyed || !entry.inWorkspace,
      );
      applied += this.renderer.applyWorldDirty(visibleServerEntries);
      applied += this.renderer.applyWorldDirty(liveClientEntries);
    } else {
      applied = serverEntries.filter(
        (e) => !e.characterPart && e.className !== 'Humanoid',
      ).length;
    }
    this.stats.entriesApplied += applied;
    // Eligibility occlusion visual client sesudah server:
    // toggle lokal frame ini menang atas nilai server lama,
    // fisika collider tidak berubah (Dot PR76 P2).
    this.applyClientVisualState(liveClientEntries);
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

  /** Ambil niat MoveTo baru dari kedua konteks (T10). Request
   *  baru untuk Humanoid yang sama menggantikan yang aktif tanpa
   *  MoveToFinished untuk yang lama. */
  private async drainMoveRequests(): Promise<void> {
    for (const contextName of ['server', 'client'] as const) {
      const requests = await this.contexts[contextName].drainMoveRequests();
      for (const request of requests) {
        this.stats.moveRequests++;
        const existing = this.activeMoves.get(request.humanoidId);
        this.activeMoves.set(request.humanoidId, {
          request,
          requester: contextName,
          target: vec3(
            request.target[0], request.target[1], request.target[2],
          ),
          walkSpeed: request.walkSpeed,
          elapsed: 0,
          // NPC yang sudah bergerak mempertahankan badan fisiknya
          // (posisi/velocity), hanya target yang berganti.
          mover: request.isPlayer
            ? null
            : existing?.mover ?? new NpcMover(vec3(
              request.position[0], request.position[1],
              request.position[2],
            )),
        });
      }
    }
  }

  /** Target part MoveTo(point, part): posisi live part bila ada. */
  private resolveMoveTarget(move: ActiveMove): Vec3 {
    const partId = move.request.targetPartId;
    if (!partId) return move.target;
    const override = this.guiWorldOverrides.get(partId);
    if (override && !override.destroyed) {
      return vec3(
        override.position[0], override.position[1], override.position[2],
      );
    }
    const collider = this.controller.colliders.find(
      (c) => c.instanceId === partId,
    );
    if (collider) {
      return vec3(
        (collider.box.min.x + collider.box.max.x) / 2,
        (collider.box.min.y + collider.box.max.y) / 2,
        (collider.box.min.z + collider.box.max.z) / 2,
      );
    }
    return move.target;
  }

  private readonly manualWalk = { steps: 0, x: 0, z: 0 };
  private completedFrame = 0;
  private simSeconds = 0;

  /** Read-only checkpoint evidence. Auto-MoveTo, HRP writes and
   *  respawns don't count as manually driven controller displacement. */
  checkpointState() {
    return { ...this.manualWalk, teleports: this.stats.teleports,
      respawns: this.controller.respawnCount, startedFrame: this.stats.frames,
      completedFrame: this.completedFrame, simSeconds: this.simSeconds };
  }

  /**
   * Majukan semua MoveTo aktif + avatar player satu frame (T10).
   * Player auto-move memakai controller utama dengan speed clamp
   * anti-overshoot; input manual membatalkan auto-move diam
   * (tanpa finished palsu). NPC disimulasikan NpcMover, hasilnya
   * ditulis balik ke Luau server (dirty -> Three/AABB) + client
   * (suppress, tanpa echo). Selesai -> MoveToFinished(true);
   * timeout 8 detik (termasuk terblokir dinding) -> (false).
   */
  private async advanceMoves(
    dt: number,
    input: CharacterInput,
  ): Promise<void> {
    const playerMove = [...this.activeMoves.values()]
      .find((move) => move.mover === null);
    const manual = input.forward !== 0 || input.right !== 0
      || input.jump;
    if (playerMove && manual) {
      this.activeMoves.delete(playerMove.request.humanoidId);
    }
    // Pulsa lompat pending bukan manual sampai fixed step
    // benar-benar menerimanya (Sol PR85 loop4): frame
    // 0-step yang hanya mengintip pulsa tidak membatalkan
    // MoveTo, apalagi bila pulsa lalu dibatalkan pemilik/
    // fokus sebelum step berikutnya. Interupsi pulsa
    // terjadi di dalam loop step di bawah.
    const finished: Array<{ move: ActiveMove; reached: boolean }> = [];
    let npcMoved = false;

    this.moveAccumulator += Math.min(Math.max(dt, 0), 0.1);
    let steps = 0;
    while (this.moveAccumulator >= FIXED_DT) {
      this.moveAccumulator -= FIXED_DT;
      steps++;
      if (playerMove && (input.jumpPulse?.pending ?? false)) {
        // Step ini menerima pulsa: auto-move batal diam
        // dan step normal di bawah mengonsumsi pulsanya,
        // bukan step auto-move jump:false yang menelannya.
        this.activeMoves.delete(playerMove.request.humanoidId);
      }
      let playerStepped = false;
      for (const move of [...this.activeMoves.values()]) {
        const target = this.resolveMoveTarget(move);
        move.elapsed += FIXED_DT;
        let arrived = false;
        if (move.mover) {
          arrived = move.mover.stepFixed(
            target, move.walkSpeed, this.controller.colliders,
            new Set(move.request.partIds),
          );
          npcMoved = true;
        } else {
          const dx = target.x - this.controller.position.x;
          const dz = target.z - this.controller.position.z;
          const dist = Math.hypot(dx, dz);
          playerStepped = true;
          if (dist <= 1e-6) {
            this.controller.walkSpeed = 0;
            this.controller.step(
              { forward: 0, right: 0, jump: false, yaw: input.yaw },
              FIXED_DT,
            );
            arrived = true;
          } else {
            this.controller.walkSpeed = Math.max(
              0, Math.min(move.walkSpeed, dist / FIXED_DT),
            );
            this.controller.step(
              {
                forward: 1, right: 0, jump: false,
                yaw: Math.atan2(-dx, -dz),
              },
              FIXED_DT,
            );
            arrived = horizontalDistance(
              this.controller.position, target,
            ) <= 1e-4;
          }
        }
        if (arrived) {
          finished.push({ move, reached: true });
          this.activeMoves.delete(move.request.humanoidId);
        } else if (move.elapsed >= MOVE_TO_TIMEOUT) {
          finished.push({ move, reached: false });
          this.activeMoves.delete(move.request.humanoidId);
        }
      }
      if (!playerStepped) {
        // Player tidak auto-move step ini (manual/idle, atau
        // auto-move baru selesai): gerak biasa per fixed step.
        const { x, z } = this.controller.position;
        const respawns = this.controller.respawnCount;
        this.controller.step(input, FIXED_DT);
        if ((input.forward !== 0 || input.right !== 0)
          && this.controller.respawnCount === respawns) {
          this.manualWalk.steps++;
          this.manualWalk.x += this.controller.position.x - x;
          this.manualWalk.z += this.controller.position.z - z;
        }
      }
    }
    void steps;

    // Sinkron NPC: konteks peminta = otoritas dirty (Three/AABB);
    // konteks lain suppress. NPC runtime (Instance.new) hanya ada
    // di konteks pembuatnya — id runtime konteks lain bisa
    // tabrakan, jadi jangan ditulis ke sana.
    const syncNpc = async (move: ActiveMove): Promise<boolean> => {
      if (!move.mover) return true;
      const p = move.mover.position;
      const primary = move.requester;
      const ok = await this.contexts[primary].setNpcState(
        move.request.hrpId, p.x, p.y, p.z, move.mover.facingYaw, false,
      );
      if (!ok) return false;
      if (!move.request.hrpId.startsWith('runtime:')) {
        const other = primary === 'server' ? 'client' : 'server';
        await this.contexts[other].setNpcState(
          move.request.hrpId, p.x, p.y, p.z, move.mover.facingYaw, true,
        );
      }
      return true;
    };
    for (const move of this.activeMoves.values()) {
      if (!move.mover) continue;
      if (!await syncNpc(move)) {
        this.activeMoves.delete(move.request.humanoidId);
      }
    }
    // NPC yang baru selesai juga harus sinkron posisi akhirnya.
    for (const { move } of finished) {
      if (!move.mover) continue;
      await syncNpc(move);
      npcMoved = true;
    }
    if (npcMoved) await this.flushDirty();
    for (const { move, reached } of finished) {
      if (!move.mover && this.avatar) {
        this.controller.walkSpeed = this.avatar.walkSpeed;
      }
      if (reached) this.stats.moveFinishedTrue++;
      else this.stats.moveFinishedFalse++;
      await this.contexts[move.requester].fireMoveToFinished(
        move.request.humanoidId, reached,
      );
    }
  }

  /** Satu frame penuh host (lihat urutan di header). */
  async frame(dt: number, input: CharacterInput): Promise<void> {
    const frame = ++this.stats.frames;
    await this.contexts.step(dt);
    await this.flushDirty();
    // Constraint physics (ADR-0053): satu solver host sesudah
    // dirty authored masuk, sebelum controller membaca collider
    // dinamis. Readback yang sama ke server+client; fallen
    // menghancurkan record Luau lalu dirty destroyed di-flush
    // agar scene/collider bersih frame yang sama.
    if (this.renderer) {
      this.renderer.stepPhysics?.(dt);
      const sync = this.renderer.drainPhysicsSync?.()
        ?? { bodies: [], constraints: [] };
      if (sync.bodies.length > 0 || sync.constraints.length > 0) {
        const payload = JSON.stringify(sync);
        await this.contexts.server.setPhysicsState(payload);
        await this.contexts.client.setPhysicsState(payload);
        if (sync.bodies.some((body) => body.fallen)) {
          await this.flushDirty();
        }
      }
    }
    await this.drainMoveRequests();
    await this.advanceMoves(dt, input);

    if (this.controller.respawnCount !== this.lastRespawnCount) {
      this.lastRespawnCount = this.controller.respawnCount;
      // Auto-move player batal diam saat respawn (Character baru).
      for (const [humanoidId, move] of [...this.activeMoves]) {
        if (!move.mover) this.activeMoves.delete(humanoidId);
      }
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
    this.completedFrame = frame;
    this.simSeconds += dt;
  }
}
