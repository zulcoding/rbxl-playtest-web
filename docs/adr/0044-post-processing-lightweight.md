# ADR-0044: Post-processing ringan bertier (PostEffect Lighting)

**Status:** Diimplementasikan dan diuji di Node + bukti piksel Chromium
SwiftShader; paritas piksel Studio PC belum diverifikasi.

## Konteks

`ColorCorrectionEffect`/`BloomEffect`/`BlurEffect`/
`DepthOfFieldEffect`/`SunRaysEffect` anak `Lighting` dan
`Lighting.ExposureCompensation` sebelumnya tidak diekspor dan
diabaikan proxy, sehingga tempat neon siang tampil datar dan
grading authored hilang. Three.js tetap `0.187.0` dengan
WebGLRenderer dan ES module (pin repo); tidak ada aset cloud
yang di-fetch. Pipeline harus ringan: tier rendah tidak boleh
membayar multi-pass, dan capture MCP harus deterministik.

## Keputusan

1. **Seleksi deterministik per kelas.** Hanya anak `Lighting`
   yang dipakai (efek di `Camera` di luar cakupan slice ini).
   Per kelas, instance pertama (urutan bundle, lalu urutan
   runtime) yang `Enabled` terpilih; duplikat/di luar Lighting
   = `nonRendered` + warning `post-effect-inactive`, `Enabled`
   false = `nonRendered` tanpa warning (maksud authored).
   `Lighting` yang dimaksud adalah service kanonik DataModel,
   identitas yang sama dengan `game:GetService("Lighting")`
   (cermin bootstrap: anak `Lighting` pertama `DataModel` —
   `parentId` null/dangling menjadi anak DataModel — atau
   service sintetis bebas-tabrakan bila bundle tidak
   membawanya: kandidat `service:Lighting`, lalu
   `service:Lighting#synthetic-1`, `#synthetic-2`, ... pertama
   yang tidak dipakai instance authored; algoritme
   deterministik yang sama di bootstrap Luau — untuk semua
   service sintetis — server, client, dan renderer
   `syntheticLightingId`). Tanpa `Lighting` authored, efek
   runtime anak sungguhan service sintetis terpilih, sedangkan
   efek unparented/root (`parentId` null), anak `Lighting`
   liar di luar DataModel, duplikat anak DataModel kedua,
   anak instance authored yang kebetulan ber-id
   `service:Lighting` (termasuk dirty prop-only-nya), dan
   `parentId` arbitrer lain tidak terpilih; dirty
   `ExposureCompensation`/lingkungan juga hanya dari service
   kanonik, bukan Lighting liar ber-id dasar saat service
   memakai id fallback (Dot PR73 P2 loop1+loop2+loop3; E2E
   DataModel `GetService` -> dirty -> registry teruji
   unparented vs anak sungguhan, anak Folder authored
   ber-id `service:Lighting` vs anak `GetService` dengan
   suffix melompati `#synthetic-1` authored, tukar parent
   dua arah di Luau, dan `drainDirty` menormalisasi
   `parentId` nil JSON menjadi `null` sesuai kontrak
   `DirtyEntry`). Seleksi Sky/Atmosphere + props lingkungan
   memakai identitas kanonik yang sama lewat registry hidup
   `SkyAtmosphereSelection` (Dot PR73 loop3 P3): hanya anak
   langsung Lighting kanonik pertama per kelas yang
   menggerakkan environment; duplikat/di luar
   Lighting/unparented/anak Folder ber-id `service:Lighting`
   dilacak untuk promosi tapi dirty-nya tidak diterapkan,
   destroy/reparent keluar pemenang mempromosikan pengganti
   dengan props terakhirnya atau reset Sky ke default /
   Atmosphere ke netral, kubus muka Sky build disembunyikan
   (gradien tampil), dan visual tekstur cakram matahari/bulan
   build dilepas ke prosedural selama Sky build tidak terpilih
   (Dot PR73 loop4 P2; load cakram yang settle saat seleksi
   pergi disimpan detach dan tampil lagi persis saat Sky build
   kembali, hasil sesudah timeout tetap dibuang — detail
   ADR-0043).
   Registry hidup (`PostEffects`) menerima dirty Luau
   prop/`Parent`/`Enabled`/`Destroy` dengan merge per-property:
   snapshot basi tidak menimpa nilai terbaru, entri runtime baru
   di-seed snapshot penuh, mematikan pemenang mempromosikan
   duplikat berikutnya. `Size` efek dikirim sebagai `EffectSize`
   di dirty entry karena `props.Size` host berarti Vector3 part
   (precedent `AtmosphereColor`).
2. **Tier performance guard.** `low`: post OFF total — render
   langsung ke canvas satu pass, nol render target dialokasikan,
   exposure/CC authored tidak diterapkan (basis V2 persis).
   `standard`: scene ke render target HDR linear (HalfFloat),
   satu pass composite = exposure (`toneExposure` V2 x
   2^`ExposureCompensation` ter-clamp +-4 stop) + ACES +
   ColorCorrection (tint/brightness/contrast/saturation) +
   BlurEffect (poisson 12-tap deterministik) + FXAA 5-tap pada
   warna ter-grade linear (encode sRGB sekali di akhir). `desktop`: standard + selective bloom
   + DepthOfField + SunRays. Target bloom (seperempat resolusi)
   dan depth texture hanya dialokasikan bila efeknya terpilih
   dan aktif di desktop; turun tier/bloom mati/dispose melepas
   target tepat sekali. Report build mengikuti tier build: efek
   terpilih di bawah tier minimumnya = `fallback` + warning
   `post-effect-tier`, bukan rendered diam-diam.
