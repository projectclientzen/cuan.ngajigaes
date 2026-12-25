# Keputusan pemilik B1–B5

Versi 1.0 · 19 Desember 2026 · Disusun orchestrator dari [RENCANA-AKTIVASI](RENCANA-AKTIVASI.md), [PRD 02, 14, 15, 17, 18, 27](../PRD-NgajiGaes.md) dan [OPERASI 5 dan 11](OPERASI.md).

Cara pakai: isi kolom "Keputusan MZ" satu per satu. Boleh menjawab "pakai usulan". Jangan menulis token, sandi, nomor HP atau email pribadi di dokumen ini. Cukup nama peran atau inisial. Rahasia nanti dimasukkan langsung ke server lewat `secret_ref`.

Urutan yang disarankan: **B5 → B4** (kodenya sudah siap, tinggal nilai) lalu **B2 → B3 → B1** (dibutuhkan Fase 2).

---

## B1 · Target omzet, pagu iklan, dana tes

Dibutuhkan untuk: Fase 2 (produksi laporan) dan Fase 5 (saran iklan). Dasar: PRD 14, 15, 17.

| No | Pertanyaan | Usulan | Keputusan MZ |
|---|---|---|---|
| B1.1 | Toko/akun mana yang masuk dashboard tahap awal? | Hanya ngajigaes.id dulu | |
| B1.2 | Target omzet per bulan (WIB) per toko | Isi dari angka bulan berjalan | Rp |
| B1.3 | Dasar target: omzet paid atau penjualan bersih (dikurangi refund) | Omzet paid (bawaan PRD 14) | |
| B1.4 | Pagu iklan Meta per bulan (seluruh akun) | Isi | Rp |
| B1.5 | Dana tes per bulan (bagian dari pagu, khusus uji produk/materi baru) | 10–20% dari pagu [Low confidence: kebiasaan umum, bukan data bisnis ini] | Rp |
| B1.6 | Kapasitas tes berjalan bersamaan | 2 tes | |
| B1.7 | Batas rugi per tes (berhenti evaluasi bila belanja sudah sekian tanpa paid) | 2× target CPA (aturan PRD 17 no. 2) | |
| B1.8 | Target CPA per produk utama | Isi per produk, atau "hitung dari margin" | |

Catatan: angka Rp90 juta di PRD hanya contoh uji. Dashboard demo memakai angka sintetis.

---

## B2 · Pengguna dan peran

Dibutuhkan untuk: Fase 2. Dasar: PRD 02. Satu orang boleh memegang beberapa peran. Akses berlaku per toko.

| Peran | Bisa | Tidak bisa |
|---|---|---|
| Pemilik | Semua, termasuk integrasi, target, aktivasi alur, hapus data pelanggan | (semua perubahan sensitif dicatat + MFA) |
| Marketing | Iklan, CPA, kontribusi produk, eksperimen, saran | Lihat identitas pelanggan, kas, kirim WA |
| CS / CRM | Kontak yang ditugaskan, tugas, izin, draf alur (bila diberi) | Tandai lunas, ekspor massal, setujui draf sendiri |
| Keuangan | Transaksi, refund, HPP, pencairan, biaya, rekonsiliasi Meta | Atur pengiriman, lihat token |
| Pengamat | Ringkasan agregat | Data pribadi, perubahan, ekspor |

| No | Pertanyaan | Keputusan MZ |
|---|---|---|
| B2.1 | Daftar orang + peran (tulis inisial atau jabatan, mis. "MZ: pemilik + marketing") | |
| B2.2 | Siapa pemegang peran keuangan? Rekonsiliasi Meta memakai aturan empat mata: yang menginput dan yang meninjau harus orang berbeda | |
| B2.3 | Siapa pemilik kedua / cadangan bila MZ tidak bisa akses (MFA hilang) | |
| B2.4 | Ada pembatasan per produk atau per penanggung jawab untuk CS/marketing? | |
| B2.5 | Perangkat MFA: aplikasi authenticator di HP masing-masing (wajib untuk pemilik dan keuangan) | Setuju / tidak |

---

## B3 · Katalog, HPP, refund, pencairan

