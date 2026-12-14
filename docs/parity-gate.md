# Parity gate Studio PC (T13, issue #20)

Gate akhir sebelum percaya hasil RoPlay: file yang sama harus
berperilaku sama di Roblox Studio PC. RoPlay adalah alat iterasi
cepat internal; Studio PC tetap sumber kebenaran.

## Cara menjalankan

1. Ambil file `.rbxl`/`.rbxlx` yang sama persis untuk kedua sisi.
   Catat hash-nya (mis. `sha256sum game.rbxl`) — bundle RoPlay
   dari exporter Lune/server bundle file itu, Studio membuka
   file itu juga. Beda file = gate tidak valid.
2. RoPlay: buka player (`?place=<Nama>` dari bundle server atau
   `?bundle=<url lokal>`), tekan **F2** untuk konsol diagnostik.
   Checklist parity di konsol tersimpan per bundleId.
3. Studio PC: buka file yang sama, Play, lalu centang item
   checklist satu per satu sambil membandingkan.

## Checklist

- [ ] File identik (hash sama) di RoPlay dan Studio PC.
- [ ] Spawn di titik sama, grounded, tidak tembus lantai.
- [ ] Jalan/lompat/tangga/slope terasa sama
      (WalkSpeed 16, Gravity 196.2, JumpHeight 7.2).
- [ ] Quest utama selesai tanpa ubah script
      (prompt -> state berubah, mis. carrying 0 -> 1).
- [ ] HUD/title/tombol terbaca dan bisa diklik, tidak saling tutup.
- [ ] NPC/prompt bergerak dan terpicu di spot yang sama.
- [ ] Telemetry tier3 di konsol (F2) kosong, atau semua tercatat
      sebagai gap yang disengaja di `docs/API-CONTRACT.md`.
- [ ] Screenshot spot sama (spawn/warung/jembatan) dibandingkan
      sisi player vs PC.

## Aturan keputusan

- Item quest/physics/spawn gagal = **gate gagal**, perbaiki
  player (atau catat ADR), jangan ubah script game supaya lolos.
- Beda kosmetik (material/shadow/LOD) boleh selama bentuk/siluet
  objek sama — itu degradasi kualitas yang diizinkan.
- API tier3 yang menyentuh hasil quest = gate gagal; tier2 stub
  yang tercatat dan tidak mengubah hasil = lolos dengan catatan.
- Hot-reload: edit file source saat `?place=` aktif harus
  reload < 15 detik (verdict tampil di konsol F2).
