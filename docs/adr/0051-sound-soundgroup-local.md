# ADR-0051: Sound + SoundGroup lokal spasial

Status: Diimplementasikan dan diuji lokal (slice14). Paritas Studio
PC, HRTF, dan latensi audio perangkat asli belum diverifikasi.

## Konteks

`Sound` sebelumnya stub Tier 2: `Play`/`Stop`/`Pause`/`Resume`
hanya tercatat di log, tidak ada audio, `IsLoaded` selalu false,
dan properti rolloff/group tidak ada di skema Luau. Exporter hanya
membawa lima properti Sound, `SoundGroup` tidak dikenal, dan
manifest `kind: sound` tidak divalidasi ekstensinya sehingga
`localPath` cloud bisa ter-fetch — melanggar aturan lokal-saja.

## Keputusan

1. **Registry audio terpisah** (`src/audio/sound.ts`, pola
   Effects/LocalMeshes): satu state per Sound, seed dari bundle,
   merge dirty per properti dari daftar `changed`, lifecycle
   ancestry (reparent masuk/keluar Workspace, destroy ancestor),
   accounting rendered/fallback/nonRendered tepat sekali per
   instance termasuk saat decode async gagal, dan statistik
   `localSoundsLoaded` + per-Sound gain/pan/jarak untuk
   capture/proof. `scene.ts` hanya mengintegrasikan accounting,
   warning, posisi part, ready, dirty, dan dispose.
