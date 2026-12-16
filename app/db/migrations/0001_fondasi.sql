-- 0001 · Fungsi bersama. Tidak ada tabel. Lihat eksekusi/P2-DESAIN.md.
-- Aturan: waktu timestamptz (UTC), uang bigint rupiah, ID eksternal text, tanggal bisnis WIB.

create function ng_set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- Tabel append-only (audit, bukti izin): tolak UPDATE dan DELETE.
create function ng_forbid_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'Tabel % bersifat append-only (% ditolak)', tg_table_name, tg_op
    using errcode = '55000';
end $$;
