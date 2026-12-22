-- 1000 · After-sales dan Peta Produk (spesifikasi 2026-12-22). Jenis peluang after_sales dengan tahap baku,
-- tema/versi/anak tangga, antrean kandidat tawaran, balasan WA masuk (tanpa isi pesan).

alter table change_outbox drop constraint change_outbox_entity_kind_check;
alter table change_outbox add constraint change_outbox_entity_kind_check check (entity_kind in ('order', 'payment', 'refund', 'intent', 'contact', 'target', 'decision', 'source', 'ad', 'product', 'pipeline', 'product_map', 'resync'));

-- ---- Peluang: jenis dan tahap baru ----
alter table deals drop constraint deals_kind_check;
alter table deals add constraint deals_kind_check check (kind in ('acquisition', 'upsell', 'cross_sell', 'after_sales'));
alter table deals drop constraint deals_stage_check;
alter table deals add constraint deals_stage_check check (stage in (
  'prospek', 'checkout_aktif', 'checkout_terhenti', 'menunggu_bayar', 'menang', 'hilang', 'kandidat', 'siap_ditawari', 'ditawari', 'berminat',
  'akses_aktif', 'onboarding', 'follow_up', 'minta_testimoni', 'selesai'));
-- Kartu after-sales: punya order asal (akses), tanpa penawaran.
alter table deals drop constraint deals_check;
alter table deals add constraint deals_offer_kind check ((kind in ('acquisition', 'after_sales')) = (offer_id is null));
alter table deals drop constraint deals_check3;
alter table deals add constraint deals_closed_stage check ((stage in ('menang', 'hilang', 'selesai')) = (closed_at is not null));
-- Tahap after-sales hanya untuk kartu after-sales, dan sebaliknya (kandidat dan hilang dipakai keduanya).
alter table deals add constraint deals_stage_by_kind check (
  case when kind = 'after_sales' then stage in ('akses_aktif', 'onboarding', 'follow_up', 'minta_testimoni', 'kandidat', 'selesai', 'hilang')
       else stage not in ('akses_aktif', 'onboarding', 'follow_up', 'minta_testimoni', 'selesai') end);
create unique index deals_after_sales_key on deals (origin_order_id, pipeline_id) where kind = 'after_sales';

-- ---- Tag: webinar-hadir:<kode> ----
alter table contact_tags drop constraint contact_tags_name_check;
alter table contact_tags add constraint contact_tags_name_check check (name ~ '^[a-z0-9][a-z0-9_:-]{0,39}$');

-- ---- Tugas balasan dan sumber pesan peta ----
alter table tasks drop constraint tasks_kind_check;
alter table tasks add constraint tasks_kind_check check (kind in ('follow_up', 'payment_check', 'consent_check', 'optout_note', 'conflict', 'other', 'reply'));
alter table messages drop constraint messages_source_check;
alter table messages add constraint messages_source_check check (source in ('broadcast', 'flow', 'postpurchase', 'peta'));

-- ---- Peta Produk ----
create table product_themes (
  id          uuid primary key default gen_random_uuid(),
  store_id    uuid not null references stores (id),
  name        text not null check (length(btrim(name)) between 3 and 80),
  description text not null default '' check (length(description) <= 500),
  status      text not null default 'draft' check (status in ('draft', 'active', 'archived')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (store_id, id)
);
create trigger product_themes_updated before update on product_themes for each row execute function ng_set_updated_at();

create table theme_versions (
  id           uuid primary key default gen_random_uuid(),
  store_id     uuid not null,
  theme_id     uuid not null,
  version      int not null check (version > 0),
  status       text not null default 'draft' check (status in ('draft', 'active', 'superseded')),
  revision     int not null default 1 check (revision > 0),
  note         text check (note is null or length(note) <= 300),
  published_at timestamptz,
  approved_by  uuid references users (id),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (theme_id, version),
  unique (store_id, id),
  foreign key (store_id, theme_id) references product_themes (store_id, id),
  check ((status = 'draft') = (published_at is null))
);
create unique index theme_versions_one_draft on theme_versions (theme_id) where status = 'draft';
create unique index theme_versions_one_active on theme_versions (theme_id) where status = 'active';
create trigger theme_versions_updated before update on theme_versions for each row execute function ng_set_updated_at();

create table theme_rungs (
  id               uuid primary key default gen_random_uuid(),
  store_id         uuid not null,
  version_id       uuid not null,
  -- Tetap sama di semua versi, supaya "dibuat lebih dulu" (pemutus seri) tidak berubah saat versi baru.
  rung_key         uuid not null,
  source_id        uuid not null references products (id),
  target_id        uuid not null references products (id),
  kind             text not null check (kind in ('upsell', 'cross_sell')),
  delay_hours      int not null default 0 check (delay_hours >= 0),
  valid_hours      int not null check (valid_hours > 0),
  priority         int not null check (priority >= 1),
  template_key     text,
  template_version int check (template_version is null or template_version > 0),
  active           boolean not null default true,
  first_created_at timestamptz not null default now(),
  unique (version_id, rung_key),
  foreign key (store_id, version_id) references theme_versions (store_id, id),
  check (source_id <> target_id),
  check ((template_key is null) = (template_version is null))
);

-- Versi yang sudah terbit berkunci: anak tangganya tidak dapat diubah atau dihapus.
create function ng_theme_rungs_locked() returns trigger
language plpgsql as $$
begin
  if exists (select 1 from theme_versions v where v.id = coalesce(new.version_id, old.version_id) and v.status <> 'draft') then
    raise exception 'Versi peta produk yang sudah terbit tidak dapat diubah' using errcode = '55000';
  end if;
  return coalesce(new, old);
end $$;
create trigger theme_rungs_locked before insert or update or delete on theme_rungs for each row execute function ng_theme_rungs_locked();

-- Antrean kandidat tawaran per kartu after-sales. rung_id mengunci versi saat diantrekan.
create table offer_queue (
  id            uuid primary key default gen_random_uuid(),
  store_id      uuid not null,
  contact_id    uuid not null,
  card_deal_id  uuid not null,
  rung_id       uuid not null references theme_rungs (id),
  state         text not null default 'queued' check (state in ('queued', 'offered', 'skipped', 'cancelled')),
  reason        text,
  due_at        timestamptz not null,
  offer_deal_id uuid,
  expires_at    timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (card_deal_id, rung_id),
  foreign key (store_id, contact_id) references contacts (store_id, id),
  foreign key (store_id, card_deal_id) references deals (store_id, id),
  foreign key (store_id, offer_deal_id) references deals (store_id, id),
  check ((state = 'offered') = (offer_deal_id is not null and expires_at is not null))
);
create index offer_queue_open on offer_queue (store_id, contact_id) where state = 'queued';
create index offer_queue_deal on offer_queue (offer_deal_id) where offer_deal_id is not null;
create trigger offer_queue_updated before update on offer_queue for each row execute function ng_set_updated_at();

-- Balasan WA masuk (sekarang dari adaptor simulasi). Isi pesan TIDAK disimpan.
create table contact_replies (
  id          uuid primary key default gen_random_uuid(),
  store_id    uuid not null,
  contact_id  uuid not null,
  external_id text not null check (length(external_id) between 1 and 120),
  received_at timestamptz not null,
  unique (store_id, external_id),
  foreign key (store_id, contact_id) references contacts (store_id, id)
);
create index contact_replies_time on contact_replies (store_id, received_at);
