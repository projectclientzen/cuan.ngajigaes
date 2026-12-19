# Catatan Agen M · Pengerasan dan persiapan Fase 0 (M1–M4)

Branch `agen/pengerasan-fase0` dari `main-g5fjx8` (93b13b2). Tanpa deploy, akun nyata, token, panggilan API luar, pesan nyata atau perubahan Vercel. Semua bendera konektor, kirim dan alarm tetap mati. `STATUS.md`, `UJI.md`, `bukti/P1–P7` dan `deploy/` tidak diubah. Migrasi baru: 0960 saja.

## Cara menjalankan

```sh
cd app && npm ci && npm run db:up
export DATABASE_URL=$(cat .pgdata/database-url)
npm run db:migrate && npm run db:seed:test
npm run lint && npm run typecheck && npm test && npm run test:integration
npm run fase0:cocokkan -- --sumber scalev --masuk tests/fixtures/fase0/scalev   # latihan alat (sintetis)
npm run fase0:cocokkan -- --sumber woowa  --masuk tests/fixtures/fase0/woowa
```

## M1 · Pelindung retensi berbasis peran (commit 4f7462f)

- Bendera sesi `ng.retention_purge` (bisa dinyalakan siapa pun yang punya koneksi SQL) diganti peran database. Migrasi 0960: peran `ng_purge_owner` (pemilik fungsi, satu-satunya yang lolos trigger) dan `ng_purge_runner` (hanya EXECUTE). Fungsi SECURITY DEFINER `ng_purge_audit_log`, `ng_purge_messages`, `ng_scrub_stage_history_reason` dengan `search_path` terkunci, argumen divalidasi (22023), tanpa EXECUTE untuk public.
- Perluasan lingkup yang saya putuskan sendiri: (1) scrub `stage_history.reason` untuk hapus data pelanggan memakai bendera sesi yang sama, jadi ikut dipindah ke fungsi; (2) `message_blocks` ternyata TIDAK punya pelindung append-only sama sekali (temuan K-02), sekarang ada trigger.
- Tes: `retensi-pelindung.test.ts` (8, baru) dan `retensi-pg.test.ts` (bypass diganti). Mencakup set_config tidak lagi berpengaruh, SET ROLE ditolak (42501), tanpa peran runner fungsi ditolak, runner bisa memanggil fungsi tetapi DELETE langsung tetap ditolak, `consent_log` dan `message_blocks` tidak terhapus, argumen tak valid ditolak, pembersih tetap jalan.
- Keputusan yang ditinggalkan: tidak ada batas umur di sisi database karena uji memakai jam simulasi 2027-06-01 (R-02 di KEAMANAN.md). Operator produksi wajib `GRANT ng_purge_runner TO <role worker>` (OPERASI 11).

## M2 · Tinjauan keamanan pra-staging (commit aef1429)

Temuan, tingkat, perbaikan dan sisa risiko ada di [KEAMANAN.md](../KEAMANAN.md) (K-01..K-09, R-01..R-10). Ringkas: header keamanan dan CSP bernonce (`'strict-dynamic'`), CSRF terpusat untuk rute mutasi `/api/`, cookie sesi `__Host-` di live, SESSION_SECRET/MFA/IDENTITY_KEY lemah ditolak di live, akun simulasi (`.test`, `.example`) ditolak login di live, `npm audit --omit=dev` 0 kerentanan. Pembatas laju login sudah ada sebelumnya (akun 5 gagal, IP 20, MFA bucket). Tidak ada rute reset sandi di kode, jadi tidak ada yang dibatasi di sana.

Catatan yang mengubah berkas bersama: fixture live memakai kunci acak dari `tests/kunci-uji-live.ts` (kunci lama `"x".repeat(40)` ditolak oleh aturan baru, aturan tidak dilonggarkan); `layout.tsx` kini `force-dynamic` agar halaman 404 ikut bernonce; klien zod memakai `z.config({jitless:true})` agar CSP tanpa `unsafe-eval`.

