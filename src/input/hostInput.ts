import type { UserInputPayload } from '../luau/DataModel';

/**
 * Pemetaan input fisik browser -> UserInputService /
 * ContextActionService (slice18, ADR-0055). Murni dan
 * deterministik: tidak membaca DOM/navigator, semua state
 * (pointer aktif, gamepad sebelumnya) eksplisit di tracker
 * supaya bisa diuji tanpa browser dan di-replay persis.
 */

const KEY_MAP: Record<string, string> = {
  Space: 'Space', ShiftLeft: 'LeftShift', ShiftRight: 'RightShift',
  ControlLeft: 'LeftControl', ControlRight: 'RightControl',
  AltLeft: 'LeftAlt', AltRight: 'RightAlt',
  MetaLeft: 'LeftSuper', MetaRight: 'RightSuper',
  Tab: 'Tab', Enter: 'Return', NumpadEnter: 'KeypadEnter',
  Escape: 'Escape', Backspace: 'Backspace',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Minus: 'Minus', Equal: 'Equals', BracketLeft: 'LeftBracket',
  BracketRight: 'RightBracket', Backslash: 'BackSlash',
  Semicolon: 'Semicolon', Quote: 'Quote', Comma: 'Comma',
  Period: 'Period', Slash: 'Slash', Backquote: 'Backquote',
  Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End',
  PageUp: 'PageUp', PageDown: 'PageDown', CapsLock: 'CapsLock',
  NumLock: 'NumLock', ScrollLock: 'ScrollLock', Pause: 'Pause',
  PrintScreen: 'Print', ContextMenu: 'Menu',
  NumpadDecimal: 'KeypadPeriod', NumpadDivide: 'KeypadDivide',
  NumpadMultiply: 'KeypadMultiply', NumpadSubtract: 'KeypadMinus',
  NumpadAdd: 'KeypadPlus', NumpadEqual: 'KeypadEquals',
};
const DIGITS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five',
  'Six', 'Seven', 'Eight', 'Nine'];

/** KeyboardEvent.code -> Enum.KeyCode name ('' bila tak dikenal). */
export function keyCodeName(code: string): string {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) {
    return DIGITS[Number(code.slice(5))]!;
  }
  if (/^Numpad[0-9]$/.test(code)) {
    return `Keypad${DIGITS[Number(code.slice(6))]}`;
  }
  if (/^F([1-9]|1[0-2])$/.test(code)) return code;
  return KEY_MAP[code] ?? '';
}

/** PointerEvent.button -> Enum.UserInputType (tengah=3, kanan=2). */
export function mouseButtonType(button: number): string {
  if (button === 0) return 'MouseButton1';
  if (button === 2) return 'MouseButton2';
  if (button === 1) return 'MouseButton3';
  return '';
}

export function pointerInputType(
  pointerType: string, button: number,
): string {
  if (pointerType === 'touch' || pointerType === 'pen') {
    return 'Touch';
  }
  return mouseButtonType(button);
}

/**
 * Tracker pointer multi-touch: Begin/Change/End per pointerId,
 * delta deterministik dari posisi terakhir pointer yang sama.
 * Pointer yang tidak pernah Begin tidak menghasilkan End yatim;
 * Begin duplikat pointer sama diabaikan.
 */
