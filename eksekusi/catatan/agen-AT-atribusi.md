# Agen AT · Atribusi dari order Scalev dan gambar produk (24 Des 2026)

Branch `agen/atribusi-gambar`.

## Temuan

1. **Dua sebab order teratribusi 0, bukan satu.** `recordTouch` tidak dipanggil jalur Scalev, dan `attributeOrders` (pembuat baris `credits`) juga hanya dipanggil seed. Jejak tanpa klasifikasi tetap tampil "belum cocok".
2. **Bentuk UTM pada payload order Scalev belum terbukti.** Fixture "nyata tersamarkan" hanya memuat bidang yang dibaca adaptor, dan catatan Hermes (`hermes-scalev-nyata.md` bagian 8) menyebut bidang UTM tidak ada di sampel API 4.326 order. Audit API menyebut UTM ada di **daftar** order, belum tentu di detail.
3. **Host CDN gambar Scalev belum terbukti.** Tidak ada contoh URL gambar di repo. Dipakai `cdn.scalev.id` (usulan orchestrator).
4. Keputusan MZ 23 Des ("pengukuran 3 lapis tanpa UTM") membatalkan ingest UTM saat itu. Pekerjaan ini menghidupkannya lagi atas temuan 24 Des. Gross profit utama tidak berubah.

## Yang dibuat

- `parseAttribution` (`scalev/payload.ts`): `utm_source/medium/campaign/content/term/id` di tingkat atas atau di `utm`, `utm_data`, `utm_params`, `attribution`, `tracking`, `metadata`; cookie `_fbc`/`fbc`. Tidak pernah melempar. ID berupa angka JSON di atas 2^53 ditolak (digit sudah rusak).
- Satu jejak per order (`touches.origin='scalev'`, indeks unik, migrasi 1220). Webhook, tarik ulang dan backfill memakai fungsi yang sama (`recordOrderTouch`), lalu klasifikasi dalam transaksi order.
- Tarik ulang mencocokkan lagi jejak 30 hari terakhir bila iklannya baru tersinkron dari Meta.
- Gambar: `product_map.image_url` (migrasi 1221), gambar varian lalu produk, https saja. Tampil di Ringkasan, Produk dan detail produk; kosong atau gagal muat kembali ke sampul warna. Halaman Iklan tidak punya sampul produk, jadi tidak diubah.
- CSP `img-src` menambah `https://cdn.scalev.id` saja. Tes CSP lama (`tidak ada https://`) diganti asersi persis: hanya `img-src` yang memuat URL, tanpa `*`.
- Tile "Order teratribusi" menyebut berapa order tanpa atribusi yang ber-UTM checkout.

## Keputusan bukti (aturan attr-1 tidak diubah)

| Payload | Bukti | Kelas | Masuk "Order teratribusi" |
|---|---|---|---|
| `_fbc` ≤ 7 hari sebelum order + ID iklan cocok | `click_id` | `primary` | Ya |
| UTM berbayar saja (tanpa waktu klik) | `checkout_utm` | `checkout_utm` | **Tidak** |
| `utm_medium` organik/bio | `none` | `organic` | Tidak |
| `fbclid` tanpa waktu | tidak dipakai sebagai klik | menurut UTM | Tidak |

`fbclid` polos tidak memuat waktu klik. PRD 16 dan ERD 11.3 melarang menebaknya, jadi tidak diberi kredit. Ini lebih ketat daripada brief agen.

**Akibat:** bila payload Scalev membawa UTM tetapi tidak membawa `_fbc`, "Order teratribusi" dan ROAS internal **tetap 0**. Order muncul di "Cakupan atribusi > UTM checkout saja".

### Usulan untuk pemilik (belum dikerjakan)

- **A (disarankan).** Aturan `attr-2`: `checkout_utm` yang ID iklannya cocok persis diberi kredit iklan, berlabel "menurut UTM checkout". Risiko: tidak ada batas 7 hari karena waktu klik tidak diketahui, dan link yang dibagikan ulang ikut mendapat kredit.
- **B.** Aturan tetap; tambah kolom "Order UTM" dan "ROAS UTM" per iklan, terpisah dari ROAS internal. Lebih jujur, satu kolom lagi di tabel.

## Cara menjalankan (Hermes, produksi)

Setelah image baru dipasang dan migrasi 1220–1221 diterapkan (`$EG` seperti di `deploy/README-produksi.md` bagian 8):

