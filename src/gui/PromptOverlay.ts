import type * as THREE from 'three';
import { raycastAabb, vec3, type Collider, type Vec3 } from '../character/aabb';
import {
  promptActivationAgree, type PromptEntry,
} from '../luau/DataModel';
import { projectWorldPoint, type HudViewport } from './DomHud';
import {
  resolveLabelLayout, type LabelBox, type PlacedLabel,
} from './layoutLabels';

/**
 * PromptOverlay (T10, ADR-0010) — UI HTML ProximityPrompt.
 *
 * Sumber = snapshot prompt server+client (DataModel.promptSnapshot,
 * digabung host). Overlay menilai tiap frame: Enabled, jarak avatar
 * <= MaxActivationDistance (default 10), line-of-sight AABB bila
 * RequiresLineOfSight, eksklusivitas (default OnePerButton =
 * terdekat per tombol, tie-break id deterministik; AlwaysShow
 * selalu tampil). Elemen diproyeksikan dari kamera; di belakang
 * kamera tersembunyi (tidak flip). Teks Luau selalu textContent.
 *
 * Interaksi: tombol keyboard (default E, repeat diabaikan) atau
 * klik/tahan elemen (ClickablePrompt) — target keyboard dipin
 * per press saat keydown (pinKeyTarget) dan replay sesudah ack
 * CAS hanya mengaktifkan target pin itu sesudah revalidasi,
 * tidak pernah prompt lain yang kini terdekat (Dot PR85 88
 * P2-2). Pointerdown/up
 * stopPropagation supaya tidak memutar kamera orbit. HoldDuration
 * > 0 menampilkan progress; lepas tombol/klik, keluar jarak,
 * Enabled=false, atau Destroy me-reset hold tanpa Triggered.
 * Selesai hold / tekan sesaat = Triggered tepat sekali; tombol
 * harus dilepas dulu sebelum bisa memicu lagi.
 *
 * Aktivasi yang diterima membawa snapshot entry-nya sampai
 * selesai (Dot PR85 loop6 P2-2): field kualifikasi aktivasi
 * (`promptActivationAgree`: Enabled/tombol/durasi/jarak/LOS/
 * klik/eksklusivitas/parent/posisi) yang berubah di tengah
 * hold — termasuk perubahan server yang tereplikasi sehingga
 * kedua salinan sepakat nilai baru — me-reset hold dan
 * menuntut press baru, bukan menyelesaikan hold dengan
 * konfigurasi basi. Snapshot yang sama diteruskan ke
 * onTrigger supaya dispatch menolak perubahan yang terjadi
 * sesudah overlay selesai. Teks/nama/uiOffset bukan field
 * kualifikasi. Frame pertama sesudah aktivasi hanya
 * mengkredit irisan interval sejak aktivasi (P2-1), bukan
 * seluruh dt sejak render sebelumnya. Ujung irisan itu
 * timestamp batas frame yang sama dengan yang menghasilkan
 * dt (loop7 P2-1), bukan jam sesudah proyeksi: proyeksi
 * lambat tidak boleh mengkredit waktu yang juga terkandung
 * di dt frame berikutnya (overlap), jadi total kredit hold
 * tidak pernah melebihi waktu sejak aktivasi pada batas
 * frame yang dinilai.
 */

export interface PromptOverlayOptions {
  /** Snapshot aktivasi yang diterima diteruskan supaya
   *  dispatch bisa menolak konfigurasi yang berubah
   *  sesudah overlay menyelesaikan aktivasi ini. */
  onTrigger: (instanceId: string, accepted: PromptEntry) => void;
  onHoldPhase?: (
    instanceId: string,
    phase: 'PromptButtonHoldBegan' | 'PromptButtonHoldEnded',
  ) => void;
  /** Jam ms saat aktivasi diterima; default
   *  performance.now, diinjeksi tes deterministik. Ujung
   *  clamp frame pertama adalah timestamp batas frame dari
   *  update(), bukan jam ini sesudah proyeksi (loop7). */
  now?: () => number;
}

export interface VisiblePrompt {
  entry: PromptEntry;
  distance: number;
}

