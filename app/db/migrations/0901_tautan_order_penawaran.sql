-- 0901 · Tautan order hasil penawaran (upsell/cross-sell) ke order tujuan yang terverifikasi (U07, PRD 10).
--
-- Satu transaksi, satu hasil utama. Order tujuan = order lunas kontak yang sama berisi produk tujuan penawaran, dibayar dalam masa
-- berlaku penawaran sejak bukti "ditawari". Tepat satu kandidat -> tertaut (link_state 'linked'). Dua kandidat atau lebih, atau satu
-- kandidat yang sudah dipakai peluang lain -> 'ambiguous': dicatat sebagai kandidat, tanpa atribusi, menunggu tinjauan.
-- actual_value hanya nilai baris produk tujuan pada order hasil (uang yang benar-benar dibayar), bukan total order.

alter table deals
  add column link_state    text check (link_state in ('linked', 'ambiguous')),
  add column link_reason   text check (link_reason is null or link_reason in ('MULTIPLE_CANDIDATES', 'ORDER_TAKEN')),
  add column linked_at     timestamptz,
  add column actual_value  bigint check (actual_value is null or actual_value >= 0),
  -- hanya alur lanjutan yang punya tautan; akuisisi memakai result_order_id dari checkout
  add constraint deals_link_follow_up check (link_state is null or kind <> 'acquisition'),
  add constraint deals_link_linked check (coalesce(link_state = 'linked', false) = (result_order_id is not null and linked_at is not null and kind <> 'acquisition' and link_state is not null)),
  add constraint deals_link_ambiguous check (coalesce(link_state = 'ambiguous', false) = (link_reason is not null)),
  add constraint deals_actual_value check (actual_value is null or coalesce(link_state = 'linked', false));

create table deal_link_candidates (
  store_id  uuid not null,
  deal_id   uuid not null,
  order_id  uuid not null,
  found_at  timestamptz not null default now(),
  primary key (deal_id, order_id),
  foreign key (store_id, deal_id) references deals (store_id, id),
  foreign key (store_id, order_id) references orders (store_id, id)
);
create index deal_link_candidates_order on deal_link_candidates (order_id);

-- Antrean evaluasi: penawaran yang sudah ditawari dan belum punya order hasil.
create index deals_offer_open on deals (store_id, contact_id) where kind <> 'acquisition' and result_order_id is null and stage in ('ditawari', 'berminat');
create trigger deal_link_candidates_append_only before update or delete on deal_link_candidates for each row execute function ng_forbid_mutation();
