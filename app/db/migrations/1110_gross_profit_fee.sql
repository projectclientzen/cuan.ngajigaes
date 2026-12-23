-- 1110 · Fee Scalev per order dan dasar target gross profit (keputusan MZ 23 Des 2026, B1.3 dan B3.4).
-- NULL = fee belum dilaporkan penyedia (tertunda), berbeda dari nol.
alter table orders
  add column payment_fee bigint check (payment_fee >= 0),
  add column scalev_fee  bigint check (scalev_fee >= 0),
  -- true = order berasal dari Scalev sehingga feenya ditunggu; diisi oleh penerapan order.
  add column fee_expected boolean not null default false;
update orders set fee_expected = true where last_event_at is not null;

alter table monthly_plans drop constraint monthly_plans_basis_check;
alter table monthly_plans add constraint monthly_plans_basis_check check (basis in ('paid_revenue', 'net_sales', 'gross_profit'));
