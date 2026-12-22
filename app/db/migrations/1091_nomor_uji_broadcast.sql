-- 1091 · R-39: nomor uji per broadcast disimpan terenkripsi oleh aplikasi. Nomor polos yang sudah ada tidak bisa dienkripsi dari
-- SQL, jadi dikosongkan; broadcast uji internal yang belum jalan perlu diisi lagi (buat draf baru bila sudah terjadwal).
alter table broadcasts disable trigger broadcasts_lock_content;
update broadcasts set internal_numbers = '{}' where internal_numbers <> '{}';
alter table broadcasts enable trigger broadcasts_lock_content;

-- Hapus data pelanggan harus bisa mengeluarkan nomornya juga dari broadcast yang sudah dijadwalkan. Mengurangi daftar hanya
-- mempersempit penerima, jadi diizinkan; menambah atau mengganti tetap ditolak.
create or replace function ng_broadcast_lock_content() returns trigger language plpgsql as $$
begin
  if old.status in ('scheduled', 'running', 'paused', 'completed')
     and ((new.template_key, new.template_version, new.segment, new.link_url, new.mode, new.version)
          is distinct from (old.template_key, old.template_version, old.segment, old.link_url, old.mode, old.version)
          or not (new.internal_numbers <@ old.internal_numbers)) then
    raise exception 'Isi broadcast yang sudah dijadwalkan tidak dapat diubah' using errcode = '55000';
  end if;
  return new;
end $$;
