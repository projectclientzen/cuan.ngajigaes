-- Fase A1 · alur rekonsiliasi Meta 7 hari tutup (H02, U25). Melengkapi ad_reconciliations (0401), tanpa mengubah migrasi lama.
-- Aturan integritas dipaksa di basis data: cocok hanya tanpa selisih, reviewer berbeda dari pembuat, bukti tanpa isi panjang.
alter table ad_reconciliations
  add column created_by           uuid references users (id),
  add column expected_impressions bigint check (expected_impressions >= 0),
  add column expected_link_clicks bigint check (expected_link_clicks >= 0),
  add column actual_impressions   bigint check (actual_impressions >= 0),
  add column actual_link_clicks   bigint check (actual_link_clicks >= 0),
  add column actual_hash          text,                       -- sidik jari baris ad_insights saat dibandingkan; tinjauan menolak bila data berubah
  add column input_kind           text not null default 'totals' check (input_kind in ('totals', 'csv')),
  add column file_sha256          text,                       -- hash berkas ekspor Ads Manager (bukan isinya)
  add column row_count            int not null default 0 check (row_count >= 0),
  add column discrepancy_count    int not null default 0 check (discrepancy_count >= 0),
  add column review_note          text check (review_note is null or length(review_note) <= 300);

alter table ad_reconciliations
  add constraint ad_reconciliations_matched_clean check (status <> 'matched' or discrepancy_count = 0),
  add constraint ad_reconciliations_four_eyes check (status <> 'matched' or created_by is null or reviewer_id is distinct from created_by),
  add constraint ad_reconciliations_evidence_len check (evidence_ref is null or length(evidence_ref) between 3 and 200),
  add constraint ad_reconciliations_seven_days check (ends_on - starts_on = 6);

create index ad_reconciliations_latest on ad_reconciliations (account_id, ends_on desc, created_at desc);
