-- 0500 · Pipeline CRM: identitas alur, versi (workflows), blok (steps) dan garis (flow_edges). ERD 5, 7, 9, 10.
--
-- Satu pipeline punya banyak versi. Draf boleh diedit; versi aktif dan versi lama TERKUNCI oleh trigger.
-- steps.step_key stabil (dipakai browser dan konfigurasi); koordinat hanya tampilan, logika tidak bergantung padanya.
-- Konfigurasi bertipe (jsonb) divalidasi di aplikasi per jenis blok; tidak ada kode bebas yang dievaluasi.

create table pipelines (
  id          uuid primary key default gen_random_uuid(),
  store_id    uuid not null references stores (id),
  name        text not null check (length(btrim(name)) between 1 and 120),
  kind        text not null default 'custom'
              check (kind in ('acquisition', 'payment_reminder', 'checkout_recovery', 'upsell', 'cross_sell', 'custom')),
  -- draft = belum punya versi aktif, active = ada versi aktif, paused = dijeda pemilik, archived = tidak dipakai lagi
  status      text not null default 'draft' check (status in ('draft', 'active', 'paused', 'archived')),
  owner_id    uuid references users (id),
  paused_at   timestamptz,
  paused_by   uuid references users (id),
  pause_reason text,
  -- Aktivasi pertama: batas bawah penemuan pemicu (backfill historis tidak memicu apa pun, ERD 10).
  first_activated_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (store_id, id),
  check ((status = 'paused') = (paused_at is not null))
);
create index pipelines_store on pipelines (store_id, status);
create trigger pipelines_updated before update on pipelines for each row execute function ng_set_updated_at();

create table workflows (
  id           uuid primary key default gen_random_uuid(),
  store_id     uuid not null,
  pipeline_id  uuid not null,
  version      int not null check (version > 0),
  status       text not null default 'draft' check (status in ('draft', 'active', 'superseded', 'retired')),
  -- Revisi draf untuk dua penyunting bersamaan (409). Naik satu setiap penyimpanan draf.
  revision     int not null default 1 check (revision > 0),
  -- Diturunkan dari blok pemicu saat draf disimpan (order.created, intent.abandoned, order.paid, access.granted, ...).
  trigger_kind text,
  mode         text check (mode in ('simulation', 'production')),
  author_id    uuid references users (id),
  approved_by  uuid references users (id),
  published_at timestamptz,
  change_note  text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (pipeline_id, version),
  unique (store_id, id),
  unique (id, pipeline_id),
  foreign key (store_id, pipeline_id) references pipelines (store_id, id),
  check ((status = 'draft') = (published_at is null))
);
-- Maksimal satu versi aktif dan satu draf per pipeline.
create unique index workflows_one_active on workflows (pipeline_id) where status = 'active';
create unique index workflows_one_draft on workflows (pipeline_id) where status = 'draft';
create trigger workflows_updated before update on workflows for each row execute function ng_set_updated_at();

create table steps (
  id          uuid primary key default gen_random_uuid(),
  store_id    uuid not null,
  workflow_id uuid not null,
  step_key    text not null check (step_key ~ '^[a-z][a-z0-9_]{0,39}$'),
  kind        text not null check (kind in ('trigger', 'condition', 'wait', 'message', 'task', 'tag', 'stage', 'offer', 'end')),
  label       text not null check (length(btrim(label)) between 1 and 80),
  x           int not null default 0 check (x between -20000 and 20000),
  y           int not null default 0 check (y between -20000 and 20000),
  config      jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object'),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (workflow_id, step_key),
  unique (workflow_id, id),
  foreign key (store_id, workflow_id) references workflows (store_id, id) on delete cascade
);
create trigger steps_updated before update on steps for each row execute function ng_set_updated_at();

