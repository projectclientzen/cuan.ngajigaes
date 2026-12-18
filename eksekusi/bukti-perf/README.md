# Bukti uji beban P7 (simulasi lokal)

Sasaran (PRD 18, IMPLEMENTASI P7): ringkasan pada 100.000 order simulasi dan 10 pengguna bersamaan, p95 permintaan API ≤ 3 detik.
Latensi browser dicatat terpisah. **Ini angka lokal satu mesin (4 vCPU, aplikasi dan PostgreSQL berbagi mesin), bukan kapasitas VPS.** PRD 18 meminta uji kapasitas VPS sebelum angka ini dijanjikan.

## Cara mengulang

```sh
cd app
npm run db:up
export DATABASE_URL=$(cat .pgdata/database-url)
npm run build
npm run perf:seed       # membuat ulang DB ngajigaes_perf: skema, seed uji, total 100.000 order store-demo (PERF_ORDERS mengubah jumlah)
npm run perf:run        # API: 1 pengguna (dasar), 10 pengguna ringkasan, 10 pengguna campuran. Gagal (exit 1) bila p95 > 3000 ms
npm run perf:browser    # Chromium: waktu sampai Omzet lunas tampil, 1 dan 10 pengguna (PW_CHROMIUM=/path/chromium bila perlu)
```

`perf:seed` hanya menyentuh database berawalan `ngajigaes_perf` dan menolak `APP_MODE=live`. Sandi dan URL ditulis ke `app/.pgdata/` (diabaikan git).

## Hasil akhir (16–18 Des 2026)

Data: 100.000 order store-demo (100.040 seluruh DB), 61.392 kredit atribusi, `next start` build produksi, APP_MODE=test.

| Skenario | Pengguna | Permintaan | p50 | p95 | p99 | maks | Galat |
|---|---|---|---|---|---|---|---|
| GET /overview, dasar | 1 | 30 | 429 ms | 505 ms | 557 ms | 557 ms | 0 |
| GET /overview | 10 | 300 | 1.518 ms | **1.959 ms** | 2.242 ms | 2.440 ms | 0 |
| Campuran (overview, ads/insights, orders, finance, ads/suggestions) | 10 | 300 | 1.164 ms | 1.876 ms | 2.122 ms | 2.348 ms | 0 |

Hasil: p95 ringkasan 10 pengguna **1.959 ms ≤ 3.000 ms: lulus lokal**. Berkas mentah: `ringkasan-100k-final.json`.

Browser (Chromium di mesin yang sama, `ringkasan-100k-browser.json`): satu pengguna, nilai Omzet lunas tampil p50 925 ms (LCP p50 696 ms). Sepuluh pengguna bersamaan, p50 2.764 ms dan p95 4.714 ms (LCP p95 4.160 ms). Angka 10 pengguna ikut dibebani sepuluh konteks Chromium pada 4 vCPU yang sama dengan server, jadi lebih buruk dari kondisi nyata. Tidak ada sasaran browser di PRD; dicatat apa adanya.

## Sebelum perbaikan (pengukuran awal skrip yang sama)

| Skenario | Pengguna | p50 | p95 |
|---|---|---|---|
| GET /overview, dasar | 1 | 1.296 ms | 1.530 ms |
| GET /overview | 10 | 6.280 ms | 8.311 ms: **gagal** |

Berkas JSON pengukuran awal tidak disimpan; angka di atas disalin dari keluaran terminal run itu (lalu 8.129 ms pada ulangan dengan 15 iterasi).

## Penyebab dan perbaikan

1. Setiap permintaan memuat seluruh order toko (± 0,5 dtk SQL dan pemetaan objek). Perbaikan: daftar order di-cache per toko dan divalidasi ulang di setiap permintaan dengan sidik jari data (jumlah dan waktu ubah order, item, kredit, jejak, katalog, kontak, iklan, serta revisi outbox). Perubahan apa pun (webhook, sinkron, SQL langsung) mengubah sidik jari, jadi data lama tidak pernah dilayani. Permintaan serempak berbagi satu pemuatan.
2. Next memuat modul repository sekali per rute, jadi cache tidak terbagi. Repository kini singleton di `globalThis` (kunci: mode + DATABASE_URL).
3. HPP per baris item memakai subkueri per baris (± 41 ribu eksekusi per ringkasan). Diganti join rentang versi HPP (`cv` dengan `lead(effective_at)`), hasil identik (tes keuangan, produk dan sambungan P3↔P4 lulus).
4. Pool koneksi memakai `work_mem=32MB` agar agregasi tidak tumpah ke disk.

Tidak perlu migrasi indeks baru: rencana kueri memakai indeks yang ada.

## Batas dan yang belum diukur

- Satu proses Node melayani semua permintaan; beban JS ringkasan (± 100–150 ms per permintaan) tidak diparalelkan. Skala lebih besar butuh lebih dari satu proses atau agregat harian terhitung.
- Data sintetis seragam (6 iklan, 30 hari). Tidak mewakili distribusi produksi.
- Tidak mengukur SSE, worker, webhook atau pengiriman bersamaan dengan beban ringkasan.
- Latensi jaringan nyata, TLS dan reverse proxy tidak termasuk.
