// U17: webhook terlewat dipulihkan rekonsiliasi API baca; webhook susulan tidak menggandakan omzet atau pesan.
// Keputusan pemilik 16 Des 2026: order hasil rekonsiliasi mendapat tepat satu job pascapembelian bila paid_at
// tidak lebih tua dari batas usia (bawaan 24 jam). Backfill tidak pernah membuat job.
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
const PAID = "2026-12-10T02:05:00Z";
const snapshotOf = (order: string, paidAt = PAID): OrderSnapshot => ({
  externalId: order, orderedAt: D("2026-12-10T02:00:00Z"), orderStatus: "confirmed", paymentStatus: "paid",
  paidAt: D(paidAt), settledAt: null, goodsNet: 150000, invoiceTotal: 160000, payRef: null,
  customer: { externalId: `CUST-${order}`, name: "Pelanggan Sintetis" },
  items: [{ line: "L1", variantId: "0", qty: 1, net: 100000 }, { line: "L2", variantId: "1", qty: 1, net: 50000 }],
  payment: { externalId: `PAY-${order}`, amount: 160000, status: "paid", method: "va_simulasi", paidAt: D(paidAt), settledAt: null },
  // Setara fixture: fee ikut, agar webhook susulan memang tidak membawa perubahan.
  paymentFee: 4000, scalevFee: 1000,
  refund: null, updatedAt: D(paidAt),
});

const RANGE = { from: D("2026-12-10T00:00:00Z"), to: D("2026-12-11T00:00:00Z") };
const skipAudits = (orderId: string) =>
  count(ctx, "select 1 from audit_log where entity = 'order' and entity_id = $1 and action = 'postpurchase.skipped_age'", [orderId]);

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
    const NOW = () => D("2026-12-10T10:00:00Z"); // 8 jam setelah paid_at: dalam batas 24 jam
    const r = await runScalevReconcile(ctx.pool, src, { connectionId: ctx.demo.connectionId, kind: "reconcile", ...RANGE, now: NOW });
    expect(r.status).toBe("succeeded");
    expect(r.created).toBe(1);
    expect(r.errors).toEqual([]);

    const row = (await orderRow(ctx, missed))!;
    expect(row).toMatchObject({ payment_status: "paid", goods_net: "150000", paid_on: "2026-12-10", paid_at_missing: false });
    expect(await count(ctx, "select 1 from order_items where order_id = $1", [row.id])).toBe(2);
    expect(await revenueOf([seen, missed])).toBe(300000);
    // Dalam batas usia: tepat satu job pascapembelian.
    expect(await postpurchaseJobs(ctx, row.id)).toBe(1);
    expect(await skipAudits(row.id)).toBe(0);

    // Webhook B akhirnya tiba (dikirim ulang penyedia) setelah sinkron API.
    const rev = await maxRevision(ctx);
    const late = await ingest(ctx, fx("payment-received", missed));
    expect(late).toMatchObject({ status: "applied", revisions: 0 });
    expect(await maxRevision(ctx)).toBe(rev);
    expect(await count(ctx, "select 1 from orders where store_id = $1 and external_id = $2", [ctx.demo.storeUuid, missed])).toBe(1);
    expect(await revenueOf([seen, missed])).toBe(300000);
    expect(await postpurchaseJobs(ctx, row.id)).toBe(1); // webhook susulan tidak menambah job kedua

    // Rekonsiliasi kedua tanpa perubahan di sumber tidak menyentuh apa pun dan tidak menambah job.
    const again = await runScalevReconcile(ctx.pool, src, { connectionId: ctx.demo.connectionId, kind: "reconcile", ...RANGE, now: NOW });
    expect(again).toMatchObject({ status: "succeeded", changed: 0, created: 0 });
    expect(await maxRevision(ctx)).toBe(rev);
    expect(await postpurchaseJobs(ctx, row.id)).toBe(1);
  });

  it("order lunas lebih tua dari batas usia: tidak ada job, alasan tercatat di audit tanpa PII", async () => {
    const old = uid("U17C");
    const src = new FakeScalevSource().put(snapshotOf(old));
    const r = await runScalevReconcile(ctx.pool, src, {
      connectionId: ctx.demo.connectionId, kind: "reconcile", ...RANGE, now: () => D("2026-12-16T00:00:00Z"), // ±5,9 hari
    });
    expect(r).toMatchObject({ status: "succeeded", created: 1 });
    const row = (await orderRow(ctx, old))!;
    expect(row.payment_status).toBe("paid");
    expect(await postpurchaseJobs(ctx, row.id)).toBe(0);
    expect(await skipAudits(row.id)).toBe(1);
    const a = await ctx.pool.query<{ reason: string; after_redacted: Record<string, unknown> }>(
      "select reason, after_redacted from audit_log where entity = 'order' and entity_id = $1 and action = 'postpurchase.skipped_age'", [row.id]);
    expect(a.rows[0]!.reason).toBe("usia_order_melebihi_batas");
    expect(a.rows[0]!.after_redacted).toMatchObject({ origin: "reconcile", max_age_hours: 24 });
    expect(JSON.stringify(a.rows[0])).not.toMatch(/Pelanggan|CUST-/);

    // Webhook susulan (origin webhook) pada order yang sudah lunas bukan paid pertama: tetap 0 job.
    await ingest(ctx, fx("payment-received", old));
    expect(await postpurchaseJobs(ctx, row.id)).toBe(0);
  });

  it("batas usia bisa diatur lewat opsi: 6 jam menolak order berusia 8 jam", async () => {
    const o = uid("U17D");
    const src = new FakeScalevSource().put(snapshotOf(o));
    await runScalevReconcile(ctx.pool, src, {
      connectionId: ctx.demo.connectionId, kind: "reconcile", ...RANGE, now: () => D("2026-12-10T10:00:00Z"), postpurchaseMaxAgeHours: 6,
    });
    const row = (await orderRow(ctx, o))!;
    expect(await postpurchaseJobs(ctx, row.id)).toBe(0);
    expect(await skipAudits(row.id)).toBe(1);
  });

  it("backfill tidak pernah membuat job pascapembelian, walau order baru lunas", async () => {
    const o = uid("U17E");
    const src = new FakeScalevSource().put(snapshotOf(o));
    const r = await runScalevReconcile(ctx.pool, src, {
      connectionId: ctx.demo.connectionId, kind: "backfill", ...RANGE, now: () => D("2026-12-10T10:00:00Z"),
    });
    expect(r).toMatchObject({ status: "succeeded", created: 1 });
    const row = (await orderRow(ctx, o))!;
    expect(row.payment_status).toBe("paid");
    expect(await postpurchaseJobs(ctx, row.id)).toBe(0);
    expect(await skipAudits(row.id)).toBe(0);
  });
});