> **Keputusan pemilik 22 Des 2026:** "Untuk produk nanti pake yang aku udah setup di scalev". Daftar produk dan varian diambil dari katalog Scalev (sinkron baca saja, Agen X), bukan diketik ulang. Yang tetap diisi pemilik di sini: HPP/biaya per produk, refund dan pencairan.

Dibutuhkan untuk: Fase 2 (laba operasional dan batas CPA benar). Dasar: PRD 13, 15, 27.

| No | Pertanyaan | Usulan | Keputusan MZ |
|---|---|---|---|
| B3.1 | Daftar SKU aktif (nama produk Scalev + harga) | Ekspor dari Scalev, samarkan bila perlu | |
| B3.2 | Bundel apa saja dan isinya | | |
| B3.3 | HPP per produk. Produk digital boleh nol, tapi harus dikonfirmasi eksplisit, bukan dikosongkan | Isi angka atau tulis "0, dikonfirmasi" | |
| B3.4 | Biaya variabel per order: fee payment gateway, fee Scalev, komisi, lain | Ambil dari laporan pencairan Scalev | |
| B3.5 | Sumber data refund: dari Scalev atau dicatat manual oleh keuangan? | Scalev, dicatat pada tanggal refund dikonfirmasi | |
| B3.6 | Sumber pencairan: rekening/payment gateway mana, seberapa sering | | |
| B3.7 | Biaya operasional bulanan yang ikut dihitung laba (tim, tools, dll.) | Input manual bulanan oleh keuangan | |

---

## B4 · Masa simpan data pribadi

Dibutuhkan untuk: Fase A3 (kode sudah jadi) dan Fase 2. Dasar: PRD 18, OPERASI 11. Diubah di Pengaturan → Retensi data pribadi (pemilik, MFA). Server menolak nilai di bawah batas bawah.

| No | Jenis data | Usulan Agen K | Batas bawah | Keputusan MZ |
|---|---|---|---|---|
| B4.1 | Event webhook mentah (disamarkan, hash tetap) | 30 hari | 7 | |
| B4.2 | Baris kotak masuk event selesai | 365 hari | 90 | |
| B4.3 | Data live/SSE | 7 hari | 3 | |
| B4.4 | Riwayat pesan WA selesai | 365 hari | 30 | |
| B4.5 | Nomor telepon kontak tanpa aktivitas (dikosongkan, hash tetap) | 730 hari | 180 | |
| B4.6 | Log audit | 730 hari | 365 | |
| B4.7 | Berkas ekspor | 7 hari | 1 | |
| B4.8 | Riwayat pekerjaan sistem | 30 hari | 7 | |
| B4.9 | Riwayat alarm | 180 hari | 30 | |

Tidak pernah dihapus: bukti izin (consent), daftar opt-out/STOP, order dan angka keuangan.

Perlu dipertimbangkan sebelum setuju:
- **B4.4 dan kirim ulang.** Menghapus riwayat pesan juga menghapus kunci anti-dobel. Bila satu alur bisa memicu pesan yang sama lagi lebih dari 365 hari kemudian (mis. pengingat tahunan), pesan itu bisa terkirim lagi. Saran: nilai B4.4 lebih panjang dari siklus alur terpanjang.
- **Aspek hukum.** UU PDP (UU 27/2022) mewajibkan data pribadi disimpan selama diperlukan untuk tujuannya. Angka di atas usulan teknis, bukan nasihat hukum. This needs verification oleh pihak yang paham hukum bila bisnis butuh kepastian.
- **Backup.** Backup lama tetap memuat data sampai backup itu kedaluwarsa. Masa simpan backup ikut B6.

---

## B5 · Kanal alarm dan penerima

Dibutuhkan untuk: Fase A2 (kode sudah jadi, kanal luar masih terkunci). Dasar: PRD 18, OPERASI 5. Sampai diputuskan, alarm hanya tercatat di Pengaturan → Alarm ke pemilik.

Alarm muncul bila: worker macet lebih dari 3 menit, antrean Scalev macet, data Meta terlambat lebih dari 60 menit, pesan WA macet, backup lebih tua dari 26 jam, atau henti darurat WooWa aktif.

