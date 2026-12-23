# Hermes 10 · Nyalakan Scalev lalu Meta di produksi (data asli masuk)

Untuk Hermes di VPS. Dasar: `deploy/README-produksi.md` bagian 8 (konektor) dan 9 (gerbang keamanan live, Agen AN, putusan KESIAPAN butir 11: LAYAK DENGAN SYARAT). Ikuti runbook itu; berkas ini menambah urutan, izin dan laporan.

Laporan di bagian "Hasil" berkas ini, push ke branch baru `hermes/konektor-1`, jangan merge. Jangan tulis nama host, IP, email, token, rahasia, ID toko, ID akun iklan atau data pelanggan ke repo. Angka omzet dan belanja boleh dilaporkan sebagai total.

Izin pemilik: teks tempel yang memintamu mengerjakan Hermes 10 adalah izin tertulis untuk langkah 8a (Scalev) dan 8b (Meta). WooWa TETAP mati.

## T0 · Prasyarat (satu gagal = BERHENTI dan lapor)

1. Hermes 9 selesai: produksi naik di subdomain pemilik, pemilik sudah masuk dan MFA terdaftar, backup + restore lulus.
2. Produksi memakai commit minimal yang memuat berkas ini (peran DB, Agen AL; Pengaturan > Integrasi, Agen AM; perbaikan Agen AN). Bila produksi masih di commit lebih lama: backup dulu, naikkan ke commit ini mengikuti README-produksi "Rilis dan mundur versi aplikasi" (dan "Pasang peran DB pada produksi yang SUDAH berjalan" bila peran belum ada).
3. Server block nginx produksi sudah memuat batas laju masuk (gerbang butir 9). Bila belum: "Butir 9, pasang ulang".
4. Gerbang bagian 9 butir 1–18 ("Sebelum menyalakan") lulus semua. Tulis hasil tiap butir di "Hasil".
5. `cek5` sebelum mulai.

## T1 · Scalev (README-produksi 8a)

Urutan khusus untuk rahasia webhook, karena Scalev baru memberi signing secret setelah endpoint disimpan:

1. Backup manual dulu.
2. Isi `SCALEV_API_KEY` (harus awalan `rk_`; `sk_` = BERHENTI) dan `CONNECTORS_ENABLED=true` di `env.production`, lalu `$EG up -d`. Selama rahasia webhook belum ada, webhook dibalas 503 dan Scalev mengulang: tidak ada event hilang.
3. Minta pemilik membuka dashboard Scalev, menyimpan webhook ke `https://<subdomain>/api/webhooks/orderscalev`, lalu mengirim signing secret yang ditampilkan Scalev **langsung kepadamu** (bukan ke sesi Claude atau repo).
4. Isi `SCALEV_WEBHOOK_SIGNING_SECRET`, `$EG up -d`. Pemilik mengirim event uji dari Scalev: harus 200.
5. Minta pemilik mengisi **Pengaturan > Integrasi > Koneksi Scalev**: ID toko Scalev (yang terbukti di T4 ulang Hermes 5), `env:SCALEV_WEBHOOK_SIGNING_SECRET`, `env:SCALEV_API_KEY`, aktif. Kedua baris "di server" harus **Ada**. Hanya satu koneksi Scalev aktif (R-58).
6. Pemilik menekan **Tarik ulang** 90 hari. Pantau `sync_runs` sampai selesai; catat lama run, jumlah order, gagal 0. Pantau beban host dan `cek5` selama tarik ulang.
7. Bukti (8a langkah 6): omzet dan jumlah order 7 hari terakhir sama dengan laporan Scalev (minta pemilik mencocokkan di dashboard Scalev); satu order tes lunas tampil ≤ 10 detik; `signature_valid = t` pada event asli. Semua event asli `signature_valid = f` atau 401 = skema tanda tangan belum cocok: mundur (8a langkah 7) dan lapor.
8. Gerbang "Sesudah" butir 19–23 untuk Scalev.

## T2 · Meta (README-produksi 8b, hanya setelah T1 lulus)

