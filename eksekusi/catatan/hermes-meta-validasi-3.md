# T2 · H02 yang benar + validasi akun iklan kedua (branch `hermes/meta-validasi-3`)

20 Des 2026 · branch dari `origin/main-g5fjx8` @ `40ffdfb`; cherry-pick `5020419` → `140dc09`.

## 1. Akun iklan kedua (yang berjalan sekarang)

`me/adaccounts` mengembalikan 3 akun. Hanya **satu** yang berbelanja Nov–Des 2026:

| Akun (disamarkan) | Nama | Mata uang | Zona | Status | Belanja 1 Nov–20 Des |
|---|---|---|---|---|---|
| `act_***0140` | Reseller ... 02b | IDR | Asia/Jakarta | aktif (1) | **Rp 9.166.408 / 50 hari** |
| `act_***3673` | (akun lama, sudah divalidasi) | IDR | Asia/Jakarta | aktif | Rp 0 di rentang ini |
| `act_***3054` | (ketiga) | IDR | Asia/Jakarta | aktif | Rp 0 di rentang ini |

ID penuh hanya di env (`.pgdata/meta-live.env`, izin 600). Tidak ditulis di commit, kode, atau catatan ini.

## 2. Perbaikan kebocoran ID (T2.1)

`app/tests/unit/meta-kontrak-fixture.test.ts` sebelumnya menulis ID akun asli + nama asli
sebagai pembanding negatif. Diganti:

- pola umum: setiap deret digit ≥12 di fixture **wajib** ada di daftar ID sintetis yang
  terdaftar di fixture itu sendiri (`ad_id`, `campaign_id`, `adset_id`, `account_id`,
  `account-identity.id`); selain itu gagal;
- nama asli diganti asersi bahwa fixture memakai nama sintetis (`Iklan uji`);
- tidak ada lagi ID/nama asli di berkas apa pun (`git grep` bersih).

Uji: `tests/unit/meta-kontrak-fixture.test.ts` **4/4 lulus**.

## 3. Sinkron nyata ke DB terpisah `ngajigaes_meta_v3`

Perintah (tanpa rahasia):

```
DATABASE_URL=<db v3> APP_MODE=live CONNECTORS_ENABLED=true META_GRAPH_VERSION=v21.0 \
  META_AD_ACCOUNT_IDS=<akun 0140> META_ACCESS_TOKEN=<env> \
  META_SYNC_SINCE=2026-12-13 META_SYNC_UNTIL=2026-12-19 \
  npx tsx scripts/validate-meta-live.ts
```

Hasil:
- identitas akun terbaca: IDR / Asia/Jakarta (mata uang & zona sesuai syarat konsolidasi);
- sinkron manual 7 hari `2026-12-13..19`: `published`, **28 baris**, 11 iklan;
- backfill 30 hari: `published`, **157 baris**;
- period 4 tingkat: account 1 · campaign 2 · adset 8 · ad 11 baris → `published`;
- `ad_insights` total akun nyata: **160 baris, 27 iklan, Rp 7.065.776**.

Catatan penting: `db:seed:test` membawa akun simulasi (`1200000001`, 180 baris). Semua angka
di atas difilter `ad_accounts.account_ext = akun nyata`, jadi tidak tercampur data sintetis.

## 4. Tabel H01–H10

