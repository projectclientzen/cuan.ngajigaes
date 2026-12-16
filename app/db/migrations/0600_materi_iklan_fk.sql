-- 0600 · Sambungan P3-P4: materi eksperimen mengacu iklan Meta (tabel ads, 0400) dengan kunci asing.
-- ad_ref ("AD-001") tetap ID tampilan API. Urutannya turunan dari daftar iklan toko dan bisa bergeser bila iklan baru
-- masuk, sehingga identitas yang tahan lama adalah ad_id. Keduanya diisi saat menulis; saat membaca, ad_id yang menang.

alter table experiment_materials add column ad_id uuid references ads (id);
create index experiment_materials_ad_id on experiment_materials (store_id, ad_id) where ad_id is not null;

-- Satu iklan hanya untuk satu eksperimen terbuka per toko. Kunci banding: ad_id bila ada, selain itu ad_ref lama.
create or replace function ng_experiment_ad_exclusive() returns trigger
language plpgsql as $$
declare
  me_status text;
  k text := coalesce(new.ad_id::text, new.ad_ref);
begin
  if k is null then return new; end if;
  select status into me_status from experiments where id = new.experiment_id;
  if me_status in ('running', 'paused') and exists (
    select 1 from experiment_materials m join experiments e on e.id = m.experiment_id
     where m.store_id = new.store_id and coalesce(m.ad_id::text, m.ad_ref) = k and m.experiment_id <> new.experiment_id
       and e.status in ('running', 'paused')
  ) then
    raise exception 'Iklan % sudah menjadi materi eksperimen terbuka lain', coalesce(new.ad_ref, new.ad_id::text) using errcode = '23P01';
  end if;
  return new;
end $$;

create or replace function ng_experiment_open_exclusive() returns trigger
language plpgsql as $$
begin
  if new.status in ('running', 'paused') and old.status not in ('running', 'paused') and exists (
    select 1 from experiment_materials mine
      join experiment_materials o on o.store_id = mine.store_id
       and coalesce(o.ad_id::text, o.ad_ref) = coalesce(mine.ad_id::text, mine.ad_ref) and o.experiment_id <> mine.experiment_id
      join experiments e on e.id = o.experiment_id and e.status in ('running', 'paused')
     where mine.experiment_id = new.id and coalesce(mine.ad_id::text, mine.ad_ref) is not null
  ) then
    raise exception 'Materi eksperimen % memakai iklan yang sudah dipakai eksperimen terbuka lain', new.code using errcode = '23P01';
  end if;
  return new;
end $$;

-- Hubungkan baris lama yang baru punya ad_ref ke iklan nyata: urutan natural ad_ext per toko (aturan yang sama dengan
-- ID iklan API). Hanya mengisi ad_id yang kosong dan hanya bila iklannya ada. Dipanggil di bawah dan oleh seed uji
-- (iklan seed baru masuk lewat jalur sinkron setelah materi).
create function ng_link_material_ads() returns int
language sql as $$
  with ranked as (
    select r.store_id, r.id,
           row_number() over (partition by r.store_id order by length(r.ad_ext), r.ad_ext) as n
      from (select distinct l.store_id, a.id, a.ad_ext
              from ads a join ad_store_links l on l.account_id = a.account_id) r
  ), upd as (
    update experiment_materials m set ad_id = ranked.id
      from ranked
     where m.ad_id is null and m.ad_ref ~ '^AD-[0-9]{3}$' and ranked.store_id = m.store_id
       and ranked.n = substring(m.ad_ref from 4)::int
    returning 1
  )
  select count(*)::int from upd
$$;

select ng_link_material_ads();
