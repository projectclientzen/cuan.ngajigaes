# Rencana aktivasi NgajiGaes

Versi 1.0 · 18 Desember 2026 · Disusun orchestrator dari [PRD 19 dan 27](../PRD-NgajiGaes.md), [KESIAPAN.md](KESIAPAN.md), [OPERASI.md](OPERASI.md) dan [PROMPT-HERMES.md](PROMPT-HERMES.md).

Kondisi awal: P0–P7 selesai lokal dengan data sintetis di `main-g5fjx8` (6466fd5). Belum ada akun asli, VPS, domain, pesan nyata atau push ke `main`. Dokumen ini adalah rencana, bukan izin. Setiap gerbang dibuka oleh pemilik secara tertulis.

## Prinsip

1. **Laporan dulu, pesan terakhir** (PRD 19). Tim bisa memakai laporan walau WhatsApp belum aktif.
2. **Satu sumber dinyalakan per langkah.** `CONNECTORS_ENABLED`, `META_SYNC_ENABLED`, `WOOWA_SEND_ENABLED` dinyalakan terpisah, masing-masing dengan bukti.
3. **Staging sebelum produksi.** Langkah yang sama diulang di produksi hanya setelah lulus di staging.
4. **Setiap fase punya syarat keluar dan tombol mundur.** Bila syarat tidak terpenuhi, fase tidak ditutup.
5. **Vercel hanya untuk preview demo.** Produksi butuh PostgreSQL, worker yang hidup terus (Scalev, Meta, CRM, WooWa) dan SSE jangka panjang. Arsitektur itu sesuai VPS seperti di OPERASI.md, bukan fungsi serverless [Medium confidence: berdasarkan cara aplikasi dibangun, belum diuji di Vercel dengan `APP_MODE=live`].

## Ringkasan fase

| Fase | Isi | Pelaksana | Butuh akun asli | Gerbang keluar |
|---|---|---|---|---|
| A | Tutup celah kode + keputusan bisnis | Agen (kode), MZ (keputusan) | Tidak | Daftar A1–A7 selesai, keputusan B1–B6 tertulis |
| 0 | Validasi sumber | Hermes (Meta), MZ + agen (Scalev, WooWa) | Ya, baca saja | H01–H10 lulus, sampel Scalev dan WooWa terdokumentasi |
| 1 | Staging di VPS | Pemasang VPS + orchestrator | Akun uji saja | TLS, SSE, backup luar VPS, latihan restore lulus |
| 2 | Produksi laporan | MZ setuju, orchestrator memandu | Ya | Rekonsiliasi 7 hari + latensi lulus, 2 minggu paralel |
| 3 | CRM tanpa kirim | MZ + CS | Ya, tanpa kirim | Pemilik menguji jalur lunas, belum bayar, opt-out |
| 4 | Aktivasi WhatsApp bertahap | MZ setuju per langkah | Ya | 4a→4d lulus tanpa pesan ganda atau kirim setelah opt-out |
| 5 | Keputusan iklan | MZ + tim iklan | Ya | Ambang terkalibrasi dari histori, data klik nyata |

Fase A dan 0 bisa berjalan bersamaan. Fase 1 bisa mulai begitu VPS tersedia, tanpa menunggu Hermes.

## Fase A · Tutup celah sebelum aktivasi (tanpa akun asli)

Dikerjakan agen di branch `agen/*`, ditinjau orchestrator seperti P0–P7.

| ID | Pekerjaan | Kenapa perlu sebelum produksi |
|---|---|---|
| A1 | UI rekonsiliasi Meta 7 hari (input angka Ads Manager, selisih per baris, status cocok/selisih) | H02 dan U25 wajib untuk laporan lengkap; sekarang hanya tabel |
| A2 | Kanal alarm ke pemilik dari `ops:check` (mis. email atau Telegram bot; pilihan MZ) | PRD 18; tanpa alarm, worker mati tidak ketahuan |
| A3 | Retensi data pribadi + alur koreksi/hapus, daftarkan `live-retention` ke worker | Kewajiban data pelanggan; nilai masa simpan dari keputusan B4 |
| A4 | Fee dan refund per produk masuk ke batas CPA saran | Saran bisa meleset margin (KESIAPAN 3.3) |
| A5 | U07 tautan order hasil penawaran dan F16 grafik sementara/parsial | Dua ID belum diuji |
| A6 | Selidiki uji WooWa U04 yang pernah gagal sekali | Uji tidak stabil di jalur pengiriman tidak boleh dibiarkan |
| A7 | Seed telepon mode test + uji jalur `APP_MODE=live` dengan konektor mati | Staging butuh data uji lengkap |

## Fase 0 · Validasi sumber (PRD tahap 0)

**Meta (Hermes)** mengikuti PROMPT-HERMES.md fase 1–5. Syarat: H01–H10 berstatus Lulus dengan bukti tersamarkan, rekonsiliasi 7 hari cocok, status akhir SIAP DIAKTIFKAN. Status per 18 Des 2026: belum ada branch, commit atau laporan Hermes di repo.

**Scalev (MZ + agen)**
1. MZ memberi akses toko uji, izin baca API dan rahasia webhook lewat penyimpanan rahasia server (bukan chat).
2. Agen menjalankan event nyata tersamarkan ke staging: dibuat, lunas, settled, refund, checkout intent. Bandingkan dengan adaptor (U01, U15–U17).
3. Pastikan UTM dan waktu klik sampai di webhook (dipakai H07 dan Fase 5).

**WooWa (MZ + agen)**
1. MZ menyiapkan sesi WooWa Eco khusus uji dan satu nomor uji milik sendiri.
2. Agen mencocokkan kontrak API kirim, status, webhook dan tanda tangan dengan dokumen resmi; tulis adaptor nyata, tetap `WOOWA_SEND_ENABLED=false`.
3. Belum ada pengiriman di fase ini.

