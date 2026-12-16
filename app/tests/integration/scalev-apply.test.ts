import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyInboxEvent } from "../../src/server/scalev/apply";
import { DetailUnavailableError } from "../../src/server/scalev/errors";
import { FakeScalevSource } from "../../src/server/scalev/read-client";
import type { OrderSnapshot } from "../../src/server/scalev/types";
import { cloneSeeded, count, eventIdOf, fx, ingest, maxRevision, orderRow, postpurchaseJobs, receive, uid, type ScalevCtx } from "./scalev-helpers";

let ctx: ScalevCtx;
beforeAll(async () => {
  ctx = await cloneSeeded();
});
afterAll(async () => {
  await ctx.drop();
});

const D = (s: string) => new Date(s);
const paymentsOf = async (orderId: string) => (await ctx.pool.query("select external_payment_id, status, amount::int8::text as amount from payments where order_id = $1", [orderId])).rows;
const kindsSince = async (rev: number) => (await ctx.pool.query<{ entity_kind: string }>("select entity_kind from change_outbox where store_id = $1 and revision > $2 order by revision", [ctx.demo.storeUuid, rev])).rows.map((r) => r.entity_kind);

// payload lengkap (dapat diterapkan tanpa API baca) untuk event pembayaran
const fullPaid = (order: string, eventId = uid("evt")) =>
  fx("payment-received", order, eventId);
const fullSettledNoPaidAt = (order: string, eventId = uid("evt")) =>
  fx("payment-settled", order, eventId, {
    data: {
      created_at: "2026-12-10T09:00:00+07:00", goods_net: 150000, invoice_total: 160000, order_status: "confirmed",
      items: [{ line_id: "L1", variant_id: "0", quantity: 1, net: 100000 }, { line_id: "L2", variant_id: "1", quantity: 1, net: 50000 }],
    },
  });

