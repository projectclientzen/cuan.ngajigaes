-- 0401 · Meta Ads: jendela sinkron, staging, fakta harian per iklan, jangkauan periode, sumber CSV, rekonsiliasi (ERD 6, 8, 11.2–11.3).
-- Uang: numeric(20,4) untuk nominal sumber (pecahan boleh); satuan laporan IDR dibulatkan setelah agregasi (half-up) di lapisan baca.

-- Satu jendela = satu upaya mengambil satu jenis laporan untuk satu akun dan rentang. Status 'published' berarti
-- seluruh halaman lengkap dan sudah diterbitkan dalam satu transaksi.
create table ad_sync_windows (
  id               uuid primary key default gen_random_uuid(),
  account_id       uuid not null references ad_accounts (id),
  source_run_id    uuid not null references sync_runs (id),
  report_kind      text not null check (report_kind in ('daily', 'period', 'reconciliation')),
  starts_on        date not null,
  ends_on          date not null,
  params_hash      text not null,                       -- hash parameter yang disaring (tanpa kredensial dan tanpa kursor)
  source_kind      text not null default 'meta_api' check (source_kind in ('meta_api', 'csv_recovery')),
  status           text not null default 'running'
                   check (status in ('running', 'published', 'partial', 'failed', 'superseded')),
  fetch_started_at timestamptz not null,                -- waktu mulai ekstraksi; menentukan hasil lama yang terlambat
  completed_at     timestamptz,
  published_at     timestamptz,
  page_count       int not null default 0 check (page_count >= 0),
  row_count        int not null default 0 check (row_count >= 0),
  error_code       text,                                -- kode ringkas tanpa rahasia
  check (ends_on >= starts_on),
  unique (source_run_id, account_id, report_kind, starts_on, ends_on, params_hash)
);
create index ad_sync_windows_account on ad_sync_windows (account_id, report_kind, completed_at desc);
create index ad_sync_windows_running on ad_sync_windows (account_id, report_kind) where status = 'running';

-- Area sementara per jendela. Baris baru masuk ke ad_insights hanya setelah semua halaman divalidasi.
create table ad_insight_staging (
  id            bigint generated always as identity primary key,
  window_id     uuid not null references ad_sync_windows (id) on delete cascade,
  page_no       int not null check (page_no > 0),
  campaign_ext  text not null,
  campaign_name text not null,
  adset_ext     text not null,
  adset_name    text not null,
  ad_ext        text not null,
  ad_name       text not null,
  report_date   date not null,
  spend         numeric(20, 4) not null check (spend >= 0),
  impressions   bigint check (impressions >= 0),        -- null = tidak tersedia (bukan nol)
  link_clicks   bigint check (link_clicks >= 0),
  currency      text not null check (currency ~ '^[A-Z]{3}$'),
  unique (window_id, ad_ext, report_date)
);

-- Satu fakta biaya per iklan dan hari akun. Nama, run, mata uang atau nama file tidak membentuk kunci baru.
create table ad_insights (
  id            uuid primary key default gen_random_uuid(),
  account_id    uuid not null,
  ad_id         uuid not null,
  report_date   date not null,                          -- tanggal lokal akun (bukan WIB bila zona berbeda)
  spend         numeric(20, 4) not null check (spend >= 0),
  currency      text not null check (currency ~ '^[A-Z]{3}$'),
  impressions   bigint check (impressions >= 0),
  link_clicks   bigint check (link_clicks >= 0),
  source_kind   text not null default 'meta_api' check (source_kind in ('meta_api', 'csv_recovery')),
  source_run_id uuid references sync_runs (id),
  window_id     uuid references ad_sync_windows (id),
  observed_at   timestamptz not null,                   -- waktu ekstraksi di sumber (UTC)
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (ad_id, report_date),
  foreign key (account_id, ad_id) references ads (account_id, id)
);
create index ad_insights_date on ad_insights (report_date, ad_id);
create index ad_insights_account_date on ad_insights (account_id, report_date);
create trigger ad_insights_updated before update on ad_insights for each row execute function ng_set_updated_at();

