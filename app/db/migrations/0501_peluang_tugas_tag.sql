-- 0501 · Penawaran, peluang (deals), riwayat tahap, tugas dan tag kontak. ERD 2, 7, 9.
--
-- Satu kontak boleh punya banyak peluang. Order asal (origin_order_id) dipisahkan dari order hasil penawaran
-- (result_order_id). Tahap menang hanya sah bila order hasil sudah lunas (bukti transaksi, PRD 09).

-- Keanggotaan bundel dimiliki P3 (ERD 3). Dibuat bila belum ada supaya kepemilikan lewat bundel dapat diuji.
create table if not exists bundle_lines (
  id           uuid primary key default gen_random_uuid(),
  bundle_id    uuid not null references products (id),
  component_id uuid not null references products (id),
  quantity     int not null default 1 check (quantity > 0),
  unique (bundle_id, component_id),
  check (bundle_id <> component_id)
);

create table offers (
  id          uuid primary key default gen_random_uuid(),
  source_id   uuid not null references products (id),
  target_id   uuid not null references products (id),
  kind        text not null check (kind in ('upsell', 'cross_sell')),
  priority    int not null default 100,
  delay_hours int not null default 0 check (delay_hours >= 0),
  valid_hours int check (valid_hours is null or valid_hours > 0),
  terms       jsonb not null default '{}'::jsonb,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (source_id, target_id, kind),
  check (source_id <> target_id)
);
create trigger offers_updated before update on offers for each row execute function ng_set_updated_at();

create table deals (
  id              uuid primary key default gen_random_uuid(),
  store_id        uuid not null references stores (id),
  contact_id      uuid not null,
  owner_id        uuid references users (id),
  pipeline_id     uuid,
  kind            text not null default 'acquisition' check (kind in ('acquisition', 'upsell', 'cross_sell')),
  intent_id       uuid,
  origin_order_id uuid,
  offer_id        uuid references offers (id),
  result_order_id uuid,
  stage           text not null default 'prospek'
                  check (stage in ('prospek', 'checkout_aktif', 'checkout_terhenti', 'menunggu_bayar', 'menang', 'hilang',
                                   'kandidat', 'siap_ditawari', 'ditawari', 'berminat')),
  potential       bigint not null default 0 check (potential >= 0),
  opened_at       timestamptz not null default now(),
  closed_at       timestamptz,
  loss_reason     text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (store_id, id),
  foreign key (store_id, contact_id) references contacts (store_id, id),
  foreign key (store_id, intent_id) references intents (store_id, id),
  foreign key (store_id, origin_order_id) references orders (store_id, id),
  foreign key (store_id, result_order_id) references orders (store_id, id),
  foreign key (store_id, pipeline_id) references pipelines (store_id, id),
  -- Alur lanjutan wajib punya penawaran dan order asal; kartu akuisisi tidak punya order asal (ERD 9).
  check ((kind = 'acquisition') = (offer_id is null)),
  check ((kind = 'acquisition') = (origin_order_id is null)),
  -- Cegah order asal sama dengan order hasil.
  check (origin_order_id is null or result_order_id is null or origin_order_id <> result_order_id),
  check ((stage in ('menang', 'hilang')) = (closed_at is not null)),
  check (stage <> 'hilang' or loss_reason is not null)
);
-- Satu intent paling banyak satu peluang; satu order hasil paling banyak satu peluang.
create unique index deals_intent_key on deals (intent_id) where intent_id is not null;
create unique index deals_result_order_key on deals (result_order_id) where result_order_id is not null;
-- Satu order asal boleh memicu banyak peluang lanjutan, tetapi sekali per penawaran.
create unique index deals_origin_offer_key on deals (origin_order_id, offer_id) where origin_order_id is not null and offer_id is not null;
create index deals_owner_stage on deals (owner_id, stage);
create index deals_contact on deals (store_id, contact_id);
create index deals_pipeline on deals (pipeline_id, stage) where pipeline_id is not null;
create trigger deals_updated before update on deals for each row execute function ng_set_updated_at();

-- Tahap menang butuh bukti pembayaran (paid_at pada order hasil). Status lunas tidak dapat diubah manual.
create function ng_deals_win_needs_payment() returns trigger
language plpgsql as $$
begin
  if new.stage = 'menang' then
    if new.result_order_id is null
       or not exists (select 1 from orders o where o.id = new.result_order_id and o.paid_at is not null) then
      raise exception 'Peluang % tidak dapat menang tanpa bukti pembayaran pada order hasil', new.id using errcode = '23514';
    end if;
  end if;
  return new;
end $$;
create trigger deals_win_needs_payment before insert or update on deals for each row execute function ng_deals_win_needs_payment();

create table stage_history (
  id              uuid primary key default gen_random_uuid(),
  store_id        uuid not null,
  deal_id         uuid not null,
  actor_id        uuid references users (id),
  event_id        uuid,
  flow_history_id uuid,
  source          text not null default 'manual' check (source in ('manual', 'flow', 'event', 'system')),
  previous_stage  text,
  next_stage      text not null,
  changed_at      timestamptz not null default now(),
  reason          text,
  foreign key (store_id, deal_id) references deals (store_id, id)
);
create index stage_history_deal on stage_history (deal_id, changed_at);
create trigger stage_history_append_only before update or delete on stage_history for each row execute function ng_forbid_mutation();

create table tasks (
  id          uuid primary key default gen_random_uuid(),
  store_id    uuid not null,
  deal_id     uuid,
  contact_id  uuid,
  assignee_id uuid references users (id),
  created_by  uuid references users (id),
  kind        text not null default 'follow_up' check (kind in ('follow_up', 'payment_check', 'consent_check', 'optout_note', 'conflict', 'other')),
  title       text not null check (length(btrim(title)) between 1 and 160),
  note        text check (note is null or length(note) <= 1000),
  due_at      timestamptz,
  status      text not null default 'open' check (status in ('open', 'done', 'cancelled')),
  -- Kunci deduplikasi tugas otomatis (token + blok), mis. 'flow:<token>:<step_key>'.
  dedupe_key  text,
  completed_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  foreign key (store_id, deal_id) references deals (store_id, id),
  foreign key (store_id, contact_id) references contacts (store_id, id),
  check ((status = 'done') = (completed_at is not null)),
  check (deal_id is not null or contact_id is not null)
);
create unique index tasks_dedupe on tasks (store_id, dedupe_key) where dedupe_key is not null;
create index tasks_assignee on tasks (assignee_id, status, due_at);
create index tasks_contact on tasks (store_id, contact_id);
create trigger tasks_updated before update on tasks for each row execute function ng_set_updated_at();

create table contact_tags (
  id          uuid primary key default gen_random_uuid(),
  store_id    uuid not null,
  contact_id  uuid not null,
  name        text not null check (name ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  assigned_by uuid references users (id),
  assigned_at timestamptz not null default now(),
  unique (contact_id, name),
  foreign key (store_id, contact_id) references contacts (store_id, id)
);
create index contact_tags_name on contact_tags (store_id, name);
