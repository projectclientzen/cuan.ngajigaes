-- 1230 · Perangkat tepercaya: login dari browser itu cukup sandi selama 30 hari (keputusan MZ 24 Des 2026).
-- Token acak hanya ada di cookie; di sini disimpan sha256-nya.
create table trusted_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  label text not null check (char_length(label) <= 80),
  created_at timestamptz not null,
  last_used_at timestamptz,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  check (expires_at > created_at and expires_at <= created_at + interval '30 days')
);
create index trusted_devices_aktif on trusted_devices (user_id) where revoked_at is null;

-- Sesi yang masuk tanpa kode: gerbang pemilik (R-48) terbuka, tetapi mfa_verified_at tetap kosong
-- sehingga aksi sensitif selalu meminta kode.
alter table auth_sessions add column trusted_device_id uuid references trusted_devices (id) on delete set null;

-- Pencabutan otomatis di basis data, supaya semua jalur tercakup: ganti sandi (web dan CLI), penonaktifan pengguna
-- (termasuk SQL manual operator) dan reset authenticator.
create function ng_revoke_trusted_devices() returns trigger language plpgsql as $$
begin
  if tg_table_name = 'users' then
    update trusted_devices set revoked_at = now() where user_id = new.id and revoked_at is null;
  else
    update trusted_devices set revoked_at = now() where user_id = old.user_id and revoked_at is null;
  end if;
  return null;
end $$;

create trigger users_cabut_perangkat after update of password_hash, active on users
  for each row when (old.password_hash is distinct from new.password_hash or (old.active and not new.active))
  execute function ng_revoke_trusted_devices();
create trigger user_mfa_cabut_perangkat after delete on user_mfa
  for each row execute function ng_revoke_trusted_devices();

-- Baris tidak pernah dihapus aplikasi (cabut = revoked_at), jadi DELETE dicabut. Dibungkus karena
-- ng_apply_role_grants() memberi ulang DML semua tabel tiap sesudah migrasi dan pemulihan.
alter function ng_apply_role_grants() rename to ng_apply_role_grants_dasar;
create function ng_apply_role_grants() returns void language plpgsql as $f$
begin
  perform ng_apply_role_grants_dasar();
  revoke delete on trusted_devices from ngajigaes_app;
end $f$;
select ng_apply_role_grants();
