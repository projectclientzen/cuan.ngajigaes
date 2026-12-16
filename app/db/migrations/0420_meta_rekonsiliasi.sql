-- 0420 · Rekonsiliasi Meta Ads (H02): satu baris per akun dan rentang; pemilik meninjau matched/mismatch.
-- Tanpa unique constraint ini, upsert "satu rekonsiliasi per akun+rentang" tidak dapat dijamin atomik (ERD 11.3).
create unique index ad_reconciliations_one_per_window
  on ad_reconciliations (account_id, starts_on, ends_on);