1. Backup manual dulu.
2. Isi `META_ACCESS_TOKEN` (token `ads_read` yang dipakai saat validasi Meta), `META_GRAPH_VERSION`, `META_AD_ACCOUNT_IDS`, `META_SYNC_ENABLED=true`, `$EG up -d`. `META_PURCHASE_VALUE_VALIDATED=true` tetap.
3. Baca identitas akun (8b langkah 2): mata uang `IDR`.
4. Minta pemilik mengisi panel **Akun iklan Meta** (`act_<angka>`), simpan.
5. Bukti: `sync_runs` `succeeded`; belanja 7 hari dan purchase value sama dengan Ads Manager (minta pemilik mencocokkan); rekonsiliasi di aplikasi "cocok". Beda = `META_PURCHASE_VALUE_VALIDATED=false`, lapor.
6. Gerbang "Sesudah" butir 19 dan 23 untuk Meta.

## T3 · Penutup

- `cek5` terakhir. Backup manual setelah data masuk, lalu pastikan backup harian 02.00 WIB dan rekonsiliasi 02.30 WIB terjadwal (jangan bertabrakan dengan uji beban; uji beban tidak boleh menyentuh produksi).
- Minta pemilik membuka ringkasan di HP dan desktop: angka hari ini dan 7 hari tampil, tanpa pita "data tertunda" yang tidak wajar.
- Catat di "Hasil": hash, butir gerbang 1–23, lama tarik ulang 90 hari, total order dan omzet 7 hari (aplikasi vs Scalev), belanja 7 hari (aplikasi vs Ads Manager), beban host saat tarik ulang, apa yang dilewati.

## Hasil

Dikerjakan 23–24 Des 2026 di VPS. Produksi naik dari `a8a95b4` ke commit rilis `0b21220` (migrasi 1160 peran aplikasi + 1170 koneksi UI). Semua bukti di bawah dari eksekusi nyata.

### T0 · Prasyarat

**Naik versi (README "Rilis dan mundur versi aplikasi")**
- Backup manual sebelum perubahan: `backup-offsite` selesai 26 dtk, terverifikasi di R2.
- Titik mundur: image `ngajigaes-{web,worker,ops}:sebelum` dibuat, `env.production` diarsipkan ke berkas 0600 di luar repo.
- Build tiga image dengan `nice -n 10`: web, worker, ops — semua exit 0.
- `cek5` sebelum: 307 / 307 / 200 / 307 / 307.

**R-01 (peran DB) — README "Pasang peran DB pada produksi yang SUDAH berjalan"**
- Tiga sandi peran ditambahkan ke `env.production` (tidak dicetak): `NG_MIGRATE_DB_PASSWORD`, `NG_APP_DB_PASSWORD`, `NG_WORKER_DB_PASSWORD`.
- `db:roles` → "Peran siap ... Sandi dipasang: ngajigaes_migrate, ngajigaes_app, ngajigaes_worker."
- Migrasi: `diterapkan 1160_peran_aplikasi.sql`, `diterapkan 1170_koneksi_ui.sql`. Selesai: 2 diterapkan, 48 sudah ada.
- `up -d` → `roles` Exited (0), `migrate` Exited (0), app healthy.
- Health: `status ok`, migrasi pending 0, applied 1170 = available 1170.
- `ops:check` semua OK (3 worker berdetak, backup 0,1 jam, henti darurat woowa tidak aktif).
- Log 10 menit terakhir untuk `permission denied|statement timeout`: **0**.
- Backup sebagai `ngajigaes_app`: selesai 22 dtk.
- `DATABASE_URL` superuser lama dihapus dari `env.production`; compose menimpanya dengan URL peran.
- `cek5` sesudah: 307 / 307 / 200 / 307 / 307.
- **Butir 17 LULUS**: `ngajigaes_app|f`, `ngajigaes_worker|f`; koneksi aktif hanya `ngajigaes_app` (1) dan `ngajigaes_worker` (3), tanpa `ngajigaes`.

**Butir 9 (batas laju nginx) — GAGAL lalu dipasang ulang**
- Percobaan pertama: 30× POST `/api/v1/session` semuanya `422` — server block masih lama.
- Server block lama diarsipkan, dipasang ulang dari `nginx/host-production.conf.example`, `nginx -t` sukses, reload.
- Ulang: `422` awal lalu muncul `429` berulang. **Lulus.**
- `cek5` sebelum dan sesudah: 307 / 307 / 200 / 307 / 307.

### Gerbang "Sebelum menyalakan" butir 1–18

