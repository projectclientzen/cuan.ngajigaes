-- 1170 · Koneksi diatur dari Pengaturan (rentang 1170-1179).
-- enabled: koneksi bisa dimatikan tanpa dihapus (webhook, rekonsiliasi, katalog dan audit pixel melewatinya).
alter table connections add column enabled boolean not null default true;
-- result: hitungan rekonsiliasi order per run (baru/berubah/sama/selisih/gagal). Null = run lama atau jenis lain.
alter table sync_runs add column result jsonb;
