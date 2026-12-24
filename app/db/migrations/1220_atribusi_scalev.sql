-- 1220 · Jejak dari order Scalev. Satu jejak per order supaya webhook berulang dan tarik ulang tidak menggandakan.

alter table touches add column origin text;
create unique index touches_scalev_order on touches (order_id) where origin = 'scalev';