## Fase 1 · Staging di VPS

Mengikuti OPERASI.md bagian 1–8. Belum diuji di VPS nyata.

1. MZ menyediakan VPS, domain dan subdomain `staging.<domain>`. Ukuran awal mengikuti hasil uji beban lokal (4 vCPU memberi p95 1,96 dtk pada 100.000 order), lalu diuji ulang di VPS.
2. Pasang PostgreSQL, Node, proksi (nginx atau Caddy) dengan TLS. Uji SSE tanpa buffering di proksi nyata.
3. `APP_MODE=test`, semua konektor mati, rahasia staging berbeda dari produksi.
4. Backup terenkripsi harian ke penyimpanan di luar VPS. Kunci pribadi backup disimpan MZ di dua tempat di luar VPS.
5. Latihan restore dari penyimpanan luar VPS: target pulih 4 jam, kehilangan data maksimal 24 jam. Verifikasi pembayaran, opt-out dan pesan terkirim sebelum membuka pengiriman.
6. Uji beban ulang di VPS: 100.000 order, 10 pengguna, p95 API ≤ 3 dtk.

**Syarat keluar**: langkah 2–6 lulus dengan log di `eksekusi/bukti-ops/`.

## Fase 2 · Produksi laporan (PRD tahap 1)

1. Rilis produksi dengan `APP_MODE=live`, konektor mati, akun pengguna asli (bukan akun demo), MFA aktif untuk pemilik dan keuangan.
2. Nyalakan Scalev: `CONNECTORS_ENABLED=true` untuk Scalev, webhook produksi, rekonsiliasi harian. Cek tampil ≤ 10 detik setelah lunas.
3. Nyalakan Meta: `META_SYNC_ENABLED=true` setelah Hermes SIAP DIAKTIFKAN. Sinkron 30 menit, terlambat 60 menit, cek ulang 7 hari tiap malam.
4. **Pilot paralel 2 minggu**: tim tetap membuat laporan cara lama. Setiap hari bandingkan omzet, order lunas, belanja Meta dan laba.

**Syarat keluar** (PRD 19): rekonsiliasi 7 hari cocok, latensi lulus, selisih harian dengan laporan lama dijelaskan semua. Ukur waktu menyusun laporan, persentase order cocok, selisih pencairan, proporsi belanja terpetakan.

**Mundur**: matikan konektor yang bermasalah (OPERASI 8), laporan kembali ke cara lama. Data Scalev yang sehat tetap jalan.

## Fase 3 · CRM tanpa kirim (PRD tahap 2)

1. Alur CRM aktif di produksi dengan `WOOWA_SEND_ENABLED=false`. Pesan hanya tercatat.
2. MZ sendiri mengubah cabang alur dan menguji jalur lunas, belum bayar dan opt-out memakai simulasi.
3. CS memakai kontak dan tugas harian.

**Syarat keluar**: jalur lunas, belum bayar dan opt-out teruji oleh MZ; umur tugas CS terukur.

## Fase 4 · Aktivasi WhatsApp bertahap (PRD tahap 3)

Setiap sub-langkah butuh persetujuan tertulis MZ dan MFA. Berhenti total pada satu kejadian pesan ganda, kirim setelah opt-out, atau tagihan setelah status lunas (PRD 19).

| Langkah | Cakupan | Syarat lanjut |
|---|---|---|
| 4a | Uji internal ke nomor uji milik MZ saja | Kirim, status, callback, STOP, timeout dan henti darurat terbukti |
| 4b | Satu alur terbatas: pengingat pembayaran, volume kecil per hari | 7 hari tanpa insiden, pembatalan karena sudah lunas terbukti |
| 4c | Pemulihan checkout terhenti | Metrik pemulihan 72 jam terukur, opt-out dan keluhan dipantau |
| 4d | Penawaran dan broadcast ke kontak berizin | Bukti izin penerima, batas frekuensi, kontribusi setelah biaya |

**Mundur**: henti darurat di UI, lalu `WOOWA_SEND_ENABLED=false`.

## Fase 5 · Keputusan iklan (PRD tahap 4)

1. Ganti tanggal order dengan tanggal klik nyata begitu H07 dan data Scalev membuktikannya.
2. Kalibrasi ambang `saran-v1` (batas rugi, turunkan, naikkan, fatigue) dari histori 30–90 hari. Uji pada histori sebelum dipakai.
3. Saran tetap hanya dicatat internal. Perubahan budget dikerjakan manual di Ads Manager.

## Keputusan yang dibutuhkan dari MZ

| ID | Keputusan | Dibutuhkan untuk |
|---|---|---|
| B1 | Target omzet, pagu iklan, dana tes per bulan | Fase 2 |
| B2 | Pengguna dan perannya (pemilik, marketing, CS, keuangan, pengamat) | Fase 2 |
| B3 | SKU aktif, bundel, HPP per produk (nol harus dikonfirmasi), sumber refund dan pencairan | Fase 2 |
| B4 | Masa simpan data pribadi per jenis | A3, Fase 2 |
| B5 | Kanal alarm dan penerimanya | A2 |
| B6 | Penyedia VPS, domain, penyimpanan backup luar VPS | Fase 1 |
| B7 | Ambang saran atau izin kalibrasi dari histori | Fase 5 |
| B8 | Push `main-g5fjx8` ke `main` | Sebelum rilis staging dari `main` |

## Yang tidak akan dilakukan tanpa izin tertulis MZ

Deploy, ubah DNS, menyalakan konektor, mengirim pesan nyata, memakai token asli, menjalankan migrasi pada data produksi, push ke `main`, mengubah iklan atau budget.
