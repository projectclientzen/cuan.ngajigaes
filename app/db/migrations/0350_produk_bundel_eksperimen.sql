-- 0350 · P3 Produk dan eksperimen (ERD 3 dan 6, PRD frontend 5, FE05/FE06).
-- Cakupan: revisi produk (kunci optimistis), status jual 'paused', bundel, eksperimen beserta materi,
-- keputusan append-only, dan ID varian Scalev pada baris order untuk SKU yang belum terpetakan.
-- Tidak membuat tabel HPP berversi, pengeluaran atau target (dikerjakan alur keuangan).

-- ---------- produk ----------
alter table products add column revision int not null default 1 check (revision >= 1);

-- 'testing' dipertahankan hanya demi data lama. Status "sedang diuji" kini diturunkan dari eksperimen yang berjalan,
-- sehingga produk aktif dapat diuji sekaligus (U14).
alter table products drop constraint products_sales_status_check;
alter table products add constraint products_sales_status_check
  check (sales_status in ('inactive', 'testing', 'active', 'paused', 'retired'));

-- ID varian Scalev pada baris order. Kosong pada data lama. Dasar daftar SKU yang belum terpetakan.
alter table order_items add column external_variant_id text check (external_variant_id is null or external_variant_id <> '');
create index order_items_unmapped on order_items (store_id, external_variant_id) where product_id is null;

-- ---------- bundel ----------
create table bundle_lines (
  id           uuid primary key default gen_random_uuid(),
  bundle_id    uuid not null references products (id) on delete cascade,
  component_id uuid not null references products (id),
  quantity     int not null check (quantity between 1 and 99),
  created_at   timestamptz not null default now(),
  unique (bundle_id, component_id),
  check (bundle_id <> component_id)
);
create index bundle_lines_component on bundle_lines (component_id);

-- Larang siklus (A berisi B, B berisi A, atau rantai lebih panjang). Pemeriksaan di basis data karena
-- dua penyunting bersamaan dapat masing-masing lolos pemeriksaan aplikasi.
create function ng_bundle_no_cycle() returns trigger
language plpgsql as $$
begin
  perform pg_advisory_xact_lock(7_265_350);
  if exists (
    with recursive walk(id) as (
      select new.component_id
      union
      select bl.component_id from bundle_lines bl join walk w on bl.bundle_id = w.id
    )
    select 1 from walk where id = new.bundle_id
  ) then
    raise exception 'Bundel membentuk siklus (% -> %)', new.bundle_id, new.component_id
      using errcode = '23514';
  end if;
  return new;
end $$;
create trigger bundle_lines_no_cycle before insert or update on bundle_lines for each row execute function ng_bundle_no_cycle();

-- ---------- eksperimen ----------
create table experiments (
  id            uuid primary key default gen_random_uuid(),
  store_id      uuid not null references stores (id),
  code          text not null check (code ~ '^EXP-[0-9]{3,}$'),
  product_id    uuid not null,
  owner_id      uuid references users (id),
  title         text not null check (length(title) between 3 and 120),
  hypothesis    text not null check (length(hypothesis) between 10 and 600),
  variable      text not null check (length(variable) between 3 and 200),
  kind          text not null default 'creative' check (kind in ('creative', 'offer', 'audience', 'landing', 'price')),
  -- draft -> running <-> paused -> concluded; draft/running/paused -> cancelled
  status        text not null default 'draft' check (status in ('draft', 'running', 'paused', 'concluded', 'cancelled')),
  starts_on     date,                                  -- tanggal bisnis WIB
  ends_on       date,
  -- Dana tes terikat (reservasi) selama running/paused. Satu angka per eksperimen, jadi tidak ada reservasi ganda.
  spend_cap     bigint not null check (spend_cap >= 0),
  loss_limit    bigint not null check (loss_limit >= 0),
  target_cpa    bigint check (target_cpa is null or target_cpa > 0),
  capacity      int check (capacity is null or capacity > 0),     -- kuota order/peserta yang sanggup dilayani
  min_evidence  jsonb not null default '{}'::jsonb,              -- {min_orders, min_days}
  verdict       text check (verdict in ('pass', 'iterate', 'stop', 'insufficient')),
  verdict_reason text,
  verdict_by    uuid references users (id),
  verdict_at    timestamptz,
  review_on     date,                                  -- tinjauan berikutnya
  review_note   text,
  revision      int not null default 1 check (revision >= 1),
  created_by    uuid references users (id),
  idem_key      text,
  idem_hash     text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (store_id, code),
  unique (store_id, id),
  foreign key (store_id, product_id) references product_map (store_id, product_id),
  check (loss_limit <= spend_cap),
  check (ends_on is null or starts_on is null or ends_on >= starts_on),
  check (status in ('draft', 'cancelled') or starts_on is not null),
  check ((status = 'concluded') = (verdict is not null)),
  check (verdict is null or (verdict_reason is not null and length(verdict_reason) >= 3)),
  check ((idem_key is null) = (idem_hash is null))
);
create unique index experiments_idem on experiments (store_id, created_by, idem_key) where idem_key is not null;
create index experiments_product on experiments (store_id, product_id);
create index experiments_open on experiments (store_id) where status in ('running', 'paused');
create trigger experiments_updated before update on experiments for each row execute function ng_set_updated_at();