/** Sensus prompt frame terakhir untuk telemetry checkpoint:
 *  membedakan "tidak ada prompt / tidak ada yang dekat"
 *  dari "sistem prompt rusak" saat visibleIds kosong
 *  (slice92; bundle asli slice90 visible []). nearest =
 *  prompt Enabled terdekat tanpa syarat jarak/LOS/kamera,
 *  null bila tidak ada yang Enabled. */
export interface PromptCensus {
  total: number;
  enabled: number;
  overlayEnabled: boolean;
  nearest: {
    id: string;
    instancePath: string | null;
    name: string;
    keyboardKeyCode: string;
    distance: number;
    maxActivationDistance: number;
    holdDuration: number;
    /** Posisi dunia prompt (slice121): checkpoint
     *  walk-to-prompt menavigasi WASD ke sini tanpa
     *  teleport; telemetry saja, bukan gameplay. */
    position: [number, number, number];
  } | null;
}

/** Keadaan prompt terkini untuk revalidasi replay ack:
 *  snapshot segar host sesudah dispatch CAS, bukan frame
 *  render terakhir (callback CAS bisa mengubah prompt
 *  sebelum overlay update berikutnya, Sol PR85). */
export interface PromptRevalidation {
  entries: readonly PromptEntry[];
  avatar: Vec3;
  colliders: readonly Collider[];
  camera?: THREE.PerspectiveCamera;
  viewport?: HudViewport;
}

/** Detail prompt terlihat untuk telemetry proof: identitas +
 *  konfigurasi + jarak, urutan sama dengan visibleIds. */
export interface VisiblePromptDetail {
  id: string;
  instancePath: string | null;
  name: string;
  actionText: string;
  objectText: string;
  keyboardKeyCode: string;
  distance: number;
  maxActivationDistance: number;
  holdDuration: number;
}

/** Enum.KeyCode name -> KeyboardEvent.code (subset umum). */
export function keyCodeToCode(name: string): string {
  if (/^[A-Z]$/.test(name)) return `Key${name}`;
  if (/^[0-9]$/.test(name)) return `Digit${name}`;
  const map: Record<string, string> = {
    Space: 'Space', Return: 'Enter', Escape: 'Escape',
    LeftShift: 'ShiftLeft', RightShift: 'ShiftRight',
    LeftControl: 'ControlLeft', RightControl: 'ControlRight',
    LeftAlt: 'AltLeft', RightAlt: 'AltRight',
    Tab: 'Tab', Backspace: 'Backspace',
    One: 'Digit1', Two: 'Digit2', Three: 'Digit3', Four: 'Digit4',
    Five: 'Digit5', Six: 'Digit6', Seven: 'Digit7', Eight: 'Digit8',
    Nine: 'Digit9', Zero: 'Digit0',
  };
  if (map[name]) return map[name];
  if (/^F([1-9]|1[0-2])$/.test(name)) return name;
  return 'KeyE';
}

function hasLineOfSight(
  avatar: Vec3,
  entry: PromptEntry,
  colliders: readonly Collider[],
): boolean {
  const eye = vec3(avatar.x, avatar.y + 1.5, avatar.z);
  const target = vec3(
    entry.position[0], entry.position[1], entry.position[2],
  );
  const dx = target.x - eye.x;
  const dy = target.y - eye.y;
  const dz = target.z - eye.z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist <= 1e-6) return true;
  const dir = vec3(dx / dist, dy / dist, dz / dist);
  for (const collider of colliders) {
    if (!collider.canCollide) continue;
    if (collider.instanceId === entry.parentId) continue;
    const hit = raycastAabb(eye, dir, collider.box, dist);
    // Toleransi 0.5 stud di ujung: part jangkar/permukaan dekat
    // prompt tidak memblokir prompt-nya sendiri.
    if (hit !== null && hit < dist - 0.5) return false;
  }
  return true;
}

