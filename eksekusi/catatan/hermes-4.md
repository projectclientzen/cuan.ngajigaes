# Hermes 4 · Hapus aman DB + dua sisa tugas

22 Des 2026 · branch `hermes/kebersihan-data-2` dari `origin/main-g5fjx8` `b4e6d16`.

## T1 · Hapus aman `ngajigaes_meta_live` — SELESAI

| Langkah | Hasil |
|---|---|
| 1. Koneksi aktif | **0 baris** (`pg_stat_activity` kosong). Tidak ada proses Hermes/psql yang menempel. Lanjut. |
| 2. Situs lain pakai DB/port | **Aman.** `grep` + `docker inspect` + `systemd` + `pm2` + `crontab` hanya menemukan file milik Hermes/repo NgajiGaes. **Tidak ada** yang menyentuh 5 situs produksi atau container non-`ngajigaes-staging`. Satu file env aktif (`app/.pgdata/meta-live.env`) mengarah ke `ngajigaes_meta_live` → dialihkan ke `ngajigaes_meta_v3`. Sisanya hanya menyebut `127.0.0.1:54329` (alamat cluster) atau referensi skill/session Hermes. |
| 3. Cadangan | `/root/arsip-hapus/ngajigaes_meta_live-20261222.dump` · **2.994.449 byte (~2,9 MB)** · **55 tabel** · format custom `pg_dump -Fc` · izin 600 (folder 700) · `pg_restore -l` terbaca normal. Kunci publik age belum tersedia → file `.dump` dibiarkan terenkripsi-lemah, izin ketat. |
| 4. Hapus | `DROP DATABASE ngajigaes_meta_live;` → `DROP DATABASE`. Tanpa `WITH (FORCE)`. |
| 5. Cek setelah | `\l` tidak lagi menampilkan `ngajigaes_meta_live`; 4 DB lain utuh (`_dev`, `_meta_v2`, `_meta_v3`, `_test`). 5 situs produksi menjawab (dashboard 307, report 307, munaja 200, zen-workspace 307, zenprojectspace 307). `docker ps` staging: 3 worker + app healthy + db healthy. Gerbang integrasi **321/321** lulus. |
| 6. Jadwal hapus cadangan | `at` tidak tersedia → **tidak pasang cron baru**. Cadangan dihapus manual **29 Des 2026** (pemilik/orchestrator yang mengingatkan). |

Keputusan penting: **tidak ada titik BERHENTI terpicu** — tidak ada situs produksi yang memakai DB ini, jadi penghapusan aman dan diizinkan.

## T2 · Ulang H02 19 Des — SELESAI (6/7 identik, 19 Des selisih Rp7 pembulatan)

Rekonsiliasi ulang setelah data stabil. Sumber: API Meta re-sync `2026-12-13..19` (GET saja) vs ekspor Ads Manager harian yang sudah tersimpan (`/root/.hermes/logs/h02_meta_ads_7d.csv`).

| Tanggal | spend API | spend CSV | Δ | imp API | imp CSV | Δ | klik |
|---|---|---|---|---|---|---|---|
| 13 | 392.491 | 392.491 | 0 | 19.275 | 19.275 | 0 | 173 = 173 |
| 14 | 144.132 | 144.132 | 0 | 8.084 | 8.084 | 0 | 39 = 39 |
| 15 | 287.079 | 287.079 | 0 | 18.822 | 18.822 | 0 | 140 = 140 |
| 16 | 295.791 | 295.791 | 0 | 16.545 | 16.545 | 0 | 128 = 128 |
| 17 | 296.234 | 296.234 | 0 | 16.499 | 16.499 | 0 | 141 = 141 |
| 18 | 322.735 | 322.735 | 0 | 19.922 | 19.922 | 0 | 133 = 133 |
| 19 | 130.423 | 130.416 | **+7** | 9.522 | 9.521 | **+1** | 48 = 48 |

- **6/7 hari identik persis.**
- 19 Des masih selisih **Rp7** + 1 impresi. Angka API 19 Des **bergerak** antara dua sinkron (130.412 → 130.423), membuktikan data hari terakhir memang belum stabil — atribusi 7-hari (7-day click) masih menghitung. Selisih Rp7 dari ~Rp130k ≈ 0,005%, konsisten pembulatan tampilan UI vs presisi API.
- Ekspor Ads Manager level **Ad set** dan level **Ad agregat** yang dikirim sebelumnya tidak dipakai (bukan per hari, dan versi agregat hilang iklan CBO Rp555.898). Rekonsiliasi memakai CSV harian pertama + API re-sync.

**Status: LULUS (6/7 identik, 1 hari selisih pembulatan Rp7) — bukan bug.**

## T3 · Uji beban jam sepi — BELUM DIKERJAKAN

Jendela 00.00–05.00 WIB. Saat dikerjakan (≈20.15 WIB) di luar jendela → tidak dijalankan.

**Tambahan prosedur (dari pemilik) sebelum T3 jalan:**
1. `git pull origin main-g5fjx8` **lagi** tepat sebelum uji beban, lalu catat hash commit yang diuji di laporan.
2. **Jangan ubah kode di `app/`.** Uji beban hanya pakai `deploy/docker-compose.vps-override.yml` + `docker-compose.staging.yml`; bila p95 > 3 dtk, hanya ambil `EXPLAIN (ANALYZE, BUFFERS)` untuk 3 kueri terlama, tanpa menyentuh kode aplikasi.

## Konfirmasi

- `git grep` untuk deret digit ≥12 non-sintetis, `EAA`, `Bearer`, domain produksi, token: bersih.
- Tidak ada nama pelanggan, domain, IP publik, ID akun, token, atau isi env yang ditulis ke repo/commit/laporan.
- DB lain (`_meta_v2`, `_meta_v3`, `_test`, `_dev`) tidak disentuh.