| No | Pertanyaan | Usulan | Keputusan MZ |
|---|---|---|---|
| B5.1 | Kanal: Telegram bot, email, atau keduanya | Telegram bot (notifikasi cepat ke HP, gratis). Email sebagai cadangan bila mau [Medium confidence: berdasarkan kemudahan setup, belum diuji ke penyedia] | |
| B5.2 | Penerima (peran, bukan nomor): pemilik saja atau + teknisi | Pemilik + 1 cadangan dari B2.3 | |
| B5.3 | Tingkat yang dikirim: kritis saja atau kritis + peringatan | Kritis saja | |
| B5.4 | Jeda ulang alarm yang sama | 360 menit (6 jam) | |
| B5.5 | Kirim tanda "pulih" saat masalah selesai | Ya | |
| B5.6 | Jam tenang (mis. 22.00–06.00 WIB tidak dikirim kecuali kritis) | Tidak ada jam tenang di tahap awal | |
| B5.7 | Batas umur backup sebelum alarm | 26 jam | |

Setelah B5 diputuskan: MZ membuat bot Telegram atau akun email pengirim sendiri. Token dan ID chat dimasukkan langsung ke server staging sebagai rahasia (bukan lewat chat atau dokumen). Agen lalu membuka adaptor dan mengujinya di staging dengan akun uji.

---

## B7 · Jam kirim pengingat webinar (ditambahkan 22 Des 2026)

Aturan sekarang (PRD 11): pesan otomatis hanya 09.00–18.00 WIB dan paling banyak 1 pesan otomatis per kontak per 24 jam. Akibatnya untuk webinar:
- Webinar mulai ≥ 19.00 WIB: pengingat "1 jam sebelum" tidak pernah terkirim (dibatalkan, bukan dikirim basi esok pagi).
- Pengingat H-1 yang terkirim < 24 jam sebelum pengingat 1 jam membuat pengingat 1 jam dibatalkan oleh batas frekuensi.

Usulan orchestrator (pilih satu):
1. **(Disarankan)** Pengingat acara untuk pembeli yang sudah bayar dianggap pesan layanan, bukan promosi: boleh 09.00–21.00 WIB dan tidak dihitung dalam batas 1/24 jam, maksimal 2 pengingat per acara. Promosi/upsell tetap 09.00–18.00 dan 1/24 jam.
2. Pertahankan aturan sekarang; jadwalkan webinar sebelum 18.00 atau cukup pengingat H-1 siang.
3. Atur jam kirim per tema/alur di Peta Produk (lebih fleksibel, lebih banyak pengaturan).

Jawaban pemilik: …

## B9 · Kapan alur otomatis boleh mengirim pesan nyata (ditambahkan 22 Des 2026)

Adaptor WooWa nyata (Agen W) hanya mengirim pesan berlabel `internal_test` atau `production`. Semua alur otomatis (after-sales, pascapembelian, tawaran Peta Produk) saat ini berlabel `simulation`, jadi **tidak terkirim walau mode live dan WooWa menyala**. Ini sengaja aman, tetapi berarti otomasi belum jalan.

Usulan orchestrator (pilih satu):
1. **(Disarankan)** Saklar per alur/tema "Kirim nyata", hanya pemilik + MFA segar, tersedia hanya di live. Urutan: uji ke nomor internal (`internal_test`) dulu, lalu nyalakan per alur. Bisa dimatikan kapan saja; tombol henti darurat tetap berlaku.
2. Satu saklar global untuk semua alur (lebih sederhana, risiko lebih besar bila satu alur salah).
3. Tetap simulasi sampai semua konektor lolos validasi nyata, lalu dinyalakan sekaligus.

Jawaban pemilik: …

## Setelah semua terisi

1. Orchestrator menyalin keputusan ke STATUS.md dan konfigurasi seed staging (tanpa data pribadi).
2. B4 dan B5 disimpan pemilik sendiri di Pengaturan saat staging hidup (Fase 1).
3. B1–B3 diinput di Target, Produk dan Keuangan saat Fase 2.

---

## Catatan B6 (19 Des 2026)

