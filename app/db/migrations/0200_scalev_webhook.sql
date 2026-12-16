-- 0200 · Webhook Scalev (agen B). Rentang 0200-0299 dipakai Scalev/rekonsiliasi.
--
-- Koneksi simulasi boleh memiliki referensi rahasia webhook (bukan nilai rahasia). Tanpa ini, uji
-- tanda tangan di mode test hanya bisa memakai rahasia yang tertanam di kode. API key (secret_ref)
-- tetap dilarang di simulasi, jadi konektor baca tidak mungkin tersambung ke penyedia asli.
do $$
declare
  c record;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'connections'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) like '%webhook_secret_ref IS NULL%'
  loop
    execute format('alter table connections drop constraint %I', c.conname);
  end loop;
end $$;

alter table connections
  add constraint connections_simulation_no_api_key check (mode = 'live' or secret_ref is null);

-- Antrean pemeriksaan: event yang sudah diterapkan tetapi statusnya konflik atau belum pasti.
-- (Dicatat di event_inbox.last_error; indeks bantu untuk laporan operasional.)
create index event_inbox_applied_note on event_inbox (store_id, received_at desc)
  where state = 'applied' and last_error is not null;
-- Latensi terima -> terapkan (uji U15): urutkan menurut applied_at per toko.
create index event_inbox_applied_at on event_inbox (store_id, applied_at) where applied_at is not null;