export class PointerTracker {
  readonly #active = new Map<number, {
    type: string; x: number; y: number; pressId: number;
  }>();
  // Identitas per penekanan: pointerId yang sama (mouse)
  // dipakai ulang penekanan berikutnya, jadi hasil CAS
  // terlambat penekanan lama tidak boleh diterapkan ke
  // penekanan baru (Dot PR85 P2).
  #nextPressId = 0;
  // Posisi hover mouse terpisah dari tombol ditahan: hover
  // tidak boleh memblokir down pointer yang sama (Sol P1).
  #hover: { x: number; y: number } | null = null;

  get activeCount(): number {
    return this.#active.size;
  }

  isDown(pointerId: number): boolean {
    return this.#active.has(pointerId);
  }

  /** Token penekanan aktif pointer ini (null bila tidak down). */
  pressId(pointerId: number): number | null {
    return this.#active.get(pointerId)?.pressId ?? null;
  }

  /** Benar hanya bila penekanan yang sama masih ditahan. */
  isCurrentPress(pointerId: number, pressId: number): boolean {
    return this.#active.get(pointerId)?.pressId === pressId;
  }

  get hoverX(): number | null { return this.#hover?.x ?? null; }
  get hoverY(): number | null { return this.#hover?.y ?? null; }

  down(input: {
    pointerId: number; pointerType: string; button: number;
    x: number; y: number; processed?: boolean;
  }): UserInputPayload | null {
    const type = pointerInputType(input.pointerType, input.button);
    if (!type || this.#active.has(input.pointerId)) return null;
    this.#nextPressId += 1;
    this.#active.set(input.pointerId, {
      type, x: input.x, y: input.y, pressId: this.#nextPressId,
    });
    return {
      phase: 'InputBegan', key: '', type,
      x: input.x, y: input.y, processed: input.processed ?? false,
      touchId: input.pointerId,
    };
  }

  move(input: {
    pointerId: number; pointerType: string;
    x: number; y: number; processed?: boolean;
  }): UserInputPayload {
    const active = this.#active.get(input.pointerId);
    if (active && active.type === 'Touch') {
      const payload: UserInputPayload = {
        phase: 'InputChanged', key: '', type: 'Touch',
        x: input.x, y: input.y,
        dx: input.x - active.x, dy: input.y - active.y,
        processed: input.processed ?? false, touchId: input.pointerId,
      };
      active.x = input.x;
      active.y = input.y;
      return payload;
    }
    // Mouse bergerak (dengan/tanpa tombol ditahan) =
    // MouseMovement Change; delta dari posisi mouse terakhir
    // (hover atau tombol ditahan), bukan movementX browser.
    const last = active ?? this.#hover;
    const dx = last ? input.x - last.x : 0;
    const dy = last ? input.y - last.y : 0;
    if (active) {
      active.x = input.x;
      active.y = input.y;
    }
    this.#hover = { x: input.x, y: input.y };
    return {
      phase: 'InputChanged', key: '', type: 'MouseMovement',
      x: input.x, y: input.y, dx, dy,
      processed: input.processed ?? false,
    };
  }

  up(input: {
    pointerId: number; x: number; y: number;
    cancelled?: boolean; processed?: boolean;
  }): UserInputPayload | null {
    const active = this.#active.get(input.pointerId);
    if (!active) return null;
    this.#active.delete(input.pointerId);
    return {
      phase: input.cancelled ? 'InputCancelled' : 'InputEnded',
      key: '', type: active.type, x: input.x, y: input.y,
      processed: input.processed ?? false, touchId: input.pointerId,
    };
  }

  /** Semua pointer aktif sebagai Cancel (blur/suspend). */
  cancelAll(): UserInputPayload[] {
    const out: UserInputPayload[] = [];
    for (const [pointerId, active] of this.#active) {
      out.push({
        phase: 'InputCancelled', key: '', type: active.type,
        x: active.x, y: active.y, touchId: pointerId,
      });
    }
    this.#active.clear();
    return out;
  }
}

/** WheelEvent -> MouseWheel Change, delta ternormalisasi tanda. */
export function wheelPayload(input: {
  deltaY: number; deltaMode: number; x: number; y: number;
  processed?: boolean;
}): UserInputPayload {
  // deltaMode: 0=pixel, 1=line, 2=page. Roblox Position.Z
  // positif = scroll ke atas; browser deltaY positif = bawah.
  const scale = input.deltaMode === 1 ? 1
    : input.deltaMode === 2 ? 10 : 1 / 100;
  const z = -input.deltaY * scale;
  return {
    phase: 'InputChanged', key: '', type: 'MouseWheel',
    x: input.x, y: input.y, z, dz: z,
    processed: input.processed ?? false,
  };
}

/** Mapping standar W3C gamepad -> Enum.KeyCode. */
export const GAMEPAD_BUTTONS = [
  'ButtonA', 'ButtonB', 'ButtonX', 'ButtonY',
  'ButtonL1', 'ButtonR1', 'ButtonL2', 'ButtonR2',
  'ButtonSelect', 'ButtonStart', 'ButtonL3', 'ButtonR3',
  'DPadUp', 'DPadDown', 'DPadLeft', 'DPadRight',
] as const;

export interface GamepadSnapshot {
  index: number;
  connected: boolean;
  buttons: Array<{ pressed: boolean; value: number }>;
  axes: number[];
}

const DEADZONE = 0.15;
export function applyDeadzone(value: number): number {
  if (!Number.isFinite(value) || Math.abs(value) < DEADZONE) {
    return 0;
  }
  const scaled = (Math.abs(value) - DEADZONE) / (1 - DEADZONE);
  return Math.sign(value) * Math.min(scaled, 1);
}

/**
 * Diff polling gamepad: hanya transisi tombol dan perubahan
 * sumbu melewati epsilon yang menghasilkan payload, urutan
 * deterministik (tombol urut mapping, lalu Thumbstick1/2).
 * Index 0..7 -> Gamepad1..8.
 */
