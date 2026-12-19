# ADR-0059: TweenService paritas (GetValue, Delayed, validasi)

Status: Diimplementasikan dan diuji lokal (slice22). Paritas
Studio PC belum diverifikasi.

## Konteks

TweenService dasar sudah ada sejak T08 (`Create` +
`Play`/`Pause`/`Cancel`/`Completed`/`PlaybackState`, goal
number/Vector3/Vector2/CFrame/Color3/UDim/UDim2, easing
subset, konflik property sama, destroy cancel). Gap paritas
yang tersisa untuk pola script Roblox umum:

- `TweenService:GetValue(alpha, easingStyle,
  easingDirection)` belum ada (Tier 3).
- `PlaybackState.Delayed` tidak pernah dipakai: tween
  ber-`DelayTime` langsung berstatus `Playing`, jadi
  script tidak bisa membedakan masa delay dari masa
  interpolasi.
- `TweenInfo.new` menerima time/delay negatif, NaN/inf,
  repeatCount non-integer/<-1, reverses non-boolean;
  goal number NaN/inf lolos ke interpolasi.
- Tween bukan Instance: `ClassName`/`Name`/`IsA`/
  `Destroy` tidak ada.
- Goal `Rect` (mis. `SliceCenter`) dan `NumberRange`
  (mis. `ParticleEmitter.Lifetime`) ditolak padahal
  datatype-nya sudah ada.

## Keputusan

1. **GetValue**: alpha harus number finite (di-clamp
   0..1), easingStyle/easingDirection harus EnumItem
   yang benar; hasil dari kurva easing yang sama dengan
   tween (`easeAlpha`), jadi GetValue dan tween tidak
   bisa divergen.
2. **Delayed**: `Play` dengan `DelayTime > 0` masuk
   status `Delayed` sampai delay habis, lalu `Playing`.
   Kontrak teruji slice22: `Pause` saat `Delayed`
   adalah no-op — status tetap `Delayed` dan countdown
   delay terus berjalan sampai masuk `Playing` (Pause
   tidak menahan/membekukan sisa delay, dan `Play`
   saat `Delayed` juga no-op). `Pause` hanya berlaku
   dari `Playing` (-> `Paused`, `Play` resume ke
   `Playing`). `Cancel` berlaku dari
   Begin/Delayed/Playing/Paused. Konflik property sama
   juga membatalkan tween lama yang masih `Delayed`.
   Perilaku Pause-saat-Delayed ini kontrak lokal yang
   diuji di repo, belum diverifikasi terhadap Studio
   PC (lihat Batasan).
3. **Validasi fail-loud**: `TweenInfo.new` menolak time
   negatif/NaN/inf, delayTime negatif/NaN/inf,
   repeatCount non-integer/<-1/inf, reverses
   non-boolean. Goal number NaN/inf ditolak di
   `Create`. Ini lebih ketat dari Roblox (yang
   meng-clamp sebagian), mengikuti pola repo
   fail-loud daripada diam-diam salah.
4. **Identitas Tween**: `ClassName`/`Name` = "Tween",
   `IsA("Tween"/"TweenBase"/"Instance"/"Object")`
   true (selain itu false), `Destroy()` idempoten:
   membatalkan tween aktif (Completed `Cancelled`
   fire sekali ke listener yang ada), lalu
   men-disconnect semua koneksi pada signal Completed
   yang sama — objek signal dipertahankan (identitas
   `t.Completed` tidak berubah, tidak diganti signal
   baru), `Play` sesudah Destroy error jelas.
5. **Goal Rect + NumberRange**: `lerpTyped` mendukung
   keduanya komponen-per-komponen; `Create` menerima
   goal Rect/NumberRange bila property sekarang
   bertipe sama.

## Bukti

- `test/tween-service.test.ts` (8 tes): GetValue
  Linear/Quad In/Out/InOut + clamp + validasi enum/
  alpha; Delayed -> Pause no-op -> Playing -> Completed nilai akhir persis; validasi
  TweenInfo (6 kasus buruk) + goal inf ditolak;
  identitas Tween (termasuk `IsA("TweenBase")`) +
  Destroy idempoten (signal Completed yang sama
  dipertahankan, koneksinya ter-disconnect, Cancelled
  fire sekali) + Play sesudah Destroy error; goal
  Rect/NumberRange nilai tengah
  dan akhir persis; konflik membatalkan tween Delayed.
- Tes lama T08 (`test/world-bridge.test.ts`) tetap
  hijau: interpolasi, konflik, destroy instance.
- `npm run proof:tween`: fixture tiga pad
  (Position Quad-Out, Color+Transparency Linear,
  Position Back-Out ber-DelayTime) vs kontrol tanpa
  script; screenshot diinspeksi visual. Benchmark
  SwiftShader, bukan GPU asli.

## Batasan

- Kurva easing adalah aproksimasi standar
  (Back/Elastic/Bounce parameter umum), belum
  diverifikasi angka-per-angka terhadap Studio PC.
- CFrame tetap nlerp (ADR-0008), bukan slerp.
- Tween tidak masuk DataModel tree (tidak bisa
  di-Parent/Clone); hanya identitas + Destroy.
- Validasi TweenInfo lebih ketat dari Roblox
  (error, bukan clamp) — script yang mengandalkan
  clamp negatif akan error jelas.
- Paritas Studio PC dan FPS GPU asli belum
  diverifikasi; gate PC tetap akhir. Khususnya
  kontrak Pause-saat-Delayed no-op (countdown jalan)
  dan Destroy mempertahankan signal Completed adalah
  kontrak lokal teruji slice22, bukan klaim perilaku
  Studio yang sudah diverifikasi.