MZ: VPS Contabo milik sendiri (yang dipakai Hermes) boleh langsung dipakai untuk staging. Pemasangan dijalankan Hermes di VPS mengikuti [PROMPT-HERMES-STAGING.md](PROMPT-HERMES-STAGING.md), terpisah dari database validasi Meta. Masih dibutuhkan dari MZ: subdomain staging, bucket backup di luar VPS (S3 kompatibel) dengan kunci akses khusus, dan kunci publik age (kunci pribadi dibuat dan disimpan MZ sendiri).

> Catatan 23 Des 2026: B7 dan B9 kini sudah tersedia sebagai pengaturan di aplikasi (Agen AA, default = aturan lama dan saklar mati). Jawaban pemilik tinggal dipilih di Pengaturan setelah live; dokumen ini tetap mencatat pilihannya.

---

## Jawaban MZ 23 Des 2026 (dicatat orchestrator dari chat, tanpa data pribadi)

| No | Jawaban MZ | Akibat untuk aplikasi |
|---|---|---|
| B2.1 (MZ) | Pengguna hanya **MZ** (marketing, pengelola Scalev dan iklan) dengan peran pemilik. Pemilik bisnis (penampung dana) **tidak memakai aplikasi**; perannya menerima dana, membayar gaji, dan top up iklan atas permintaan MZ. Akun tim menyusul bila aplikasi dikembangkan | Satu akun aktif. Tidak ada akun untuk pemilik dana |
| B2.2 (MZ) | Keuangan (menandai order lunas, rekonsiliasi) dipegang MZ sendiri | Aturan empat mata rekonsiliasi Meta (`SAME_USER`) membuat rekonsiliasi tidak pernah bisa "cocok". Perlu mode operator tunggal: boleh meninjau sendiri bila hanya ada satu pengguna aktif berakses keuangan, wajib konfirmasi ulang MFA, tercatat di audit sebagai tinjauan sendiri (Agen AE) |
| B2.3 (MZ) | Tanpa pemilik cadangan; akses pribadi MZ | Risiko terkunci bila HP MFA hilang. Mitigasi: simpan kode pemulihan MFA di luar HP + perintah server darurat reset MFA yang hanya bisa dijalankan dari shell VPS, tercatat di audit (Agen AE) |
| B2.4 (MZ) | Tidak ada pembatasan per produk (satu pengguna) | Tidak ada |
| B2.5 (MZ) | Setuju authenticator (tersirat: akses pribadi dengan MFA) | Tetap |
| B1.3 (MZ) | Omzet = pembayaran lunas apa adanya (mis. Rp98.000 ditulis Rp98.000). Target bulanan dihitung dari **gross profit = omzet lunas − belanja iklan**. Gaji tidak dihitung (variabel, urusan pemilik dana). Perlu juga ROAS harian | Dasar target baru `gross_profit`; KPI ringkasan menampilkan gross profit dan ROAS (Agen AD) |
| B1.3a | Gross profit dari "purchase value Meta dikurangi iklan", data dari API Meta | Orchestrator mengusulkan gross profit utama memakai **omzet lunas Scalev** (uang yang benar-benar masuk), sedangkan purchase value Meta ditampilkan terpisah sebagai "ROAS Meta (atribusi)" pembanding. Alasan: purchase value Meta berasal dari atribusi piksel dan bisa lebih besar atau lebih kecil dari pembayaran nyata [Medium confidence: perilaku umum atribusi Meta, belum dibandingkan dengan data akun ini]. Belanja iklan tetap dari API Meta |
| B3.3 (MZ) | Produk digital (HPP 0, dikonfirmasi di aplikasi) | Isi di halaman Produk |
| B3.4 (MZ) | Fee payment gateway dan Scalev diambil otomatis dari Scalev | API Scalev v3 order memuat kolom `payment_fee`, `scalev_fee`, `net_payment_revenue` (katalog OpenAPI, sha256 167bb06a…). Aplikasi belum membacanya; Agen AD menambahkan sebagai biaya variabel per order. Tidak masuk gross profit versi MZ, ditampilkan sebagai "setelah fee" |
| B3.6 (MZ) | Pencairan manual oleh MZ setiap saldo mencapai ±Rp800.000–1.000.000, ke rekening pemilik dana | Catatan saja; pencairan bukan omzet |
| B3.7 (MZ) | Biaya operasional (gaji) tidak dicatat di aplikasi | Laba operasional = gross profit − fee bila biaya operasional kosong |
| B5.1 (MZ) | Telegram, ke akun Telegram yang dipakai MZ sekarang | Notifier Telegram masih terkunci tanpa kode jaringan. Agen AE membangun adaptor nyata (token bot lewat `secret_ref`, chat ID di pengaturan), hanya aktif di live + ALERTS_ENABLED. Disarankan bot khusus alarm, bukan token bot Hermes |
| B5.2 (MZ) | Penerima: MZ saja | Satu chat ID |

