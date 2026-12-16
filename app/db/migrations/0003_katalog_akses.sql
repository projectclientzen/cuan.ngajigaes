-- 0003 · Katalog produk, hak akses dan tampilan tersimpan (ERD 1 dan 3).

-- Produk bersifat global per bisnis; keterkaitan ke toko lewat product_map.
create table products (
  id           uuid primary key default gen_random_uuid(),
  sku          text not null unique,
  name         text not null,
  price        bigint not null check (price >= 0),
  readiness    text not null default 'draft' check (readiness in ('draft', 'ready')),
  sales_status text not null default 'inactive' check (sales_status in ('inactive', 'testing', 'active', 'retired')),
  checklist    jsonb not null default '{}'::jsonb,
  attributes   jsonb not null default '{}'::jsonb,   -- short, kind, color (tampilan P1)
  owner_id     uuid references users (id),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create trigger products_updated before update on products for each row execute function ng_set_updated_at();

create table product_map (
  id                  uuid primary key default gen_random_uuid(),
  product_id          uuid not null references products (id),
  store_id            uuid not null references stores (id),
  external_variant_id text not null check (external_variant_id <> ''),
  created_at          timestamptz not null default now(),
  unique (store_id, external_variant_id),
  unique (store_id, product_id)          -- satu varian toko per produk internal; target FK toko-sama
);

create table access_grants (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references users (id) on delete cascade,
  store_id   uuid not null references stores (id) on delete cascade,
  product_id uuid,
  -- store    = seluruh toko
  -- product  = hanya produk tertentu (product_id wajib)
  -- assigned = hanya kontak/tugas yang ditugaskan kepada pengguna (PIC)
  scope      text not null default 'store' check (scope in ('store', 'product', 'assigned')),
  granted_by uuid references users (id),
  created_at timestamptz not null default now(),
  check ((scope = 'product') = (product_id is not null)),
  -- produk harus terpetakan di toko yang sama dengan grant
  foreign key (store_id, product_id) references product_map (store_id, product_id)
);
create unique index access_grants_unique
  on access_grants (user_id, store_id, scope, coalesce(product_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index access_grants_store on access_grants (store_id);

create table saved_views (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references users (id) on delete cascade,
  store_id     uuid not null references stores (id) on delete cascade,
  dataset      text not null check (dataset in ('orders', 'contacts', 'messages', 'expenses', 'ads', 'tasks')),
  name         text not null check (length(name) between 1 and 80),
  filter_spec  jsonb not null default '{}'::jsonb,
  columns_spec jsonb not null default '[]'::jsonb,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (user_id, store_id, dataset, name)
);
create trigger saved_views_updated before update on saved_views for each row execute function ng_set_updated_at();
