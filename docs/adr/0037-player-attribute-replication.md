# ADR-0037: Replikasi Atribut Player Server → Client

**Status:** Diimplementasikan. Ditemukan oleh Ragunan HUD+prompt
proof run pertama (2026-12-15): atribut server `RagunanStamps`
0→1 dan prompt dispatch tepat, tetapi counter HUD client tetap
`Cap Kandang 0/18` — judge `hud-sync` FAIL.

## Konteks

Replikasi V9 mengecualikan record Player (id sama di kedua
konteks, disinkronkan host terpisah). Di Roblox, atribut Player
yang di-set server tereplikasi ke client pemiliknya, dan HUD
client lazim membaca `LocalPlayer:GetAttribute(...)` +
`GetAttributeChangedSignal`. Tanpa itu, gameplay server-authoritative
dengan HUD client tidak pernah sinkron di RoPlay.

## Keputusan

Drain replikasi server mengirim entry delta khusus untuk record
Player: hanya `attributes` yang berubah (nilai akhir, `__nil`
untuk hapus), tanpa create/props/name/parent/tag/remove.
Client menerapkan ke record LocalPlayer ber-id sama dan
menembakkan `AttributeChanged` + sinyal per-atribut seperti
mutasi lokal. Subtree Player/Character selain PlayerGui tetap
tidak tereplikasi.

## Batasan

- Single-player: hanya LocalPlayer sendiri; tidak ada replikasi
  atribut pemain lain (tidak ada pemain lain).
- Atribut yang di-set client tidak dikirim ke server (semantik
  Roblox: perubahan client tidak tereplikasi naik).