```sh
$EG exec -T worker tsx scripts/scalev-touches.ts --kering --api --sejak=2026-12-01
$EG exec -T worker tsx scripts/scalev-touches.ts --terapkan --api --sejak=2026-12-01
$EG exec -T worker tsx scripts/katalog-scalev.ts            # dry-run: baris "gambar: ... host: ..."
$EG exec -T worker tsx scripts/katalog-scalev.ts --terapkan
```

Tanpa `--api` hanya payload webhook tersimpan yang dibaca; order hasil tarik ulang tidak punya payload. `--api` hanya GET: seluruh halaman daftar order ditambah satu detail per order yang belum punya jejak.

Yang dilaporkan Hermes (tanpa data pelanggan):

1. Baris "nama bidang atribusi terlihat": `webhook:`, `daftar:`, `detail:`.
2. Baris `kelas:` dan "cocok dengan ID iklan Meta".
3. Host gambar. Bila bukan `cdn.scalev.id`, gambar tidak tampil; tambahkan host itu ke `IMAGE_HOSTS` di `src/server/security-headers.ts`.

## Yang dicek pemilik

Ads Manager > iklan > Tracking > **URL parameters**:

```
utm_source=facebook&utm_medium=paid_social&utm_campaign={{campaign.id}}&utm_term={{adset.id}}&utm_content={{ad.id}}
```

Pakai `.id`, bukan `.name`. Lalu buka satu link iklan, buat order uji, dan lihat apakah UTM muncul pada order di Scalev. Iklan lama tanpa parameter tidak bisa diatribusikan mundur.

## Belum terbukti / batas

- Semua diuji dengan data sintetis. Bentuk payload, keberadaan `_fbc` dan host gambar menunggu laporan Hermes.
- Bila UTM hanya ada di API (bukan di webhook), order baru tidak otomatis mendapat jejak sampai ada tarik ulang yang membaca detailnya. Tindak lanjut: ambil detail saat webhook diterapkan.
- Gambar yang hanya ada di detail produk (daftar sudah memuat varian) tidak terambil.
- `_fbc` adalah pengenal semu dan belum masuk jadwal retensi `touches`.

## Hasil uji

lint 0, typecheck 0, unit 927, integrasi 565, build lulus, e2e demo 176 + 7 skip, P4 15, live-kosong 1.

## Lanjutan: attr-2 (branch `agen/atribusi-utm-2`, 24 Des 2026)

Keputusan pemilik "Ya hitung UTM" (`KEPUTUSAN-B1-B5.md`, bagian terakhir). Bagian ini menggantikan usulan parameter URL dan perintah Hermes di atas.

### Aturan

Urutan per order: batas bayar 7 hari, klik `_fbc` dalam 7 hari, organik, lalu UTM checkout.

| Bukti | Hasil |
| --- | --- |
| ID iklan persis di `utm_id`, `utm_term` atau `utm_content` | kredit, `match_by=id` |
| `utm_content` = nama tepat satu iklan pada akun yang terhubung ke toko | kredit, `match_by=name`, lencana "cocok nama" |
| Nama atau ID menunjuk lebih dari satu iklan | ambigu, tanpa kredit |
| UTM Meta yang tidak menunjuk iklan yang dikenal | "UTM checkout saja", tanpa kredit |

- Nama dibandingkan setelah decode URL (`%20`, `+`), trim dan penyatuan spasi ganda. Huruf besar-kecil harus sama.
- Cocok nama hanya bila `utm_source` kosong atau Meta (termasuk `FacebookAds`) dan medium bukan organik. `FacebookAds` dihitung sumber berbayar walau medium berisi penempatan.
- Batas panjang nilai UTM naik dari 200 ke 600 supaya nama ter-encode tidak terpotong.
- `_fbc` berumur lebih dari 7 hari tidak lagi dipakai sebagai klik, sehingga UTM checkout tetap dinilai. Sebelumnya order seperti itu jatuh ke "Belum cocok".
- `fbclid` disimpan di `touches.fbclid` (audit saja, bukan klik).
- Migrasi `1222_atribusi_attr2.sql`: kolom `match_by` dan `fbclid`.
- `ATTRIBUTION_RULE_VERSION = "attr-2"`. Baris kredit yang hasilnya tidak berubah tetap berlabel `attr-1`.

### Riwayat nama

