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

## T2 · Ulang H02 19 Des — BELUM DIKERJAKAN

Menunggu ekspor ulang Ads Manager (UI) akun iklan kedua, rentang 13–19 Des 2026, dari pemilik. Belum ada berkas baru di VPS.

## T3 · Uji beban jam sepi — BELUM DIKERJAKAN

Jendela 00.00–05.00 WIB. Saat dikerjakan (≈20.15 WIB) di luar jendela → tidak dijalankan.

**Tambahan prosedur (dari pemilik) sebelum T3 jalan:**
1. `git pull origin main-g5fjx8` **lagi** tepat sebelum uji beban, lalu catat hash commit yang diuji di laporan.
2. **Jangan ubah kode di `app/`.** Uji beban hanya pakai `deploy/docker-compose.vps-override.yml` + `docker-compose.staging.yml`; bila p95 > 3 dtk, hanya ambil `EXPLAIN (ANALYZE, BUFFERS)` untuk 3 kueri terlama, tanpa menyentuh kode aplikasi.

## Konfirmasi

- `git grep` untuk deret digit ≥12 non-sintetis, `EAA`, `Bearer`, domain produksi, token: bersih.
- Tidak ada nama pelanggan, domain, IP publik, ID akun, token, atau isi env yang ditulis ke repo/commit/laporan.
- DB lain (`_meta_v2`, `_meta_v3`, `_test`, `_dev`) tidak disentuh.
