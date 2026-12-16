# ADR-0046: Occlusion Banten (OBB + ancestor) dan capture aerial fog

**Status:** Diimplementasikan slice9; bukti unit + proof piksel
SwiftShader (`npm run proof:aerial-occlusion`). Paritas Studio PC
dan FPS GPU asli belum diverifikasi.

## Konteks

Dua kegagalan capture terbukti 2026-12-14:

1. **Banten blank.** Dua papan gerbang bertumpuk
   (`papanbanten`/`papangerbangbanten`, SurfaceGui,
   `CanCollide=false`) tampil `visible=0` dari semua sisi padahal
   papan masjid/Sulah Nyanda terbaca. Occlusion label DOM memakai
   AABB collider: AABB papan rotated jauh lebih besar dari badan
   papannya, sehingga sudut AABB kosong papan depan menutup sinar
   kamera ke anchor papan utama. Exclude occlusion juga hanya
   adornee sendiri — part struktur ancestor sign (beton gerbang)
   ikut meng-occlude labelnya.
2. **Aerial fog-blocked.** Single-shot full-map TMII dari kamera
   di atas `fogFar=950` blank biru; workaround FOV lebar menurunkan
   kamera. Label dari top-down 0/217 karena SurfaceGui backface +
   `MaxDistance`, sehingga labeled aerial tidak punya nama.

## Keputusan

1. **Occlusion visual OBB.** Collider membawa kotak berorientasi
   persis part (`oriented` center/size/rotation, bundle + runtime
   bridge). `raycastObb` mentransformasi sinar ke ruang lokal
   (`R^T * world`, konvensi rotasi row-major repo) lalu slab
   terhadap `Size/2`; fallback AABB untuk collider lama tanpa
   `oriented`. Grid spasial DDA tetap.
2. **Eligibility occluder = visual, bukan CanCollide.**
   `CanQuery=false` atau transparansi efektif > 0 tidak pernah
   (selaras `depthWrite` renderer: hanya opacity penuh yang
   menulis depth, kaca semi-transparan tidak menghalangi),
   memblokir; selain itu part opaque memblokir walau
   `CanCollide=false` (papan Banten), seperti depth buffer
   Roblox. Ini perubahan semantik sadar dari V8 (dulu hanya
   CanCollide): dinding tak terlihat tidak lagi menyembunyikan
   label, papan dekorasi opaque kini menyembunyikan label di
   belakangnya. Tes lama disesuaikan dan dicatat di CHANGELOG.
   Transparansi efektif = `1-(1-Transparency)*(1-
   LocalTransparencyModifier)` (`effectiveTransparency`):
   dinding yang di-fade lokal client (LTM > 0) tidak
   meng-occlude label normal dan atap `CanCollide=false` yang
   di-fade tidak menarik kamera, tapi collider fisiknya
   (box/CanCollide/CanTouch) tidak berubah. LTM terbaca dari
   bundle, dirty server, dan dirty client (properti lokal);
   merge bridge per-property dari `changed`, jadi gerak
   CFrame server saja tidak menimpa fade/CanQuery lokal
   dengan props server yang basi. `CanQuery` masuk
   `DIRTY_KEYS` Luau: toggle CanQuery saja tanpa CFrame
   sampai ke bridge/grid (sebelumnya terfilter dan grid basi
   selamanya) — dua-duanya fix Dot PR76 (88/100, 2 P2).
   Lifecycle visual client (loop2, 89/100, P2): salinan
   client yang di-`Destroy()` / di-Parent keluar Workspace
   lokal dicatat bridge sebagai status visual terpisah
   (`clientVisualHiddenIds`, cermin
   `Collider.clientVisualHidden` untuk grid/kamera), bukan
   dengan mencabut/mengubah collider fisik server — avatar
   tetap terblokir dinding server, tapi label/kamera bebas
   dan entry server gerak/reparent-di-dalam tidak membuat
   ulang proxy renderer. Reset hanya pada reappearance sah:
   Parent client kembali masuk Workspace, atau transisi
   server keluar->masuk Workspace yang teramati di flush
   terpisah (remove+create replikasi; remove+create
   ter-coalesce satu flush hanya delta ke replica hancur,
   tetap hilang), termasuk reset override label destroyed.
   Renderer menyembunyikan/menampilkan proxy + slot
   instanced/merged mengikuti Parent keluar/masuk.
   Teardown otoritatif (loop3, 89/100, P2): filter renderer
   untuk id hidden hanya menahan resurrection update (entry
   server hidup in-Workspace); Destroy server / Parent
   keluar Workspace diteruskan supaya proxy + slot
   instanced/merged dibongkar/diputus, bukan tertinggal
   sebagai handle basi. Destroy server membersihkan
   generasi `clientVisualHiddenIds`-nya (parent-out tidak:
   reset-nya tetap transisi masuk berikutnya), collider
   dicabut, dan override label destroyed tetap menahan
   Parent-back replica lama; part baru berikutnya tampil
   segar tanpa tekanan status generasi lama.