create table experiment_materials (
  id            uuid primary key default gen_random_uuid(),
  store_id      uuid not null,
  experiment_id uuid not null,
  arm           text not null default 'variant' check (arm in ('control', 'variant')),
  label         text not null check (length(label) between 1 and 120),
  -- ID iklan pada API (AD-001). Tabel ads baru ada di tahap Meta, jadi tidak ada FK.
  ad_ref        text check (ad_ref is null or length(ad_ref) between 1 and 64),
  note          text,
  created_at    timestamptz not null default now(),
  unique (experiment_id, label),
  foreign key (store_id, experiment_id) references experiments (store_id, id) on delete cascade
);
create index experiment_materials_ad on experiment_materials (store_id, ad_ref) where ad_ref is not null;

-- Satu iklan hanya boleh menjadi materi satu eksperimen terbuka (running/paused) dalam satu toko.
-- Belanja iklan itu tetap satu fakta di tingkat bisnis dan produk; eksperimen hanya melihat bagiannya.
create function ng_experiment_ad_exclusive() returns trigger
language plpgsql as $$
declare
  me_status text;
begin
  if new.ad_ref is null then return new; end if;
  select status into me_status from experiments where id = new.experiment_id;
  if me_status in ('running', 'paused') and exists (
    select 1 from experiment_materials m join experiments e on e.id = m.experiment_id
     where m.store_id = new.store_id and m.ad_ref = new.ad_ref and m.experiment_id <> new.experiment_id
       and e.status in ('running', 'paused')
  ) then
    raise exception 'Iklan % sudah menjadi materi eksperimen terbuka lain', new.ad_ref using errcode = '23P01';
  end if;
  return new;
end $$;
create trigger experiment_materials_exclusive before insert or update on experiment_materials for each row execute function ng_experiment_ad_exclusive();

create function ng_experiment_open_exclusive() returns trigger
language plpgsql as $$
begin
  if new.status in ('running', 'paused') and old.status not in ('running', 'paused') and exists (
    select 1 from experiment_materials mine
      join experiment_materials o on o.store_id = mine.store_id and o.ad_ref = mine.ad_ref and o.experiment_id <> mine.experiment_id
      join experiments e on e.id = o.experiment_id and e.status in ('running', 'paused')
     where mine.experiment_id = new.id and mine.ad_ref is not null
  ) then
    raise exception 'Materi eksperimen % memakai iklan yang sudah dipakai eksperimen terbuka lain', new.code using errcode = '23P01';
  end if;
  return new;
end $$;
create trigger experiments_open_exclusive before update of status on experiments for each row execute function ng_experiment_open_exclusive();

-- Keputusan dan tinjauan: riwayat append-only (revisi eksperimen hanya menyimpan yang terakhir).
create table experiment_decisions (
  id            uuid primary key default gen_random_uuid(),
  store_id      uuid not null,
  experiment_id uuid not null,
  verdict       text not null check (verdict in ('pass', 'iterate', 'stop', 'insufficient')),
  reason        text not null check (length(reason) between 3 and 500),
  evidence      jsonb not null default '{}'::jsonb,
  review_on     date,
  decided_by    uuid references users (id),
  decided_at    timestamptz not null default now(),
  foreign key (store_id, experiment_id) references experiments (store_id, id)
);
create index experiment_decisions_exp on experiment_decisions (experiment_id, decided_at);
create trigger experiment_decisions_append_only before update or delete on experiment_decisions for each row execute function ng_forbid_mutation();
