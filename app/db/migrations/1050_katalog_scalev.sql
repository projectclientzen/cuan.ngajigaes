-- 1050 · Katalog bersumber dari Scalev (keputusan pemilik 22 Des 2026). Satu varian Scalev = satu produk internal;
-- metadata sinkron disimpan pada pemetaan toko. Baris tidak pernah dihapus oleh sinkron: varian hilang hanya ditandai.

alter table product_map
  add column source text not null default 'manual' check (source in ('manual', 'scalev')),
  add column synced_at timestamptz,                  -- terakhir terlihat di katalog Scalev
  add column missing_at timestamptz,                 -- diisi bila varian tidak ada lagi di katalog
  add column item_type text,                         -- item_type Scalev apa adanya
  add column jenis text,                             -- label tampilan: E-book, E-course, Webinar, ...
  add column external_product_id text,
  add column external_ref text,                      -- unique_id atau sku varian bila ada
  add column external_price bigint check (external_price is null or external_price >= 0);
