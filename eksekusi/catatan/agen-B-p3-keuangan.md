# Agen B · P3 Keuangan dan target

Branch `agen/p3-keuangan` (dari `main-g5fjx8` 9e93037). Tidak mengubah `STATUS.md`, `UJI.md`, `bukti/P1/` maupun migrasi lama. Tidak ada deploy, konektor asli atau pesan keluar.

## Cara menjalankan

```sh
cd app && npm ci && npm run db:up
export DATABASE_URL=$(cat .pgdata/database-url)
npm run db:migrate && npm run db:seed:test      # 0300-0303 + seed keuangan (scripts/lib/seed-keuangan.ts)
npm run dev                                      # demo: http://localhost:3100/masuk → /keuangan, /target
APP_MODE=test npx next start -p 3101             # data dari PostgreSQL (login sandi dari .pgdata/seed-credentials.json)
node scripts/bukti-p3-pg.mjs                     # screenshot dari data PostgreSQL (server test di PORT 3101)
BUKTI_P3=1 npx playwright test tests/e2e/p3-bukti.spec.ts   # screenshot mode demo
```

## Yang dibangun

- **Migrasi 0300-0303.** `cost_versions` (HPP berversi, append-only, nol hanya dengan `zero_confirmed`), `expenses` (+ void beralasan, referensi unik per toko), `expense_allocations` (jumlah = nilai biaya, dicek saat COMMIT), `fund_transfers` (top-up, bukan beban), `payouts`/`payout_lines`/`balance_snapshots`/`payout_reconciliations` (mutasi = amount_net, pencairan parsial tidak melebihi nilai sumber, saldo snapshot), `monthly_plans` (versi, pagu, dana tes, bobot basis poin berjumlah 10000, append-only), cek alokasi refund per item. FK `order_items.cost_id` baru ditambahkan.
- **Domain murni** `src/domain/finance.ts` (laporan urut PRD 13, penyebab laba sementara, anggaran, alokasi proporsional) dan tambahan `src/domain/target.ts` (bobot harian, target kumulatif, pecahan induk-anak).
- **Sumber data** `src/server/finance/{pg,demo,source,report,handlers}.ts`. Agregasi dihitung per order (CTE `per_order`) lalu dijumlah per hari, sehingga order dua item dengan refund dan alokasi tidak menggandakan nilai. Refund menurut tanggal konfirmasi. Belanja iklan dari insight yang ada (P4 menggantinya).
- **API.** `GET /finance`, `/finance/expenses` (GET, POST), `/finance/expenses/{id}/void`, `/finance/costs` (GET, POST), `/finance/funds`, `/finance/payouts/{id}/reconcile`, ekspor `kind: "finance"`, `GET/POST /targets`, `PUT /targets/{YYYY-MM}` (revisi optimis, 409). Izin baru `finance.write` (MFA segar di test/live). CS, marketing, pengamat dan akun terbatas produk ditolak 403.
- **Ringkasan** memakai laporan yang sama untuk laba kotor dan laba operasional (satu sumber).
- **UI** `/keuangan` (tab Laba rugi, Biaya, Pencairan, Rekonsiliasi; dialog catat biaya, HPP, rekonsiliasi) dan `/target` (pagu, dasar, bobot harian, keadaan "Atur target"). Desktop 1440 dan ponsel 390.

## Keputusan dan batas

- Penyimpanan target: PostgreSQL (`monthly_plans`) bila sesi berToko-UUID, memori di demo. Demo hanya menyimpan bulan berjalan.
- **Outbox**: tidak menambah jenis baru (menghindari bentrok constraint dengan agen lain). Biaya, pencairan dan rekonsiliasi memakai `payment`, HPP memakai `product`, rencana memakai `target`. Jika orchestrator lebih suka jenis `finance`, perlu migrasi `change_outbox` bersama dan `LIVE_KINDS`.
- Tanpa hari tutup di bulan itu: proyeksi kosong. Bulan lalu: final, kebutuhan harian kosong (tanpa pembagian nol). Kebutuhan harian dibulatkan ke atas.
- Nilai kosong dibedakan dari nol: baris biaya Rp0 = tercatat sah; tanpa baris = "belum dicatat" dan laba sementara. Belanja iklan stale tetap tampil nilai lamanya.
- Satu biaya dicatat sekali (`external_ref` unik); fee pada pencairan hanya mengacu biaya yang sudah dicatat dan tidak dibaca laba rugi.

## Masih simulasi / belum ada

