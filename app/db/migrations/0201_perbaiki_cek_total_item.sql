-- 0201 · Perbaikan ng_check_order_items_total (migrasi 0006).
-- Ekspresi CASE lama membaca new.order_id walau trigger berjalan di tabel orders. PL/pgSQL
-- merencanakan seluruh ekspresi, sehingga UPDATE goods_net pada orders gagal dengan
-- 'record "new" has no field "order_id"'. Cabang dipisah dengan IF.
create or replace function ng_check_order_items_total() returns trigger
language plpgsql as $$
declare
  oid uuid;
  total bigint;
  cnt int;
  goods bigint;
begin
  if tg_table_name = 'orders' then
    oid := coalesce(new.id, old.id);
  elsif tg_op = 'DELETE' then
    oid := old.order_id;
  else
    oid := new.order_id;
  end if;
  select goods_net into goods from orders where id = oid;
  if not found then return null; end if;
  select coalesce(sum(line_net), 0), count(*) into total, cnt from order_items where order_id = oid;
  if cnt > 0 and total <> goods then
    raise exception 'order %: jumlah line_net (%) tidak sama dengan goods_net (%)', oid, total, goods
      using errcode = '23514';
  end if;
  return null;
end $$;
