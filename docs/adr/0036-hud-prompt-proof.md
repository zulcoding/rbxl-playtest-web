# ADR-0036: HUD + Prompt Proof Telemetry dan Judge Generik

**Status:** Diimplementasikan; desain Astra 84/100 HOLD, minimum
additions Astra diproyeksikan 94/100. Eksekusi browser Ragunan
(bundle eksperimen ter-pin) belum dijalankan di PR ini — klaim
gameplay Ragunan tetap UNVERIFIED sampai runner membuktikannya.

## Konteks

`__ROPLAY_GAMEPLAY__.getState()` hanya mengekspos id prompt
terlihat + counter trigger/dispatch, tanpa identitas/konfigurasi
prompt, tanpa state HUD, dan tanpa outcome gameplay. Screenshot
Ragunan yang ada memakai bundle main (tanpa passport HUD),
promptEls=0 — bukan bukti positif. Astra: teks HUD berubah saja
tidak cukup; tiga kanal independen harus sepakat.

## Keputusan

1. **Prompt**: `PromptEntry.instancePath` (GetFullName) dari
   snapshot Luau; `PromptOverlay.visibleDetails` =
   id/path/action/object/key/distance/maxDistance/hold, urutan
   sama dengan `visibleIds` (kompatibilitas dipertahankan).
2. **HUD**: `DomHud.visibleScreenTexts({screenGuiName?, limit?})`
   — teks ScreenGui terlihat logis (Enabled + ancestor Visible),
   identitas screenGuiId/screenGuiName/instancePath membedakan
   label duplikat, rect ter-render bila layout nyata ada, dan
   cap selalu melaporkan `total` + `truncated`.
3. **Outcome**: `playerAttributes()` per konteks — snapshot
   read-only atribut primitif Player (string/number finite/
   boolean). Gameplay state mengekspos `player.attributes`
   (server, otoritatif in-process) + `clientAttributes` (cermin
   yang dilihat HUD), dilabeli `attributeSource`. Cache di-refresh
   bersama snapshot HUD/prompt (≤4x/detik).
4. **Judge generik** `tools/hud-prompt-proof/judge.mjs`:
   `judgeHudPromptProof(scenario, evidence)` murni tanpa I/O.
   Gate: bundleId runtime = ter-pin di semua snapshot,
   scriptErrors=0, playableReady, kontinuitas step/respawn/
   counter, baseline stabil tanpa award sebelum input, prompt
   terpilih unik dari pre-input (konfigurasi + jarak), tepat
   +1 trigger/+1 dispatch dengan id sama, atribut berubah tepat
   ke nilai akhir dan stabil, counter HUD ScreenGui yang dimaksud
   (elemen id sama, numerator/denominator ter-parse, whitespace
   dinormalisasi) sinkron, tidak truncated/ambigu. Screenshot
   tetap bukti pendukung, bukan gate.
5. **Sesi runtime (Dot PR59 loop1, 87/100)**: bundleId sama
   bukan bukti satu launch. `getState()` mengekspos `runtimeId`
   per page load; judge mewajibkan runtimeId sama di keempat
   snapshot, sampel strictly newer baseline<preInput<after<
   stability, jendela stabilitas minimum 30 step (0,5 dtk
   @60Hz, dapat dinaikkan scenario), `attributeSource` persis
   `server+client-mirror`, flag truncated afirmatif `false`,
   identitas HUD lengkap (id+screenGuiId+instancePath) sama di
   keempat observasi, dan bentuk scenario/snapshot invalid
   fail-closed sebelum scoring.

Ekspektasi spesifik game (nama ScreenGui, pola counter, atribut)
hidup di scenario runner, bukan di RoPlay.

## Batasan jujur

- Atribut server adalah otoritas in-process single-player, bukan
  bukti server Roblox terpisah.
- Visibilitas logis ≠ piksel tidak terhalang; rect membantu,
  screenshot before/after tetap wajib diinspeksi manusia/agent.
- Cache atribut ≤250ms basi; judge memakai polling konvergen
  runner, bukan keserentakan satu frame.
- Chunk bootstrap dekat batas 200 local: dispatch atribut
  di-inline, tanpa local chunk baru.
