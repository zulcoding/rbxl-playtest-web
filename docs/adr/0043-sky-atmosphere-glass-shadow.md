# ADR-0043: Skybox lokal, Atmosphere, kaca, dan bayangan bertier

**Status:** Diimplementasikan dan diuji di Node + bukti piksel Chromium
SwiftShader; paritas piksel Studio PC belum diverifikasi.

## Konteks

Langit sebelumnya gradien prosedural tetap (jangkar ClockTime 14,5),
tanpa Sky/Atmosphere bundle, kaca nyaris tanpa refleksi lingkungan,
dan semua caster authored masuk shadow map tiap frame. Three.js
tetap `0.187.0` dengan WebGLRenderer dan ES module; aset cloud tidak
pernah di-fetch (aturan repo).

## Keputusan

1. **Skybox 6 muka lokal saja.** Anak `Lighting` pertama berkelas
   `Sky` terpilih; duplikat/di luar Lighting = `nonRendered` +
   warning `sky-atmosphere-inactive`. Pemetaan muka: Roblox
   Ft=−Z, Bk=+Z, Lf=−X, Rt=+X, Up=+Y, Dn=−Y; urutan material
   BoxGeometry Three `[+X,−X,+Y,−Y,+Z,−Z] = [Rt,Lf,Up,Dn,Bk,Ft]`,
   U dibalik karena BackSide mencerminkan muka dari dalam. Skybox
   hanya digambar bila keenam muka aset bundle lokal
   (`placeholder=false`, `localPath` same-origin tanpa `..`);
   sebagian/cloud/gagal load = gradien prosedural existing tetap
   tampil + warning `sky-placeholder`/`sky-load-failed`, Sky
   ter-account `fallback` (sukses `rendered`) saat job async
   settle. Load muka job-owned (fix Dot PR66): satu muka gagal
   membatalkan sibling lewat AbortController job, tekstur yang
   sudah resolve tapi belum terpasang dilepas tepat sekali, dan
   tekstur yang resolve terlambat sesudah gagal/dispose (loader
   mengabaikan abort) dilepas handler-nya; dispose menyelesaikan
   `ready` tanpa menunggu loader macet. Seluruh job muka juga
   dibatasi satu deadline 5 detik sejak job mulai, bukan per
   muka (fix Dot PR66 loop3): satu muka macet tidak memblokir
   `ready` walau lima muka + kedua cakram sehat — lewat batas
   hanya job kubus dibatalkan (cakram tidak ikut batal dan tetap
   bertekstur), gradien prosedural tetap tampil + warning
   `sky-face-timeout`, Sky ter-account `fallback`, muka yang
   sudah terkumpul dilepas tepat sekali, dan muka yang resolve
   terlambat dibuang + di-dispose sekali, tidak dipasang sesudah
   ready. Muka terakhir yang settle sebelum batas memasang kubus
   normal dan timer deadline dibersihkan. Kubus unlit digelapkan
   mengikuti daylight supaya malam tidak tetap biru siang;
   jangkar 14,5 = warna tekstur persis.
2. **Matahari/bulan/bintang.** Cakram prosedural radial (core+halo)
   atau tekstur `SunTextureId`/`MoonTextureId` lokal bila ada.
   Load cakram lokal independen (fix Dot PR66): mulai paralel sejak
   konstruksi, tidak digerbangi keberhasilan/kelengkapan muka
   skybox, dan kegagalan satu cakram hanya mengembalikan cakram itu
   ke prosedural. `ready` menunggu muka + kedua cakram settle
   supaya capture sesudah ready tidak memotret cakram prosedural
   yang tekstur lokalnya masih tertunda, tetapi tunggu tiap
   cakram dibatasi 5 detik (fix Dot PR66 loop2): loader cakram
   yang macet/tidak pernah settle tidak memblokir `ready` atau
   kubus skybox yang sehat — cakram itu tetap prosedural +
   warning `sky-celestial-timeout`, load-nya dibatalkan lewat
   controller per cakram (cakram lain tidak ikut batal), dan
   tekstur yang resolve terlambat dibuang + di-dispose tepat
   sekali, tidak dipasang sesudah ready. Cakram yang settle
   sebelum batas terpasang normal dan timer-nya dibersihkan.
   Visual tekstur cakram milik Sky build (fix Dot PR73 loop4
   P2): selama Sky build tidak terpilih hidup (destroy/reparent
   keluar/duplikat promosi/tanpa pengganti) cakram tampil
   prosedural dengan props Sky terpilih terkini — tekstur Sky
   lama tidak basi tampil; load yang settle sebelum batas saat
   seleksi sudah pergi disimpan detach (bukan dipasang, bukan
   dibuang) dan tampil lagi persis tanpa reload saat Sky build
   terpilih kembali, sedangkan hasil sesudah timeout tetap
   dibuang dan kembali seleksi tetap prosedural. Kedua material
   (prosedural + bertekstur) dimiliki environment: yang detach
   dilepas dispose environment tepat sekali (tidak terjangkau
   traversal scene), yang terpasang dilepas traversal biasa.
   Diameter dari `SunAngularSize`/`MoonAngularSize` (clamp 0–60,
   default Lune 21/11), skala matahari dikali glare Atmosphere.
   Arah dari ClockTime: jangkar 14,5 = arah cahaya V2 persis,
   azimut berputar 15°/jam, elevasi sinus siang tanpa lantai
   (cakram benar-benar di bawah horizon malam), bulan = +12 jam;
   `GeographicLatitude` hanya mengskala elevasi cakram.
   `CelestialBodiesShown=false`/angular 0 menyembunyikan cakram.
   Bintang deterministik seeded hanya malam pekat, cap per tier
   (600/1800/3000 dari `StarCount`). Malam, cahaya directional
   mengikuti bulan (moonlight), bukan matahari lantai-elevasi.
