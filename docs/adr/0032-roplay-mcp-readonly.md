# ADR-0032: RoPlay MCP Phase 1 read-only + capture contract

Status: diterima untuk MVP; Phase 2 edit/export sandbox HOLD.
Dasar: desain Rizky 2026-12-14 + Gemini Neon High verdict
76/100 CONDITIONAL PASS (Spike 0 dulu, WebP q80, contact sheet
3x3, warm pool, log redaction, Phase 2 HOLD).

## Konteks

Gemini bisa connect custom MCP connector HTTPS. Tujuan loop
on-demand (bukan scheduled task/cadence): Gemini memanggil
`get_context` -> `capture_batch` -> diagnosa -> lapor mailbox
`muse`, selesai dalam satu run. Fase fix-sendiri
(edit sandbox -> recapture -> export_place) belum aman diekspos:
itu permukaan write/build setara RCE dan butuh kontrak
auth/rebuild/diff/revert/submit terpisah.

Catatan akun: Gemini default Andromax u/1. Scheduled task tidak
bisa memaksa Neon (tidak ada model picker) dan hourly pernah
tidak tersedia di Andromax — loop ini on-demand di chat, Neon
hanya review/diagnosa lalu picker kembali Auto. Jangan asumsikan
cadence/model dari scheduled task.

## Keputusan

- Server MCP Node stdlib tanpa dependency baru
  (`tools/mcp/`): stdio lokal + Streamable HTTP stateless POST
  JSON untuk custom connector Gemini di belakang HTTPS reverse
  proxy. Protokol 2025-06-18 (fallback 2025-03-26/2024-11-05),
  `initialize`/`ping`/`tools/list`/`tools/call`.
- Tool Phase 1, semuanya `readOnlyHint=true`,
  `destructiveHint=false`: `health`, `ping_image`,
  `list_places`, `get_context`, `scene_tree` (maks 100),
  `diagnostics`, `capture`, `capture_batch`.
  Tidak ada `edit_sandbox`/`export_place`/`execute_luau`.
- Sumber bundle hanya konfigurasi operator
  (`--bundle-file|--bundle-dir|--server-url|--source-dir`);
  argumen tool tidak pernah membawa path/URL bebas
  (anti traversal/SSRF). Source-only `.rbxl` ditolak untuk
  capture supaya MCP tidak menjalankan exporter diam-diam.
- Spike 0 `ping_image`: PNG 128x128 kode acak 6 karakter +
  warna latar; jawaban tidak ada di teks/structuredContent.
  Gemini harus membaca gambar. Bila image content ternyata
  distrip connector, fallback desain = visual telemetry JSON +
  signed short-lived WebP URL (belum dibangun; bukti Spike 0
  menentukan).
- Capture WebP q80 800x450 default, `hiRes` 1280x720 hanya
  final. `capture_batch` maks 36 shot terpaginasi menjadi
  contact sheet 3x3 + indeks JSON — tidak pernah 33 gambar.
  Artefak hanya ditulis ke `--output` sandbox operator.
- Warm pool: 1 Chromium headless, 1 warm tab per place, idle
  TTL 15 menit, lock queue per place (set-camera+screenshot
  atomik, concurrency 1/place), deviceScaleFactor=1,
  shadow off default (`shadows=true` per shot bila perlu).
  Fix loop 1 Dot PR#50: tab hanya masuk cache sesudah
  handshake `ready=1` + `__ROPLAY_CAPTURE__` + `whenReady()`
  terbukti dalam satu deadline `captureTimeoutMs`; timeout/
  load/whenReady gagal menutup target CDP dan tidak meng-cache
  halaman gagal. Kegagalan transport CDP (socket/command
  timeout) membersihkan tab lalu satu retry cold boot dalam
  deadline yang sama; warm tab mati diinvalidasi sebelum
  cold boot ulang. Startup browser/static yang gagal juga
  tidak di-cache.
  Fix loop 2 Dot PR#50: tail lock queue per place hidup di
  registry terpisah (`locks`), bukan di entry page — cold
  boot mengganti entry dan kegagalan menghapusnya di tengah
  lock, sehingga tail di entry hilang dan waiter berikutnya
  ter-fork (capture paralel, kamera/screenshot tidak atomik).
  Tail hanya dihapus pemiliknya (ownership check); browser
  exit membersihkan page tapi mempertahankan lock supaya
  waiter tetap serial saat cold boot ulang. Startup
  browser/static paralel berbagi satu promise; capture satu
  place serial termasuk cold boot-nya.
- Capture contract player: `?capture=1` mematikan kontrol
  karakter + dispatch gameplay, membekukan simulasi/fisika
  non-statik dan render loop sesudah load (render eksplisit
  per shot), pixel ratio 1. `window.__ROPLAY_CAPTURE__`:
  `whenReady/setCamera/frameNode/getOverlapReport/getErrors/
  getState`. `capture` mendukung `targetPath` auto-framing
  azimuth/elevation/margin + toggle billboards; metadata
  kamera + overlap screen-space + error ikut terstruktur.
- Bounds/framing rotation-aware (`|R| * Size/2`): silinder
  terotasi TMII tidak lagi membuat bounds Y palsu.
- Keamanan HTTP: bind loopback default; non-loopback wajib
  `ROPLAY_MCP_SECRET_PATH` >=32 karakter di belakang HTTPS.
  Log server tidak pernah memuat URL/path/query/header;
  redaction `/mcp/*`, token, dan Bearer sebagai defense-in-depth.
  Proxy di depan wajib redact log `/mcp/*` juga. Secret-path
  hanya cukup Phase 1 read-only.

## Phase 2 HOLD (belum diekspos)

Syarat sebelum edit/export dibuka: OAuth2.1+PKCE atau API key
per-agent terotasi, container terisolasi tanpa kredensial
GitHub, `sandbox_id` eksplisit tiap call, allowlist file,
`read_file/edit_file` exact-match, `rebuild_sandbox`,
`get_sandbox_diff`, `revert_sandbox`, `submit_sandbox_patch`
ke relay/Dot (bukan token GitHub di container MCP), optimistic
concurrency bundle/source hash, dan gate PR+CI+Dot >=90.
Publish/deploy/merge tidak pernah dari MCP; publish hanya Rizky.

## Bukti dogfood TMII (lokal, SwiftShader)

Bundle TamanTMII-web 8.507 instance/4 script, hash
`2fe6f1f4...`: `ping_image` PNG 128x128, `get_context` preset
spawn/overview/POI, `diagnostics(runtime=true)` scriptErrors 0
(telemetry 3: DataStore mock, RegisterCollisionGroup Tier 3,
BindToClose stub), `capture_batch` 3 shot contact sheet WebP
25.050 byte. Cold boot warm tab ~27 detik pada run bersih
(~73 detik saat VM berbagi beban SwiftShader lain); shot warm
tetap belasan detik di VM ini — benchmark halotec/GPU masih
wajib sebelum klaim latency. Screenshot bukti di luar repo
`~/workspace/roblox/roplay-mcp-tmii/`.

## Batasan jujur

- Spike 0 belum dibuktikan dari chat Gemini Andromax (butuh
  deploy/connect oleh parent; task ini tanpa deploy).
- HTTP MCP belum di-deploy; secret-path Phase 1 saja.
- Capture membekukan simulasi: animasi/tween/quest bergerak
  tidak terwakili; itu disengaja untuk determinisme diagnosa.
- Overlap report = label dunia final V7/V8, bukan semua GUI.
- Latency SwiftShader besar; warm pool mengurangi cold boot,
  bukan biaya render scene 8,5k instance.
