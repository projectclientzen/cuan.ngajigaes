-- 1160 · R-01: aplikasi dan worker tidak lagi terhubung sebagai superuser/pemilik skema.
--   ngajigaes_migrate : pemilik skema, satu-satunya yang menjalankan DDL (service `migrate`). Bukan superuser.
--   ngajigaes_app     : web. DML saja; tabel append-only hanya SELECT + INSERT.
--   ngajigaes_worker  : anggota ngajigaes_app + ng_purge_runner (retensi), batas waktu lebih longgar.
-- Tanpa sandi di sini: peran LOGIN tanpa sandi tidak bisa masuk (scram). Sandi dipasang `npm run db:roles` oleh operator,
-- yang juga memindahkan kepemilikan objek lama dari superuser ke ngajigaes_migrate.
-- Peran berlaku se-cluster, hak berlaku per database. Seluruh berkas aman diulang.

do $$
declare
  r text;
begin
  foreach r in array array['ngajigaes_migrate', 'ngajigaes_app', 'ngajigaes_worker'] loop
    begin
      execute format('create role %I login nosuperuser nocreatedb nobypassrls %s', r, case when r = 'ngajigaes_migrate' then 'createrole' else 'nocreaterole' end);
    exception when duplicate_object or unique_violation then null;
    end;
  end loop;
end $$;

-- Batas waktu tingkat peran. Hanya dipasang bila belum ada, jadi penyetelan operator tidak ditimpa.
do $$
declare
  s record;
begin
  for s in
    select * from (values
      ('ngajigaes_app', 'statement_timeout', '30s'),
      ('ngajigaes_app', 'idle_in_transaction_session_timeout', '60s'),
      ('ngajigaes_app', 'lock_timeout', '10s'),
      ('ngajigaes_worker', 'statement_timeout', '5min'),
      ('ngajigaes_worker', 'idle_in_transaction_session_timeout', '5min'),
      ('ngajigaes_worker', 'lock_timeout', '30s')
    ) as v(role, name, val)
  loop
    if not exists (
      select 1 from pg_db_role_setting d join pg_roles r on r.oid = d.setrole
       where r.rolname = s.role and d.setdatabase = 0 and exists (select 1 from unnest(d.setconfig) c where c like s.name || '=%')
    ) then
      begin
        execute format('alter role %I set %I = %L', s.role, s.name, s.val);
      exception when unique_violation or internal_error then null; -- database lain di cluster yang sama memasangnya serentak
      end;
    end if;
  end loop;

  if not pg_has_role('ngajigaes_worker', 'ngajigaes_app', 'member') then
    begin
      grant ngajigaes_app to ngajigaes_worker;
    exception when unique_violation or internal_error then null;
    end;
  end if;
  if not pg_has_role('ngajigaes_worker', 'ng_purge_runner', 'member') then
    begin
      grant ng_purge_runner to ngajigaes_worker;
    exception when unique_violation or internal_error then null;
    end;
  end if;
end $$;

-- Semua hak dalam satu fungsi agar bisa diterapkan lagi: sesudah migrasi baru (runner migrasi) dan sesudah pemulihan
-- backup (pg_restore --no-privileges membuang seluruh GRANT/REVOKE; `npm run db:roles` memanggil fungsi ini).
create function ng_apply_role_grants() returns void language plpgsql as $f$
declare
  me text := current_user;
  is_super boolean := (select rolsuper from pg_roles where rolname = current_user);
  grantor text;
  t regclass;
begin
  revoke create on schema public from public;
  revoke create on schema public from ng_purge_owner;
  execute format('revoke temporary on database %I from public', current_database());
  grant usage on schema public to ngajigaes_app, ng_purge_owner;

  grant select, insert, update, delete on all tables in schema public to ngajigaes_app;
  grant usage, select on all sequences in schema public to ngajigaes_app;
  -- Append-only: dikenali dari fungsi pelindungnya, jadi tabel baru berpelindung ikut tercakup.
  for t in
    select distinct g.tgrelid::regclass from pg_trigger g join pg_proc p on p.oid = g.tgfoid join pg_class c on c.oid = g.tgrelid
     where not g.tgisinternal and c.relnamespace = 'public'::regnamespace
       and p.proname in ('ng_forbid_mutation', 'ng_forbid_mutation_unless_purge', 'ng_message_events_guard', 'ng_stage_history_guard')
  loop
    execute format('revoke update, delete on %s from ngajigaes_app', t);
  end loop;
  revoke insert, update, delete on schema_migrations, agg_cost_gen from ngajigaes_app;

  foreach grantor in array array[me, 'ngajigaes_migrate'] loop
    if is_super or pg_has_role(me, grantor, 'member') then
      execute format('alter default privileges for role %I in schema public grant select, insert, update, delete on tables to ngajigaes_app', grantor);
      execute format('alter default privileges for role %I in schema public grant usage, select on sequences to ngajigaes_app', grantor);
    end if;
  end loop;

  revoke all on function ng_agg_mark(uuid, date) from public;
  revoke all on function ng_agg_mark_order(uuid, uuid, date[]) from public;
  revoke all on function ng_apply_role_grants() from public;

  -- Hak pemilik fungsi pembersih (0960, 1090).
  grant select, delete on audit_log, message_events, message_attempts, messages to ng_purge_owner;
  grant update (evidence_event_id, status, block_code) on messages to ng_purge_owner;
  grant update (provider_ref, event_key) on message_events to ng_purge_owner;
  grant select on deals, stage_history to ng_purge_owner;
  grant update (reason) on stage_history to ng_purge_owner;

  -- EXECUTE fungsi pembersih hanya bisa diatur pemiliknya.
  if not is_super then
    execute format('grant ng_purge_owner to %I', me);
  end if;
  revoke all on function ng_purge_audit_log(timestamptz, integer), ng_purge_messages(timestamptz, integer),
    ng_scrub_stage_history_reason(uuid, uuid), ng_scrub_provider_ref(uuid, uuid) from public;
  grant execute on function ng_purge_audit_log(timestamptz, integer), ng_purge_messages(timestamptz, integer),
    ng_scrub_stage_history_reason(uuid, uuid), ng_scrub_provider_ref(uuid, uuid) to ng_purge_runner;
  -- Web menjalankan "hapus data pelanggan": hanya dua fungsi penyamaran. Penghapusan audit dan riwayat pesan milik worker.
  grant execute on function ng_scrub_stage_history_reason(uuid, uuid), ng_scrub_provider_ref(uuid, uuid) to ngajigaes_app;
  if not is_super then
    execute format('revoke ng_purge_owner from %I', me);
  end if;
end $f$;

select ng_apply_role_grants();