3. **Ignore own ancestor.** Snapshot GUI Luau membawa
   `adorneeAncestorIds` (rantai ancestor adornee saja,
   cycle-safe, dedupe; parent GUI yang bukan ancestor adornee
   eksplisit tetap menghalangi). Occlusion DOM meng-exclude
   `{node.id, adorneeId, ...adorneeAncestorIds}`. Helper Luau di
   dalam `guiSnapshotJson` karena chunk bootstrap dekat limit
   200 local.
4. **Sign 3D anti z-fight.** Material sign non-AlwaysOnTop memakai
   `polygonOffset` -2/-2: sign di muka sendiri/papan bertumpuk
   coplanar stabil, geometri yang benar-benar di depan tetap
   menghalangi lewat depth test.
5. **Capture fog per shot.** Opsi `fog=on|off|scale` (URL + MCP,
   deterministik per shot, tidak bocor antar-shot). `on` = fog
   bundle persis (gameplay tidak berubah); `off` = near/far
   sangat jauh dengan objek Fog dipertahankan (tanpa recompile
   material); `scale` = `near=max(baseNear, d*0.85)`,
   `far=max(baseFar, d*2.2, near+1)` dengan `d` jarak kamera ke
   lookAt freecam/pusat bounds. State melaporkan `fog` efektif +
   `fogRange` detail.
6. **Preset aerial + label overlay.** `aerial=1` (URL) /
   `aerial:true` (MCP): hud/prompts/avatar off, billboards on,
   fog scale, label overlay on; override eksplisit selalu menang.
   Overlay adalah chip nama sign dunia (teks pertama
   Billboard/SurfaceGui, fallback nama node) terproyeksi layar,
   bypass MaxDistance/backface/occlusion, seleksi deterministik
   (sort id, dedupe teks+posisi, declutter 48px, cap 64), teks
   selalu `textContent`. State `aerialLabels`
   {enabled,total,visible,labels}.

## Konsekuensi dan batas

- Overlay aerial adalah alat QA capture, bukan paritas Studio:
  nama tampil walau sign authored tidak terbaca dari atas.
- Fog scale aproksimasi capture saja; tidak mengubah fog
  gameplay, Atmosphere, atau Lighting authored.
- Counter `visible` worldGui/overlap tetap kandidat proyeksi
  sebelum oklusi piksel (ADR-0039); proof Banten membuktikan
  piksel papan+teks, bukan hanya counter.
- Occlusion DOM menguji satu sinar ke anchor, bukan seluruh
  rect label; papan yang menutup sebagian label tapi tidak
  anchor tetap menampilkan label (sama seperti V8).
- Regresi terkunci fixture `aerial-banten-bundle.json`:
  AABB papan bertumpuk terbukti memblokir, OBB tidak, dan proof
  screenshot DOM/3D + aerial fog on/off/scale+overlay dengan
  benchmark SwiftShader (bukan GPU asli).
