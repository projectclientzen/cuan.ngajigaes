-- 0800 · P7 Saran iklan: parameter aturan berversi dan catatan keputusan internal (ERD 8: rules, suggestions, decisions).
-- Keduanya append-only. Keputusan hanya mencatat; tidak ada kolom atau jalur yang mengubah platform iklan.

create table ad_rule_versions (
  id          uuid primary key default gen_random_uuid(),
  store_id    uuid not null references stores (id),
  version     int not null check (version >= 1),
  -- Parameter ambang (divalidasi aplikasi dengan skema yang sama dengan mesin saran). Nama versi aturan ada di params.version.
  params      jsonb not null check (jsonb_typeof(params) = 'object'),
  reason      text check (reason is null or length(reason) <= 300),
  created_by  uuid references users (id),
  created_at  timestamptz not null default now(),
  unique (store_id, version)
);
create trigger ad_rule_versions_append_only before update or delete on ad_rule_versions
  for each row execute function ng_forbid_mutation();

create table ad_decisions (
  id             uuid primary key default gen_random_uuid(),
  store_id       uuid not null references stores (id),
  ad_id          uuid references ads (id),
  ad_label       text not null check (ad_label ~ '^AD-[0-9]{3}$'),
  -- Saran yang dijawab (snapshot saat keputusan dicatat). Boleh kosong bila keputusan dicatat tanpa saran.
  suggestion_key text,
  suggestion     jsonb,
  rule_version   text,
  choice         text not null check (choice in ('approve', 'reject', 'defer')),
  reason         text not null check (length(reason) between 3 and 300),
  pic_id         uuid references users (id),
  review_at      date,
  -- Keputusan berbeda dari perubahan yang sudah dilaksanakan manual di platform. Diisi lewat catatan baru, bukan pembaruan.
  applied        boolean not null default false,
  applied_note   text check (applied_note is null or length(applied_note) <= 300),
  decided_by     uuid not null references users (id),
  decided_at     timestamptz not null default now(),
  idem_key       text not null check (idem_key ~ '^[A-Za-z0-9._:-]{8,128}$'),
  payload_hash   text not null,
  check (applied = false or choice = 'approve')
);
create unique index ad_decisions_idem on ad_decisions (store_id, decided_by, idem_key);
create index ad_decisions_ad on ad_decisions (store_id, ad_label, decided_at desc);
create trigger ad_decisions_append_only before update or delete on ad_decisions
  for each row execute function ng_forbid_mutation();
