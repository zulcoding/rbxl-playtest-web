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
export function promptVerdict({
  census, visibleCount, afterVisibleCount, targetId,
  lastDispatchedPromptId, dispatchesBefore, dispatchesAfter,
  sawVisible = false,
}) {
  // Sensus wajib konsisten (slice96): NaN/negatif/
  // enabled>total adalah telemetry rusak, bukan bukti
  // none-visible. typeof NaN === 'number' saja tidak cukup.
  // Slice98: semua kanal hitungan wajib integer >= 0 —
  // dispatches string terkoersi ('1' > 0) tidak boleh
  // jadi triggered, visibleCount NaN tidak boleh jatuh
  // ke none-visible, sensus pecahan bukan hitungan.
  const count = (v) => Number.isInteger(v) && v >= 0;
  if (!census || !count(census.total) || !count(census.enabled)
    || census.enabled > census.total
    || !count(visibleCount) || !count(afterVisibleCount)
    || !count(dispatchesBefore) || !count(dispatchesAfter)) {
    return 'failed';
  }
  // Slice102: konsistensi antar-kanal. afterVisibleCount
  // dan census berasal dari snapshot sesudah yang sama:
  // prompt terlihat adalah subset prompt enabled, jadi
  // afterVisible > enabled = telemetry rusak walau jalur
  // triggered tampak sah. Counter dispatch monoton —
  // after < before berarti counter reset/rusak, bukan
  // bukti none-visible. sawVisible wajib boolean persis
  // (string 'false' truthy tidak boleh diam-diam
  // mengubah verdict). visibleCount TIDAK dibatasi
  // census: ia dari snapshot sebelum, prompt bisa
  // hilang/destroy di antara snapshot.
  if (afterVisibleCount > census.enabled
    || dispatchesAfter < dispatchesBefore
    || typeof sawVisible !== 'boolean') {
    return 'failed';
  }
  if (visibleCount > 0) {
    // Identitas terikat: counter naik saja tidak cukup,
    // dispatch terakhir harus prompt target yang ditekan.
    return dispatchesAfter > dispatchesBefore
      && typeof targetId === 'string' && targetId !== ''
      && lastDispatchedPromptId === targetId
      ? 'triggered' : 'failed';
  }
  // Snapshot konsisten + riwayat: prompt yang pernah
  // terlihat di snapshot mana pun (ready/landed/retry)
  // tidak boleh berakhir none-visible (Astra R2 P2).
  if (afterVisibleCount > 0 || sawVisible) return 'failed';
  return 'none-visible';
}

/** Lama tahan tombol checkpoint: HoldDuration aktual +
 *  margin, tanpa pemotongan diam-diam (slice92-fix). */
export function holdMsFor(holdDuration) {
  const seconds = Number.isFinite(holdDuration) && holdDuration > 0
    ? holdDuration : 0;
  return Math.max(300, seconds * 1000 + 600);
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
    LeftControl: { code: 'ControlLeft', key: 'Control', vk: 17 },
    RightControl: { code: 'ControlRight', key: 'Control', vk: 17 },
    LeftAlt: { code: 'AltLeft', key: 'Alt', vk: 18 },
    RightAlt: { code: 'AltRight', key: 'Alt', vk: 18 },
    Tab: { code: 'Tab', key: 'Tab', vk: 9 },
    Backspace: { code: 'Backspace', key: 'Backspace', vk: 8 },
  };
  if (map[keyCodeName]) return map[keyCodeName];
  const words = { One: '1', Two: '2', Three: '3', Four: '4', Five: '5', Six: '6', Seven: '7', Eight: '8', Nine: '9', Zero: '0' };
  if (words[keyCodeName]) return keyEventFor(words[keyCodeName]);
  if (/^F([1-9]|1[0-2])$/.test(keyCodeName)) {
    return { code: keyCodeName, key: keyCodeName, vk: 111 + Number(keyCodeName.slice(1)) };
  }
  return { code: 'KeyE', key: 'e', vk: 69 };
}
