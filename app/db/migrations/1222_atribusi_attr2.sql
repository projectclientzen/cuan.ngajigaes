-- 1222 · Atribusi attr-2 (keputusan pemilik 24 Des 2026): UTM checkout yang menunjuk satu iklan mendapat kredit.
-- match_by: dasar pencocokan iklan jejak Scalev ('name' ditampilkan sebagai "cocok nama"; null = belum/tidak cocok atau data lama ber-ID).
-- fbclid: disimpan untuk audit saja; tanpa waktu klik, jadi bukan click_ref dan tidak memberi kredit.
alter table touches add column match_by text check (match_by in ('id', 'name'));
alter table touches add column fbclid text;
-- Kunci UTM yang berasal dari query event_source_url (webhook); bidang utm_* dari detail order selalu menang atasnya.
alter table touches add column utm_url text[] not null default '{}';
