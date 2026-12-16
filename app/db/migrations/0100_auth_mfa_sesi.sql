-- 0100 · Autentikasi: status pendaftaran MFA, alasan pencabutan sesi, indeks audit.
-- Rentang 0100–0199 milik agen A (auth/akses). Tidak mengubah berkas 0001–0099.

-- Pendaftaran TOTP dua tahap: baris dibuat saat mulai (confirmed_at kosong), terkonfirmasi setelah kode pertama benar.
alter table user_mfa add column confirmed_at timestamptz;
update user_mfa set confirmed_at = enrolled_at;
alter table user_mfa add constraint user_mfa_recovery_max check (cardinality(recovery_hashes) <= 16);

-- Alasan sesi berakhir (logout | rotated | revoked_all | revoked_admin | user_inactive | store_revoked).
alter table auth_sessions add column revoked_reason text;
alter table auth_sessions add constraint auth_sessions_revoked_consistent check ((revoked_at is null) = (revoked_reason is null));

create index audit_log_action_at on audit_log (action, at desc);
create index auth_attempts_blocked on auth_attempts (blocked_until) where blocked_until is not null;