/**
 * Prompt yang boleh tampil: Enabled + dalam jarak + LOS +
 * tidak di belakang kamera, lalu eksklusivitas. Filter
 * belakang kamera SEBELUM pemilihan pemenang per tombol
 * (Dot PR#10 P2): prompt E tersembunyi di belakang kamera
 * tidak boleh memblokir prompt E di depan. Urutan
 * deterministik jarak lalu id.
 */
export function selectVisiblePrompts(
  entries: readonly PromptEntry[],
  avatar: Vec3,
  colliders: readonly Collider[],
  camera?: THREE.PerspectiveCamera,
  viewport?: HudViewport,
): VisiblePrompt[] {
  const candidates: VisiblePrompt[] = [];
  for (const entry of entries) {
    if (!entry.enabled) continue;
    if (camera && viewport &&
      projectWorldPoint(camera, entry.position, viewport).behind) {
      continue;
    }
    const max = entry.maxActivationDistance > 0
      ? entry.maxActivationDistance : 10;
    const distance = Math.hypot(
      entry.position[0] - avatar.x,
      entry.position[1] - avatar.y,
      entry.position[2] - avatar.z,
    );
    if (distance > max) continue;
    if (entry.requiresLineOfSight &&
      !hasLineOfSight(avatar, entry, colliders)) continue;
    candidates.push({ entry, distance });
  }
  candidates.sort((a, b) =>
    a.distance - b.distance ||
    (a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0));
  const seenKeys = new Set<string>();
  return candidates.filter(({ entry }) => {
    if (entry.exclusivity === 'AlwaysShow') return true;
    const key = entry.exclusivity === 'OneGlobally'
      ? '*' : entry.keyboardKeyCode;
    if (seenKeys.has(key)) return false;
    seenKeys.add(key);
    return true;
  });
}

interface ElementRecord {
  el: HTMLElement;
  objectEl: HTMLElement;
  actionEl: HTMLElement;
  keyEl: HTMLElement;
  progressEl: HTMLElement;
  entry: PromptEntry;
}

interface HoldState {
  id: string;
  source: 'key' | 'pointer';
  code: string;
  elapsed: number;
  /** Snapshot entry saat aktivasi diterima: frame berikut
   *  harus sepakat field kualifikasinya, dan snapshot ini
   *  yang diteruskan ke dispatch saat hold selesai
   *  (Dot PR85 loop6 P2-2). */
  accepted: PromptEntry;
  /** Waktu aktivasi (ms) sampai frame dt>0 pertama
   *  mengkredit irisan sejak aktivasi saja; null sesudah
   *  frame itu — interval berikutnya kedua ujungnya
   *  sesudah aktivasi (Dot PR85 loop6 P2-1). Update dt=0
   *  (refresh snapshot) tidak menghabiskan clamp ini. */
  activatedAtMs: number | null;
}

/** Salinan entry aktivasi; posisi/uiOffset tidak berbagi
 *  array dengan snapshot pemanggil. */
function clonePromptEntry(entry: PromptEntry): PromptEntry {
  return {
    ...entry,
    position: [...entry.position],
    uiOffset: [...entry.uiOffset],
  };
}

export class PromptOverlay {
  readonly root: HTMLElement;
  private readonly elements = new Map<string, ElementRecord>();
  private visible: VisiblePrompt[] = [];
  private enabled = true;
  private hold: HoldState | null = null;
  /** Tombol yang sudah memicu dan belum dilepas (anti repeat). */
  private readonly consumedCodes = new Set<string>();
  readonly stats = { triggers: 0, holdsStarted: 0, holdsReset: 0 };
  private lastCensus: PromptCensus = {
    total: 0, enabled: 0, overlayEnabled: true, nearest: null,
  };

  constructor(
    container: HTMLElement,
    private readonly options: PromptOverlayOptions,
  ) {
    this.root = document.createElement('div');
    this.root.dataset.rbxlPrompts = '1';
    Object.assign(this.root.style, {
      position: 'absolute', inset: '0', overflow: 'hidden',
      pointerEvents: 'none',
    });
    container.appendChild(this.root);
  }

  setVisible(visible: boolean): void {
    this.enabled = visible;
    this.root.style.display = visible ? '' : 'none';
  }

  get elementCount(): number {
    return this.elements.size;
  }

