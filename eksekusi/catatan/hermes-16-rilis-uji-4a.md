# Hermes 16 · Rilis audit WooWa, lalu uji internal 4a

Singkat dan mekanis. Ambil berkas ini dan `eksekusi/catatan/woowa-uji-4a.md` dari GitHub branch `main-g5fjx8`. Laporan tanpa kunci, nomor, nama, isi pesan. Tanpa push branch.

## A. Rilis (sekarang, tanpa kirim WA)
1. `bash deploy/scripts/rilis-produksi.sh <HASH dari pemilik>`. Berhenti bila bukan BERHASIL.
2. `./scripts/cek-produksi.sh`: tidak ada GAGAL, `woowa: mode=baca saja`, baris egress memuat `worker-woowa lewat proksi LULUS` bila batas-egress terpasang.
3. Laporkan ke pemilik: RINGKASAN rilis + 3 baris cek di atas. Selesai, tunggu.

## B. Uji internal 4a (HANYA setelah pemilik menulis "mulai 4a", jam 09.00–18.00 WIB)
1. Pemilik mengirim API key WooWa langsung ke Hermes. Jangan tulis ulang di laporan.
2. Kerjakan runbook `woowa-uji-4a.md` bagian 3 persis (cek 0,0,0 dulu; salin env sebelum; isi kunci lewat prompt tersembunyi). Bila batas-egress terpasang, tambah `notifapi.com` ke `EGRESS_HOSTS_TAMBAHAN`.
3. Kabari pemilik "siap uji", lalu tunggu pemilik menjalankan bagian 4 di aplikasi.
4. Setelah pemilik bilang "uji selesai": jalankan bagian 5 (4 kueri), lalu SELALU bagian 6 (matikan lagi, cek `false,`).
5. Laporan ke pemilik maksimal 20 baris: keluaran 4 kueri bagian 5 (sudah tersamar), hasil cek-produksi akhir, baris `false,`.