### Tambahan MZ 23 Des 2026 (siang)

| No | Jawaban MZ | Akibat |
|---|---|---|
| B1.3b | Setuju gross profit dari omzet lunas Scalev − belanja Meta. Minta omzet iklan dan organik dipisah lewat UTM supaya gross profit iklan valid | Agen AD: ingest UTM order Scalev ke model atribusi yang ada (attr-1), rincian omzet iklan/organik/tidak diketahui, gross profit iklan, ROAS iklan (UTM) di samping ROAS Meta (atribusi). KPI gross profit utama tetap total |
| B5.1 (ubah) | Telegram jarang dipakai. Tanpa kanal alarm luar dulu; MZ cek dashboard harian lewat HP (PWA) | Agen AE: Telegram dibatalkan (tetap terkunci), diganti PWA + banner alarm kritis di semua halaman. Akibat: alarm kritis (webhook mati, backup gagal) baru terlihat saat MZ membuka aplikasi, paling lambat sekitar 24 jam |
| B2.3 (tegas) | Kode pemulihan MFA dipegang MZ sendiri, tanpa cadangan | Reset MFA darurat dari shell server tetap dibuat sebagai jalan terakhir |

### Keputusan MZ 23 Des 2026: pengukuran 3 lapis (menggantikan B1.3b UTM)

MZ memilih pendekatan tanpa UTM:
1. **Ringkasan (uang nyata):** omzet lunas Scalev (nilai barang setelah diskon, `goods_net` sesuai PRD 288; tidak dipotong fee dan tidak termasuk biaya pembayaran yang dibayar pembeli, mis. Rp98.000 tetap Rp98.000), belanja Meta, ROAS total = omzet ÷ belanja, gross profit = omzet − belanja.
2. **Menu Iklan (optimasi):** purchase value Meta, ROAS Meta, CPA, estimasi profit menurut Meta, per campaign/ad.
3. **Menu "Di luar iklan":** omzet Scalev − purchase value Meta per hari = sisa omzet organik dan lainnya. Nilai negatif ditampilkan sebagai peringatan "Meta mengklaim lebih dari uang masuk".

UTM opsional (link bio), bukan dependensi. Tindak lanjut MZ: cek di setelan pixel Scalev apakah event Purchase terkirim saat order dibuat atau saat lunas. Dikerjakan Agen AD.

> Koreksi 23 Des 2026: catatan awal orchestrator menyebut `gross_revenue`. Itu keliru. `gross_revenue` Scalev bisa memuat `other_income` seperti biaya QRIS yang dibayar pembeli. Aplikasi sejak awal memakai `goods_net`, sesuai PRD 288 dan maksud MZ (ditemukan Agen AD).

### Keputusan MZ 23 Des 2026: subdomain staging menjadi produksi

