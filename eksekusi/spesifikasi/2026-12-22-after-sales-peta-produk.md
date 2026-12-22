# Spesifikasi · After-sales dan Peta Produk

Versi 1.0 · 22 Desember 2026 · Disetujui pemilik di chat ("Oke gas") setelah desain dipresentasikan.
Dasar: [PRD 07–12](../../PRD-NgajiGaes.md) (editor alur, Alur A/B, WooWa, izin), kode `app/src/domain/pipeline/*`.

## 1. Latar

- Fokus produk: digital saja (e-book, e-course, webinar). Tidak ada produk fisik.
- Pipeline sekarang berhenti di order lunas (Alur A) lalu langsung ke penawaran (Alur B: kandidat → siap ditawari → ditawari → berminat → menunggu bayar → menang/hilang). Belum ada tahap after-sales di antaranya.
- Tangga produk berbeda per tema dan diatur pemilik sendiri sejak awal. Contoh dari pemilik (ilustrasi, bukan data produksi):
  - Pernikahan: 365 → Jodoh → Istri → Keluarga
  - Fikih: Haid → Thaharah → …
- Sistem disiapkan; isi produk, urutan dan pesan diisi pemilik nanti.
- Keputusan peran (22 Des 2026): hanya pemilik yang menandai order lunas. CS hanya memantau pesan belum dibalas dan order bermasalah. Aturan ketat Agen S (CS tidak bisa tandai lunas walau juga keuangan) tetap.

## 2. Lingkup

| Masuk | Tidak masuk (sekarang) |
|---|---|
| Peta Produk: tema + tangga produk yang bebas diatur | Tahap pipeline yang bisa diganti nama/dibuat sendiri (bisa menyusul) |
| Tahap after-sales tetap (nama baku) | Integrasi Zoom atau platform webinar |
| Pemicu `message.replied` (balasan WA) | Pengiriman WA nyata (tetap simulasi sampai kontrak WooWa tervalidasi) |
| Penanda webinar lewat tag (CS atau impor CSV) | Produk fisik, pengiriman, resi |
| Tampilan Peta Produk dengan angka konversi | Rekomendasi produk otomatis berbasis AI |
| Contoh demo + tes | |

## 3. Peta Produk

### 3.1 Konsep

- **Tema**: nama, deskripsi, toko, status (draf/aktif/arsip).
- **Anak tangga**: satu sisi dari produk asal ke produk tujuan di dalam tema.

| Kolom | Aturan |
|---|---|
| Produk asal | Produk aktif di toko yang sama |
| Produk tujuan | Produk aktif, ≠ produk asal. Satu asal boleh punya beberapa tujuan (cabang) |
| Jenis | `upsell` atau `cross_sell` |
| Jeda | Durasi setelah akses produk asal aktif (atau setelah tahap testimoni bila diaktifkan), minimal 0 |
| Masa berlaku tawaran | Durasi; lewat = tawaran kedaluwarsa (hilang, alasan kedaluwarsa) |
| Prioritas | Bilangan bulat, 1 = tertinggi |
| Template pesan | Template WooWa yang ada; kosong = hanya tugas CS |
| Aktif | ya/tidak per anak tangga |

- Satu produk boleh muncul di lebih dari satu tema.
- Validasi saat aktivasi: tidak ada siklus dalam satu tema (A → B → A), produk ada dan aktif, prioritas terisi, masa berlaku > 0.

### 3.2 Versi

- Perubahan disimpan sebagai draf, aktivasi oleh pemilik dengan pemeriksaan yang sama seperti aktivasi alur. Versi berkunci.
- Pelanggan yang sudah punya tawaran terbuka tetap memakai versi saat tawaran dibuat. Versi baru berlaku untuk akses aktif berikutnya.
- Riwayat: siapa, kapan, alasan (audit log yang ada).

### 3.3 Pemilihan tawaran

Saat pelanggan mencapai tahap **Kandidat penawaran** untuk produk asal P:
1. Kumpulkan semua anak tangga aktif dari P di semua tema aktif toko itu.
2. Buang tujuan yang sudah dimiliki (cek komponen bundel), tujuan dengan penolakan aktif, refund terkait, atau tawaran serupa yang masih terbuka.
3. Pilih **satu** dengan prioritas tertinggi; seri = anak tangga dibuat lebih dulu. Sisanya antre dan dievaluasi ulang setelah tawaran aktif selesai (menang, hilang, kedaluwarsa).
4. Buat peluang Alur B (`kind` upsell/cross_sell, `originOrder`, `targetProduct`) memakai tindakan "buat penawaran" yang sudah ada. Tautan bertanda (offer-link) seperti sekarang.
5. Batas frekuensi yang ada tetap berlaku (1 pesan otomatis/24 jam, 2 promosi/7 hari, jam kirim 09.00–18.00 WIB). Pesan yang tertahan batas ditunda, bukan dibuang; masa berlaku tidak bergeser.

## 4. Tahap after-sales

Tahap baku (tidak bisa diganti nama), urutan:

`akses_aktif → onboarding → follow_up → minta_testimoni → kandidat` lalu Alur B yang ada.

