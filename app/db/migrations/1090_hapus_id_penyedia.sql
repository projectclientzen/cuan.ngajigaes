-- 1090 · Celah rendah WooWa.
-- R-33: hapus data pelanggan juga mengosongkan ID pesan dari penyedia (bentuknya belum diketahui, bisa memuat nomor), termasuk
-- yang tertulis di kunci event. message_events tetap append-only: hanya fungsi pembersih yang boleh mengubah dua kolom itu.
-- R-34: nomor uji internal kini disimpan terenkripsi oleh aplikasi. Nomor polos yang sudah ada tidak bisa dienkripsi dari SQL,
-- jadi dibuang; pemilik mengisinya lagi di Pengaturan.

update woowa_policy set config = jsonb_set(config, '{internalNumbers}', '[]'::jsonb) where config ? 'internalNumbers';

drop trigger message_events_append_only on message_events;
update messages m set provider_ref = null from contacts c where c.id = m.contact_id and c.erased_at is not null and m.provider_ref is not null;
update message_events e set provider_ref = null, event_key = 'erased:' || e.id
  from messages m join contacts c on c.id = m.contact_id
 where m.id = e.message_id and c.erased_at is not null;

create function ng_message_events_guard() returns trigger
language plpgsql as $$
begin
  if current_user = 'ng_purge_owner' then
    if tg_op = 'DELETE' then
      return old;
    end if;
    if (to_jsonb(new) - 'provider_ref' - 'event_key') = (to_jsonb(old) - 'provider_ref' - 'event_key') then
      return new;
    end if;
  end if;
  raise exception 'Tabel % bersifat append-only (% ditolak)', tg_table_name, tg_op using errcode = '55000';
end $$;
create trigger message_events_append_only before update or delete on message_events for each row execute function ng_message_events_guard();

-- Tulisan yang datang sesudah penghapusan (pesan yang saat itu sedang dikirim) tidak boleh mengisi ID-nya lagi.
create function ng_messages_erased_ref() returns trigger
language plpgsql as $$
begin
  if new.provider_ref is not null and exists (select 1 from contacts where id = new.contact_id and erased_at is not null) then
    new.provider_ref := null;
  end if;
  return new;
end $$;
create trigger messages_erased_ref before insert or update of provider_ref on messages for each row execute function ng_messages_erased_ref();

create function ng_message_events_erased_ref() returns trigger
language plpgsql as $$
begin
  if exists (select 1 from messages m join contacts c on c.id = m.contact_id where m.id = new.message_id and c.erased_at is not null) then
    new.provider_ref := null;
    new.event_key := 'erased:' || new.id;
  end if;
  return new;
end $$;
create trigger message_events_erased_ref before insert on message_events for each row execute function ng_message_events_erased_ref();

create function ng_scrub_provider_ref(p_store_id uuid, p_contact_id uuid) returns bigint
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  n bigint;
begin
  if p_store_id is null or p_contact_id is null then
    raise exception 'argumen penyamaran tidak valid' using errcode = '22023';
  end if;
  update message_events set provider_ref = null, event_key = 'erased:' || id
   where store_id = p_store_id
     and message_id in (select m.id from messages m where m.store_id = p_store_id and m.contact_id = p_contact_id);
  get diagnostics n = row_count;
  return n;
end $$;

grant update (provider_ref, event_key) on message_events to ng_purge_owner;
revoke all on function ng_scrub_provider_ref(uuid, uuid) from public;
grant execute on function ng_scrub_provider_ref(uuid, uuid) to ng_purge_runner;

do $$
declare
  is_super boolean := (select rolsuper from pg_roles where rolname = current_user);
begin
  if not is_super then
    execute format('grant ng_purge_owner to %I', current_user);
  end if;
  alter function ng_scrub_provider_ref(uuid, uuid) owner to ng_purge_owner;
  if not is_super then
    execute format('revoke ng_purge_owner from %I', current_user);
  end if;
end $$;
