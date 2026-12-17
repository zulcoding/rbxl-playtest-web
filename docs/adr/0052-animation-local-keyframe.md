# ADR-0052: Animation + Animator keyframe lokal

Status: Diimplementasikan dan diuji lokal (slice15). Paritas Studio
PC dan timing animasi Roblox asli belum diverifikasi.

## Konteks

`Animation`/`Animator` sebelumnya Tier 2: tidak menganimasi, `Play`
hanya tercatat log. Rig R6/R15 hanya pose prosedural idle/walk/jump,
exporter tidak mengenal kelas animasi, dan manifest tidak punya
kind animasi sehingga `AnimationId` cloud berisiko ter-fetch —
melanggar aturan lokal-saja.

## Keputusan

1. **Registry animasi terpisah** (`src/animation/animation.ts`, pola
   Sound/Effects): seed node dari bundle, merge dirty per properti
   dari daftar `changed`, lifecycle ancestry (reparent Animator
   masuk/keluar Workspace, destroy Animator/Humanoid/ancestor),
   accounting `Animation` rendered/fallback tepat sekali termasuk
   load async gagal, kelas `Animator`/`AnimationController`/
   `AnimationTrack`/`KeyframeSequence`/`Keyframe`/`Pose`/
   `KeyframeMarker` nonRendered dikenal, statistik
   `localAnimationsLoaded` + per-track/per-rig pose untuk
   capture/proof. `scene.ts` hanya mengintegrasikan accounting,
   warning, resolusi rig, ready, dirty, dan dispose.
2. **Dua sumber klip lokal saja**:
   - `Animation.AnimationId` -> aset manifest `kind: "animation"`
     dengan `localPath` relatif/same-origin `.json` (dokumen
     KeyframeSequence lokal: `loop`, `priority`,
     `authoredHipHeight`, `keyframes[]` berisi `time`, `name`,
     `markers[]`, `poses[]` berisi `name`, `cframe`
     position+rotation atau quaternion, `weight`, `easingStyle`,
     `easingDirection`, `children[]` bersarang diratakan).
     AnimationId cloud/tanpa aset lokal/invalid menjadi
     placeholder + warning `animation-placeholder`, tidak pernah
     di-fetch dari cloud. Validator semantik, skema bundle,
     exporter asset-map, dan registry menegakkan aturan yang sama;
     fetch same-origin tanpa redirect, cap 4 MiB, cache per URL,
     kegagalan parse `animation-load-failed`.
   - `KeyframeSequence` instance authored/runtime
     (`Keyframe > Pose/KeyframeMarker`, Pose boleh bersarang)
     dimuat lewat `Animator:LoadAnimation(keyframeSequence)`.
     Ini ekstensi lokal yang jujur: di Studio klip yang sama
     biasanya di-upload lalu dirujuk `AnimationId`.
3. **Sampling + blend deterministik**: per nama pose interpolasi
   antar keyframe yang memuatnya (tahan di ujung), easing pose
   tujuan (`Linear`/`Constant`/`Cubic`/`CubicV2`/`Elastic`/
   `Bounce` x `In`/`Out`/`InOut`), quaternion slerp + posisi lerp
   + weight lerp. Track diurutkan `Enum.AnimationPriority`
   (Core<Idle<Movement<Action<Action2<Action3<Action4; Core terendah) lalu urutan
   load; prioritas tinggi menimpa sebanding faktor
   `clamp(weightCurrent) x clamp(poseWeight)`, coverage gabungan
   `1 - prod(1 - faktor)` menentukan seberapa penuh pose track
   menggantikan pose prosedural rig. Mapping R6<->R15: pose R6
   `Torso`/`LeftArm`/`RightArm`/`LeftLeg`/`RightLeg` ke segmen
   atas R15; rantai R15 Upper+Lower+Hand/Foot dikomposisikan jadi
   satu anggota R6 bila pose R6 langsung tidak ada. Pose
   `HumanoidRootPart` diabaikan (root digerakkan controller/anchor).
4. **Playback**: `Play(fadeTime=0.1, weight=1, speed=1)`,
   `Stop(fadeTime=0.1)`, `AdjustSpeed` (clamp -10..10, 0 = beku,
   negatif = reverse), `AdjustWeight(weight, fadeTime)`, seek
   `TimePosition`, `Looped`/`Priority` writable, fade weight
   linear deterministik. Loop wrap maju/mundur mem-fire `DidLoop`,
   non-loop mencapai ujung mem-fire `Ended`, keyframe/marker yang
   terlewati (termasuk segmen wrap) mem-fire `KeyframeReached`/
   sinyal `GetMarkerReachedSignal(name)` dengan value, `Stopped`
   di-fire host saat fade selesai, `Played` + `AnimationPlayed`
   lokal saat `Play`, `AnimationStopped` saat berhenti. Waktu
   hanya maju dari render loop; capture/proof beku kecuali
   `advanceCapture()` tepat sekali 0,5 detik (render sebelum
   script LoadAnimation+Play ter-flush tidak mengonsumsi jatah).
   Track hanya maju/berpose bila Animator descendant Workspace
   atau karakter lokal; di storage niat Playing ditahan.
   Keyframe/marker batas awal sesi Play tidak fire saat held:
   ditunda sebagai satu entry niat per sesi — awal klip, ujung
   klip (reverse start), atau detik eksplisit di tengah —
   bukan detik klip saat Play (Play berulang tidak menumpuk,
   termasuk klip yang selesai load atau di-swap sebelum
   eligible). Saat fire, niat resolve ke posisi klip aktual
   dan posisi track dipindah ke sana, jadi swap ke klip
   berdurasi beda saat held tidak fire marker basi di detik
   klip lama dan reverse mulai dari ujung klip baru. Fire
   tepat sekali saat Animator eligible (reparent ancestor satu
   entry pun, load selesai sesudah masuk, atau tick advance
   pertama), dan dibatalkan Stop/Seek/sesi Play baru. Cap 256
   track bersamaan (`animation-cap`).
