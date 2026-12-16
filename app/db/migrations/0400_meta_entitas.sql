-- 0400 · Meta Ads: akun, kampanye, ad set, iklan dan pemetaan produk (ERD 6, 8, 11.1). Hanya baca; tidak ada tabel yang memuat rahasia.
-- Nomor 0400–0499 dipesan untuk P4 (Meta baca saja).

-- Koneksi Meta wajib berprovider 'meta'. Dijaga trigger karena connections tidak punya unique(id, provider).
create function ng_check_meta_connection() returns trigger
language plpgsql as $$
begin
  if not exists (select 1 from connections c where c.id = new.connection_id and c.provider = 'meta') then
    raise exception 'ad_accounts.connection_id harus koneksi berprovider meta'
      using errcode = '23514';
  end if;
  return new;
end $$;

create table ad_accounts (
  id                      uuid primary key default gen_random_uuid(),
  connection_id           uuid not null references connections (id),
  account_ext             text not null check (account_ext ~ '^[0-9]+$'),   -- digit ID akun, tanpa awalan act_
  name                    text not null,
  timezone_name           text not null check (timezone_name <> ''),
  currency                text not null check (currency ~ '^[A-Z]{3}$'),
  status                  text not null default 'pending_validation'
                          check (status in ('pending_validation', 'ok', 'access_error', 'disabled')),
  access_error            text,                    -- kode galat tanpa token dan tanpa URL utuh
  enabled                 boolean not null default true,
  last_complete_at        timestamptz,             -- laporan harian berjalan lengkap terakhir diterbitkan (UTC)
  last_period_complete_at timestamptz,             -- waktu terpisah untuk laporan rentang (reach/frequency)
  last_attempt_at         timestamptz,
  last_attempt_status     text check (last_attempt_status in ('succeeded', 'partial', 'failed')),
  last_period_status      text check (last_period_status in ('succeeded', 'partial', 'failed')),
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  unique (account_ext)
);
create trigger ad_accounts_meta_connection before insert or update of connection_id on ad_accounts
  for each row execute function ng_check_meta_connection();
create trigger ad_accounts_updated before update on ad_accounts for each row execute function ng_set_updated_at();

-- ad_store_links membatasi cakupan BACA akun per toko; bukan alokasi uang.
create table ad_store_links (
  id         uuid primary key default gen_random_uuid(),
  account_id uuid not null references ad_accounts (id),
  store_id   uuid not null references stores (id),
  starts_on  date not null,
  ends_on    date,
  check (ends_on is null or ends_on >= starts_on),
  unique (account_id, store_id, starts_on)
);
create index ad_store_links_store on ad_store_links (store_id);

create table ad_campaigns (
  id            uuid primary key default gen_random_uuid(),
  account_id    uuid not null references ad_accounts (id),
  campaign_ext  text not null check (campaign_ext ~ '^[0-9]+$'),
  name          text not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (account_id, campaign_ext),
  unique (account_id, id)
);
create trigger ad_campaigns_updated before update on ad_campaigns for each row execute function ng_set_updated_at();

create table ad_sets (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null,
  campaign_id uuid not null,
  adset_ext   text not null check (adset_ext ~ '^[0-9]+$'),
  name        text not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (account_id, adset_ext),          -- satu ad set tidak boleh punya dua induk dalam satu akun
  unique (account_id, id),
  foreign key (account_id, campaign_id) references ad_campaigns (account_id, id)
);
create trigger ad_sets_updated before update on ad_sets for each row execute function ng_set_updated_at();

-- ID internal iklan stabil walau nama berganti. Status dan pagu boleh kosong bila belum ada sumber konfigurasi.
create table ads (
  id            uuid primary key default gen_random_uuid(),
  account_id    uuid not null,
  adset_id      uuid not null,
  ad_ext        text not null check (ad_ext ~ '^[0-9]+$'),
  name          text not null,
  status        text,
  first_seen_at timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (account_id, ad_ext),
  unique (account_id, id),
  foreign key (account_id, adset_id) references ad_sets (account_id, id)
);
create index ads_adset on ads (adset_id);
create trigger ads_updated before update on ads for each row execute function ng_set_updated_at();

-- Pemetaan iklan -> produk per toko dan rentang tanggal. Jumlah bobot aktif per iklan dan hari maksimal 1.
-- (ERD 8; alokasi harian ad_allocations dikerjakan P3 produk dan membaca tabel ini.)
create table ad_product_rules (
  id          uuid primary key default gen_random_uuid(),
  store_id    uuid not null references stores (id),
  ad_id       uuid not null references ads (id),
  product_id  uuid not null,
  starts_on   date not null,
  ends_on     date,
  share       numeric(6, 5) not null check (share > 0 and share <= 1),
  approved_by uuid references users (id),
  created_at  timestamptz not null default now(),
  check (ends_on is null or ends_on >= starts_on),
  unique (store_id, ad_id, product_id, starts_on),
  foreign key (store_id, product_id) references product_map (store_id, product_id)
);
create index ad_product_rules_ad on ad_product_rules (ad_id, store_id);

create function ng_check_ad_rule_share() returns trigger
language plpgsql as $$
declare
  d date;
  total numeric;
begin
  -- Beban maksimum terjadi pada tanggal mulai salah satu aturan yang beririsan; periksa setiap titik itu.
  for d in
    select new.starts_on
    union
    select r.starts_on from ad_product_rules r
     where r.store_id = new.store_id and r.ad_id = new.ad_id and r.id <> new.id
       and r.starts_on >= new.starts_on and r.starts_on <= coalesce(new.ends_on, 'infinity'::date)
  loop
    select new.share + coalesce(sum(r.share), 0) into total
      from ad_product_rules r
     where r.store_id = new.store_id and r.ad_id = new.ad_id and r.id <> new.id
       and r.starts_on <= d and coalesce(r.ends_on, 'infinity'::date) >= d;
    if total > 1 then
      raise exception 'jumlah bobot aturan iklan melebihi 1 pada %', d using errcode = '23514';
    end if;
  end loop;
  return new;
end $$;
create trigger ad_product_rules_share before insert or update on ad_product_rules
  for each row execute function ng_check_ad_rule_share();