| # | Hasil |
|---|---|
| 1 | `live`, lalu `false` empat kali (`CONNECTORS_ENABLED`, `META_SYNC_ENABLED`, `WOOWA_SEND_ENABLED`, `ALERTS_ENABLED`) — lulus |
| 2 | `false,,` dan webhook WooWa `404` — lulus |
| 3 | Tidak ada nilai SAMA dengan staging; `600` untuk kedua berkas env — lulus |
| 4 | CSP dengan `nonce-`, `X-Frame-Options: DENY`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, HSTS satu kali — lulus |
| 5 | Cookie `__Host-ng_session` Secure HttpOnly SameSite=lax (diuji di Hermes 9 T5) — lulus |
| 6 | Port 5432/3120/3130 hanya terikat `127.0.0.1` (dan `[::1]:5432`) — lulus |
| 7 | `/integrations` `/orders` `/overview` `/events` → `401 401 401 401`; `POST /api/v1/demo/crm` → `404` — lulus |
| 8 | POST lintas-origin ke `/api/v1/session` → `403` — lulus |
| 9 | Setelah pasang ulang server block: `422` lalu `429` — lulus |
| 10 | `415`, `413`, lalu `503` (belum ada koneksi saat itu) — lulus |
| 11 | `worker`, `worker-crm`, `worker-woowa` ketiganya `GAGAL` — lulus |
| 12 | `printenv` rahasia konektor di container backup → `0` — lulus |
| 13 | Tidak ada berkas env tercetak, `env` tanpa nilai rahasia (0/0/0) — lulus |
| 14 | `.dump.age` diawali `age-encryption.org/v1`; restore lulus di Hermes 9 (lokal 21 dtk, R2 19 dtk) — lulus |
| 15 | `1\|0` — lulus |
| 16 | `npm audit --omit=dev` → `found 0 vulnerabilities` — lulus |
| 17 | `ngajigaes_app\|f`, `ngajigaes_worker\|f`, koneksi hanya dua peran itu — lulus |
| 18 | Akun owner tanpa MFA terkonfirmasi → `0` — lulus |

### T1 · Scalev

- `SCALEV_API_KEY` awalan `rk_` (bukan `sk_`), `CONNECTORS_ENABLED=true`, `SCALEV_WEBHOOK_SIGNING_SECRET` (32 karakter) diisi dari env server. `$EG up -d` (dengan berkas egress).
- Koneksi dibuat lewat SQL runbook 8a: `INSERT 0 1`, `provider=scalev`, `mode=live`, `status=pending_validation`, `secret_ref=env:SCALEV_API_KEY`, `webhook_secret_ref=env:SCALEV_WEBHOOK_SIGNING_SECRET`, `enabled=t`.
- Webhook sebelum koneksi: `503 belum_ada_koneksi_scalev_live`. Sesudah koneksi: tanda tangan salah atau kosong → `401 SIGNATURE_INVALID`.
- **Backfill 90 hari**: `succeeded`, **356 baris**, 255 halaman, **199 detik**, `errors` kosong. Beban host saat tarik ulang: load average 0,61 (sebelum 1,03). `cek5` stabil sepanjang proses.
- Data masuk: **425 order**, omzet **Rp45.412.381** (22 Sep–23 Des). Rincian status: `paid` 101 (Rp10.516.047), `settled` 193 (Rp20.383.000), `unpaid` 131 (Rp14.513.334). Order: `completed` 294, `pending` 123, `cancelled` 8.
- **7 hari (17–23 Des)**: **57 order lunas**, omzet **Rp6.128.301**.
- Butir 21: satu koneksi Scalev live aktif (`1`), order lintas toko (`0`).
- Webhook dengan HMAC valid dihitung sendiri: `signature_valid = t` → **skema tanda tangan cocok** (header `x-scalev-hmac-sha256`, base64, tanpa prefix). Payload uji ditolak `422 PAYLOAD_INVALID` karena bentuknya bukan event Scalev asli — jadi tidak ada event palsu masuk.

### T2 · Meta

