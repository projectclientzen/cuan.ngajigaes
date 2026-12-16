# Catatan Agen D · P4 Meta baca saja

Branch `agen/p4-meta`. Semua berbasis sumber SINTETIS. Tidak ada token Meta, panggilan ke graph.facebook.com, atau tool Meta Ads. Iklan tidak pernah diubah.

## Yang dibangun

| Area | Lokasi |
|---|---|
| Migrasi 0400 entitas (akun, store link, kampanye, ad set, iklan, aturan produk) | `app/db/migrations/0400_meta_entitas.sql` |
| Migrasi 0401 jendela sinkron, staging, `ad_insights`, selisih, `ad_period_metrics`, `ad_sources`, `ad_reconciliations` | `0401_meta_insight.sql` |
| Migrasi 0402 `touches` dan `credits` | `0402_atribusi.sql` |
| Domain murni: zona akun vs WIB, kesehatan, pembulatan, atribusi, parser CSV | `src/domain/meta.ts`, `attribution.ts`, `csv-ads.ts` |
| Sinkron harian dan periode, sumber sintetis, klien HTTP terkunci | `src/server/meta/{sync,source,http-client,errors,config,health}.ts` |
| Impor CSV dua langkah dan rute API | `meta/csv-import.ts`, `meta/imports-http.ts`, `api/v1/ads/imports` |
| Atribusi order | `meta/attribution.ts` |
| Worker dan penjadwal | `workers/meta.ts` (dipanggil dari `workers/index.ts` tiap 60 detik) |
| Repo PostgreSQL untuk iklan (mode test) | `src/server/repo/postgres-ads.ts` |
| Seed lewat jalur sinkron yang sama | `scripts/lib/seed-meta.ts` |
| UI `/iklan`: tingkat, status sinkron, cakupan atribusi | `src/app/(app)/iklan/IklanView.tsx` |

## Perilaku kunci

- Satu fakta biaya per (iklan, tanggal akun): `unique (ad_id, report_date)`, upsert. Ambil dua kali, impor CSV lalu API: total tidak berlipat.
- Semua halaman masuk staging, divalidasi (identitas akun, mata uang, rentang, duplikat, induk, kursor berulang, batas halaman), lalu terbit atomik. Halaman gagal = snapshot lengkap terakhir tetap, status `partial`, saran ditahan.
- Hasil lama yang selesai terlambat diabaikan (`fetch_started_at`). Baris lama yang hilang dari respons baru ditandai di `ad_insight_discrepancies`, tidak dijadikan nol. Koreksi nominal masuk `audit_log`.
- `last_complete_at` hanya maju bila jendela mencakup hari berjalan menurut zona akun. Zona dan mata uang akun dipertahankan; akun bukan IDR atau batas hari bukan WIB tidak digabung dan menahan saran.
- Terlambat setelah 60 menit tanpa terbit lengkap. Akses ditolak: status `access_error`, tanpa percobaan ulang, penjadwal melewati akun itu sampai divalidasi ulang. Reach gagal: hanya fatigue ditahan.
- Reach dan frequency diambil langsung per tingkat dan rentang persis, tidak dijumlahkan dari harian.
- Atribusi: satu klasifikasi per order (`credits_one_class`), bantuan WhatsApp sebagai `assist` terpisah. ID iklan dicocokkan persis ke `ad_ext` pada akun yang terhubung ke toko; nama dan pixel ID tidak dipakai. Omzet dihitung dari `orders`, tidak dari join kredit.
- Penjadwal mati bila `META_SYNC_ENABLED=false` (bawaan).

## Hasil uji (lokal, sintetis)

| Perintah | Hasil |
|---|---|
| `npm run lint` | 0 error, 0 warning pada berkas yang dilacak |
| `npm run typecheck` | bersih |
| `npm test` | 318 lulus |
| `npm run test:integration` | 157 lulus (18 berkas) |
| `npm run build` | berhasil |
| `npm run test:e2e` (demo) | 86 lulus (termasuk 67 P1) |
| `npm run test:e2e:p4` (APP_MODE=test + PostgreSQL) | 8/8 |

Bukti: `bukti/P4/` (iklan 1440 dan 390, tingkat kampanye, Meta tertunda 1440 dan 390, akses Meta gagal).

## ID uji dan statusnya

Semua berstatus **simulasi**. Tidak ada yang boleh dianggap lulus produksi.

