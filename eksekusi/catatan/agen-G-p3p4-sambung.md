# Agen G · Sambungan P3 produk, P3 keuangan dan P4 Meta

Branch `agen/p3p4-sambung` (dari `main-g5fjx8` c7e4320). Tidak mengubah `STATUS.md`, `UJI.md`, migrasi lama, maupun file CRM (P5). Tanpa konektor asli, token Meta atau `graph.facebook.com`. `bukti/P1` dan `bukti/P4` dipulihkan setelah e2e.

## Yang disambung

| Area | Sebelum | Sesudah |
|---|---|---|
| HPP di layar produk | satu angka `finance_params.unitCost` | `FinanceSource.productCosts`: PostgreSQL dari `cost_versions` (0300) dengan snapshot item lebih dulu, lalu versi menurut `paid_at`; demo dari riwayat versi sumber keuangan menurut tanggal bayar WIB. Kontribusi = omzet − HPP berversi − fee − belanja. HPP kosong = tidak tersedia (`COST_MISSING`), bukan nol. Nol hanya sah bila `zero_confirmed`. |
| Izin | `finance.read` | Tetap. Peran tanpa `finance.read` tidak memicu kueri HPP, tanpa riwayat versi di detail dan tanpa angka di CSV (tes). |
| Cek kesiapan "HPP" | `unitCost > 0` | Ada versi HPP yang berlaku hari ini (juga tanpa `finance.read`, tanpa membuka angkanya). |
| Pagu dana tes | `getAdBudget` (fixture) | `monthly_plans.test_limit` bulan berjalan; bila kosong memakai `spend_limit`; tanpa rencana = 0. Respons `funds.source` menyebut asalnya. `getAdBudget` tinggal dipakai sebagai nilai awal rencana demo. |
| Belanja produk dan keuangan | dataset dari repo | Tidak ada perubahan struktur: `Repository.getInsights/getAds` sudah dari `ad_insights` + `ad_product_rules` (P4) di PostgreSQL dan dari `demo.json` di demo. Ditambah tes bahwa jumlah belanja per produk + iklan tanpa produk = belanja laporan keuangan dan bahwa iklan tanpa order (AD-006, Rp365.000) ikut. |
| Penahan Meta di produk/eksperimen | hanya skenario demo `metaStale` | `metaHold(ds, st)`: juga sinkron nyata terlambat, parsial, akses gagal. Alasan mesin (`META_STALE`, `META_PARTIAL`, ...) ditampilkan, lolos ditahan, rekomendasi mati. |
| Materi eksperimen → iklan | `ad_ref` teks tanpa FK | Migrasi `0600`: `experiment_materials.ad_id` FK ke `ads(id)`, pemicu eksklusivitas memakai `ad_id`, fungsi `ng_link_material_ads()` (dipanggil migrasi dan seed). ID tampilan `AD-###` diturunkan dari `ad_id`, jadi tetap menunjuk iklan yang sama walau urutan daftar bergeser (tes: iklan sisipan menggeser AD-003 → AD-004). |
| UI impor CSV Meta | tidak ada | `/iklan`: panel "Impor CSV cadangan" (riwayat, status, Setujui) dan dialog ajukan (akun, berkas, alasan). Memakai `POST /ads/imports` dan `/{id}/approve`; tambahan baca saja `GET /ads/imports` (akun dan riwayat tanpa isi berkas, izin `ads.read`). Hanya tampil bila ada status sinkron (PostgreSQL). |
| Invarian omzet | demo: panel "belum terpetakan Rp691.000" karangan | lihat bawah |

## Invarian omzet per produk (temuan orchestrator)

Penyebab: `SEED_UNMAPPED_DEMO` (9 baris, Rp691.000) hanya daftar karangan; dataset demo tidak punya order tanpa produk, jadi omzet per produk sudah Rp52.007.000 = omzet toko. Keputusan: demo kini kosong (jujur), karena mengubah order agar ada yang tak terpetakan akan menggeser angka per produk acuan prototype. `UnmappedSummary` kini membawa `paid_revenue` (omzet lunas periode dari order yang produk item pertamanya tidak ada di katalog). Invarian: Σ `paid_revenue` produk + `unmapped.paid_revenue` = omzet lunas toko. Uji: demo tiga periode dan 40 order dibuat tak dikenal (`sambung-hpp-pagu.test.ts`); PostgreSQL order lunas SKU belum terpetakan Rp237.000 (`sambung-p3p4-pg.test.ts`).
Batas yang diketahui: omzet order multi-item selalu ke produk item pertama (aturan lama `getOrders`); HPP produk memakai aturan yang sama sehingga Σ HPP produk = HPP laporan, tetapi kolom "belum terpetakan" (nilai baris) menghitung semua baris tanpa produk, tidak hanya item pertama.

