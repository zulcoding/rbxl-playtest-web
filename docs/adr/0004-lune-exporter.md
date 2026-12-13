# ADR-0004: Exporter Lune di repo ini, allowlist property, bundle deterministik

Status: accepted (keputusan Gemini Neon atas delegasi Rizky, 2026-12-13)
Date: 2026-12-13

## Context

T03: `.rbxl` hasil Rojo → `playtest-bundle.json` valid skema v1
(`schemas/playtest-bundle.v1.schema.json`), hierarki/property
non-default/attributes/tags/source Luau terbawa, yang tak ter-encode
tercatat di laporan kompatibilitas, plus validasi semantik (id
duplikat, siklus/self/dangling parent, target Ref hilang,
`scripts[].instanceId` tanpa target) dengan fixture negatif.

Temuan probe T03 yang menentukan desain:

- Lune 0.11.2 `roblox.deserializePlace` membaca SpikeGame: 19
  descendants + DataModel, Script+LocalScript, attributes, tags,
  ObjectValue Ref, WeldConstraint (cut list).
- **`BasePart.Position` tidak bisa dibaca lewat reflection Lune**
  ("missing default value"), dan project Rojo yang menulis property
  `Position` kehilangan placement-nya sebagaimana Lune melihat
  `.rbxl` (CFrame terbaca di origin). Project yang menulis `CFrame`
  terbaca benar (terverifikasi: posisi CoinPad/SignPost/Spawn persis).
  Konsekuensi: exporter mengekspor CFrame apa adanya + warning
  `cframe-position-unverified` per BasePart; authoring Rojo untuk
  player ini wajib `CFrame`, bukan `Position`. Ini keterbatasan
  toolchain yang dicatat jujur, bukan disembunyikan.
- Skema v1 awal tidak punya tempat untuk laporan kompatibilitas
  (`additionalProperties: false` di root).

## Decision

1. **Exporter tinggal di repo ini** sebagai CLI Lune
   (`tools/exporter/export.luau`, menjawab PRD §11.1): menerima path
   `.rbxl` eksternal + path output, flag `--deterministic`,
   `--game-name`, `--asset-map`. Skema dan exporter berevolusi dalam
   PR yang sama; repo game tidak berubah.
2. **Allowlist property eksplisit per grup class** (BasePart,
   GuiObject, TextLabel, ProximityPrompt, value objects, dst di
   `export.luau`), bukan dump semua property reflection. Alasan:
   permukaan bundle = kontrak player (anti-emulator); property di
   luar allowlist tidak dijanjikan. Nilai diekspor hanya bila
   **non-default** (dibandingkan ke `Instance.new(class)`), kecuali
   layout-critical yang selalu diekspor: BasePart `CFrame`/`Size`,
   GuiObject `Position`/`Size`, `Text`, `Value`. Class tanpa
   allowlist dan bukan service/container dikenal → warning
   `unknown-class`; class cut list v1 (WeldConstraint, Terrain,
   ParticleEmitter, MeshPart proxy, dst) → warning
   `unsupported-class` tapi instance + ref tetap diekspor. Property
   tak terbaca / nilai tak ter-encode → warning, tidak pernah crash
   dan tidak pernah hilang diam-diam.
3. **`warnings[]` ditambah ke skema v1 sebagai field opsional**
   `{code, instanceId, detail}`. Non-breaking: bundle lama tanpa
   `warnings` tetap valid, jadi `schemaVersion` tetap 1. Laporan
   kompatibilitas bepergian di dalam bundle (player/telemetry T12
   membacanya), bukan file sidecar yang mudah terpisah.
4. **Deterministik**: JSON writer sendiri (kunci terurut byte-wise,
   format angka stabil, `-0`→`0`), id instance stabil dari path slug
   (`game/workspace/coinpad`, anak diurutkan Name+ClassName), tags
   dan warnings terurut. `--deterministic` memaku
   `meta.exportedAt` ke epoch sehingga dua run atas `.rbxl` sama
   **byte-identical** (terverifikasi diff kosong di SpikeGame);
   tanpa flag, `exportedAt` adalah waktu ekspor UTC asli dan hanya
   field itu yang berubah antar-run.
