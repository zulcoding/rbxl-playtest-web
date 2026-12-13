# PRD — rbxl-playtest-web

Status: draft untuk PR #1 (`docs/prd-and-plan`), menunggu approval Rizky.
Tanggal: 2026-12-13. Keputusan target: Rizky, 2026-12-13 15:59 WIB.

Semua angka hari di dokumen ini adalah **estimasi** (hari kerja fokus,
1 developer + AI agent), bukan komitmen. Klaim yang belum diuji kita
ditandai **[BV]** (belum terverifikasi).

## 1. Masalah

Game Roblox kita dibangun file-first (Rojo + Lune) oleh agent secara
paralel, tapi loop explore/test-nya lambat: cek layout, quest, NPC, dan
HUD harus lewat rustudio web atau Studio PC. Kita butuh player web yang
bisa dibuka cepat untuk jalan keliling map dan menjalankan logika game
asli, supaya agent bisa iterasi tanpa antre gate PC untuk setiap cek
kecil. Gate PC tetap ada sebagai verifikasi akhir, bukan untuk iterasi.

## 2. Tujuan

- Player web single-player yang memuat game kita dari bundle hasil
  ekspor Lune, me-render proxy visual sederhana yang akurat layout-nya,
  dan **menjalankan Luau asli** (quest/NPC/UI dieksekusi, bukan mock).
- Loop iterasi internal Rizky + agent: edit → build bundle → lihat →
  main, target < 15 detik untuk siklus edit-build-lihat (T12/T13).
- Diagnostik yang jujur: API yang belum didukung tercatat sebagai
  Missing API Telemetry, bukan hilang diam-diam.

## 3. Non-tujuan (cut list anti-emulator)

Di luar scope v1; masuk hanya lewat ADR baru + approval Rizky:

- Paritas visual Roblox / demo pihak luar (keputusan Rizky: internal
  saja, proxy sederhana oke asal layout + logika quest akurat).
- Multiplayer, replikasi, server authority.
- Smooth Terrain voxel asli, material PBR, lighting/particle fidelity.
- Rigidbody/constraints, navmesh/pathfinding penuh.
- Fetch aset cloud (`rbxassetid`) dari browser, cookie Roblox, publish.
- Editor/gizmo di player (player read-only; edit tetap file-first).
- Parse `.rbxl` biner di browser.
- Mode Three.js di dalam fork rustudio (GPL, dual renderer).

## 4. Pengguna

- **Rizky**: cek cepat hasil build agent sebelum gate PC.
- **Agent** (Muse/Pi/dll): playtest headless/terprogram, baca telemetry
  API yang hilang, screenshot untuk verifikasi visual proxy.

Bukan pengguna: pemain publik, pihak luar.

## 5. Scope terkunci

- Single-player, tanpa multiplayer.
- Fisika sederhana tabrakan kotak (AABB custom; lihat ADR-0001 untuk
  alasan Rapier ditolak di v1 dan syarat meninjau ulang).
- Luau wajib benar-benar jalan: script quest/NPC/UI tanpa modifikasi
  web-only; script yang sama harus lolos di Studio PC (parity gate).
- Konstanta gerak disamakan Roblox: Gravity 196.2, WalkSpeed 16,
  JumpHeight 7.2 — supaya rasa lompat/jalan tidak memberi false
  confidence.
- Aset lewat manifest lokal + placeholder; terrain lewat proxy.

## 6. Arsitektur

Decoupled hybrid (ADR-0001):

```
Rojo build ──> .rbxl ──> Lune exporter (CLI) ──> playtest-bundle.json
                                                      + aset lokal
                                                            │
Browser: Three.js renderer (proxy) + AABB character + DOM HUD overlay
         + Luau WASM (ILuauEngine) + scheduler murni Luau + shim Tier 1
rustudio (stock, tak dimodifikasi): editor/verifier/inspector cadangan
Studio PC: parity gate akhir
```

- **Player**: Three.js + TypeScript + Vite, lisensi MIT, repo terpisah.
  Three.js di-pin **`three@0.187.0`** (r187) persis, dimuat via
  import map / ES module (bukan script tag lama / global `THREE`
  ala r128), `WebGLRenderer` sebagai default (WebGPU hanya bila
  kebutuhan nyata dicatat di ADR). Sebelum menulis/mengubah kode
  Three.js, agent wajib merujuk instruksi resmi
  https://threejs.org/docs/llms.txt — API berubah cepat antar-rilis
  dan ingatan model rawan version drift. Aturan lengkap: `AGENTS.md`.
