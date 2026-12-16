-- 0006 · Order, item, pembayaran dan refund (ERD 3, 9). Semua anak memuat store_id
-- dan memakai FK komposit (store_id, ...) sehingga lintas toko ditolak oleh basis data.

create table orders (
  id             uuid primary key default gen_random_uuid(),
  store_id       uuid not null references stores (id),
  contact_id     uuid,
  intent_id      uuid,
  external_id    text not null check (external_id <> ''),
  ordered_at     timestamptz not null,            -- ERD: created_at (waktu order dibuat di sumber)
  order_status   text not null default 'pending'
                 check (order_status in ('draft', 'pending', 'confirmed', 'shipped', 'completed', 'cancelled', 'deleted', 'unknown')),
  payment_status text not null default 'unpaid'
                 check (payment_status in ('unpaid', 'pending', 'paid', 'settled', 'failed', 'expired', 'partial_refund', 'refunded', 'unknown')),
  paid_at        timestamptz,                     -- pembayaran pertama; sekali tulis (trigger di bawah)
  settled_at     timestamptz,
  goods_net      bigint not null check (goods_net >= 0),
  invoice_total  bigint not null check (invoice_total >= 0),
  due_at         timestamptz,
  pay_ref        text,
  -- waktu kejadian paling baru yang sudah diterapkan; event lebih lama tidak menimpa status
  last_event_at  timestamptz,
  ordered_on     date generated always as ((ordered_at at time zone 'Asia/Jakarta')::date) stored,
  paid_on        date generated always as ((paid_at at time zone 'Asia/Jakarta')::date) stored,
  -- status bayar diketahui tetapi waktu bayar belum: antrean rekonsiliasi
  paid_at_missing boolean generated always as (payment_status in ('paid', 'settled', 'partial_refund', 'refunded') and paid_at is null) stored,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (store_id, external_id),
  unique (store_id, id),
  foreign key (store_id, contact_id) references contacts (store_id, id),
  foreign key (store_id, intent_id) references intents (store_id, id)
);
create unique index orders_intent_key on orders (intent_id) where intent_id is not null;
create index orders_paid_at on orders (store_id, paid_at) where paid_at is not null;
create index orders_paid_on on orders (store_id, paid_on) where paid_on is not null;
create index orders_ordered_on on orders (store_id, ordered_on);
create index orders_status on orders (store_id, payment_status);
create index orders_contact on orders (contact_id) where contact_id is not null;
create index orders_reconcile on orders (store_id) where paid_at_missing;
create trigger orders_updated before update on orders for each row execute function ng_set_updated_at();

-- paid_at penuh pertama hanya boleh ditulis satu kali. Retry atau event terbalik tidak boleh mengubahnya.
-- Pekerja memakai: set paid_at = coalesce(paid_at, $1).
create function ng_orders_paid_at_once() returns trigger
language plpgsql as $$
begin
  if old.paid_at is not null and new.paid_at is distinct from old.paid_at then
    raise exception 'orders.paid_at sudah terisi (%) dan tidak boleh diubah', old.external_id
      using errcode = '23514';
  end if;
  return new;
end $$;
create trigger orders_paid_at_once before update on orders for each row execute function ng_orders_paid_at_once();

create table order_items (
  id                 uuid primary key default gen_random_uuid(),
  store_id           uuid not null,
  order_id           uuid not null,
  product_id         uuid,                         -- kosong = SKU belum terpetakan
  cost_id            uuid,                         -- FK ke cost_versions ditambahkan di P3
  external_line      text not null check (external_line <> ''),
  qty                int not null check (qty > 0),
  line_net           bigint not null check (line_net >= 0),
  unit_cost_snapshot bigint check (unit_cost_snapshot >= 0),
  access_at          timestamptz,
  created_at         timestamptz not null default now(),
  unique (order_id, external_line),
  unique (id, order_id),
  unique (store_id, id),
  foreign key (store_id, order_id) references orders (store_id, id) on delete cascade,
  foreign key (store_id, product_id) references product_map (store_id, product_id)
);
create index order_items_product on order_items (store_id, product_id);

create table payments (
  id                  uuid primary key default gen_random_uuid(),
  store_id            uuid not null,
  order_id            uuid not null,
  external_payment_id text not null check (external_payment_id <> ''),
  amount              bigint not null check (amount >= 0),
  status              text not null check (status in ('pending', 'paid', 'settled', 'failed', 'expired', 'refunded')),
  method              text,
  paid_at             timestamptz,
  settled_at          timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (order_id, external_payment_id),
  unique (id, order_id),
  foreign key (store_id, order_id) references orders (store_id, id) on delete cascade
);
create trigger payments_updated before update on payments for each row execute function ng_set_updated_at();

create table refunds (
  id           uuid primary key default gen_random_uuid(),
  store_id     uuid not null,
  order_id     uuid not null,
  payment_id   uuid,
  external_ref text not null check (external_ref <> ''),
  amount       bigint not null check (amount > 0),
  refunded_at  timestamptz,                         -- waktu konfirmasi refund
  status       text not null default 'pending' check (status in ('pending', 'confirmed', 'rejected')),
  evidence_ref text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (order_id, external_ref),
  unique (id, order_id),
  foreign key (store_id, order_id) references orders (store_id, id) on delete cascade,
  foreign key (payment_id, order_id) references payments (id, order_id),
  -- refund terkonfirmasi memerlukan bukti dan waktu konfirmasi
  check (status <> 'confirmed' or (evidence_ref is not null and refunded_at is not null))
);
create trigger refunds_updated before update on refunds for each row execute function ng_set_updated_at();

create table refund_lines (
  id            uuid primary key default gen_random_uuid(),
  store_id      uuid not null,
  order_id      uuid not null,
  refund_id     uuid not null,
  item_id       uuid not null,
  amount        bigint not null check (amount > 0),
  cost_reversed bigint not null default 0 check (cost_reversed >= 0),
  unique (refund_id, item_id),
  foreign key (store_id, order_id) references orders (store_id, id) on delete cascade,
  -- refund dan item harus milik order yang sama
  foreign key (refund_id, order_id) references refunds (id, order_id) on delete cascade,
  foreign key (item_id, order_id) references order_items (id, order_id)
);

-- Jumlah line_net harus sama dengan goods_net bila order sudah punya item.
-- Order tanpa item (payload pembayaran dapat datang tanpa item) diperbolehkan.
-- Diperiksa saat COMMIT agar item dan order boleh ditulis berurutan dalam satu transaksi.
create function ng_check_order_items_total() returns trigger
language plpgsql as $$
declare
  oid uuid;
  total bigint;
  cnt int;
  goods bigint;
begin
  oid := case when tg_table_name = 'orders' then coalesce(new.id, old.id) else coalesce(new.order_id, old.order_id) end;
  select goods_net into goods from orders where id = oid;
  if not found then return null; end if;               -- order dihapus bersama itemnya
  select coalesce(sum(line_net), 0), count(*) into total, cnt from order_items where order_id = oid;
  if cnt > 0 and total <> goods then
    raise exception 'order %: jumlah line_net (%) tidak sama dengan goods_net (%)', oid, total, goods
      using errcode = '23514';
  end if;
  return null;
end $$;
create constraint trigger order_items_total_items after insert or update or delete on order_items
  deferrable initially deferred for each row execute function ng_check_order_items_total();
create constraint trigger order_items_total_orders after update of goods_net on orders
  deferrable initially deferred for each row execute function ng_check_order_items_total();
