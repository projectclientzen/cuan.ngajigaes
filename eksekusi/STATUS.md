# Status implementasi NgajiGaes

**Saat ini (18 Des 2026)** · P0 sampai P3 selesai lokal dengan data simulasi di `app/` dan sudah digabung ke `main-g5fjx8` (P3 produk 009c626, P3 keuangan 6e95ec8). P4 Meta dan P5 CRM selesai versi simulasi dan digabung. Penyambungan P3↔P4 (HPP berversi, belanja dari P4, impor CSV, invarian omzet) juga sudah digabung. P6 WooWa dengan transport tiruan juga sudah digabung. P7 selesai lokal dan sudah ditinjau orchestrator serta digabung (18 Des 2026): mesin saran iklan, uji beban, operasi dan laporan kesiapan ([KESIAPAN.md](KESIAPAN.md)). Rencana aktivasi bertahap: [RENCANA-AKTIVASI.md](RENCANA-AKTIVASI.md). **Fase A selesai lokal (18 Des 2026):** Agen K (merge 00aa36c: alarm terkunci perekam saja, retensi 9 jenis + koreksi/hapus data pelanggan `privacy.manage`, U04 stabil 20×, seed WooWa sintetis, uji live mati) dan Agen J (merge 0fd17ae: rekonsiliasi Meta 7 hari dengan empat mata dan MFA, CPA dari penjualan bersih, U07, F16). Retest setelah keduanya: unit 643, integrasi 307, build OK, e2e demo 152 + 7 dilewati, e2e P4 10. Nilai B4 (retensi) dan B5 (alarm) masih usulan sampai pemilik memutuskan. H02/U25 tetap menunggu bukti Meta nyata (Fase 0). Pelindung DELETE retensi (`ng.retention_purge`) perlu diperketat sebelum staging. **Fase 1 latihan lokal (19 Des 2026, Agen L, merge 1a3107f):** paket `deploy/` (Dockerfile, compose staging, nginx/Caddy, systemd, env contoh semua flag mati) dan latihan di Docker dengan TLS self-signed: SSE lewat proksi tanpa buffering (hello 0,02 dtk, heartbeat 15 dtk), X-Forwarded-For ditimpa proksi, cookie Secure + HSTS, port DB/app tidak terbuka, backup age ke penyimpanan tiruan luar VPS + restore lulus, uji beban 100k order 10 pengguna p95 ringkasan 2.276 ms (batas 3.000, margin tipis). Wajib diulang di VPS nyata: TLS Let's Encrypt, firewall vs Docker, penyedia backup, kapasitas. Bukti: `eksekusi/bukti-ops/fase1-latihan/`. Keputusan pemilik: [KEPUTUSAN-B1-B5.md](KEPUTUSAN-B1-B5.md). **19 Des 2026 lanjutan:** Agen M (merge f88869f: pelindung retensi berbasis peran DB 0960, header keamanan + CSP bernonce, CSRF, alat Fase 0 Scalev/WooWa, status saran di ponsel; [KEAMANAN.md](KEAMANAN.md)) dan Agen N (merge validasi Hermes: Meta mengirim frequency 5–6 desimal sehingga sinkron period gagal; dinormalisasi 4 desimal, skrip `scripts/validate-meta-live.ts` manual dan GET saja; rekonsiliasi versi Hermes f7ab6c1 tidak dipakai). Retest: unit 700, integrasi 317, build OK, e2e demo 161 + 7 dilewati, P4 10. Hermes (validasi Meta nyata) sudah mulai: H01, H03 idempotensi, H04 terbukti menurut laporan commit-nya; laporan resmi dan H02 7 hari berbelanja belum ada. B6: VPS Contabo pemilik dipakai untuk staging, pemasangan oleh Hermes ([PROMPT-HERMES-STAGING.md](PROMPT-HERMES-STAGING.md)). **22 Des 2026, QC hasil Hermes 3 (merge 15bc147):** (1) Scalev nyata: pemetaan ke API asli (`orderlines`, `paid_time`, `net_revenue`, detail di root, `next_cursor`), 4.326 order cocok Rp153.898.160, uang teks ambigu ditolak, status tak dikenal tidak lagi jadi pending, rute `/api/webhooks/orderscalev` (test_event tanpa tulis, >1 koneksi = 409), 5 sampel tersamarkan. Webhook nyata belum dipasang (sengaja). (2) Meta akun iklan kedua: H01, H03, H04, H06 lulus data nyata; H02 lulus bersyarat terhadap ekspor Ads Manager (selisih Rp4 di hari terakhir, ulang setelah stabil). (3) Staging: override VPS (loopback 127.0.0.1:3120, batas CPU/RAM, tuning PostgreSQL) dan server block nginx host contoh, belum aktif; uji beban ulang jam sepi belum dikerjakan. (4) Inventaris DB VPS: `ngajigaes_meta_live` memuat nama pelanggan Scalev asli, usul dihapus (menunggu pemilik). Retest: unit 704, integrasi 321, build OK, e2e demo 161 + 7, P4 10. Selesai lokal tidak mengizinkan deployment. Validasi Meta nyata oleh Hermes (`eksekusi/PROMPT-HERMES.md`). Pemilik sendiri menghubungkan repo ke Vercel untuk preview demo. Tidak ada konektor asli atau push ke `main`. Baca [rencana teknis](IMPLEMENTASI.md) dan [matriks uji](UJI.md).

