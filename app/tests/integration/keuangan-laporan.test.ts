// Laporan keuangan dari PostgreSQL: angka kontrol, hitung-per-order tanpa penggandaan, refund lintas bulan,
// HPP kosong vs nol, fee tidak dikurangi dua kali, top-up bukan beban, isolasi toko.
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { allocateProportional, buildStatement, lineAmount } from "../../src/domain/finance";
import { dateToDay, dayToDate, summarize } from "../../src/domain/metrics";
import { createPgFinanceSource } from "../../src/server/finance/pg";
import { createDemoRepository } from "../../src/server/repo/demo";
import { addRefundB, buildScenario, ctxFor } from "./keuangan-helpers";
import { connect, one, rolledBack } from "./helpers";

const url = inject("seededUrl");
let pool: Pool;
beforeAll(() => {
  pool = new Pool({ connectionString: url, max: 3 });
});
afterAll(async () => {
  await pool.end();
});

const stmt = (days: Awaited<ReturnType<ReturnType<typeof createPgFinanceSource>["daily"]>>, missing = [] as { sku: string; name: string; items: number }[]) =>
  buildStatement(days.map((d) => ({ ...d, adSpend: 0 })), { adSpendState: "complete", missingCosts: missing });

describe("angka kontrol P1 dari database (toko demo, 1–15 Des 2026)", () => {
  it("omzet 52.007.000, HPP 6.276.000, laba kotor 45.731.000, fee 1.300.175, beban 3.525.000; 523 lunas dan 22 menunggu", async () => {
    const store = (await pool.query<{ id: string }>("select id from stores where code = 'store-demo'")).rows[0]!.id;
    const src = createPgFinanceSource({ db: () => pool });
    const days = await src.daily(ctxFor(store), "2026-12-01", "2026-12-15");
    const s = stmt(days);
    expect(lineAmount(s, "paid_revenue")).toBe(52_007_000);
    expect(lineAmount(s, "refunds")).toBe(0);
    expect(lineAmount(s, "hpp")).toBe(6_276_000);
    expect(lineAmount(s, "gross_profit")).toBe(45_731_000);
    expect(lineAmount(s, "variable_costs")).toBe(1_300_175);
    expect(lineAmount(s, "operating_costs")).toBe(3_525_000);
    expect(s.counts).toMatchObject({ paid_orders: 523, pending_orders: 22, refunds: 0 });
    expect(s.provisional).toBe(false);
    // dengan belanja iklan fixture Rp12.729.000: kontribusi dan laba operasional kontrol
    const withSpend = buildStatement(days.map((d, i) => ({ ...d, adSpend: i === 0 ? 12_729_000 : 0 })), { adSpendState: "complete" });
    expect(lineAmount(withSpend, "contribution_after_ads")).toBe(31_701_825);
    expect(lineAmount(withSpend, "operating_profit")).toBe(28_176_825);
  });

  it("per hari identik dengan perhitungan demo (omzet, jumlah, HPP, fee, beban)", async () => {
    const store = (await pool.query<{ id: string }>("select id from stores where code = 'store-demo'")).rows[0]!.id;
    const src = createPgFinanceSource({ db: () => pool });
    const demo = createDemoRepository();
    const [orders, insights, fin] = await Promise.all([demo.getOrders("demo"), demo.getInsights("demo"), demo.getFinanceParams("demo")]);
    const days = await src.daily(ctxFor(store), "2026-11-16", "2026-12-15");
    expect(days).toHaveLength(30);
    for (const d of days) {
      const n = dateToDay(d.date);
      const ref = summarize(orders, insights, fin, { from: n, to: n });
      expect(d.paidRevenue, d.date).toBe(ref.revenue);
      expect(d.paidOrders, d.date).toBe(ref.count);
      expect(d.hppGross, d.date).toBe(ref.cost);
      expect(d.variable.transaction_fee ?? 0, d.date).toBe(ref.fees);
      expect(d.operating.other_operating, d.date).toBe(ref.overhead);
      expect(d.itemsMissingCost).toBe(0);
    }
  });

  it("top-up akun iklan terbaca sebagai perpindahan dana dan tidak masuk laba rugi", async () => {
    const store = (await pool.query<{ id: string }>("select id from stores where code = 'store-demo'")).rows[0]!.id;
    const src = createPgFinanceSource({ db: () => pool });
    const t = await src.topups(ctxFor(store), "2026-12-01", "2026-12-31");
    expect(t.total).toBe(10_000_000);
    expect(t.rows).toHaveLength(2);
    const s = stmt(await src.daily(ctxFor(store), "2026-12-01", "2026-12-31"));
    expect(lineAmount(s, "operating_costs")).toBe(3_525_000); // sampai 15 Des saja yang punya beban harian
    expect(lineAmount(s, "variable_costs")).toBe(1_300_175);
  });
});

