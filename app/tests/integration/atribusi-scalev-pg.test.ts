// Jejak atribusi dari order Scalev (webhook, tarik ulang, backfill) dan gambar katalog tersimpan sampai ke produk.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { backfillTouches } from "../../src/server/scalev/backfill-touches";
import { sinkronToko } from "../../src/server/scalev/catalog-sync";
import { FakeScalevSource } from "../../src/server/scalev/read-client";
import { runScalevReconcile } from "../../src/server/scalev/reconcile";
import { createPostgresRepository } from "../../src/server/repo/postgres";
import { cloneSeeded, fx, ingest, orderRow, uid, type ScalevCtx } from "./scalev-helpers";

let ctx: ScalevCtx;
let adExt: string;
let adId: string;
beforeAll(async () => {
  ctx = await cloneSeeded();
  ({ ad_ext: adExt, id: adId } = (await ctx.pool.query<{ ad_ext: string; id: string }>(
    "select a.ad_ext, a.id::text from ads a join ad_store_links l on l.account_id = a.account_id where l.store_id = $1 order by a.ad_ext limit 1",
    [ctx.demo.storeUuid],
  )).rows[0]!);
});
afterAll(async () => {
  await ctx.drop();
});

const ORDERED = new Date("2026-12-10T02:00:00Z"); // created_at fixture
const fbc = (menitSebelum: number) => `fb.1.${ORDERED.getTime() - menitSebelum * 60_000}.KlikUji`;
const utm = () => ({ utm_source: "facebook", utm_medium: "paid_social", utm_content: adExt });

const state = async (order: string) =>
  (await ctx.pool.query<{ evidence_kind: string | null; match_status: string | null; ad_id: string | null; touched_at: Date | null; kind: string | null; utm: Record<string, string> | null }>(
    `select t.evidence_kind, t.match_status, t.ad_id::text, t.touched_at, c.kind, t.utm from orders o
       left join touches t on t.order_id = o.id and t.origin = 'scalev'
       left join credits c on c.order_id = o.id and c.kind <> 'assist'
      where o.store_id = $1 and o.external_id = $2`,
    [ctx.demo.storeUuid, order],
  )).rows;

describe("jejak dari webhook", () => {
  it("UTM saja: satu jejak checkout_utm, tanpa kredit iklan; event berulang dan event tanpa UTM tidak menggandakan atau menghapus", async () => {
    const o = uid("ATR1");
    await ingest(ctx, fx("order-created", o, uid("evt"), { data: utm() }));
    await ingest(ctx, fx("payment-received", o, uid("evt"), { data: utm() }));
    await ingest(ctx, fx("payment-received", o)); // tanpa UTM
    const s = await state(o);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ evidence_kind: "checkout_utm", match_status: "matched", ad_id: adId, kind: "checkout_utm", touched_at: ORDERED });
  });

  it("_fbc berwaktu + ID iklan: kredit paid ke iklan itu", async () => {
    const o = uid("ATR2");
    await ingest(ctx, fx("payment-received", o, uid("evt"), { data: { ...utm(), _fbc: fbc(30) } }));
    expect((await state(o))[0]).toMatchObject({ evidence_kind: "click_id", ad_id: adId, kind: "primary" });
  });

  it("klik bertanggal sesudah order tidak dipercaya; UTM organik tidak jadi iklan", async () => {
    const a = uid("ATR3");
    await ingest(ctx, fx("payment-received", a, uid("evt"), { data: { ...utm(), _fbc: fbc(-30) } }));
    expect((await state(a))[0]).toMatchObject({ evidence_kind: "checkout_utm", kind: "checkout_utm" });
    const b = uid("ATR4");
    await ingest(ctx, fx("payment-received", b, uid("evt"), { data: { utm_source: "instagram", utm_medium: "organic" } }));
    expect((await state(b))[0]).toMatchObject({ evidence_kind: "none", kind: "organic" });
  });

  it("order tanpa UTM tidak membuat jejak atau kredit", async () => {
    const o = uid("ATR5");
    await ingest(ctx, fx("payment-received", o));
    expect((await state(o))[0]).toMatchObject({ evidence_kind: null, kind: null });
  });
});

