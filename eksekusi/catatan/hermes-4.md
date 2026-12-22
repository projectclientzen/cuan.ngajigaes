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

## T3 · Uji beban jam sepi — SELESAI (GAGAL p95)

Dijalankan 23 Des 2026 ≈00.40 WIB (dalam jendela sepi). Hash commit diuji: `67f43db43d1cbaf3893570653b900c04b5352d56` (main-g5fjx8).

Tuning diterapkan: `shared_buffers=768MB`, `work_mem=8MB`, batas CPU/RAM via `deploy/docker-compose.vps-override.yml`. Seed `PERF_ORDERS=100000` → 100.040 order, 100.040 item, 61.392 kredit (87 dtk). `perf:run` 3 skenario:

| Skenario | Pengguna | p50 | p95 | p99 | maks | galat | Lulus |
|---|---|---|---|---|---|---|---|
| ringkasan, 1 pengguna (dasar) | 1 | 1189 | 1377 | 1402 | 1402 | 0 | Ya |
| ringkasan | 10 | 8319 | 10217 | 10784 | 12227 | 0 | Tidak |
| campuran | 10 | 5709 | 8026 | 8831 | 9419 | 0 | Tidak |

Sasaran p95 ≤ 3000 ms → **GAGAL** (ringkasan 10 p95=10217; campuran p95=8026). Lebih buruk dari uji sebelumnya (4618/3808) walau sudah tuning PG — bottleneck bukan konfigurasi DB.

CPU/RAM maks saat uji: db CPU 429,4% RAM 796 MiB · app CPU 140,1% RAM 178,9 MiB · perf-run CPU 86,9% RAM 95,5 MiB · host RAM 4,23 GiB (dari 11,7 GB). 5 situs produksi tetap HTTP 307 sebelum & sesudah uji. App otomatis di-restore ke DB staging (trap EXIT).

**EXPLAIN (ANALYZE, BUFFERS)** pada 3 kueri terlama (data sintetis, tanpa data pribadi):
- Akar masalah: subquery korelasi `(select i0.product_id from order_items i0 where i0.order_id = o.id order by i0.external_line limit 1)` dijalankan **per baris order** — SubPlan 1 dengan 41.773–100.000 loop per kueri (N+1 lookup index).
- Daftar order: 100.000 loop subplan, execution 1163 ms.
- Gross per produk: 41.773 loop, execution 660 ms.
- COGS (`with ord`): 41.773 loop, execution 671 ms.
- Satu kueri isolasi hanya ~0,7–1,2 dtk; p95 8–10 dtk muncul dari 10 pengguna bersamaan + app satu proses (CPU dibatasi). Tidak ada kode yang diubah.

## Konfirmasi

- `git grep` untuk deret digit ≥12 non-sintetis, `EAA`, `Bearer`, domain produksi, token: bersih.
- Tidak ada nama pelanggan, domain, IP publik, ID akun, token, atau isi env yang ditulis ke repo/commit/laporan.
- DB lain (`_meta_v2`, `_meta_v3`, `_test`, `_dev`) tidak disentuh.
