// SKU Scalev yang belum terpetakan: webhook dengan variant_id tanpa product_map menyimpan ID varian pada baris item,
// sehingga muncul di daftar SKU belum terpetakan; varian yang sudah terpetakan tidak muncul.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cloneSeeded, fx, ingest, orderRow, uid, type ScalevCtx } from "./scalev-helpers";

let ctx: ScalevCtx;
beforeAll(async () => {
  ctx = await cloneSeeded();
});
afterAll(async () => {
  await ctx.drop();
});

const items = (list: { line: string; variant: string | null; net: number }[]) => ({
  created_at: "2026-12-10T09:00:00+07:00",
  goods_net: list.reduce((s, i) => s + i.net, 0),
  invoice_total: list.reduce((s, i) => s + i.net, 0),
  order_status: "confirmed",
  items: list.map((i) => ({ line_id: i.line, variant_id: i.variant, quantity: 1, net: i.net })),
});

const unmapped = async () =>
  (
    await ctx.pool.query<{ variant: string | null; lines: string; value: string }>(
      `select oi.external_variant_id as variant, count(*)::text as lines, sum(oi.line_net)::text as value
         from order_items oi where oi.store_id = $1 and oi.product_id is null group by 1 order by 1 nulls last`,
      [ctx.demo.storeUuid],
    )
  ).rows;

describe("SKU belum terpetakan dari webhook Scalev", () => {
  it("varian tanpa product_map tersimpan dengan ID varian; varian terpetakan tidak masuk daftar", async () => {
    const order = uid("SKU1");
    const out = await ingest(ctx, fx("payment-received", order, uid("evt"), { data: items([{ line: "L1", variant: "0", net: 100000 }, { line: "L2", variant: "SCV-BARU-1", net: 40000 }, { line: "L3", variant: null, net: 10000 }]) }));
    expect(out.status).toBe("applied");
    const row = (await orderRow(ctx, order))!;
    const lines = await ctx.pool.query("select external_line, external_variant_id, product_id is not null as mapped from order_items where order_id = $1 order by external_line", [row.id]);
    expect(lines.rows).toEqual([
      { external_line: "L1", external_variant_id: "0", mapped: true },
      { external_line: "L2", external_variant_id: "SCV-BARU-1", mapped: false },
      { external_line: "L3", external_variant_id: null, mapped: false },
    ]);
    expect(await unmapped()).toEqual([
      { variant: "SCV-BARU-1", lines: "1", value: "40000" },
      { variant: null, lines: "1", value: "10000" },
    ]);
  });

  it("event ulang dengan isi sama tidak menambah baris maupun revisi; setelah varian dipetakan, baris diperbarui dari event berikutnya", async () => {
    const order = uid("SKU2");
    const payload = () => fx("payment-received", order, uid("evt"), { data: items([{ line: "L1", variant: "SCV-BARU-2", net: 70000 }]) });
    expect(await ingest(ctx, payload())).toMatchObject({ status: "applied" });
    expect(await ingest(ctx, payload())).toMatchObject({ status: "applied", revisions: 0 });
    const before = (await unmapped()).find((u) => u.variant === "SCV-BARU-2");
    expect(before).toEqual({ variant: "SCV-BARU-2", lines: "1", value: "70000" });

    const prod = await ctx.pool.query<{ product_id: string }>("select product_id from product_map where store_id = $1 limit 1", [ctx.demo.storeUuid]);
    // produk baru khusus varian ini (satu varian toko per produk internal)
    const p = await ctx.pool.query<{ id: string }>("insert into products (sku, name, price) values ('SIM-BARU-2', 'Produk Baru', 70000) returning id");
    await ctx.pool.query("insert into product_map (product_id, store_id, external_variant_id) values ($1, $2, 'SCV-BARU-2')", [p.rows[0]!.id, ctx.demo.storeUuid]);
    expect(prod.rows.length).toBe(1);
    expect(await ingest(ctx, payload())).toMatchObject({ status: "applied" });
    expect((await unmapped()).some((u) => u.variant === "SCV-BARU-2")).toBe(false);
  });
});