5. **Track logis server+client**: AnimationTrack tidak ber-Parent;
   dirty membawa `animatorId`/`sourceId`/`sourceKind`/`ordinal`
   (urutan load per Animator+sumber). LoadAnimation pertama untuk
   sumber yang sama pada Animator yang sama di server dan client
   adalah satu track host (tidak double-blend); event host
   diteruskan WorldBridge ke kedua record Luau-nya, event basi
   difilter generasi Play/Stop/Seek. `Length`/`IsPlaying`/
   `WeightCurrent` read-only untuk script, disinkronkan host
   (berkala 0,25 detik + tiap perintah/event); `TimePosition` dan
   `WeightCurrent` Luau diekstrapolasi dari sinkronisasi terakhir.
6. **Datamodel/exporter/Studio/save-back**: kelas + enum
   `AnimationPriority`/`PoseEasingStyle`/`PoseEasingDirection`
   dengan default terverifikasi Lune `Instance.new`
   (KeyframeSequence `Loop=true`, `Priority=Action`,
   `AuthoredHipHeight=2`; Pose `Weight=1`, Linear/In).
   `Humanoid:LoadAnimation` dan `AnimationController:LoadAnimation`
   mendelegasikan ke Animator anak (dibuat bila belum ada),
   `GetPlayingAnimationTracks`, `GetAnimationTrackByName`,
   `GetTimeOfKeyframe` (KeyframeSequence lokal),
   `KeyframeSequence:GetKeyframes/AddKeyframe/RemoveKeyframe`,
   `Keyframe:AddMarker/GetMarkers/RemoveMarker`. Exporter
   allowlist Animation/KeyframeSequence/Keyframe/Pose/
   KeyframeMarker + `AnimationId` ke manifest kind animation,
   Studio create tujuh kelas, save-back Rojo default yang sama.
   Catatan: chunk bootstrap Luau di batas local — antrean MoveTo
   digabung jadi satu local `moveState` untuk slot `animationApi`.

## Bukti

- `test/animation-local.test.ts`: 18 tes (parser/easing/sampling/
  blend/mapping, fixture accounting + cache, manifest
  cloud/traversal/ekstensi ditolak, dirty
  Play/loop/marker/keyframe/seek/reverse/stop-fade/ended, capture
  advance deterministik, lifecycle reparent/destroy, batas awal
  held ditunda satu entry dan fire sekali saat reparent masuk
  (termasuk load selesai saat held, reverse start, seek batal,
  swap klip sebelum eligible, reverse held swap durasi beda
  dua arah resolve ujung aktual tepat sekali tanpa marker
  basi), Studio
  create, save-back Rojo+Lune round-trip, end-to-end Luau
  Animation/Animator/Track/KS runtime -> WorldBridge -> pose rig
  R6+R15 + event marker).
- Exporter Lune kasus J: Animation/KS/Keyframe/Pose/Marker +
  asset-map `.json` valid/ekstensi salah placeholder, semua PASS.
- `npm run proof:animation-local`: 6/6 assertion PASS (klip
  manifest termuat + bermain vs kontrol placeholder, capture
  advance tepat 0,5 detik, pose R6 RightArm rotationX -2,4 vs
  kontrol netral, pose R15 RightUpperArm -1,8 dari KS authored,
  priority/loop/speed, tanpa script error), benchmark
  SwiftShader median 1,3 FPS / 37 draw calls (bukan GPU asli),
  screenshot overview + no-local diperiksa visual.
- Full suite 46 file / 940 tes PASS; `npm run build` PASS.

## Batasan

- `AnimationId` cloud tidak di-fetch; klip harus disediakan lokal
  sebagai JSON manifest atau KeyframeSequence instance.
- `LoadAnimation(KeyframeSequence)` ekstensi lokal, bukan API
  Studio; `GetTimeOfKeyframe` hanya untuk sumber KS lokal.
- Pose hanya rig prosedural R6/R15 (NPC authored/runtime + player);
  model custom non-rig tidak berpose. Tidak ada IK, facial
  animation, AnimationClipProvider, curve editor, layered
  clothing deformation, atau replikasi Motor6D Transform ke part
  proxy individual. Pose `HumanoidRootPart` diabaikan.
- `TimePosition`/`WeightCurrent` Luau ekstrapolasi dari
  sinkronisasi host berkala, bukan query host sinkron.
- Paritas Studio PC (pose, timing, easing persis Roblox) belum
  diverifikasi; gate PC tetap akhir.
