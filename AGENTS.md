# AGENTS.md — rbxl-playtest-web

Aturan kerja agent di repo ini. PRD: `docs/PRD.md`, task plan:
`docs/TASKS.md`, kontrak API: `docs/API-CONTRACT.md`.

## Three.js (wajib)

- **Pin `three@0.187.0`** (r187) persis — jangan `latest`/range longgar.
  Saran "pakai versi terbaru" di llms.txt tidak mengalahkan pin ini;
  upgrade versi hanya lewat PR tersendiri yang disetujui, dengan
  catatan perubahan API.
- **Rujuk https://threejs.org/docs/llms.txt sebelum menulis/mengubah
  kode Three.js.** Itu instruksi resmi Three.js untuk AI; API Three.js
  berubah cepat antar-rilis dan ingatan model sering tertinggal
  (version drift).
- **Import map / ES module**, bukan script tag lama. Dilarang pola
  lama r128: global `THREE` dari script tag, `three.min.js`
  non-module, contoh StackOverflow lama tanpa cek versi.
  `import * as THREE from 'three'` tetap valid — itu binding lokal
  modul, bukan global.
- **`WebGLRenderer` adalah default.** WebGPU hanya bila ada kebutuhan
  nyata (mis. TSL) yang dicatat di ADR — bukan karena lebih baru.
- Addons dari `three/addons/` sesuai versi ter-pin yang sama.

## Umum

- Satu task = satu branch = satu PR; CI hijau + review Dot ≥90 +
  approval Rizky sebelum merge; merge commit saja.
- Player read-only: jangan tambah multiplayer, fetch aset cloud,
  cookie Roblox, atau parse `.rbxl` di browser (cut list PRD §3;
  masuk hanya lewat ADR + approval Rizky). Jalur edit/save-back
  hanya Studio S1–S4 (ADR-0023..0026): file-first lokal
  Rojo+Lune, verifikasi round-trip, tanpa auto-publish.
- Script game Luau tidak boleh punya cabang khusus web; paritas
  Studio PC adalah gate akhir.
- Tier 1 di `docs/API-CONTRACT.md` berstatus TARGET sampai tes
  semantiknya lulus; jangan klaim didukung sebelum terbukti.
