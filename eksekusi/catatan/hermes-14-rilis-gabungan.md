# Hermes 14 · Rilis gabungan: perbaikan alarm + nomor HP + WooWa baca saja

Singkat dan mekanis. Ambil berkas ini dari GitHub branch `main-g5fjx8`. Jangan kirim pesan WhatsApp. Jangan isi `WOOWA_API_KEY`. `WOOWA_SEND_ENABLED` tetap `false`.

1. Rilis: `bash deploy/scripts/rilis-produksi.sh <HASH dari pemilik>` (migrasi baru 1250). Berhenti bila bukan BERHASIL atau cek5 BERUBAH.
2. Alarm backup (baca saja): `$DC exec -T db psql -U postgres -d ngajigaes_prod -c "select at, kind, detail from alert_events where alert_key='umum:backup' order by id desc limit 6"` (sesuaikan nama layanan/db dengan README bagian 8 bila beda).
3. Nomor HP pelanggan, `$EG` dari README bagian 8c:
   `$EG exec -T worker npm run --silent scalev:nomor -- --api --sejak=2026-12-01`
   Bila "nomor valid" 0: lewati langkah ini, laporkan baris "nama bidang nomor terlihat". Bila valid > 0: ulangi dengan `--terapkan`.
4. WooWa baca saja: jalankan `deploy/README-produksi.md` bagian "Fase 4a WooWa baca saja" apa adanya. Kirim URL webhook **langsung ke pemilik** saja, jangan di repo, laporan, atau chat Claude.
5. `bash deploy/scripts/cek-produksi.sh`: tanpa GAGAL, mode WooWa `baca saja`, baris "backup di worker".
6. Besok setelah 02.30 WIB (run harian): `$DC exec -T worker npm run ops:selisih` lalu kirim keluarannya ke pemilik (ID order Scalev boleh, tanpa nama/nomor).

Laporan ke pemilik (maksimal 15 baris, tanpa token, nomor, nama): RINGKASAN rilis; 6 baris alert_events (waktu, kind); angka scalev:nomor; uji token WooWa salah/benar; baris mode WooWa dan "backup di worker"; "URL webhook sudah dikirim ke pemilik". Tanpa push branch.
