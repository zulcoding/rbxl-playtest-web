import type {
  UserInputPayload, UserInputResult,
} from '../luau/DataModel';
import { cursorDecision, PointerTracker } from './hostInput';

/**
 * Wiring pointer aplikasi (slice58, P3 Dot PR129 R2):
 * satu-satunya jalur yang menghubungkan DomHud
 * (onGuiPointer) dan listener pointer host di elemen view
 * (pointerdown/move/up/cancel -> PointerTracker ->
 * fireUserInput/UIS). main.ts dan fixture proof browser
 * (tools/fixtures/gui-terminal-proof-entry.ts) memakai
 * fungsi ini persis sama, jadi assertion proof atas
 * terminal host vs GUI menguji kode aplikasi, bukan
 * salinan pola di fixture.
 *
 * Kepemilikan tombol: down/up/cancel GUI dicatat external
 * ke tracker host sebelum diteruskan ke Luau, supaya edge
 * chord mask buttons yang bubble ke view tidak di-emit
 * dobel sebagai input host processed=false (Dot PR129
 * R1); tombol yang bermula di luar HUD tetap milik host
 * dan terminalnya datang dari syncButtons/pointerup view
 * tepat sekali.
 */

export type GuiPointerPhase =
  | 'enter' | 'leave' | 'down' | 'up' | 'click' | 'cancel'
  | 'move' | 'wheel' | 'tap' | 'tapEnd' | 'swipe';

export interface GuiPointerWiringOptions {
  /** Gate dispatch gameplay (capture/studio): false =
   * listener host diam; noteExternal GUI tetap dicatat
   * supaya mask tracker tidak basi saat gate berubah. */
  dispatchAllowed: boolean;
  /** Teruskan fase pointer GUI ke konteks client Luau. */
  fireGuiPointer: (
    instanceId: string,
    phase: GuiPointerPhase,
    inputTypeName?: string,
    x?: number,
    y?: number,
    pointerId?: number,
    dx?: number,
    dy?: number,
  ) => void;
  /** Input fisik host -> UserInputService client. */
  fireUserInput: (
    payload: UserInputPayload,
  ) => Promise<UserInputResult>;
  /** Sesudah down host diterima tracker (mis. minta
   * pointer lock MouseBehavior dari gesture ini). */
  onHostPointerDown?: (event: PointerEvent) => void;
  /** Hasil CAS down host: stillCurrent = penekanan yang
   * sama masih ditahan (Sink terlambat penekanan lama
   * tidak boleh membatalkan drag penekanan baru). */
  onHostDownResult?: (
    event: PointerEvent,
    result: UserInputResult,
    stillCurrent: boolean,
  ) => void;
  /** Pointer lock aktif di elemen view (posisi virtual
   * dari movementX/Y, clientX/Y diam). */
  isPointerLocked?: (viewEl: HTMLElement) => boolean;
  /** Transisi tombol kanan mouse fisik (down/up/cancel/
   * edge chord/GUI external): host merekonsiliasi
   * pointer lock modal dari snapshot terakhir, jadi
   * lepas RMB melepas lock tanpa menunggu snapshot
   * berubah (Dot PR139 R1 P2). */
  onRightMouseChange?: (down: boolean) => void;
}

/** Batas host untuk rekonsiliasi cursor/pointer-lock. */
export interface CursorLockHost {
  setCursor: (cursor: string) => void;
  isPointerLocked: () => boolean;
  exitPointerLock: () => void;
}

/**
 * Rekonsiliasi snapshot input -> cursor/pointer-lock
 * host (slice66, Dot PR139 R1 P2): keputusan selalu
 * dinilai dengan state RMB tracker saat ini, bukan
 * default false — snapshot berubah (mis.
 * MouseIconEnabled) selagi RMB ditahan tidak melepas
 * lock modal yang diperoleh sah, dan jalur yang sama
 * dipakai saat RMB lepas/blur untuk melepasnya.
 * Tidak pernah meminta lock (itu gesture pointerdown).
 */
export function reconcileCursorLock(
  snapshot: Parameters<typeof cursorDecision>[0],
  tracker: PointerTracker,
  host: CursorLockHost,
): ReturnType<typeof cursorDecision> {
  const decision = cursorDecision(
    snapshot, tracker.rightMouseDown);
  host.setCursor(decision.cursor);
  if (!decision.pointerLock && host.isPointerLocked()) {
    host.exitPointerLock();
  }
  return decision;
}

/** Target event akuisisi pointer lock (document). */
export interface PointerLockChangeTarget {
  addEventListener: (
    type: 'pointerlockchange', fn: () => void,
  ) => void;
}

/**
 * Rekonsiliasi akuisisi pointer lock (Dot PR139 R2 P2):
 * requestPointerLock async — grant browser bisa tiba
 * sesudah RMB lepas (klik kanan cepat selagi modal),
 * saat release tidak melihat lock apa pun untuk
 * dilepas. Setiap pointerlockchange dinilai ulang
 * dengan snapshot + state RMB tracker TERKINI, jadi
 * grant terlambat yang sudah tidak sah dilepas tepat
 * sekali di sini; grant selagi RMB masih ditahan /
 * modal sudah hilang tetap dipertahankan. Host
 * isPointerLocked harus berarti lock milik aplikasi
 * (pointerLockElement === view), bukan lock asing.
 */
export function attachPointerLockReconcile(
  target: PointerLockChangeTarget,
  getSnapshot: () => Parameters<typeof cursorDecision>[0]
    | null,
  tracker: PointerTracker,
  host: CursorLockHost,
): void {
  target.addEventListener('pointerlockchange', () => {
    const snapshot = getSnapshot();
    if (snapshot) reconcileCursorLock(snapshot, tracker, host);
  });
}