Biarkan baris riwayat yang sudah ada. Setiap sesi memperbarui status saat ini, menambah bukti dan menulis tindakan berikutnya. Status lokal dapat berupa Belum mulai, Berjalan, Terhambat atau Selesai lokal. Verifikasi eksternal dan izin rilis dicatat terpisah.

| Tahap | Hasil | Status lokal | Bukti, penghambat dan langkah selanjutnya |
|---|---|---|---|
| P0 | Fondasi, UI dan sesi demo | Selesai lokal | Next.js 16 + TS di `app/`, sesi demo 5 peran, RBAC server, shell sesuai desain. Bukti `bukti/P0/`, tes smoke |
| P1 | Ringkasan → order → iklan | Selesai lokal (simulasi) | /ringkasan, /data, /data/[id], /iklan, /iklan/[id], /target, /pengaturan + Meta tertunda. lint, typecheck, 138 tes unit, build, 67/67 e2e lulus. Bukti `bukti/P1/` (1440 & 390). Berikutnya: tinjauan pemilik, lalu P2 |
| P2 | PostgreSQL, akses, Scalev, SSE | Selesai lokal (simulasi) | Auth per toko, webhook Scalev simulasi, SSE di atas PostgreSQL. U01, U12, U15, U16, U17, F13, F14 lulus lokal (lihat UJI.md). Belum ada koneksi Scalev nyata. Ditinjau orchestrator dan digabung |
| P3 | Keuangan, target, produk, eksperimen | Selesai lokal | Ditinjau orchestrator dan digabung. Nilai kontrol Rp52.007.000 / 28.176.825 cocok di demo dan PostgreSQL. Unit 362, integrasi 171, e2e 95 lulus + 6 bukti dilewati. Catatan: `eksekusi/catatan/agen-B-p3-keuangan.md`, `agen-C-p3-produk.md`. Disambung ke P4 oleh Agen G (`agen-G-p3p4-sambung.md`): HPP berversi, pagu tes dari rencana bulanan, belanja dari ad_insights, invarian per produk + belum terpetakan = omzet toko. Sisa simulasi: fee kontribusi produk dari fixture |
| P4 | Meta Ads Insights | Selesai lokal (simulasi) | Ditinjau orchestrator dan digabung. Unit 376, integrasi 196, e2e demo 95 + e2e P4 PostgreSQL 8 lulus. Klien HTTP Meta terkunci (CONNECTORS_ENABLED, META_SYNC_ENABLED mati). Menunggu validasi Hermes H01–H10; UI impor CSV sudah ada (Agen G); rekonsiliasi 7 hari belum ada UI. Catatan: `eksekusi/catatan/agen-D-p4-meta.md` | Siapkan adaptor dan kegagalan parsial |
| P5 | CRM, editor dan pemantauan | Selesai lokal (simulasi) | Ditinjau orchestrator dan digabung. Kontak, tugas, pipeline, editor, Pantau jalan di demo (in-memory) dan PostgreSQL. Unit 419, integrasi 209, e2e demo 110 + P4 8 lulus. Pesan hanya dicatat di flow_history, tanpa transport. Pemicu dari webhook Scalev belum disambung; templat pesan menunggu P6. Catatan: `eksekusi/catatan/agen-E-p5-crm.md` | Simulasi tanpa kirim |
| P6 | WooWa dan broadcast | Selesai lokal (simulasi) | Ditinjau orchestrator dan digabung. Transport perekam saja (adaptor nyata terkunci tanpa kode jaringan; tes memantau fetch/http/https/net = 0). Broadcast draf sampai evaluasi ulang per penerima, persetujuan hanya pemilik + MFA, STOP lintas kampanye dan alur P5, henti darurat. Unit 500, integrasi 241, e2e demo 116 + P4 10 lulus. Belum: kontrak API WooWa, webhook publik, seed telepon mode test, metrik pemulihan 72 jam, kirim ulang. Catatan: `eksekusi/catatan/agen-H-p6-woowa.md` | Transport tiruan dan pengujian STOP |
| P7 | Saran bisnis, QA dan kesiapan operasi | Selesai lokal (simulasi) | Ditinjau orchestrator dan digabung; uji ulang orchestrator sama (unit 547, integrasi 259 dua kali, e2e demo 137 + P4 10). Mesin saran PRD 17 (U11), UJI.md diperbarui (53 ID: 40 lulus lokal, 2 belum diuji, 11 menunggu bukti eksternal), uji beban 100.000 order p95 1,96 dtk, OPERASI.md dengan latihan backup→restore lokal, KESIAPAN.md. Unit 547, integrasi 259, e2e demo 137 + P4 10 lulus. Catatan: `eksekusi/catatan/agen-I-p7-rilis.md`. Tidak mengizinkan deployment | Bukti eksternal Hermes/WooWa/Scalev, VPS |

