# T1 · Scalev Nyata — `hermes/scalev-nyata`

Tanggal: 2026-12-20. Branch dari `origin/main-g5fjx8` @ `40ffdfb`.
Cherry-pick: `c1dab8a` + `0738c70` (`-x`, bersih, tanpa bentrok).

## 1. Kontrak sintetis vs nyata

| Asumsi sintetis | Kenyataan Scalev (2026-12-19) |
|---|---|
| `items[]` + `variant_id` | `orderlines[]` + `variant` (angka) |
| `goods_net` | `net_revenue` (`gross_revenue` = net + `other_income`) |
| `invoice_total` | `gross_revenue` |
| `payment.paid_at` | `paid_time` (root) |
| `updated_at` | `last_updated_at` |
| detail dibungkus `{data:...}` | detail di ROOT |
| `?cursor=` | `?next_cursor=` (cursor diabaikan Scalev) |
| `order_status` | `status` (root) |
| uang: angka bulat | list angka; **detail teks desimal 2 digit titik** (`"98000.00"`); `unique_code_discount` `"0.00"` |
| diskon bulat | `discount` bisa desimal (`20674.70`) |
| status tak dikenal → `pending` | ditolak / ditandai (lihat §3) |

## 2. Angka rekonsiliasi (tanpa data pribadi)

- Order nyata terbaca: **4.326** order berstatus terbaca (dump 7.731 baris).
- Total `goods_net` = `sum(line_net)` = **Rp153.898.160**; 1.584 item.
- Run kedua → 0 fetched baru (idempoten).
- Status order terlihat: `pending`, `completed`, `draft` (+ `confirmed` lewat history).
- Status payment terlihat: `paid`, `unpaid`, `settled`, `pending`. Refund: **tidak ada** di sampel.

## 3. Keputusan pemetaan & perbaikan

1. `parseRupiah`/`parseSen` menerima teks desimal bulat (`"98000.00"`), **menolak** pola
   ribuan ambigu (`"150.000"` → dulu terbaca 150) dan pecahan rupiah.
2. Status pembayaran/refund tak dikenal **tidak lagi** jadi `pending`; lihat
   `payload.ts` (tolak/`PayloadInvalidError`) dan `fase0/lib/scalev.ts` (karantina + lapor).
3. `unique_code_discount` dialokasikan proporsional ke item agar trigger
   `ng_check_order_items_total` (`sum(line_net) == goods_net`) terpenuhi.
4. `business.test_event` tanpa signature → **200** `test_ok`, **tidak menulis** baris
   apa pun; event lain tanpa signature → 401; signature salah → 401.
5. Rute tetap `/api/webhooks/orderscalev` (Scalev hanya izinkan 1 URL per akun, tanpa UUID).
   Bila >1 koneksi Scalev live → **409 AMBIGUOUS_CONNECTION**, tidak memilih salah satu.

## 4. Sampel tersamarkan (T1.6)

5 sampel nyata di `app/tests/fixtures/fase0/scalev/` berlabel `nyata-tersamarkan`:
`nyata-order-lunas`, `nyata-order-belum-bayar`, `nyata-order-diskon-desimal`,
`nyata-order-unique-code`, `nyata-daftar-order`.

- Direduksi ke bidang yang dibaca adaptor dulu; field token/URL/QRIS/media **dibuang**
  sebelum disamarkan; `customer.phone`/`email` tidak diikutkan.
- `npm run fase0:samarkan`: 4 nilai disamarkan, **0 sisa**.
- `npm run fase0:cocokkan -- --sumber scalev --masuk <folder> --ketat`: alat diluruskan
  ke kontrak nyata (detail root-level; daftar pakai `last_updated_at`). Hasil folder
  campuran (sintetis + nyata): semua kriteria LULUS. Folder khusus nyata:
  U16 + U17 LULUS; U01/U15/urutan/duplikat **belum terbukti** karena tidak ada sampel
  webhook nyata (menunggu pemilik memasang webhook — sesuai brief, webhook sengaja belum dipasang).

## 5. Skrip tmp → validasi

- `app/scripts/tmp/scalev-reconcile-live.mts` **dihapus**.
- `app/scripts/validate-scalev-live.ts` baru: GET saja, gate `APP_MODE=live` +
  `CONNECTORS_ENABLED=true`, kunci dari env, tidak diimpor build/worker/tes, tanpa skrip npm.

## 6. Scope token Scalev (rekomendasi)

Cukup restricted API key **baca saja** (least privilege):

| Scope | Dipakai untuk |
|---|---|
| `order:list` | List order (pagination `next_cursor`) |
| `order:read` | Detail order (`GET /v3/orders/{id}`) |
| `order:statistics:read` | Agregat omzet per periode |
| `web_analytics:read` | (opsional) funnel/sumber trafik |
| `checkout_intent:list`, `checkout_intent:read` | (opsional) atribusi iklan |

Tanpa scope tulis (`order:create`, `order:delete`, `order:change_status`).

## 7. Aktivasi webhook (setelah pemilik menyiapkan)

1. CNAME subdomain → VPS.
2. `.env.production`: `SCALEV_WEBHOOK_SIGNING_SECRET` (min 16 char).
3. DB: `webhook_secret_ref = 'env:SCALEV_WEBHOOK_SIGNING_SECRET'`.
4. Dashboard Scalev: Webhook Endpoint URL = `https://<subdomain>/api/webhooks/orderscalev`.
5. Scalev kirim `business.test_event` → rute balas 200 `test_ok`.

## 8. Masih menunggu

- Webhook nyata + tanda tangan nyata (Scalev belum dipasang — sengaja, sesuai brief).
- Event refund nyata (tidak ada di sampel 4.326 order).
- `checkout_intent` / atribusi UTM dari payload webhook (bidang UTM tidak ada di sampel API).

## 9. Gerbang

- lint 0 error; typecheck 0 error; unit 700/700 (46 berkas); integrasi 321/321 (34 berkas); build (lihat laporan).