export class GamepadTracker {
  readonly #previous = new Map<number, {
    buttons: boolean[]; axes: [number, number, number, number];
  }>();

  poll(pads: Array<GamepadSnapshot | null>): UserInputPayload[] {
    const out: UserInputPayload[] = [];
    const seen = new Set<number>();
    for (const pad of pads) {
      if (!pad || !pad.connected || pad.index < 0
        || pad.index > 7) continue;
      seen.add(pad.index);
      const type = `Gamepad${pad.index + 1}`;
      const prev = this.#previous.get(pad.index) ?? {
        buttons: GAMEPAD_BUTTONS.map(() => false),
        axes: [0, 0, 0, 0] as [number, number, number, number],
      };
      const buttons = GAMEPAD_BUTTONS.map((_, i) =>
        pad.buttons[i]?.pressed === true);
      GAMEPAD_BUTTONS.forEach((key, i) => {
        if (buttons[i] === prev.buttons[i]) return;
        out.push({
          phase: buttons[i] ? 'InputBegan' : 'InputEnded',
          key, type, x: 0, y: 0,
          z: buttons[i]
            ? Math.max(pad.buttons[i]?.value ?? 1, 0.01) : 0,
        });
      });
      const axes: [number, number, number, number] = [
        applyDeadzone(pad.axes[0] ?? 0),
        applyDeadzone(pad.axes[1] ?? 0),
        applyDeadzone(pad.axes[2] ?? 0),
        applyDeadzone(pad.axes[3] ?? 0),
      ];
      // Sumbu Y gamepad browser positif ke bawah; Roblox
      // Thumbstick Position.Y positif ke atas.
      const sticks: Array<[string, number, number, number, number]> = [
        ['Thumbstick1', axes[0], -axes[1], prev.axes[0], -prev.axes[1]],
        ['Thumbstick2', axes[2], -axes[3], prev.axes[2], -prev.axes[3]],
      ];
      for (const [key, x, y, px, py] of sticks) {
        if (Math.abs(x - px) < 0.001 && Math.abs(y - py) < 0.001) {
          continue;
        }
        out.push({
          phase: 'InputChanged', key, type, x, y,
          dx: x - px, dy: y - py,
        });
      }
      this.#previous.set(pad.index, { buttons, axes });
    }
    // Gamepad hilang dari polling = tombol ditahan dilepas
    // deterministik (disconnect event host juga Cancel di Luau;
    // payload End di sini menjaga tracker konsisten bila
    // event disconnect tidak sampai).
    for (const [index, prev] of [...this.#previous]) {
      if (seen.has(index)) continue;
      const type = `Gamepad${index + 1}`;
      GAMEPAD_BUTTONS.forEach((key, i) => {
        if (prev.buttons[i]) {
          out.push({
            phase: 'InputEnded', key, type, x: 0, y: 0, z: 0,
          });
        }
      });
      this.#previous.delete(index);
    }
    return out;
  }

  /**
   * Lupakan state polling sebelumnya (blur/disconnect):
   * poll berikutnya diff dari netral, jadi tombol yang
   * masih ditahan fisik menghasilkan Begin baru yang
   * merekonsiliasi held Luau yang sudah di-Cancel.
   */
  reset(): void {
    this.#previous.clear();
  }

  /** Vektor gerak avatar dari stick kiri + lompat ButtonA. */
  movement(pads: Array<GamepadSnapshot | null>): {
    forward: number; right: number; jump: boolean;
  } {
    const pad = pads.find((p) => p?.connected);
    if (!pad) return { forward: 0, right: 0, jump: false };
    return {
      forward: -applyDeadzone(pad.axes[1] ?? 0),
      right: applyDeadzone(pad.axes[0] ?? 0),
      jump: pad.buttons[0]?.pressed === true,
    };
  }
}

/**
 * State polling gamepad host + pagar generasi (Dot PR85 P2).
 * Poll berjalan async (dispatch Luau per payload); blur,
 * visibility hidden, konsol, atau disconnect di tengah poll
 * meng-invalidate generasi itu: payload sisa tidak boleh
 * di-dispatch, hasil Sink terlambat tidak boleh dicatat, dan
 * vektor gerak poll lama tidak boleh menghidupkan avatar
 * sesudah Cancel. Invalidate juga mereset tracker + Sink,
 * jadi poll pertama sesudah refocus/reconnect merekonsiliasi
 * kontrol yang masih ditahan fisik (mis. ButtonA) sebagai
 * Begin baru dengan keputusan Sink segar, bukan jump dari
 * state basi tanpa Begin. Reset menyeluruh (bukan per pad)
 * supaya payload pad lain yang terlanjur terhitung diff-nya
 * tapi belum ter-dispatch tidak hilang: poll berikutnya
 * menghitung ulang, dan Begin duplikat pad yang tidak
 * ter-Cancel ditekan di Luau.
 */
export class GamepadPollState {
  readonly #tracker = new GamepadTracker();
  readonly #sink = new Map<string, boolean>();
  #generation = 0;

