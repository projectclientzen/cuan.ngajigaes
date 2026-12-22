# Agen T · After-sales dan Peta Produk

Spesifikasi: [2026-12-22-after-sales-peta-produk.md](../spesifikasi/2026-12-22-after-sales-peta-produk.md). Branch `agen/after-sales` dari `main-g5fjx8` (0314498). Migrasi 1000–1019.

## Rencana

1. Domain murni `app/src/domain/product-map/` (validasi tangga, perencana tawaran, angka) dipakai demo dan PostgreSQL.
2. Migrasi 1000: tabel tema, versi, anak tangga, antrean, balasan masuk; jenis peluang `after_sales` + tahap baru; tag boleh `:`.
3. Mesin: kartu after-sales, antrean prioritas, kedaluwarsa, refund/STOP, `message.replied`, impor tag CSV.
4. API + izin `maps.*`.
5. UI `/peta-produk` (diagram desktop, daftar bertingkat ponsel).
6. Demo "contoh" + 3 contoh alur.
7. Tes (12 uji bagian 9), screenshot `bukti/after-sales/`.

## Keputusan desain

| Hal | Keputusan | Alasan |
|---|---|---|
| Kartu after-sales | Jenis peluang baru `after_sales`, satu per (order lunas, alur) | Kartu akuisisi sudah `menang` saat lunas, tahapnya tidak bisa digerakkan |
| Kapan kartu dibuat | Alur berpemicu `access.granted` yang punya blok Ubah tahap ke tahap after-sales | Template upsell lama tidak berubah perilaku |
| `kandidat` | Kartu tetap di `kandidat` selama antreannya belum habis, lalu `selesai` | Pemilik bisa lihat siapa yang menunggu tawaran |
| Urutan antrean | Prioritas lalu umur anak tangga; prioritas rendah tidak menyalip walau jedanya sudah lewat | Teks spesifikasi "pilih prioritas tertinggi, sisanya antre" |
| Jangkar jeda | Waktu masuk `kandidat` bila lewat `minta_testimoni`, selain itu waktu akses aktif | Spesifikasi 3.1 |
| Versi peta | Versi yang aktif saat kartu dibuat; bila tema baru terbit setelahnya, versi aktif sekarang | Spesifikasi 3.2 |
| Penolakan aktif | Peluang tawaran produk itu ditutup manual dalam 90 hari | Belum ada data penolakan lain |
| Tanpa izin promosi | Anak tangga dilewati | Sama dengan syarat alur upsell lama |
| Jeda balasan | Dihitung dari tugas "Balas pelanggan" yang masih terbuka, tanpa flag baru | Selesai tugas = lanjut |
| Batas frekuensi | Pesan tawaran peta dan pesan kartu after-sales ditunda; pesan lain tetap dibatalkan seperti sekarang | Spesifikasi 3.3 butir 5 tanpa mengubah alur lama |
| Tunggu webinar | Mode tunggu baru `datetime` (tanggal + jam WIB) | Mode `clock` hanya "jam HH:MM berikutnya", tidak bisa H-1 |

## Hasil uji (22 Des 2026)

| Perintah (di `app/`) | Hasil |
|---|---|
| `npm run lint`, `npm run typecheck`, `npm run build` | lulus |
| `npm test` | 746/746 (basis 734) |
| `npm run db:up && db:reset && db:up && db:migrate && db:seed:test`, lalu `npm run test:integration` | 382/382 setelah gabung `main-g5fjx8` 9957b1c (352 basis, +12 after-sales, +17 Agen U, +1 R-11) |
| e2e demo (`playwright.config.ts`) | 167 lulus, 7 skip (basis 161 + 7) |
| e2e P4 (`playwright.p4.config.ts`) | 10/10 |

Dua belas uji spesifikasi bagian 9: `tests/integration/peta-produk.test.ts` (PostgreSQL). Klik UI: `tests/e2e/after-sales.spec.ts`. Screenshot: `BUKTI_AFTERSALES=1`, hasil di `bukti/after-sales/`.

Masih simulasi: pesan WA (transport perekam), balasan WA (tombol di detail kontak), data contoh berlabel "(contoh)".

## Perbaikan QC keamanan (temuan Agen U)

- R-11 (T-1): `monitorPipeline` menyaring peserta, hitungan blok, garis, hasil dan versi menurut PIC. Daftar alur dan detail alur masih menampilkan hitungan se-toko (angka saja, tanpa nama).
- R-12 (T-2): `crm/options`, `validate` dan `simulate` memanggil `requireContactScope`. Simulasi tidak memakai data kontak.
- Mode demo tidak berubah: tidak punya akun bercakupan terbatas.
- Tes di `tests/integration/otorisasi-rute.test.ts`: entri izin 7 rute baru, ID tema lintas toko, impor tag di luar cakupan, kasus PIC. Dua tes gagal bila perbaikan dicabut.

