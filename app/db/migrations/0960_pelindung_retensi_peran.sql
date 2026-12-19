-- 0960 · Pengetatan pelindung retensi (KEAMANAN M1). Migrasi 0921 dan 0922 tidak diubah.
--
-- Masalah: 0921 mengizinkan DELETE pada audit_log, message_events dan message_attempts bila `ng.retention_purge` = 'on', dan 0922
-- mengizinkan pengosongan stage_history.reason bila `ng.privacy_scrub` = 'on'. Keduanya bendera set_config yang bisa dinyalakan
-- sesi mana pun (termasuk lewat celah SQL di aplikasi).
--
-- Perbaikan: bendera dihapus. Pelindung kini memeriksa PERAN YANG BERLAKU (current_user), bukan setelan sesi:
--   * ng_purge_owner  : peran NOLOGIN pemilik fungsi pembersih. Satu-satunya yang boleh DELETE tiga tabel append-only dan
--                       mengosongkan stage_history.reason. Tidak ada peran aplikasi yang menjadi anggotanya.
--   * ng_purge_runner : peran NOLOGIN yang hanya memegang EXECUTE atas fungsi pembersih. Beri ke peran login worker saja
--                       (GRANT ng_purge_runner TO <peran_worker>). Tidak bisa SET ROLE ke ng_purge_owner.
-- Fungsi SECURITY DEFINER membatasi apa yang bisa dihapus (predikat yang sama dengan pembersih di aplikasi), jadi runner tidak
-- bisa menghapus baris sembarang. consent_log dan message_blocks tidak disentuh fungsi apa pun.
-- Batas: superuser PostgreSQL dan anggota ng_purge_owner tetap bisa melewati pelindung. Peran aplikasi di staging/produksi
-- tidak boleh superuser dan tidak boleh anggota ng_purge_owner (lihat eksekusi/KEAMANAN.md).

do $$
begin
  begin
    create role ng_purge_owner nologin nosuperuser nocreatedb nocreaterole noinherit;
  exception when duplicate_object or unique_violation then null;
  end;
  begin
    create role ng_purge_runner nologin nosuperuser nocreatedb nocreaterole noinherit;
  exception when duplicate_object or unique_violation then null;
  end;
end $$;

grant usage on schema public to ng_purge_owner;
grant select, delete on audit_log to ng_purge_owner;
grant select, delete on message_events to ng_purge_owner;
grant select, delete on message_attempts to ng_purge_owner;
grant select, delete on messages to ng_purge_owner;
grant update (evidence_event_id, status, block_code) on messages to ng_purge_owner;
grant select on deals to ng_purge_owner;
grant select on stage_history to ng_purge_owner;
grant update (reason) on stage_history to ng_purge_owner;

-- Pelindung append-only: DELETE hanya oleh pemilik fungsi pembersih. Bendera set_config tidak lagi dibaca.
create or replace function ng_forbid_mutation_unless_purge() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' and current_user = 'ng_purge_owner' then
    return old;
  end if;
  raise exception 'Tabel % bersifat append-only (% ditolak)', tg_table_name, tg_op
    using errcode = '55000';
end $$;

-- stage_history: UPDATE hanya oleh pemilik fungsi pembersih dan hanya kolom reason yang berubah.
create or replace function ng_stage_history_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE'
     and current_user = 'ng_purge_owner'
     and (to_jsonb(new) - 'reason') = (to_jsonb(old) - 'reason') then
    return new;
  end if;
  raise exception 'Tabel % bersifat append-only (% ditolak)', tg_table_name, tg_op
    using errcode = '55000';
end $$;

-- Temuan tinjauan: message_blocks (bukti STOP/opt-out, "tidak dihapus" di 0700) tidak punya pelindung di basis data, hanya kebiasaan
-- aplikasi. Aplikasi hanya INSERT ... ON CONFLICT DO NOTHING dan SELECT, jadi UPDATE/DELETE per baris ditutup di sini.
-- (TRUNCATE tidak dijaga trigger baris; peran aplikasi staging/produksi tidak boleh memegang hak TRUNCATE.)
create trigger message_blocks_append_only before update or delete on message_blocks for each row execute function ng_forbid_mutation();