-- Selisih untuk diperiksa ulang. Baris yang hilang dari respons baru TIDAK diubah menjadi nol otomatis.
create table ad_insight_discrepancies (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references ad_accounts (id),
  ad_id       uuid references ads (id),
  ad_ext      text,
  report_date date,
  window_id   uuid references ad_sync_windows (id),
  kind        text not null check (kind in ('missing_in_new', 'parent_conflict', 'currency_mismatch')),
  old_spend   numeric(20, 4),
  detail      text,
  status      text not null default 'open' check (status in ('open', 'resolved')),
  flagged_at  timestamptz not null default now(),
  resolved_at timestamptz
);
create index ad_insight_discrepancies_open on ad_insight_discrepancies (account_id, status);
-- Satu selisih terbuka per iklan, hari dan jenis, agar sinkron berulang tidak menumpuk baris.
create unique index ad_insight_discrepancies_open_key
  on ad_insight_discrepancies (account_id, ad_id, report_date, kind) where status = 'open' and ad_id is not null;

-- Reach dan frequency hanya sah untuk tingkat dan rentang yang diambil langsung. Tidak pernah dijumlahkan dari data harian.
create table ad_period_metrics (
  id            uuid primary key default gen_random_uuid(),
  account_id    uuid not null references ad_accounts (id),
  level         text not null check (level in ('account', 'campaign', 'adset', 'ad')),
  entity_ext    text not null check (entity_ext ~ '^[0-9]+$'),
  starts_on     date not null,
  ends_on       date not null,
  filter_hash   text not null,
  reach         bigint check (reach >= 0),
  frequency     numeric(10, 4) check (frequency >= 0),
  source_run_id uuid references sync_runs (id),
  window_id     uuid references ad_sync_windows (id),
  observed_at   timestamptz not null,
  check (ends_on >= starts_on),
  unique (account_id, level, entity_ext, starts_on, ends_on, filter_hash)
);
create index ad_period_metrics_lookup on ad_period_metrics (account_id, level, starts_on, ends_on);

-- Sumber cadangan. CSV hanya untuk jendela yang disetujui pemilik, dengan alasan dan bukti; angka Meta menggantikannya secara atomik.
create table ad_sources (
  id            uuid primary key default gen_random_uuid(),
  account_id    uuid not null references ad_accounts (id),
  source_kind   text not null check (source_kind in ('meta_api', 'csv_recovery')),
  starts_on     date not null,
  ends_on       date not null,
  status        text not null default 'pending_approval'
                check (status in ('pending_approval', 'active', 'superseded', 'rejected')),
  reason        text not null check (length(reason) >= 3),
  evidence_ref  text not null check (evidence_ref <> ''),   -- mis. nama berkas + SHA-256, bukan isinya
  file_sha256   text,
  row_count     int not null default 0,
  requested_by  uuid references users (id),
  approved_by   uuid references users (id),
  approved_at   timestamptz,
  superseded_at timestamptz,
  window_id     uuid references ad_sync_windows (id),
  created_at    timestamptz not null default now(),
  check (ends_on >= starts_on),
  check (status <> 'active' or (approved_by is not null and approved_at is not null))
);
create index ad_sources_account on ad_sources (account_id, status);
-- Impor ulang berkas yang sama tidak membuat sumber kedua.
create unique index ad_sources_file on ad_sources (account_id, file_sha256) where file_sha256 is not null and status <> 'rejected';

-- Hasil perbandingan dengan Ads Manager. Selesai hanya bila ada reviewer dan bukti (ERD 11.3).
create table ad_reconciliations (
  id             uuid primary key default gen_random_uuid(),
  account_id     uuid not null references ad_accounts (id),
  source_run_id  uuid references sync_runs (id),
  starts_on      date not null,
  ends_on        date not null,
  currency       text not null check (currency ~ '^[A-Z]{3}$'),
  expected_spend numeric(20, 4) not null check (expected_spend >= 0),   -- angka Ads Manager (input manusia)
  actual_spend   numeric(20, 4) not null check (actual_spend >= 0),     -- angka tersimpan di aplikasi
  discrepancies  jsonb not null default '[]'::jsonb,
  status         text not null default 'pending_review' check (status in ('pending_review', 'matched', 'mismatch')),
  reviewer_id    uuid references users (id),
  reviewed_at    timestamptz,
  evidence_ref   text,
  created_at     timestamptz not null default now(),
  check (ends_on >= starts_on),
  check (status = 'pending_review' or (reviewer_id is not null and reviewed_at is not null and evidence_ref is not null))
);
create index ad_reconciliations_account on ad_reconciliations (account_id, ends_on);