## M3 · Alat Fase 0 Scalev dan WooWa (commit 7d0f39f)

- `npm run fase0:samarkan` (`scripts/fase0/samarkan.ts`, `lib/samarkan.ts`): penyamaran deterministik dengan garam lokal, mempertahankan bentuk (nomor, hex, awalan Bearer), pemeriksaan sisa yang menolak menulis berkas bila data pribadi masih ada, konsol tanpa nilai asli.
- `npm run fase0:cocokkan` (`scripts/fase0/cocokkan.ts`, `lib/scalev.ts`, `lib/woowa.ts`): memutar sampel lewat `parseEnvelope`, `normalizeOrderData`, `classifyKind` dan peta status adaptor Scalev (peta status kini diekspor dari `payload.ts`, tanpa perubahan perilaku), lalu melaporkan bidang hilang, selisih tipe, status tak dikenal (termasuk yang diam-diam jadi `pending`), uang, zona waktu, kiriman ulang, urutan paid/settled, kesesuaian webhook dan API, bentuk tanda tangan. Kriteria lulus per ID uji (S1–S7, W1–W6).
- WooWa belum punya adaptor nyata, jadi pembandingnya kontrak kanonik internal (`SendResult`, `LookupResult`, `ProviderEvent`) dengan jalur bidang yang bisa diganti lewat `pemetaan.json`. Itu tebakan yang harus diuji ke sampel nyata, bukan kontrak WooWa yang diketahui.
- Sampel sintetis di `tests/fixtures/fase0/{scalev,woowa}/` (semua `_meta.sintetis: true`). Hasil atas sampel sintetis selalu berlabel LATIHAN. Tes (`tests/unit/fase0.test.ts`, 33) memuat kasus rusak yang sengaja dibuat untuk tiap jenis selisih, penyamaran tanpa sisa, dan penjaga bahwa kode alat tidak memuat pemanggil jaringan.
- Panduan pemilik: [FASE0-SCALEV-WOOWA.md](../FASE0-SCALEV-WOOWA.md).
- Temuan atas adaptor Scalev (tidak diubah): teks uang `"150.000"` dibaca 150, bukan 150.000 (ditandai `UANG_AMBIGU`); `mapPayment` dan `mapRefund` menjadikan status tak dikenal `pending` tanpa tanda.
- Batasan: tanda tangan hanya diperiksa bentuknya (sampel tersamar tidak bisa diverifikasi ulang); idempotensi kirim, pencarian status dan perilaku timeout WooWa tidak bisa dibuktikan dari sampel dan menjadi pertanyaan tertulis ke WooWa; penyamaran berbasis nama bidang dan pola, jadi pemilik wajib membaca hasilnya sebelum dibagikan.

## M4 · Status saran di ponsel dan pembaruan KESIAPAN 3

- `DataTable` mendapat properti kolom `stackBelow: 767`: pada ≤ 767 px sel kolom itu turun ke baris kedua di bawah sel pertama dan header-nya disembunyikan. Tabel iklan memakainya untuk Status, jadi ponsel tetap tiga kolom (nama, belanja, ROAS) sesuai BRIEF-DESIGN dan `iklan-390.png`, ditambah status di bawah nama. Bukan desain ulang dan tanpa kolom baru. Satu elemen DOM, jadi pembaca layar tidak membaca status dua kali.
- Tes e2e baru di `p7-saran.spec.ts`: pada 320, 390 dan 767 status terlihat, sejajar kiri dengan nama, di bawahnya, di dalam baris, header Status tersembunyi, tanpa scroll horizontal; pada 768 dan 1280 status tetap kolom sendiri di kanan nama. Tangkapan layar 390 diperiksa manual.
- `KESIAPAN.md` bagian 3: butir 3, 4, 5, 6, 8, 9 ditandai ditutup lokal dengan rujukan merge 0fd17ae (Agen J: 3, 5, 6) dan 00aa36c (Agen K: 4, 8, 9) beserta sisa yang masih terbuka; butir 10 ditutup oleh M4. Bagian lain KESIAPAN tidak saya ubah, jadi ada baris yang sekarang usang (lihat di bawah).

