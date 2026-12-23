-- 1111 · Klaim pembelian menurut Meta (atribusi) per iklan per hari. null = belum diambil, bukan nol.
alter table ad_insights
  add column purchases      bigint check (purchases >= 0),
  add column purchase_value numeric(20, 4) check (purchase_value >= 0);
alter table ad_insight_staging
  add column purchases      bigint check (purchases >= 0),
  add column purchase_value numeric(20, 4) check (purchase_value >= 0);