2. **Manifest lokal-saja**: aset sound wajib `kind: sound` (bila
   ada) dan `localPath` relatif/same-origin `.wav`/`.mp3`/`.ogg`
   tanpa skema, `//`, backslash, segmen `..`, query, atau
   percent-escape. Validator semantik, exporter asset-map, dan
   registry menegakkan aturan yang sama; entri invalid/placeholder
   menjadi fallback + warning `sound-placeholder`, bukan crash dan
   bukan fetch cloud. Fetch hasil resolve wajib same-origin,
   tanpa redirect, cap 32 MB; buffer di-cache per URL, kegagalan
   decode tidak di-cache selamanya (`sound-load-failed`).
   Admission PCM decoded bounded 256 MiB (fix Dot PR #81):
   byte dihitung dari metadata nyata AudioBuffer
   (`length` x `numberOfChannels` x float32; loader inject tanpa
   metadata memakai estimasi stereo 48 kHz), total diturunkan
   dari buffer yang benar-benar ditahan cache + state dan
   didedupe per objek (buffer bersama dihitung sekali). Buffer
   idle tertua dievikt untuk memberi ruang (`unloaded`), buffer
   pinned (bermain/jeda/pending/frozen) tidak pernah dievikt —
   kandidat yang tidak muat bersama pinned ditolak fallback
   `sound-over-budget` tanpa di-cache dan boleh retry admission
   saat pinned berhenti, jadi retained tidak pernah melewati
   budget. Admission dinilai saat waiter load benar-benar jalan
   (fix Dot PR #81 loop2, tanpa memo keputusan): waiter tertunda
   yang tiba sesudah buffer dievikt wajib re-admit terhadap
   retained + pinned saat ini, bukan menghidupkan buffer evikt;
   buffer bersama yang masih ditahan diterima tanpa biaya
   tambahan. Statistik mengekspos `pcmBytes`/`pcmBudgetBytes`.
3. **WebAudio spasial deterministik**: satu BufferSource per Sound
   bermain -> GainNode (`Volume` x `SoundGroup.Volume` x rolloff)
   -> StereoPannerNode (pan = dot arah sumber dengan kanan kamera)
   -> master gain -> destination. Rolloff dihitung manual per
   `Enum.RollOffMode` (Inverse, Linear, LinearSquare,
   InverseTapered) dari jarak efektif (jarak x
   `SoundService.RolloffScale`, 0 = tanpa atenuasi) terhadap
   `RollOffMinDistance`/`RollOffMaxDistance`, bukan PannerNode/HRTF yang
   hasilnya beda antar-browser. Spasial bila rantai parent
   mencapai BasePart/Attachment/Model.PrimaryPart di Workspace;
   global (gain penuh, pan 0) di Workspace langsung, SoundService,
   PlayerGui/StarterGui, Players; di storage suara ditahan dengan
   niat Playing tersimpan sampai di-reparent masuk. Cap 64 sumber
   bersamaan (`sound-cap`, pending mulai saat slot bebas).
4. **Playback**: `Play`/`Stop`/`Pause`/`Resume` adalah perintah
   dirty eksplisit (key `changed` sendiri) di samping transisi
   `Playing`; `Looped` -> `source.loop`, `PlaybackSpeed` (pitch)
   -> `playbackRate` dengan rebase offset supaya posisi kontinu,
   `Volume`/group/rolloff dirty mengubah gain tanpa restart,
   `TimePosition` dirty = seek (restart source dari offset),
   baseline loop segar (seek/Play/load baru/Looped baru
   dinyalakan) menormalisasi offset looped modulo durasi +
   loopCount nol (fix Dot PR #81 loop2): seek melewati durasi
   mulai di posisi modulo tanpa DidLoop semu, batas berikutnya
   tepat satu DidLoop loopCount 1; resume/freeze mempertahankan
   timeline + loopCount. Identitas timeline DidLoop terpisah
   dari source fisik (fix Dot PR #81 loop3): freeze/unfreeze
   polos mempertahankan timeline sehingga DidLoop tertunda
   sebelum freeze tetap sah, sedangkan baseline segar
   (seek/restart/load/Looped baru) dan Pause/Stop/Playing=false
   mengganti timeline — DidLoop lama gugur termasuk seek/restart
   saat frozen tanpa source fisik, batas berikutnya tepat satu
   DidLoop loopCount 1. `SoundId` dirty memuat ulang dengan
   guard generasi — hasil basi dibuang, placeholder tampil
   selama loading/gagal. Pause
   menyimpan offset; Resume melanjutkan dari offset itu; Stop
   meng-nol-kan posisi. Event host `Loaded`/`Ended`/`DidLoop`
   diteruskan WorldBridge ke kedua konteks Luau tanpa dirty echo:
   `IsLoaded`/`TimeLength` mengikuti decode lokal, akhir playback
   meng-nol-kan `Playing`/`IsPaused`/`TimePosition` dan mem-fire
   `Ended`. Sinyal `Played`/`Paused`/`Resumed`/`Stopped` di-fire
   Luau saat perintah.
5. **Capture mute deterministik**: mode capture/proof memasang
   master gain nol (termasuk capture yang dipasang sebelum load
   bundle), statistik gain/pan tetap terhitung dari kamera
   capture, dan timeline logis dibekukan sinkron saat mute
   (fix Dot PR #81): source fisik berhenti dengan offset mentah
   + `loopCount` dipertahankan dan status tetap playing, suara
   yang mulai/termauat selama capture menjadi frozen tanpa
   source, slot cap frozen tetap terpesan. Posisi tidak maju dan
   tidak ada completion/`Ended` selama frozen walau transisi
   `suspend()` fisik belum settle dan clock konteks masih
   running; unmute memulai source lagi tepat dari offset beku.
   Suspend/resume fisik tetap diserialkan sebagai penghematan,
   bukan penentu posisi — proof tidak bergantung bunyi atau
   timing perangkat. Gameplay
   melepas kebijakan autoplay pada gesture pointer/keyboard
   pertama (`unlock`).
6. **Datamodel/exporter/studio/save-back**: kelas `SoundGroup`
   creatable, skema/default terverifikasi Lune `Instance.new`
   (Sound Volume 0,5, RollOffMode Inverse, min 10, max 10000;
   SoundGroup Volume 0,5; SoundService RolloffScale 1), enum
   `RollOffMode`/`ReverbType`, event Sound, dirty spec `Sound`
   datar. Exporter membawa allowlist penuh Sound/SoundGroup/
   SoundService dan Ref `SoundGroup`; Studio bisa membuat
   Sound/SoundGroup; save-back Rojo membawa default penuh.

## Bukti

- `test/sound-local.test.ts` (15 tes): rumus rolloff empat mode +
  pan, accounting fixture + gain/pan spasial kiri/kanan + global +
  mute capture, header WAV fixture nyata, manifest
  cloud/traversal/ekstensi ditolak validator + registry tanpa
  load, dirty Play/Pause/Resume/Stop + volume/pitch/loop/seek/
  group, lifecycle storage->Workspace->storage + destroy ancestor,
  admission PCM aktual/bersama-sekali/pinned-bounded/eviksi
  idle/retry + waiter tertunda re-admit sesudah eviksi, seek
  looped melewati durasi tanpa DidLoop semu lalu satu batas,
  DidLoop basi gugur oleh seek/restart frozen lalu satu batas,
  capture freeze logis dengan suspend+resume
  tertunda (posisi beku, tanpa completion, seek saat frozen,
  loopCount bertahan), Studio create, end-to-end Luau
  `Play`/`Pause`/`Resume`/`Stop` +
  `Instance.new` SoundGroup/Sound -> WorldBridge -> renderer +
  event Loaded host, dan round-trip save-back Rojo+Lune fixture.
- Exporter Lune kasus I: properti non-default Sound/SoundGroup/
  SoundService, Ref SoundGroup, asset-map `.wav` lokal valid,
  ekstensi salah ditolak placeholder, tanpa warning
  cut-list/unknown.
- `npm run proof:sound-local`: 6/6 assertion PASS (loaded 4 -> 0
  kontrol placeholder, playing 3 -> 0, capture mute + konteks
  suspended, kiri Inverse+group gain 0,269 pan -0,673, kanan
  Linear pitch 1,5 pan 0,414, global gain 0,25 pan 0). Benchmark
  SwiftShader 960x640 standard: median 1,3 FPS, 12 sampel, 4 draw
  call — bukan GPU asli dan bukan latensi audio. Proof dari
  working tree dengan symlink `node_modules`: mode
  `build-working-tree-unverified`.
- Full suite dan build produksi: lihat CHANGELOG slice14.

## Batasan

- Pan stereo + gain rolloff, bukan HRTF/PannerNode; tidak ada
  oklusi, doppler, reverb (`AmbientReverb` tersimpan, tidak
  diterapkan), atau `PlaybackRegion`/`LoopRegion`.
- `TimePosition` Luau tidak maju sendiri selama bermain; posisi
  hidup ada di statistik host, Luau menerima update saat
  seek/stop/ended.
- AudioContext butuh gesture pengguna di browser; sebelum itu
  konteks suspended dan suara mulai terjadwal tanpa bunyi.
- Paritas Studio PC dan perangkat audio asli belum diverifikasi.
