# HUD + prompt proof judge

Judge generik tiga kanal (prompt identity, atribut Player, HUD
counter) — lihat ADR-0036. Runner browser mengumpulkan snapshot
`window.__ROPLAY_GAMEPLAY__.getState()` dalam satu sesi kontinu:
baseline stabil → jalan real-input ke prompt → pre-input (pilih
prompt dari `prompts.visibleDetails`, simpan id-nya) → tekan key
konfigurasi (hormati holdDuration) → polling konvergen sampai
atribut+HUD berubah → stability window (≥30 step sesudah after,
satu `runtimeId` untuk semua snapshot). Screenshot before/after
= bukti pendukung untuk inspeksi visual.

```js
import { judgeHudPromptProof } from './judge.mjs';
const errors = judgeHudPromptProof(scenario, {
  baseline, preInput, after, stability, selectedPromptId,
});
// errors === [] berarti PASS
```

Scenario contoh (Ragunan passport, nilai prompt wajib diverifikasi
dari bundle eksperimen ter-pin sebelum dipakai):

```js
{
  expectedBundleId: '<sha256 bundle eksperimen>',
  screenGuiName: 'RagunanPassportHud',
  counterPattern: '^Cap Kandang (\\d+)\\s*/\\s*(\\d+)$',
  denominator: 18,
  prompt: { actionText: 'Cap Paspor', objectText: '<terverifikasi>',
    keyboardKeyCode: 'E', maxActivationDistance: 12, holdDuration: 0 },
  attribute: 'RagunanStamps', attributeBefore: 0, attributeAfter: 1,
  unchangedAttribute: 'RagunanPhotos', unchangedValue: 0,
}
```