  get visibleIds(): string[] {
    return this.visible.map((v) => v.entry.id);
  }

  get visibleDetails(): VisiblePromptDetail[] {
    return this.visible.map(({ entry, distance }) => ({
      id: entry.id,
      instancePath: entry.instancePath ?? null,
      name: entry.name,
      actionText: entry.actionText,
      objectText: entry.objectText,
      keyboardKeyCode: entry.keyboardKeyCode,
      distance,
      maxActivationDistance: entry.maxActivationDistance > 0
        ? entry.maxActivationDistance : 10,
      holdDuration: entry.holdDuration,
    }));
  }

  get census(): PromptCensus {
    return {
      ...this.lastCensus,
      nearest: this.lastCensus.nearest
        ? { ...this.lastCensus.nearest,
          position: [...this.lastCensus.nearest.position] }
        : null,
    };
  }

  get holdProgress(): number {
    if (!this.hold || this.hold.accepted.holdDuration <= 0) return 0;
    return Math.min(
      1, this.hold.elapsed / this.hold.accepted.holdDuration);
  }

  private nowMs(): number {
    return this.options.now?.() ?? performance.now();
  }

  elementFor(instanceId: string): HTMLElement | undefined {
    return this.elements.get(instanceId)?.el;
  }

  /**
   * Reconcile + posisikan elemen, majukan hold sebesar dt.
   * Hold yang prompt-nya hilang dari daftar terlihat (keluar
   * jarak/disable/destroy/LOS) di-reset tanpa Triggered.
   * `frameTimestampMs` = batas frame yang menghasilkan dt
   * (ujung interval dt); host wajib meneruskannya untuk
   * frame dt>0 supaya clamp frame pertama memakai ujung
   * yang sama, bukan jam sesudah proyeksi overlay ini
   * (Dot PR85 loop7 P2-1). Tanpa timestamp (pemanggil
   * langsung/tes) ujungnya jam evaluasi sekarang.
   */
  update(
    entries: readonly PromptEntry[],
    avatar: Vec3,
    camera: THREE.PerspectiveCamera,
    viewport: HudViewport,
    colliders: readonly Collider[],
    dt: number,
    obstacles: readonly Omit<LabelBox, 'id'>[] = [],
    frameTimestampMs?: number,
  ): PlacedLabel[] {
    this.visible = selectVisiblePrompts(
      this.enabled ? entries : [], avatar, colliders, camera, viewport,
    );
    let nearest: PromptCensus['nearest'] = null;
    let enabledCount = 0;
    for (const entry of entries) {
      if (!entry.enabled) continue;
      enabledCount++;
      const distance = Math.hypot(
        entry.position[0] - avatar.x,
        entry.position[1] - avatar.y,
        entry.position[2] - avatar.z,
      );
      if (!nearest || distance < nearest.distance
        || (distance === nearest.distance && entry.id < nearest.id)) {
        nearest = {
          id: entry.id,
          instancePath: entry.instancePath ?? null,
          name: entry.name,
          keyboardKeyCode: entry.keyboardKeyCode,
          distance,
          maxActivationDistance: entry.maxActivationDistance > 0
            ? entry.maxActivationDistance : 10,
          holdDuration: entry.holdDuration,
          position: [...entry.position],
        };
      }
    }
    this.lastCensus = {
      total: entries.length, enabled: enabledCount,
      overlayEnabled: this.enabled, nearest,
    };
    const seen = new Set<string>();
    const wanted: LabelBox[] = [];
    for (const { entry } of this.visible) {
      seen.add(entry.id);
      const record = this.ensure(entry);
      this.root.appendChild(record.el);
      // textContent saja — markup Luau tidak pernah diparse.
      if (record.objectEl.textContent !== entry.objectText) {
        record.objectEl.textContent = entry.objectText;
      }
      record.objectEl.style.display = entry.objectText ? 'block' : 'none';
      if (record.actionEl.textContent !== entry.actionText) {
        record.actionEl.textContent = entry.actionText;
      }
      if (record.keyEl.textContent !== entry.keyboardKeyCode) {
        record.keyEl.textContent = entry.keyboardKeyCode;
      }
      const projected = projectWorldPoint(camera, entry.position, viewport);
      record.el.dataset.behind = projected.behind ? '1' : '';
      record.el.style.pointerEvents = entry.clickablePrompt
        ? 'auto' : 'none';
      if (projected.behind) {
        record.el.style.display = 'none';
        continue;
      }
      record.el.style.display = 'flex';
      // Ukuran nyata bila layout ada; fallback estimasi teks
      // (fake DOM tes) supaya clamp tetap deterministik.
      const measuredW = (record.el as HTMLElement).offsetWidth || 0;
      const measuredH = (record.el as HTMLElement).offsetHeight || 0;
      const width = Math.min(
        measuredW > 0 ? measuredW
          : Math.max(96, 48 + entry.actionText.length * 9),
        Math.max(0, viewport.width - 16),
      );
      const height = measuredH > 0 ? measuredH
        : (entry.objectText ? 72 : 56);
      // Elemen translate(-50%,-100%): kotak diinginkan berakhir
      // di titik proyeksi + uiOffset.
      wanted.push({
        id: entry.id,
        left: projected.x + entry.uiOffset[0] - width / 2,
        top: projected.y + entry.uiOffset[1] - height,
        width,
        height,
        priority: 0, // prompt quest menang atas billboard/HUD label
      });
    }
    // V7: clamp tepi + anti-overlap antar prompt dan terhadap
    // obstacle HUD layar; prompt tidak terpotong di mobile.
    const placed = resolveLabelLayout(wanted, viewport, obstacles);
    for (const box of placed) {
      const record = this.elements.get(box.id);
      if (!record) continue;
      record.el.style.left = `${box.left + box.width / 2}px`;
      record.el.style.top = `${box.top + box.height}px`;
      record.el.dataset.labelMoved = box.moved ? '1' : '';
    }
    for (const [id, record] of [...this.elements]) {
      if (!seen.has(id)) {
        record.el.remove();
        this.elements.delete(id);
      }
    }
    if (this.hold) {
      const current = this.visible.find((v) => v.entry.id === this.hold!.id);
      const record = this.elements.get(this.hold.id);
      if (!current || record?.el.dataset.behind === '1') {
        this.resetHold();
      } else if (!promptActivationAgree(
        current.entry, this.hold.accepted)) {
        // Konfigurasi kualifikasi berubah di tengah hold
        // (mis. server HoldDuration 0,2->1 lalu tereplikasi
        // ke client, kedua salinan sepakat nilai baru):
        // aktivasi basi ditolak, bukan diselesaikan dengan
        // snapshot lama; press yang sama tidak boleh
        // memulai ulang di bawah konfigurasi baru sebelum
        // dilepas (Dot PR85 loop6 P2-2).
        const { code, source } = this.hold;
        this.resetHold();
        if (source === 'key') this.consumedCodes.add(code);
      } else {
        // Hanya frame terpantau target terlihat yang
        // mengkredit hold; frame target hilang me-reset
        // di cabang atas (Dot PR85 loop5 P2-2). Frame
        // dt>0 pertama sesudah aktivasi hanya mengkredit
        // irisan sejak aktivasi: replay di ujung interval
        // render 100 ms tidak mengkredit 100 ms penuh
        // untuk prompt 50 ms (loop6 P2-1); tanpa kredit
        // interval ack->snapshot, elapsed mulai 0 di
        // replay. Update dt=0 tidak menghabiskan clamp.
        // Ujung irisan = timestamp batas frame yang sama
        // dengan dt (loop7 P2-1): aktivasi 97, batas frame
        // 100, proyeksi baru selesai 130 mengkredit 3 ms,
        // bukan 33 ms yang tumpang tindih dt frame
        // berikutnya (batas 132, dt 32 ms) sampai hold
        // 50 ms selesai pada elapsed nyata 36 ms. Batas
        // frame sebelum aktivasi tidak menghabiskan clamp:
        // frame berikutnya tetap di-clamp sejak aktivasi.
        let step = Math.max(0, dt);
        if (this.hold.activatedAtMs !== null && dt > 0) {
          const frameEndMs = frameTimestampMs ?? this.nowMs();
          step = Math.min(step, Math.max(
            0, (frameEndMs - this.hold.activatedAtMs) / 1000));
          if (frameEndMs > this.hold.activatedAtMs) {
            this.hold.activatedAtMs = null;
          }
        }
        this.hold.elapsed += step;
        if (this.hold.elapsed >= this.hold.accepted.holdDuration) {
          const { id, code, source, accepted } = this.hold;
          this.hold = null;
          if (source === 'key') this.consumedCodes.add(code);
          this.options.onHoldPhase?.(id, 'PromptButtonHoldEnded');
          this.fire(id, accepted);
        }
      }
    }
    // Progress bar semua elemen (yang tidak di-hold = 0).
    for (const [id, record] of this.elements) {
      const progress = this.hold?.id === id ? this.holdProgress : 0;
      record.progressEl.style.width = `${Math.round(progress * 100)}%`;
      record.el.dataset.holdProgress = progress.toFixed(3);
    }
    return placed;
  }