- **Exporter**: script Lune membaca `.rbxl` hasil Rojo, mengekspor
  hierarki Instance, geometri, referensi aset lokal, dan source Luau
  ke `playtest-bundle.json` (skema: `schemas/playtest-bundle.v1.schema.json`).
  Rekomendasi: exporter tinggal **di repo ini sebagai CLI** yang
  menerima path `.rbxl` eksternal, supaya skema bundle dan exporter
  berevolusi dalam PR yang sama; game repo tidak perlu berubah.
  (Keputusan akhir di pertanyaan terbuka §11.)
- **Luau**: WASM asli di balik abstraksi `ILuauEngine` kita sendiri;
  scheduler `task`/signal **murni Luau**, JS hanya ekspor event mentah
  (menghindari yield coroutine lintas WASM–JS). Wasmoon/Fengari ditolak
  (Lua 5.4, sintaks Luau gagal parse). Paket Luau (`luau-web` vs
  `@luau-rs/luau` vs build Emscripten sendiri dari `luau-lang/luau`)
  dipilih di T01 **setelah cek lisensi** — lisensi binding saat ini
  **[BV]**.
- **Shim**: permukaan API diatur `docs/API-CONTRACT.md` (Tier 1
  didukung + dites, Tier 2 stub + log, Tier 3 fail-loud telemetry).
  Satu VM, konteks server/client terpisah dalam satu proses,
  RemoteEvent loopback sebagai satu-satunya jembatan.
- **UI**: ScreenGui → DOM overlay. BillboardGui/SurfaceGui → proyeksi
  label HTML sederhana (bukan paritas piksel).
- **Terrain**: proxy dari sidecar/sumber generasi (heightfield/material
  grid sederhana), bukan decode SmoothGrid voxel.

## 7. Format bundle v1 (ringkasan)

`playtest-bundle.json`, `schemaVersion: 1`:

- `meta`: nama game, waktu ekspor, versi exporter, sumber `.rbxl`.
- `instances[]`: `id` stabil, `className`, `name`, `parentId`,
  `properties` (hanya non-default; tipe ter-encode eksplisit:
  Vector3/CFrame/Color3/UDim2/Enum/Ref), `attributes`, `tags`.
- `scripts[]`: `instanceId`, `runContext` (server/client/module),
  `source` Luau apa adanya.
- `assets[]`: manifest `assetId` → file lokal atau `placeholder: true`.
  Aturan keras skema: `placeholder: false` wajib `localPath` non-kosong;
  `placeholder: true` wajib **tanpa** `localPath`.
- `terrainProxy`: opsional; grid material/height sederhana + bounds,
  atau `null` bila game tanpa terrain.

Encoding tipe (`$type` + `value`, bentuk `value` divalidasi per tipe
oleh skema — bentuk lain ditolak):

| `$type` | Bentuk `value` |
|---|---|
| `Vector3` / `Color3` | array 3 angka |
| `Vector2` | array 2 angka |
| `CFrame` | objek `{position: Vector3, rotation: array 9 angka}` saja |
| `UDim` | array 2 angka `[scale, offset]` |
| `UDim2` | array 4 angka `[xScale, xOffset, yScale, yOffset]` |
| `Enum` | objek `{enum: string, name: string}` (keduanya non-kosong) |
| `BrickColor` | integer (nomor BrickColor) |
| `Ref` | string id instance non-kosong, atau `null` |
| `NumberRange` | objek `{min: angka, max: angka}` |
| `Rect` | objek `{min: Vector2, max: Vector2}` |

Fixture skema di `schemas/fixtures/` (valid + negatif) divalidasi CI
setiap PR; fixture negatif yang lolos = CI gagal. Di luar skema JSON,
exporter T03 juga wajib validasi semantik: id duplikat, siklus/self/
dangling `parentId`, target `Ref` hilang, dan `scripts[].instanceId`
tanpa target harus ditolak dengan error jelas.

Detail normatif ada di `schemas/playtest-bundle.v1.schema.json`.
Perubahan skema yang breaking menaikkan `schemaVersion` dan butuh ADR.

## 8. Tahap + acceptance

Detail task T01–T13, gate per task, dan pemetaan PR ada di
`docs/TASKS.md`. Ringkas per tahap:

