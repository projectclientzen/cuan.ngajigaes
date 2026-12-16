// Seed Keuangan (P3) untuk data uji: HPP berversi, biaya per order dan harian, pencairan, saldo, top-up dan rencana target.
// Dipanggil dari seedTestData() dalam transaksi yang sama. Deterministik (UUID v5) dan tanpa data nyata.
// Nilai kontrol: store-demo 1-15 Des 2026 = omzet Rp52.007.000, HPP Rp6.276.000, fee Rp1.300.175, beban Rp3.525.000
// (sama dengan prototype/README.md dan P1), sehingga laporan dari database cocok dengan mode demo.
import type { Client } from "pg";
import { uuidv5 } from "./uuid";

interface StoreFin {
  code: string;
  unitCost: number;
  feeRate: number;
  overheadDaily: number;
  goal: number;
  adBudget: number;
}

const STORES: StoreFin[] = [
  { code: "store-demo", unitCost: 12_000, feeRate: 0.025, overheadDaily: 235_000, goal: 80_000_000, adBudget: 24_000_000 },
  { code: "store-b", unitCost: 15_000, feeRate: 0.03, overheadDaily: 50_000, goal: 20_000_000, adBudget: 5_000_000 },
];

const FIRST_DAY = "2026-11-16";
const LAST_DAY = "2026-12-15";

async function bulk(c: Client, table: string, cols: [string, string][], rows: unknown[][]): Promise<void> {
  if (rows.length === 0) return;
  const names = cols.map((x) => x[0]).join(", ");
  const sel = cols.map(([, t], i) => `$${i + 1}::${t}[]`).join(", ");
  await c.query(`insert into ${table} (${names}) select * from unnest(${sel})`, cols.map((_, i) => rows.map((r) => r[i])));
}

function* days(from: string, to: string): Generator<string> {
  for (let t = Date.parse(from + "T00:00:00Z"); t <= Date.parse(to + "T00:00:00Z"); t += 86_400_000) yield new Date(t).toISOString().slice(0, 10);
}

export interface SeedKeuanganSummary {
  costVersions: number;
  feeExpenses: number;
  operatingExpenses: number;
  payouts: number;
}

