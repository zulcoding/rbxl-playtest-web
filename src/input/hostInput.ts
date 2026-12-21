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
  // Per pointerId: tombol aktif milik host (type -> posisi/
  // token), mask buttons mouse terakhir teramati, dan
  // tombol yang dimiliki GUI (down GUI ditelan DomHud,
  // UIS processed di sana) supaya edge chord-nya tidak
  // di-emit dobel di sini (Dot PR129 R1).
  readonly #active = new Map<number, Map<string, {
    x: number; y: number; pressId: number;
  }>>();
  readonly #mask = new Map<number, number>();
  readonly #external = new Map<number, Set<string>>();
  // Identitas per penekanan: pointerId yang sama (mouse)
  // dipakai ulang penekanan berikutnya, jadi hasil CAS
  // terlambat penekanan lama tidak boleh diterapkan ke
  // penekanan baru (Dot PR85 P2).
  #nextPressId = 0;
  // Posisi hover mouse terpisah dari tombol ditahan: hover
  // tidak boleh memblokir down pointer yang sama (Sol P1).
  #hover: { x: number; y: number } | null = null;

  get activeCount(): number {
    let count = 0;
    for (const buttons of this.#active.values()) {
      count += buttons.size;
    }
    return count;
  }

  isDown(pointerId: number): boolean {
    return (this.#active.get(pointerId)?.size ?? 0) > 0;
  }

  /** Tombol kanan mouse fisik sedang ditahan, siapa pun
   * pemiliknya (host/GUI external/mask chord terakhir):
   * state yang sama dinilai saat meminta pointer lock
   * dan saat rekonsiliasi snapshot modal (Dot PR139
   * R1 P2). Lepas/cancel/blur (cancelAll) membersihkan
   * mask, jadi tidak ada RMB basi yang menahan lock. */
  get rightMouseDown(): boolean {
    for (const mask of this.#mask.values()) {
      if (mask & 2) return true;
    }
    for (const buttons of this.#active.values()) {
      if (buttons.has('MouseButton2')) return true;
    }
    for (const external of this.#external.values()) {
      if (external.has('MouseButton2')) return true;
    }
    return false;
  }

  /** Token penekanan aktif pointer ini (null bila tidak down). */
  pressId(pointerId: number): number | null {
    const buttons = this.#active.get(pointerId);
    if (!buttons || buttons.size === 0) return null;
    return [...buttons.values()].at(-1)!.pressId;
  }

  /** Benar hanya bila penekanan yang sama masih ditahan. */
  isCurrentPress(pointerId: number, pressId: number): boolean {
    const buttons = this.#active.get(pointerId);
    if (!buttons) return false;
    return [...buttons.values()]
      .some((entry) => entry.pressId === pressId);
  }

  get hoverX(): number | null { return this.#hover?.x ?? null; }
  get hoverY(): number | null { return this.#hover?.y ?? null; }

  #begin(
    pointerId: number, type: string, x: number, y: number,
    processed: boolean,
  ): UserInputPayload | null {
    let buttons = this.#active.get(pointerId);
    if (!buttons) {
      buttons = new Map();
      this.#active.set(pointerId, buttons);
    }
    if (buttons.has(type)
      || this.#external.get(pointerId)?.has(type)) return null;
    this.#nextPressId += 1;
    buttons.set(type, { x, y, pressId: this.#nextPressId });
    return {
      phase: 'InputBegan', key: '', type, x, y,
      processed, touchId: pointerId,
    };
  }

  #end(
    pointerId: number, type: string, x: number, y: number,
    cancelled: boolean, processed: boolean,
  ): UserInputPayload | null {
    const buttons = this.#active.get(pointerId);
    if (!buttons?.delete(type)) return null;
    if (buttons.size === 0) this.#active.delete(pointerId);
    return {
      phase: cancelled ? 'InputCancelled' : 'InputEnded',
      key: '', type, x, y, processed, touchId: pointerId,
    };
  }

  down(input: {
    pointerId: number; pointerType: string; button: number;
    x: number; y: number; processed?: boolean;
  }): UserInputPayload | null {
    const type = pointerInputType(input.pointerType, input.button);
    if (!type) return null;
    if (input.pointerType === 'mouse') {
      const bit = type === 'MouseButton1' ? 1
        : type === 'MouseButton2' ? 2 : 0;
      if (bit) {
        this.#mask.set(input.pointerId,
          (this.#mask.get(input.pointerId) ?? 0) | bit);
      }
    }
    return this.#begin(input.pointerId, type, input.x, input.y,
      input.processed ?? false);
  }

  /** Catat tombol mouse yang dimiliki GUI (DomHud menelan
   * down/up-nya, UIS processed di sana): edge mask-nya
   * tidak di-emit lagi sebagai input host. */
  noteExternal(
    pointerId: number, type: string, down: boolean,
  ): void {
    const bit = type === 'MouseButton1' ? 1
      : type === 'MouseButton2' ? 2 : 0;
    if (!bit) return;
    let external = this.#external.get(pointerId);
    if (!external) {
      external = new Set();
      this.#external.set(pointerId, external);
    }
    if (down) {
      external.add(type);
      this.#mask.set(pointerId,
        (this.#mask.get(pointerId) ?? 0) | bit);
    } else {
      external.delete(type);
      this.#mask.set(pointerId,
        (this.#mask.get(pointerId) ?? 0) & ~bit);
    }
  }

  /** Edge chord mouse pada pointermove (Dot PR129 R1):
   * browser hanya mengirim pointerdown/up saat mask
   * buttons 0<->nonnol, tombol kedua yang ditekan/dilepas
   * selagi tombol pertama ditahan terlihat di mask move.
   * Mask pertama teramati hanya dicatat (input bermula di
   * GUI/luar tidak diklaim); tombol external GUI dilewati. */
  syncButtons(input: {
    pointerId: number; pointerType: string; buttons: number;
    x: number; y: number;
  }): UserInputPayload[] {
    if (input.pointerType !== 'mouse') return [];
    const mask = input.buttons & 3;
    const prev = this.#mask.get(input.pointerId);
    this.#mask.set(input.pointerId, mask);
    if (prev === undefined || prev === mask) return [];
    const out: UserInputPayload[] = [];
    const removed = prev & ~mask;
    const added = mask & ~prev;
    if (removed & 1) {
      const payload = this.#end(input.pointerId,
        'MouseButton1', input.x, input.y, false, false);
      if (payload) out.push(payload);
    }
    if (removed & 2) {
      const payload = this.#end(input.pointerId,
        'MouseButton2', input.x, input.y, false, false);
      if (payload) out.push(payload);
    }
    if (added & 1) {
      const payload = this.#begin(input.pointerId,
        'MouseButton1', input.x, input.y, false);
      if (payload) out.push(payload);
    }
    if (added & 2) {
      const payload = this.#begin(input.pointerId,
        'MouseButton2', input.x, input.y, false);
      if (payload) out.push(payload);
    }
    return out;
  }

  move(input: {
    pointerId: number; pointerType: string;
    x: number; y: number; processed?: boolean;
  }): UserInputPayload {
    const buttons = this.#active.get(input.pointerId);
    const touch = buttons?.get('Touch');
    if (touch) {
      const payload: UserInputPayload = {
        phase: 'InputChanged', key: '', type: 'Touch',
        x: input.x, y: input.y,
        dx: input.x - touch.x, dy: input.y - touch.y,
        processed: input.processed ?? false,
        touchId: input.pointerId,
      };
      touch.x = input.x;
      touch.y = input.y;
      return payload;
    }
    // Mouse bergerak (dengan/tanpa tombol ditahan) =
    // MouseMovement Change; delta dari posisi mouse terakhir
    // (hover atau tombol ditahan), bukan movementX browser.
    const held = buttons ? [...buttons.values()].at(-1) : undefined;
    const last = held ?? this.#hover;
    const dx = last ? input.x - last.x : 0;
    const dy = last ? input.y - last.y : 0;
    if (buttons) {
      for (const entry of buttons.values()) {
        entry.x = input.x;
        entry.y = input.y;
      }
    }
    this.#hover = { x: input.x, y: input.y };
    return {
      phase: 'InputChanged', key: '', type: 'MouseMovement',
      x: input.x, y: input.y, dx, dy,
      processed: input.processed ?? false,
    };
  }

  /** Terminal pointerup/cancel. Dengan button: hanya
   * tombol itu (chord lain yang masih ditahan tidak ikut
   * berakhir); mask nol pada pointerup asli mengakhiri
   * semua tombol aktif pointer ini (edge lepas terlewat).
   * Tanpa button (legacy/cancel): semua tombol aktif. */
  up(input: {
    pointerId: number; x: number; y: number;
    cancelled?: boolean; processed?: boolean;
    button?: number; buttons?: number;
  }): UserInputPayload[] {
    if (input.cancelled) {
      // Cancel mengakhiri pointer ini apa pun mask yang
      // dilaporkan event: RMB tidak boleh basi sesudahnya.
      this.#mask.delete(input.pointerId);
      this.#external.delete(input.pointerId);
    } else if (input.buttons !== undefined) {
      this.#mask.set(input.pointerId, input.buttons & 3);
    }
    const buttons = this.#active.get(input.pointerId);
    if (!buttons || buttons.size === 0) return [];
    const types = input.cancelled || input.button === undefined
      || input.buttons === 0
      ? [...buttons.keys()]
      : [mouseButtonType(input.button)].filter(Boolean);
    const out: UserInputPayload[] = [];
    for (const type of types) {
      const payload = this.#end(input.pointerId, type,
        input.x, input.y, input.cancelled ?? false,
        input.processed ?? false);
      if (payload) out.push(payload);
    }
    return out;
  }

  /** Semua pointer aktif sebagai Cancel (blur/suspend),
   * terminal per tombol chord. */
  cancelAll(): UserInputPayload[] {
    const out: UserInputPayload[] = [];
    for (const [pointerId, buttons] of this.#active) {
      for (const [type, entry] of buttons) {
        out.push({
          phase: 'InputCancelled', key: '', type,
          x: entry.x, y: entry.y, touchId: pointerId,
        });
      }
    }
    this.#active.clear();
    this.#external.clear();
    this.#mask.clear();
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
      const flipY = (value: number) => (value === 0 ? 0 : -value);
      // Baseline diff = posisi terakhir yang terkirim ke
      // Luau, bukan sampel terakhir (Sol PR85 loop2):
      // drift sub-epsilon bertahap tidak hilang kumulatif,
      // dan kembali ke nol sesudah defleksi terkirim
      // selalu di-emit walau langkah terakhir sub-epsilon.
      const emittedAxes = [...prev.axes] as
        [number, number, number, number];
      const sticks: Array<
        [string, number, number, number, number, number]
      > = [
        ['Thumbstick1', axes[0], flipY(axes[1]),
          prev.axes[0], flipY(prev.axes[1]), 0],
        ['Thumbstick2', axes[2], flipY(axes[3]),
          prev.axes[2], flipY(prev.axes[3]), 2],
      ];
      for (const [key, x, y, px, py, base] of sticks) {
        const returnedToZero = x === 0 && y === 0
          && (px !== 0 || py !== 0);
        if (!returnedToZero
          && Math.abs(x - px) < 0.001
          && Math.abs(y - py) < 0.001) {
          continue;
        }
        out.push({
          phase: 'InputChanged', key, type, x, y,
          dx: x - px, dy: y - py,
        });
        emittedAxes[base] = axes[base]!;
        emittedAxes[base + 1] = axes[base + 1]!;
      }
      this.#previous.set(pad.index, { buttons, axes: emittedAxes });
    }
    // Gamepad hilang dari polling = tombol ditahan dilepas
    // deterministik (disconnect event host juga Cancel di Luau;
    // payload End di sini menjaga tracker konsisten bila
    // event disconnect tidak sampai). Sumbu terdefleksi
    // dipasangkan Change ke nol supaya GetGamepadState Luau
    // tidak basi.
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
      const sticks: Array<[string, number, number]> = [
        ['Thumbstick1', prev.axes[0], prev.axes[1]],
        ['Thumbstick2', prev.axes[2], prev.axes[3]],
      ];
      for (const [key, rawX, rawY] of sticks) {
        if (rawX !== 0 || rawY !== 0) {
          out.push({
            phase: 'InputChanged', key, type, x: 0, y: 0,
            dx: -rawX, dy: rawY,
          });
        }
      }
      this.#previous.delete(index);
    }
    return out;
  }

  /**
   * Lupakan state polling sebelumnya (blur): poll
   * berikutnya diff dari netral, jadi tombol yang masih
   * ditahan fisik menghasilkan Begin baru yang
   * merekonsiliasi held Luau yang sudah di-Cancel.
   */
  reset(): void {
    this.#previous.clear();
  }

  /** Lupakan satu pad saja (disconnect pad itu). */
  resetPad(index: number): void {
    this.#previous.delete(index);
  }

  /** Salinan dalam state diff terakhir (untuk rollback). */
  snapshot(): Map<number, {
    buttons: boolean[]; axes: [number, number, number, number];
  }> {
    const out = new Map<number, {
      buttons: boolean[]; axes: [number, number, number, number];
    }>();
    for (const [index, state] of this.#previous) {
      out.set(index, {
        buttons: [...state.buttons],
        axes: [...state.axes] as [number, number, number, number],
      });
    }
    return out;
  }

  /** Pulihkan state diff dari snapshot(). */
  restore(state: Map<number, {
    buttons: boolean[]; axes: [number, number, number, number];
  }>): void {
    this.#previous.clear();
    for (const [index, entry] of state) {
      this.#previous.set(index, {
        buttons: [...entry.buttons],
        axes: [...entry.axes] as [number, number, number, number],
      });
    }
  }

  /**
   * Terapkan satu payload yang benar-benar terkirim ke
   * Luau ke state diff: rollback poll ter-invalidate
   * berhenti di state terkirim terakhir, jadi transisi
   * yang belum terkirim dihitung ulang poll berikutnya
   * dan yang sudah terkirim tidak diulang.
   */
  applyDelivered(payload: UserInputPayload): void {
    const match = /^Gamepad([1-8])$/.exec(payload.type);
    if (!match) return;
    const index = Number(match[1]) - 1;
    let state = this.#previous.get(index);
    if (!state) {
      state = {
        buttons: GAMEPAD_BUTTONS.map(() => false),
        axes: [0, 0, 0, 0],
      };
      this.#previous.set(index, state);
    }
    const button = (GAMEPAD_BUTTONS as readonly string[])
      .indexOf(payload.key);
    if (button >= 0) {
      if (payload.phase === 'InputBegan') {
        state.buttons[button] = true;
      } else if (payload.phase === 'InputEnded'
        || payload.phase === 'InputCancelled') {
        state.buttons[button] = false;
      }
      return;
    }
    if (payload.key === 'Thumbstick1'
      || payload.key === 'Thumbstick2') {
      const base = payload.key === 'Thumbstick1' ? 0 : 2;
      state.axes[base] = payload.x ?? 0;
      // Payload Y positif ke atas; state axes mentah
      // browser positif ke bawah.
      const y = payload.y ?? 0;
      state.axes[base + 1] = y === 0 ? 0 : -y;
    }
  }

  /** Vektor gerak avatar dari stick kiri + lompat ButtonA. */
  movement(pads: Array<GamepadSnapshot | null>): {
    forward: number; right: number; jump: boolean;
  } {
    const pad = pads.find((p) => p?.connected);
    if (!pad) return { forward: 0, right: 0, jump: false };
    const forward = applyDeadzone(pad.axes[1] ?? 0);
    return {
      forward: forward === 0 ? 0 : -forward,
      right: applyDeadzone(pad.axes[0] ?? 0),
      jump: pad.buttons[0]?.pressed === true,
    };
  }
}