5. **Aset**: property pembawa aset (MeshId/TextureID/Image/SoundId/
   dst) masuk manifest. Tanpa pemetaan lokal: `placeholder: true`
   tanpa `localPath`. `--asset-map map.json`
   (`{assetId: "assets-local/…"}`) menghasilkan `placeholder: false`
   + `localPath`. Aturan placeholder skema ditegakkan exporter dan
   validator (fixture negatif PR #1 tetap di CI).
6. **Validasi semantik ganda**: exporter menjalankan cek semantik
   sebelum menulis (menolak menulis bundle invalid, error menyebut
   id), dan validator TS independen
   (`src/bundle/validateBundle.ts`) memeriksa aturan yang sama.
   **Strategi CI jujur**: Lune tidak diinstall di CI. CI menjalankan
   (a) validasi skema Python atas fixture valid/negatif + fixture
   semantik-negatif (harus schema-valid) + bundle SpikeGame hasil
   ekspor Lune yang di-commit (`test/fixtures/spikegame-bundle.json`,
   mode deterministik), dan (b) vitest validator TS yang menolak
   tiap fixture semantik-negatif dengan menyebut id, plus asersi isi
   bundle SpikeGame (hierarki, CFrame, attributes, tags, Ref, source,
   warning WeldConstraint, kunci terurut). Yang **tidak** dijalankan
   CI: exporter Lune itu sendiri — itu diverifikasi lokal per PR
   (perintah + output di body PR) sampai ada kebutuhan nyata
   menginstall Lune di CI.

## Consequences

- Menambah property/class ke bundle = menambah allowlist + tes,
  keputusan sadar per PR, bukan efek samping dump reflection.
- Game yang authoring-nya `Position` akan terlihat menumpuk di origin
  di player sampai project-nya pindah ke `CFrame`; warning per
  BasePart membuat ini terlihat di laporan, bukan misteri visual.
- Bundle fixture SpikeGame di-commit sebagai bukti gate; bundle game
  asli tetap tidak di-commit (`.gitignore`).
- `terrainProxy` tetap `null` dari exporter; Terrain memicu warning
  cut-list, proxy datang dari sumber generasi (T04/T11).

## Addendum — Dot PR #4 fix loop 1 (86/100)

Dua bug blocking dari review Dot, direproduksi dulu dengan
`tools/exporter/test-exporter.luau` (tes regresi lokal; Lune tetap
tidak di CI) sebelum diperbaiki:

- **Tabrakan id sibling**: pencatatan hanya id dasar membuat sibling
  `Part`, `Part`, `Part-2` menghasilkan `part`, `part-2`, `part-2`
  duplikat dan ekspor valid diabort cek semantik. Sekarang setiap id
  final ditandai terpakai dan suffix dicari sampai unik:
  `part`, `part-2`, `part-2-2`. Ref ObjectValue ke tiap sibling
  terverifikasi menunjuk id yang benar; ekspor deterministik dua run
  byte-identical; fixture SpikeGame tidak berubah.
- **Attribute vs marker JSON**: marker writer lama berupa data key
  (`__isNull`/`__isArray`) sehingga attribute pengguna bernama sama
  mengubah seluruh attributes jadi `null` atau crash. Marker sekarang
  berbasis identitas: sentinel `NULL` dibandingkan dengan `==` dan
  item array disimpan di bawah unique table key, di luar data key
  pengguna. Attribute `__isNull`, `__isArray`, `items`, dan attribute
  normal terverifikasi utuh sesudah ekspor + baca ulang JSON.

Perintah tes lokal (dari root repo):
`lune run tools/exporter/test-exporter.luau -- [lune-binary]`.
Bundle edge-case gabungan hasil ekspor disimpan sebagai
`test/fixtures/exporter-edge-cases-bundle.json`
(`--write-fixture` pada script yang sama) sehingga CI memvalidasi
bentuknya terhadap skema + validator semantik TS via vitest.