- Subdomain milik MZ yang sekarang dipakai staging (Hermes 6) **dijadikan alamat produksi** (`APP_MODE=live`, data asli). Alasan: alamat ini yang dibuka MZ tiap hari dan sudah terpasang sebagai PWA. Nama host tidak ditulis di repo.
- Staging pindah ke subdomain lain atau dinyalakan hanya saat uji, supaya VPS bersama (5 situs produksi lain) tidak menanggung dua stack terus-menerus.
- Database, rahasia (`SESSION_SECRET`, `MFA_ENCRYPTION_KEY`, `IDENTITY_KEY`, sandi PostgreSQL) dan akun produksi terpisah dari staging. Akun seed `.test` tidak ada di produksi; akun owner memakai email asli MZ (diberikan MZ ke Hermes, tidak ditulis di repo).
- Koreksi orchestrator: backup terenkripsi ke luar VPS (R2) dan latihan restore menjadi **syarat sebelum data asli masuk**, bukan baru sebelum WhatsApp.
- MZ tidak memakai terminal: kunci backup age dibuat Hermes di VPS, kunci pribadi ditampilkan sekali ke MZ untuk disimpan di dua tempat di luar VPS, lalu dihapus dari VPS (`shred -u`). Risiko: kunci sempat berada di VPS dan lewat chat Hermes; ditutup dengan penghapusan segera dan kunci akses R2 terbatas satu bucket.

### Keputusan MZ 23 Des 2026 (lanjutan): live dulu, R2 paralel; purchase value Meta tervalidasi

- **R2 tidak menjadi gerbang produksi.** MZ memilih produksi laporan menyala dulu, backup luar VPS (R2) dipasang paralel. Pengganti sementara: backup harian terenkripsi di VPS (profil `ops`, tujuan lokal) dan latihan restore dari salinan lokal. Risiko yang diterima: bila VPS hilang sebelum R2 terpasang, data yang diisi manual (target, biaya, keputusan rekonsiliasi, catatan CRM, pengaturan) hilang; order Scalev dan belanja Meta bisa ditarik ulang. R2 tetap wajib sebelum WhatsApp (Fase 4).
- **Purchase value Meta tervalidasi.** MZ mencocokkan angka Hermes 8 T4 (akun 02b, 16–22 Des 2026: 46 purchase, Rp4.999.301) dengan Ads Manager: sama. `META_PURCHASE_VALUE_VALIDATED=true` boleh diisi di env produksi.
- Email akun owner produksi diberikan MZ langsung ke Hermes; tidak ditulis di repo.

### Keputusan MZ 23 Des 2026 (lanjutan): R2 memakai bucket dan token bersama

- Laporan Hermes (branch `hermes/r2-catatan-1`, 23 Des 15.22 WIB, tidak digabung karena mengubah CLAUDE.md): R2 sudah hidup di VPS, satu bucket dipakai bersama beberapa aplikasi pemilik dengan prefix masing-masing, kredensial ada di env server.
- MZ memilih **token bersama** untuk backup dashboard, bukan bucket dan token terpisah. Dashboard memakai prefix sendiri `cuan-dashboard/produksi` (dan `cuan-dashboard/staging` bila perlu), tidak pernah membaca, menimpa atau menghapus prefix lain; retensi hanya berjalan di dalam prefix itu.
- Risiko yang diterima MZ: token R2 berlaku per bucket, bukan per prefix. Bila container backup dashboard dibobol, backup aplikasi lain di bucket yang sama ikut bisa dibaca atau dihapus. Backup dashboard sendiri terenkripsi age.
- Karena kredensial sudah ada, backup ke R2 bisa dipasang bersama produksi (tetap bukan gerbang).

### Keputusan MZ 23 Des 2026 malam: target ditampilkan total, tanpa "perlu per hari"

- MZ: "Target total aja jangan perhari bisa pake itungan % atau kurang berapa gitu atau pnl per harinya juga bisa".
- Kartu target menampilkan total bulan: capaian (Rp), persentase capaian, dan **kurang berapa** (target − capaian; bila sudah lewat, "lebih Rp…"). Baris "Perlu Rp… / hari" dihapus dari kartu, API dan layar target.
- Ditambah **PnL harian** bulan berjalan: per hari WIB omzet lunas, belanja Meta, gross profit (omzet − belanja), plus akumulasi menuju target. Hari tanpa data sumber ditandai tertunda, bukan nol.
- Pembagian bobot hari (`dayWeights`) di rencana tetap tersimpan, tetapi tidak dipakai untuk angka per hari di kartu.

### Keputusan MZ 24 Des 2026: sesi login menganggur 3 jam