describe("U01: event ganda, urutan terbalik, paid lalu settled", () => {
  it("U01a: event ganda (ID sama) dan payload sama dengan ID event berbeda = satu penjualan dan satu pekerjaan pascapembelian", async () => {
    const order = uid("U01A");
    const rev0 = await maxRevision(ctx);
    const first = await ingest(ctx, fullPaid(order));
    expect(first).toMatchObject({ status: "applied", paidFirst: true, revisions: 2 }); // order + payment

    // pengiriman ulang ID sama: duplikat di webhook, tidak ada pekerjaan baru
    const e = fullPaid(order, "sama-" + order);
    expect((await receive(ctx, e)).body.status).toBe("diterima");
    expect((await receive(ctx, e)).body.status).toBe("duplikat");

    // payload sama, ID event berbeda (penyedia mengirim ulang): diterapkan tetapi tidak mengubah apa pun
    const again = await ingest(ctx, fullPaid(order));
    expect(again).toMatchObject({ status: "applied", revisions: 0 });
    await applyInboxEvent(ctx.pool, await eventIdOf(ctx, "sama-" + order));

    const row = (await orderRow(ctx, order))!;
    expect(await count(ctx, "select 1 from orders where store_id = $1 and external_id = $2", [ctx.demo.storeUuid, order])).toBe(1);
    expect(row).toMatchObject({ payment_status: "paid", paid_on: "2026-12-10", goods_net: "150000", paid_at_missing: false });
    expect(row.paid_at!.toISOString()).toBe("2026-12-10T02:05:00.000Z");
    expect(await paymentsOf(row.id)).toEqual([{ external_payment_id: `PAY-${order}`, status: "paid", amount: "160000" }]);
    expect(await count(ctx, "select 1 from order_items where order_id = $1", [row.id])).toBe(2);
    expect(await postpurchaseJobs(ctx, row.id)).toBe(1);
    expect(await kindsSince(rev0)).toEqual(["order", "payment"]); // hanya perubahan nyata yang menaikkan revisi
  });

  it("U01b: paid lalu settled = satu penjualan, paid_at tetap pertama, status dana terbaru", async () => {
    const order = uid("U01B");
    await ingest(ctx, fullPaid(order));
    const rev1 = await maxRevision(ctx);
    const settled = await ingest(ctx, fx("payment-settled", order));
    expect(settled).toMatchObject({ status: "applied", paidFirst: false });
    const row = (await orderRow(ctx, order))!;
    expect(row.payment_status).toBe("settled");
    expect(row.paid_at!.toISOString()).toBe("2026-12-10T02:05:00.000Z");
    expect(row.settled_at!.toISOString()).toBe("2026-12-12T01:00:00.000Z");
    expect(row.paid_on).toBe("2026-12-10"); // bulan pendapatan tidak berpindah karena dana cair
    expect(await paymentsOf(row.id)).toEqual([{ external_payment_id: `PAY-${order}`, status: "settled", amount: "160000" }]);
    expect(await postpurchaseJobs(ctx, row.id)).toBe(1);
    expect(await count(ctx, "select 1 from orders where store_id = $1 and external_id = $2 and paid_at is not null", [ctx.demo.storeUuid, order])).toBe(1);
    expect(await kindsSince(rev1)).toEqual(["order", "payment"]);
  });

  it("U01c: urutan terbalik, settled datang lebih dulu tanpa paid_at lalu paid: paid_at terisi sekali, status tetap settled", async () => {
    const order = uid("U01C");
    const s = await ingest(ctx, fullSettledNoPaidAt(order));
    expect(s).toMatchObject({ status: "applied", paidFirst: true });
    const mid = (await orderRow(ctx, order))!;
    expect(mid).toMatchObject({ payment_status: "settled", paid_at: null, paid_at_missing: true, paid_on: null }); // antrean rekonsiliasi
    expect(await postpurchaseJobs(ctx, mid.id)).toBe(1);

    const p = await ingest(ctx, fullPaid(order)); // event lebih lama datang terlambat
    expect(p).toMatchObject({ status: "applied", paidFirst: false });
    const row = (await orderRow(ctx, order))!;
    expect(row).toMatchObject({ payment_status: "settled", paid_at_missing: false, paid_on: "2026-12-10" });
    expect(row.paid_at!.toISOString()).toBe("2026-12-10T02:05:00.000Z");
    expect(row.settled_at!.toISOString()).toBe("2026-12-12T01:00:00.000Z");
    expect(await paymentsOf(row.id)).toEqual([{ external_payment_id: `PAY-${order}`, status: "settled", amount: "160000" }]);
    expect(await postpurchaseJobs(ctx, row.id)).toBe(1);
    expect(await count(ctx, "select 1 from orders where store_id = $1 and external_id = $2", [ctx.demo.storeUuid, order])).toBe(1);
  });

  it("U01d: urutan sepenuhnya terbalik (settled, paid, created) menghasilkan keadaan akhir yang sama dengan urutan normal", async () => {
    const normal = uid("U01N");
    const reversed = uid("U01R");
    for (const [name, o] of [["order-created", normal], ["payment-received", normal], ["payment-settled", normal]] as const) {
      await ingest(ctx, fx(name, o));
    }
    // settled lengkap supaya dapat diterapkan lebih dulu; lalu paid; lalu created (paling lama)
    await ingest(ctx, fullSettledNoPaidAt(reversed));
    await ingest(ctx, fx("payment-received", reversed));
    await ingest(ctx, fx("order-created", reversed));
    const a = (await orderRow(ctx, normal))!;
    const b = (await orderRow(ctx, reversed))!;
    const pick = (r: typeof a) => ({ s: r.payment_status, os: r.order_status, p: r.paid_at?.toISOString(), st: r.settled_at?.toISOString(), g: r.goods_net, i: r.invoice_total, po: r.paid_on });
    expect(pick(b)).toEqual(pick(a));
    expect(await paymentsOf(a.id)).toEqual((await paymentsOf(b.id)).map((x) => ({ ...x, external_payment_id: x.external_payment_id.replace(reversed, normal) })));
    expect(await postpurchaseJobs(ctx, a.id)).toBe(1);
    expect(await postpurchaseJobs(ctx, b.id)).toBe(1);
  });

  it("event lebih lama tidak menimpa status yang lebih baru (created pending setelah paid)", async () => {
    const order = uid("OLD");
    await ingest(ctx, fullPaid(order));
    const rev = await maxRevision(ctx);
    const r = await ingest(ctx, fx("order-created", order)); // 09:00 < paid 09:05
    expect(r).toMatchObject({ status: "applied", revisions: 0 });
    expect((await orderRow(ctx, order))!.payment_status).toBe("paid");
    expect(await maxRevision(ctx)).toBe(rev);
  });
});