- Masuk `akses_aktif` dari pemicu `access.granted` (sudah ada) untuk order lunas.
- Tahap `onboarding`, `follow_up`, `minta_testimoni` boleh dilewati per alur (produk webinar tanpa testimoni, dsb.).
- Penutup after-sales: `selesai` (lanjut ke kandidat atau tidak ada tangga) atau `hilang` (refund, STOP, berhenti manual dengan alasan).
- Tahap after-sales boleh dipindah manual oleh CS sesuai izin; `menang` tetap hanya lewat bukti bayar.
- Jumlah pesan follow-up, jeda dan isi diatur di editor alur dengan blok yang ada (Tunggu, Kondisi, Kirim WooWa, Tugas CS, Ubah tahap).

## 5. Pemicu dan data baru

| Pemicu / fakta | Sumber | Perilaku |
|---|---|---|
| `message.replied` (pemicu) | Webhook pesan masuk WooWa; sekarang adaptor simulasi + tombol demo | Alur after-sales/penawaran kontak itu dijeda; buat tugas CS "Balas pelanggan" dengan tenggat; otomatisasi lanjut setelah CS menandai selesai |
| `contact.has_tag` (fakta, sudah ada) | Tag dari CS atau impor CSV | Dipakai untuk webinar: `webinar-hadir:<kode>` / `webinar-absen:<kode>` |
| Impor tag CSV | Unggah di halaman kontak (pemilik/CS) | Kolom: ID kontak, tag. Dry-run dulu, baris tak cocok dilaporkan |
| Tunggu sampai tanggal + jam WIB (koreksi 22 Des: sebelumnya keliru ditulis "sudah ada"; Agen T menambah mode `datetime` dengan field opsional `late_minutes`, di editor "Batas terlambat (menit)": peserta yang masuk lebih dari batas itu setelah jadwal melewati langkah dengan catatan "Dilewati: lewat waktu"; bila acara sudah selesai langsung ke langkah pasca-acara) | Editor alur | Untuk "tunggu sampai jam webinar + 2 jam", lalu cabang hadir/tidak hadir |

## 6. Tampilan

- Menu baru di bawah Pipeline: **Peta Produk**.
- Daftar tema; klik tema = diagram tangga (kotak produk, panah anak tangga berlabel jenis, jeda, prioritas). Pakai gaya editor diagram yang ada (BRIEF-DESIGN: sidebar putih, emerald, DM Sans).
- Tiap anak tangga menampilkan periode terpilih: pemilik produk asal, ditawari, berminat, menang, omzet tujuan, konversi (menang/ditawari) dan jumlah antre karena prioritas/batas frekuensi.
- Dialog (koreksi 22 Des: dibangun sebagai dialog, bukan panel kanan) untuk mengatur anak tangga. Tombol Simpan draf, Simulasikan (data contoh, tanpa kirim), Aktifkan (pemilik).
- Ponsel: daftar bertingkat (bukan diagram) per tema, sesuai antislop layout mobile.
- Hak akses: pemilik ubah dan aktifkan; marketing ubah draf dan lihat angka; CS lihat saja; pengamat lihat angka agregat.

## 7. Data (ringkas, detail di rencana implementasi)

- Tabel baru: tema peta produk, versi peta, anak tangga per versi, antrean kandidat tawaran.
- Tahap baru masuk daftar tahap yang dikenal (`MANUAL_STAGES` dan validasinya); pemicu baru masuk `TRIGGER_EVENTS`.
- Migrasi nomor 1000–1019. Uang presisi tetap, tanggal bisnis WIB, ID eksternal string.
- Demo (in-memory) dan PostgreSQL berperilaku sama.

## 8. Demo

- Contoh sintetis berlabel "contoh": tema Pernikahan (365 → Jodoh → Istri → Keluarga) dan Fikih (Haid → Thaharah), dengan beberapa kontak di tiap tahap after-sales dan tawaran di Alur B.
- Contoh alur siap salin: e-book (onboarding H+0, follow-up H+3, testimoni H+7, kandidat), e-course (onboarding, cek progres H+3 dan H+10, testimoni), webinar (pengingat H-1 dan H-1 jam, cabang hadir/absen, kirim rekaman, kandidat).

## 9. Uji wajib

1. Tangga bercabang: satu asal dua tujuan, prioritas menentukan satu tawaran, sisanya antre lalu jalan setelah tawaran pertama hilang/kedaluwarsa.
2. Produk tujuan sudah dimiliki (termasuk lewat bundel) = dilewati.
3. Dua tema berbagi produk asal = tetap satu tawaran aktif per kontak.
4. Siklus dalam tema ditolak saat aktivasi.
5. Versi: tawaran terbuka tetap versi lama setelah versi baru aktif.
6. `message.replied` menjeda alur dan membuat tugas CS; lanjut setelah tugas selesai.
7. Refund/STOP menutup after-sales dan membatalkan tawaran antre.
8. Batas frekuensi menunda, tidak membuang; masa berlaku tidak bergeser.
9. Impor tag CSV: dry-run, baris tak cocok dilaporkan, cabang webinar hadir/absen benar.
10. Izin: CS tidak bisa mengubah atau mengaktifkan peta; pengamat hanya angka agregat; isolasi toko.
11. Angka konversi Peta Produk sama dengan hitungan mentah peluang Alur B.
12. Tidak ada pengiriman keluar (transport perekam), sesuai aturan simulasi.

## 10. Di luar kendali agen

- Isi tema, produk, urutan, jeda dan pesan: pemilik.
- Webhook WooWa nyata: butuh dokumentasi API WooWa dan nomor uji berizin. Kunci disimpan di env VPS, bukan di chat atau repo.
- Event webhook Scalev untuk akses/lunas nyata: butuh daftar event Scalev dan subdomain.