  /**
   * Pin target prompt untuk satu press keyboard pada saat
   * keydown fisik (Dot PR85 88 P2-2): identitas prompt
   * yang terpilih untuk tombol itu sekarang, atau null
   * bila tidak ada prompt / press ini tidak akan memicu
   * (repeat teronsumsi/hold tombol sama). Host menyimpan
   * pin ini bersama token press selama ack CAS pending;
   * replay sesudah ack hanya boleh mengaktifkan target
   * yang dipin ini, bukan prompt terdekat saat replay.
   */
  pinKeyTarget(code: string): string | null {
    if (this.consumedCodes.has(code)) return null;
    if (this.hold?.source === 'key' && this.hold.code === code) {
      return null;
    }
    const target = this.visible.find(
      (v) => keyCodeToCode(v.entry.keyboardKeyCode) === code &&
        this.elements.get(v.entry.id)?.el.dataset.behind !== '1',
    );
    return target?.entry.id ?? null;
  }

  /**
   * Aktifkan prompt yang dipin saat keydown, sesudah ack
   * CAS Pass press itu. Target direvalidasi pada keadaan
   * sekarang: masih terlihat terpilih (Enabled, dalam
   * jarak, LOS, eksklusivitas, tidak di belakang kamera)
   * dan KeyboardKeyCode-nya masih tombol press ini.
   * Target hilang/destroy/disable/keluar jarak/kalah
   * eksklusivitas/ganti tombol = tidak ada aktivasi, dan
   * TIDAK ada fallback ke prompt lain yang kini terdekat
   * (pin null juga tidak mengaktifkan apa pun). Identitas
   * pin adalah id instance, jadi rebuild elemen overlay
   * di antara keydown dan ack tidak mengalihkan target.
   */
  /** Target pin ter-revalidasi keadaan terkini, atau
   *  undefined; tanpa fallback prompt lain. */
  private findPinnedTarget(
    code: string,
    pinnedId: string | null,
    fresh?: PromptRevalidation,
  ): VisiblePrompt | undefined {
    if (!pinnedId) return undefined;
    // Revalidasi terhadap keadaan terkini, bukan frame
    // render terakhir: callback CAS Begin bisa mengubah
    // KeyboardKeyCode/Enabled/jarak prompt pin sebelum
    // overlay update berikutnya (Sol PR85). Host memberi
    // snapshot segar sesudah dispatch; pilihan terlihat
    // dihitung ulang dari snapshot itu (tanpa fallback).
    const visible = fresh
      ? selectVisiblePrompts(
        this.enabled ? fresh.entries : [],
        fresh.avatar, fresh.colliders,
        fresh.camera, fresh.viewport,
      )
      : this.visible;
    // Pilihan segar lokal replay saja: this.visible tetap
    // pilihan ter-render yang dilihat pemain dan dipakai
    // pinKeyTarget press berikutnya sampai update()
    // berikutnya menerbitkannya (Sol PR85).
    return visible.find(
      (v) => v.entry.id === pinnedId &&
        keyCodeToCode(v.entry.keyboardKeyCode) === code &&
        (fresh?.camera
          || this.elements.get(v.entry.id)?.el.dataset.behind !== '1'),
    );
  }