describe("pencairan dan saldo (toko demo)", () => {
  it("paid vs settled berbeda; saldo = snapshot terbaru saja; pencairan tidak menambah omzet; selisih bank terlihat", async () => {
    const store = (await pool.query<{ id: string }>("select id from stores where code = 'store-demo'")).rows[0]!.id;
    const src = createPgFinanceSource({ db: () => pool });
    const f = (await src.funds(ctxFor(store), "2026-12-01", "2026-12-15"))!;
    expect(f.paid).toBe(52_007_000);
    expect(f.settled).toBeGreaterThan(0);
    expect(f.settled).toBeLessThan(f.paid);
    expect(f.unsettled).toBe(f.paid - f.settled);
    expect(f.balances).toHaveLength(1);
    expect(f.balances[0]).toMatchObject({ provider: "scalev", available: 4_500_000, pending: 1_200_000 }); // bukan 3,9jt + 4,5jt
    expect(f.payouts.map((p) => p.external_ref)).toEqual(["SIM-PO-003", "SIM-PO-002", "SIM-PO-001"]);
    for (const p of f.payouts) {
      expect(p.gross - p.deductions).toBe(p.net); // bruto − potongan = neto
      expect(p.lines).toBeGreaterThan(0);
    }
    const [p3, p2, p1] = f.payouts;
    expect(p3).toMatchObject({ status: "requested", bank_amount: null, difference: null });
    expect(p2).toMatchObject({ status: "received", difference: 2_500 });
    expect(p1).toMatchObject({ status: "received", difference: 0 });
    expect(f.requested).toBe(p3!.net);
    expect(f.bank_received).toBe(p1!.net + p2!.net - 2_500);
    expect(f.difference).toBe(2_500);
    // fee pada pencairan hanya mengacu biaya yang sudah dicatat: potongan = fee order terkait, bukan biaya kedua
    const fees = await pool.query<{ n: string; total: string }>(
      "select count(*) n, sum(amount) total from expenses where store_id = $1 and category = 'transaction_fee' and booked_on between '2026-12-01' and '2026-12-15'",
      [store],
    );
    expect(Number(fees.rows[0]!.total)).toBe(1_300_175); // tetap sekali walau ada baris fee di pencairan
    // pencairan hanya dari toko sesi
    const b = (await pool.query<{ id: string }>("select id from stores where code = 'store-b'")).rows[0]!.id;
    expect((await src.funds(ctxFor(b), "2026-12-01", "2026-12-15"))!.payouts).toEqual([]);
  });
});

