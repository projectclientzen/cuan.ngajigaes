# Integrasi Scalev API — Validasi Live (19 Des 2026)

Catatan untuk CC (Claude Code) dan tim: perubahan kode di repo cuan untuk membaca
order Scalev via API. Semua angka diverifikasi terhadap akun NgajiGaes nyata.

## Kebutuhan token reads (rekomendasi untuk CC)

Untuk integrasi baca order + keuangan dashboard, cukup buat **restricted API key**
di Scalev → Settings → Developers → API Keys dengan scope baca saja:

| Scope | Dipakai untuk |
|---|---|
| `order:list` | List order (pagination `next_cursor`) |
| `order:read` | Detail order (`GET /v3/orders/{id}`) |
| `order:statistics:read` | Agregat omzet per periode |
| `web_analytics:read` | (opsional) funnel/sumber trafik |
| `checkout_intent:list`, `checkout_intent:read` | (opsional) atribusi iklan |

Tidak perlu scope tulis (`order:create`, `order:delete`, `order:change_status`, dll)
kecuali aplikasi memang membuat/mengubah order. Untuk dashboard laporan, scope di atas
sudah cukup — prinsip least privilege.

## Endpoint webhook: `/api/webhooks/orderscalev`

Rute tetap baru: `src/app/api/webhooks/orderscalev/route.ts` (POST, GET health).

Alasan: Scalev hanya mengizinkan SATU webhook URL per akun dan URL tidak bisa memuat
UUID koneksi. Rute ini resolve koneksi Scalev live sendiri, lalu memanggil inti
`receiveScalevWebhook` yang sama dengan rute ber-UUID — verifikasi tanda tangan,
dedupe, event_inbox, balasan 2xx identik.

Alur setelah subdomain tersedia (mis. `order.ngajigaes.id`):
1. CNAME subdomain → VPS (atau proxy Cloudflare).
2. `.env.production`: `SCALEV_WEBHOOK_SIGNING_SECRET=<dari Scalev>` (min 16 char).
3. Update koneksi di DB: `webhook_secret_ref = 'env:SCALEV_WEBHOOK_SIGNING_SECRET'`.
4. Scalev dashboard: Webhook Endpoint URL = `https://order.ngajigaes.id/api/webhooks/orderscalev`.
5. Scalev kirim `business.test_event` → rute balas 200 tanpa signature (validasi endpoint).

Perilaku yang sudah diuji (integrasi, 2 tes baru + 19 tes webhook lama):
- `business.test_event` tanpa signature → 200 `{status:"test_ok"}`, tidak menyimpan baris.
- Event lain tanpa signature → 401 (tidak dilonggarkan).
- Rute lama `[connection]` tetap 401 untuk test_event tanpa signature (tidak berubah).

## Mapping API Scalev nyata → model dalam (validasi live)

Kode `src/server/scalev/payload.ts` + `read-client.ts` sebelumnya memakai kontrak
sintetis (`items`/`goods_net`/`invoice_total`/`payment.paid_at`). Respons nyata
diverifikasi 19 Des 2026 dan diperbaiki:

| Asumsi lama | Kenyataan Scalev (GET /v3/orders/{id}) | Perbaikan |
|---|---|---|
| `data.items[]` dengan `variant_id` | `orderlines[]` dengan `variant` (angka) | `mapOrderlines` |
| `goods_net` = jumlah item | `net_revenue` (gross = net + other_income "Biaya Payment QRIS") | goods_net = net_revenue |
| `invoice_total` | `gross_revenue` | invoice_total = gross_revenue |
| `payment.paid_at` | `paid_time` (root) | paidAt = paid_time |
| `updated_at` | `last_updated_at` | updatedAt = last_updated_at |
| Detail dibungkus `{data:...}` | Detail top-level (kadang wrapper) | `getOrder` baca keduanya |
| Pagination `?cursor=` | **DIIGNORAKAN** Scalev; harus `?next_cursor=` | listOrders pakai next_cursor + filter sisi klien |
| `order_status` di data | `status` (root) | orderStatus = status |

`discount` orderline bisa desimal (`20674.70`) dan ada `discount_code_discount`
terpisah; dihitung dalam satuan sen lalu dibulatkan. `unique_code_discount` dialokasikan
proporsional ke item (trigger DB `ng_check_order_items_total` mewajibkan
`sum(line_net) == goods_net`).

## Hasil live reconcile (DB terpisah `ngajigaes_meta_live`)

- 6.194+ order Scalev nyata masuk ke `orders`, `order_items` sesuai.
- `sum(goods_net) == sum(line_net)` (trigger DB terpenuhi).
- Idempoten: run kedua tidak menambah baris (0 fetched baru).
- Tidak menyentuh DB produksi, webhook, campaign, budget.
