-- 0005 · Kontak, identitas, izin dan checkout intent (ERD 2).
-- Keputusan P2: kontak dimiliki satu toko (store_id wajib) agar FK toko-sama dapat dipaksa.
-- Penggabungan profil lintas toko ditunda (butuh konfirmasi, ERD 9).

create table contacts (
  id           uuid primary key default gen_random_uuid(),
  store_id     uuid not null references stores (id),
  external_id  text,                                  -- ID pelanggan di penyedia
  display_name text not null,
  owner_id     uuid references users (id),
  first_seen   timestamptz not null default now(),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (store_id, id),
  unique (store_id, external_id)
);
create index contacts_owner on contacts (owner_id) where owner_id is not null;
create trigger contacts_updated before update on contacts for each row execute function ng_set_updated_at();

create table identities (
  id          uuid primary key default gen_random_uuid(),
  contact_id  uuid not null references contacts (id) on delete cascade,
  kind        text not null check (kind in ('phone', 'email', 'provider_id')),
  namespace   text not null default '',
  lookup_hash text not null,                         -- HMAC berkunci, bukan nilai asli
  value_enc   text not null,                         -- nilai terenkripsi
  verified_at timestamptz,
  created_at  timestamptz not null default now()
);
create index identities_contact on identities (contact_id);
create index identities_lookup on identities (kind, namespace, lookup_hash);
-- Unik hanya setelah verifikasi (ERD 9).
create unique index identities_verified_key on identities (kind, namespace, lookup_hash) where verified_at is not null;

-- Riwayat izin append-only; izin berlaku = baris terbaru per (identitas, tujuan).
create table consent_log (
  id             uuid primary key default gen_random_uuid(),
  identity_id    uuid not null references identities (id),
  purpose        text not null check (purpose in ('marketing', 'transactional')),
  status         text not null check (status in ('granted', 'revoked')),
  source         text not null,
  proof_ref      text,
  policy_version text,
  recorded_at    timestamptz not null default now()
);
create index consent_log_latest on consent_log (identity_id, purpose, recorded_at desc);
create trigger consent_log_append_only before update or delete on consent_log for each row execute function ng_forbid_mutation();

create table intents (
  id            uuid primary key default gen_random_uuid(),
  store_id      uuid not null references stores (id),
  contact_id    uuid,
  external_id   text not null check (external_id <> ''),
  status        text not null default 'active' check (status in ('active', 'abandoned', 'completed', 'expired')),
  last_activity timestamptz,
  sequence      int not null default 0,
  recovery_ref  text,
  expires_at    timestamptz,
  item_snapshot jsonb not null default '[]'::jsonb,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (store_id, external_id),
  unique (store_id, id),
  foreign key (store_id, contact_id) references contacts (store_id, id)
);
create index intents_status on intents (store_id, status, last_activity);
create trigger intents_updated before update on intents for each row execute function ng_set_updated_at();
