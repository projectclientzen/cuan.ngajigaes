# Hermes 15 · Rilis parser WooWa

Singkat dan mekanis. Ambil berkas ini dari GitHub branch `main-g5fjx8`. Jangan kirim pesan WhatsApp. Pengaturan WooWa (token, kirim mati) tidak diubah.

1. Rilis: `bash deploy/scripts/rilis-produksi.sh <HASH dari pemilik>` (migrasi baru 1270). Berhenti bila bukan BERHASIL atau cek5 BERUBAH.
2. Tunggu pemilik bilang "pesan uji sudah dikirim" (WA dari nomor yang TIDAK tersimpan di kontak HP nomor utama).
3. `$DC exec -T worker npm run --silent woowa:bentuk -- --hari 1` lalu kirim keluarannya apa adanya ke pemilik (sudah tersamar), maksimal 30 baris. Tanpa push branch.
