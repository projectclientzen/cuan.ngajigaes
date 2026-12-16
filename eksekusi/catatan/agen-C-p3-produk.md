# Catatan Agen C · P3 Produk dan eksperimen

Branch `agen/p3-produk` (dari 9e93037). Rute FE05 `/produk`, `/produk/[id]` dan FE06 `/eksperimen/[id]`. Semua data masih simulasi.

## Cara menjalankan

```sh
cd app && npm ci && npm run db:up
export DATABASE_URL=$(cat .pgdata/database-url)
npm run db:migrate && npm run db:seed:test      # migrasi 0350 + seed produk/eksperimen
npm run dev                                      # mode demo: http://localhost:3100/masuk → "Masuk ke simulasi"
APP_MODE=test npm run dev                        # mode PostgreSQL (butuh db:up + seed)
```

Mode demo memakai store memori (`src/server/produk/store-memory.ts`); mode test/live memakai PostgreSQL (`store-pg.ts`). Aturan bisnis dipakai bersama lewat `src/domain/produk.ts`. Reset data demo: `POST /api/v1/demo/produk-reset` (pemilik, hanya demo).

## Yang dibangun

- Migrasi `0350_produk_bundel_eksperimen.sql`: `products.revision`, status jual `paused`, `bundle_lines` (trigger anti-siklus), `experiments`, `experiment_materials`, `experiment_decisions` (append-only), `order_items.external_variant_id`. Tanpa tabel HPP, pengeluaran, target.
- API (`/api/v1`): `GET /products`, `GET|PATCH /products/{id}`, `GET /products/unmapped`, `POST /products/export`, `GET|POST /experiments`, `GET|PATCH /experiments/{id}`, `POST /experiments/{id}/{start|pause|resume|conclude|cancel}`, `POST /experiments/export`. Izin baru: `products.read|write`, `experiments.read|write`.
- Produk aktif dan eksperimen berjalan bersamaan: status "diuji" diturunkan dari eksperimen yang `running`, bukan dari status jual. Tab Aktif dan Diuji sama-sama memuat produk itu, Semua satu kali.
- Kunci revisi: `UPDATE ... WHERE revision = $n`; revisi lama 409 `CONFLICT`. Dialog menjaga isian dan menawarkan "Muat ulang revisi".
- Dana tes: `spend_cap` eksperimen running/paused = dana terikat. Mulai eksperimen diserialisasi per toko (advisory lock), jadi dua eksperimen tidak bisa sama-sama menyerobot dana (409 `FUNDS`). Satu iklan hanya untuk satu eksperimen terbuka (trigger 23P01, 409 `AD_IN_USE`).
- Belanja tidak dihitung dua kali: belanja materi adalah subset dari belanja produk; tes membuktikan jumlah belanja per produk = belanja iklan ringkasan dan tidak berubah setelah eksperimen dibuat.
- Lolos ditahan bila Meta tertunda atau bukti minimum belum terpenuhi. Iterasi, berhenti, bukti kurang tetap boleh. Keputusan hanya dicatat internal.
- SKU Scalev belum terpetakan: `order_items.external_variant_id` diisi webhook (perubahan 5 baris di `scalev/apply.ts`); panel di `/produk` dan `GET /products/unmapped`.
- Ekspor CSV produk dan eksperimen memakai builder yang sama dengan layar, kolom "Catatan data" membedakan nol, kosong, tanpa izin, sementara.
- Cakupan: akun terbatas produk hanya melihat produk/eksperimen yang di-grant, tanpa belanja (ads.read dicabut), tanpa SKU belum terpetakan. 404 untuk di luar cakupan.

## Hasil uji (lokal, 16 Des 2026)

| Perintah | Hasil |
|---|---|
| `npm run lint` | 0 error (1 peringatan pada `pw.cloud.config.ts` lokal, tidak di-commit) |
| `npm run typecheck` | bersih |
| `npm test` | 22 berkas, 303 tes lulus (termasuk 39 domain dan 47 API produk) |
| `npm run test:integration` | 13 berkas, 121 tes lulus (produk-pg 16, produk-sku-scalev 2) |
| `npm run build` | sukses |
| e2e penuh (`pw.cloud.config.ts`) | 86/86 lulus (9 `p3-produk`, 10 `p3-produk-bukti`) |

