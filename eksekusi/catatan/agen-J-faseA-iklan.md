# Catatan Agen J · Fase A (A1, A4, A5)

Branch `agen/faseA-iklan` (dari `main-g5fjx8` 205c772). `STATUS.md`, `UJI.md` dan `bukti/P1–P7` tidak diubah. Migrasi baru: 0900 dan 0901 saja.

## Cara menjalankan
- Demo: `cd app && npm run dev`, masuk sebagai Pemilik. `/iklan` (rekonsiliasi, grafik belanja harian), `/ringkasan` (grafik), `/kontak/[id]` (tautan order).
- Uji PostgreSQL: `npm run db:up`, `export DATABASE_URL=$(cat .pgdata/database-url)`, `npm run db:migrate`, `npm run db:seed:test`, `npm run test:integration`.
- Simulasi pembelian penawaran (demo saja): `POST /api/v1/demo/crm {"action":"simulate_order","deal_id":"<peluang cross/upsell>","count":1|2}`; reset `{"action":"reset_clock"}`.
- Reset rekonsiliasi demo: `POST /api/v1/demo/rekonsiliasi-reset`.

## A1 · Rekonsiliasi Meta 7 hari (H02, U25)
- Migrasi 0900 (kolom tambahan `ad_reconciliations`, CHECK: matched wajib 0 selisih, empat mata, 7 hari, panjang bukti). Domain murni `src/domain/rekonsiliasi.ts`; server `src/server/meta/rekonsiliasi*.ts`; rute `/api/v1/ads/reconciliations` (GET `ads.read`, POST `ads.reconcile`), `/[id]/review` (`ads.reconcile.review`, MFA segar 10 menit). Izin diberikan ke pemilik dan keuangan.
- Masukan: total per akun (belanja, impresi, klik) atau CSV Ads Manager per iklan per hari (parser `csv-ads`). Perbandingan dengan `ad_insights` desimal 4 digit tanpa float, selisih per baris (maks 200 baris tersimpan, hitungan penuh di `discrepancy_count`).
- `matched` ditolak bila data aplikasi berubah sejak perbandingan (`DATA_CHANGED`) dan bila pembuat = peninjau. Label "laporan lengkap" di `/iklan` hanya bila tidak ada penahan, harian lengkap, rekonsiliasi `matched`, segar (akhir rentang ≤ 14 hari) dan tidak berubah.
- Demo punya akun virtual berlabel simulasi (data diturunkan dari fixture). Isolasi toko diuji.

## A4 · Batas CPA dan kontribusi produk dari keuangan
- `productEconomy` pada sumber keuangan (demo dan PG). Penjualan bersih = omzet − refund terkonfirmasi (tanggal konfirmasi), HPP dikurangi `cost_reversed`. Biaya variabel nyata dari pembukuan: terikat order langsung ke produk, tanpa order dialokasikan proporsional omzet kotor. Produk beromzet tanpa baris biaya sama sekali ditahan `FEE_MISSING` (tidak ditebak nol).
- Kontribusi produk memakai rumus yang sama. Angka kontrol keuangan tidak berubah (52.007.000 / 28.176.825, diuji).
- **Nilai saran tidak berubah pada data demo dan seed**: tidak ada refund dan biaya per order seed = tarif fixture. Nilai berubah hanya bila ada refund atau biaya nyata berbeda (diuji di `produk-ekonomi-pg.test.ts`: refund menurunkan batas CPA, biaya gateway tambahan menurunkan batas CPA).
- Tes migrasi lama memakai nomor 0900–0902 untuk berkas contoh; dipindah ke 9900-an agar rentang nyata bebas.

## A5 · U07 dan F16
**U07 (0901).** `deals.link_state/link_reason/linked_at/actual_value` dan `deal_link_candidates` (append-only). Aturan murni di `src/domain/pipeline/offer-link.ts`: order lunas kontak yang sama berisi produk tujuan, dibayar sejak bukti "ditawari" sampai masa berlaku (`offers.valid_hours`, bawaan 168 jam). Tepat satu kandidat bebas: tertaut, peluang menang, nilai aktual = baris produk tujuan saja. Dua kandidat atau satu yang sudah dipakai peluang lain: `ambiguous` (MULTIPLE_CANDIDATES / ORDER_TAKEN), kandidat dicatat, tanpa atribusi. Tanpa bukti ditawari: tidak ada atribusi. Putaran CRM menautkan sebelum pemicu akuisisi. Detail kontak menampilkan tautan atau "Perlu tinjau".

