-- 0008 · Antrean pekerjaan berbasis basis data untuk worker (PRD 18).
-- Klaim: select ... where state='queued' and run_at <= now() order by run_at for update skip locked limit n.

create table jobs (
  id           bigint generated always as identity primary key,
  store_id     uuid references stores (id),
  queue        text not null,
  kind         text not null,
  payload      jsonb not null default '{}'::jsonb,
  -- kunci deduplikasi, mis. 'postpurchase:<order uuid>' agar pekerjaan pascapembelian unik
  dedupe_key   text,
  state        text not null default 'queued' check (state in ('queued', 'running', 'done', 'failed', 'dead')),
  run_at       timestamptz not null default now(),
  attempts     int not null default 0 check (attempts >= 0),
  max_attempts int not null default 5 check (max_attempts > 0),
  locked_by    text,
  locked_at    timestamptz,
  last_error   text,
  created_at   timestamptz not null default now(),
  finished_at  timestamptz
);
create unique index jobs_dedupe on jobs (queue, dedupe_key) where dedupe_key is not null;
create index jobs_ready on jobs (queue, run_at) where state = 'queued';
create index jobs_running on jobs (locked_at) where state = 'running';