describe("U06 dan F04: order dua item, diskon, refund bulan berikutnya, pencairan", () => {
  it("total item cocok; omzet satu kali pada bulan bayar; refund mengurangi bulan berikutnya; settled dan pencairan tidak menambah omzet", async () => {
    await rolledBack(url, async (c) => {
      const s = await buildScenario(c);
      // total item sama dengan goods_net dan diskon terbagi proporsional (sisa ke baris terbesar)
      const items = (await c.query<{ line_net: string }>("select line_net::text from order_items where order_id = $1 order by external_line", [s.o1.id])).rows.map((r) => Number(r.line_net));
      expect(items).toEqual([94_550, 75_450]);
      expect(items[0]! + items[1]!).toBe(170_000);
      await c.query("set constraints all immediate"); // periksa total item sekarang, lalu tunda lagi agar baris boleh ditulis berurutan
      await c.query("set constraints all deferred");

      const r = await addRefundB(c, s);
      expect(r.amount).toBe(75_450);
      // fee 2,5% atas goods_net, dialokasikan ke dua item
      const fee = Math.round(170_000 * 0.025);
      const e = await one<{ id: string }>(c, "insert into expenses (store_id, order_id, cost_class, category, amount, booked_on, source, external_ref) values ($1, $2, 'variable', 'transaction_fee', $3, '2026-11-20', 'simulation', 'FEE-O1') returning id", [s.store, s.o1.id, fee]);
      const alloc = allocateProportional(fee, [{ key: s.o1.itemA, weight: items[0]! }, { key: s.o1.itemB, weight: items[1]! }]);
      for (const [item, amount] of alloc) await c.query("insert into expense_allocations (store_id, expense_id, order_id, item_id, amount) values ($1, $2, $3, $4, $5)", [s.store, e.id, s.o1.id, item, amount]);
      const sumAlloc = await one<{ t: string }>(c, "select sum(amount)::text t from expense_allocations where expense_id = $1", [e.id]);
      expect(Number(sumAlloc.t)).toBe(fee); // biaya teralokasi cocok dengan transaksi asal

      // pembayaran cair 23 Nov dan dicairkan 5 Des: tidak menggeser bulan omzet
      await c.query("update payments set status = 'settled', settled_at = '2026-11-23T08:00:00+07:00' where id = $1", [s.o1.payment]);
      await c.query("update orders set payment_status = 'settled', settled_at = '2026-11-23T08:00:00+07:00' where id = $1", [s.o1.id]);
      const po = await one<{ id: string }>(c, "insert into payouts (store_id, external_ref, requested_at, transferred_at, amount_net, status) values ($1, 'PO-SC', '2026-12-05T09:00:00+07:00', '2026-12-05T12:00:00+07:00', $2, 'transferred') returning id", [s.store, 170_000 - fee]);
      await c.query("insert into payout_lines (store_id, payout_id, kind, payment_id, amount_signed) values ($1, $2, 'payment', $3, 170000)", [s.store, po.id, s.o1.payment]);
      await c.query("insert into payout_lines (store_id, payout_id, kind, expense_id, amount_signed) values ($1, $2, 'fee', $3, $4)", [s.store, po.id, e.id, -fee]);
      await c.query("set constraints all immediate");

      const src = createPgFinanceSource({ db: () => c });
      const ctx = ctxFor(s.store);
      const nov = stmt(await src.daily(ctx, "2026-11-01", "2026-11-30"));
      expect(lineAmount(nov, "paid_revenue")).toBe(170_000); // satu kali, bukan 340.000 (tanpa fan-out dari 2 item × refund × alokasi)
      expect(lineAmount(nov, "refunds")).toBe(0);
      expect(lineAmount(nov, "hpp")).toBe(32_000);
      expect(lineAmount(nov, "variable_costs")).toBe(fee); // fee sekali, walau pencairan memuat baris fee
      expect(nov.counts.paid_orders).toBe(1);

      const dec = stmt(await src.daily(ctx, "2026-12-01", "2026-12-31"));
      expect(lineAmount(dec, "paid_revenue")).toBe(0); // pencairan Desember tidak menambah omzet
      expect(lineAmount(dec, "refunds")).toBe(75_450);
      expect(lineAmount(dec, "net_sales")).toBe(-75_450);
      expect(lineAmount(dec, "hpp")).toBe(-20_000); // HPP pulih hanya sebesar yang dibalik
      expect(lineAmount(dec, "gross_profit")).toBe(-55_450);
      expect(dec.counts.refunds).toBe(1);

      // gabungan dua bulan: refund dan omzet menjumlah tepat sekali
      const both = stmt(await src.daily(ctx, "2026-11-01", "2026-12-31"));
      expect(lineAmount(both, "net_sales")).toBe(170_000 - 75_450);
      expect(lineAmount(both, "hpp")).toBe(32_000 - 20_000);

      // refund menurut tanggal konfirmasi: refund pending atau ditolak tidak dihitung
      await c.query("insert into refunds (store_id, order_id, external_ref, amount, status) values ($1, $2, 'RF-P', 100, 'pending')", [s.store, s.o1.id]);
      expect(lineAmount(stmt(await src.daily(ctx, "2026-12-01", "2026-12-31")), "refunds")).toBe(75_450);

      // dana: paid vs settled, selisih bank belum ada karena belum masuk bank
      const f = (await src.funds(ctx, "2026-11-01", "2026-12-31"))!;
      expect(f).toMatchObject({ paid: 170_000, settled: 170_000, unsettled: 0, in_transit: 170_000 - fee, bank_received: 0, difference: 0 });
    });
  });

  it("order tanpa item tidak menggandakan omzet dan ditandai HPP kosong", async () => {
    await rolledBack(url, async (c) => {
      const s = await buildScenario(c);
      await c.query("insert into orders (store_id, external_id, ordered_at, order_status, payment_status, paid_at, goods_net, invoice_total, last_event_at) values ($1, 'FIN-NOITEM', '2026-11-21T10:00:00+07:00', 'confirmed', 'paid', '2026-11-21T10:05:00+07:00', 50000, 50000, now())", [s.store]);
      const src = createPgFinanceSource({ db: () => c });
      const days = await src.daily(ctxFor(s.store), "2026-11-01", "2026-11-30");
      const st = stmt(days, await src.missingCosts(ctxFor(s.store), "2026-11-01", "2026-11-30"));
      expect(lineAmount(st, "paid_revenue")).toBe(220_000);
      expect(st.causes[0]).toMatchObject({ code: "HPP_MISSING", count: 1 });
      expect(st.missing_costs[0]).toMatchObject({ sku: "(order tanpa item)", items: 1 });
    });
  });
});