  keyDownPinned(
    code: string,
    pinnedId: string | null,
    fresh?: PromptRevalidation,
  ): boolean {
    if (!pinnedId || this.consumedCodes.has(code)) return false;
    if (this.hold?.source === 'key' && this.hold.code === code) {
      return false;
    }
    const target = this.findPinnedTarget(code, pinnedId, fresh);
    if (!target) return false;
    this.beginActivation(target.entry, 'key', code);
    return true;
  }

  /**
   * Replay ack satu press: aktivasi pin + cleanup lepas
   * hanya bila press INI yang mengaktifkan. Tap lama yang
   * ack-nya tiba sesudah press baru tombol sama mulai hold
   * (ack urutan terbalik) ditolak keyDownPinned dan tidak
   * boleh keyUp membatalkan hold press baru itu (Sol PR85).
   *
   * Hold dihitung mulai replay ini, sesudah revalidasi —
   * tanpa kredit interval ack->snapshot (Dot PR85 loop5
   * P2-2): selama snapshot pending target bisa keluar-masuk
   * jarak/disable tanpa terpantau, jadi waktu itu tidak
   * membuktikan hold valid berkelanjutan. Frame pertama
   * sesudah replay di-clamp ke irisan sejak replay sampai
   * timestamp batas frame itu (loop6/loop7 P2-1). Press
   * yang sudah lepas saat replay
   * hanya mengaktifkan prompt instan; hold-nya reset
   * tanpa Triggered.
   */
  replayPinned(
    code: string,
    pinnedId: string | null,
    released: boolean,
    fresh?: PromptRevalidation,
  ): boolean {
    const blockedByNewerPress = this.consumedCodes.has(code)
      || (this.hold?.source === 'key' && this.hold.code === code)
      // Replay press yang sudah lepas tidak boleh
      // menggantikan slot hold aktif tombol lain (Sol).
      || (released && this.hold !== null);
    if (blockedByNewerPress) {
      // State consumed/hold per tombol milik press baru
      // tidak menekan tap lama yang valid (ack terbalik,
      // Sol PR85): press lama yang sudah lepas tetap
      // trigger sekali bila target pinnya instan dan
      // ter-revalidasi, tanpa menyentuh state press baru.
      // Hold press lama tidak dikreditkan interval pending.
      const target = this.findPinnedTarget(code, pinnedId, fresh);
      if (!target || target.entry.holdDuration > 0) return false;
      this.fire(target.entry.id, clonePromptEntry(target.entry));
      return true;
    }
    const activated = this.keyDownPinned(code, pinnedId, fresh);
    if (released && activated) this.keyUp(code);
    return activated;
  }

