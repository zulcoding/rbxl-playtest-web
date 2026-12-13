/**
 * debugToggle (V7, ADR-0020) — panel debug overlay bisa
 * disembunyikan supaya screenshot agent bersih (gate debug
 * on/off issue #19) tanpa kehilangan panel saat diagnosis.
 * Default ON (perilaku lama), `?debug=0` mulai OFF, F3 atau
 * tombol header toggle. Murni parsing, tanpa DOM.
 */

export function parseDebugParam(search: string): boolean {
  const value = new URLSearchParams(search).get('debug');
  if (value === null) return true;
  return !['0', 'false', 'off', 'no'].includes(value.toLowerCase());
}

/** Tombol keyboard yang men-toggle panel debug. */
export function isDebugToggleKey(code: string): boolean {
  return code === 'F3' || code === 'Backquote';
}
