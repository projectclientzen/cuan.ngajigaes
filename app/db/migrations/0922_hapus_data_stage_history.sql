-- 0922 · Penghapusan data pelanggan atas permintaan (A3): kolom teks bebas `reason` di stage_history boleh dikosongkan.
-- Pelindung append-only tetap berlaku untuk semua kolom lain dan untuk DELETE. UPDATE hanya lolos bila transaksi
-- menyalakan `ng.privacy_scrub` DAN satu-satunya kolom yang berubah adalah `reason`.

create function ng_stage_history_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE'
     and current_setting('ng.privacy_scrub', true) = 'on'
     and (to_jsonb(new) - 'reason') = (to_jsonb(old) - 'reason') then
    return new;
  end if;
  raise exception 'Tabel % bersifat append-only (% ditolak)', tg_table_name, tg_op
    using errcode = '55000';
end $$;

drop trigger stage_history_append_only on stage_history;
create trigger stage_history_append_only before update or delete on stage_history for each row execute function ng_stage_history_guard();