- MZ: "Aku ingin persesi login sekitar 3 jam". Sesi berakhir setelah 3 jam tanpa tindakan pengguna (sebelumnya 60 menit, nilai bawaan rekayasa, bukan dari PRD). Batas mutlak 12 jam sejak masuk tetap.
- Risiko diterima: sesi pemilik yang tercuri (R-61) bisa dipakai paling lama 3 jam menganggur. Pengaman tetap: MFA wajib, perubahan pengaturan butuh kode authenticator baru dalam 10 menit, ganti sandi mencabut sesi lain.
- Webhook Scalev di dashboard sudah dipastikan pemilik sama dengan alamat produksi (24 Des).

### Keputusan MZ 24 Des 2026: atribusi UTM dihitung (attr-2)

- MZ: "Ya hitung UTM". Order dengan UTM checkout yang menunjuk satu iklan Meta mendapat kredit teratribusi (masuk "Order teratribusi" dan ROAS internal), tidak lagi hanya bukti klik `_fbc`.
- Parameter URL iklan pemilik saat ini memakai `utm_content={{ad.name}}` (nama iklan), `utm_campaign={{campaign.name}}`, `utm_medium={{placement}}`, ditambah `fbclid` dari Meta. Belum ada ID iklan.
- Aturan: ID iklan cocok persis (dari `utm_id`/`utm_term`/`utm_content` berisi digit) = kredit. Nama iklan cocok persis dengan **tepat satu** iklan di akun yang terhubung = kredit berlabel "cocok nama"; nama yang dipakai lebih dari satu iklan = ambigu, tanpa kredit. Ini pengecualian sadar atas larangan join nama di PRD 16, disetujui pemilik.
- Saran ke pemilik: tambahkan `utm_term={{ad.id}}` di parameter URL iklan supaya pencocokan memakai ID, tanpa mengubah laporan berbasis nama.
- Webhook Scalev terbukti: order asli 24 Des 08.44–08.47 WIB tercatat Delivered.

### Keputusan MZ 24 Des 2026: perangkat tepercaya untuk kode authenticator

- MZ: "autentifikasi ini jangan setiap login ... cukup sekali aja bisa tandai device atau cache browsernya". Format UTM iklan yang ada mengikuti format bawaan Scalev dan tidak diubah pada iklan berjalan.
- Setelah kode authenticator benar, pengguna bisa mencentang "Ingat perangkat ini" (bawaan tercentang). Login berikutnya dari browser itu cukup sandi selama 30 hari.
- Tetap butuh kode baru: mengubah Pengaturan atau Integrasi (`settings.write`, jendela 10 menit), ekspor dan tindakan lain yang kini memeriksa MFA segar, perangkat baru, setelah ganti sandi atau reset MFA (semua perangkat tepercaya dicabut).
- Pengguna bisa melihat dan mencabut perangkat tepercaya. Risiko diterima: browser yang tercuri bersama sandinya bisa masuk tanpa kode selama 30 hari.

### Keputusan MZ 25 Des 2026: WooWa tahap 1 baca saja

- MZ: "Gas tahap 1". Webhook masuk WooWa menyala di produksi, pengiriman tetap mati (`WOOWA_SEND_ENABLED=false`, tanpa `WOOWA_API_KEY`). Nomor = nomor utama FU, jadi nol pesan keluar.
- Tujuan: bentuk payload asli tercatat tersamar, balasan dan STOP dari kontak dikenal tercatat, dasar tahap 2 (uji ke nomor internal) dan tahap 3 (layanan, opsi A tanpa broadcast promo).
- URL webhook memuat token rahasia: Hermes menyerahkannya langsung ke pemilik.

### Keputusan MZ 25 Des 2026: simpan nomor HP pelanggan dari order Scalev

- MZ menyetujui ("oke gas") opsi simpan nomor terenkripsi. Nomor HP dari order Scalev disimpan sebagai identitas `phone` terenkripsi pada kontak toko itu, supaya balasan WhatsApp dan STOP terhubung ke kontak dan order.
- Enkripsi dan indeks pencarian memakai mekanisme identitas yang ada; nomor tidak tampil utuh di log, ekspor default, atau laporan. Ikut terhapus saat hapus data pelanggan.
- Rilis digabung dengan WooWa tahap 1 supaya Hermes cukup sekali rilis.