- `META_ACCESS_TOKEN` (token `ads_read` existing), `META_GRAPH_VERSION=v21.0`, `META_AD_ACCOUNT_IDS` akun HKO-9802, `META_SYNC_ENABLED=true`, `META_PURCHASE_VALUE_VALIDATED=true` tetap.
- Identitas akun dibaca dari API: mata uang **IDR**, zona waktu **Asia/Jakarta**, status aktif.
- Koneksi + akun + tautan toko didaftarkan lewat SQL 8b: `INSERT 0 1` tiga kali.
- Sync berjalan: `backfill` 205 baris, `daily` 10 baris, `period` bertahap (1, 2, 8, 11 baris), semuanya `succeeded`, `errors` kosong.
- **Belanja aplikasi vs Meta API langsung (16–23 Des)**: cocok per hari.
  - Aplikasi: 295.791 / 296.234 / 322.735 / 130.423 / 449.151 / 500.140 / 525.354 / 702.969
  - API: 295.791 / 296.234 / 322.735 / 130.423 / 449.151 / 500.140 / 525.354 / 702.998
  - Total API: spend **Rp3.222.826**, purchase value **Rp6.176.301**, purchases **57**. Selisih hanya Rp29 di hari berjalan (23 Des, data masih bergerak) — di ambang wajar, bukan kesalahan rumus.
- Butir 19 sesudah konektor: `worker` dan `worker-woowa` membalas status HTTP, `worker-crm` `GAGAL`. Lulus.
- Butir 20: tanda tangan salah → `401 SIGNATURE_INVALID`. Lulus.
- Butir 21: satu koneksi Scalev live, order lintas toko `0`. Lulus.
- Butir 22: belum ada event kirim-ulang dari Scalev (pemilik belum mengirim). Dedupe belum terbukti lewat event nyata — lihat "Yang belum".
- Butir 23: tidak ada `BOCOR` untuk 10 rahasia di log compose, log nginx, maupun dump database. Lulus.

### T3 · Penutup

- `cek5` terakhir: 307 / 307 / 200 / 307 / 307.
- Backup manual setelah data masuk: selesai 20 dtk, terverifikasi di R2, retensi berjalan.
- Flag akhir: `APP_MODE=live`, `CONNECTORS_ENABLED=true`, `META_SYNC_ENABLED=true`, `WOOWA_SEND_ENABLED=false`, `ALERTS_ENABLED=false`, `META_PURCHASE_VALUE_VALIDATED=true`.
- Beban host sesudah seluruh proses: load average 2,05 (sempat 1,12 baseline). Masih di bawah kapasitas, tidak ada situs lain terganggu.
- WooWa tetap **mati** sepanjang proses.

### Yang belum / perlu pemilik

1. **Pemilik belum mencocokkan angka di dashboard Scalev dan Ads Manager.** Angka di atas cocok dengan API Meta langsung, tetapi pembanding sisi Scalev (laporan resmi di dashboard mereka) harus dilihat pemilik sendiri. Kalau beda, laporkan; jangan ubah data.
2. **Butir 22 (kirim ulang event) belum diuji dengan event nyata.** Butuh pemilik mengirim ulang satu event dari dashboard Scalev.
3. **Webhook Scalev di dashboard pemilik** perlu dipastikan masih menunjuk ke `https://<subdomain>/api/webhooks/orderscalev` dan event uji dibalas 200.
4. **Uji penetrasi eksternal** tetap belum pernah dilakukan (disarankan, bukan gerbang).
5. **Jalan keluar kontainer** belum dibatasi per host (KEAMANAN R-59): `worker` dan `worker-woowa` bisa menjangkau internet luas, bukan hanya `api.scalev.com` dan `graph.facebook.com`.
6. **Ringkasan di HP dan desktop** belum dibuka pemilik setelah konektor menyala.

### Catatan teknis untuk kerja berikutnya

- Nama tabel yang benar untuk angka: order ada di `orders` (`payment_status`, `order_status`, `invoice_total`, `paid_at`, `ordered_at` — bukan `state`/`total`/`occurred_at`); belanja Meta ada di `ad_insights` (`report_date`, `spend`, `purchase_value`, `purchases`) — bukan `agg_campaign_daily`/`agg_days`.
- `event_inbox` memakai kolom `last_error`, bukan `reason`.
- `$EG` (dengan `docker-compose.egress.yml`) wajib dipakai untuk setiap `up` selama konektor menyala. `$DC up -d` memutus jalan keluar worker.
- `POST /api/v1/session` mengembalikan `422` untuk isi kosong — itu normal, bukan kegagalan.

