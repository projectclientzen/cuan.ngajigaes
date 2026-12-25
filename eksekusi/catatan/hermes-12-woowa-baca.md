# Hermes 12 · WooWa tahap 1 baca saja

Singkat dan mekanis. Jangan kirim pesan WhatsApp apa pun. Jangan isi `WOOWA_API_KEY`. `WOOWA_SEND_ENABLED` tetap `false`.

1. Rilis: `bash deploy/scripts/rilis-produksi.sh <HASH dari pemilik>`. Berhenti bila bukan BERHASIL atau cek5 BERUBAH.
2. Jalankan `deploy/README-produksi.md` bagian "Fase 4a WooWa baca saja" apa adanya (token acak, `WOOWA_WEBHOOK_TOKEN`, `WOOWA_WEBHOOK_STORE`, mulai ulang, uji 404/200).
3. Kirim URL webhook **langsung ke pemilik** saja. Jangan tulis URL atau token di repo, laporan, atau chat Claude.
4. `bash deploy/scripts/cek-produksi.sh`: mode WooWa harus `baca saja`, tanpa GAGAL.

Laporan ke pemilik (maksimal 10 baris, tanpa token, nomor, nama): RINGKASAN rilis, hasil uji token salah dan benar, baris mode WooWa dari cek-produksi, dan "URL webhook sudah dikirim ke pemilik".
Tanpa push branch.
