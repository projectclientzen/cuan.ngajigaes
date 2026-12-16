-- 0007 · Revisi per toko dan change_outbox (ERD 7, 10). Dasar SSE.
--
-- Kontrak penulis: dalam transaksi yang sama dengan perubahan data, panggil
--   select ng_append_outbox(:store_id, :event_id_or_null, :entity_kind, :entity_id_or_null);
-- Revisi per toko naik satu per panggilan, berurutan menurut commit (baris penghitung terkunci
-- sampai commit), tanpa celah bila transaksi dibatalkan.

create table store_revisions (
  store_id      uuid primary key references stores (id) on delete cascade,
  last_revision bigint not null default 0 check (last_revision >= 0)
);

create table change_outbox (
  id           uuid primary key default gen_random_uuid(),
  store_id     uuid not null references stores (id),
  event_id     uuid,
  revision     bigint not null check (revision > 0),
  entity_kind  text not null check (entity_kind in ('order', 'payment', 'refund', 'intent', 'contact', 'target', 'decision', 'source', 'ad', 'product', 'pipeline', 'resync')),
  entity_id    text,                                  -- ID eksternal/stabil, bukan PII
  committed_at timestamptz not null default now(),
  published_at timestamptz,
  status       text not null default 'pending' check (status in ('pending', 'published')),
  unique (store_id, revision),
  foreign key (store_id, event_id) references event_inbox (store_id, id)
);
create index change_outbox_pending on change_outbox (store_id, revision) where status = 'pending';
create index change_outbox_committed on change_outbox (committed_at);

create function ng_append_outbox(p_store uuid, p_event uuid, p_kind text, p_entity text)
returns bigint language plpgsql as $$
declare
  rev bigint;
begin
  insert into store_revisions (store_id, last_revision) values (p_store, 1)
  on conflict (store_id) do update set last_revision = store_revisions.last_revision + 1
  returning last_revision into rev;
  insert into change_outbox (store_id, event_id, revision, entity_kind, entity_id)
  values (p_store, p_event, rev, p_kind, p_entity);
  return rev;
end $$;

-- NOTIFY dikirim saat COMMIT (bukan saat INSERT), sehingga pendengar hanya melihat revisi yang sudah permanen.
-- Muatan minimal tanpa PII: {"store":"<uuid>","rev":<n>,"kind":"order"}
create function ng_outbox_notify() returns trigger
language plpgsql as $$
begin
  perform pg_notify('ng_outbox', json_build_object('store', new.store_id, 'rev', new.revision, 'kind', new.entity_kind)::text);
  return null;
end $$;
create trigger change_outbox_notify after insert on change_outbox for each row execute function ng_outbox_notify();
