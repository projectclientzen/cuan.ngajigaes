-- Operator tunggal (keputusan pemilik 23 Des 2026): pembuat boleh menyatakan "cocok" sendiri hanya bila tidak ada peninjau
-- aktif lain. Aplikasi yang menentukan syaratnya dan menandai baris; tanpa tanda itu basis data tetap menegakkan empat mata.
alter table ad_reconciliations add column self_review boolean not null default false;
alter table ad_reconciliations drop constraint ad_reconciliations_four_eyes;
alter table ad_reconciliations add constraint ad_reconciliations_four_eyes
  check (status <> 'matched' or created_by is null or reviewer_id is distinct from created_by or self_review);
