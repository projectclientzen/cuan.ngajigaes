// Skenario keuangan pada toko baru di dalam transaksi yang dibatalkan (tidak mengubah data seed bersama).
import type { Client } from "pg";
import { allocateProportional } from "../../src/domain/finance";
import { one } from "./helpers";

export interface Scenario {
  store: string;
  prodA: string;
  prodB: string;
  prodC: string;
  /** Order dua item dengan diskon (U06). */
  o1: { id: string; itemA: string; itemB: string; payment: string };
}

export const ctxFor = (storeUuid: string) =>
  ({ storeUuid, storeId: "fin-scn", user: { id: "00000000-0000-0000-0000-000000000000", name: "Uji" } }) as never;

/**
 * Toko `fin-scn`. Produk A (HPP Rp12.000) dan B (Rp20.000) punya versi HPP; C belum punya.
 * O1 dibayar 20 Nov 2026: A Rp99.000 + B Rp79.000, diskon order Rp8.000 dibagi proporsional (goods_net Rp170.000).
 */
export async function buildScenario(c: Client): Promise<Scenario> {
  const store = (await one<{ id: string }>(c, "insert into stores (code, external_id, name) values ('fin-scn', 'fin-scn', 'Skenario Keuangan') returning id")).id;
  const prod = async (sku: string, price: number) => {
    const p = await one<{ id: string }>(c, "insert into products (sku, name, price) values ($1, $2, $3) returning id", [sku, `Produk ${sku}`, price]);
    await c.query("insert into product_map (product_id, store_id, external_variant_id) values ($1, $2, $3)", [p.id, store, sku]);
    return p.id;
  };
  const prodA = await prod("FIN-A", 99_000);
  const prodB = await prod("FIN-B", 79_000);
  const prodC = await prod("FIN-C", 50_000);
  for (const [p, cost] of [[prodA, 12_000], [prodB, 20_000]] as const) {
    await c.query("insert into cost_versions (product_id, effective_at, unit_cost) values ($1, '2026-11-01T00:00:00+07:00', $2)", [p, cost]);
  }
  const gross = [99_000, 79_000];
  const disc = allocateProportional(8_000, [{ key: 0, weight: gross[0]! }, { key: 1, weight: gross[1]! }]);
  const lineA = gross[0]! - disc.get(0)!;
  const lineB = gross[1]! - disc.get(1)!;
  const o = await one<{ id: string }>(
    c,
    `insert into orders (store_id, external_id, ordered_at, order_status, payment_status, paid_at, goods_net, invoice_total, last_event_at)
     values ($1, 'FIN-O1', '2026-11-20T10:00:00+07:00', 'confirmed', 'paid', '2026-11-20T10:05:00+07:00', $2, $2, now()) returning id`,
    [store, lineA + lineB],
  );
  const item = async (line: string, product: string, net: number, cost: number | null) =>
    (await one<{ id: string }>(c, "insert into order_items (store_id, order_id, product_id, external_line, qty, line_net, unit_cost_snapshot) values ($1, $2, $3, $4, 1, $5, $6) returning id", [store, o.id, product, line, net, cost])).id;
  const itemA = await item("L1", prodA, lineA, 12_000);
  const itemB = await item("L2", prodB, lineB, 20_000);
  const pay = await one<{ id: string }>(
    c,
    "insert into payments (store_id, order_id, external_payment_id, amount, status, paid_at) values ($1, $2, 'PAY-O1', $3, 'paid', '2026-11-20T10:05:00+07:00') returning id",
    [store, o.id, lineA + lineB],
  );
  return { store, prodA, prodB, prodC, o1: { id: o.id, itemA, itemB, payment: pay.id } };
}

/** Refund item B (seluruh baris) dikonfirmasi 3 Des 2026 (bulan berikutnya) dengan pemulihan HPP Rp20.000. */
export async function addRefundB(c: Client, s: Scenario): Promise<{ id: string; amount: number }> {
  const line = (await one<{ line_net: string }>(c, "select line_net::text from order_items where id = $1", [s.o1.itemB])).line_net;
  const r = await one<{ id: string }>(
    c,
    `insert into refunds (store_id, order_id, payment_id, external_ref, amount, refunded_at, status, evidence_ref)
     values ($1, $2, $3, 'RF-1', $4, '2026-12-03T09:00:00+07:00', 'confirmed', 'bukti-rf-1') returning id`,
    [s.store, s.o1.id, s.o1.payment, Number(line)],
  );
  await c.query("insert into refund_lines (store_id, order_id, refund_id, item_id, amount, cost_reversed) values ($1, $2, $3, $4, $5, 20000)", [s.store, s.o1.id, r.id, s.o1.itemB, Number(line)]);
  return { id: r.id, amount: Number(line) };
}