## Angka kontrol

Tidak berubah: omzet Rp52.007.000, HPP Rp6.276.000, belanja Rp12.729.000, laba operasional Rp28.176.825 (demo dan PostgreSQL; asersi lama `api-finance`, e2e P4 dan e2e demo masih lulus tanpa perubahan angka). Satu-satunya angka lama yang diubah: panel belum terpetakan demo (Rp691.000 → kosong) dan e2e `p3-produk` yang menunggu panel itu.

## Hasil perintah (dari `app/`)

| Perintah | Hasil |
|---|---|
| `npm run lint` | 0 error (2 peringatan hanya pada `pw.cloud*.config.ts` lokal, tidak di-commit) |
| `npm run typecheck` | bersih |
| `npm test` | 27 berkas, 389 lulus (sebelum: 376) |
| `npm run test:integration` | 22 berkas, 209 lulus (sebelum: 196) |
| `npm run build` | sukses |
| e2e demo (`pw.cloud.config.ts`) | 95 lulus, 6 dilewati (bukti `BUKTI_P3`); satu spesifikasi bukti produk diperbaiki karena menunggu panel karangan |
| e2e P4 PostgreSQL (`pw.cloud.p4.config.ts`) | 10 lulus (8 lama + 2 baru) |

## Berkas baru dan tes

`db/migrations/0600_materi_iklan_fk.sql`, `src/features/ads/CsvImport.tsx`, `tests/unit/sambung-hpp-pagu.test.ts`, `tests/integration/sambung-p3p4-pg.test.ts`, `tests/e2e-p4/p4-sambung.spec.ts`. Bukti layar `bukti/P3P4/` (1440 dan 390): `iklan-impor`, `produk`, `produk-detail`, `eksperimen`, plus dialog dan penolakan MFA (1440). Bukti `bukti/P3-produk` diperbarui (panel karangan hilang).

## File bersama yang disentuh

`src/server/finance/{source,demo,pg}.ts`, `src/domain/finance.ts` (`costOnDate`), `src/server/produk/{context,products,experiments,export,store-pg,store-memory}.ts`, `src/types/{produk,api}.ts`, `src/server/repo/postgres-ads.ts` (`adIds`), `src/server/meta/imports-http.ts` + `api/v1/ads/imports/route.ts` (GET), `src/app/(app)/iklan/IklanView.tsx` (1 panel), `produk/[id]/ProductDetailView.tsx`, `produk/ProdukView.tsx`, `src/features/produk/metric.tsx`, `scripts/lib/seed.ts` (panggilan `linkMaterialAds`), `src/demo/produk-seed.ts` (hapus daftar karangan).

## Masih simulasi atau belum

- Demo: HPP satu versi per produk dan read-only di UI (riwayat berversi diuji lewat hook `setDemoCostVersions`); belanja, atribusi dan insight dari `demo.json`.
- PostgreSQL: seluruh data Meta sintetis (jalur sinkron sintetis); impor CSV diuji dengan berkas buatan. Persetujuan butuh MFA segar (server menolak tanpa itu); e2e menyetel `mfa_verified_at` lewat SQL.
- Fee transaksi di layar produk masih `feeRate` fixture (bukan `expenses`); kontribusi per produk belum memotong refund dan belum membagi beban operasional.
- Rekonsiliasi 7 hari dengan Ads Manager (H02) tetap belum ada UI.
- Tidak ada aksi "buat produk dari varian" untuk SKU belum terpetakan.

## Langkah berikutnya

Fee per order dari `expenses`/`expense_allocations` untuk kontribusi produk; UI rekonsiliasi `ad_reconciliations`; HPP bundel menurut versi komponen pada tanggal bayar; aksi pemetaan SKU.
