-- 0921 · Retensi data pribadi dan permintaan koreksi atau penghapusan (PRD 18, Fase A3).
-- Migrasi lama tidak diubah: pelindung append-only diganti pada tiga tabel dengan pelindung yang sama kecuali satu pengecualian,
-- yaitu DELETE di dalam transaksi pembersih retensi yang menyalakan `ng.retention_purge` (set_config lokal transaksi).

create function ng_forbid_mutation_unless_purge() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' and current_setting('ng.retention_purge', true) = 'on' then
    return old;
  end if;
  raise exception 'Tabel % bersifat append-only (% ditolak)', tg_table_name, tg_op
    using errcode = '55000';
end $$;

drop trigger audit_log_append_only on audit_log;
create trigger audit_log_append_only before update or delete on audit_log for each row execute function ng_forbid_mutation_unless_purge();
drop trigger message_events_append_only on message_events;
create trigger message_events_append_only before update or delete on message_events for each row execute function ng_forbid_mutation_unless_purge();
drop trigger message_attempts_append_only on message_attempts;
create trigger message_attempts_append_only before update or delete on message_attempts for each row execute function ng_forbid_mutation_unless_purge();
-- consent_log dan message_blocks TIDAK ikut: bukti izin dan opt-out tidak pernah dihapus oleh retensi.

-- Indeks untuk pembersih harian (kueri lintas toko berdasarkan umur).
create index audit_log_at on audit_log (at);
create index event_inbox_received_at on event_inbox (received_at);

-- Kontak yang datanya sudah dihapus atau disamarkan atas permintaan. Baris tetap ada agar order, angka keuangan dan bukti
-- izin tetap tersambung; nama, identitas dan teks bebas dikosongkan.
alter table contacts add column erased_at timestamptz;

-- Catatan permintaan subjek data (koreksi atau hapus). Hanya hitungan dan alasan; tanpa nilai data pribadi.
create table data_subject_requests (
  id         uuid primary key default gen_random_uuid(),
  store_id   uuid not null references stores (id),
  contact_id uuid not null,
  kind       text not null check (kind in ('erase', 'correct')),
  reason     text not null check (length(btrim(reason)) between 10 and 500),
  actor_id   uuid references users (id),
  summary    jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  foreign key (store_id, contact_id) references contacts (store_id, id)
);
create index data_subject_requests_store on data_subject_requests (store_id, created_at desc);
create trigger data_subject_requests_append_only before update or delete on data_subject_requests for each row execute function ng_forbid_mutation();
