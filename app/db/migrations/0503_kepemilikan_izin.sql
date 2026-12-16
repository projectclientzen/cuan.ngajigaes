-- 0503 · Fungsi baca untuk CRM: izin berlaku per tujuan dan kepemilikan produk (termasuk lewat bundel).

-- Izin berlaku = baris terbaru per (identitas, tujuan); pencabutan menang bila waktunya sama (ERD 9).
-- Satu identitas yang dicabut cukup untuk memblokir kontak (STOP pada salah satu nomor menghentikan antrean).
-- Hasil: 'revoked' | 'granted' | 'none'.
create function ng_contact_consent(p_contact uuid, p_purpose text) returns text
language sql stable as $$
  with latest as (
    select distinct on (i.id) l.status
      from identities i
      join consent_log l on l.identity_id = i.id and l.purpose = p_purpose
     where i.contact_id = p_contact
     order by i.id, l.recorded_at desc, (l.status = 'revoked') desc, l.id
  )
  select case
           when exists (select 1 from latest where status = 'revoked') then 'revoked'
           when exists (select 1 from latest where status = 'granted') then 'granted'
           else 'none'
         end
$$;

-- Produk yang dimiliki kontak: baris barang order lunas (belum refund penuh), diperluas lewat bundel sampai
-- komponen. UNION (bukan UNION ALL) membuat rekursi berhenti walau data bundel keliru memuat siklus.
-- Kepemilikan langsung diutamakan; via_bundle_id terisi bila produk hanya dimiliki lewat bundel.
create function ng_contact_products(p_store uuid, p_contact uuid)
returns table (product_id uuid, via_bundle_id uuid, order_id uuid)
language sql stable as $$
  with recursive owned (product_id, via_bundle_id, order_id) as (
    select oi.product_id, null::uuid, o.id
      from orders o
      join order_items oi on oi.order_id = o.id and oi.store_id = o.store_id
     where o.store_id = p_store and o.contact_id = p_contact
       and o.paid_at is not null
       and o.payment_status in ('paid', 'settled', 'partial_refund')
       and oi.product_id is not null
    union
    select bl.component_id, coalesce(ow.via_bundle_id, bl.bundle_id), ow.order_id
      from owned ow
      join bundle_lines bl on bl.bundle_id = ow.product_id
  )
  select distinct on (ow.product_id) ow.product_id, ow.via_bundle_id, ow.order_id
    from owned ow
   order by ow.product_id, (ow.via_bundle_id is null) desc, ow.order_id
$$;

create function ng_contact_owns(p_store uuid, p_contact uuid, p_product uuid) returns boolean
language sql stable as $$
  select exists (select 1 from ng_contact_products(p_store, p_contact) p where p.product_id = p_product)
$$;

-- Token peserta dan peluangnya harus milik kontak yang sama.
create function ng_tokens_same_contact() returns trigger
language plpgsql as $$
begin
  if not exists (select 1 from deals d where d.id = new.deal_id and d.store_id = new.store_id and d.contact_id = new.contact_id) then
    raise exception 'Token % tidak sesuai kontak peluangnya', new.id using errcode = '23514';
  end if;
  return new;
end $$;
create trigger flow_tokens_same_contact before insert on flow_tokens for each row execute function ng_tokens_same_contact();
