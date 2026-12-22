/**
 * Judge murni checkpoint gameplay (slice92): verdict prompt
 * eksplisit supaya visibleIds [] tidak ambigu.
 * - 'triggered': prompt terlihat ditekan, dispatch naik.
 * - 'none-visible': tidak ada prompt terlihat; sensus wajib
 *   ada sebagai bukti (total/enabled/nearest), bukan klaim
 *   interaksi berhasil.
 * - 'failed': prompt terlihat tapi dispatch tidak naik,
 *   atau sensus hilang (build lama / telemetry rusak).
 */
export function promptVerdict({ census, visibleCount, dispatchesBefore, dispatchesAfter }) {
  if (!census || typeof census.total !== 'number'
    || typeof census.enabled !== 'number') return 'failed';
  if (visibleCount > 0) {
    return dispatchesAfter > dispatchesBefore ? 'triggered' : 'failed';
  }
  return 'none-visible';
}

/** Enum.KeyCode name -> CDP key event fields (subset umum,
 *  selaras keyCodeToCode di PromptOverlay). */
export function keyEventFor(keyCodeName) {
  if (/^[A-Z]$/.test(keyCodeName)) {
    return { code: `Key${keyCodeName}`, key: keyCodeName.toLowerCase(), vk: keyCodeName.charCodeAt(0) };
  }
  if (/^[0-9]$/.test(keyCodeName)) {
    return { code: `Digit${keyCodeName}`, key: keyCodeName, vk: 48 + Number(keyCodeName) };
  }
  const map = {
    Space: { code: 'Space', key: ' ', vk: 32 },
    Return: { code: 'Enter', key: 'Enter', vk: 13 },
    Escape: { code: 'Escape', key: 'Escape', vk: 27 },
    LeftShift: { code: 'ShiftLeft', key: 'Shift', vk: 16 },
    RightShift: { code: 'ShiftRight', key: 'Shift', vk: 16 },
    Tab: { code: 'Tab', key: 'Tab', vk: 9 },
  };
  if (map[keyCodeName]) return map[keyCodeName];
  const words = { One: '1', Two: '2', Three: '3', Four: '4', Five: '5', Six: '6', Seven: '7', Eight: '8', Nine: '9', Zero: '0' };
  if (words[keyCodeName]) return keyEventFor(words[keyCodeName]);
  if (/^F([1-9]|1[0-2])$/.test(keyCodeName)) {
    return { code: keyCodeName, key: keyCodeName, vk: 111 + Number(keyCodeName.slice(1)) };
  }
  return { code: 'KeyE', key: 'e', vk: 69 };
}
