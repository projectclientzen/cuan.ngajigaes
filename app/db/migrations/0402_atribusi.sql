-- 0402 · Atribusi iklan -> order: touches dan credits (ERD 6, 9, 11.3; PRD 16).
-- Hanya jejak terverifikasi (bukti klik) yang mendapat kredit paid pada tingkat iklan. Tidak ada join berdasarkan nama atau pixel ID.

create table touches (
  id             uuid primary key default gen_random_uuid(),
  store_id       uuid not null references stores (id),
  contact_id     uuid,
  intent_id      uuid,
  order_id       uuid,                      -- jejak yang tercatat bersama checkout order tertentu (bukti ID)
  ad_id          uuid references ads (id),  -- hanya terisi bila ID iklan cocok persis dengan ad_ext akun yang diizinkan
  message_id     uuid,                      -- FK ke messages ditambahkan P6; kini hanya penanda bantuan WhatsApp
  source         text not null check (source in ('meta_paid', 'whatsapp', 'organic', 'unknown')),
  utm            jsonb not null default '{}'::jsonb,
  click_ref      text,                      -- ID klik dari sumber tepercaya
  evidence_kind  text not null check (evidence_kind in ('click_id', 'checkout_utm', 'whatsapp_message', 'none')),
  match_status   text not null default 'unmatched' check (match_status in ('matched', 'unmatched', 'ambiguous')),
  touched_at     timestamptz not null,      -- waktu klik/pesan yang teramati; tidak pernah diturunkan dari waktu bayar
  created_at     timestamptz not null default now(),
  unique (store_id, id),
  foreign key (store_id, contact_id) references contacts (store_id, id),
  foreign key (store_id, intent_id) references intents (store_id, id),
  foreign key (store_id, order_id) references orders (store_id, id) on delete cascade,
  -- bukti klik wajib punya ID klik; UTM checkout tidak boleh mengaku sebagai klik
  check (evidence_kind <> 'click_id' or click_ref is not null),
  check (evidence_kind <> 'checkout_utm' or click_ref is null)
);
create index touches_order on touches (order_id) where order_id is not null;
create index touches_intent on touches (intent_id) where intent_id is not null;
create index touches_contact on touches (contact_id, touched_at) where contact_id is not null;
create index touches_ad on touches (ad_id, touched_at) where ad_id is not null;

-- Satu baris klasifikasi akuisisi per order (primary atau salah satu kelas tanpa kredit) dan nol atau lebih assist.
create table credits (
  id           uuid primary key default gen_random_uuid(),
  store_id     uuid not null,
  order_id     uuid not null,
  touch_id     uuid references touches (id),
  deal_id      uuid,                         -- FK ke deals ditambahkan P5
  kind         text not null check (kind in ('primary', 'assist', 'checkout_utm', 'ambiguous', 'organic', 'unmatched')),
  rule_version text not null,
  basis        text not null,                -- alasan singkat tanpa PII
  candidates   jsonb not null default '[]'::jsonb,   -- ID iklan kandidat (untuk ambigu)
  created_at   timestamptz not null default now(),
  foreign key (store_id, order_id) references orders (store_id, id) on delete cascade,
  -- primary dan assist wajib punya jejak; kelas tanpa kredit boleh menyimpan jejak sebagai bukti
  check (kind not in ('primary', 'assist') or touch_id is not null)
);
-- Maksimal satu klasifikasi akuisisi (primary atau kelas tanpa kredit) per order. Order terhitung sekali.
create unique index credits_one_class on credits (order_id) where kind <> 'assist';
create unique index credits_assist_key on credits (order_id, touch_id, kind) where kind = 'assist';
create index credits_store_kind on credits (store_id, kind);
create index credits_touch on credits (touch_id) where touch_id is not null;
