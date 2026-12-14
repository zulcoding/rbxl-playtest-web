/**
 * Routing keyboard konsol diagnostik (fix loop1 Dot PR#36 P2-02).
 * Satu keputusan murni untuk semua handler keydown di main +
 * konsol: F2 toggle dari mana pun (termasuk input konsol yang
 * sedang fokus), Escape menutup konsol yang terbuka, ketikan di
 * konsol/form tidak pernah jadi input game (avatar/prompt/
 * UserInputService), sisanya input game seperti biasa.
 * Transisi buka/tutup konsol melepas tombol game yang sedang
 * ditahan supaya avatar tidak terus jalan/lompat dan keyup yang
 * tertelan fokus input tidak meninggalkan tombol macet.
 */

export interface ConsoleKeyRoute {
  route: 'toggle-console' | 'close-console' | 'console' | 'game';
  /** Lepas semua tombol game aktif (renderer + prompt + UserInput). */
  releaseActiveKeys: boolean;
}

export function routeConsoleKey(input: {
  code: string;
  consoleOpen: boolean;
  formTarget: boolean;
  repeat?: boolean;
}): ConsoleKeyRoute {
  // F2 ditahan: repeat ditelan, tidak toggle berosilasi.
  if (input.code === 'F2' && input.repeat) {
    return { route: 'console', releaseActiveKeys: false };
  }
  if (input.code === 'F2') {
    return { route: 'toggle-console', releaseActiveKeys: true };
  }
  if (input.code === 'Escape' && input.consoleOpen) {
    return { route: 'close-console', releaseActiveKeys: true };
  }
  if (input.consoleOpen || input.formTarget) {
    return { route: 'console', releaseActiveKeys: false };
  }
  return { route: 'game', releaseActiveKeys: false };
}

/** Target form: ketikan di sini bukan input game. */
export function isFormTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable);
}
