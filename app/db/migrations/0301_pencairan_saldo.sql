-- 0301 · P3 Keuangan: pencairan, rincian mutasi dan snapshot saldo (ERD 4, 9).
-- Pencairan menjelaskan posisi dana. Tidak ada tabel ini yang menjadi sumber laba rugi:
-- omzet dari orders.paid_at, biaya dari expenses. Fee pada pencairan hanya MENGACU biaya yang sudah dicatat.

create table payouts (
  id               uuid primary key default gen_random_uuid(),
  store_id         uuid not null references stores (id),
  external_ref     text not null check (external_ref <> ''),
  requested_at     timestamptz not null,
  transferred_at   timestamptz,                  -- dikirim penyedia
  bank_received_at timestamptz,                  -- kas benar-benar masuk bank
  amount_net       bigint not null check (amount_net >= 0),
  bank_amount      bigint check (bank_amount >= 0),   -- nominal yang tercatat di mutasi bank; selisih = amount_net - bank_amount
  status           text not null default 'requested' check (status in ('requested', 'processing', 'transferred', 'received', 'failed')),
  note             text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (store_id, external_ref),
  unique (id, store_id),
  check (status not in ('transferred', 'received') or transferred_at is not null),
  check (status <> 'received' or bank_received_at is not null),
  check (bank_received_at is null or transferred_at is not null),
  check ((bank_received_at is null) = (bank_amount is null))
);
create index payouts_requested on payouts (store_id, requested_at);
create trigger payouts_updated before update on payouts for each row execute function ng_set_updated_at();

-- Satu sumber mutasi per baris sesuai jenis; potongan bertanda negatif.
create table payout_lines (
  id            uuid primary key default gen_random_uuid(),
  store_id      uuid not null,
  payout_id     uuid not null,
  kind          text not null check (kind in ('payment', 'refund', 'fee', 'adjustment')),
  payment_id    uuid,
  refund_id     uuid,
  expense_id    uuid,
  amount_signed bigint not null check (amount_signed <> 0),
  note          text,
  check (
    (kind = 'payment' and payment_id is not null and refund_id is null and expense_id is null and amount_signed > 0)
    or (kind = 'refund' and refund_id is not null and payment_id is null and expense_id is null and amount_signed < 0)
    or (kind = 'fee' and expense_id is not null and payment_id is null and refund_id is null and amount_signed < 0)
    or (kind = 'adjustment' and payment_id is null and refund_id is null and expense_id is null and note is not null)
  ),
  foreign key (payout_id, store_id) references payouts (id, store_id) on delete cascade,
  foreign key (payment_id, store_id) references payments (id, store_id),
  foreign key (refund_id, store_id) references refunds (id, store_id),
  foreign key (expense_id, store_id) references expenses (id, store_id)
);
create index payout_lines_payout on payout_lines (payout_id);
create index payout_lines_payment on payout_lines (payment_id) where payment_id is not null;
create index payout_lines_refund on payout_lines (refund_id) where refund_id is not null;
create index payout_lines_expense on payout_lines (expense_id) where expense_id is not null;

-- Diperiksa saat COMMIT:
--  1. jumlah mutasi sama dengan amount_net pencairan (ERD 9);
--  2. pencairan parsial: total yang terpakai per pembayaran tidak melebihi nilai pembayaran, per refund dan
--     per fee tidak melebihi nilainya. Satu sumber boleh muncul di beberapa pencairan selama totalnya cukup.
create function ng_check_payout() returns trigger
language plpgsql as $$
declare
  pid uuid;
  net bigint;
  total bigint;
  cnt int;
  r record;
begin
  if tg_table_name = 'payouts' then
    pid := new.id;
  else
    pid := coalesce(new.payout_id, old.payout_id);
  end if;
  select amount_net into net from payouts where id = pid;
  if not found then return null; end if;                 -- pencairan dihapus bersama barisnya
  select coalesce(sum(amount_signed), 0), count(*) into total, cnt from payout_lines where payout_id = pid;
  if cnt > 0 and total <> net then
    raise exception 'pencairan %: jumlah mutasi (%) tidak sama dengan amount_net (%)', pid, total, net
      using errcode = '23514';
  end if;
  for r in
    select 'pembayaran' as what, pl.payment_id as src, sum(pl.amount_signed) as used, p.amount as cap
      from payout_lines pl join payments p on p.id = pl.payment_id
     where pl.kind = 'payment' and pl.payment_id in (select payment_id from payout_lines where payout_id = pid and payment_id is not null)
     group by pl.payment_id, p.amount
    union all
    select 'refund', pl.refund_id, -sum(pl.amount_signed), rf.amount
      from payout_lines pl join refunds rf on rf.id = pl.refund_id
     where pl.kind = 'refund' and pl.refund_id in (select refund_id from payout_lines where payout_id = pid and refund_id is not null)
     group by pl.refund_id, rf.amount
    union all
    select 'fee', pl.expense_id, -sum(pl.amount_signed), e.amount
      from payout_lines pl join expenses e on e.id = pl.expense_id
     where pl.kind = 'fee' and pl.expense_id in (select expense_id from payout_lines where payout_id = pid and expense_id is not null)
     group by pl.expense_id, e.amount
  loop
    if r.used > r.cap then
      raise exception 'pencairan %: % % terpakai % melebihi nilainya %', pid, r.what, r.src, r.used, r.cap
        using errcode = '23514';
    end if;
  end loop;
  return null;
end $$;
create constraint trigger payout_lines_total_trg after insert or update or delete on payout_lines
  deferrable initially deferred for each row execute function ng_check_payout();
create constraint trigger payouts_total_trg after insert or update of amount_net on payouts
  deferrable initially deferred for each row execute function ng_check_payout();

-- Saldo penyedia hasil pengambilan (snapshot). Tidak dijumlahkan lintas waktu: hanya snapshot terbaru
-- per koneksi yang dibaca (ERD 9: "Saldo penyedia merupakan snapshot dan tidak ditambahkan antarhari").
create table balance_snapshots (
  id            uuid primary key default gen_random_uuid(),
  store_id      uuid not null,
  connection_id uuid not null,
  as_of         timestamptz not null,
  available     bigint not null check (available >= 0),
  pending       bigint not null default 0 check (pending >= 0),
  created_at    timestamptz not null default now(),
  unique (connection_id, as_of),
  foreign key (store_id, connection_id) references connections (store_id, id)
);
create index balance_snapshots_latest on balance_snapshots (connection_id, as_of desc);
create trigger balance_snapshots_append_only before update or delete on balance_snapshots
  for each row execute function ng_forbid_mutation();

-- Catatan pemeriksaan rekonsiliasi (alasan, pemeriksa, bukti; PRD frontend 5). Append-only.
create table payout_reconciliations (
  id           uuid primary key default gen_random_uuid(),
  store_id     uuid not null,
  payout_id    uuid not null,
  outcome      text not null check (outcome in ('matched', 'difference_explained', 'difference_open')),
  difference   bigint not null default 0,
  reason       text not null check (length(btrim(reason)) between 3 and 500),
  evidence_ref text,
  checked_by   uuid references users (id),
  checked_at   timestamptz not null default now(),
  foreign key (payout_id, store_id) references payouts (id, store_id)
);
create index payout_reconciliations_payout on payout_reconciliations (payout_id, checked_at desc);
create trigger payout_reconciliations_append_only before update or delete on payout_reconciliations
  for each row execute function ng_forbid_mutation();
