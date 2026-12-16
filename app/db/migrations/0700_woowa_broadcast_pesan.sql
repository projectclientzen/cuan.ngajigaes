-- 0700 · WooWa dan broadcast: draf broadcast, calon penerima beku, pesan keluar, bukti callback, percobaan, blokir tujuan
-- dan status pengirim. ERD 5, 9 dan 10. Transport tiruan: tidak ada kolom rahasia penyedia di sini.
--
-- Keputusan: broadcast sekali kirim memakai tabel sendiri (bukan workflows) karena tidak punya diagram; alur otomatis P5 dan
-- pekerjaan pascapembelian menulis ke tabel `messages` yang sama sehingga satu pengendali memeriksa semuanya.

create table broadcasts (
  id               uuid primary key default gen_random_uuid(),
  store_id         uuid not null references stores (id),
  name             text not null check (length(name) between 3 and 120),
  mode             text not null default 'simulation' check (mode in ('simulation', 'internal_test', 'production')),
  template_key     text not null,
  template_version int  not null check (template_version > 0),
  segment          jsonb not null default '{}'::jsonb,
  link_url         text check (link_url is null or link_url ~ '^https://'),
  link_expires_at  timestamptz,
  -- nomor E.164 yang disetujui untuk mode uji internal
  internal_numbers text[] not null default '{}',
  -- naik setiap isi berubah; persetujuan terikat pada versi ini
  version          int not null default 1 check (version > 0),
  -- kunci optimis untuk setiap perubahan baris
  revision         int not null default 1 check (revision > 0),
  status           text not null default 'draft' check (status in ('draft', 'approved', 'scheduled', 'running', 'paused', 'completed', 'cancelled')),
  paused_from      text check (paused_from in ('scheduled', 'running')),
  created_by       uuid not null references users (id),
  approved_by      uuid references users (id),
  approved_version int,
  approved_at      timestamptz,
  scheduled_at     timestamptz,
  expires_at       timestamptz,
  audience_frozen_at timestamptz,
  audience_counts  jsonb,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (store_id, id),
  check (approved_version is null or approved_version <= version),
  -- Status setelah persetujuan wajib punya penyetuju, versi dan daftar calon beku.
  check (status not in ('approved', 'scheduled', 'running', 'paused', 'completed')
         or (approved_by is not null and approved_version is not null and audience_frozen_at is not null)),
  check ((status = 'paused') = (paused_from is not null))
);
create index broadcasts_store on broadcasts (store_id, created_at desc);
create trigger broadcasts_updated before update on broadcasts for each row execute function ng_set_updated_at();

-- Isi yang sudah dijadwalkan tidak boleh berubah (ERD 10: kunci konfigurasi pada versi yang sudah disetujui).
create function ng_broadcast_lock_content() returns trigger language plpgsql as $$
begin
  if old.status in ('scheduled', 'running', 'paused', 'completed')
     and (new.template_key, new.template_version, new.segment, new.link_url, new.mode, new.version, new.internal_numbers)
         is distinct from (old.template_key, old.template_version, old.segment, old.link_url, old.mode, old.version, old.internal_numbers) then
    raise exception 'Isi broadcast yang sudah dijadwalkan tidak dapat diubah' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger broadcasts_lock_content before update on broadcasts for each row execute function ng_broadcast_lock_content();

-- Calon penerima yang dibekukan saat persetujuan. Satu kontak satu baris; satu tujuan (nomor ternormalisasi) satu calon.
create table broadcast_recipients (
  id           uuid primary key default gen_random_uuid(),
  store_id     uuid not null,
  broadcast_id uuid not null,
  contact_id   uuid not null,
  -- HMAC nomor E.164; null bila kontak tidak valid
  dest_key     text,
  state        text not null check (state in ('eligible', 'excluded')),
  exclusion    text check (exclusion in ('invalid_contact', 'opt_out', 'duplicate', 'no_consent', 'already_owned', 'frequency_limit', 'irrelevant')),
  detail       text,
  created_at   timestamptz not null default now(),
  unique (broadcast_id, contact_id),
  foreign key (store_id, broadcast_id) references broadcasts (store_id, id) on delete cascade,
  foreign key (store_id, contact_id) references contacts (store_id, id),
  check ((state = 'excluded') = (exclusion is not null))
);
-- Nomor yang sama dalam dua format tidak boleh menjadi dua penerima.
create unique index broadcast_recipients_dest on broadcast_recipients (broadcast_id, dest_key) where state = 'eligible';

