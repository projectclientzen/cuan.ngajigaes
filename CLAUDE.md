# NgajiGaes • Instruksi proyek untuk Claude Code

Pemilik sudah menyetujui desain dashboard. Bangun aplikasi web internal NgajiGaes secara bertahap mengikuti desain tersebut. Berkomunikasi dalam bahasa Indonesia. Mulai menulis dan menguji kode saat pengguna memberikan tugas implementasi. Jika pengguna hanya bertanya, jawab sesuai pertanyaannya.

## Mulai dan lanjutkan

1. Baca [status pekerjaan](eksekusi/STATUS.md) dan [rencana teknis](eksekusi/IMPLEMENTASI.md). Periksa struktur folder, perubahan lokal dan lockfile. Jalankan `python3 eksekusi/periksa.py` dari akar proyek. Ini hanya menguji kelengkapan paket dan fixture.
2. Buka [BRIEF-DESIGN.md](BRIEF-DESIGN.md) dan gambar desktop serta ponsel untuk layar yang ditangani. Lihat `prototype/src/` dan `prototype/index.html` untuk interaksi. Pertahankan `prototype/` dan `eksekusi/layar/` sebagai pembanding.
3. Mulai dari tahap pertama yang belum selesai dan prasyaratnya tersedia. Untuk permintaan pertama selesaikan **P0 dan P1** sampai login demo, ringkasan, detail order, iklan dan simulasi Meta terlambat bisa didemokan. Jika diminta semua, lanjutkan pekerjaan lokal berikutnya menurut dependensi. Jangan berhenti pada daftar tugas, inisialisasi proyek atau gambar statis.
4. Baca bagian PRD dan ERD yang dirujuk untuk tahap tersebut. Selesaikan fitur dari UI sampai pengujian. Jalankan build, pemeriksaan tipe, lint dan tes terkait. Periksa UI di browser. Perbaiki kegagalan yang bisa ditangani.
5. Perbarui `eksekusi/STATUS.md` dan [matriks penerimaan](eksekusi/UJI.md). Catat cara menjalankan, bukti, apa yang masih simulasi dan langkah berikutnya. Baca ulang status aktual saat melanjutkan sesi lain.

## Sumber keputusan

- **Visual** mengikuti [brief desain](BRIEF-DESIGN.md), gambar acuan dan HTML. Gunakan DM Sans, Fraunces, sidebar putih, hijau emerald, kartu target berilustrasi, empat KPI dan editor diagram. Utamakan temuan aksesibilitas bila ada konflik kecil. Jangan mendesain ulang.
- **Perilaku, akses dan API internal** mengikuti [PRD frontend](PRD-Frontend-NgajiGaes.md) bagian 2–12. **Definisi bisnis, keputusan dan tahapan rilis** mengikuti [PRD utama](PRD-NgajiGaes.md) bagian 01–21 dan 26–27.
- **Data** mengikuti [ERD](ERD-NgajiGaes.md) bagian 1–11. Utamakan aturan integritas bagian 9–11. Angka dalam [demo](prototype/README.md) menjadi pembanding visual. Contoh Rp90 juta dalam PRD adalah kasus uji lain.
- **Meta** wajib untuk laporan lengkap. [Brief Hermes](BRIEF-HERMES-META-ADS.md) menjelaskan pembagian tugas akses dan validasi. Gunakan adaptor simulasi terpisah sampai validasi tersedia. Jangan menganggap akun, domain, VPS atau API sudah terpasang hanya karena disebut di dokumen.
- **Penyimpanan objek (R2)** sudah terpasang dan hidup di VPS: bucket `ngajigaes` di Cloudflare R2, dipakai bersama untuk backup supabase/dashboard, Labbaika, dan Hermes (prefix per app: `backup/supabase/`, `labbaika-reporting/backups/`, `hermes-backups/`). Kredensial sudah ada di env server (`.env` root Hermes dan `.env.production` dashboard) — JANGAN buat akun/bucket/token baru, JANGAN tulis kredensial ke repo. Kalau butuh upload/backup ke R2, pakai pola yang sudah ada (boto3, `endpoint_url=https://<ACCOUNT_ID>.r2.cloudflarestorage.com`, `region_name="auto"`, `signature_version="s3v4"`) dan gunakan prefix baru yang belum dipakai. Jangan hapus objek dengan prefix app lain. Rincian kredensial tidak boleh masuk dokumen ini.

## Kesepakatan pengembangan

- Usulan bila belum ada aplikasi adalah satu proyek TypeScript modular dalam `app/`, Next.js App Router, PostgreSQL, migrasi terurut, worker dan scheduler. Pakai npm dan lockfile jika proyek baru. Pertahankan stack yang telah ada bila setara. Dokumentasikan keputusan penting. Jangan menimpa folder sumber lain.
- Layar hanya mengakses API aplikasi. Simpan rahasia di server melalui referensi rahasia. Mode simulasi berlabel dan terisolasi, dengan semua pengiriman keluar mati. Jangan mencampur data produksi dan simulasi. Jangan gunakan akun demo untuk memasuki produksi.
- Tanggal bisnis WIB, penyimpanan UTC. Gunakan ID eksternal string dan uang presisi tetap. Order Scalev dihitung sekali saat pertama lunas. Refund sesuai waktu konfirmasi. Belanja Meta termasuk iklan tanpa order. WooWa merekam bantuan penjualan. Data tertunda menahan saran yang bergantung padanya.
- Pembatasan peran dan toko berlaku pada API, pencarian, cache, SSE, unduhan dan ekspor. Draf, versi, izin dan keputusan produksi disimpan di server. Jangan menggunakan localStorage sebagai sumber kebenaran.
- Pekerjaan ini memberi mandat pengembangan lokal. Jangan melakukan deploy, mengubah DNS, mengirim pesan nyata, menghubungkan akun asli atau menjalankan migrasi pada data produksi hanya karena petunjuk ini. Perubahan iklan otomatis di luar lingkup. Biarkan konektor yang belum bisa dibuktikan berstatus menunggu validasi.
- Perintah lokal proyek tersedia dalam [.claude/skills/ngajigaes/SKILL.md](.claude/skills/ngajigaes/SKILL.md). Bila perintah tidak muncul, instruksi biasa “Jalankan P0 dan P1 sesuai CLAUDE.md sampai diuji” memiliki tujuan yang sama.

