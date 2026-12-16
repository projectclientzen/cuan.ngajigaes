-- 0502 · Eksekusi alur: run, token peserta, riwayat langkah dan jam virtual uji. ERD 5, 7, 10.
--
-- Run mengunci versi (workflow_id) saat dibuat. Token peserta mengunci posisi; transisi memakai
-- kolom revision (kunci optimis) dan SELECT ... FOR UPDATE oleh pekerja. Satu pemicu bisnis = satu run per pipeline,
-- lintas versi (unique pipeline_id + trigger_key), sehingga event yang masuk ulang setelah pergantian versi
-- tidak memulai run kedua.

create table runs (
  id           uuid primary key default gen_random_uuid(),
  store_id     uuid not null,
  pipeline_id  uuid not null,
  workflow_id  uuid not null,
  -- kunci bisnis stabil: '<jenis pemicu>:<ID bisnis>', mis. 'order.created:NG15795'
  trigger_key  text not null check (length(trigger_key) between 3 and 200),
  event_id     uuid,
  state        text not null default 'running' check (state in ('running', 'done', 'cancelled')),
  mode         text not null default 'simulation' check (mode in ('simulation', 'production')),
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  created_at   timestamptz not null default now(),
  unique (pipeline_id, trigger_key),
  unique (id, workflow_id),
  unique (store_id, id),
  foreign key (store_id, pipeline_id) references pipelines (store_id, id),
  foreign key (workflow_id, pipeline_id) references workflows (id, pipeline_id),
  foreign key (store_id, event_id) references event_inbox (store_id, id),
  check ((state = 'running') = (finished_at is null))
);
create index runs_pipeline on runs (pipeline_id, state);
create index runs_workflow on runs (workflow_id);

create table flow_tokens (
  id              uuid primary key default gen_random_uuid(),
  store_id        uuid not null,
  run_id          uuid not null,
  workflow_id     uuid not null,
  deal_id         uuid not null,
  contact_id      uuid not null,
  current_step_id uuid not null,
  participant_key text not null,
  -- active = sedang diproses, waiting = menunggu timer/event, held = ditahan (data belum pasti),
  -- done = selesai di blok akhir, cancelled = dibatalkan (alasan di outcome), failed = galat teknis
  state           text not null default 'active' check (state in ('active', 'waiting', 'held', 'done', 'cancelled', 'failed')),
  outcome         text,
  wait_kind       text check (wait_kind in ('timer', 'event')),
  resume_at       timestamptz,
  wait_key        text,
  recheck_count   int not null default 0 check (recheck_count >= 0),
  entered_step_at timestamptz not null default now(),
  revision        int not null default 1 check (revision > 0),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  finished_at     timestamptz,
  unique (run_id, participant_key),
  unique (store_id, id),
  foreign key (run_id, workflow_id) references runs (id, workflow_id),
  foreign key (workflow_id, current_step_id) references steps (workflow_id, id),
  foreign key (store_id, deal_id) references deals (store_id, id),
  foreign key (store_id, contact_id) references contacts (store_id, id),
  check ((state in ('done', 'cancelled', 'failed')) = (finished_at is not null)),
  check (state not in ('waiting', 'held') or resume_at is not null or wait_kind = 'event')
);
create index flow_tokens_due on flow_tokens (state, resume_at) where state in ('waiting', 'held');
create index flow_tokens_wait on flow_tokens (wait_kind, wait_key) where wait_key is not null;
create index flow_tokens_deal on flow_tokens (deal_id);
create index flow_tokens_contact on flow_tokens (store_id, contact_id) where state in ('active', 'waiting', 'held');
create index flow_tokens_step on flow_tokens (current_step_id, state);
create trigger flow_tokens_updated before update on flow_tokens for each row execute function ng_set_updated_at();

-- Satu baris per kunjungan blok. Tanpa salinan data pelanggan; hanya kode dan label.
create table flow_history (
  id         uuid primary key default gen_random_uuid(),
  store_id   uuid not null,
  token_id   uuid not null,
  step_id    uuid not null,
  edge_id    uuid,
  event_id   uuid,
  entered_at timestamptz not null,
  left_at    timestamptz not null,
  -- hasil blok: passed | branch_yes | branch_no | branch_unknown | waited | timeout | event |
  --             message_recorded | message_blocked | task_created | tag_set | stage_set | offer_created | offer_skipped |
  --             done | cancelled | held
  result     text not null,
  reason     text,
  detail     jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object'),
  recorded_at timestamptz not null default clock_timestamp(),   -- urutan baris dalam satu transaksi tetap terbaca
  foreign key (store_id, token_id) references flow_tokens (store_id, id),
  check (left_at >= entered_at)
);
create index flow_history_token on flow_history (token_id, entered_at);
create index flow_history_step on flow_history (step_id, result);
create index flow_history_edge on flow_history (edge_id) where edge_id is not null;
create trigger flow_history_append_only before update or delete on flow_history for each row execute function ng_forbid_mutation();

alter table stage_history add constraint stage_history_flow_fk foreign key (flow_history_id) references flow_history (id);

-- Jam virtual untuk uji dan demo (hanya dibaca di APP_MODE demo/test; live mengabaikannya).
create table crm_clock (
  store_id    uuid primary key references stores (id) on delete cascade,
  virtual_now timestamptz not null,
  updated_by  uuid references users (id),
  updated_at  timestamptz not null default now()
);
