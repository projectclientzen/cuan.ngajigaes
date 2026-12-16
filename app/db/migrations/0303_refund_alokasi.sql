-- 0303 · P3 Keuangan: alokasi refund per item harus cocok dengan transaksi asal (ERD 9 "Harga dan biaya").
--  1. refund yang punya baris alokasi: jumlah baris = nilai refund (diperiksa saat COMMIT);
--  2. total refund per item (semua refund terkonfirmasi atau menunggu) tidak melebihi line_net item;
--  3. pembalikan HPP per baris tidak melebihi HPP item (qty × snapshot) bila snapshot ada.
-- Refund tanpa baris alokasi tetap sah (mis. refund diterima sebelum rinciannya): dilaporkan sebagai
-- refund tingkat order, HPP tidak dipulihkan sampai ada baris dan bukti pemulihan.

create function ng_check_refund_alloc() returns trigger
language plpgsql as $$
declare
  rid uuid;
  total bigint;
  cnt int;
  amt bigint;
  r record;
begin
  if tg_table_name = 'refunds' then
    rid := new.id;
  else
    rid := coalesce(new.refund_id, old.refund_id);
  end if;
  select amount into amt from refunds where id = rid;
  if not found then return null; end if;               -- refund dihapus bersama barisnya
  select coalesce(sum(amount), 0), count(*) into total, cnt from refund_lines where refund_id = rid;
  if cnt > 0 and total <> amt then
    raise exception 'refund %: jumlah baris alokasi (%) tidak sama dengan nilai refund (%)', rid, total, amt
      using errcode = '23514';
  end if;
  for r in
    select oi.id as item_id, oi.line_net,
           (select coalesce(sum(l.amount), 0) from refund_lines l join refunds f on f.id = l.refund_id
             where l.item_id = oi.id and f.status <> 'rejected') as refunded,
           (select coalesce(sum(l.cost_reversed), 0) from refund_lines l join refunds f on f.id = l.refund_id
             where l.item_id = oi.id and f.status <> 'rejected') as reversed,
           coalesce(oi.unit_cost_snapshot, 0) * oi.qty as item_cost,
           oi.unit_cost_snapshot is not null as has_cost
      from order_items oi
     where oi.id in (select item_id from refund_lines where refund_id = rid)
  loop
    if r.refunded > r.line_net then
      raise exception 'item %: total refund (%) melebihi nilai item (%)', r.item_id, r.refunded, r.line_net
        using errcode = '23514';
    end if;
    if r.has_cost and r.reversed > r.item_cost then
      raise exception 'item %: pembalikan HPP (%) melebihi HPP item (%)', r.item_id, r.reversed, r.item_cost
        using errcode = '23514';
    end if;
  end loop;
  return null;
end $$;
create constraint trigger refund_lines_alloc after insert or update or delete on refund_lines
  deferrable initially deferred for each row execute function ng_check_refund_alloc();
create constraint trigger refunds_alloc after update of amount on refunds
  deferrable initially deferred for each row execute function ng_check_refund_alloc();