## Pemeriksaan eksternal

| Sumber | Status | Bukti yang masih diperlukan |
|---|---|---|
| Scalev | API baca tervalidasi (22 Des 2026), webhook belum | Pemetaan API nyata cocok 4.326 order (Rp153.898.160). Masih perlu: webhook nyata + tanda tangan (menunggu subdomain), event refund nyata, UTM |
| Meta | Sebagian besar tervalidasi (22 Des 2026) | H01, H03, H04, H06 lulus data nyata; H02/U25 bersyarat (ulang 19 Des). Masih perlu: token baca saja, rotasi token (H10), atribusi UTM (H07) |
| WooWa Eco | Simulasi (belum diuji eksternal) | Sesi, batas, penghentian, pesan uji berizin, bukti callback dan hasil aktual |
| VPS dan domain | Staging sebagian (VPS pemilik) | Stack staging jalan terisolasi, backup + restore lokal lulus. Masih perlu: subdomain, TLS, backup luar VPS, uji beban jam sepi (gagal p95 4,6 dtk di jam sibuk), uji XFF di belakang proksi |
| Produksi | Belum diaktifkan | Tinjauan pemilik sesuai lingkup yang akan dirilis |

## Catatan per sesi

Salin blok ini saat pekerjaan dimulai. Jangan sertakan kredensial atau identitas pelanggan.

- Waktu WIB, tahap dan tujuan
- Perubahan berkas, keputusan teknis serta perbedaan dari desain
- Perintah yang telah dijalankan dan hasilnya
- Cara menjalankan ulang, alamat lokal dan rute siap diuji
- ID tes, lingkungan, bukti dan kasus yang belum lulus
- Kendala spesifik, bagian yang masih simulasi dan langkah berikutnya


### 16 Des 2026 · P0–P1

- **Tujuan**: P0 fondasi dan P1 alur ringkasan → order → iklan sampai dapat didemokan lokal.
- **Keputusan**: Next.js 16.5 App Router, React 19, TypeScript 5.9 strict, CSS Modules + token (tanpa Tailwind/chart lib), iron-session, zod, vitest, Playwright. State demo in-memory per proses (`src/server/demo-state.ts`), pindah ke PostgreSQL di P2. `APP_MODE=live` menolak jalan tanpa konektor; rute demo 404 di live.
- **Keamanan**: server dev/start hanya di `127.0.0.1`; izin diperiksa di setiap rute API, `Cache-Control: private, no-store`; ekspor CSV terlindung dari rumus; belanja iklan disembunyikan untuk peran tanpa `ads.read`; logout menghapus kata kunci pencarian dari sessionStorage.
- **Perintah**: `cd app && npm ci && npm run lint && npm run typecheck && npm test && npm run build && npm run test:e2e` → semua lulus (138 unit, 67 e2e).
- **Jalankan**: `cd app && npm run dev` → http://localhost:3100/masuk → "Masuk ke simulasi".
- **Beda dari desain**: detail iklan berupa halaman `/iklan/[id]` (desain: modal); /data menambah baris ringkasan jumlah & omzet; /target menambah riwayat revisi; selisih jarak 5–7 px di beberapa panel.
- **Masih simulasi**: Scalev, Meta Ads, WooWa, target & keputusan (in-memory, hilang saat restart). Halaman Keuangan, Produk, Kontak, Pipeline, Broadcast masih placeholder (P3–P6).
- **Ditunda ke P2**: pencarian order pindah dari query string API ke body; laju target mode live memisah hari berjalan; rate-limit login dan autentikasi nyata.