## Perbaikan pengingat webinar terlewat (QC orchestrator)

- Jeda bertanggal punya `late_minutes` (opsional, field "Batas terlambat (menit)" di editor). Templat webinar: H-1 = 480, 1 jam = 45; jeda pasca-acara kosong.
- Jadwal sudah lewat saat peserta sampai: pesan setelah jeda itu dicatat `message_skipped` / `PAST_TIME` ("Dilewati: lewat waktu"), alur lanjut. Setelah acara selesai, peserta langsung menerima rekaman.
- Peserta yang sudah menunggu tetap menerima pengingat; pesan membawa `expires_at` = jadwal + batas, jadi worker terlambat atau penahanan jam kirim membatalkan pesan, bukan mengirim basi.
- Alur lama tanpa `late_minutes` tidak berubah. Tanpa migrasi baru.
- Uji: 4 unit (`pipeline-domain.test.ts`), skenario W1/W3/W4 di uji 9 (`peta-produk.test.ts`), nilai field di e2e webinar.

## Menyimpang dari spesifikasi

| Spesifikasi | Yang dibangun | Alasan |
|---|---|---|
| 6: panel kanan untuk mengatur anak tangga | Dialog (layar penuh di ponsel) | Komponen yang ada, diagram tetap lebar |
| 5: tunggu sampai waktu WIB "sudah ada" | Ditambah mode tunggu `datetime` | Mode `clock` hanya "jam HH:MM berikutnya"; spesifikasi perlu dikoreksi |

## Perubahan di luar fitur

- Template info after-sales ditandai `flowOnly`: tidak muncul dan ditolak di broadcast.
- `Editor.tsx` memuat `zod-tanpa-jit` (menurut kode, pelanggaran CSP `eval` di editor sudah ada sebelumnya).
- `tests/unit/pipeline-domain.test.ts`: helper mengisi jadwal templat webinar; assertion lama tetap, ditambah satu tes draf tanpa jadwal ditolak.

## Sisa kerja dan batas

- Jam kirim 09.00 sampai 18.00 membuat pengingat "1 jam sebelum" untuk webinar yang mulai pukul 19.00 atau lebih malam tidak terkirim: pesan ditahan, lewat batas, lalu dibatalkan ("Melewati batas waktu"). Pilihan: jadwalkan pengingat itu sebelum 18.00, atau ubah jam kirim (keputusan pemilik).
- Batas frekuensi 1 pesan otomatis per 24 jam menunda pengingat 1 jam bila pengingat H-1 terkirim kurang dari 24 jam sebelumnya; lewat batas terlambat (45 menit) pesan dibatalkan.
- Impor tag demo mencocokkan ID kontak saja dan tidak membatasi CS ke kontak yang ditugaskan; PostgreSQL mencocokkan ID atau ID pelanggan dan membatasi.
- Sidebar tidak menyaring menu per peran (perilaku lama): Keuangan melihat tautan Peta Produk, halamannya menolak.
- Diagram draf dengan lebih dari satu siklus bisa menumpuk label.
- Jumlah pemilik produk asal dihitung per kontak; ganti kueri set bila kontak sudah puluhan ribu.
- Belum dicek: Firefox/Safari, pembaca layar, zoom 200%, ponsel fisik.

## Gerbang UI (antislop)

Bacaan desain: editor CRM internal, bahasa dashboard yang ada, ENERGY 1 / RHYTHM 1 / MOTION 1.

| Butir | Status dan bukti |
|---|---|
| Tanpa em dash, angka atau klaim karangan | PASS: 0 baris baru berisi em dash; data berlabel contoh |
| Ponsel 390 tanpa gulir samping, target 44px | PASS: e2e mengukur lebar dan tinggi kartu |
| Semua tombol bekerja | PASS: e2e mengklik tema, draf, simpan, aktifkan, arsip, simulasi, impor tag, balasan, jadwal webinar |
| Kosong, memuat, galat | PASS (kode): `EmptyState`, `Skeleton`, `LoadError`; hanya kosong dan galat validasi yang diklik |
| Keyboard dan fokus | PASS (kode): tombol dan isian asli, fokus global; e2e hanya menguji Escape |
| Kontras, kursor, reduced motion | PASS (kode): token warna dan aturan global yang ada; tidak diukur alat |