/** Identitas satu press ButtonA yang ter-ack Begin. */
export interface JumpPress {
  owner: string;
  pressId: number;
}

/** Vektor gerak terbitan poll: level ditahan + pulsa diskret. */
export interface GamepadMovement {
  forward: number;
  right: number;
  /** ButtonA Pass yang masih ditahan (level, replaceable). */
  jump: boolean;
  /**
   * Pemilik pulsa lompat diskret yang dialihkan terbitan
   * ini ke latch renderer (Dot PR85 loop4). Bukan level:
   * publish berikutnya boleh jumpPulses kosong tanpa
   * menghapus latch yang belum dikonsumsi tick.
   */
  jumpPulses: JumpPress[];
  /**
   * Press ButtonA Pass yang masih ditahan saat terbit,
   * identitas Begin ter-ack-nya dibawa walau keanggotaan
   * pemilik ditahan tidak berubah antar-publish
   * (End+Begin repress satu poll = pressId baru).
   */
  jumpHeldOwners: JumpPress[];
}

/**
 * Latch pulsa lompat diskret per pemilik (Dot PR85 loop4).
 * Begin Pass yang sudah End sebelum tick avatar tidak
 * boleh hidup di snapshot gerak replaceable: publish
 * survivors-only sesudah disconnect pad lain akan
 * menimpanya jump=false dan press valid hilang. Latch ini
 * terpisah dari vektor ditahan: publish berulang tidak
 * menghapusnya, hanya tick simulasi yang mengonsumsi.
 *
 * Semantik coalesce: latch adalah set per pemilik
 * (pulsa berulang pemilik sama sebelum konsumsi menyatu
 * jadi satu entri, latch terbatas jumlah pemilik) dan
 * semua pulsa pending yang tertangkap satu frame menyatu
 * jadi paling banyak satu lompat pada tick pertama frame
 * itu; konsumsi menghapus semuanya, jadi tidak ada
 * lompat kedua tick berikutnya. Pulsa pemilik baru yang
 * datang sesudah frame menangkap pending (mis. selama
 * frame async berjalan) tidak ikut tertangkap dan
 * menunggu frame berikut.
 * Cancel per pemilik (disconnect) hanya membuang pulsa
 * pemilik itu yang belum terkonsumsi — termasuk yang
 * sudah tertangkap frame tapi tick-nya belum jalan —
 * dan reconnect index sama tidak menghidupkan id lama
 * (tiap latch id monoton baru). Clear menyeluruh =
 * blur/visibility/konsol.
 */
