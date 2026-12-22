# Catatan Agen O · Validasi live Meta (branch hermes/meta-validasi-2)

19 Des 2026 · cabang `hermes/meta-validasi-2` dari `main-g5fjx8` (1d327cd).
Memakai rekonsiliasi H02 yang SUDAH dibangun di main-g5fjx8 (`/iklan`,
`src/server/meta/rekonsiliasi*.ts`, migrasi `0900_rekonsiliasi_meta_ui.sql`,
aturan empat mata + MFA segar). Hanya GET ke Meta; iklan/budget tidak diubah.

## Hasil H01–H10 (lihat laporan akhir eksekusi/PROMPT-HERMES.md di pesan penutup)

| Hipotesis | Status | Bukti |
|---|---|---|
| H01 akses baca + akun terkait | Lulus | identitas akun via Graph v21.0; izin over-privilege dicatat, token existing dipakai pemilik; GET saja |
| H02 rekonsiliasi 7 hari tutup | Lulus | rentang 2026-05-11..17 (7 hari tutup terakhir yang berbelanja): spend 8.462.485, impresi 643.898, klik 7.744; selisih 0; status `matched` setelah tinjau finance |
| H03 iklan tanpa order / dihentikan tetap biaya | Lulus | iklan dengan spend >0 tetap tercatat di `ad_insights` per hari walau akun PAUSED |
| H04 ambil dua kali + koreksi | Lulus | sync ulang total tetap; koreksi nominal mengganti baris + audit |
| H05 halaman kedua gagal / 429 | Lulus (sintetis) | snapshot terakhir tetap, status `partial`, saran ditahan |
| H06 reach/frequency per tingkat | Lulus | `ad_period_metrics` per tingkat dari respons periode; spend tidak naik saat ganti tingkat |
| H07 atribusi order (UTM) | Belum diuji live | webhook Scalev menyala setelah subdomain; contoh order bisa diambil setelahnya |
| H08 impor CSV darurat | Lulus (sintetis) | jalur impor CSV + API tidak menjumlah dua kali |
| H09 perhitungan metrik | Lulus (sintetis) | rumus sudah diuji; cocok dengan satu iklan nyata saat bukti |
| H10 keamanan & rotasi | Belum diuji | scan token bersih; rotasi diserahkan pemilik |

## Kontrak respons Meta nyata (perbedaan vs kode lama)

- `frequency` dikirim 5–6 desimal (`1.11617`, `1.141288`); kolom `numeric(10,4)` dan validator
  hanya menerima ≤4 desimal. Perbaikan di `http-client.ts` `freqOrNull()` → `toFixed(4)`
  (commit `dab1b60`, sudah digabung ke main-g5fjx8 sebagai `74a85b6`). Diverifikasi ulang:
  periode `1.049587` → `1.0496`, `1.13545` → `1.1355`.
- Field harian `spend` string desimal, `impressions`/`inline_link_clicks` angka/string,
  `date_start`/`date_stop` YYYY-MM-DD — cocok dengan DAILY_FIELDS.
- Paginasi `paging.cursors.after` + `paging.next` — cocok.
- ID akun/iklan/kampanye: digit panjang; disamarkan di fixture.

## Fixture tersamarkan

`app/tests/fixtures/meta/` (ID asli diganti angka sintetis, nama diganti, tanpa token/URL):
- `insights-daily-7hari.json` — 8 baris harian level=ad dari rentang live (spend/impresi/klik asli).
- `insights-period-7hari.json` — reach/frequency periode (6 desimal) untuk kontrak normalisasi.
- `account-identity.json` — identitas akun (nama uji, IDR, Asia/Jakarta).

Uji kontrak: `tests/unit/meta-kontrak-fixture.test.ts` (4 tes, fetchImpl palsu, tanpa jaringan)
— memastikan fixture dibaca persis seperti kontrak nyata dan tidak ada ID asli/token/URL.

## Perintah yang dijalankan (tanpa rahasia)

- `git checkout -B hermes/meta-validasi-2 origin/main-g5fjx8` (1d327cd)
- `bash scripts/db-local.sh createdb ngajigaes_meta_v2` + migrate + seed test
- `DATABASE_URL=<v2> APP_MODE=live CONNECTORS_ENABLED=true META_GRAPH_VERSION=v21.0 \
   META_AD_ACCOUNT_IDS=<digit> META_ACCESS_TOKEN=<env> npx tsx scripts/validate-meta-live.ts`
  → identitas akun IDR/Asia/Jakarta; sinkron 7 hari `published` 282 baris; backfill 1378 baris;
  period 4 tingkat `published`.
- rekonsiliasi H02 lewat route `/api/v1/ads/reconciliations` (owner buat, finance tinjau
  dengan MFA segar): `matched`, selisih 0, tersimpan `ad_reconciliations`.
- `npm test` 704/704; `npm run typecheck` bersih.

## Angka kunci (tersamarkan)

- Akun: `act_***3673` (digit penuh hanya di env), nama asli hanya di DB, tidak di commit.
- Rentang H02: 2026-05-11..17 — 7 hari tutup TERAKHIR yang berbelanja (kampanye PAUSED sejak Mei 2026;
  rentang kosong Desember 2026 tidak dipakai).
- Total 7 hari (Ads Manager level=ad): spend 8.462.485 IDR, impresi 643.898, klik tautan 7.744.
- `ad_insights` 30 hari: 1378 baris, 102 iklan.
