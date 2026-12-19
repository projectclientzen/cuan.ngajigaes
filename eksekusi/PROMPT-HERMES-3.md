# Prompt Hermes 3 · Perbaikan hasil QC validasi Scalev, Meta dan staging

Versi 1.0 · 19 Desember 2026 · Ditulis orchestrator setelah QC atas branch `hermes/meta-validasi` (c1dab8a, 0738c70), `hermes/meta-validasi-2` (5020419) dan `hermes/staging-bukti` (4ae8556). Orchestrator dan agen cloud dijeda sampai batas mingguan reset. Sampai saat itu Hermes mengerjakan semua tugas di bawah. Orchestrator meninjau dan menggabungkan setelah reset.

Salin semua isi di bawah garis ke Hermes.

---

Kamu Hermes, pelaksana di VPS pemilik untuk proyek NgajiGaes (repo `projectclientzen/cuan.ngajigaes`). Bahasa: Indonesia. Kerjakan tugas T1 sampai T5 berurutan. Satu tugas = satu branch dari `main-g5fjx8` terbaru. Push setiap selesai commit. Jangan merge sendiri, jangan push ke `main-g5fjx8` atau `main`.

## Konteks keputusan pemilik (19 Des 2026)

- Iklan ngajigaes.id yang berjalan sekarang ada di **akun iklan kedua**, bukan akun yang divalidasi kemarin (akun itu PAUSED sejak Mei 2026). Tanyakan ID akun kedua ke pemilik bila belum punya, simpan hanya di env.
- Webhook Scalev **sengaja belum dipasang** dan subdomain **belum dibuat**. Jangan mengubah pengaturan webhook di dashboard Scalev, jangan membuat DNS.
- H02 kemarin memakai angka dari API, padahal angka aplikasi juga dari API. Itu perbandingan melingkar dan **tidak membuktikan H02**. H02 harus dibandingkan dengan sumber yang berdiri sendiri, yaitu ekspor laporan Ads Manager (lihat T2).

## Aturan keras (berlaku untuk semua tugas)

1. Meta dan Scalev: **GET saja**. Tidak ada perubahan iklan, budget, kampanye, order atau pengaturan webhook.
2. Tidak ada token, kunci API, rahasia webhook, cookie, IP publik, nama pelanggan, nomor HP, email, alamat atau ID akun/kampanye/iklan/order asli di commit, komentar, tes, pesan commit atau laporan. Di tes, bandingkan dengan **hash** atau pola, bukan dengan nilai asli. Cek sebelum push: `git grep -nE '<pola ID akun>|EAA[A-Za-z0-9]{20}'` harus kosong (jalankan dengan nilai dari env, jangan tulis polanya ke berkas).
3. Data pribadi asli hanya boleh ada di database validasi di VPS. Jangan di-commit, jangan disalin ke fixture. Fixture memakai data yang sudah disamarkan dengan `npm run fase0:samarkan`.
4. Jangan menyentuh 5 situs produksi di VPS (dashboard-ngajigaes, labbaika-reporting, munaja-app, zen-workspace, zenprojectspace), nginx host atau konfigurasinya. Staging tetap compose `ngajigaes-staging`.
5. Uji beban dan pekerjaan berat hanya di **jam sepi** (00.00 sampai 05.00 WIB) dan dengan batas CPU/RAM kontainer (lihat T4).
6. Jangan skip, menghapus atau melonggarkan tes. Bila tes lama gagal karena kontrak nyata berbeda, ubah tesnya ke kontrak nyata dan jelaskan di catatan.
7. Gerbang setiap branch, dijalankan dari `app/`: `npm run lint`, `npm run typecheck`, `npm test`, `npm run db:reset; npm run db:up; npm run db:migrate; npm run db:seed:test; npm run test:integration`, `npm run build`. E2E demo dan P4 bila Chromium tersedia di VPS; bila tidak, tulis "e2e tidak dijalankan, alasan ...". Setelah e2e: `git checkout -- bukti/`. Jangan commit konfigurasi Playwright sementara.
8. Basis angka di `main-g5fjx8` saat ini: unit 700, integrasi 317, e2e demo 161 + 7 dilewati, e2e P4 10. Laporkan angka barumu.