## Hasil uji

| Perintah | Hasil |
|---|---|
| `npm run lint` | bersih (0 peringatan, 0 galat) |
| `npm run typecheck` | bersih |
| `npm test` | 46 berkas, 696 lulus (643 awal + 20 M2 + 33 M3) |
| `db:reset`, `db:up`, `db:migrate` (34 migrasi, 0960 terakhir), `db:seed:test`, `test:integration` | 33 berkas, 316 lulus (307 awal + 8 M1 + 1 M2); lihat catatan flaky di bawah |
| `npx next build` | lulus (dijalankan setelah perubahan DataTable) |
| e2e demo (Chromium `/opt/pw-browsers/chromium` lewat konfigurasi sementara, tidak di-commit) | 161 lulus, 7 dilewati (152 + 8 `seguranca.spec.ts` + 1 M4) |
| e2e P4 (konfigurasi sementara) | 10 lulus |

`git checkout -- bukti/` dijalankan setelah e2e; konfigurasi Playwright sementara dihapus.

Satu tes integrasi flaky sudah ada SEBELUM pekerjaan ini: `akses-toko.test.ts` ("U12/F13 (b)" dan (c)) gagal sekitar 10% dengan `expected length 1 but got 2`. Saya reproduksi di baseline 93b13b2 (2 dari 20 run) dan di branch ini (2 dari 15). Dugaan akar masalah: `since = new Date()` terpotong ke milidetik sehingga baris audit permintaan sebelumnya ikut terhitung. Perbaikan: batas waktu diambil dari `clock_timestamp()` database, asersi tetap persis satu baris (tidak dilonggarkan). Setelah itu 30 dari 30 run lulus. Dugaan penyebab belum dibuktikan secara terpisah; yang terbukti adalah laju gagal turun dari sekitar 10% ke 0 dari 30.

## Baris KESIAPAN lain yang kini usang (tidak saya ubah, di luar bagian 3)

- Baris 12 (Meta): "Alur input dan layar rekonsiliasi belum dibuat" sudah tidak benar sejak Fase A.
- Baris 19: hitungan UJI "2 belum diuji (U07, F16)" mengikuti `UJI.md`, yang belum diperbarui orkestrator.

## File bersama yang disentuh

`src/proxy.ts`, `next.config.ts`, `src/app/layout.tsx`, `src/server/{session,env,auth-login,security-headers}.ts`, `src/app/api/v1/session/route.ts`, `src/server/woowa/identity.ts`, `src/server/privacy/{retention,erase}.ts`, `src/server/scalev/payload.ts` (hanya `export` pada peta status), `src/components/ui/DataTable/{DataTable.tsx,DataTable.module.css}`, `src/app/(app)/iklan/IklanView.tsx`, `src/app/(app)/pengaturan/{AlertPanel,PrivacyPanel}.tsx` (impor jitless), `package.json` (dua skrip), `.gitignore`, `eksekusi/OPERASI.md` (bagian 9 dan 11), `eksekusi/KEAMANAN.md`, `eksekusi/KESIAPAN.md` (bagian 3), migrasi 0960, fixture live di `tests/unit/{env,alerts,woowa-no-network}.test.ts` dan `tests/integration/live-mati-pg.test.ts`, `tests/integration/akses-toko.test.ts` (jam batas dari DB).

## Risiko sisa

R-01..R-10 di [KEAMANAN.md](../KEAMANAN.md). Yang paling penting: tidak ada batas umur di sisi database untuk fungsi pembersih (R-02); `GRANT ng_purge_runner` wajib dilakukan operator; CSP memakai `style-src 'unsafe-inline'` karena gaya inline React; pembatas laju login hanya di memori satu proses; belum ada uji penetrasi atau uji pada VPS nyata. M3: hasil alat atas sampel nyata belum ada, jadi Fase 0 Scalev dan WooWa tetap menunggu bukti eksternal.