describe("tarik ulang", () => {
  it("UTM dari API baca membuat satu jejak walau dijalankan dua kali; iklan yang tersinkron belakangan dicocokkan", async () => {
    const o = uid("REC");
    const nanti = "990000000000123";
    await ingest(ctx, fx("order-created", o));
    const at = new Date("2026-12-10T03:00:00Z");
    const src = new FakeScalevSource().put({
      externalId: o, orderedAt: ORDERED, orderStatus: "confirmed", paymentStatus: "paid", paidAt: at, settledAt: null, goodsNet: 150000, invoiceTotal: 160000, payRef: null,
      customer: null, items: [{ line: "L1", variantId: "0", qty: 1, net: 100000 }, { line: "L2", variantId: "1", qty: 1, net: 50000 }], payment: null, refund: null,
      attribution: { utm: { utm_content: nanti }, click: { ref: fbc(5), at: new Date(ORDERED.getTime() - 300_000) } }, updatedAt: at,
    });
    const run = () => runScalevReconcile(ctx.pool, src, { connectionId: ctx.demo.connectionId, kind: "reconcile", from: ORDERED, to: null, now: () => at });
    await run();
    await run();
    // Tanpa utm_source dan iklan belum ada: belum dianggap berbayar.
    expect(await state(o)).toMatchObject([{ match_status: "unmatched", ad_id: null, evidence_kind: "none", kind: "unmatched" }]);

    const ad = (await ctx.admin.query<{ id: string }>(
      "insert into ads (account_id, adset_id, ad_ext, name) select account_id, adset_id, $2, 'Iklan baru' from ads where id = $1 returning id::text", [adId, nanti])).rows[0]!;
    await run();
    expect((await state(o))[0]).toMatchObject({ match_status: "matched", ad_id: ad.id });
    // Cookie klik yang disimpan sejak awal kini menjadi bukti klik ke iklan itu.
    expect((await state(o))[0]).toMatchObject({ evidence_kind: "click_id", kind: "primary" });
    expect(await state(o)).toHaveLength(1);
    await ctx.admin.query("delete from credits where touch_id in (select id from touches where ad_id = $1)", [ad.id]);
    await ctx.admin.query("delete from touches where ad_id = $1", [ad.id]);
    await ctx.admin.query("delete from ads where id = $1", [ad.id]);
  });
});

describe("backfill", () => {
  it("dry-run tidak menulis; --terapkan menulis sekali; jalankan ulang = sama", async () => {
    const o = uid("BF");
    await ingest(ctx, fx("payment-received", o, uid("evt"), { data: { ...utm(), _fbc: fbc(10) } }));
    const id = (await orderRow(ctx, o))!.id;
    await ctx.admin.query("delete from credits where order_id = $1", [id]);
    await ctx.admin.query("delete from touches where order_id = $1", [id]);
    const sejak = new Date("2026-12-01T00:00:00Z");

    const kering = await backfillTouches(ctx.pool, { terapkan: false, sejak });
    expect(kering.galat).toEqual([]);
    expect(kering.jejak_baru).toBe(1);
    expect(kering.bidang).toContain("webhook:utm_content");
    expect(JSON.stringify(kering)).not.toContain("KlikUji");
    expect((await state(o))[0]).toMatchObject({ evidence_kind: null, kind: null });

    const nyata = await backfillTouches(ctx.pool, { terapkan: true, sejak });
    expect(nyata.jejak_baru).toBe(1);
    expect((await state(o))[0]).toMatchObject({ kind: "primary", ad_id: adId });
    const ulang = await backfillTouches(ctx.pool, { terapkan: true, sejak });
    expect([ulang.jejak_baru, ulang.jejak_diperbarui]).toEqual([0, 0]);
  });

  it("--api mengisi order tanpa payload tersimpan dari sumber baca", async () => {
    const o = uid("BFAPI");
    await ingest(ctx, fx("payment-received", o));
    const at = new Date("2026-12-10T02:05:00Z");
    const src = new FakeScalevSource().put({
      externalId: o, orderedAt: ORDERED, orderStatus: "confirmed", paymentStatus: "paid", paidAt: at, settledAt: null, goodsNet: 150000, invoiceTotal: 160000, payRef: null,
      customer: null, items: [], payment: null, refund: null, attribution: { utm: utm(), click: null }, updatedAt: at,
    });
    const r = await backfillTouches(ctx.pool, { terapkan: true, sejak: new Date("2026-12-01T00:00:00Z"), klienUntuk: () => src });
    expect(r.detail_api_dibaca).toBeGreaterThan(0);
    expect((await state(o))[0]).toMatchObject({ evidence_kind: "checkout_utm", kind: "checkout_utm" });
  });
});

describe("gambar katalog", () => {
  it("tersimpan saat sinkron dan ikut pada produk toko", async () => {
    const toko = (await ctx.pool.query<{ id: string; code: string; external_id: string | null }>("select id::text, code, external_id from stores where id = $1", [ctx.demo.storeUuid])).rows[0]!;
    const url = "https://cdn.scalev.id/uji/sampul.jpg";
    const r = await sinkronToko(ctx.pool, toko, {
      env: { mode: "live", connectorsEnabled: true }, terapkan: true,
      katalog: [{ variantId: "IMG-V1", productId: "IMG-P1", nama: "Produk Bergambar", itemType: "digital", jenis: "E-book", harga: 1000, ref: null, gambar: url }],
    });
    expect(r.gambar).toEqual({ varian: 1, host: ["cdn.scalev.id"] });
    const produk = await createPostgresRepository({ fixtures: false, db: () => ctx.pool }).getProducts(toko.code);
    expect(produk.filter((p) => p.image).map((p) => [p.name, p.image])).toEqual([["Produk Bergambar", url]]);
  });
});