### 16 Des 2026 · P2 penutup

- **Tujuan**: menutup bukti P2 (U12/F13, U15), membersihkan debug SSE, memperbarui status dan matriks uji.
- **Berkas**: `app/tests/integration/akses-toko.test.ts`, `app/tests/integration/live-u15.test.ts`; hapus dua `console.log` `LIVE_DEBUG` di `app/src/server/live/stream.ts`.
- **Hasil**: lint bersih, typecheck bersih, 217 tes unit, 111 tes integrasi (13 berkas, tanpa skip setelah `db:migrate` + `db:seed:test`), build berhasil, 67/67 e2e. `bukti/` dikembalikan dengan `git checkout -- bukti/` setelah e2e.
- **U15 (replay lokal)**: 100 event valid (50 per toko) lewat webhook → `applyInboxEvent` → frame `change`, 3 run: 100/100 dalam 10 dtk, p50 ≈ 20 ms, p95 ≈ 24 ms, maks ≈ 52 ms, nol kebocoran antartoko. Angka ini murni lokal pada satu proses dan satu PostgreSQL; bukan ukuran produksi.
- **Bukti koneksi nyata**: belum ada. Scalev, Meta, WooWa tetap simulasi; semua pengiriman keluar mati.
- **Keputusan pemilik (16 Des 2026)**: order yang webhook-nya hilang lalu dipulihkan rekonsiliasi mendapat satu job pascapembelian (kunci dedupe `postpurchase:<orderId>`), hanya bila `paid_at` tidak lebih tua dari batas usia. Bawaan 24 jam, env `RECONCILE_POSTPURCHASE_MAX_AGE_HOURS` (divalidasi di `env.ts`, >0 dan ≤720). Order lebih tua dicatat di `audit_log` (`postpurchase.skipped_age`, tanpa PII). Backfill tetap tidak pernah membuat job. Job hanya baris antrean; pengiriman WooWa (P6) belum ada dan tetap mati.
- **Cara ulang**: `cd app && npm ci && npm run db:up && export DATABASE_URL=$(cat .pgdata/database-url) && npm run db:migrate && npm run db:seed:test && npm run test:integration`.
- **Berikutnya**: P3 (keuangan, target, produk) setelah tinjauan; uji ekspor/keuangan CS diulang pada API keuangan P3.

### 18 Des 2026 · P7

- **Tujuan**: mesin saran iklan (PRD 17), uji akhir dan UJI.md, uji beban, operasi dan kesiapan rilis.
- **Hasil**: lihat [catatan Agen I](catatan/agen-I-p7-rilis.md). Saran: `src/domain/saran.ts`, `GET /api/v1/ads/suggestions`, migrasi 0800, UI di iklan/detail/ringkasan, bukti `bukti/P7/`. Beban: `npm run perf:seed && npm run perf:run`, hasil `eksekusi/bukti-perf/` (p95 ringkasan 1.959 ms pada 100.000 order dan 10 pengguna; sebelum perbaikan 8,3 dtk). Operasi: `npm run ops:check|ops:drill`, `eksekusi/OPERASI.md`, log `eksekusi/bukti-ops/`.
- **Perintah**: lint 0 error, typecheck bersih, 547 unit, 259 integrasi, build, e2e demo 137 (+7 dilewati), e2e P4 10.
- **Masih simulasi**: semua sumber. Saran memakai tanggal order sebagai pengganti tanggal klik; ambang adalah parameter uji. Alarm aktif ke pemilik, UI rekonsiliasi Meta, retensi data belum ada.
- **Berikutnya**: tinjauan orchestrator dan penggabungan; Hermes menjalankan H01–H10; pemilik mengerjakan checklist di KESIAPAN.md.