export class JumpPulseLatch {
  #nextId = 0;
  readonly #pending = new Map<number, {
    owner: string; tag: number | undefined;
  }>();

  get size(): number {
    return this.#pending.size;
  }

  /** Pemilik pulsa pending, urut latch (untuk tes/audit). */
  owners(): string[] {
    return [...this.#pending.values()].map((e) => e.owner);
  }

  latch(owner: string, tag?: number): void {
    // Set per pemilik: press berulang pemilik sama sebelum
    // tick coalesce, bukan antrean lompat berikutnya.
    // Tag = identitas penekanan persis (Space) supaya tick
    // yang menyampaikan press itu sebagai level bisa
    // memensiunkan entri latch-nya saja.
    for (const entry of this.#pending.values()) {
      if (entry.owner === owner) return;
    }
    this.#nextId += 1;
    this.#pending.set(this.#nextId, { owner, tag });
  }

  /** Buang pulsa belum terkonsumsi milik satu pemilik. */
  cancelOwner(owner: string): void {
    for (const [id, entry] of this.#pending) {
      if (entry.owner === owner) this.#pending.delete(id);
    }
  }

  /** Buang entri pemilik+tag persis (press sudah terkirim). */
  cancelTagged(owner: string, tag: number): void {
    for (const [id, entry] of this.#pending) {
      if (entry.owner === owner && entry.tag === tag) {
        this.#pending.delete(id);
      }
    }
  }

  clear(): void {
    this.#pending.clear();
  }

  /**
   * Tangkap id pending saat frame input dibuat. Capture
   * tidak mengonsumsi: pending mengintip keadaan terkini
   * id tertangkap (cancel sesudah tangkap = false),
   * consume() di fixed step pertama menghapus id
   * tertangkap yang masih ada dan true bila ada satu pun
   * yang selamat. Panggil consume berulang (step kedua
   * dst dalam advance yang sama) selalu false.
   */
  capture(): {
    readonly pending: boolean;
    consume(): boolean;
    retire(owner: string, tag: number): void;
  } {
    const ids = [...this.#pending.keys()];
    const captured = new Set(ids);
    const pending = this.#pending;
    return {
      get pending(): boolean {
        return ids.some((id) => pending.has(id));
      },
      consume(): boolean {
        let any = false;
        for (const id of ids) {
          if (pending.delete(id)) any = true;
        }
        return any;
      },
      // Pensiunkan entri press yang disampaikan sebagai
      // level hanya bila entri itu datang sesudah capture:
      // entri yang sudah tertangkap dikonsumsi consume()
      // sebagai pulsa, bukan dibuang sebelum sempat
      // mempersenjatai buffer (Sol loop4).
      retire(owner: string, tag: number): void {
        for (const [id, entry] of pending) {
          if (!captured.has(id) && entry.owner === owner
            && entry.tag === tag) {
            pending.delete(id);
          }
        }
      },
    };
  }
}

/**
 * State polling gamepad host + pagar generasi (Dot PR85).
 * Poll berjalan async (dispatch Luau per payload); blur,
 * visibility hidden, konsol, atau disconnect di tengah poll
 * meng-invalidate generasi itu: payload sisa tidak boleh
 * di-dispatch, hasil Sink terlambat tidak boleh dicatat, dan
 * vektor gerak poll lama tidak boleh menghidupkan avatar
 * sesudah Cancel.
 *
 * Dua bentuk invalidate, mengikuti apa yang Luau Cancel:
 * - invalidate() (blur/visibility/konsol): Luau Cancel
 *   semua held, jadi tracker + Sink direset menyeluruh;
 *   poll sesudah refocus merekonsiliasi kontrol yang masih
 *   ditahan fisik sebagai Begin baru dengan Sink segar.
 * - invalidatePad(index) (disconnect satu pad): Luau hanya
 *   Cancel pad itu, jadi hanya pad itu yang direset. Pad
 *   lain yang bertahan mempertahankan state diff terkirim
 *   + Sink-nya: masih ditahan = tanpa Begin duplikat,
 *   dilepas sebelum poll berikut = End/sumbu-nol tetap
 *   terkirim tepat sekali (Dot PR85 loop2 P2; reset
 *   menyeluruh lama menghilangkan End itu dan held Luau
 *   macet). Poll in-flight yang belum selesai di-rollback
 *   ke state sebelum poll + payload yang sudah terkirim
 *   (recordResult = ack terkirim), jadi transisi pad
 *   bertahan yang terbuang pagar dihitung ulang, bukan
 *   hilang dan bukan diulang. Payload yang sudah
 *   ter-dispatch ke Luau tapi ack-nya datang sesudah
 *   pagar disconnect tetap direkonsiliasi bila padnya
 *   bertahan (Sol PR85 loop2): Begin yang sudah terdaftar
 *   di Luau tidak boleh hilang dari tracker hanya karena
 *   ack-nya basi, kalau tidak lepas sebelum poll berikut
 *   tidak menghasilkan End. Transisi pad bertahan yang
 *   sudah tersampel tapi belum terkirim dipertahankan
 *   sebagai antrean pending dan dikirim sebelum diff poll
 *   berikut: End tersampel lalu tekan lagi sebelum poll
 *   berikut tetap End + Begin baru (keputusan Sink baru),
 *   bukan menyatu jadi satu press lama. Pulsa lompat Begin
 *   ButtonA Pass yang belum terbit juga dimiliki per pad
 *   (Dot PR85 loop3 P2-2): invalidatePad membuang pulsa
 *   pemilik yang putus saja, invalidate menyeluruh
 *   (blur/konsol) membuang semuanya, dan movement hanya
 *   mengalihkan pulsa poll ini yang pemiliknya masih
 *   connected — survivors-only movement sesudah disconnect
 *   tidak melompat dari pad yang putus. Pengalihan movement
 *   bukan konsumsi (loop4): pulsa pindah ke JumpPulseLatch
 *   renderer dan baru dikonsumsi tick simulasi, jadi
 *   publish movement berikutnya (disconnect pad lain,
 *   poll netral) tidak menimpanya.
 */
export class GamepadPollState {
  readonly #tracker = new GamepadTracker();
  readonly #sink = new Map<string, boolean>();
  #generation = 0;
  #pollSeq = 0;
  #inflight: {
    generation: number;
    seq: number;
    before: ReturnType<GamepadTracker['snapshot']>;
    payloads: UserInputPayload[];
    delivered: UserInputPayload[];
  } | null = null;
  // Payload poll ter-invalidate disconnect yang mungkin
  // sudah ter-dispatch ke Luau tapi ack-nya belum datang:
  // ack basi untuk payload ini direkonsiliasi (pad
  // bertahan saja), payload antre yang tidak pernah
  // ter-dispatch tidak akan pernah ack. Kedaluwarsa di
  // beginPoll berikut (loop poll lama sudah selesai).
  #staleAcks: {
    generation: number;
    seq: number;
    payloads: UserInputPayload[];
  } | null = null;
  // Transisi pad bertahan yang sudah tersampel tapi belum
  // terkirim saat pagar disconnect: dikirim urut sebelum
  // diff poll berikut, bukan dihitung ulang dari sampel
  // segar (tekan-lepas-tekan tidak menyatu).
  #pending: UserInputPayload[] = [];
  // Pulsa lompat satu kali per pad pemilik dari Begin
  // ButtonA Pass yang sudah ter-ack (type pad -> seq poll
  // ack-nya), menunggu dialihkan movement() ke latch
  // renderer: Begin+End replay dalam satu batch poll tetap
  // membuat avatar melompat sekali walau movement() baru
  // dipanggil sesudah End (Sol PR85 loop2). Kepemilikan
  // per pad wajib (Dot PR85 loop3 P2-2): disconnect pemilik
  // membuang pulsanya saja, pulsa pad bertahan tetap
  // dialihkan tepat sekali, dan movement hanya mengalihkan
  // pulsa yang pemiliknya masih connected di snapshot itu.
  // Hanya movement poll yang sama (termasuk refresh ack
  // basi sebelum poll berikut) yang mengalihkan; pulsa
  // yang belum terbit kedaluwarsa di beginPoll berikut.
  // Sesudah terbit, latch renderer yang memilikinya sampai
  // tick mengonsumsi atau cancel pemilik/fokus (loop4).
  readonly #jumpPulses = new Map<string, {
    seq: number; pressId: number;
  }>();
  #pressSeq = 0;
  readonly #heldPressIds = new Map<string, number>();

  get generation(): number {
    return this.#generation;
  }

  /** Pagar poll in-flight + reset tracker/Sink semua pad. */
  invalidate(): number {
    this.#generation += 1;
    this.#tracker.reset();
    this.#sink.clear();
    this.#inflight = null;
    // Luau Cancel semua held: ack basi + antrean pending
    // tidak boleh menghidupkan lagi state tracker.
    this.#staleAcks = null;
    this.#pending = [];
    this.#jumpPulses.clear();
    this.#heldPressIds.clear();
    return this.#generation;
  }

  /**
   * Pagar poll in-flight + reset pad yang disconnect saja.
   * State terkirim pad lain dipertahankan (lihat doc kelas).
   */
  invalidatePad(index: number): number {
    this.#generation += 1;
    const inflight = this.#inflight;
    this.#inflight = null;
    if (inflight
      && inflight.delivered.length < inflight.payloads.length) {
      this.#tracker.restore(inflight.before);
      for (const payload of inflight.delivered) {
        if (payload.type !== `Gamepad${index + 1}`) {
          this.#tracker.applyDelivered(payload);
        }
      }
      const undelivered = inflight.payloads
        .slice(inflight.delivered.length)
        .filter((payload) =>
          payload.type !== `Gamepad${index + 1}`);
      this.#staleAcks = {
        generation: inflight.generation,
        seq: inflight.seq,
        payloads: [...undelivered],
      };
      this.#pending = undelivered;
    } else {
      // Disconnect berikutnya sebelum poll/ack basi:
      // pad yang sekarang putus ikut di-Cancel Luau, jadi
      // antrean + ack-nya tidak boleh direkonsiliasi lagi.
      this.#pending = this.#pending.filter((payload) =>
        payload.type !== `Gamepad${index + 1}`);
      if (this.#staleAcks) {
        this.#staleAcks.payloads = this.#staleAcks.payloads
          .filter((payload) =>
            payload.type !== `Gamepad${index + 1}`);
        if (this.#staleAcks.payloads.length === 0) {
          this.#staleAcks = null;
        }
      }
    }
    this.#tracker.resetPad(index);
    this.#sink.delete(`Gamepad${index + 1}:Thumbstick1`);
    this.#sink.delete(`Gamepad${index + 1}:ButtonA`);
    // Pulsa lompat belum terbit milik pad yang putus ikut
    // dibuang (Dot PR85 loop3 P2-2): movement survivors-only
    // sesudahnya tidak melompat dari pad yang sudah
    // disconnect. Pulsa pad lain bertahan; pulsa yang sudah
    // terbit ke latch renderer dibatalkan host lewat
    // renderer.cancelJumpPulses pemilik yang sama (loop4).
    this.#jumpPulses.delete(`Gamepad${index + 1}`);
    this.#heldPressIds.delete(`Gamepad${index + 1}`);
    return this.#generation;
  }

  isCurrent(generation: number): boolean {
    return generation === this.#generation;
  }

  beginPoll(pads: Array<GamepadSnapshot | null>): {
    generation: number; payloads: UserInputPayload[];
  } {
    // Poll sebelumnya yang belum tuntas terkirim (tanpa
    // invalidate) di-rollback ke state terkirim dulu;
    // transisi tersampel yang belum terkirim dipertahankan
    // sebagai pending, bukan hilang/menyatu dengan sampel
    // segar.
    this.#staleAcks = null;
    // Pulsa yang belum terbit hanya hidup dalam poll
    // ack-nya (termasuk refresh ack basi sebelum poll
    // ini): yang belum dialihkan movement kedaluwarsa,
    // bukan melompat terlambat di poll berikutnya. Pulsa
    // yang sudah terbit hidup di latch renderer dan tidak
    // disentuh beginPoll (loop4).
    this.#jumpPulses.clear();
    const previous = this.#inflight;
    if (previous
      && previous.delivered.length < previous.payloads.length) {
      this.#tracker.restore(previous.before);
      for (const payload of previous.delivered) {
        this.#tracker.applyDelivered(payload);
      }
      this.#pending = previous.payloads
        .slice(previous.delivered.length);
    }
    const pending = this.#pending;
    this.#pending = [];
    const before = this.#tracker.snapshot();
    // Baseline diff segar = state sesudah pending, jadi
    // payload = pending urut + transisi berikutnya.
    for (const payload of pending) {
      this.#tracker.applyDelivered(payload);
    }
    const payloads = [...pending, ...this.#tracker.poll(pads)];
    this.#pollSeq += 1;
    this.#inflight = {
      generation: this.#generation, seq: this.#pollSeq,
      before, payloads, delivered: [],
    };
    return { generation: this.#generation, payloads };
  }

  /**
   * Catat hasil CAS satu payload terkirim (ack). Return
   * false bila poll sudah ter-invalidate (loop dispatch +
   * gerak generasi lama wajib berhenti). Khusus pagar
   * disconnect pad lain, ack basi payload yang sudah
   * ter-dispatch ke Luau tetap direkonsiliasi ke tracker
   * + Sink pad bertahan sebelum return false: Luau sudah
   * mendaftarkan transisi itu, jadi lepas sebelum poll
   * berikut wajib menghasilkan End, dan masih ditahan
   * tidak Begin duplikat. Ack basi sesudah invalidate
   * menyeluruh (blur/konsol) dibuang: Luau sudah Cancel
   * semua held.
   */
  recordResult(
    generation: number, payload: UserInputPayload, sunk: boolean,
  ): boolean {
    const recordSink = (seq: number) => {
      if (payload.key === 'ButtonA'
        && payload.phase === 'InputBegan') {
        // Identitas press dari ack Begin ini, dibawa
        // pulsa + level ditahan terbitan berikutnya.
        this.#pressSeq += 1;
        if (!sunk) {
          this.#heldPressIds.set(payload.type, this.#pressSeq);
          this.#jumpPulses.set(payload.type, {
            seq, pressId: this.#pressSeq,
          });
        } else {
          this.#heldPressIds.delete(payload.type);
        }
      }
      if (payload.key === 'ButtonA'
        && (payload.phase === 'InputEnded'
          || payload.phase === 'InputCancelled')) {
        this.#heldPressIds.delete(payload.type);
      }
      if (payload.key === 'Thumbstick1'
        || payload.key === 'ButtonA') {
        const terminal = payload.phase === 'InputEnded'
          || payload.phase === 'InputCancelled';
        // Per (pad, kontrol): End pad lain tidak mereset
        // Sink pad yang masih ditahan.
        this.#sink.set(`${payload.type}:${payload.key}`,
          terminal ? false : sunk);
      }
    };
    if (!this.isCurrent(generation)) {
      const stale = this.#staleAcks;
      if (stale?.generation === generation) {
        const index = stale.payloads.indexOf(payload);
        if (index >= 0) {
          stale.payloads.splice(index, 1);
          const pendingIndex = this.#pending.indexOf(payload);
          if (pendingIndex >= 0) {
            this.#pending.splice(pendingIndex, 1);
          }
          this.#tracker.applyDelivered(payload);
          recordSink(stale.seq);
        }
      }
      return false;
    }
    if (this.#inflight?.generation === generation) {
      this.#inflight.delivered.push(payload);
    }
    recordSink(this.#inflight?.seq ?? this.#pollSeq);
    return true;
  }

  /**
   * Terbitan gerak avatar sesudah filter Sink per pad;
   * null bila poll ter-invalidate (host tidak boleh
   * menerapkannya). Dihitung dari state yang sudah
   * terkirim ke Luau, bukan fisik mentah: Begin/Change
   * yang masih antre di poll in-flight belum punya
   * keputusan Sink, jadi tidak boleh menggerakkan avatar;
   * End yang masih antre berarti Luau masih menganggap
   * kontrol ditahan sampai terkirim. jump = level ditahan
   * saja; pulsa diskret dialihkan terpisah di jumpPulses
   * ke latch renderer (loop4), bukan dikonsumsi di sini.
   */
  movement(
    generation: number, pads: Array<GamepadSnapshot | null>,
  ): GamepadMovement | null {
    if (!this.isCurrent(generation)) return null;
    let effective = this.#tracker.snapshot();
    const inflight = this.#inflight;
    if (inflight
      && inflight.delivered.length < inflight.payloads.length) {
      const deliveredTracker = new GamepadTracker();
      deliveredTracker.restore(inflight.before);
      for (const payload of inflight.delivered) {
        deliveredTracker.applyDelivered(payload);
      }
      effective = deliveredTracker.snapshot();
    }
    // Agregasi per pad: Sink pad1 tidak memblokir Pass pad2.
    let forward = 0;
    let right = 0;
    let jump = false;
    const jumpHeldOwners: JumpPress[] = [];
    for (const pad of pads) {
      if (!pad?.connected) continue;
      const state = effective.get(pad.index);
      if (!state) continue;
      const type = `Gamepad${pad.index + 1}`;
      const rawForward = state.axes[1];
      const move = {
        forward: rawForward === 0 ? 0 : -rawForward,
        right: state.axes[0],
        jump: state.buttons[0] === true,
      };
      if (!this.#sink.get(`${type}:Thumbstick1`)
        && move.forward ** 2 + move.right ** 2
          > forward ** 2 + right ** 2) {
        forward = move.forward;
        right = move.right;
      }
      if (move.jump && !this.#sink.get(`${type}:ButtonA`)) {
        jump = true;
        jumpHeldOwners.push({
          owner: type,
          pressId: this.#heldPressIds.get(type) ?? 0,
        });
      }
    }
    // Pulsa Begin Pass dialihkan movement pertama sesudah
    // ack, walau End sudah terkirim dalam batch yang sama
    // (replay pending), ke latch renderer lewat
    // jumpPulses — movement bukan konsumsi tick (loop4).
    // Hanya pulsa poll ini yang pemiliknya masih connected
    // di snapshot movement yang dialihkan (Dot PR85 loop3
    // P2-2); semua pulsa host dibersihkan movement ini
    // supaya pengalihan tepat sekali dan pulsa pemilik
    // absen tidak hidup lagi sesudahnya. Publish movement
    // berikutnya jumpPulses kosong dan tidak menghapus
    // latch renderer yang belum dikonsumsi tick.
    const jumpPulses: JumpPress[] = [];
    if (this.#jumpPulses.size > 0) {
      const connected = new Set(
        pads.filter((pad) => pad?.connected)
          .map((pad) => `Gamepad${pad!.index + 1}`));
      for (const [type, pulse] of this.#jumpPulses) {
        if (pulse.seq === this.#pollSeq && connected.has(type)) {
          jumpPulses.push({
            owner: type, pressId: pulse.pressId,
          });
        }
      }
      this.#jumpPulses.clear();
    }
    return { forward, right, jump, jumpPulses, jumpHeldOwners };
  }
}