  get generation(): number {
    return this.#generation;
  }

  /** Pagar poll in-flight + reset tracker/Sink. */
  invalidate(): number {
    this.#generation += 1;
    this.#tracker.reset();
    this.#sink.clear();
    return this.#generation;
  }

  isCurrent(generation: number): boolean {
    return generation === this.#generation;
  }

  beginPoll(pads: Array<GamepadSnapshot | null>): {
    generation: number; payloads: UserInputPayload[];
  } {
    return {
      generation: this.#generation,
      payloads: this.#tracker.poll(pads),
    };
  }

  /**
   * Catat hasil CAS satu payload. Return false bila poll
   * sudah ter-invalidate: hasil terlambat dibuang.
   */
  recordResult(
    generation: number, payload: UserInputPayload, sunk: boolean,
  ): boolean {
    if (!this.isCurrent(generation)) return false;
    if (payload.key === 'Thumbstick1'
      || payload.key === 'ButtonA') {
      const terminal = payload.phase === 'InputEnded'
        || payload.phase === 'InputCancelled';
      // Per (pad, kontrol): End pad lain tidak mereset
      // Sink pad yang masih ditahan.
      this.#sink.set(`${payload.type}:${payload.key}`,
        terminal ? false : sunk);
    }
    return true;
  }

  /**
   * Vektor avatar sesudah filter Sink per pad; null bila
   * poll ter-invalidate (host tidak boleh menerapkannya).
   */
  movement(
    generation: number, pads: Array<GamepadSnapshot | null>,
  ): { forward: number; right: number; jump: boolean } | null {
    if (!this.isCurrent(generation)) return null;
    // Agregasi per pad: Sink pad1 tidak memblokir Pass pad2.
    let forward = 0;
    let right = 0;
    let jump = false;
    for (const pad of pads) {
      if (!pad?.connected) continue;
      const type = `Gamepad${pad.index + 1}`;
      const move = this.#tracker.movement([pad]);
      if (!this.#sink.get(`${type}:Thumbstick1`)
        && move.forward ** 2 + move.right ** 2
          > forward ** 2 + right ** 2) {
        forward = move.forward;
        right = move.right;
      }
      if (move.jump && !this.#sink.get(`${type}:ButtonA`)) {
        jump = true;
      }
    }
    return { forward, right, jump };
  }
}

/**
 * Keputusan cursor/capture host dari snapshot input Luau.
 * MouseIcon cloud tidak pernah di-fetch: ikon kustom hanya
 * diterima bila URL lokal (path relatif/data:) dari script;
 * rbxassetid/URL eksternal = placeholder cursor default.
 */
export function cursorDecision(snapshot: {
  mouseBehavior: string;
  mouseIcon: string;
  mouseIconEnabled: boolean;
  overrideMouseIconBehavior: string;
}): {
  cursor: string;
  pointerLock: boolean;
  iconRejected: boolean;
} {
  const forceHide = snapshot.overrideMouseIconBehavior === 'ForceHide';
  const forceShow = snapshot.overrideMouseIconBehavior === 'ForceShow';
  const hidden = forceHide
    || (!forceShow && !snapshot.mouseIconEnabled);
  const lock = snapshot.mouseBehavior === 'LockCenter'
    || snapshot.mouseBehavior === 'LockCurrentPosition';
  if (hidden || lock) {
    return { cursor: 'none', pointerLock: lock, iconRejected: false };
  }
  const icon = snapshot.mouseIcon.trim();
  if (icon) {
    const local = (icon.startsWith('/') && !icon.startsWith('//'))
      || icon.startsWith('./')
      || icon.startsWith('data:image/');
    if (!local) {
      return { cursor: 'default', pointerLock: false, iconRejected: true };
    }
    // Kutip/escape minimal: URL lokal tanpa karakter CSS liar.
    if (/["'()\\\s]/.test(icon)) {
      return { cursor: 'default', pointerLock: false, iconRejected: true };
    }
    return {
      cursor: `url("${icon}") 0 0, auto`,
      pointerLock: false, iconRejected: false,
    };
  }
  return { cursor: 'default', pointerLock: false, iconRejected: false };
}

/** Kapabilitas awal dari fitur browser (tanpa fingerprinting). */
export function initialCapabilities(input: {
  maxTouchPoints: number;
  hasGamepad: boolean;
}): {
  TouchEnabled: boolean;
  KeyboardEnabled: boolean;
  MouseEnabled: boolean;
  GamepadEnabled: boolean;
} {
  return {
    TouchEnabled: input.maxTouchPoints > 0,
    KeyboardEnabled: true,
    MouseEnabled: true,
    GamepadEnabled: input.hasGamepad,
  };
}
