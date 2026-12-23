// Fee Scalev per order pada PostgreSQL: disimpan dari payload, tertunda bila belum dilaporkan, masuk laporan dan ekonomi produk.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildStatement } from "../../src/domain/finance";
import type { AuthContext } from "../../src/server/auth";
import { createPgFinanceSource } from "../../src/server/finance/pg";
import { FakeScalevSource } from "../../src/server/scalev/read-client";
import { runScalevReconcile } from "../../src/server/scalev/reconcile";
import { normalizeOrderData } from "../../src/server/scalev/payload";
import { cloneSeeded, fx, ingest, maxRevision, uid, type ScalevCtx } from "./scalev-helpers";

let ctx: ScalevCtx;
beforeAll(async () => {
  ctx = await cloneSeeded();
});
afterAll(async () => {
  await ctx.drop();
});

const DAY = "2026-12-10";
const source = () => createPgFinanceSource({ db: () => ctx.pool });
const auth = () => ({ storeUuid: ctx.demo.storeUuid, storeId: "store-demo" }) as AuthContext;
const day = async () => (await source().daily(auth(), DAY, DAY))[0]!;
const gross = async () => buildStatement([{ ...(await day()), adSpend: 0 }], { adSpendState: "complete" }).gross;
const fees = async (order: string) =>
  (await ctx.pool.query("select payment_fee::text as p, scalev_fee::text as s, fee_expected as e from orders where store_id = $1 and external_id = $2", [ctx.demo.storeUuid, order])).rows[0];
const noFee = { payment_fee: undefined, scalev_fee: undefined };

describe("fee Scalev per order", () => {
  it("disimpan dari webhook dan ditambahkan ke biaya variabel tanpa menimpa biaya tercatat", async () => {
    const before = await day();
    const order = uid("FEE-A");
    await ingest(ctx, fx("payment-received", order));
    expect(await fees(order)).toEqual({ p: "4000", s: "1000", e: true });
    const after = await day();
    expect((after.variable.payment_gateway ?? 0) - (before.variable.payment_gateway ?? 0)).toBe(4000);
    expect((after.variable.transaction_fee ?? 0) - (before.variable.transaction_fee ?? 0)).toBe(1000);
    expect(after.variableRows - before.variableRows).toBe(2);
    expect(after.feePendingOrders).toBe(0);
  });

  it("fee belum dilaporkan = tertunda, bukan nol; event berikutnya mengisi dan menaikkan revisi; event basi tidak menimpa", async () => {
    const order = uid("FEE-B");
    await ingest(ctx, fx("payment-received", order, uid("evt"), { data: noFee }));
    expect(await fees(order)).toEqual({ p: null, s: null, e: true });
    expect(await gross()).toMatchObject({ fee_state: "incomplete", fee_pending_orders: 1 });

    const rev = await maxRevision(ctx);
    await ingest(ctx, fx("payment-received", order, uid("evt"), { envelope: { created_at: "2026-12-10T10:00:00+07:00" } }));
    expect(await fees(order)).toEqual({ p: "4000", s: "1000", e: true });
    expect(await maxRevision(ctx)).toBeGreaterThan(rev);
    expect(await gross()).toMatchObject({ fee_state: "complete", fee_pending_orders: 0 });

    await ingest(ctx, fx("payment-received", order, uid("evt"), { envelope: { created_at: "2026-12-10T08:00:00+07:00" }, data: { payment_fee: "9.00", scalev_fee: null } }));
    expect(await fees(order)).toEqual({ p: "4000", s: "1000", e: true });
  });

  it("rekonsiliasi mengambil ulang order lunas yang feenya masih kosong walau tidak berubah di sumber", async () => {
    const order = uid("FEE-C");
    await ingest(ctx, fx("payment-received", order, uid("evt"), { data: noFee }));
    const snap = normalizeOrderData(fx("payment-received", order).data as Record<string, unknown>);
    const src = new FakeScalevSource().put({ ...snap, updatedAt: new Date("2026-12-10T02:00:00Z") });
    await runScalevReconcile(ctx.pool, src, { connectionId: ctx.demo.connectionId, kind: "reconcile", from: new Date("2026-12-10T00:00:00Z"), to: new Date("2026-12-11T00:00:00Z") });
    expect(await fees(order)).toEqual({ p: "4000", s: "1000", e: true });
  });

  it("ekonomi produk memuat fee order yang sama dengan laporan", async () => {
    const before = await source().productEconomy(auth(), DAY, DAY);
    await ingest(ctx, fx("payment-received", uid("FEE-D")));
    const after = await source().productEconomy(auth(), DAY, DAY);
    const total = (e: typeof before) => [...e.products.values()].reduce((a, p) => a + p.fee_direct, 0);
    expect(total(after) - total(before)).toBe(5000);
  });

  it("rencana target boleh berdasar gross profit; dasar lain tetap ditolak basis data", async () => {
    const insert = (basis: string, version: number) =>
      ctx.pool.query("insert into monthly_plans (store_id, month, basis, revenue_goal, version) values ($1, '2027-03-01', $2, 1000000, $3)", [ctx.demo.storeUuid, basis, version]);
    await expect(insert("gross_profit", 1)).resolves.toBeDefined();
    await expect(insert("laba", 2)).rejects.toMatchObject({ code: "23514" });
  });
});
