-- Sandi sementara (aktivasi:atur-sandi --sementara): berlaku 24 jam, satu kali masuk, wajib diganti.
alter table users
  add column password_must_change boolean not null default false,
  add column temp_password_expires_at timestamptz,
  add column temp_password_used_at timestamptz,
  add constraint users_sandi_sementara_konsisten check (password_must_change = (temp_password_expires_at is not null)),
  add constraint users_sandi_sementara_terpakai check (temp_password_used_at is null or password_must_change);
