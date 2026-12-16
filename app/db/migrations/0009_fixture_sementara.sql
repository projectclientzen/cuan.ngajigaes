-- 0009 · Fixture sementara per toko untuk data yang tabelnya baru ada di P3-P5.
-- Isi: ads, insights, tasks, finance_params, goal_base, ad_budget, pipeline_count, order_ad.
-- Hanya dibaca repository pada APP_MODE demo/test (bukan live). Dihapus bertahap
-- saat tabel aslinya hadir (P3 keuangan/target, P4 iklan, P5 tugas/pipeline).

create table sim_fixtures (
  store_id uuid not null references stores (id) on delete cascade,
  kind     text not null check (kind in ('ads', 'insights', 'tasks', 'finance_params', 'goal_base', 'ad_budget', 'pipeline_count', 'order_ad')),
  payload  jsonb not null,
  primary key (store_id, kind)
);
