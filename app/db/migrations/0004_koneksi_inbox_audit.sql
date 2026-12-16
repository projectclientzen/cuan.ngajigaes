-- 0004 · Koneksi penyedia, inbox event, sinkron dan audit (ERD 1, 9, 10).

create table connections (
  id                 uuid primary key default gen_random_uuid(),
  store_id           uuid references stores (id),   -- boleh kosong: koneksi Meta dapat memuat banyak toko
  provider           text not null check (provider in ('scalev', 'meta', 'woowa')),
  external_account   text not null default '',
  secret_ref         text,                          -- referensi rahasia di server, bukan nilainya
  webhook_secret_ref text,
  capabilities       jsonb not null default '{}'::jsonb,
  mode               text not null default 'simulation' check (mode in ('simulation', 'live')),
  status             text not null default 'pending_validation'
                     check (status in ('live', 'connected', 'stale', 'error', 'pending_validation')),
  last_success_at    timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  -- koneksi live wajib punya referensi rahasia; simulasi tidak boleh punya
  check (mode = 'simulation' or secret_ref is not null),
  check (mode = 'live' or (secret_ref is null and webhook_secret_ref is null)),
  unique (store_id, id),
  unique (store_id, id, provider)               -- target FK komposit dari event_inbox
);
create unique index connections_account_key
  on connections (coalesce(store_id, '00000000-0000-0000-0000-000000000000'::uuid), provider, external_account);
create trigger connections_updated before update on connections for each row execute function ng_set_updated_at();

-- Satu baris per event penyedia. Idempotensi: (store_id, source, external_event_id).
create table event_inbox (
  id                uuid primary key default gen_random_uuid(),
  store_id          uuid not null references stores (id),
  connection_id     uuid not null,
  source            text not null check (source in ('scalev', 'woowa', 'meta')),
  external_event_id text not null check (external_event_id <> ''),
  kind              text not null,                          -- mis. payment.received
  occurred_at       timestamptz,                            -- waktu kejadian di penyedia
  received_at       timestamptz not null default now(),     -- waktu diterima server
  applied_at        timestamptz,
  signature_valid   boolean not null,
  payload           jsonb not null,                         -- isi asli; dibersihkan oleh kebijakan retensi
  payload_sha256    text not null,
  state             text not null default 'received'
                    check (state in ('received', 'processing', 'applied', 'failed', 'quarantined', 'ignored')),
  attempts          int not null default 0 check (attempts >= 0),
  next_attempt_at   timestamptz not null default now(),
  locked_at         timestamptz,
  last_error        text,                                   -- tanpa PII dan tanpa rahasia
  updated_at        timestamptz not null default now(),
  -- toko dan penyedia event harus sama dengan koneksi
  foreign key (store_id, connection_id, source) references connections (store_id, id, provider),
  unique (store_id, source, external_event_id),
  unique (connection_id, external_event_id),
  unique (store_id, id),
  -- event dengan tanda tangan tidak valid tidak boleh diproses
  check (signature_valid or state in ('quarantined', 'ignored'))
);
create index event_inbox_pending on event_inbox (next_attempt_at) where state in ('received', 'failed');
create index event_inbox_store_received on event_inbox (store_id, received_at desc);
create trigger event_inbox_updated before update on event_inbox for each row execute function ng_set_updated_at();

create table sync_runs (
  id             uuid primary key default gen_random_uuid(),
  connection_id  uuid not null references connections (id),
  kind           text not null check (kind in ('backfill', 'poll', 'reconcile', 'nightly', 'manual', 'daily', 'period')),
  started_at     timestamptz not null default now(),
  finished_at    timestamptz,
  source_hash    text,
  api_version    text,
  request_scope  jsonb not null default '{}'::jsonb,
  page_count     int not null default 0 check (page_count >= 0),
  cursor         text,
  watermark      timestamptz,
  row_count      int not null default 0 check (row_count >= 0),
  errors         jsonb not null default '[]'::jsonb,
  status         text not null default 'running' check (status in ('running', 'succeeded', 'partial', 'failed', 'cancelled')),
  check (finished_at is null or finished_at >= started_at)
);
create index sync_runs_connection on sync_runs (connection_id, started_at desc);

create table audit_log (
  id              uuid primary key default gen_random_uuid(),
  store_id        uuid references stores (id),
  actor_id        uuid references users (id),
  entity          text not null,
  entity_id       text,
  action          text not null,
  before_redacted jsonb,
  after_redacted  jsonb,
  reason          text,
  request_id      text,
  at              timestamptz not null default now()
);
create index audit_log_entity on audit_log (entity, entity_id, at desc);
create index audit_log_store_at on audit_log (store_id, at desc);
create trigger audit_log_append_only before update or delete on audit_log for each row execute function ng_forbid_mutation();
