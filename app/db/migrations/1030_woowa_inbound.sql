-- 1030 · Event webhook masuk WooWa. Webhook tidak bertanda tangan; yang disimpan hanya BENTUK payload (kunci dan jenis/panjang
-- nilai), tanpa nomor dan tanpa isi pesan. Kunci event unik: pengiriman ulang penyedia tidak diproses dua kali.
create table woowa_inbound (
  event_key   text primary key check (length(event_key) between 1 and 100),
  outcome     text not null check (outcome in ('stop', 'reply', 'unknown_number', 'ignored', 'unrecognized')),
  shape       jsonb not null,
  received_at timestamptz not null default now()
);
create index woowa_inbound_time on woowa_inbound (received_at);