3. **Atmosphere aproksimasi, bukan scattering fisik.** Tanpa
   Atmosphere hasilnya netral persis (perilaku lama). Dengan
   Atmosphere (default Lune Density 0,395, Color/Decay authored):
   `fogFactor=clamp(density·0,5+haze·0,08,0,0,85)`, fog far di-cap
   monoton 950→260, fog near dari Offset, horizon di-lerp ke
   `Color` lalu `Decay` saat matahari rendah (fog memakai horizon
   yang sama supaya tidak ada sambungan), `glareScale=1+glare·0,35`.
   Fog authored tetap batas atas sebelum cap. Warna langit
   top/horizon/bottom mengikuti ClockTime dengan jangkar 14,5
   palet V2 persis; senja horizon menghangat.
4. **Kaca.** Formula opacity existing dipertahankan (Transparency
   authored >0 final; Glass Transparency 0 = opacityFactor 0,35;
   LocalTransparencyModifier mengalikan). `depthWrite` hanya untuk
   opacity ≥1 di semua jalur (instanced/merged/individu/promosi),
   sorting transparan existing far→near dipertahankan. Refleksi
   lingkungan: `envMapIntensity` per material (Glass 1,8, Ice
   1,35, logam/marmer >1, lain 1) + `Reflectance`, clamp 0–3;
   jalur batch membawa atribut `instanceBatchEnv` yang mengskala
   radiance/IBL di shader. PMREM dibangun dari 6 muka skybox lokal
   bila tampil, selain itu gradien top/horizon/bottom terkini.
   Scene sementara PMREM meminjam tekstur muka (fix Dot PR66):
   teardown hanya melepas geometri/material sementara tepat
   sekali, tidak pernah tekstur pinjaman yang masih tampil di
   skybox; target PMREM dimiliki holder yang melepas target lama
   saat diganti dan tidak melepas dua kali saat dispose berulang.
5. **Bayangan bertier + refresh statis.** Tier: low 512/PCF,
   standard 1024/PCFSoft, desktop 2048/PCFSoft. Kelas caster dari
   CastShadow authored + opacity + diagonal: opacity <0,85 =
   `nocast` (kaca tidak membayangi solid), tiny <0,5 hanya
   desktop, small 0,5–<1,5 standard+, large semua tier. Kelas
   tercatat per grup instanced/mesh/promosi/MeshPart lokal/runtime;
   dirty opacity yang menyeberang ambang 0,85 menghitung ulang
   kelas; `applyShadowTier` menerapkan ulang saat tier berubah.
   `ShadowSoftness` menggerakkan normalBias/radius (default 0,5 =
   nilai lama persis). Shadow map `autoUpdate=false`: refresh
   hanya saat invalidasi (bundle, kualitas, dirty dunia, fokus
   bayangan berpindah, avatar/NPC bergerak, culling berubah,
   shadows dinyalakan, playable) — tepat sekali per invalidasi.
6. **Exporter/DataModel/save-back.** Allowlist exporter +
   `ASSET_PROPS` Sun/MoonTextureId; Sky/Atmosphere keluar dari
   cut-list. DataModel Luau: kelas creatable, schema + default
   `Instance.new` Lune 0.11.2, dirty snapshot Lighting/Sky/
   Atmosphere (merge per-property di host; AtmosphereColor untuk
   menghindari tabrakan key `Color`). Seleksi hidup
   Sky/Atmosphere di host adalah registry
   `SkyAtmosphereSelection` (Dot PR73 loop3 P3, detail
   ADR-0044): hanya anak langsung Lighting service kanonik
   DataModel pertama per kelas yang diterapkan ke environment;
   duplikat/di luar Lighting dilacak untuk promosi saat
   pemenang destroy/reparent keluar, tanpa pengganti Sky
   kembali default dan Atmosphere netral, kubus muka Sky
   build disembunyikan dan cakram matahari/bulan build lepas
   ke prosedural selama Sky build tidak terpilih (loop4 P2).
   Save-back: `CLASS_DEFAULTS`
   Sky/Atmosphere/Lighting (ShadowSoftness, ExposureCompensation);
   `TimeOfDay` sengaja tidak diekspor (konflik ClockTime) dan
   default ClockTime tidak terbaca refleksi Lune sehingga hilang
   tetap error korupsi, bukan warning. Bundle fixture typed
   terverifikasi Rojo+Lune: `.rbxl` dibuka lagi tanpa error inti,
   prop default yang hilang = warning.

## Batasan dan fixture

- Orientasi UV dalam kubus (termasuk rotasi Up/Dn) aproksimasi
  belum diverifikasi piksel terhadap Studio PC.
- Perubahan `Skybox*`/tekstur matahari-bulan runtime tidak memuat
  ulang muka; perlu rebuild scene berikutnya. Pergantian Sky
  terpilih hidup hanya memperbarui props celestial,
  menyembunyikan kubus muka Sky build (gradien tampil), dan
  melepas cakram bertekstur build ke prosedural sampai Sky
  build terpilih lagi; muka/tekstur Sky pengganti tidak dimuat.
  PMREM tidak dibangun
  ulang saat dirty ClockTime/Atmosphere (refleksi kaca memakai
  lingkungan saat load).
- Atmosphere bukan scattering fisik; bayangan alpha kaca tidak
  ada (kaca nocast); `Technology` Lighting tidak mengubah jalur
  render.
- Fixture `test/fixtures/sky-glass-shadow-bundle.json` + 6 PNG
  muka lokal di `test/fixtures/assets-local/sky-*.png`; bukti
  piksel siang/malam `npm run proof:sky-glass` (SwiftShader,
  bukan GPU asli).
