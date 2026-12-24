// Jejak atribusi dari order Scalev (webhook, tarik ulang, backfill) dan gambar katalog tersimpan sampai ke produk.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { backfillTouches } from "../../src/server/scalev/backfill-touches";
import { sinkronToko } from "../../src/server/scalev/catalog-sync";
import { parseAttribution } from "../../src/server/scalev/payload";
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
  (await ctx.pool.query<{ match_by: string | null; fbclid: string | null; click_ref: string | null; evidence_kind: string | null; match_status: string | null; ad_id: string | null; touched_at: Date | null; kind: string | null; utm: Record<string, string> | null }>(
    `select t.match_by, t.fbclid, t.click_ref, t.evidence_kind, t.match_status, t.ad_id::text, t.touched_at, c.kind, t.utm from orders o
       left join touches t on t.order_id = o.id and t.origin = 'scalev'
       left join credits c on c.order_id = o.id and c.kind <> 'assist'
      where o.store_id = $1 and o.external_id = $2`,
    [ctx.demo.storeUuid, order],
  )).rows;

describe("jejak dari webhook", () => {
  it("UTM ber-ID iklan: satu jejak checkout_utm berkredit; event berulang dan event tanpa UTM tidak menggandakan atau menghapus", async () => {
    const o = uid("ATR1");
    await ingest(ctx, fx("order-created", o, uid("evt"), { data: utm() }));
    await ingest(ctx, fx("payment-received", o, uid("evt"), { data: utm() }));
    await ingest(ctx, fx("payment-received", o)); // tanpa UTM
    const s = await state(o);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ evidence_kind: "checkout_utm", match_status: "matched", match_by: "id", ad_id: adId, kind: "primary", touched_at: ORDERED });
  });

  it("_fbc berwaktu + ID iklan: kredit paid ke iklan itu", async () => {
    const o = uid("ATR2");
    await ingest(ctx, fx("payment-received", o, uid("evt"), { data: { ...utm(), _fbc: fbc(30) } }));
    expect((await state(o))[0]).toMatchObject({ evidence_kind: "click_id", ad_id: adId, kind: "primary" });
  });

  it("klik bertanggal sesudah order tidak dipercaya; UTM organik tidak jadi iklan", async () => {
    const a = uid("ATR3");
    await ingest(ctx, fx("payment-received", a, uid("evt"), { data: { ...utm(), _fbc: fbc(-30) } }));
    expect((await state(a))[0]).toMatchObject({ evidence_kind: "checkout_utm", kind: "primary" });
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

// Parameter URL iklan pemilik: utm_content berisi NAMA iklan, medium berisi penempatan, fbclid tanpa _fbc.
describe("cocok nama iklan (attr-2)", () => {
  const NAMA = "Kajian Sore | Paket A + Bonus";
  let n = 0;
  const iklan = async (name: string) =>
    (await ctx.admin.query<{ id: string }>(
      "insert into ads (account_id, adset_id, ad_ext, name) select account_id, adset_id, $2, $3 from ads where id = $1 returning id::text",
      [adId, `88000000000${++n}`, name])).rows[0]!.id;
  const pemilik = (content: string) => ({ utm_source: "FacebookAds", utm_medium: "Facebook_Mobile_Feed", utm_campaign: "Kampanye", utm_content: content, fbclid: "IwAR-uji" });
  const order = async (kode: string, data: Record<string, unknown>) => {
    const o = uid(kode);
    await ingest(ctx, fx("payment-received", o, uid("evt"), { data }));
    return o;
  };

  it("nama unik (mentah, %20, +, spasi ganda) berkredit; fbclid disimpan tanpa jadi klik", async () => {
    const id = await iklan(NAMA);
    for (const content of [NAMA, encodeURIComponent(NAMA), "Kajian+Sore+%7C+Paket+A+%2B+Bonus", "  Kajian  Sore | Paket A + Bonus "]) {
      const o = await order("NM", pemilik(content));
      expect((await state(o))[0]).toMatchObject({ evidence_kind: "checkout_utm", match_status: "matched", match_by: "name", ad_id: id, kind: "primary", fbclid: "IwAR-uji", click_ref: null });
    }
    // huruf besar-kecil berbeda, atau sumber bukan Meta: tidak dicocokkan
    expect((await state(await order("NMC", pemilik(NAMA.toLowerCase()))))[0]).toMatchObject({ match_status: "unmatched", match_by: null, kind: "checkout_utm" });
    expect((await state(await order("NMG", { utm_source: "google", utm_medium: "cpc", utm_content: NAMA })))[0]).toMatchObject({ match_status: "unmatched", ad_id: null });
  });

  it("webhook yang hanya membawa metadata.event_source_url berkredit lewat nama", async () => {
    const id = await iklan("Materi Dari URL");
    const url = "https://toko.example/checkout?utm_source=FacebookAds&utm_medium=Facebook_Mobile_Feed&utm_content=Materi+Dari+URL&fbclid=IwAR-url";
    const o = await order("URL", { metadata: { event_source_url: url } });
    expect((await state(o))[0]).toMatchObject({ match_status: "matched", match_by: "name", ad_id: id, kind: "primary", fbclid: "IwAR-url" });
  });

  it("detail dari rekonsiliasi malam melengkapi jejak webhook yang sama: utm_* menang, fbc jadi klik, webhook ulang tidak menimpa", async () => {
    const id = await iklan("Materi Detail");
    const url = "https://toko.example/c?utm_source=FacebookAds&utm_medium=Feed&utm_content=nama-basi-di-url";
    const o = await order("DTL", { metadata: { event_source_url: url } });
    expect((await state(o))[0]).toMatchObject({ kind: "checkout_utm", evidence_kind: "checkout_utm" });
    const klik = fbc(20);
    const at = new Date("2026-12-10T03:00:00Z");
    const src = new FakeScalevSource().put({
      externalId: o, orderedAt: ORDERED, orderStatus: "confirmed", paymentStatus: "paid", paidAt: at, settledAt: null, goodsNet: 150000, invoiceTotal: 160000, payRef: null,
      customer: null, items: [{ line: "L1", variantId: "0", qty: 1, net: 100000 }, { line: "L2", variantId: "1", qty: 1, net: 50000 }], payment: null, refund: null,
      attribution: parseAttribution({ metadata: { utm_source: "FacebookAds", utm_content: "Materi Detail", fbc: klik, event_source_url: url } }), updatedAt: ORDERED,
    });
    const run = (kind: "reconcile" | "nightly") => runScalevReconcile(ctx.pool, src, { connectionId: ctx.demo.connectionId, kind, from: ORDERED, to: null, now: () => at });
    const biasa = await run("reconcile");
    expect(biasa.fetched).toBe(0); // order tidak berubah: rekonsiliasi biasa tidak membaca detail
    expect((await run("nightly")).fetched).toBeGreaterThanOrEqual(1);
    const sesudah = { evidence_kind: "click_id", click_ref: klik, match_by: "name", ad_id: id, kind: "primary", touched_at: new Date(ORDERED.getTime() - 20 * 60_000) };
    expect((await state(o))[0]).toMatchObject(sesudah);
    await ingest(ctx, fx("payment-received", o, uid("evt"), { data: { metadata: { event_source_url: url } } }));
    const s = await state(o);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject(sesudah);
    expect(s[0]!.utm).toMatchObject({ utm_content: "Materi Detail", utm_medium: "Feed" });
  });

  it("nama dipakai dua iklan = ambigu tanpa kredit; hasil lama tidak berubah saat nama diganti atau digandakan", async () => {
    await iklan("Nama Ganda");
    await iklan("Nama Ganda");
    expect((await state(await order("GD", pemilik("Nama Ganda"))))[0]).toMatchObject({ match_status: "ambiguous", ad_id: null, kind: "ambiguous" });

    const id = await iklan("Nama Awal");
    const o = uid("RN");
    await ingest(ctx, fx("order-created", o, uid("evt"), { data: pemilik("Nama Awal") }));
    await ctx.admin.query("update ads set name = 'Nama Sesudah Diganti' where id = $1", [id]);
    await iklan("Nama Awal");
    await ingest(ctx, fx("payment-received", o, uid("evt"), { data: pemilik("Nama Awal") }));
    expect((await state(o))[0]).toMatchObject({ match_status: "matched", match_by: "name", ad_id: id, kind: "primary" });
  });

  it("ID iklan yang menyusul lewat utm_term menggantikan cocok-nama", async () => {
    await iklan("Nama Dengan ID");
    const o = await order("TM", { ...pemilik("Nama Dengan ID"), utm_term: adExt });
    expect((await state(o))[0]).toMatchObject({ match_status: "matched", match_by: "id", ad_id: adId, kind: "primary" });
  });

  it("backfill menerapkan ulang order yang sudah punya jejak dan menghitung ID, nama, ambigu, tanpa UTM", async () => {
    const o = await order("BFNM", pemilik("Iklan Menyusul"));
    expect((await state(o))[0]).toMatchObject({ match_status: "unmatched", kind: "checkout_utm" });
    await iklan("Iklan Menyusul");
    const sejak = new Date("2026-12-01T00:00:00Z");
    const kering = await backfillTouches(ctx.pool, { terapkan: false, sejak });
    expect(kering.galat).toEqual([]);
    expect(kering.jejak_diperbarui).toBeGreaterThanOrEqual(1);
    expect(kering.cocok_nama).toBeGreaterThanOrEqual(5);
    expect(kering.cocok_id).toBeGreaterThanOrEqual(1);
    expect(kering.ambigu).toBe(1);
    const total = (await ctx.pool.query<{ n: number }>("select count(*)::int as n from orders o where ordered_at >= $1 and order_status <> 'draft' and not exists (select 1 from touches t where t.order_id = o.id and t.origin = 'scalev' and t.utm <> '{}'::jsonb)", [sejak])).rows[0]!.n;
    expect(kering.tanpa_utm).toBe(total);
    expect(kering.utm_url).toBeGreaterThanOrEqual(1);
    expect(kering.utm_detail).toBeGreaterThanOrEqual(1);
    expect((await state(o))[0]).toMatchObject({ kind: "checkout_utm" });
    await backfillTouches(ctx.pool, { terapkan: true, sejak });
    expect((await state(o))[0]).toMatchObject({ match_by: "name", kind: "primary" });
    const ulang = await backfillTouches(ctx.pool, { terapkan: true, sejak });
    expect([ulang.jejak_baru, ulang.jejak_diperbarui]).toEqual([0, 0]);

    const toko = (await ctx.pool.query<{ code: string }>("select code from stores where id = $1", [ctx.demo.storeUuid])).rows[0]!.code;
    const repo = createPostgresRepository({ fixtures: false, live: true, db: () => ctx.pool });
    expect((await repo.getOrders(toko)).filter((x) => x.byName).length).toBeGreaterThanOrEqual(5);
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
    expect((await state(o))[0]).toMatchObject({ evidence_kind: "checkout_utm", kind: "primary" });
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