describe("U10: HPP kosong, nol dikonfirmasi dan versi HPP", () => {
  it("item tanpa HPP → laba sementara dengan daftar SKU; versi HPP berlaku surut hanya untuk item tanpa snapshot; nol dikonfirmasi lengkap", async () => {
    await rolledBack(url, async (c) => {
      const s = await buildScenario(c);
      const o = await one<{ id: string }>(c, "insert into orders (store_id, external_id, ordered_at, order_status, payment_status, paid_at, goods_net, invoice_total, last_event_at) values ($1, 'FIN-C1', '2026-11-22T10:00:00+07:00', 'confirmed', 'paid', '2026-11-22T10:05:00+07:00', 50000, 50000, now()) returning id", [s.store]);
      await c.query("insert into order_items (store_id, order_id, product_id, external_line, qty, line_net) values ($1, $2, $3, 'L1', 2, 50000)", [s.store, o.id, s.prodC]);
      const src = createPgFinanceSource({ db: () => c });
      const ctx = ctxFor(s.store);
      const range = ["2026-11-01", "2026-11-30"] as const;

      let st = stmt(await src.daily(ctx, ...range), await src.missingCosts(ctx, ...range));
      expect(st.provisional).toBe(true);
      expect(st.causes.map((x) => x.code)).toContain("HPP_MISSING");
      expect(st.missing_costs).toEqual([{ sku: "FIN-C", name: "Produk FIN-C", items: 1 }]);
      expect(lineAmount(st, "hpp")).toBe(32_000); // HPP yang diketahui saja; tidak ditebak
      expect(st.lines.find((l) => l.key === "gross_profit")!.state).toBe("incomplete");

      // versi HPP nol harus dikonfirmasi; setelah itu item tanpa snapshot memakai versi yang berlaku saat dibayar (Rp0)
      await c.query("insert into cost_versions (product_id, effective_at, unit_cost, zero_confirmed) values ($1, '2026-11-01T00:00:00+07:00', 0, true)", [s.prodC]);
      st = stmt(await src.daily(ctx, ...range), await src.missingCosts(ctx, ...range));
      expect(st.causes.map((x) => x.code)).not.toContain("HPP_MISSING");
      expect(lineAmount(st, "hpp")).toBe(32_000);

      // versi baru yang berlaku SETELAH tanggal bayar tidak memengaruhi order itu; versi sebelum bayar dipakai
      await c.query("insert into cost_versions (product_id, effective_at, unit_cost) values ($1, '2026-11-23T00:00:00+07:00', 9000)", [s.prodC]);
      expect(lineAmount(stmt(await src.daily(ctx, ...range)), "hpp")).toBe(32_000);
      await c.query("insert into cost_versions (product_id, effective_at, unit_cost) values ($1, '2026-11-15T00:00:00+07:00', 7000)", [s.prodC]);
      expect(lineAmount(stmt(await src.daily(ctx, ...range)), "hpp")).toBe(32_000 + 2 * 7_000); // 15 Nov ≤ bayar 22 Nov < 23 Nov
      // snapshot pada item menang atas versi baru (riwayat stabil)
      await c.query("update order_items set unit_cost_snapshot = 1000 where order_id = $1", [o.id]);
      expect(lineAmount(stmt(await src.daily(ctx, ...range)), "hpp")).toBe(32_000 + 2 * 1_000);
    });
  });

  it("biaya variabel dan beban belum dicatat → penyebab sementara; baris Rp0 membuatnya lengkap", async () => {
    await rolledBack(url, async (c) => {
      const s = await buildScenario(c);
      const src = createPgFinanceSource({ db: () => c });
      const ctx = ctxFor(s.store);
      let st = stmt(await src.daily(ctx, "2026-11-01", "2026-11-30"));
      expect(st.causes.map((x) => x.code)).toEqual(["VARIABLE_NOT_RECORDED", "OPERATING_NOT_RECORDED"]);
      const ex = "insert into expenses (store_id, cost_class, category, amount, booked_on, source, external_ref) values ($1, $2, $3, 0, '2026-11-20', 'manual', $4)";
      await c.query(ex, [s.store, "variable", "transaction_fee", "NOL-1"]);
      await c.query(ex, [s.store, "operating", "tools", "NOL-2"]);
      st = stmt(await src.daily(ctx, "2026-11-01", "2026-11-30"));
      expect(st.provisional).toBe(false);
      expect(lineAmount(st, "variable_costs")).toBe(0);
    });
  });
});