| Hipotesis | Status | Sumber bukti |
|---|---|---|
| H01 akses baca + akun terkait | **Lulus** | identitas via Graph v21.0 (IDR/Asia/Jakarta); akun di luar daftar ditolak **sebelum** request (`MetaAccessError`, skrip `validate-meta-rotasi.ts`); hanya GET. Token masih over-privileged → butir 4 brief, lihat §6 |
| H02 rekonsiliasi 7 hari | **Lulus (selisih pembulatan Rp4)** | ekspor Ads Manager (UI) akun `02b` `2026-12-13..19` dibandingkan API: **6/7 hari identik persis**; `12-19` selisih Rp4 (36.671 vs 36.675) pada 1 iklan `bukan halu jodoh \| CBO 181226` + 1 impresi. Total spend API 1.868.874 vs CSV 1.868.878 (Δ0,0002%), impresi Δ1, klik 802 = 802. 11/11 ad_id CSV ada di DB. Berkas: `/root/.hermes/logs/h02_meta_ads_7d.csv` (izin 600, di luar repo) |
| H03 iklan tanpa order / dihentikan tetap berbiaya | **Lulus** | 27 iklan (termasuk yang berhenti tayang, mis. 4 iklan berhenti 2026-12-15) tetap punya baris `ad_insights` per hari dengan spend > 0 |
| H04 ambil dua kali + koreksi | **Lulus** | run kedua: 160 baris / Rp 7.065.776 **identik**, 0 baris baru |
| H05 halaman kedua gagal / 429 / akses dicabut | **Lulus (sintetis)** | `tests/integration/meta-sinkron.test.ts`: status `partial`, `PAGE_FAILED`, snapshot lengkap tetap, saran ditahan, request terbatas; akses dicabut → `ACCESS_DENIED`, `META_ACCESS_ERROR`, data lama tetap |
| H06 reach/frequency per tingkat | **Lulus** | `ad_period_metrics` terisi 4 tingkat; account reach 44.633 freq 2.4347; spend level akun = jumlah level iklan (dicek 2026-12-13: 392.491 = 392.491) |
| H07 atribusi order (UTM) | **Menunggu** | webhook Scalev belum dipasang (sengaja). Bidang UTM tidak ada di sampel API 4.326 order |
| H08 impor CSV darurat | **Lulus (sintetis)** | `tests/integration/meta-csv-atribusi.test.ts` — CSV + API tidak menjumlah dua kali. Uji dengan CSV Ads Manager nyata menunggu ekspor di H02 |
| H09 perhitungan metrik | **Lulus (sintetis)** | `tests/unit/meta-domain.test.ts` — desimal presisi, pembulatan sekali setelah agregasi. Cocokkan satu iklan nyata dengan Ads Manager menunggu ekspor |
| H10 keamanan & rotasi token | **Sebagian** | scan token bersih; token **palsu** → `MetaAccessError`, tanpa penulisan DB (`scripts/validate-meta-rotasi.ts`). Rotasi token asli = keputusan pemilik |

## 5. Kontrak respons (perbedaan vs kode)

- `ad_insights` punya kolom `report_date` + `link_clicks` (bukan `date_start`/`inline_link_clicks`).
- Spend level akun = jumlah level iklan setelah data stabil (diverifikasi satu hari penuh).
- `frequency` 5–6 desimal dinormalisasi ke 4 desimal (sudah ada di main).

## 6. Yang masih perlu pemilik (bukan pemblokir aktivasi)

1. **Token baca saja (H01 butir 4)** — System User di Business Manager, izin `ads_read` saja
   pada akun `02b`; setelah ada, H01 diulang dengan token itu dan izinnya dicatat.
2. **Rotasi token (H10)** — langkah: buat token baru → set `META_ACCESS_TOKEN` → satu request
   baca → alihkan referensi → satu sinkron lengkap; penonaktifan token lama diputuskan pemilik.
3. **Webhook Scalev (H07)** — menunggu subdomain + secret.

## 7. Gerbang

lint 0 · typecheck 0 · unit 700/700 · integrasi 321/321 (34 berkas) · build lulus.

**Status akhir: SIAP DIAKTIFKAN (dengan catatan)** — H02 terbukti dengan sumber berdiri sendiri (ekspor Ads Manager), selisih Rp4 murni pembulatan. H01 butir 4 (token baca saja), H07 (webhook Scalev), dan H10 (rotasi token) tetap menunggu pemilik, tidak memblokir pemakaian harian fitur baca/rekonsiliasi.