export async function seedKeuangan(c: Client): Promise<SeedKeuanganSummary> {
  const summary: SeedKeuanganSummary = { costVersions: 0, feeExpenses: 0, operatingExpenses: 0, payouts: 0 };
  for (const s of STORES) {
    const store = uuidv5("store:" + s.code);

    // HPP berversi: satu versi per produk, berlaku sejak 1 Nov 2026 00.00 WIB. Snapshot item sudah memakai nilai yang sama.
    const prods = await c.query<{ id: string }>("select product_id as id from product_map where store_id = $1 order by external_variant_id", [store]);
    await bulk(
      c,
      "cost_versions",
      [["id", "uuid"], ["product_id", "uuid"], ["effective_at", "timestamptz"], ["unit_cost", "bigint"], ["reason", "text"]],
      prods.rows.map((p) => [uuidv5(`cost:${s.code}:${p.id}`), p.id, "2026-11-01T00:00:00+07:00", s.unitCost, "Nilai simulasi seragam"]),
    );
    summary.costVersions += prods.rowCount ?? 0;

    // Fee transaksi per order lunas (tanggal bisnis = tanggal bayar), dialokasikan ke item order (satu item per order di data seed).
    const paid = await c.query<{ id: string; external_id: string; goods_net: string; paid_on: string; item_id: string | null }>(
      `select o.id, o.external_id, o.goods_net::text, o.paid_on::text,
              (select i.id from order_items i where i.order_id = o.id order by i.external_line limit 1) as item_id
         from orders o where o.store_id = $1 and o.paid_at is not null order by o.paid_at, o.external_id`,
      [store],
    );
    const fee = (net: string) => Math.round(Number(net) * s.feeRate);
    await bulk(
      c,
      "expenses",
      [["id", "uuid"], ["store_id", "uuid"], ["order_id", "uuid"], ["cost_class", "text"], ["category", "text"], ["amount", "bigint"], ["booked_on", "date"], ["source", "text"], ["external_ref", "text"], ["note", "text"]],
      paid.rows.map((o) => [uuidv5(`fee:${s.code}:${o.external_id}`), store, o.id, "variable", "transaction_fee", fee(o.goods_net), o.paid_on, "simulation", `SIM-FEE-${o.external_id}`, "Fee transaksi simulasi"]),
    );
    await bulk(
      c,
      "expense_allocations",
      [["id", "uuid"], ["store_id", "uuid"], ["expense_id", "uuid"], ["order_id", "uuid"], ["item_id", "uuid"], ["amount", "bigint"]],
      paid.rows.filter((o) => o.item_id).map((o) => [uuidv5(`feealloc:${s.code}:${o.external_id}`), store, uuidv5(`fee:${s.code}:${o.external_id}`), o.id, o.item_id, fee(o.goods_net)]),
    );
    summary.feeExpenses += paid.rowCount ?? 0;

    // Beban operasional harian selama jendela data.
    const opex = [...days(FIRST_DAY, LAST_DAY)].map((d) => [uuidv5(`opex:${s.code}:${d}`), store, "operating", "other_operating", s.overheadDaily, d, "simulation", `SIM-OPEX-${s.code}-${d}`, "Beban usaha harian simulasi"]);
    await bulk(
      c,
      "expenses",
      [["id", "uuid"], ["store_id", "uuid"], ["cost_class", "text"], ["category", "text"], ["amount", "bigint"], ["booked_on", "date"], ["source", "text"], ["external_ref", "text"], ["note", "text"]],
      opex,
    );
    summary.operatingExpenses += opex.length;

    // Rencana target Desember (versi 1 sama dengan nilai awal fixture) dan pagu iklan.
    await c.query(
      `insert into monthly_plans (id, store_id, month, basis, revenue_goal, spend_limit, version, reason, created_at)
       values ($1, $2, '2026-12-01', 'paid_revenue', $3, $4, 1, 'Target awal bulan (data simulasi)', '2026-12-01T00:00:00+07:00')`,
      [uuidv5(`plan:${s.code}:2026-12:v1`), store, s.goal, s.adBudget],
    );
  }

  // --- Dana: hanya store-demo (cukup untuk memperlihatkan paid vs settled, pencairan, saldo dan top-up) ---
  const store = uuidv5("store:store-demo");
  // Pembayaran 1-9 Des dinyatakan cair dua hari setelah dibayar.
  await c.query(
    `update payments set status = 'settled', settled_at = paid_at + interval '2 days'
      where store_id = $1 and paid_at is not null and ((paid_at at time zone 'Asia/Jakarta')::date) between '2026-12-01' and '2026-12-09'`,
    [store],
  );
  await c.query(
    `update orders set payment_status = 'settled', settled_at = paid_at + interval '2 days'
      where store_id = $1 and paid_at is not null and paid_on between '2026-12-01' and '2026-12-09'`,
    [store],
  );

  const batches: { key: string; ref: string; from: string; to: string; requested: string; transferred: string | null; received: string | null; status: string; bankDelta: number }[] = [
    { key: "p1", ref: "SIM-PO-001", from: "2026-12-01", to: "2026-12-03", requested: "2026-12-05T09:00:00+07:00", transferred: "2026-12-05T15:00:00+07:00", received: "2026-12-06T10:00:00+07:00", status: "received", bankDelta: 0 },
    { key: "p2", ref: "SIM-PO-002", from: "2026-12-04", to: "2026-12-07", requested: "2026-12-09T09:00:00+07:00", transferred: "2026-12-09T16:00:00+07:00", received: "2026-12-10T11:00:00+07:00", status: "received", bankDelta: -2_500 },
    { key: "p3", ref: "SIM-PO-003", from: "2026-12-08", to: "2026-12-09", requested: "2026-12-14T09:00:00+07:00", transferred: null, received: null, status: "requested", bankDelta: 0 },
  ];
  for (const b of batches) {
    const pays = await c.query<{ payment_id: string; amount: string; fee_id: string | null; fee_amount: string | null }>(
      `select p.id as payment_id, p.amount::text, e.id as fee_id, e.amount::text as fee_amount
         from payments p
         join orders o on o.id = p.order_id
         left join expenses e on e.order_id = o.id and e.category = 'transaction_fee' and e.voided_at is null
        where p.store_id = $1 and ((p.paid_at at time zone 'Asia/Jakarta')::date) between $2::date and $3::date
        order by p.paid_at, p.id`,
      [store, b.from, b.to],
    );
    const lines: { kind: string; payment: string | null; expense: string | null; amount: number }[] = [];
    for (const r of pays.rows) {
      lines.push({ kind: "payment", payment: r.payment_id, expense: null, amount: Number(r.amount) });
      // Potongan hanya MENGACU biaya yang sudah dicatat; laba rugi tidak membacanya (tidak ada pengurangan kedua).
      if (r.fee_id && r.fee_amount) lines.push({ kind: "fee", payment: null, expense: r.fee_id, amount: -Number(r.fee_amount) });
    }
    const net = lines.reduce((a, l) => a + l.amount, 0);
    const pid = uuidv5(`payout:${b.key}`);
    await c.query(
      `insert into payouts (id, store_id, external_ref, requested_at, transferred_at, bank_received_at, amount_net, bank_amount, status, note)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'Pencairan simulasi')`,
      [pid, store, b.ref, b.requested, b.transferred, b.received, net, b.received ? net + b.bankDelta : null, b.status],
    );
    await bulk(
      c,
      "payout_lines",
      [["id", "uuid"], ["store_id", "uuid"], ["payout_id", "uuid"], ["kind", "text"], ["payment_id", "uuid"], ["expense_id", "uuid"], ["amount_signed", "bigint"]],
      lines.map((l, i) => [uuidv5(`payoutline:${b.key}:${i}`), store, pid, l.kind, l.payment, l.expense, l.amount]),
    );
    summary.payouts++;
  }

  // Saldo penyedia: dua snapshot; hanya yang terbaru dibaca (tidak dijumlahkan lintas hari).
  const conn = await c.query<{ id: string }>("select id from connections where store_id = $1 and provider = 'scalev'", [store]);
  const connId = conn.rows[0]?.id;
  if (connId) {
    await bulk(
      c,
      "balance_snapshots",
      [["id", "uuid"], ["store_id", "uuid"], ["connection_id", "uuid"], ["as_of", "timestamptz"], ["available", "bigint"], ["pending", "bigint"]],
      [
        [uuidv5("balance:store-demo:1"), store, connId, "2026-12-14T23:00:00+07:00", 3_900_000, 1_500_000],
        [uuidv5("balance:store-demo:2"), store, connId, "2026-12-15T23:00:00+07:00", 4_500_000, 1_200_000],
      ],
    );
  }

  // Top-up akun iklan: perpindahan dana, bukan beban. Tidak boleh mengubah laba rugi.
  await bulk(
    c,
    "fund_transfers",
    [["id", "uuid"], ["store_id", "uuid"], ["kind", "text"], ["amount", "bigint"], ["transferred_on", "date"], ["external_ref", "text"], ["note", "text"]],
    [
      [uuidv5("topup:1"), store, "ad_topup", 5_000_000, "2026-12-02", "SIM-TOPUP-001", "Top-up akun iklan (simulasi)"],
      [uuidv5("topup:2"), store, "ad_topup", 5_000_000, "2026-12-09", "SIM-TOPUP-002", "Top-up akun iklan (simulasi)"],
    ],
  );
  return summary;
}