create table flow_edges (
  id           uuid primary key default gen_random_uuid(),
  store_id     uuid not null,
  workflow_id  uuid not null,
  from_step_id uuid not null,
  to_step_id   uuid not null,
  -- port keluaran blok asal: next | yes | no | unknown | event | timeout | offered | skipped
  port         text not null check (port ~ '^[a-z_]{2,20}$'),
  label        text,
  priority     int not null default 0,
  created_at   timestamptz not null default now(),
  unique (workflow_id, from_step_id, port),            -- satu tujuan per port
  unique (workflow_id, id),
  foreign key (workflow_id, from_step_id) references steps (workflow_id, id) on delete cascade,
  foreign key (workflow_id, to_step_id) references steps (workflow_id, id) on delete cascade,
  foreign key (store_id, workflow_id) references workflows (store_id, id) on delete cascade,
  check (from_step_id <> to_step_id)
);
create index flow_edges_to on flow_edges (workflow_id, to_step_id);

-- Versi yang bukan draf tidak boleh diubah: blok dan garis terkunci (ERD 10).
create function ng_steps_locked() returns trigger
language plpgsql as $$
declare
  wf uuid;
  st text;
begin
  wf := case when tg_op = 'DELETE' then old.workflow_id else new.workflow_id end;
  select status into st from workflows where id = wf;
  -- st null = induk sedang dihapus (cascade); izinkan.
  if st is not null and st <> 'draft' then
    raise exception 'Versi alur % berstatus % dan terkunci (% pada % ditolak)', wf, st, tg_op, tg_table_name
      using errcode = '55000';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger steps_locked before insert or update or delete on steps for each row execute function ng_steps_locked();
create trigger flow_edges_locked before insert or update or delete on flow_edges for each row execute function ng_steps_locked();

-- Siklus: ada jalur dari blok kembali ke dirinya sendiri.
create function ng_workflow_has_cycle(p_workflow uuid) returns boolean
language sql stable as $$
  with recursive walk(start_id, cur_id, depth) as (
    select e.from_step_id, e.to_step_id, 1 from flow_edges e where e.workflow_id = p_workflow
    union
    select w.start_id, e.to_step_id, w.depth + 1
      from walk w join flow_edges e on e.workflow_id = p_workflow and e.from_step_id = w.cur_id
     where w.depth < 200
  )
  select exists (select 1 from walk where start_id = cur_id)
$$;

-- Perubahan status versi: hanya jalur sah; isi konfigurasi versi non-draf tidak boleh berubah.
create function ng_workflows_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if old.status = 'retired' then
      raise exception 'Versi alur yang sudah pensiun tidak dapat diubah' using errcode = '55000';
    end if;
    if old.status <> 'draft' then
      if new.version is distinct from old.version or new.pipeline_id is distinct from old.pipeline_id
         or new.trigger_kind is distinct from old.trigger_kind or new.change_note is distinct from old.change_note
         or new.author_id is distinct from old.author_id or new.revision is distinct from old.revision then
        raise exception 'Versi alur % terkunci; hanya status yang boleh berubah', old.id using errcode = '55000';
      end if;
    end if;
    if new.status is distinct from old.status
       and not ((old.status = 'draft' and new.status = 'active')
             or (old.status = 'active' and new.status in ('superseded', 'retired'))
             or (old.status = 'superseded' and new.status in ('active', 'retired'))) then
      raise exception 'Transisi status versi % -> % tidak sah', old.status, new.status using errcode = '55000';
    end if;
  end if;
  if new.status = 'active' and (tg_op = 'INSERT' or old.status is distinct from 'active') then
    if tg_op = 'INSERT' then
      raise exception 'Versi baru harus dimulai sebagai draf' using errcode = '55000';
    end if;
    if ng_workflow_has_cycle(new.id) then
      raise exception 'Versi % memuat siklus dan tidak dapat diaktifkan', new.id using errcode = '23514';
    end if;
    if (select count(*) from steps where workflow_id = new.id and kind = 'trigger') <> 1 then
      raise exception 'Versi % harus memiliki tepat satu pemicu', new.id using errcode = '23514';
    end if;
  end if;
  return new;
end $$;
create trigger workflows_guard before insert or update on workflows for each row execute function ng_workflows_guard();