describe("status belum pasti, kemunduran dan jenis event lain", () => {
  it("status tak dikenal tidak menimpa status lunas; ditandai dan masuk antrean verifikasi", async () => {
    const order = uid("UNK");
    await ingest(ctx, fullPaid(order));
    const evt = uid("evt");
    const r = await ingest(ctx, fx("order-status-unknown", order, evt));
    expect(r).toMatchObject({ status: "applied", note: "status_bayar_tidak_pasti" });
    expect((await orderRow(ctx, order))!.payment_status).toBe("paid");
    const ev = (await ctx.pool.query("select state, last_error from event_inbox where external_event_id = $1", [evt])).rows[0];
    expect(ev).toEqual({ state: "applied", last_error: "status_bayar_tidak_pasti" });
    const row = (await orderRow(ctx, order))!;
    expect(await count(ctx, "select 1 from jobs where queue = 'reconcile' and kind = 'order.verify' and dedupe_key like $1", [`verify:${row.id}:%`])).toBe(1);
  });

  it("kemunduran dari lunas ke pending (event lebih baru) ditolak dan dicatat sebagai konflik", async () => {
    const order = uid("REG");
    await ingest(ctx, fullPaid(order));
    const r = await ingest(ctx, fx("order-status-unknown", order, uid("evt"), { data: { payment_status: "pending" }, envelope: { created_at: "2026-12-11T10:00:00+07:00" } }));
    expect(r.note).toBe("status_bayar_mundur_dari_lunas");
    expect((await orderRow(ctx, order))!.payment_status).toBe("paid");
  });

  it("checkout_intent.* diabaikan (fitur belum tersedia) dan epayment_created tidak mengubah apa pun", async () => {
    const order = uid("CHK");
    const before = await count(ctx, "select 1 from orders where store_id = $1", [ctx.demo.storeUuid]);
    const rev = await maxRevision(ctx);
    const e1 = uid("evt");
    expect(await ingest(ctx, fx("checkout-intent-abandoned", order, e1))).toMatchObject({ status: "ignored", note: "fitur_checkout_belum_tersedia" });
    expect(await ingest(ctx, fx("order-epayment-created", order))).toMatchObject({ status: "ignored", note: "jenis_event_tidak_mengubah_data" });
    expect((await ctx.pool.query("select state, last_error from event_inbox where external_event_id = $1", [e1])).rows[0]).toEqual({ state: "ignored", last_error: "fitur_checkout_belum_tersedia" });
    expect(await count(ctx, "select 1 from orders where store_id = $1", [ctx.demo.storeUuid])).toBe(before);
    expect(await count(ctx, "select 1 from intents where external_id like 'INT-%'")).toBe(0); // intent tidak dibuat
    expect(await maxRevision(ctx)).toBe(rev);
  });

  it("order.deleted menandai deleted tanpa menghapus bukti atau mengubah paid_at", async () => {
    const order = uid("DEL");
    await ingest(ctx, fullPaid(order));
    await ingest(ctx, fx("order-deleted", order));
    const row = (await orderRow(ctx, order))!;
    expect(row.order_status).toBe("deleted");
    expect(row.paid_at!.toISOString()).toBe("2026-12-10T02:05:00.000Z");
    expect(row.payment_status).toBe("paid");
  });

  it("payload tidak konsisten (jumlah item != goods_net) dikarantina tanpa retry dan tanpa order", async () => {
    const order = uid("BAD");
    const evt = uid("evt");
    const r = await ingest(ctx, fx("inconsistent-items", order, evt));
    expect(r.status).toBe("quarantined");
    expect(await orderRow(ctx, order)).toBeUndefined();
    const ev = (await ctx.pool.query("select state, last_error from event_inbox where external_event_id = $1", [evt])).rows[0];
    expect(ev.state).toBe("quarantined");
    expect(ev.last_error).not.toContain("150000");
  });

  it("event yang sudah applied dilewati (idempoten)", async () => {
    const order = uid("IDM");
    const e = fullPaid(order);
    await ingest(ctx, e);
    expect((await applyInboxEvent(ctx.pool, await eventIdOf(ctx, String(e.unique_id)))).status).toBe("skipped");
  });
});

