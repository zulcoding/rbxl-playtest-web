# ADR-0060: GuiService/ScreenInsets untuk HUD Desa gate71

Status: Diimplementasikan dan diuji lokal (slice23, rebase
PR #72 ke main sesudah slice22). Paritas Studio PC belum
diverifikasi; publish Desa tetap HOLD.

## Konteks

PR #72 (head `0f415bc`, base lama) membawa fix HUD Desa
gate71 Tugas pill, tapi konflik dengan main yang sudah maju
(slice11–22) dan tidak pernah merge. Di main, `Enum.
ScrollingDirection` + `ScrollingFrame.ScrollingDirection`
sudah ada sejak ADR-0054, jadi bagian itu tidak diduplikat.
Yang masih hilang di main:

- Service `GuiService` (`GetGuiInset`) — Tier 3.
- `Enum.ScreenInsets` + `ScreenGui.ScreenInsets`.
- Coupling `IgnoreGuiInset` <-> `ScreenInsets`.
- `Camera:GetPropertyChangedSignal("ViewportSize")`.

## Keputusan

- Cherry-pick 6 commit PR #72 ke main `ede6033`, resolusi
  konflik union: daftar service (ContextActionService +
  PathfindingService + GuiService) dan blok commit atomik
  `setPropertyValue` (alias BodyColors ADR/PR75 dan coupling
  ScreenGui sama-sama dipertahankan; coupling ditulis +
  dirty/replikasi sebelum sinyal apa pun, urutan fire:
  kunci tertulis lalu kunci coupled).
- `GuiService:GetGuiInset()` mengembalikan dua Vector2 nol:
  host GUI RoPlay sudah di bawah topbar host, jadi inset
  Luau nol adalah nilai jujur lokal, bukan klaim inset
  perangkat Studio.
- Coupling: menulis `IgnoreGuiInset` menyesuaikan
  `ScreenInsets` (true -> DeviceSafeInsets, false ->
  CoreUISafeInsets) dan sebaliknya, kecuali `ScreenInsets.
  None` yang tidak di-coupling. Listener selalu melihat
  pasangan konsisten karena kedua nilai ter-commit sebelum
  notifikasi pertama.
- Menulis EnumItem salah jenis ke `ScreenGui.ScreenInsets`
  (mis. `Enum.ScrollingDirection.X`) error sebelum
  mutasi/dirty/replikasi/sinyal; pasangan coupling dan
  listener tidak berubah (Dot PR90 turn1 P2). `None`
  ter-pin dua arah: masuk dari Core/false maupun
  Device/true, keluar ke Device/true maupun Core/false,
  toggle `IgnoreGuiInset` saat `None` tidak meng-coupling.
- Duplikat enum/property ScrollingDirection dari PR #72
  dibuang; definisi ADR-0054 di main yang berlaku (nilai
  sama X=1/Y=2/XY=4, default XY).

## Bukti

- `test/gate71-desa.test.ts`: fixture payload Desa
  gate55+64+66+71, pill minimized -> expand -> Kecilkan ->
  minimized, telemetry Tier 3 kosong.
- `test/t11-api.test.ts`: coupling dua arah, urutan
  notifikasi, kedua listener sebelum assignment pertama,
  GetGuiInset, ViewportSize signal.

## Batasan

Kontrak lokal teruji, bukan klaim perilaku Studio
terverifikasi. Inset perangkat nyata, safe-area HP, dan
paritas Studio PC belum diverifikasi.
