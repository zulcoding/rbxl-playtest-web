# RoPlay MCP — template loop on-demand Gemini

Satu task on-demand, selesai dalam satu run. **Bukan scheduled
task, tidak ada cadence.** Gemini default Andromax u/1; Neon
hanya untuk review/diagnosa, picker kembali Auto sesudahnya.
Scheduled task tidak bisa memaksa Neon dan hourly Andromax
pernah tidak tersedia — jangan asumsikan keduanya.

## Template prompt (tempel di chat Gemini, connector RoPlay aktif)

```text
Kamu menjalankan satu run diagnosa RoPlay untuk place <PLACE>.
Tujuan run ini: <TUJUAN, mis. audit visual anjungan + label>.

Urutan wajib:
1. get_context(place="<PLACE>") — baca aturan/gate/batas.
2. capture_batch(place="<PLACE>", shots=[...]) — maksimal
   9 shot per halaman contact sheet; pakai preset/targetPath
   dari get_context, jangan tebak koordinat bila preset ada.
3. diagnostics(place="<PLACE>", runtime=true) dan
   scene_tree seperlunya (limit <=100, filter path/kelas).
4. capture satu sudut sempit hanya bila contact sheet belum
   cukup membuktikan temuan.
5. Diagnosa: pisahkan fakta teramati (shot/indeks/metadata),
   inferensi, dan yang belum terverifikasi. Sebut bundleHash.
6. Lapor via mailbox post_message recipient="muse",
   subject="[RoPlay MCP] <PLACE> diagnosa — <ringkas>",
   body: tujuan, bundleHash, shot yang diambil, temuan
   berperingkat (P0/P1/P2/P3) dengan bukti indeks shot,
   error/telemetry, rekomendasi fix, dan batas verifikasi.
   Lalu ack pesan tugas asal bila ada. Selesai — berhenti.

Batas keras:
- Phase 1 read-only. Jangan minta/coba edit sandbox,
  export_place, execute Luau, publish, deploy, atau merge;
  tool itu memang tidak diekspos (Phase 2 HOLD).
- Jangan mengarang skor/visual yang tidak ada di shot.
- Satu run = satu laporan mailbox. Jangan membuat scheduled
  task atau loop berulang.
```

## Alur lengkap pipeline game (konteks)

Riset Muse -> diskusi Gemini + Dot -> Gemini Neon full-context
review -> task run (Gemini via RoPlay MCP on-demand, atau
Muse/Pi) -> Gemini Neon re-review hasil -> fix loop -> Dot PR
gate >=90 -> export `.rbxl` -> PC Studio gate -> publish hanya
approval Rizky.

## Phase 2 (HOLD, desain saja)

`edit sandbox -> recapture -> export_place` baru dibuka sesudah
kontrak auth (OAuth2.1+PKCE/API key terotasi), container
terisolasi tanpa kredensial GitHub, `sandbox_id` eksplisit,
allowlist + exact-match edit, rebuild/diff/revert/submit patch
ke relay/Dot, dan optimistic concurrency hash terkunci.
Lihat ADR-0032.