**F16.** `src/domain/data-status.ts`: final, sementara (hari berjalan), parsial (Meta tertunda sejak sinkron terakhir, hari kosong sinkron harian, sinkron hari berjalan sebagian). TrendChart: garis putus berbeda pola (sementara `7 5`, parsial `2 5`), penanda hollow, pita latar berpola, legenda, catatan teks, kolom Status pada tabel, aria-label titik, teks pembaca layar. Sparkline dan kartu KPI ikut. `/iklan` mendapat grafik "Belanja harian Meta" (`daily` pada `/ads/insights`, hanya `ads.read`).

## Hasil uji (lokal)
| Perintah | Hasil |
|---|---|
| lint | 0 error; 2 peringatan hanya di `pw.cloud*.config.ts` lokal (tidak di-commit) |
| `tsc --noEmit` | bersih |
| `npm test` | 42 berkas, 609 lulus |
| `npm run test:integration` | 29 berkas, 279 lulus (setelah `db:migrate` 0901 pada DB dev) |
| `npm run build` | lulus |
| e2e demo | 147 lulus, 7 dilewati; satu kegagalan (`p1-meta-tertunda`, teks tersembunyi kartu memuat kata "sementara") diperbaiki, spec itu dan `a5` lulus ulang |
| e2e P4 | 10 lulus |

## Usulan perubahan UJI.md
H02 dan U25: tetap Menunggu bukti eksternal (perbandingan nyata dengan Ads Manager butuh akun asli); bagian lokal lulus (alur, MFA, empat mata, label). U07 → Lulus lokal. F16 → Lulus lokal (kartu, grafik, tabel; ekspor sudah dari Agen sebelumnya).

## File bersama yang disentuh
`src/domain/permissions.ts`, `src/types/api.ts`, `src/types/crm.ts`, `src/server/demo-state.ts`, `src/server/ads.ts`, `src/server/saran.ts`, `src/server/finance/{source,demo,pg}.ts`, `src/server/produk/{context,products,export}.ts`, `src/server/crm/{runtime,contacts,demo,demo-control}.ts`, `src/components/ui/{TrendChart,Sparkline,MetricCard}`, `IklanView.tsx`, `RingkasanView.tsx`, `ContactDetailView.tsx`, `tests/unit/auth-akses.test.ts`, `tests/integration/migrasi.test.ts`.

## Masih simulasi atau belum
- Rekonsiliasi: angka Ads Manager dimasukkan manual; belum ada pembanding dengan akun nyata. Demo memakai akun virtual.
- U07: hanya order lunas yang ditautkan (order belum lunas tidak memicu "menunggu bayar"); penawaran kedaluwarsa tidak ditutup otomatis; tidak ada alur tinjau manual untuk kasus ambigu (hanya ditandai); refund sesudah tautan tidak membatalkan tautan. Pada kasus ambigu, order tujuan tetap mendapat kartu akuisisi masing-masing (repeat tanpa atribusi).
- F16: status parsial Meta di Ringkasan diturunkan dari status sumber dan waktu sinkron terakhir, bukan dari daftar hari kosong per hari (daftar itu hanya ada di `/iklan` PostgreSQL).
- Tidak diuji beban.

## Perbaikan uji p1-meta-tertunda (temuan orkestrator)
Gejala: `expect(getByText("Sementara")).toHaveCount(0)` setelah "Pulihkan simulasi Meta" gagal (3 elemen) bila spec dijalankan sendiri, lulus bila dijalankan setelah spec lain.
Akar masalah: bukan jam dinding. Jam demo dibekukan 15 Des 2026 23:59 WIB, jadi 15 Des selalu hari berjalan. Sejak F16, Ringkasan menandai hari itu "Sementara" di legenda, catatan grafik dan deskripsi grafik (pencocokan `getByText` tidak peka huruf besar dan memakai substring). Itu perilaku F16 yang disengaja, bukan sisa tanda Meta tertunda. Uji lama lolos hanya karena `toHaveCount(0)` terpenuhi seketika saat halaman masih skeleton (data belum termuat), sehingga hasilnya bergantung pada kecepatan muat.
Perbaikan (hanya uji, tanpa mengubah perilaku): tunggu data termuat (omzet Rp52.007.000 tampil), lalu periksa maksud awalnya: kartu Belanja iklan, Laba operasional dan Omzet lunas tidak berlabel Sementara, catatan grafik hanya menyebut "hari berjalan belum tutup", tanpa "Parsial" dan tanpa "meta tertunda". Asersi tertunda (badge Sementara di kartu, omzet tetap) tidak diubah.
Pelonggaran ini beralasan karena PRD F16 (A5) menambah penanda hari berjalan di grafik Ringkasan; perilaku P1 untuk kartu KPI tetap diuji penuh.
Verifikasi: spec sendirian 2 kali lulus; e2e demo penuh 2 kali berturut-turut (15:03 dan 15:06 UTC) 148 lulus, 7 dilewati.