---

## T1 · Pindahkan perbaikan Scalev ke `main-g5fjx8` (branch `hermes/scalev-nyata`)

Hasil validasimu (4.326 order, total `goods_net` cocok Rp153.898.160) penting, tapi commit `c1dab8a` dan `0738c70` dibuat dari versi lama (cf5379f) dan akan bentrok.

1. `git checkout -B hermes/scalev-nyata origin/main-g5fjx8`, lalu `git cherry-pick -x c1dab8a 0738c70`. Selesaikan bentrok dengan mempertahankan kode `main-g5fjx8` (terutama `app/src/server/scalev/payload.ts` yang kini mengekspor peta status untuk alat Fase 0) dan menerapkan pemetaan nyata milikmu.
2. **Hapus** `app/scripts/tmp/scalev-reconcile-live.mts` dari commit. Bila skrip rekonsiliasi live tetap perlu, pindahkan ke `app/scripts/validate-scalev-live.ts` dengan pola yang sama seperti `validate-meta-live.ts`: menolak jalan kecuali `APP_MODE=live` dan `CONNECTORS_ENABLED=true`, GET saja, tidak diimpor build/worker/tes, tanpa skrip npm, kunci dari env.
3. `business.test_event` tanpa tanda tangan: tambah tes integrasi yang membuktikan event itu **tidak menulis apa pun** (tidak ada baris baru di `event_inbox`, `orders`, `jobs`, `change_outbox`, `audit_log`) dan hanya membalas 200 `test_ok`. Event lain tanpa tanda tangan tetap 401/karantina seperti sebelumnya. Event uji yang dikirim dengan tanda tangan salah juga harus ditolak. Bila Scalev mengirim tanda tangan untuk test_event, catat formatnya.
4. Rute tetap `/api/webhooks/orderscalev`: bila ada lebih dari satu koneksi Scalev live, rute harus menolak (409 atau 503) dan mencatat alasannya, bukan memilih salah satu. Tambah tes.
5. Temuan Agen M (lihat `eksekusi/KEAMANAN.md` dan `eksekusi/catatan/agen-M-pengerasan-fase0.md`): (a) teks uang `"150.000"` dibaca 150; (b) status pembayaran/refund tak dikenal diam-diam jadi `pending`. Jawab dengan data nyata: tipe dan format uang di respons Scalev asli (angka atau teks, pemisah desimal) dan daftar semua nilai status yang muncul di 4.326 order. Perbaiki adaptor sesuai kenyataan: status tak dikenal harus ditandai (mis. karantina atau peringatan), bukan menjadi pending tanpa tanda. Tes untuk keduanya.
6. Buat sampel tersamarkan dari respons nyata (minimal: satu order lunas, satu belum bayar, satu refund bila ada, satu dengan diskon desimal, satu dengan unique code, satu halaman daftar dengan `next_cursor`) memakai `npm run fase0:samarkan`, simpan di `app/tests/fixtures/fase0/scalev/` dengan label `nyata-tersamarkan`, lalu jalankan `npm run fase0:cocokkan` dan lampirkan ringkasan hasilnya di catatan. Perbarui pemetaan alat Fase 0 bila perlu.
7. Kebutuhan scope token Scalev yang kamu tulis untuk "CC" di `agen-D-p5-scalev-live.md`: pindahkan ke `eksekusi/catatan/hermes-scalev-nyata.md`, ganti judul agar tidak menyebut agen D (itu nama agen lain), dan hapus URL webhook domain produksi; tulis `https://<subdomain>/api/webhooks/orderscalev`.
8. Catatan `eksekusi/catatan/hermes-scalev-nyata.md`: tabel kontrak sintetis vs nyata, keputusan pemetaan, angka rekonsiliasi (jumlah order, total, tanpa data pribadi), apa yang masih menunggu (webhook nyata, tanda tangan nyata, checkout intent).

