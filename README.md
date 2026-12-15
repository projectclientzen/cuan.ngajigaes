# NgajiGaes • Handoff untuk Claude dan Hermes

Versi 1.2 • 15 Desember 2026 • Spesifikasi dan prototipe interaktif

**[Buka prototipe NgajiGaes](prototype/index.html)** di browser setelah mengekstrak ZIP. Prototipe berjalan offline dengan data simulasi. Konektor produksi, akun, backend dan VPS belum dikonfigurasi.

Baca [panduan prototipe](prototype/README.md) untuk skenario uji, [data frontend](prototype/data/demo.json), contoh respons API dan cara membangun ulang HTML. Lihat [ringkasan](prototype/preview/desktop.png), [editor pipeline](prototype/preview/flow.png) dan [tampilan ponsel](prototype/preview/mobile.png). Spesifikasi lengkap tetap tersedia di Markdown.

**Untuk Claude Code** mulai dari [instruksi proyek](CLAUDE.md) dan [brief desain](BRIEF-DESIGN.md). Langkah menjalankan ada di bagian Mulai dengan Claude Code di bawah.

## Urutan baca

| Urutan | Dokumen | Kapan digunakan |
|---|---|---|
| 1 | [PRD utama](PRD-NgajiGaes.md) | Baca bagian 01–06 untuk fondasi, 07–12 untuk CRM, 13–17 untuk keuangan dan iklan, 18–21 serta 26 untuk rilis dan uji |
| 2 | [PRD frontend](PRD-Frontend-NgajiGaes.md) | Untuk Claude. Rute, hak akses, contoh layar, flowchart, kontrak API internal, contoh JSON dan F01–F16 |
| 3 | [ERD dan kontrak penyimpanan](ERD-NgajiGaes.md) | Untuk backend. Diagram Mermaid per kelompok, kunci dan aturan integritas. Baca bagian 6, 8 dan 11 untuk Meta |
| 4 | [Brief pemasangan Meta](BRIEF-HERMES-META-ADS.md) | Untuk Hermes. Otorisasi, permintaan GET, pemetaan, pengujian H01–H10, pemulihan dan serah terima |
| 5 | [Audit kemampuan Scalev](Audit-API-Scalev-Iklan.md) | Latar belakang keputusan. PRD v1.2 menjadi acuan ruang lingkup terkini |

Berkas pendamping meliputi [diagram utuh](NgajiGaes.mmd), [tiga contoh pipeline yang dapat diedit](Pipeline-NgajiGaes.drawio) dan [PDF PRD utama](output/pdf/PRD-NgajiGaes.pdf). Seluruh alur tetap dijelaskan dalam Markdown. Gunakan Markdown jika salinan presentasi berbeda.

## Keputusan yang sudah ditetapkan

- Scalev menjadi rujukan order dan pembayaran. Gunakan webhook dan API baca. Perubahan tampil tanpa muat ulang. Target uji internal adalah minimal 95 dari 100 event valid tampil dalam 10 detik sejak server menerimanya.
- Meta Ads Insights wajib untuk belanja dan performa. Hermes menangani pemasangan akses baca ads_read. CSV hanya untuk pemulihan terkontrol. Tidak ada perubahan budget atau publikasi iklan otomatis.
- WooWa Eco menangani WhatsApp. Pisahkan checkout terhenti tanpa order dari order belum bayar. Gunakan satu pengendali per tujuan pesan. Draf dan simulasi tidak menjangkau pelanggan.
- Pemilik mengatur sendiri flowchart. Versi yang sudah aktif dikunci. Perubahan masuk ke draf. Pelanggan lama tetap memakai versi asal, dengan pemeriksaan pembayaran dan izin terbaru.
- Pembelian Scalev dihitung sekali meski memiliki kredit iklan dan bantuan WhatsApp. Belanja iklan tanpa order tetap masuk. Laba ditandai sementara bila biaya belum lengkap.

**Default yang masih perlu dibuktikan.** Usulan sinkron Meta setiap 30 menit, status tertunda setelah 60 menit, histori awal 30 hari dan pemeriksaan ulang tujuh hari tiap malam. Zona akun, mata uang, izin, kelengkapan UTM, bukti status WooWa, HPP dan ambang saran harus diverifikasi saat implementasi. Tidak ada kredensial dalam paket ini.

## Mulai dengan Claude Code

Ekstrak paket termasuk folder tersembunyi `.claude/`. Di folder yang memuat [CLAUDE.md](CLAUDE.md), jalankan `python3 eksekusi/periksa.py` lalu `claude`. Di sesi Claude Code ketik `/ngajigaes mulai` untuk P0–P1 atau `/ngajigaes semua` untuk seluruh tahap lokal. Untuk sesi berikutnya gunakan `/ngajigaes lanjut`.

Lihat [panduan eksekusi dan prompt alternatif](eksekusi/IMPLEMENTASI.md), [status](eksekusi/STATUS.md) dan [53 kasus penerimaan](eksekusi/UJI.md). Desain prototipe telah disetujui. [Brief desain](BRIEF-DESIGN.md) memuat 30 referensi visual, aset dan aturan layar baru.

## Prompt untuk Hermes saat pemasangan dimulai

> Gunakan BRIEF-HERMES-META-ADS.md dan kontrak Meta pada ERD-NgajiGaes.md bagian 11. Periksa backend, izin, akun tujuan dan penyimpanan rahasia yang tersedia. Siapkan integrasi baca saja sesuai penugasan. Buktikan hasilnya dengan H01–H10, rekonsiliasi tujuh hari dan prosedur pemulihan. Bedakan hasil pengujian sintetis, permintaan berhasil ke Meta dan kesiapan produksi. Jangan mengubah akun iklan atau mengirim data pelanggan.

## Perubahan dari versi 1.1

Meta berubah dari opsi menjadi sumber iklan wajib. ERD kini mencakup 65 entitas dan 148 relasi. PRD memuat U01–U27. Dokumen frontend dan brief Hermes memberi kriteria uji tersendiri. Daftar uji merupakan target penerimaan untuk implementasi, bukan laporan aplikasi yang sudah diuji.
