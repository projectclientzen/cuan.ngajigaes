-- 0002 · Toko, pengguna dan tabel teknis autentikasi (ERD 1).

create table stores (
  id          uuid primary key default gen_random_uuid(),
  -- kode stabil dan terbaca (dipakai sesi, API, SSE sebagai store_id); FK internal memakai id.
  code        text not null unique check (code ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  external_id text unique,                    -- ID toko di Scalev (string)
  name        text not null,
  currency    text not null default 'IDR' check (currency ~ '^[A-Z]{3}$'),
  timezone    text not null default 'Asia/Jakarta',
  status      text not null default 'active' check (status in ('active', 'archived')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create trigger stores_updated before update on stores for each row execute function ng_set_updated_at();

create table users (
  id            uuid primary key default gen_random_uuid(),
  login         text not null check (login = lower(login) and length(login) between 3 and 120),
  display_name  text not null,
  initials      text not null default '',
  -- peran global; elemen pertama = peran utama sesi. Cakupan toko/produk ada di access_grants.
  roles         text[] not null check (
                  cardinality(roles) > 0
                  and roles <@ array['owner', 'marketing', 'cs', 'finance', 'viewer']::text[]
                ),
  -- format: scrypt$N$r$p$saltB64$hashB64 (src/server/db/password.ts). Kosong = tidak bisa masuk dengan sandi.
  password_hash text,
  active        boolean not null default true,
  mfa_required  boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index users_login_key on users (login);
create trigger users_updated before update on users for each row execute function ng_set_updated_at();

-- Rahasia TOTP disimpan terenkripsi (kunci di server), bukan nilai mentah.
create table user_mfa (
  user_id         uuid primary key references users (id) on delete cascade,
  secret_enc      text not null,
  enrolled_at     timestamptz not null default now(),
  last_used_step  bigint,
  recovery_hashes text[] not null default '{}'
);

-- Sesi sisi server (dapat dicabut). Cookie iron-session hanya membawa id sesi ini.
create table auth_sessions (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references users (id) on delete cascade,
  store_id        uuid references stores (id) on delete set null,
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null,
  last_seen_at    timestamptz not null default now(),
  mfa_verified_at timestamptz,
  revoked_at      timestamptz,
  ip_hash         text,
  user_agent_hash text,
  check (expires_at > created_at)
);
create index auth_sessions_user_active on auth_sessions (user_id) where revoked_at is null;
create index auth_sessions_expiry on auth_sessions (expires_at);

-- Pembatas laju (login). bucket = "login:<hash ip>" atau "login:<hash akun>".
create table auth_attempts (
  bucket       text primary key,
  window_start timestamptz not null default now(),
  attempts     int not null default 0 check (attempts >= 0),
  blocked_until timestamptz
);