- Demo: HPP seragam dan read-only, pencairan bank tidak disimulasikan (laman menyatakan belum tersedia), biaya manual di memori.
- Belanja iklan masih dari fixture insight (`sim_fixtures`), belum tabel Meta (P4). `goal_base` dan `ad_budget` di `sim_fixtures` kini tidak dipakai target PostgreSQL.
- Belum ada: pencatatan mutasi bank (status masuk bank) dari UI atau API, penyelarasan pencairan dari event Scalev, top-up dari Meta (tabel `fund_transfers` hanya dibaca), target per produk lewat API (kolom `product_id` dan fungsi `splitTarget` ada, tanpa rute), cakupan "seluruh bisnis" (`store_id` kosong ada di skema, API hanya toko), koreksi periode terkunci dengan persetujuan keuangan.
- Produk, bundel dan eksperimen: Agen C (tidak disentuh). `F08` dan `U14` tidak dipenuhi di sini.

## ID uji

| ID | Status | Bukti |
|---|---|---|
| U06 | Lulus lokal | `tests/integration/keuangan-laporan.test.ts` (dua item, diskon Rp8.000, refund bulan berikutnya, pencairan tidak menambah omzet, biaya teralokasi = transaksi asal), `keuangan-skema.test.ts` |
| U09 | Lulus lokal | `tests/unit/domain-target-plan.test.ts` (90 jt / 42 jt hari 15/30: 46,67%, Rp3,2 jt, 40 order; tanpa data, belum ada hari tutup, akhir bulan, terlampaui, pembagian nol) |
| U10 | Lulus lokal | `keuangan-laporan.test.ts` dan `keuangan-api.test.ts` (HPP kosong, belanja stale, nol sah vs kosong), `tests/unit/api-finance.test.ts` |
| F03 | Lulus lokal (kasus 90 jt di unit; UI target dengan data demo Rp80 jt) | unit + `p3-keuangan.spec.ts` |
| F04 | Lulus lokal | dibayar lalu settled, refund lintas bulan: `keuangan-laporan.test.ts` |
| F13 (keuangan) | Lulus lokal | `keuangan-api.test.ts`, e2e peran |
| F16 | Sebagian | nol, kosong, sementara dan sebagian berbeda di kartu, tabel dan ekspor; grafik belum diuji |
| Tes edit serentak | Lulus lokal | dua `PUT` paralel: satu 200 satu 409 (`keuangan-api.test.ts`) |

## Hasil perintah (dari `app/`)

- `npm run lint`: 0 error (1 peringatan pada `pw.cloud.config.ts`, berkas lokal tidak di-commit)
- `npm run typecheck`: bersih
- `npm test`: 23 berkas, 275 lulus (sebelum P3: 217)
- `npm run test:integration`: 14 berkas, 142 lulus
- `npm run build`: sukses
- `npm run test:e2e` (via `pw.cloud.config.ts`): 76 lulus, 6 dilewati (spesifikasi bukti `BUKTI_P3`); `bukti/P1` dipulihkan dengan `git checkout -- bukti/`

## Bukti visual

`bukti/P3-keuangan/` (1440 dan 390): `keuangan`, `keuangan-meta-tertunda`, `keuangan-biaya`, `keuangan-pencairan`, `keuangan-akses-ditolak`, `target` (demo), dan `pg-*` (data PostgreSQL: laba rugi, laba sementara karena HPP kosong, biaya, pencairan, rekonsiliasi, akses ditolak CS). Selisih dari acuan `eksekusi/layar/keuangan-*.png`: tab Laba rugi / Biaya / Pencairan / Rekonsiliasi (sesuai brief), chevron bukti tambahan pada baris HPP, biaya transaksi dan beban operasional.

## File bersama yang disentuh (tambahan kecil)

`src/domain/permissions.ts` (izin `finance.write`: 3 baris), `src/types/api.ts` (tipe finance di akhir; `TargetSummary.basis` menjadi union; field opsional target), `scripts/lib/seed.ts` (1 import + 1 panggilan `seedKeuangan`). Di luar daftar: `src/server/overview.ts` (laba dari laporan keuangan, `await` target), `src/server/exports.ts` (kind finance), `src/server/targets.ts` (ditulis ulang di atas penyimpanan rencana), `src/domain/target.ts` (tambahan), `tests/unit/auth-akses.test.ts` (daftar izin sensitif bertambah `finance.write`).

## Langkah berikutnya

Tombol catat mutasi bank, sinkron pencairan dari Scalev, belanja dari tabel Meta (P4) menggantikan fixture, target per produk bersama Agen C, jenis outbox `finance` bila diinginkan, uji grafik untuk F16.