  /** Keydown host langsung: pin + aktifkan target yang sama. */
  keyDown(code: string, repeat = false): boolean {
    if (repeat) return false;
    return this.keyDownPinned(code, this.pinKeyTarget(code));
  }

  keyUp(code: string): void {
    this.consumedCodes.delete(code);
    if (this.hold?.source === 'key' && this.hold.code === code) {
      this.resetHold();
    }
  }

  /** Fokus hilang: semua hold/reset (keyup bisa hilang). */
  blur(): void {
    this.consumedCodes.clear();
    if (this.hold) this.resetHold();
  }

  private beginActivation(
    entry: PromptEntry,
    source: 'key' | 'pointer',
    code: string,
  ): void {
    const accepted = clonePromptEntry(entry);
    if (entry.holdDuration > 0) {
      if (this.hold?.id === entry.id) return;
      if (this.hold) this.resetHold();
      this.hold = {
        id: entry.id, source, code, elapsed: 0,
        accepted, activatedAtMs: this.nowMs(),
      };
      this.stats.holdsStarted++;
      this.options.onHoldPhase?.(entry.id, 'PromptButtonHoldBegan');
    } else {
      if (source === 'key') this.consumedCodes.add(code);
      this.fire(entry.id, accepted);
    }
  }

  private resetHold(): void {
    if (!this.hold) return;
    const { id } = this.hold;
    this.hold = null;
    this.stats.holdsReset++;
    this.options.onHoldPhase?.(id, 'PromptButtonHoldEnded');
  }

