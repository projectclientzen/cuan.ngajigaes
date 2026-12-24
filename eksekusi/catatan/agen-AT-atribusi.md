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
