-- 0990 · Peran per toko (PRD 02: satu orang boleh memegang beberapa peran; akses berlaku per toko).
-- access_grants.roles = peran pengguna di toko itu (gabungan seluruh baris user+toko). users.roles tetap menjadi batas atas:
-- aplikasi memakai irisan keduanya, sehingga peran yang dicabut dari akun langsung hilang di semua toko.
alter table access_grants add column roles text[];
update access_grants g set roles = u.roles from users u where u.id = g.user_id;
alter table access_grants
  alter column roles set not null,
  add constraint access_grants_roles_check check (
    cardinality(roles) > 0 and roles <@ array['owner', 'marketing', 'cs', 'finance', 'viewer']::text[]
  );

-- Grant tanpa peran eksplisit mewarisi peran akun saat dibuat (perilaku lama).
create function ng_grant_default_roles() returns trigger language plpgsql as $$
begin
  if new.roles is null then
    select u.roles into new.roles from users u where u.id = new.user_id;
  end if;
  return new;
end $$;
create trigger access_grants_default_roles before insert on access_grants for each row execute function ng_grant_default_roles();