describe("detail order dari API baca bila payload kurang", () => {
  const detail = (order: string): OrderSnapshot => ({
    externalId: order, orderedAt: D("2026-12-10T02:00:00Z"), orderStatus: "confirmed", paymentStatus: "paid", paidAt: D("2026-12-10T02:05:00Z"), settledAt: null,
    goodsNet: 150000, invoiceTotal: 160000, payRef: null, customer: { externalId: `CUST-${order}`, name: "Pelanggan Sintetis" },
    items: [{ line: "L1", variantId: "0", qty: 1, net: 100000 }, { line: "L2", variantId: "1", qty: 1, net: 50000 }],
    payment: null, refund: null, updatedAt: D("2026-12-10T02:05:30Z"),
  });

  it("payment.received tanpa item: detail diambil dari sumber sintetis lalu diterapkan sekali", async () => {
    const order = uid("DET");
    const src = new FakeScalevSource().put(detail(order));
    const r = await ingest(ctx, fx("payment-received-no-items", order), { readClientFor: async () => src });
    expect(r).toMatchObject({ status: "applied", paidFirst: true });
    expect(src.calls.get).toBe(1);
    const row = (await orderRow(ctx, order))!;
    expect(row).toMatchObject({ payment_status: "paid", goods_net: "150000" });
    expect(await count(ctx, "select 1 from order_items where order_id = $1", [row.id])).toBe(2);
    expect(await paymentsOf(row.id)).toHaveLength(1); // baris pembayaran dari event
    // item terpetakan ke produk lewat product_map
    expect(await count(ctx, "select 1 from order_items where order_id = $1 and product_id is not null", [row.id])).toBe(2);
  });

  it("detail tidak tersedia: event failed, galat sementara dilempar, lalu berhasil saat sumber siap (retry aman)", async () => {
    const order = uid("DET2");
    const e = fx("payment-received-no-items", order);
    await expect(ingest(ctx, e)).rejects.toBeInstanceOf(DetailUnavailableError);
    const ev = (await ctx.pool.query("select state, attempts, last_error from event_inbox where external_event_id = $1", [e.unique_id])).rows[0];
    expect(ev).toMatchObject({ state: "failed", attempts: 1 });
    expect(ev.last_error).toContain("DetailUnavailableError");
    expect(await orderRow(ctx, order)).toBeUndefined();
    const src = new FakeScalevSource().put(detail(order));
    const id = await eventIdOf(ctx, String(e.unique_id));
    expect((await applyInboxEvent(ctx.pool, id, { readClientFor: async () => src })).status).toBe("applied");
    expect((await orderRow(ctx, order))!.payment_status).toBe("paid");
  });
});

describe("refund menurut waktu konfirmasi", () => {
  it("refund lintas bulan: omzet tetap di bulan bayar, refund di bulan konfirmasi (WIB)", async () => {
    const order = uid("RFD");
    await ingest(ctx, fullPaid(order)); // dibayar 10 Des 2026
    const r = await ingest(ctx, fx("refund-confirmed", order)); // dikonfirmasi 5 Jan 2027
    expect(r).toMatchObject({ status: "applied", revisions: 2 }); // order (status refund sebagian) + refund
    const row = (await orderRow(ctx, order))!;
    expect(row).toMatchObject({ payment_status: "partial_refund", paid_on: "2026-12-10", goods_net: "150000" });
    const rf = (await ctx.pool.query(
      "select status, amount::int8::text as amount, to_char(refunded_at at time zone 'Asia/Jakarta', 'YYYY-MM') as bulan, evidence_ref, payment_id is not null as ada_bayar from refunds where order_id = $1", [row.id])).rows;
    expect(rf).toEqual([{ status: "confirmed", amount: "50000", bulan: "2027-01", evidence_ref: "bukti-sintetis-001", ada_bayar: true }]);
    expect(await count(ctx, "select 1 from refund_lines where order_id = $1 and amount = 50000", [row.id])).toBe(1);
    // pengurangan bulan Januari, bukan Desember
    const dec = await ctx.pool.query("select coalesce(sum(amount),0)::int8::text as n from refunds where store_id = $1 and status = 'confirmed' and to_char(refunded_at at time zone 'Asia/Jakarta','YYYY-MM') = '2026-12' and order_id = $2", [ctx.demo.storeUuid, row.id]);
    expect(dec.rows[0].n).toBe("0");
    // kirim ulang dengan waktu konfirmasi berbeda tidak menggeser bulan
    const moved = fx("refund-confirmed", order, uid("evt"), { envelope: { created_at: "2027-02-10T10:00:00+07:00" } });
    (moved.data as Record<string, unknown>).refund = { ...(moved.data as { refund: object }).refund, confirmed_at: "2027-02-10T10:00:00+07:00" };
    await ingest(ctx, moved);
    expect((await ctx.pool.query("select to_char(refunded_at at time zone 'Asia/Jakarta','YYYY-MM') as b from refunds where order_id = $1", [row.id])).rows[0].b).toBe("2027-01");
  });

  it("refund tanpa bukti tetap pending dan tidak mengurangi apa pun; terkonfirmasi setelah bukti ada", async () => {
    const order = uid("RFN");
    await ingest(ctx, fullPaid(order));
    await ingest(ctx, fx("refund-without-evidence", order));
    const row = (await orderRow(ctx, order))!;
    expect(row.payment_status).toBe("paid");
    expect((await ctx.pool.query("select status, refunded_at from refunds where order_id = $1", [row.id])).rows[0]).toEqual({ status: "pending", refunded_at: null });
    const withEv = fx("refund-confirmed", order, uid("evt"), { envelope: { created_at: "2026-12-21T10:00:00+07:00" } });
    (withEv.data as Record<string, unknown>).refund = { id: `RF-${order}`, amount: 50000, status: "confirmed", confirmed_at: "2026-12-21T10:00:00+07:00", evidence: "bukti-2" };
    await ingest(ctx, withEv);
    expect((await orderRow(ctx, order))!.payment_status).toBe("partial_refund");
    expect((await ctx.pool.query("select status, to_char(refunded_at at time zone 'Asia/Jakarta','YYYY-MM-DD') as d from refunds where order_id = $1", [row.id])).rows[0]).toEqual({ status: "confirmed", d: "2026-12-21" });
  });

  it("refund penuh menjadikan status refunded", async () => {
    const order = uid("RFF");
    await ingest(ctx, fullPaid(order));
    const full = fx("refund-confirmed", order);
    (full.data as { refund: Record<string, unknown> }).refund.amount = 150000;
    (full.data as { refund: Record<string, unknown> }).refund.lines = [{ line_id: "L1", amount: 100000 }, { line_id: "L2", amount: 50000 }];
    await ingest(ctx, full);
    expect((await orderRow(ctx, order))!.payment_status).toBe("refunded");
  });
});

