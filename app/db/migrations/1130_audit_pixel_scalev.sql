-- 1130 · Audit pixel Scalev: satu hasil terakhir per toko, hanya agregat (tanpa ID order atau data pelanggan).
create table scalev_pixel_audits (
  store_id   uuid primary key references stores (id),
  checked_at timestamptz not null,
  result     jsonb not null
);