Bukti layar: `bukti/P3-produk/` (1440 dan 390 px): daftar, tab diuji, detail bundel, detail aktif+diuji, dialog ubah, eksperimen berjalan/draf/selesai/Meta tertunda/dialog simpulkan.

## ID uji

| ID | Status | Bukti |
|---|---|---|
| U14 | Lulus lokal (simulasi) | `api-produk.test.ts` (aktif dan diuji bersamaan, belanja tidak ganda), `produk-pg.test.ts`, e2e `p3-produk.spec.ts` |
| F08 | Lulus lokal (simulasi) | e2e: produk muncul di tab Aktif dan Diuji, ringkasan belanja tetap Rp12.729.000 |
| F16 | Sebagian | Di produk/eksperimen: nol sah (Rp0), null tanpa izin, null belum diisi, sementara (Meta tertunda) tampil beda di layar dan CSV. Kondisi parsial menunggu P4 |
| P3 revisi | Lulus lokal | tes edit serentak 409 (API, PostgreSQL dua permintaan paralel, UI) |

Bukan bagian saya (alur keuangan/Agen B): U06, U09, U10, F02, F03, **F04**, F13 sisi keuangan. F04 (paid lalu settled, refund lintas bulan) tidak saya klaim.

## Masih simulasi atau belum

- HPP produk = parameter simulasi tunggal (`finance_params.unitCost`); riwayat HPP berversi menunggu tabel Agen B (panel "Riwayat biaya" menjelaskan ini). `order_items.cost_id` belum punya FK.
- Pagu dana tes memakai `getAdBudget` (pagu simulasi). Saat Agen B menyediakan pagu bulanan, ganti sumber `budget` di `loadProduk` (`src/server/produk/context.ts`). `GET /experiments` mengembalikan `funds.reserved` untuk kartu "dana tes terikat".
- Iklan materi memakai ID `AD-###` tanpa FK (tabel `ads` baru ada di P4). Hasil eksperimen dihitung dari fixture iklan/insight.
- Daftar SKU belum terpetakan di mode demo berisi data simulasi; di mode test baru terisi bila ada webhook dengan `variant_id` tanpa `product_map`. Aksi memetakan (membuat produk dari varian) belum dibuat.
- `POST /products` (membuat produk draf) belum ada: katalog berasal dari sinkron Scalev.
- Daftar produk mengikuti gambar acuan (5 kolom). Kolom PRD lain (SKU, HPP, harga, PIC, kontribusi) ada di detail dan CSV.
- Tidak ada pembatalan otomatis iklan; batas rugi hanya menandai dan menyarankan tinjauan.

## File bersama yang disentuh

- `src/domain/permissions.ts`: 4 izin baru + 2 baris `GRANTS.*` (tambahan).
- `src/components/shell/nav.ts`: `navForPath` memetakan `/eksperimen/*` ke menu Produk & tes (breadcrumb).
- `scripts/lib/seed.ts`: import dan satu panggilan `seedProduk` (isi di `scripts/lib/seed-produk.ts`).
- `src/server/scalev/apply.ts`: menyimpan `external_variant_id` pada baris item (milik P2; 5 baris).
- Tidak menyentuh `src/types/api.ts` (tipe baru di `src/types/produk.ts`), `exports.ts`, STATUS.md, UJI.md.

## Langkah berikut

1. Orchestrator: gabungkan; periksa konflik di `permissions.ts` dan `seed.ts` dengan Agen B.
2. Agen B: sambungkan HPP berversi ke kolom HPP produk dan pagu bulanan ke `budget` eksperimen.
3. P4: ganti fixture iklan dengan `ads` nyata, FK `experiment_materials.ad_ref`, kondisi data parsial (F16 penuh).
4. Opsional: aksi "buat produk dari varian" untuk SKU belum terpetakan.