| Tahap | Isi | Acceptance (gate tahap) |
|---|---|---|
| 0 | T01 wrapper Luau WASM, T02 scheduler murni Luau | **Go/no-go**: sintaks Luau typed jalan; seluruh permukaan Tier 1 T02 terbukti tes sebelum T03 — `task.wait/spawn/defer/delay`, Signal `Connect/Once/Fire/Wait/Disconnect` (Once fire dua kali = sekali jalan, Disconnect sebelum Fire = tidak pernah dipanggil), `WaitForChild` resume tepat sekali, satu callback error tidak menghentikan callback lain. Gagal = berhenti/putar arah sebelum bangun renderer. |
| 1 | T03 exporter Lune + skema, T04 renderer proxy | Bundle lolos skema + validasi semantik exporter (id duplikat, siklus/dangling parent, Ref/script target hilang ditolak); part + 1 mesh lokal + 5 material + terrain proxy dasar ter-render; instance tak didukung tercatat warning. |
| 2 | T05+T06 karakter + AABB | Spawn, jalan WASD, lompat, `CanCollide` tidak tembus, kamera tidak masuk dinding. |
| 3 | T07 DataModel/Instance/require, T08 math/world bridge + RemoteEvent, T09 HUD DOM, T10 Prompt + Humanoid MoveTo | Luau asli mengubah skor + HUD lewat prompt/sentuh; quest kecil jalan end-to-end tanpa modifikasi script. |
| 4 | T11 GreenVillage E2E | Skenario penuh start–finish di GreenVillage (setelah audit API pra-T11, §10); missing API yang mempengaruhi hasil quest menggagalkan gate, hanya gap kosmetik yang boleh ditunda tercatat. |
| 5 | T12+T13 diagnostik + hot-reload + parity | Edit-build-lihat < 15 detik; skenario yang sama lolos Studio PC tanpa modifikasi manual. |

Total estimasi: player berguna game kecil ±12–20 hari; sampai tahap 5
±20–30 hari. (Riset kita: 17–28 hari sampai GreenVillage; Gemini:
20–30 hari total. Mirip; selisihnya di tahap diagnostik/parity.)

## 9. Metrik keberhasilan

- Siklus edit-build-lihat < 15 detik (T12/T13).
- Nol modifikasi web-only di Luau game untuk lolos playtest.
- Missing API Telemetry: setiap API tak didukung yang disentuh script
  tercatat dengan nama + konteks; nol kegagalan diam-diam.
- Skenario gate tiap tahap lolos dengan bukti (tes/screenshot/video),
  dan skenario T11/T13 lolos juga di Studio PC.

## 10. Risiko + mitigasi

1. **Jadi maintainer emulator** menyedot waktu dari bikin game.
   Mitigasi: API contract tertulis, cut list, gate per tahap, fidelity
   cukup untuk test — bukan paritas Studio.
2. **Coroutine yield lintas WASM–JS** (`task.wait`/`WaitForChild`/
   `Signal:Wait`) adalah risiko teknis terbesar. Mitigasi: scheduler
   murni Luau, JS ekspor event mentah; dibuktikan di gate Tahap 0
   sebelum investasi renderer.
3. **State-split server/client** satu proses menyembunyikan bug
   portabilitas. Mitigasi: konteks terpisah, RemoteEvent satu-satunya
   jembatan, parity gate Studio PC, nol hack web di Luau game.
4. **GreenVillage lebih berat dari asumsi Tier 1.** Audit sumber patch
   Desa Hijau/GreenVillage menunjukkan pemakaian Terrain, SurfaceGui,
   BillboardGui, ProximityPrompt, RemoteEvent, dan sebagian
   Raycast/Pathfinding/DataStore. Jadi GreenVillage kemungkinan butuh
   terrain proxy + proyeksi label HTML Billboard/SurfaceGui, dan
   **daftar Tier 1 belum final**: wajib audit API script GreenVillage
   yang sebenarnya sebelum T11, lalu sesuaikan tier lewat PR docs.
5. **Aset hilang / terrain tak terbaca.** Mitigasi: manifest lokal +
   placeholder berwarna + laporan kompatibilitas; terrain proxy dari
   sumber generasi, bukan menambang SmoothGrid.
6. **False confidence fisika.** Mitigasi: konstanta Roblox disamakan;
   AABB diakui proxy — tangga/slope/collider berotasi adalah titik
   lemah yang memicu tinjauan Rapier via ADR bila menyakitkan.
7. **Lisensi paket Luau belum terverifikasi [BV].** Mitigasi: cek
   lisensi adalah gate T01 sebelum adopsi; `ILuauEngine` membungkus
   pilihan supaya bisa diganti.

## 11. Pertanyaan terbuka

1. Exporter tinggal di repo ini sebagai CLI penerima path `.rbxl`
   eksternal (rekomendasi §6), atau di repo game/pipeline? — putuskan
   sebelum T03.
2. Paket Luau mana yang lolos cek lisensi + gate T01/T02?
3. Seberapa jauh audit API GreenVillage menggeser Tier 1 sebelum T11?
4. Bundle hasil ekspor disimpan di mana untuk loop agent (folder lokal
   per game vs artefak CI)? Bundle tidak di-commit ke repo ini
   (lihat `.gitignore`).

## 12. Referensi

- Riset + rencana spike: `~/workspace/roblox/threejs-player-riset-spike-2026-12-13.md`
  (workspace lokal Rizky, bukan bagian repo ini).
- ADR-0001: keputusan arsitektur + alternatif yang ditolak.
- `docs/TASKS.md`, `docs/API-CONTRACT.md`,
  `schemas/playtest-bundle.v1.schema.json`.
