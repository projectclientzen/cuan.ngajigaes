-- 0970 · Agregat harian per toko per tanggal WIB (performa ringkasan). Turunan murni dari orders, order_items dan
-- cost_versions; boleh dikosongkan kapan saja (akan dibangun ulang dari tabel mentah saat dibaca).
--
-- Kontrak kesegaran:
--   * Setiap perubahan orders/order_items menandai tanggal terkait kotor (dirty_gen + 1) DALAM TRANSAKSI yang sama,
--     lewat trigger tertunda (jalan saat COMMIT). Perubahan HPP (cost_versions) menaikkan agg_cost_gen.
--   * Satu tanggal segar bila built_gen = dirty_gen dan built_cost_gen = agg_cost_gen.gen. Selain itu pembaca
--     membangun ulang tanggal itu, atau memakai tabel mentah bila tidak bisa (lihat src/server/finance/aggregate.ts).
--   * Refund dan biaya TIDAK diagregasi: tabelnya kecil dan tetap dibaca langsung.

create table agg_cost_gen (
  id  boolean primary key default true check (id),
  gen bigint not null default 0
);
insert into agg_cost_gen (id) values (true);

create table agg_days (
  store_id       uuid not null references stores (id) on delete cascade,
  day            date not null,                       -- tanggal bisnis WIB (paid_on untuk penjualan, ordered_on untuk order dibuat)
  dirty_gen      bigint not null default 0,
  built_gen      bigint not null default -1,
  built_cost_gen bigint not null default -1,
  mark_xid       xid8,                                 -- transaksi terakhir yang menandai: satu penandaan per transaksi per tanggal
  created_orders  int not null default 0,
  created_value   bigint not null default 0,
  created_pending int not null default 0,
  primary key (store_id, day)
);

-- Order lunas per tanggal bayar dan produk item pertama (NULL = belum terpetakan atau tanpa item).
create table agg_sales_daily (
  store_id      uuid not null,
  day           date not null,
  product_id    uuid,
  orders        int not null,
  revenue       bigint not null,
  hpp           bigint not null,                       -- hanya baris yang HPP-nya diketahui
  missing       int not null,                          -- item tanpa HPP + order tanpa item (laporan keuangan)
  missing_items int not null,                          -- item tanpa HPP saja (HPP per produk)
  foreign key (store_id, day) references agg_days (store_id, day) on delete cascade
);
create index agg_sales_daily_day on agg_sales_daily (store_id, day);

-- Item lunas tanpa HPP per produk item (NULL = SKU belum terpetakan); no_item = order lunas tanpa baris item.
create table agg_missing_daily (
  store_id   uuid not null,
  day        date not null,
  product_id uuid,
  no_item    boolean not null,
  items      int not null,
  foreign key (store_id, day) references agg_days (store_id, day) on delete cascade
);
create index agg_missing_daily_day on agg_missing_daily (store_id, day);

-- Penanda kotor. SECURITY DEFINER supaya peran penulis mana pun (aplikasi, worker, pembersih retensi) menandai tanpa izin tabel.
-- `where mark_xid is distinct from` membuat impor massal tidak menulis ulang baris yang sama ribuan kali.
create function ng_agg_mark(p_store uuid, p_day date) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into agg_days (store_id, day, dirty_gen, mark_xid)
  select p_store, p_day, 1, pg_current_xact_id() where p_day is not null
  on conflict (store_id, day) do update set dirty_gen = agg_days.dirty_gen + 1, mark_xid = excluded.mark_xid
   where agg_days.mark_xid is distinct from excluded.mark_xid
$$;
-- Hanya dipanggil trigger di bawah (berjalan sebagai pemilik skema).
revoke execute on function ng_agg_mark(uuid, date) from public;

create function ng_agg_orders_mark() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE'
     and (old.id, old.store_id, old.paid_at, old.ordered_at, old.goods_net, old.order_status)
         is not distinct from (new.id, new.store_id, new.paid_at, new.ordered_at, new.goods_net, new.order_status) then
    return null;
  end if;
  -- Kolom turunan paid_on/ordered_on dihitung ulang di sini agar rumus WIB sama dengan definisi kolom di 0006.
  if tg_op <> 'INSERT' then
    perform ng_agg_mark(old.store_id, (old.paid_at at time zone 'Asia/Jakarta')::date);
    perform ng_agg_mark(old.store_id, (old.ordered_at at time zone 'Asia/Jakarta')::date);
  end if;
  if tg_op <> 'DELETE' then
    perform ng_agg_mark(new.store_id, (new.paid_at at time zone 'Asia/Jakarta')::date);
    perform ng_agg_mark(new.store_id, (new.ordered_at at time zone 'Asia/Jakarta')::date);
  end if;
  return null;
end $$;
create constraint trigger orders_agg_mark after insert or update or delete on orders
  deferrable initially deferred for each row execute function ng_agg_orders_mark();

create function ng_agg_items_mark() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  -- Order yang sudah terhapus (cascade) ditandai oleh trigger orders.
  if tg_op <> 'INSERT' then
    perform ng_agg_mark(o.store_id, o.paid_on) from orders o where o.id = old.order_id;
  end if;
  if tg_op <> 'DELETE' then
    perform ng_agg_mark(o.store_id, o.paid_on) from orders o where o.id = new.order_id;
  end if;
  return null;
end $$;
create constraint trigger order_items_agg_mark after insert or update or delete on order_items
  deferrable initially deferred for each row execute function ng_agg_items_mark();

create function ng_agg_cost_bump() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update agg_cost_gen set gen = gen + 1;
  return null;
end $$;
create trigger cost_versions_agg after insert or update or delete or truncate on cost_versions
  for each statement execute function ng_agg_cost_bump();

-- TRUNCATE tidak menjalankan trigger baris: buang seluruh agregat.
create function ng_agg_reset() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from agg_days;
  return null;
end $$;
create trigger orders_agg_truncate after truncate on orders for each statement execute function ng_agg_reset();
create trigger order_items_agg_truncate after truncate on order_items for each statement execute function ng_agg_reset();

-- Data yang sudah ada saat migrasi dibiarkan belum terbangun (tidak ada baris agg_days = dibangun saat pertama dibaca).

-- Indeks penutup untuk "produk item pertama" (subkueri berkorelasi di HPP/ekonomi per produk): index-only scan.
create index order_items_first on order_items (order_id, external_line) include (product_id);
