-- 0504 · Kunci idempotensi aktivasi versi (klik ganda atau ulang setelah koneksi putus tidak mengaktifkan dua kali).
alter table workflows add column activation_key text;
create unique index workflows_activation_key on workflows (pipeline_id, activation_key) where activation_key is not null;