| ID | Bukti simulasi |
|---|---|
| F05 | angka kontrol P1 dari PostgreSQL identik (`repo-postgres.test.ts`, `p4-iklan.spec.ts`); iklan tanpa order tetap terlihat (AD-006) |
| F06 | `p4-iklan.spec.ts`: terlambat 60 menit dan akses gagal dari status sinkron nyata di DB; omzet tetap, laba sementara, keputusan 409 |
| F07 | tingkat berganti, reach langsung, belanja tidak ganda; atribusi ambigu ditandai |
| U08 | `meta-csv-atribusi.test.ts`: order 100 ribu dengan iklan + WA, omzet tidak bertambah |
| U23 | sama dengan F06 |
| U24 | CSV disetujui lalu API pulih, total tidak berlipat; tetap menunggu pencocokan Ads Manager |
| U25 | halaman kedua gagal tidak mengganti snapshot (`meta-sinkron.test.ts`); pencocokan 7 hari dengan Ads Manager **menunggu** |
| U26 | `meta-csv-atribusi.test.ts` dan e2e P4 |
| U27 | ID valid, tanpa ID, ambigu, UTM saja dan WA; ambigu menahan saran per iklan |

## H01–H10: menunggu bukti Hermes

Kode dan tes sintetis ada, tetapi tidak satu pun diklaim lulus. Butuh akun Meta nyata.

| ID | Yang sudah ada (sintetis) | Yang masih perlu dari Hermes |
|---|---|---|
| H01 | akun di luar cakupan ditolak (`meta-sinkron`, `http-client` memeriksa daftar akun), hanya GET | token baca nyata, identitas akun, bukti tidak ada operasi ubah |
| H02 | `ad_reconciliations` + tabel; belum ada alur input | perbandingan 7 hari tutup dengan Ads Manager, selisih |
| H03 | iklan tanpa order tetap berbiaya | akun nyata |
| H04 | ambil dua kali dan koreksi satu nominal + audit | akun nyata |
| H05 | halaman gagal, akses dicabut, kuota; tanpa loop | pencabutan token nyata (jangan dicabut hanya untuk uji) |
| H06 | reach per tingkat langsung | respons periode nyata |
| H07 | ID, tanpa ID, ambigu, WA | UTM/klik nyata dari Scalev; kolom bukti klik belum diverifikasi |
| H08 | CSV lalu API pulih tanpa penjumlahan | persetujuan pemilik nyata |
| H09 | rumus CTR 2%, CPC 750, CPM 15.000, CPA 50.000, ROAS 2,00 (`meta-domain.test.ts`) | cocok dengan data nyata |
| H10 | token hanya header, galat disamarkan (`meta-domain.test.ts`) | rotasi dan pemulihan nyata |

## Masih simulasi atau menunggu

- `HttpMetaReadClient` terkunci (`CONNECTORS_ENABLED=false`, versi Graph wajib dikunci, token dari `secret_ref`). Nama field dan paginasi **menunggu validasi Hermes**.
- Rekonsiliasi Ads Manager (tabel ada, alur input dan layar belum).
- Pengisian `touches` dari webhook Scalev (UTM dan klik) belum diverifikasi; seed mengisinya sintetis. Fungsi `recordTouch` siap dipanggil.
- `ad_allocations` (alokasi belanja harian per produk) belum dibuat: milik P3 produk. `ad_product_rules` dibuat di 0400 karena `/iklan` butuh pemetaan iklan ke produk. Orchestrator perlu memastikan tidak ada tabel ganda dengan agen P3.
- `ad_creative_history` tidak dibuat: belum ada sumber materi terverifikasi (ERD 11.1).
- Impresi/klik `null` dipetakan ke 0 pada bentuk mentah P1; status kelengkapan ada di panel sinkron.
- UI impor CSV belum ada (hanya API).

## File bersama yang disentuh

`src/types/api.ts` (tipe tambahan), `scripts/lib/seed.ts` (1 import + 1 panggilan), `workers/index.ts` (impor + penjadwal), `src/server/repo/{types,postgres,demo}.ts`, `src/server/{dataset,overview,decisions,ads}.ts`, `src/domain/ads.ts`, `src/features/ui.tsx`, `tests/integration/repo-postgres.test.ts`, `.env.example`, `package.json` (skrip `test:e2e:p4`).

## Menjalankan

```sh
cd app && npm ci && npm run db:up
export DATABASE_URL=$(cat .pgdata/database-url)
npm run db:migrate && npm run db:seed:test
npm run build && npm run test:e2e:p4
APP_MODE=test npm run dev   # login: owner@ngajigaes.test, sandi di .pgdata/seed-credentials.json
```
