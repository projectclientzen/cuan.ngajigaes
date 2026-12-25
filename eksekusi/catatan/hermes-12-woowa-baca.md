# Hermes 12 · WooWa tahap 1 baca saja + nomor HP pelanggan

Singkat dan mekanis. Jangan kirim pesan WhatsApp apa pun. Jangan isi `WOOWA_API_KEY`. `WOOWA_SEND_ENABLED` tetap `false`.

1. Rilis: `bash deploy/scripts/rilis-produksi.sh <HASH dari pemilik>` (migrasi baru 1250). Berhenti bila bukan BERHASIL atau cek5 BERUBAH.
2. Nomor HP pelanggan, dengan `$EG` dari README-produksi bagian 8c:
   `$EG exec -T worker npm run --silent scalev:nomor -- --api --sejak=2026-12-01`
   Bila "nomor valid" 0: BERHENTI langkah ini, laporkan baris "nama bidang nomor terlihat", lanjut ke langkah 3.
   Bila valid > 0: ulangi dengan `--terapkan` di akhir.
3. Jalankan `deploy/README-produksi.md` bagian "Fase 4a WooWa baca saja" apa adanya (token acak, `WOOWA_WEBHOOK_TOKEN`, `WOOWA_WEBHOOK_STORE`, mulai ulang, uji 404/200).
4. Kirim URL webhook **langsung ke pemilik** saja. Jangan tulis URL atau token di repo, laporan, atau chat Claude.
5. `bash deploy/scripts/cek-produksi.sh`: mode WooWa harus `baca saja`, tanpa GAGAL.

Laporan ke pemilik (maksimal 12 baris, tanpa token, nomor, nama): RINGKASAN rilis; baris angka scalev:nomor (kering dan terapkan) termasuk "nama bidang nomor terlihat"; hasil uji token salah dan benar; baris mode WooWa; "URL webhook sudah dikirim ke pemilik". Tanpa push branch.