describe("outbox dan pekerjaan lanjutan", () => {
  it("revisi naik tepat satu per jenis yang berubah; event tanpa perubahan tidak menaikkan revisi", async () => {
    const order = uid("OBX");
    const r0 = await maxRevision(ctx);
    await ingest(ctx, fx("order-created", order)); // order baru (pending): 1 revisi order
    expect(await maxRevision(ctx)).toBe(r0 + 1);
    await ingest(ctx, fx("order-created", order)); // sama persis: tidak berubah
    expect(await maxRevision(ctx)).toBe(r0 + 1);
    await ingest(ctx, fullPaid(order)); // order + payment
    expect(await maxRevision(ctx)).toBe(r0 + 3);
    expect(await kindsSince(r0)).toEqual(["order", "order", "payment"]);
    const rows = (await ctx.pool.query("select revision::int8::text as revision, entity_id, event_id is not null as ada_event from change_outbox where store_id = $1 and revision > $2 order by revision", [ctx.demo.storeUuid, r0])).rows;
    expect(rows.map((r) => r.revision)).toEqual([String(r0 + 1), String(r0 + 2), String(r0 + 3)]);
    expect(rows.every((r) => r.entity_id === order && r.ada_event)).toBe(true); // tanpa PII: hanya ID order
  });

  it("tidak membuat pekerjaan pesan selain penanda pascapembelian tunggal saat paid pertama", async () => {
    const order = uid("JOB");
    const before = await count(ctx, "select 1 from jobs where queue <> 'inbox'");
    await ingest(ctx, fx("order-created", order));
    expect(await count(ctx, "select 1 from jobs where queue <> 'inbox'")).toBe(before); // pending: tidak ada
    await ingest(ctx, fullPaid(order));
    await ingest(ctx, fx("payment-settled", order));
    expect(await count(ctx, "select 1 from jobs where queue <> 'inbox'")).toBe(before + 1);
  });
});

describe("isolasi toko", () => {
  it("event pada koneksi toko B hanya menulis toko B walau payload memuat toko lain; ID order sama di dua toko independen", async () => {
    const order = uid("ISO");
    const e = fullPaid(order);
    (e.data as Record<string, unknown>).store_id = "store-demo";
    await ingest(ctx, e, {}, ctx.storeB.connectionId);
    expect(await orderRow(ctx, order, ctx.storeB.storeUuid)).toBeDefined();
    expect(await orderRow(ctx, order, ctx.demo.storeUuid)).toBeUndefined();
    await ingest(ctx, fullPaid(order)); // toko demo, ID order sama
    expect((await orderRow(ctx, order, ctx.demo.storeUuid))!.id).not.toBe((await orderRow(ctx, order, ctx.storeB.storeUuid))!.id);
    // revisi toko B tidak ikut naik karena event toko demo
    const b0 = await maxRevision(ctx, ctx.storeB.storeUuid);
    await ingest(ctx, fx("payment-settled", order));
    expect(await maxRevision(ctx, ctx.storeB.storeUuid)).toBe(b0);
  });
});