  private fire(id: string, accepted: PromptEntry): void {
    this.stats.triggers++;
    this.options.onTrigger(id, accepted);
  }

  private ensure(entry: PromptEntry): ElementRecord {
    let record = this.elements.get(entry.id);
    if (!record) {
      const el = document.createElement('div');
      el.dataset.instanceId = entry.id;
      el.dataset.className = 'ProximityPrompt';
      Object.assign(el.style, {
        position: 'absolute', transform: 'translate(-50%,-100%)',
        display: 'flex', flexDirection: 'column', alignItems: 'center',
        gap: '2px', padding: '6px 12px', borderRadius: '10px',
        backgroundColor: 'rgba(17,24,39,0.9)', color: '#fff',
        border: '1px solid rgba(255,255,255,0.35)',
        boxShadow: '0 2px 10px rgba(0,0,0,0.45)',
        maxWidth: 'calc(100vw - 16px)',
        fontFamily: 'system-ui, sans-serif', textAlign: 'center',
        userSelect: 'none', cursor: 'pointer', zIndex: '950',
        minWidth: '96px', boxSizing: 'border-box',
      });
      const objectEl = document.createElement('div');
      Object.assign(objectEl.style, {
        fontSize: '12px', opacity: '0.85', lineHeight: '1.2',
        overflowWrap: 'anywhere',
      });
      const row = document.createElement('div');
      Object.assign(row.style, {
        display: 'flex', alignItems: 'center', gap: '8px',
      });
      const keyEl = document.createElement('div');
      Object.assign(keyEl.style, {
        fontSize: '13px', fontWeight: '700', lineHeight: '1',
        border: '1px solid rgba(255,255,255,0.65)', borderRadius: '5px',
        padding: '3px 7px', backgroundColor: 'rgba(255,255,255,0.14)',
      });
      const actionEl = document.createElement('div');
      Object.assign(actionEl.style, {
        fontSize: '16px', fontWeight: '600', lineHeight: '1.2',
        overflowWrap: 'anywhere', textShadow: '0 1px 2px rgba(0,0,0,0.6)',
      });
      const progressWrap = document.createElement('div');
      Object.assign(progressWrap.style, {
        width: '100%', height: '4px', borderRadius: '2px',
        backgroundColor: 'rgba(255,255,255,0.22)', overflow: 'hidden',
      });
      const progressEl = document.createElement('div');
      Object.assign(progressEl.style, {
        width: '0%', height: '100%', backgroundColor: '#4ade80',
      });
      progressWrap.appendChild(progressEl);
      row.appendChild(keyEl);
      row.appendChild(actionEl);
      el.appendChild(objectEl);
      el.appendChild(row);
      el.appendChild(progressWrap);
      const id = entry.id;
      el.addEventListener('pointerdown', (event) => {
        event.stopPropagation();
        const current = this.visible.find((v) => v.entry.id === id);
        if (current?.entry.clickablePrompt) {
          this.beginActivation(current.entry, 'pointer', '');
        }
      });
      const release = (event: Event) => {
        event.stopPropagation();
        if (this.hold?.source === 'pointer' && this.hold.id === id) {
          this.resetHold();
        }
      };
      el.addEventListener('pointerup', release);
      el.addEventListener('pointerleave', release);
      el.addEventListener('pointercancel', release);
      el.addEventListener('click', (event) => event.stopPropagation());
      record = { el, objectEl, actionEl, keyEl, progressEl, entry };
      this.elements.set(entry.id, record);
    }
    record.entry = entry;
    record.el.dataset.name = entry.name;
    return record;
  }

  /** Reset sesi: cabut semua elemen (orphan 0). */
  dispose(): void {
    this.blur();
    this.root.remove();
    this.elements.clear();
    this.visible = [];
  }
}