export interface GuiPointerWiring {
  pointerTracker: PointerTracker;
  /** Callback DomHudOptions.onGuiPointer. */
  onGuiPointer: (
    instanceId: string,
    phase: GuiPointerPhase,
    inputTypeName?: string,
    x?: number,
    y?: number,
    pointerId?: number,
    dx?: number,
    dy?: number,
  ) => void;
  /** Pasang listener pointer host di elemen view (induk
   * overlay DomHud): down/move/up/cancel yang tidak
   * ditelan GUI sampai ke sini lewat bubble. */
  attachHostPointer: (viewEl: HTMLElement) => void;
}

export function createGuiPointerWiring(
  options: GuiPointerWiringOptions,
): GuiPointerWiring {
  const pointerTracker = new PointerTracker();
  const { dispatchAllowed } = options;
  // Laporkan hanya transisi RMB fisik; state sebelum
  // mutasi tracker dibandingkan sesudahnya di tiap
  // jalur down/up/cancel/edge chord/GUI external.
  const notifyRightMouse = (before: boolean): void => {
    const down = pointerTracker.rightMouseDown;
    if (down !== before) options.onRightMouseChange?.(down);
  };

  const onGuiPointer: GuiPointerWiring['onGuiPointer'] = (
    id, phase, inputTypeName, x, y, pointerId, dx, dy,
  ) => {
    // Tombol mouse GUI dimiliki DomHud (UIS processed di
    // sana): tracker host mencatatnya external supaya
    // edge chord mask tidak di-emit dobel (Dot PR129 R1).
    if (phase === 'down' || phase === 'up'
      || phase === 'cancel') {
      const before = pointerTracker.rightMouseDown;
      pointerTracker.noteExternal(
        pointerId ?? 0, inputTypeName ?? '', phase === 'down');
      notifyRightMouse(before);
    }
    if (!dispatchAllowed) return;
    options.fireGuiPointer(
      id, phase, inputTypeName, x, y, pointerId, dx, dy);
  };

  const attachHostPointer = (viewEl: HTMLElement): void => {
    viewEl.addEventListener('pointerdown', (event) => {
      if (!dispatchAllowed) return;
      const before = pointerTracker.rightMouseDown;
      const payload = pointerTracker.down({
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        button: event.button, x: event.clientX, y: event.clientY,
      });
      notifyRightMouse(before);
      if (!payload) return;
      // Identitas penekanan ini: Sink terlambat penekanan
      // lama tidak boleh membatalkan drag penekanan baru
      // pointerId sama (Dot PR85 P2).
      const pressId = pointerTracker.pressId(event.pointerId);
      options.onHostPointerDown?.(event);
      void options.fireUserInput(payload).then((result) => {
        options.onHostDownResult?.(
          event, result,
          pressId !== null && pointerTracker.isCurrentPress(
            event.pointerId, pressId));
      });
    });
    let pendingMouseMove:
      ReturnType<PointerTracker['move']> | null = null;
    let mouseMoveQueued = false;
    viewEl.addEventListener('pointermove', (event) => {
      if (!dispatchAllowed) return;
      // Edge chord mouse (Dot PR129 R1): tombol kedua yang
      // ditekan/dilepas selagi tombol pertama ditahan tidak
      // menghasilkan pointerdown/up, hanya mask buttons
      // berubah pada move ini. Tombol GUI sudah dicatat
      // external lewat onGuiPointer sebelum bubble ke sini.
      const before = pointerTracker.rightMouseDown;
      for (const payload of pointerTracker.syncButtons({
        pointerId: event.pointerId,
        pointerType: event.pointerType, buttons: event.buttons,
        x: event.clientX, y: event.clientY,
      })) {
        void options.fireUserInput(payload);
      }
      notifyRightMouse(before);
      // Pointer lock nyata: clientX/Y diam, delta dari
      // movementX/Y diakumulasi ke posisi virtual tracker.
      const locked = options.isPointerLocked?.(viewEl) ?? false;
      const payload = pointerTracker.move({
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        x: locked
          ? (pointerTracker.hoverX ?? event.clientX)
            + event.movementX
          : event.clientX,
        y: locked
          ? (pointerTracker.hoverY ?? event.clientY)
            + event.movementY
          : event.clientY,
      });
      if (payload.type === 'Touch') {
        void options.fireUserInput(payload);
        return;
      }
      // MouseMovement di-coalesce per frame: delta
      // diakumulasi supaya total gerakan tidak hilang,
      // dispatch tidak banjir.
      if (pendingMouseMove) {
        payload.dx = (payload.dx ?? 0)
          + (pendingMouseMove.dx ?? 0);
        payload.dy = (payload.dy ?? 0)
          + (pendingMouseMove.dy ?? 0);
      }
      pendingMouseMove = payload;
      if (!mouseMoveQueued) {
        mouseMoveQueued = true;
        requestAnimationFrame(() => {
          mouseMoveQueued = false;
          const latest = pendingMouseMove;
          pendingMouseMove = null;
          if (latest) void options.fireUserInput(latest);
        });
      }
    });
    const pointerRelease = (
      event: PointerEvent, cancelled: boolean,
    ) => {
      if (!dispatchAllowed) return;
      const before = pointerTracker.rightMouseDown;
      for (const payload of pointerTracker.up({
        pointerId: event.pointerId, x: event.clientX,
        y: event.clientY, cancelled,
        button: event.button, buttons: event.buttons,
      })) {
        void options.fireUserInput(payload);
      }
      notifyRightMouse(before);
    };
    viewEl.addEventListener('pointerup', (event) => {
      pointerRelease(event, false);
    });
    viewEl.addEventListener('pointercancel', (event) => {
      pointerRelease(event, true);
    });
  };

  return { pointerTracker, onGuiPointer, attachHostPointer };
}