Sinkron Meta menimpa `ads.name`, jadi riwayat nama tidak ada. Pencocokan memakai nama sekarang. Sekali sebuah order cocok nama (atau ambigu), hasilnya disimpan: ganti nama atau duplikat iklan sesudahnya tidak mengubah order itu. ID iklan yang datang belakangan tetap menggantikannya.

Batas:

- Order yang belum pernah dinilai (backfill) memakai nama hari ini.
- Iklan yang diganti nama sebelum order dinilai tidak cocok. Bila iklan lain sekarang memakai nama lama itu, kredit bisa jatuh ke iklan yang salah.
- Menurut pemahaman saya, Meta mengisi `{{ad.name}}` dengan nama saat iklan pertama kali terbit dan tidak mengubahnya saat diganti nama. Perlu verifikasi di bantuan Meta (keyakinan sedang, tidak dicek dari sini).
- Kelas ambigu tidak menyimpan daftar kandidat, jadi tidak menahan saran per iklan.

### Perbedaan dari tes dan fixture lama

Aturannya berubah, jadi harapan tes berikut diperbarui: UTM ber-ID sekarang `primary` (`meta-domain`, `meta-csv-atribusi` order ATR-D, `atribusi-scalev-pg`), dan `parseAttribution({fbclid})` sekarang mengembalikan data audit tanpa klik. Seed Meta memakai `utm_content` yang tidak dikenal untuk contoh "UTM checkout saja", sehingga angka P1/P4 tetap.

### Untuk Hermes (setelah deploy dan migrasi 1222)

```
$EG exec -T worker tsx scripts/scalev-touches.ts --kering --api --sejak=2026-12-01
$EG exec -T worker tsx scripts/scalev-touches.ts --terapkan --api --sejak=2026-12-01
```

Pastikan sinkron Meta sudah memuat iklan sejak tanggal itu. Laporkan baris "cocok ID iklan · cocok nama · ambigu · order tanpa UTM" dan "nama bidang atribusi terlihat". `--kering` menulis nol baris. Order yang sudah punya jejak dinilai ulang dari UTM tersimpan; `--api` hanya membaca order yang belum punya jejak.

### Temuan produksi 24 Des (STATUS, uji kering attr-1) dan tindak lanjutnya

- UTM ada di detail order (`metadata.utm_*`, `metadata.fbc`), webhook hanya membawa `metadata.event_source_url`. Parser sekarang juga membaca query `event_source_url`; bidang UTM eksplisit menang. Order baru dapat jejak langsung dari webhook, dan backfill tanpa `--api` ikut membacanya dari payload tersimpan.
- `metadata.fbc` dibaca sebagai bukti klik; waktunya diambil dari nilai `fb.1.<ms>.<id>`. Karena hanya ada di detail, rekonsiliasi malam (02.30 WIB) sekarang juga membaca detail order lunas yang baru dikenal dari URL webhook atau belum punya jejak. Paling banyak tiga kali per order (jendela 3 hari). Akibatnya bukti klik bisa terlambat sampai satu hari; atribusi dari UTM langsung.
- Prioritas per kunci: bidang `utm_*` dari detail menang atas query `event_source_url`, apa pun urutan datangnya. Asal tiap kunci disimpan di `touches.utm_url`. Satu order tetap satu jejak.
- `--api` pada backfill juga membaca ulang order yang jejaknya baru dari URL.
- `--kering` melaporkan "sumber UTM": bidang `utm_*` (detail) atau query `event_source_url`.
- Gambar juga datang dari `cdn.scalev.com`: host itu masuk `IMAGE_HOSTS`.
- NUL dan potongan emoji di nilai UTM dibuang, karena jsonb menolaknya dan order bisa gagal diterapkan.

### Yang dicek pemilik

Pemilik memutuskan format UTM iklan berjalan tidak diubah (`KEPUTUSAN-B1-B5.md`). Dengan format itu:

1. Nama iklan perlu unik di semua kampanye, termasuk hasil duplikat. Nama ganda membuat order jadi "Ambigu".
2. Jangan ganti nama iklan yang sudah terbit (lihat bagian Riwayat nama).
3. Untuk iklan baru saja, menambah `utm_term={{ad.id}}` membuat pencocokan memakai ID. Ini pilihan.

### Hasil uji attr-2

Sesudah gabung main `a678000` (Agen AU): lint 0, typecheck 0, unit 934, integrasi 586, build lulus, e2e demo 176 + 7 skip, P4 16, live-kosong 1 (termasuk order ber-`utm_content` nama iklan lewat `event_source_url`).
