-- 1270 · Callback status pesan keluar WooWa (`results.ack`) dicatat sebagai 'ack', bukan 'unrecognized'.
alter table woowa_inbound drop constraint woowa_inbound_outcome_check;
alter table woowa_inbound add constraint woowa_inbound_outcome_check check (outcome in ('stop', 'reply', 'unknown_number', 'ignored', 'ack', 'unrecognized'));
