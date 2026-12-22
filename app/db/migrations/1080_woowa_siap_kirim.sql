-- 1080 · WooWa siap kirim: penyelesaian pesan tidak pasti, kebijakan jam kirim per jenis (B7) dan saklar kirim nyata per alur (B9).
-- Semua bawaan aman: tanpa baris = aturan kirim lama dan semua alur tetap simulasi.

-- Keputusan pemilik atas pesan yang hasilnya tidak diketahui. owner_sent = status accepted, owner_not_sent = failed,
-- left_unknown = tetap unknown tetapi tidak lagi menahan pemulihan dan tidak pernah dikirim ulang.
alter table messages add column resolution text check (resolution in ('owner_sent', 'owner_not_sent', 'left_unknown'));
alter table messages add column resolution_note text check (resolution_note is null or length(resolution_note) <= 700);
alter table messages add column resolved_by uuid references users (id);
alter table messages add column resolved_at timestamptz;

create table woowa_policy (
  store_id   uuid primary key references stores (id),
  -- {"service": {"endHour": 18|21, "skipDailyLimit": bool, "maxRemindersPerEvent": 1..3|null}, "internalNumbers": [E.164]}
  config     jsonb not null,
  updated_by uuid references users (id),
  updated_at timestamptz not null default now()
);

create table woowa_live_switch (
  store_id   uuid not null references stores (id),
  flow_key   text not null check (flow_key ~ '^(postpurchase|(pipeline|theme):[0-9a-f-]{36})$'),
  enabled    boolean not null default false,
  changed_by uuid references users (id),
  changed_at timestamptz not null default now(),
  primary key (store_id, flow_key)
);

-- Kiriman uji internal per alur (syarat sebelum saklar bisa dinyalakan). Nomor hanya disimpan tersamarkan.
create table woowa_flow_tests (
  id           bigint generated always as identity primary key,
  store_id     uuid not null references stores (id),
  flow_key     text not null,
  template_key text not null,
  dest_masked  text not null,
  ok           boolean not null,
  code         text,
  provider_ref text,
  tested_by    uuid references users (id),
  at           timestamptz not null default now()
);
create index woowa_flow_tests_flow on woowa_flow_tests (store_id, flow_key) where ok;
