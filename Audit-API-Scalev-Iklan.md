# NgajiGaes • Apakah dashboard perlu API Meta?

15 Desember 2026 • Catatan keputusan pendamping PRD v1.1

> **Keputusan v1.2** • Pemilik memilih Meta Ads Insights sebagai integrasi wajib. Catatan tentang penundaan di bawah merekam opsi sebelum keputusan tersebut. Ikuti [PRD v1.2](PRD-NgajiGaes.md) dan [brief Hermes](BRIEF-HERMES-META-ADS.md) untuk implementasi.

**Rekomendasi untuk dashboard lengkap — gunakan Scalev untuk penjualan dan Meta Ads Insights untuk performa iklan.** Jika versi pertama hanya menampilkan omzet, pelanggan, checkout dan konversi halaman, tunda integrasi Meta. Jika ingin melihat laba setelah iklan sebelum integrasi selesai, impor belanja aktual dari Ads Manager.

## Dasar pemeriksaan

Indeks publik [Scalev v3](https://dev.scalev.com/llms.txt) memuat 442 halaman referensi unik saat diperiksa. Pemeriksaan meliputi judul dan ringkasan di seluruh indeks, dokumentasi webhook serta tujuh skema OpenAPI berikut. Ini pemeriksaan kontrak publik. Hak akses, keterisian atribut dan selisih terhadap transaksi nyata NgajiGaes belum diuji.

| GET pada Scalev | Informasi yang berguna | Batas penggunaan |
|---|---|---|
| [Daftar order](https://dev.scalev.com/reference/listorders) | ID order, status, toko, produk, biaya, UTM sumber, tanda pembelian FB, ID piksel | Tidak ada kolom standar belanja per iklan. Piksel dapat dipakai banyak iklan |
| [Detail order](https://dev.scalev.com/reference/getorder) | Waktu bayar, nilai, diskon, HPP bila diisi, fee, item, metadata dan riwayat pembayaran | advertiser.id adalah ID pengguna Scalev. Metadata bebas perlu dibuktikan dengan sampel |
| [Statistik order](https://dev.scalev.com/reference/getorderstatistics) | Jumlah order dan omzet kotor menurut periode, status atau kelompok seperti halaman | Pengelompokan advertiser_id tidak membuktikan kampanye, ad set atau iklan Meta |
| [Statistik per produk](https://dev.scalev.com/reference/getorderstatisticsbyproduct) | Jumlah order dan omzet kotor per produk berdasarkan rentang pembuatan draf | Jangan langsung gunakan hasilnya untuk omzet berdasarkan waktu bayar |
| [Detail checkout intent](https://dev.scalev.com/reference/getcheckoutintent) | Status, aktivitas terakhir, item, order terkait, ad_source, affiliate_code dan UTM source, medium, campaign, content, term | Bergantung pada parameter yang ditangkap dan ketersediaan fitur. Tidak menjamin semua pembelian punya ID iklan |
| [Jejak klik](https://dev.scalev.com/docs/web-analytics) | /v3/web-analytics/ad-clicks mengelompokkan tampilan, pengunjung dan sesi menurut bukti klik | Kunjungan ulang bisa memiliki jejak klik lama. Tidak cocok menjadi pembilang CTR iklan |
| [Omzet per sumber](https://dev.scalev.com/docs/web-analytics-journeys-and-revenue) | /v3/web-analytics/source-revenue memuat trafik awal serta jumlah dan nilai order lunas tertaut per dimensi UTM | Tanggal memilih kelompok kunjungan asal. Refund berikutnya tidak memperbarui snapshot pembayaran. Gunakan order dan refund untuk keuangan |

[Ad Funnel](https://tutorial.scalev.com/funnel-analysis/) menampilkan statistik Meta di layar Scalev bila akun terhubung. Di indeks publik yang diperiksa, tidak ditemukan endpoint pengambilan laporan Ad Funnel, belanja atau delivery Meta per iklan. [Pengiriman event konversi](https://dev.scalev.com/docs/storefront-api-advertising-conversion-events) mengirim sinyal ke platform iklan. Jalur itu tidak menyediakan laporan biaya iklan untuk aplikasi.

## Laporan yang dapat dibangun dari Scalev

- **Omzet dan CRM.** Gabungkan [webhook Scalev](https://dev.scalev.com/docs/webhook-events) dan detail order. Satu order dapat memunculkan pemberitahuan paid dan settled. Hitung pembelian sekali. Gunakan tanggal pembayaran untuk omzet dan catat refund terpisah.
- **Funnel halaman.** [Web Analytics](https://dev.scalev.com/docs/web-analytics) mencakup trafik, halaman, sumber UTM, audiens, interaksi, konversi dan perjalanan halaman. Filter ad_click=meta mempersempit ke trafik dengan jejak Meta. Gunakan /conversion untuk pembayaran dalam periode dan /order-funnel untuk hasil kunjungan asal yang dapat ditautkan ke order. Jangan samakan pengunjung situs dan jangkauan iklan.
- **Konversi per kampanye.** Periksa /source-revenue dengan utm_type=campaign dan content secara terpisah. Tetapkan konvensi ID stabil di tautan baru, misalnya campaign untuk ID kampanye, term untuk ID ad set dan content untuk ID iklan jika parameter itu masih bebas. Uji apakah ID bertahan hingga checkout. Jangan gabungkan baris agregat berdasarkan posisi atau nama.
- **Izin dan kecepatan.** Untuk baca, periksa order:list, order:read, order:statistics:read, checkout_intent:read, checkout_intent:list dan web_analytics:read sesuai kebutuhan. Web Analytics mendokumentasikan batas bersama 600 permintaan per jam per kredensial. Simpan hasil sementara. Perbarui transaksi dengan webhook dan tampilkan waktu pembaruan tiap sumber.

## Data yang perlu dilengkapi dari Meta

Gunakan [Ads Insights API](https://developers.facebook.com/docs/marketing-api/insights/) dengan izin baca ads_read. Hermes dapat membantu pemasangan jika akses disetujui. Tidak diperlukan izin mengubah budget untuk laporan. [Referensi field](https://developers.facebook.com/docs/graph-api/reference/adaccount/insights/) mencakup identitas serta metrik iklan.

| Kebutuhan | Data yang dipakai |
|---|---|
| Belanja aktual, termasuk iklan tanpa order | account_id, campaign_id, adset_id, ad_id, date_start, date_stop dan spend per iklan per hari. Pisahkan nominal pagu yang dikonfigurasi dari spend |
| Performa klik | impressions, inline_link_clicks, inline_link_click_ctr dan cpm. CPC tautan dihitung dari spend dibagi klik tautan bila ada klik |
| Indikasi fatigue | Bandingkan frequency, reach, CTR tautan dan CPA untuk periode setara. Minta reach dan frequency untuk tiap rentang penuh. Jangan jumlahkan reach harian |
| CPA dan ROAS berbasis pembayaran | Belanja Meta dibagi order lunas teratribusi, serta penjualan bersih teratribusi dibagi belanja. Tetapkan satu kredit utama per order dan satu jendela yang konsisten |

**Tes keputusan selama tujuh hari penuh.** Cocokkan biaya dengan Ads Manager pada akun, tanggal, zona waktu dan mata uang yang sama. Sertakan iklan dengan spend positif dan nol order. Cek minimal satu jalur klik hingga order lunas dan satu order tanpa UTM. Laporkan porsi yang tidak terpetakan. Jika ID iklan tidak terbawa, batasi analisis ke tingkat yang terbukti. Meta API sendiri tidak dapat memulihkan hubungan order yang hilang.

**Jika konektor langsung ditunda.** Impor CSV dengan kolom yang sama. Pilih satu sumber belanja aktif per akun, iklan dan tanggal. Gantikan nilai yang bertumpang tindih ketika beralih ke API. Selama biaya belum tersedia, beri label laba sementara dan tahan rekomendasi perubahan budget.
