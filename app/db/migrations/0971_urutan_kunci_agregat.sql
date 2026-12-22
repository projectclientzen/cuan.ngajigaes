-- 0971 · Urutan kunci agg_days menaik (menutup deadlock antar penulis dari 0970).
--
-- 0970 menandai menurut urutan kejadian (paid lalu ordered, atau item lalu order), sehingga dua transaksi dengan
-- pasangan tanggal sama bisa saling menunggu. Kini setiap penandaan mengunci sekaligus, menaik: tanggal dari baris
-- lama/baru DAN tanggal order saat COMMIT, sehingga kejadian pertama sebuah order sudah mencakup seluruh tanggalnya.
-- Sisa yang tidak tercakup (transaksi banyak order, atau ordered_at pindah hari) diulang oleh withTxRetry.

create function ng_agg_mark_order(p_store uuid, p_order uuid, p_days date[]) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare d date;
begin
  for d in
    select x from unnest(p_days) as u(x)
    union select o.paid_on from orders o where o.id = p_order and o.store_id = p_store
    union select o.ordered_on from orders o where o.id = p_order and o.store_id = p_store
    order by 1
  loop
    perform ng_agg_mark(p_store, d); -- tanggal null dilewati
  end loop;
end $$;
revoke execute on function ng_agg_mark_order(uuid, uuid, date[]) from public;

create or replace function ng_agg_orders_mark() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare days date[] := '{}';
begin
  if tg_op = 'UPDATE'
     and (old.id, old.store_id, old.paid_at, old.ordered_at, old.goods_net, old.order_status)
         is not distinct from (new.id, new.store_id, new.paid_at, new.ordered_at, new.goods_net, new.order_status) then
    return null;
  end if;
  if tg_op <> 'INSERT' then
    days := array[(old.paid_at at time zone 'Asia/Jakarta')::date, (old.ordered_at at time zone 'Asia/Jakarta')::date];
    if tg_op = 'DELETE' or old.store_id <> new.store_id then
      perform ng_agg_mark_order(old.store_id, old.id, days);
      days := '{}';
    end if;
  end if;
  if tg_op <> 'DELETE' then
    days := days || array[(new.paid_at at time zone 'Asia/Jakarta')::date, (new.ordered_at at time zone 'Asia/Jakarta')::date];
    perform ng_agg_mark_order(new.store_id, new.id, days);
  end if;
  return null;
end $$;

create or replace function ng_agg_items_mark() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  -- Order yang sudah terhapus (cascade) ditandai oleh trigger orders.
  if tg_op <> 'INSERT' then
    perform ng_agg_mark_order(o.store_id, o.id, '{}') from orders o where o.id = old.order_id;
  end if;
  if tg_op <> 'DELETE' then
    perform ng_agg_mark_order(o.store_id, o.id, '{}') from orders o where o.id = new.order_id;
  end if;
  return null;
end $$;