3. **Bloom selektif neon.** Bright-pass soft-knee pada kanal
   maksimum (bukan luminance) terhadap `Threshold` authored,
   supaya neon merah/magenta jenuh (luminance rendah, kanal maks
   tinggi dari emissive) lolos sementara permukaan siang biasa
   di bawah threshold tidak berbloom. Blur separabel 5-tap
   horizontal+vertikal di seperempat resolusi, langkah texel
   dari `Size` (24 = 1), additif `Intensity` x 0,75 di composite
   HDR sebelum ACES.
4. **Blur/DOF/SunRays aproksimasi ringan.** Blur radius piksel
   `Size` x 0,35 diskala tinggi viewport. DOF desktop memakai
   depth texture: tajam di
   `[FocusDistance-InFocusRadius, FocusDistance+InFocusRadius]`,
   CoC dekat tumbuh ke kamera (`NearIntensity`), CoC jauh
   mencapai `FarIntensity` di 2x tepi jauh; mix ke poisson blur
   radius CoC x 14 piksel. SunRays desktop: 12 tap radial menuju
   UV matahari terproyeksi (arah celestial ADR-0043), mati bila
   matahari di belakang kamera/jauh di luar layar/malam,
   kekuatan `Intensity` x `Spread` x 0,35. Urutan composite:
   bloom additif -> blur -> DOF -> SunRays (semua HDR) -> grade
   -> FXAA; tetangga FXAA memakai jalur dasar tanpa blur/bloom
   supaya biaya tetap satu composite.
5. **Fog dan info render.** Scene ke RT tidak di-tonemap three
   (hanya canvas), jadi composite melakukan ACES+sRGB sendiri.
   Fog memakai horizon linear mentah saat post aktif dan warna
   pra-ACES lama saat langsung/low, ditukar per frame supaya
   tidak ada seam langit di kedua jalur dan dirty ClockTime
   tetap benar. `renderer.info.autoReset=false` + reset sekali
   per `renderOnce`: drawCalls mencakup semua pass frame,
   `renderStats.post` melaporkan tier/passes/targets/efek aktif.
6. **Capture deterministik.** Post default ON di semua mode
   capture (clean-geometry/clean-labels/gameplay-hud) sehingga
   shot hanya bergantung bundle+tier+kamera; `post=0` URL/shot
   eksplisit untuk perbandingan geometri mentah, dihitung ulang
   dari URL+shot ini (tidak bocor dari warm shot sebelumnya),
   dan terlihat di capture state. Tidak ada noise temporal:
   offset blur/rays tetap.
7. **Exporter/DataModel/save-back.** Allowlist exporter per
   kelas + grup IsA `PostEffect` (`Enabled`); `Size` selalu
   diekspor (daftar `ALWAYS` exporter). DataModel Luau: hierarki
   `PostEffect`, kelas creatable, schema + default
   `Instance.new` Lune 0.11.2 (Bloom 0,4/24/0,95; Blur 24; DOF
   0,75/0,05/10/0,75; SunRays 0,25/1; CC 0/0/0/putih), dirty
   snapshot efek + `ExposureCompensation`. Save-back
   `CLASS_DEFAULTS` kelima kelas; bundle fixture typed
   terverifikasi Rojo+Lune dibuka lagi tanpa error inti, prop
   default hilang = warning, non-default hilang = korupsi.

## Batasan dan fixture

- Bukan paritas piksel Roblox: urutan grade, soft-knee bloom,
  FXAA 5-tap (bukan FXAA 3.11 penuh), poisson blur, dan radial
  SunRays adalah aproksimasi terdokumentasi. Efek di `Camera`,
  stacking beberapa efek sekelas, dan `Technology` Lighting
  tidak dimodelkan.
- MSAA canvas tidak berlaku untuk scene di RT (FXAA
  menggantikannya di standard/desktop); tepi geometri bisa
  berbeda dari jalur low.
- Fixture `test/fixtures/post-fidelity-bundle.json` (neon
  cyan/magenta/amber siang, kelima efek, exposure +0,3 stop);
  bukti piksel + benchmark per tier `npm run proof:post`
  (SwiftShader, bukan GPU asli). Di fixture ClockTime 14,5
  matahari di belakang kamera, jadi SunRays desktop terpilih
  tapi rays mati; proof menambah varian turunan terisolasi
  (Dot PR73 P3): DOF-only vs baseline semua-off (stddev tepi
  tower turun) dan SunRays-only ClockTime 17,5 kamera
  menghadap matahari vs baseline senja yang sama (probe jalur
  radial lebih terang), masing-masing label efek tepat satu
  + FXAA. Laporan proof mencetak label tiap asersi +
  `assertionCounts` lulus/total.
