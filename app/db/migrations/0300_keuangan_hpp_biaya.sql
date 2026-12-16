-- 0300 · P3 Keuangan: HPP berversi, pengeluaran, alokasi biaya ke item, perpindahan dana (ERD 3, 4, 9).
-- Rentang nomor 0300-0349 milik pekerjaan Keuangan. Tidak mengubah migrasi lama; hanya menambah FK dan kunci unik
-- bantu pada tabel P2 agar FK komposit (toko sama) bisa dipakai.

-- ---------------------------------------------------------------------------------------------
-- HPP berversi per produk (ERD 3 cost_versions). Append-only: versi baru menggantikan, versi lama tetap
-- terbaca. Nilai nol sah hanya bila dikonfirmasi eksplisit (PRD 13: "termasuk nilai nol yang dikonfirmasi").
-- ---------------------------------------------------------------------------------------------
create table cost_versions (
  id             uuid primary key default gen_random_uuid(),
  product_id     uuid not null references products (id),
  effective_at   timestamptz not null,
  unit_cost      bigint not null check (unit_cost >= 0),
  zero_confirmed boolean not null default false,
  reason         text,
  approved_by    uuid references users (id),
  created_at     timestamptz not null default now(),
  unique (product_id, effective_at),
  unique (id, product_id),
  check (unit_cost > 0 or zero_confirmed),
  check (unit_cost = 0 or not zero_confirmed)
);
create index cost_versions_lookup on cost_versions (product_id, effective_at desc);
create trigger cost_versions_append_only before update or delete on cost_versions
  for each row execute function ng_forbid_mutation();

-- cost_id pada item sekarang menunjuk versi HPP (kolom sudah ada sejak 0006; hanya FK yang baru).
alter table order_items
  add constraint order_items_cost_fk foreign key (cost_id) references cost_versions (id);

-- Kunci unik bantu untuk FK komposit toko-sama dari tabel baru.
alter table payments add constraint payments_id_store_key unique (id, store_id);
alter table refunds  add constraint refunds_id_store_key  unique (id, store_id);

-- ---------------------------------------------------------------------------------------------
-- Pengeluaran (ERD 4 expenses). Satu biaya dicatat sekali: (store_id, external_ref) unik sehingga
-- biaya yang sama (mis. fee transaksi) tidak bisa masuk dua kali, juga saat pencairan mengacu padanya.
-- Nilai nol dibolehkan sebagai konfirmasi eksplisit "tidak ada biaya" (dibedakan dari belum dicatat).
-- ---------------------------------------------------------------------------------------------
create table expenses (
  id           uuid primary key default gen_random_uuid(),
  store_id     uuid not null references stores (id),
  order_id     uuid,
  product_id   uuid,
  cost_class   text not null check (cost_class in ('variable', 'operating')),
  category     text not null check (category in (
                 'transaction_fee', 'commission', 'payment_gateway', 'other_variable',
                 'subscription', 'vps', 'salary', 'tools', 'other_operating')),
  amount       bigint not null check (amount >= 0),
  booked_on    date not null,                               -- tanggal bisnis WIB
  source       text not null default 'manual' check (source in ('manual', 'provider', 'simulation')),
  external_ref text check (external_ref is null or external_ref <> ''),
  evidence_ref text check (evidence_ref is null or evidence_ref <> ''),
  note         text,
  created_by   uuid references users (id),
  created_at   timestamptz not null default now(),
  voided_at    timestamptz,
  voided_by    uuid references users (id),
  void_reason  text,
  -- jenis biaya konsisten dengan kategori
  check ((cost_class = 'variable') = (category in ('transaction_fee', 'commission', 'payment_gateway', 'other_variable'))),
  -- form biaya memerlukan referensi atau bukti (PRD frontend 5)
  check (external_ref is not null or evidence_ref is not null),
  -- pembatalan wajib beralasan dan lengkap
  check ((voided_at is null and voided_by is null and void_reason is null)
      or (voided_at is not null and voided_by is not null and void_reason is not null)),
  unique (id, store_id),
  unique (id, order_id),
  foreign key (store_id, order_id) references orders (store_id, id),
  foreign key (store_id, product_id) references product_map (store_id, product_id)
);
create unique index expenses_external_ref on expenses (store_id, external_ref) where external_ref is not null;
create index expenses_booked on expenses (store_id, booked_on) where voided_at is null;
create index expenses_order on expenses (order_id) where order_id is not null;