-- Pesan logis keluar: dari broadcast, alur otomatis P5 atau pekerjaan pascapembelian.
create table messages (
  id               uuid primary key default gen_random_uuid(),
  store_id         uuid not null references stores (id),
  source           text not null check (source in ('broadcast', 'flow', 'postpurchase')),
  -- broadcast id, token id (alur) atau order id (pascapembelian)
  source_ref       text not null,
  broadcast_id     uuid,
  contact_id       uuid not null,
  -- HMAC nomor E.164; dasar kunci serialisasi per tujuan. 'nophone:<contact>' bila kontak tak punya nomor terverifikasi
  dest_key         text not null,
  purpose          text not null check (purpose in ('payment_reminder', 'checkout_recovery', 'upsell', 'cross_sell', 'info', 'post_purchase', 'promo')),
  mode             text not null default 'simulation' check (mode in ('simulation', 'internal_test', 'production')),
  template_key     text not null,
  template_version int not null check (template_version > 0),
  -- diturunkan dari pemicu bisnis, tujuan dan langkah logis; sama pada setiap percobaan ulang (ERD 9)
  dedup_key        text not null check (dedup_key <> ''),
  status           text not null default 'queued' check (status in ('queued', 'sending', 'accepted', 'unknown', 'delivered', 'read', 'replied', 'blocked', 'failed', 'cancelled')),
  hold_code        text,
  block_code       text,
  holds            int not null default 0 check (holds >= 0),
  attempts         int not null default 0 check (attempts >= 0),
  not_before       timestamptz not null,
  expires_at       timestamptz,
  provider_ref     text,
  claimed_at       timestamptz,
  accepted_at      timestamptz,
  checked_at       timestamptz,
  last_error       text,
  evidence_event_id uuid,
  context          jsonb not null default '{}'::jsonb,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (store_id, dedup_key),
  unique (store_id, id),
  foreign key (store_id, contact_id) references contacts (store_id, id),
  foreign key (store_id, broadcast_id) references broadcasts (store_id, id),
  check ((source = 'broadcast') = (broadcast_id is not null)),
  -- Status sampai, dibaca dan dibalas wajib punya bukti callback atau pemeriksaan status (PRD 12).
  check (status not in ('delivered', 'read', 'replied') or evidence_event_id is not null),
  check (status <> 'sending' or claimed_at is not null),
  check (status not in ('blocked', 'failed', 'cancelled') or block_code is not null)
);
create index messages_due on messages (not_before) where status = 'queued';
create index messages_dest_sent on messages (store_id, dest_key, claimed_at) where claimed_at is not null;
create index messages_broadcast on messages (broadcast_id, status) where broadcast_id is not null;
create index messages_unresolved on messages (store_id) where status in ('sending', 'unknown');
create index messages_contact on messages (store_id, contact_id);
create trigger messages_updated before update on messages for each row execute function ng_set_updated_at();

-- Bukti dari penyedia (callback, pemeriksaan status) dan balasan masuk. Kunci event unik: callback ganda tercatat sekali.
create table message_events (
  id          uuid primary key default gen_random_uuid(),
  store_id    uuid not null references stores (id),
  message_id  uuid references messages (id),
  event_key   text not null check (event_key <> ''),
  kind        text not null check (kind in ('accepted', 'delivered', 'read', 'replied', 'failed', 'stop_keyword', 'inbound')),
  provider_ref text,
  occurred_at timestamptz not null,
  matched     boolean not null default false,
  recorded_at timestamptz not null default now(),
  unique (store_id, event_key),
  check (matched = (message_id is not null) or kind in ('stop_keyword', 'inbound'))
);
create index message_events_message on message_events (message_id) where message_id is not null;
create trigger message_events_append_only before update or delete on message_events for each row execute function ng_forbid_mutation();
alter table messages add constraint messages_evidence_fk foreign key (evidence_event_id) references message_events (id);

-- Percobaan kirim terpisah dari respons (ERD 9). Append-only.
create table message_attempts (
  id         bigint generated always as identity primary key,
  message_id uuid not null references messages (id),
  n          int not null check (n > 0),
  outcome    text not null check (outcome in ('requested', 'accepted', 'rejected_temporary', 'rejected_permanent', 'timeout')),
  code       text,
  at         timestamptz not null default now()
);
create index message_attempts_message on message_attempts (message_id, n);
create trigger message_attempts_append_only before update or delete on message_attempts for each row execute function ng_forbid_mutation();

-- Tujuan yang berhenti (STOP, opt-out). Berlaku lintas profil, kampanye dan alur. Tidak dihapus; pendaftaran ulang perlu izin baru.
create table message_blocks (
  store_id   uuid not null references stores (id),
  dest_key   text not null,
  source     text not null,
  evidence   text,
  blocked_at timestamptz not null default now(),
  primary key (store_id, dest_key)
);

-- Status pengirim per toko: henti darurat.
create table woowa_sender (
  store_id   uuid primary key references stores (id),
  halted     boolean not null default false,
  halted_at  timestamptz,
  halted_by  uuid references users (id),
  reason     text,
  updated_at timestamptz not null default now(),
  check (halted = (halted_at is not null))
);