/**
 * Handler disconnect gamepad produksi (Dot PR85 loop4):
 * pagar poll + batalkan latch pemilik yang putus +
 * publish gerak survivors. Diekstrak dari main supaya
 * regresi menjalankan jalur produksi yang sama, bukan
 * rekonstruksi urutan handler di tes (Sol loop4).
 * Survivors = snapshot pad selain yang putus (null).
 */
export function handleGamepadDisconnect(
  poll: GamepadPollState,
  renderer: {
    cancelJumpPulses(owner: string): void;
    setGamepadInput(move: GamepadMovement): void;
  },
  index: number,
  survivors: Array<GamepadSnapshot | null>,
): void {
  const generation = poll.invalidatePad(index);
  renderer.cancelJumpPulses(`Gamepad${index + 1}`);
  const move = poll.movement(generation, survivors);
  renderer.setGamepadInput(move ?? {
    forward: 0, right: 0, jump: false, jumpPulses: [],
    jumpHeldOwners: [],
  });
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
  modalEnabled?: boolean;
}, rightMouseDown = false): {
  cursor: string;
  pointerLock: boolean;
  iconRejected: boolean;
} {
  const forceHide = snapshot.overrideMouseIconBehavior === 'ForceHide';
  const forceShow = snapshot.overrideMouseIconBehavior === 'ForceShow';
  const hidden = forceHide
    || (!forceShow && !snapshot.mouseIconEnabled);
  // slice66 GuiButton.Modal terlihat: mouse tidak
  // dikunci kecuali tombol kanan ditahan (semantik
  // Roblox); state RMB host yang sama dinilai pada
  // gesture permintaan lock dan rekonsiliasi snapshot
  // (Dot PR139 R1 P2), lepas/blur melepas lock.
  const lock = (snapshot.mouseBehavior === 'LockCenter'
    || snapshot.mouseBehavior === 'LockCurrentPosition')
    && !(snapshot.modalEnabled && !rightMouseDown);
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