describe("isolasi toko pada sumber keuangan", () => {
  it("laporan, biaya dan HPP toko lain tidak terlihat dari konteks toko ini", async () => {
    await rolledBack(url, async (c) => {
      const s = await buildScenario(c);
      const src = createPgFinanceSource({ db: () => c });
      const demoStore = (await one<{ id: string }>(c, "select id from stores where code = 'store-demo'")).id;
      const mine = await src.daily(ctxFor(s.store), "2026-12-01", "2026-12-15");
      expect(mine.reduce((a, d) => a + d.paidRevenue, 0)).toBe(0);
      expect(mine.reduce((a, d) => a + d.operatingRows, 0)).toBe(0);
      expect((await src.expenses(ctxFor(s.store), { from: "2026-12-01", to: "2026-12-15", costClass: null, offset: 0, limit: 50 })).total).toBe(0);
      const costs = await src.costs(ctxFor(s.store));
      expect(costs.rows.map((r) => r.sku).sort()).toEqual(["FIN-A", "FIN-B", "FIN-C"]);
      const theirs = await src.costs(ctxFor(demoStore));
      expect(theirs.rows.some((r) => r.sku.startsWith("FIN-"))).toBe(false);
    });
    expect(dayToDate(0)).toBe("2026-11-16");
    await (await connect(url)).end();
  });
});
