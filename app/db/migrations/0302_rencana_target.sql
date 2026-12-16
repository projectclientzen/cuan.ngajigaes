-- 0302 · P3 Target: rencana bulanan berversi (ERD 4 monthly_plans, ERD 9 "Rencana").
-- Setiap revisi = satu baris baru (append-only). Versi terbesar per (toko, produk, bulan) adalah yang aktif.
-- Kunci optimis: penyunting mengirim versi yang dilihatnya; hanya versi terakhir yang boleh dilanjutkan.

-- Bobot harian: array bilangan bulat basis poin (1/10000) sepanjang hari dalam bulan, jumlah tepat 10000 (= 1 = 100%).
-- NULL = pembagian merata. Bilangan bulat dipakai agar penjumlahan tepat (tanpa pecahan biner).
create function ng_plan_weights_ok(w jsonb, m date) returns boolean
language sql immutable as $$
  select case
    when w is null then true
    when jsonb_typeof(w) <> 'array' then false
    when jsonb_array_length(w) <> extract(day from (m + interval '1 month' - interval '1 day'))::int then false
    else coalesce((
      select bool_and(jsonb_typeof(e) = 'number' and (e #>> '{}') ~ '^[0-9]{1,5}$') and sum(case when (e #>> '{}') ~ '^[0-9]{1,5}$' then (e #>> '{}')::int else 0 end) = 10000
        from jsonb_array_elements(w) e
    ), false)
  end
$$;

create table monthly_plans (
  id           uuid primary key default gen_random_uuid(),
  store_id     uuid references stores (id),          -- kosong = seluruh bisnis (API P3 hanya cakupan toko)
  product_id   uuid,                                 -- kosong = induk; terisi = anak per produk
  month        date not null check (extract(day from month) = 1),   -- tanggal 1, bulan WIB
  basis        text not null default 'paid_revenue' check (basis in ('paid_revenue', 'net_sales')),
  revenue_goal bigint not null check (revenue_goal > 0),
  spend_limit  bigint check (spend_limit >= 0),      -- pagu iklan bulanan
  test_limit   bigint check (test_limit >= 0),       -- pagu dana tes
  day_weights  jsonb,
  version      int not null check (version >= 1),
  reason       text check (reason is null or length(reason) <= 200),
  changed_by   uuid references users (id),           -- pelaku revisi
  approved_by  uuid references users (id),
  created_at   timestamptz not null default now(),
  check (product_id is null or store_id is not null),
  check (ng_plan_weights_ok(day_weights, month)),
  foreign key (store_id, product_id) references product_map (store_id, product_id)
);
-- Satu versi per rangkaian (toko, produk, bulan); NULL pada cakupan diperlakukan sama (ERD 9).
create unique index monthly_plans_version on monthly_plans (
  coalesce(store_id, '00000000-0000-0000-0000-000000000000'::uuid),
  coalesce(product_id, '00000000-0000-0000-0000-000000000000'::uuid),
  month, version
);
create index monthly_plans_lookup on monthly_plans (store_id, month, version desc);
create trigger monthly_plans_append_only before update or delete on monthly_plans
  for each row execute function ng_forbid_mutation();