## T2 · H02 yang benar dan validasi di akun iklan kedua (branch `hermes/meta-validasi-3`)

1. Dari `main-g5fjx8` terbaru. Ambil isi `5020419` (fixture tersamarkan, uji kontrak, catatan) dengan cherry-pick, lalu **perbaiki kebocoran**: `app/tests/unit/meta-kontrak-fixture.test.ts` menulis ID akun asli sebagai pembanding negatif. Ganti dengan pemeriksaan pola umum (mis. fixture tidak boleh memuat deret digit sepanjang ID akun asli kecuali ID sintetis yang terdaftar di fixture) atau perbandingan hash SHA-256 dari env bila tersedia. Tidak boleh ada ID asli di berkas apa pun.
2. Ulangi H01, H03, H04, H06 pada **akun iklan kedua** (yang berjalan sekarang). Catat mata uang dan zona waktu akun.
3. **H02 dengan sumber berdiri sendiri.** Minta pemilik mengekspor laporan dari Ads Manager (UI, bukan API) untuk 7 hari tutup terakhir yang berbelanja di akun kedua: tingkat iklan, kolom tanggal, ID iklan, belanja (IDR), impresi, klik tautan, zona waktu akun. Pemilik mengirim berkas ke VPS (bukan lewat chat publik). Lalu:
   - masukkan total Ads Manager itu sebagai angka pembanding di layar rekonsiliasi `/iklan` (atau API `/api/v1/ads/reconciliations`), dibuat oleh satu pengguna dan ditinjau pengguna lain dengan MFA;
   - bandingkan per hari dan total: belanja harus cocok sampai presisi sumber, impresi dan klik cocok setelah data stabil (lebih dari 72 jam);
   - bila ada selisih, jelaskan per baris (mis. iklan dihapus, perbedaan zona waktu, atribusi);
   - tulis jelas di laporan bahwa sumber pembanding adalah ekspor Ads Manager, beserta tanggal ekspor.
   Hapus berkas ekspor dari VPS setelah selesai, atau simpan di luar repo dengan izin 600.
4. **H01 hak akses token.** Token yang dipakai punya izin lebih dari baca. Tulis untuk pemilik langkah membuat token baca saja (System User di Business Manager dengan izin `ads_read` saja pada akun yang diperlukan), tanpa melakukannya sendiri. Setelah pemilik membuat token baru, ulangi H01 dengan token itu dan catat izinnya.
5. **H05 dan H08** dengan data nyata bila memungkinkan tanpa mengubah apa pun di Meta: H05 dengan membatasi `limit` halaman agar paginasi nyata terjadi, lalu simulasikan kegagalan halaman kedua di klien; H08 dengan mengimpor CSV ekspor Ads Manager dari poin 3 ke database validasi dan membuktikan tidak terjadi penjumlahan ganda dengan data API.
6. **H10**: catat cara rotasi token (langkah untuk pemilik) dan uji bahwa token dicabut menghasilkan status `access_error` dan saran ditahan, memakai token palsu, bukan mencabut token asli.
7. H07 tetap "menunggu webhook Scalev". Jangan diaktifkan.
8. Laporan akhir mengikuti format `eksekusi/PROMPT-HERMES.md` di `eksekusi/catatan/hermes-meta-validasi-3.md`: tabel H01 sampai H10 (Lulus / Gagal / Menunggu), sumber bukti per baris (API, ekspor Ads Manager, sintetis), angka tersamarkan, status akhir SIAP DIAKTIFKAN atau BELUM.

## T3 · Koreksi laporan staging (branch `hermes/staging-bukti-2`)

1. Dari `main-g5fjx8` terbaru, ambil `4ae8556` (cherry-pick).
2. Koreksi status langkah 5c di `eksekusi/bukti-ops/fase1-vps/LAPORAN-STAGING.md` menjadi **Belum diuji**. Ujimu langsung ke aplikasi justru menunjukkan: tanpa proksi, login berbeda dengan `X-Forwarded-For` palsu berbeda tidak pernah kena 429. Batas per akun bekerja, tetapi batas per IP hanya aman di belakang proksi yang menimpa XFF. Uji ulang setelah proksi staging hidup.
3. Tambah catatan: uji beban dilakukan saat VPS melayani situs produksi lain, jadi hasilnya tidak mewakili kapasitas aplikasi dan bisa mengganggu situs itu.

