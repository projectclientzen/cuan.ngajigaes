// U17: webhook terlewat dipulihkan rekonsiliasi API baca; webhook susulan tidak menggandakan omzet atau pesan.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeScalevSource } from "../../src/server/scalev/read-client";
import { runScalevReconcile } from "../../src/server/scalev/reconcile";
import type { OrderSnapshot } from "../../src/server/scalev/types";
import { cloneSeeded, count, fx, ingest, maxRevision, orderRow, postpurchaseJobs, uid, type ScalevCtx } from "./scalev-helpers";

let ctx: ScalevCtx;
beforeAll(async () => {
  ctx = await cloneSeeded();
});
afterAll(async () => {
  await ctx.drop();
});

const D = (s: string) => new Date(s);

/** Snapshot API baca yang setara dengan fixture payment-received. */
const snapshotOf = (order: string): OrderSnapshot => ({
  externalId: order, orderedAt: D("2026-12-10T02:00:00Z"), orderStatus: "confirmed", paymentStatus: "paid",
  paidAt: D("2026-12-10T02:05:00Z"), settledAt: null, goodsNet: 150000, invoiceTotal: 160000, payRef: null,
  customer: { externalId: `CUST-${order}`, name: "Pelanggan Sintetis" },
  items: [{ line: "L1", variantId: "0", qty: 1, net: 100000 }, { line: "L2", variantId: "1", qty: 1, net: 50000 }],
  payment: { externalId: `PAY-${order}`, amount: 160000, status: "paid", method: "va_simulasi", paidAt: D("2026-12-10T02:05:00Z"), settledAt: null },
  refund: null, updatedAt: D("2026-12-10T02:05:00Z"),
});

const revenueOf = async (orders: string[]) => {
  const r = await ctx.pool.query<{ s: string | null }>(
    "select sum(goods_net)::text as s from orders where store_id = $1 and external_id = any($2) and paid_at is not null",
    [ctx.demo.storeUuid, orders],
  );
  return Number(r.rows[0]!.s ?? 0);
};

describe("U17: webhook terlewat lalu rekonsiliasi", () => {
  it("rekonsiliasi memulihkan order yang webhooknya hilang; webhook susulan tidak menggandakan omzet, revisi atau pesan", async () => {
    const seen = uid("U17A");
    const missed = uid("U17B");

    // Order A datang lewat webhook; webhook order B tidak pernah tiba.
    await ingest(ctx, fx("payment-received", seen));
    expect(await orderRow(ctx, missed)).toBeUndefined();

    const src = new FakeScalevSource().put(snapshotOf(seen)).put(snapshotOf(missed));
    const r = await runScalevReconcile(ctx.pool, src, {
      connectionId: ctx.demo.connectionId, kind: "reconcile", from: D("2026-12-10T00:00:00Z"), to: D("2026-12-11T00:00:00Z"),
    });
    expect(r.status).toBe("succeeded");
    expect(r.created).toBe(1);
    expect(r.errors).toEqual([]);

    const row = (await orderRow(ctx, missed))!;
    expect(row).toMatchObject({ payment_status: "paid", goods_net: "150000", paid_on: "2026-12-10", paid_at_missing: false });
    expect(await count(ctx, "select 1 from order_items where order_id = $1", [row.id])).toBe(2);
    expect(await revenueOf([seen, missed])).toBe(300000);
    // Rekonsiliasi tidak membuat pekerjaan pesan.
    expect(await postpurchaseJobs(ctx, row.id)).toBe(0);

    // Webhook B akhirnya tiba (dikirim ulang penyedia) setelah sinkron API.
    const rev = await maxRevision(ctx);
    const late = await ingest(ctx, fx("payment-received", missed));
    expect(late).toMatchObject({ status: "applied", revisions: 0 });
    expect(await maxRevision(ctx)).toBe(rev);
    expect(await count(ctx, "select 1 from orders where store_id = $1 and external_id = $2", [ctx.demo.storeUuid, missed])).toBe(1);
    expect(await revenueOf([seen, missed])).toBe(300000);
    expect(await postpurchaseJobs(ctx, row.id)).toBe(0);

    // Run kedua tanpa perubahan di sumber tidak menyentuh apa pun.
    const again = await runScalevReconcile(ctx.pool, src, {
      connectionId: ctx.demo.connectionId, kind: "reconcile", from: D("2026-12-10T00:00:00Z"), to: D("2026-12-11T00:00:00Z"),
    });
    expect(again).toMatchObject({ status: "succeeded", changed: 0, created: 0 });
    expect(await maxRevision(ctx)).toBe(rev);
  });
});