-- Pembersih log audit: baris lebih tua dari cutoff, kecuali entitas retensi dan privasi (jejak pembersih itu sendiri).
create function ng_purge_audit_log(p_cutoff timestamptz, p_limit integer default 5000) returns bigint
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  n bigint;
begin
  if p_cutoff is null or p_limit is null or p_limit < 1 or p_limit > 5000 then
    raise exception 'argumen pembersih audit tidak valid' using errcode = '22023';
  end if;
  delete from audit_log
   where id in (select id from audit_log where at < p_cutoff and entity not in ('privacy', 'retention') order by at limit p_limit);
  get diagnostics n = row_count;
  return n;
end $$;

-- Pembersih riwayat pesan: pesan keluar berstatus akhir yang lebih tua dari cutoff dan tanpa bukti STOP, beserta percobaan dan
-- buktinya. Urutan sama dengan pembersih lama: percobaan, putus rujukan bukti, bukti, pesan.
create function ng_purge_messages(p_cutoff timestamptz, p_limit integer default 5000) returns bigint
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  ids uuid[];
begin
  if p_cutoff is null or p_limit is null or p_limit < 1 or p_limit > 5000 then
    raise exception 'argumen pembersih pesan tidak valid' using errcode = '22023';
  end if;
  select coalesce(array_agg(s.id), '{}'::uuid[]) into ids
    from (select m.id from messages m
           where m.status in ('delivered', 'read', 'replied', 'blocked', 'failed', 'cancelled')
             and m.updated_at < p_cutoff
             and not exists (select 1 from message_events e where e.message_id = m.id and e.kind = 'stop_keyword')
           order by m.updated_at
           limit p_limit) s;
  if cardinality(ids) = 0 then
    return 0;
  end if;
  delete from message_attempts where message_id = any(ids);
  update messages set evidence_event_id = null, status = 'accepted', block_code = null where id = any(ids);
  delete from message_events where message_id = any(ids);
  delete from messages where id = any(ids);
  return cardinality(ids);
end $$;

-- Penghapusan data pelanggan: kosongkan teks bebas `reason` pada riwayat tahap milik satu kontak.
create function ng_scrub_stage_history_reason(p_store_id uuid, p_contact_id uuid) returns bigint
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  n bigint;
begin
  if p_store_id is null or p_contact_id is null then
    raise exception 'argumen penyamaran tidak valid' using errcode = '22023';
  end if;
  update stage_history set reason = null
   where store_id = p_store_id and reason is not null
     and deal_id in (select d.id from deals d where d.store_id = p_store_id and d.contact_id = p_contact_id);
  get diagnostics n = row_count;
  return n;
end $$;

-- EXECUTE hanya untuk ng_purge_runner (dicabut dari PUBLIC). Dilakukan sebelum pindah pemilik agar peran biasa masih berwenang.
revoke all on function ng_purge_audit_log(timestamptz, integer) from public;
revoke all on function ng_purge_messages(timestamptz, integer) from public;
revoke all on function ng_scrub_stage_history_reason(uuid, uuid) from public;
grant execute on function ng_purge_audit_log(timestamptz, integer) to ng_purge_runner;
grant execute on function ng_purge_messages(timestamptz, integer) to ng_purge_runner;
grant execute on function ng_scrub_stage_history_reason(uuid, uuid) to ng_purge_runner;

-- Pindahkan kepemilikan ke ng_purge_owner. Superuser boleh langsung; peran biasa butuh keanggotaan sementara dalam transaksi ini
-- (dicabut lagi). Peran yang menjalankan migrasi (bukan superuser) menjadi anggota ng_purge_runner agar worker satu-peran tetap jalan;
-- di staging/produksi beri keanggotaan itu ke peran worker dan cabut dari peran web bila dipisah.
do $$
declare
  is_super boolean := (select rolsuper from pg_roles where rolname = current_user);
begin
  if not is_super then
    execute format('grant ng_purge_owner to %I', current_user);
  end if;
  alter function ng_purge_audit_log(timestamptz, integer) owner to ng_purge_owner;
  alter function ng_purge_messages(timestamptz, integer) owner to ng_purge_owner;
  alter function ng_scrub_stage_history_reason(uuid, uuid) owner to ng_purge_owner;
  if not is_super then
    execute format('revoke ng_purge_owner from %I', current_user);
    execute format('grant ng_purge_runner to %I', current_user);
  end if;
end $$;
