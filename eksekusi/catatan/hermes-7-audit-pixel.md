# Hermes 7 · Audit pixel Meta di Scalev lewat API (hanya baca)

Ditulis orchestrator 23 Des 2026. Tujuan: memastikan purchase value Meta yang dipakai menu Iklan dan "Di luar iklan" (keputusan 3 lapis, `eksekusi/KEPUTUSAN-B1-B5.md`) tidak ikut menghitung order yang belum lunas. Hasil di bagian "Hasil", push ke branch `hermes/audit-pixel-1`, jangan merge.

Sumber: katalog OpenAPI Scalev v3 (sha256 167bb06a…) dan dokumen `dev.scalev.com/docs/landing-pages-api` serta `storefront-api-advertising-conversion-events`. Dokumen Scalev menyebut event Purchase lazim dikirim **saat order dibuat** (termasuk transfer yang belum dibayar), atau alternatifnya saat halaman pembayaran sukses.

## Batas

- **Hanya GET.** Jangan memanggil POST/PATCH/DELETE apa pun (`/v3/fb-pixels` punya endpoint ubah dan hapus; jangan disentuh). Jangan mengubah halaman atau pixel.
- Token: pakai token baca Scalev di server. Scope yang dibutuhkan: `fb_pixel:list`, `fb_pixel:read`, `page:list`, `page:read`, `order:list`. Bila 401/403, tulis scope yang kurang dan berhenti; pemilik membuat token baca baru (tetap tanpa scope tulis).
- Jangan menulis ke repo atau laporan: token, ID pixel, conversion token, nama atau slug halaman, nama/telepon/email pelanggan, ID order. Cukup jumlah, persentase, dan nama event standar (mis. `Purchase`, `InitiateCheckout`). Halaman disebut "halaman 1, 2, …".
- Jalankan ini setelah T4 ulang selesai (ID toko Scalev yang benar sudah diketahui).

## Langkah

1. **Pixel:** `GET /v3/fb-pixels`. Laporkan jumlah pixel dan untuk masing-masing apakah `is_conversion_api` aktif (ya/tidak) dan apakah `test_event_code` terisi (ya/tidak; bila terisi, event masuk ke Test Events, bukan data iklan).
2. **Checkout flow:** `GET /v3/pages` lalu untuk tiap halaman checkout yang dipublikasikan, `GET /v3/pages/{page_id}/page-displays/{current_page_display_id}`. Catat per halaman: `form_display.onsubmit_fb_events` (event saat order dibuat), `onload_fb_events`, `after_submit_event`, dan apakah `tracking_config` ada. Bila `Purchase` ada di `onsubmit_fb_events` → Purchase terkirim saat order dibuat.
3. **Uji empiris order (paling kuat):** `GET /v3/orders` 30 hari terakhir dengan `columns=payment_status,is_purchase_fb,gross_revenue,payment_method,draft_time` (paginasi `next_cursor`, page_size 25). Hitung:
   - jumlah order lunas (`paid`/`settled`) dengan `is_purchase_fb=true` dan `false`;
   - jumlah order **belum lunas** (`unpaid`, termasuk yang kemudian batal) dengan `is_purchase_fb=true`;
   - total `gross_revenue` order belum lunas yang `is_purchase_fb=true` (ini perkiraan purchase value yang tidak pernah menjadi uang).
   Bila order belum lunas banyak yang `is_purchase_fb=true`, artinya Purchase terkirim sebelum bayar. Catat bahwa arti persis `is_purchase_fb` belum dijelaskan di dokumen Scalev (perlu konfirmasi).
4. **Kesimpulan** (satu dari tiga): (a) Purchase dikirim saat lunas → purchase value Meta bisa dipakai apa adanya; (b) Purchase dikirim saat order dibuat → purchase value Meta lebih tinggi dari uang masuk sekitar X% (dari langkah 3); (c) tidak bisa dipastikan → sebutkan data yang kurang.
5. Jangan mengubah setelan. Bila kesimpulan (b), tulis pilihan untuk pemilik: memindah Purchase ke halaman sukses bayar / event server saat paid (keputusan pemilik karena memengaruhi optimasi iklan yang sedang jalan), atau tetap dan aplikasi menandai selisihnya.

## Hasil

Hash uji: `15b734fe52c378b0bc6f977ea29631ac5b5aa8e4` (origin/main-g5fjx8 terbaru, memuat `d81f8c1`). Semua pemanggilan **GET saja**, tidak ada perubahan pixel/halaman/order.

### Langkah 1 — Pixel

- Jumlah pixel: **4**.
- `is_conversion_api` aktif: **4 dari 4 (100%)**.
- `test_event_code` terisi: **0 dari 4 (0%)** — tidak ada pixel dalam mode Test Events, jadi event masuk data iklan (bukan Test).

### Langkah 2 — Halaman checkout

- Total halaman toko: **22**, dipublikasikan: **20**.
- Halaman dengan `Purchase` di `onsubmit_fb_events`: **0 dari 20 (0%)**.
- Halaman dengan `onload_fb_events` terisi: **19 dari 20 (95%)**.
- Halaman dengan `after_submit_event` terisi (semua `success_page`): **20 dari 20 (100%)**.
- Halaman dengan `tracking_config`: **20 dari 20 (100%)**.
- Nama event standar yang terlihat di konfigurasi halaman: `AddPaymentInfo`, `InitiateCheckout`, `PageView`, `ViewContent`. **Tidak ada `Purchase` di event formulir.**

### Langkah 3 — Order 30 hari (uji empiris)

- Total order diambil: **6.389**.
- Order lunas (`paid` + `settled`) = 4.713:
  - `is_purchase_fb = true`: **4.709 (99,9%)**
  - `is_purchase_fb = false`: **4 (0,1%)**
- Order **belum lunas** (`unpaid`) = 1.676:
  - `is_purchase_fb = true`: **27 (1,6%)**
  - `is_purchase_fb = false`: **1.649 (98,4%)**
- `gross_revenue` order belum lunas yang `is_purchase_fb = true`: **2.632.931** (≈2,63 juta).

### Langkah 4 — Kesimpulan

**Kesimpulan (a): Purchase dikirim saat lunas.**

- Konfigurasi halaman mengirim `InitiateCheckout` saat order dibuat, **bukan** `Purchase`. Tidak ada `Purchase` di `onsubmit_fb_events` mana pun.
- Sejalan dengan itu: 99,9% order **lunas** ditandai `is_purchase_fb = true`, sementara hanya 1,6% order **belum lunas** yang ditandai true. Artinya tanda `Purchase` menyala sesudah pembayaran, bukan saat pembuatan order.
- Purchase value Meta karenanya **bisa dipakai apa adanya** (hampir semua true terjadi pada order lunas).

Catatan kehati-hatian (untuk pemilik, bukan butuh tindakan sekarang):
- Ada 27 order belum lunas (1,6%) yang tetap `is_purchase_fb = true` (Rp 2,63 juta gross). Kemungkinan order yang lunas lalu berubah status (refund/batal) sehingga tandanya tidak ditarik. Arti persis `is_purchase_fb` belum dijelaskan di dokumen Scalev; angka ini kecil tapi layak dikonfirmasi bila selisih uang-masuk vs purchase value jadi pertanyaan.
- Jumlah pixel (4), ID pixel, conversion token, nama/slug halaman, nama halaman, dan data pelanggan **tidak ditulis** di laporan ini (aturan).

### Batas terpenuhi

- Tidak ada POST/PATCH/DELETE. Tidak ada perubahan setelan.