-- Alokasi biaya tingkat order ke item (analisis proporsional; tidak menambah biaya kedua).
create table expense_allocations (
  id         uuid primary key default gen_random_uuid(),
  store_id   uuid not null,
  expense_id uuid not null,
  order_id   uuid not null,
  item_id    uuid not null,
  amount     bigint not null check (amount >= 0),
  unique (expense_id, item_id),
  -- biaya, order dan item harus satu order yang sama
  foreign key (expense_id, order_id) references expenses (id, order_id) on delete cascade,
  foreign key (item_id, order_id) references order_items (id, order_id),
  foreign key (store_id, order_id) references orders (store_id, id)
);
create index expense_allocations_item on expense_allocations (item_id);

-- Bila sebuah biaya sudah dialokasikan, jumlah alokasi harus sama dengan nilai biaya.
-- Diperiksa saat COMMIT agar baris boleh ditulis berurutan dalam satu transaksi.
create function ng_check_expense_allocation() returns trigger
language plpgsql as $$
declare
  eid uuid;
  total bigint;
  cnt int;
  amt bigint;
begin
  eid := coalesce(new.expense_id, old.expense_id);
  select amount into amt from expenses where id = eid;
  if not found then return null; end if;                 -- biaya dihapus bersama alokasinya
  select coalesce(sum(amount), 0), count(*) into total, cnt from expense_allocations where expense_id = eid;
  if cnt > 0 and total <> amt then
    raise exception 'biaya %: jumlah alokasi (%) tidak sama dengan nilai biaya (%)', eid, total, amt
      using errcode = '23514';
  end if;
  return null;
end $$;
create constraint trigger expense_allocations_total after insert or update or delete on expense_allocations
  deferrable initially deferred for each row execute function ng_check_expense_allocation();

-- Nilai biaya yang sudah dialokasikan tidak boleh berubah (koreksi lewat pembatalan dan biaya baru).
create function ng_expense_amount_frozen() returns trigger
language plpgsql as $$
begin
  if new.amount is distinct from old.amount or new.store_id is distinct from old.store_id
     or new.booked_on is distinct from old.booked_on or new.category is distinct from old.category
     or new.order_id is distinct from old.order_id then
    raise exception 'biaya % hanya dapat dibatalkan, bukan diubah nilainya', old.id using errcode = '55000';
  end if;
  if old.voided_at is not null then
    raise exception 'biaya % sudah dibatalkan', old.id using errcode = '55000';
  end if;
  return new;
end $$;
create trigger expenses_frozen before update on expenses for each row execute function ng_expense_amount_frozen();
create function ng_expense_no_delete() returns trigger
language plpgsql as $$
begin
  raise exception 'biaya tidak boleh dihapus; batalkan dengan alasan' using errcode = '55000';
end $$;
create trigger expenses_no_delete before delete on expenses for each row execute function ng_expense_no_delete();

-- Perpindahan dana (mis. top-up akun iklan). Bukan beban: tidak masuk laba rugi (PRD 13).
create table fund_transfers (
  id             uuid primary key default gen_random_uuid(),
  store_id       uuid not null references stores (id),
  kind           text not null check (kind in ('ad_topup')),
  amount         bigint not null check (amount > 0),
  transferred_on date not null,
  external_ref   text check (external_ref is null or external_ref <> ''),
  note           text,
  created_by     uuid references users (id),
  created_at     timestamptz not null default now()
);
create unique index fund_transfers_ref on fund_transfers (store_id, external_ref) where external_ref is not null;
create index fund_transfers_day on fund_transfers (store_id, transferred_on);
create trigger fund_transfers_append_only before update or delete on fund_transfers
  for each row execute function ng_forbid_mutation();