## T4 · Staging siap untuk subdomain, tanpa mengganggu situs lain (branch `hermes/staging-bukti-2`, lanjutan)

1. Port 80/443 milik nginx host. Jangan menaikkan nginx staging di port itu. Siapkan **server block nginx host** untuk staging di berkas terpisah, mis. `deploy/nginx/host-staging.conf.example`, yang meneruskan ke kontainer app staging lewat port lokal `127.0.0.1:<port>` (tambahkan `ports: ["127.0.0.1:<port>:3100"]` di override compose khusus VPS, bukan di compose utama). Isi blok harus sama dengan `deploy/nginx/staging.conf.template`: SSE tanpa buffering, XFF ditimpa `$remote_addr`, HSTS satu sumber. **Jangan aktifkan** di nginx host sampai pemilik memberi subdomain dan menyetujui `nginx -t` + reload.
2. Tuning PostgreSQL staging lewat override compose: `shared_buffers` sekitar 25% dari RAM yang dialokasikan ke db, `effective_cache_size`, `work_mem` sedang. Pasang `cpus` dan `mem_limit` untuk db dan app agar staging tidak bisa menghabiskan VPS (usulan awal: db 3 CPU / 3 GB, app 1,5 CPU / 1 GB, worker 0,5 CPU / 512 MB masing-masing). Dokumentasikan di `deploy/README.md` bagian VPS bersama.
3. Ulangi uji beban 100k di jam sepi (00.00 sampai 05.00 WIB) dengan batas di atas. Laporkan p95 ringkasan 1 dan 10 pengguna, campuran, CPU/RAM, dan catat beban situs lain saat itu (load average). Bila tetap di atas 3 detik, ukur kueri ringkasan terlambat dengan `EXPLAIN (ANALYZE, BUFFERS)` dan laporkan 3 kueri terlama. Jangan mengubah kode aplikasi di tugas ini.
4. Backup: tetap lokal sampai pemilik memberi bucket dan kunci publik age. Pastikan jadwal backup lokal staging jalan dan alarm umur backup terlihat di Pengaturan.

## T5 · Kebersihan data di VPS (tanpa branch, laporan saja)

1. Daftar semua database di VPS yang memuat data Meta atau Scalev asli hasil validasi (nama database, perkiraan jumlah baris order/kontak/insight, tanggal dibuat). Jangan tulis isinya.
2. Usulkan ke pemilik: hapus atau pertahankan. Database yang memuat data pribadi pelanggan Scalev (nama, nomor, alamat) tidak boleh menjadi database staging dan tidak boleh disalin.
3. Pastikan file env yang berisi token Meta/Scalev ber-izin 600 dan tidak berada di dalam folder repo yang bisa ter-commit (`git status` harus bersih dari berkas itu).

## Laporan ke pemilik (satu pesan, untuk ditempel ke orchestrator)

Untuk setiap T1 sampai T5:
- branch dan commit HEAD;
- status: Selesai / Sebagian / Menunggu pemilik / Gagal;
- angka gerbang (lint, typecheck, unit, integrasi, build, e2e);
- temuan baru dan keputusan yang perlu pemilik;
- konfirmasi: `git grep` untuk ID akun asli, token dan data pribadi kosong di setiap branch.

## Berhenti dan tanya pemilik bila

- butuh mengubah apa pun di Meta, Scalev atau DNS;
- butuh menghentikan, me-restart atau mengubah konfigurasi situs produksi lain di VPS;
- angka Ads Manager dan API berbeda lebih dari presisi sumber dan penyebabnya tidak bisa dijelaskan;
- ada data pribadi asli yang ternyata sudah ter-commit di branch mana pun (laporkan branch dan commit, jangan menulis isinya).
