// Nomor HP pelanggan dari order Scalev menjadi identitas telepon terenkripsi (keputusan MZ 25 Des 2026): webhook, tarik
// ulang, balasan dan STOP WooWa, hapus data, retensi, backfill, dan nomor tidak bocor ke log atau respons.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { effectivePermissions } from "@/domain/permissions";
import type { AuthContext } from "@/server/auth";
import { isRestricted, UNRESTRICTED } from "@/server/auth-grants";
import { getContact } from "@/server/crm/contacts";
import { closePool } from "@/server/db/pool";
import { requestDataChange } from "@/server/privacy/erase";
import { applyInboxEvent } from "@/server/scalev/apply";
import { backfillPhones } from "@/server/scalev/backfill-phones";
import { FakeScalevSource } from "@/server/scalev/read-client";
import { runScalevReconcile } from "@/server/scalev/reconcile";
import type { OrderSnapshot } from "@/server/scalev/types";
import { decryptValue, phoneDestKey } from "@/server/woowa/identity";
import { receiveWoowaWebhook } from "@/server/woowa/inbound";
import { useTestMode } from "./auth-helpers";
import { cloneSeeded, eventIdOf, fx, ingest, orderRow, receive, uid, type ScalevCtx } from "./scalev-helpers";

let ctx: ScalevCtx;
let owner: AuthContext;
beforeAll(async () => {
  ctx = await cloneSeeded();
  useTestMode(ctx.url);
  const id = (await ctx.pool.query<{ id: string }>("select id from users where login = 'owner@ngajigaes.test'")).rows[0]!.id;
  owner = {
    user: { id, login: "owner", name: "owner", initials: "XX", role: "owner", roles: ["owner"] }, role: "owner", storeId: "store-demo", storeUuid: ctx.demo.storeUuid,
    grants: UNRESTRICTED, permissions: effectivePermissions("owner", isRestricted(UNRESTRICTED)), simulation: true, sessionId: null, mfaVerifiedAt: null,
  };
});
afterAll(async () => {
  await closePool();
  await ctx.drop();
});

const ENV = { WOOWA_WEBHOOK_TOKEN: "t".repeat(40), WOOWA_WEBHOOK_STORE: "store-demo" };
const wa = (from: string, message: string) => receiveWoowaWebhook(ctx.pool, Buffer.from(JSON.stringify({ from, message, id: uid("wa") })), ENV);
const identities = async (contactId: string) =>
  (await ctx.pool.query<{ namespace: string; lookup_hash: string; value_enc: string; verified_at: Date | null }>(
    "select namespace, lookup_hash, value_enc, verified_at from identities where contact_id = $1 and kind = 'phone' order by created_at, id", [contactId])).rows;
const numbers = async (contactId: string) => (await identities(contactId)).map((i) => decryptValue(i.value_enc)).sort();
const contactOf = async (order: string) => (await orderRow(ctx, order))!.contact_id!;
const customer = (cid: string, phone?: string) => ({ data: { customer: { id: cid, name: "Pelanggan Nomor", ...(phone ? { phone } : {}) } } });
const n = async (sql: string, v: unknown[] = []) => Number((await ctx.pool.query<{ n: string }>(sql, v)).rows[0]!.n);

const AT = new Date("2026-12-10T03:00:00Z");
const snap = (order: string, cust: OrderSnapshot["customer"]): OrderSnapshot => ({
  externalId: order, orderedAt: AT, orderStatus: "confirmed", paymentStatus: "paid", paidAt: AT, settledAt: null, goodsNet: 100000, invoiceTotal: 100000, payRef: null,
  customer: cust, items: [{ line: "L1", variantId: "0", qty: 1, net: 100000 }], payment: null, refund: null, updatedAt: AT,
});

describe("webhook", () => {
  it("menyimpan satu identitas terenkripsi tanpa verified_at; ulangan dan format lain tidak menggandakan; nomor baru menambah", async () => {
    const o = uid("HP1");
    const c = `CUST-${o}`;
    await ingest(ctx, fx("order-created", o, uid("evt"), customer(c, "0812-9001-0001")));
    const id = await contactOf(o);
    const [first] = await identities(id);
    expect(first).toMatchObject({ namespace: "wa", lookup_hash: phoneDestKey("+6281290010001"), verified_at: null });
    expect(first!.value_enc).toMatch(/^v1:/);
    expect(decryptValue(first!.value_enc)).toBe("+6281290010001");

    await ingest(ctx, fx("payment-received", o, uid("evt"), customer(c, "+62 812 9001 0001")));
    await ingest(ctx, fx("payment-received", uid("HP1b"), uid("evt"), customer(c, "6281290010001")));
    expect(await identities(id)).toHaveLength(1);

    await ingest(ctx, fx("payment-settled", o, uid("evt"), customer(c, "081290010002")));
    expect(await numbers(id)).toEqual(["+6281290010001", "+6281290010002"]);
  });

  it("nomor tidak valid atau tanpa bidang: order tetap masuk, tanpa identitas; jalan juga dengan peran worker", async () => {
    const o = uid("HP2");
    await ingest(ctx, fx("order-created", o, uid("evt"), customer(`CUST-${o}`, "0812-34")));
    await ingest(ctx, fx("payment-received", o));
    expect(await identities(await contactOf(o))).toHaveLength(0);

    const w = uid("HP2w");
    const body = fx("order-created", w, uid("evt"), customer(`CUST-${w}`, "081290010003"));
    await receive(ctx, body);
    expect((await applyInboxEvent(ctx.worker, await eventIdOf(ctx, String(body.unique_id)))).status).toBe("applied");
    expect(await numbers(await contactOf(w))).toEqual(["+6281290010003"]);
  });
});

describe("tarik ulang", () => {
  it("menyimpan identitas dari detail order; menjalankan ulang tidak menggandakan", async () => {
    const o = uid("HP3");
    const src = new FakeScalevSource().put(snap(o, { externalId: `CUST-${o}`, name: "Pelanggan Tarik", phone: "+6281290010004" }));
    const run = (kind: "reconcile" | "manual") => runScalevReconcile(ctx.pool, src, { connectionId: ctx.demo.connectionId, kind, from: AT, to: null, now: () => AT });
    await run("reconcile");
    await run("manual");
    const id = await contactOf(o);
    expect(await numbers(id)).toEqual(["+6281290010004"]);
  });
});

describe("WooWa masuk", () => {
  it("balasan dari nomor order menjadi tugas Balas pelanggan; STOP mencabut izin dan memblokir", async () => {
    const o = uid("HP4");
    await ingest(ctx, fx("order-created", o, uid("evt"), customer(`CUST-${o}`, "081290010005")));
    const id = await contactOf(o);
    await wa("6281290010005@c.us", "halo kak");
    expect((await ctx.pool.query("select outcome from woowa_inbound order by received_at desc limit 1")).rows).toEqual([{ outcome: "reply" }]);
    expect(await n("select count(*)::text as n from tasks where contact_id = $1 and kind = 'reply' and title = 'Balas pelanggan'", [id])).toBe(1);

    await wa("6281290010005", "STOP");
    expect((await ctx.pool.query("select ng_contact_consent($1, 'marketing') as s", [id])).rows).toEqual([{ s: "revoked" }]);
    expect(await n("select count(*)::text as n from message_blocks where store_id = $1 and dest_key = $2", [ctx.demo.storeUuid, phoneDestKey("+6281290010005")])).toBe(1);
  });
});

describe("privasi", () => {
  it("nomor tidak muncul di catatan, antrean, atau respons; hapus data membuang identitas dan order lama tidak menghidupkannya", async () => {
    const o = uid("HP5");
    const body = fx("order-created", o, uid("evt"), customer(`CUST-${o}`, "081290019999"));
    await ingest(ctx, body);
    const id = await contactOf(o);
    await wa("6281290019999", "halo");
    await wa("6281290019999", "STOP");

    const bocor = async (label: string) => {
      for (const t of ["audit_log", "change_outbox", "jobs", "sync_runs", "woowa_inbound", "tasks", "contact_replies", "consent_log", "message_blocks", "identities", "messages", "data_subject_requests"]) {
        expect(await n(`select count(*)::text as n from ${t} x where to_jsonb(x)::text like '%81290019999%'`), `${label}: ${t}`).toBe(0);
      }
      expect(await n("select count(*)::text as n from event_inbox where coalesce(last_error, '') like '%81290019999%'")).toBe(0);
      expect(JSON.stringify(await getContact(owner, id))).not.toContain("81290019999");
    };
    await bocor("sesudah balasan");
    expect((await getContact(owner, id)).identities).toEqual([expect.objectContaining({ kind: "phone", verified: false })]);

    await requestDataChange(owner, { contact_id: id, kind: "erase", reason: "Permintaan pelanggan untuk uji" });
    expect((await identities(id)).map((i) => [i.value_enc, i.lookup_hash === phoneDestKey("+6281290019999")])).toEqual([["erased:v1", false]]);
    await bocor("sesudah hapus");
    expect(await n("select count(*)::text as n from event_inbox where payload::text like '%81290019999%'")).toBe(0);

    // Order lama diterapkan lagi (tarik ulang): kontak yang sudah dihapus tidak mendapat nomor baru.
    const src = new FakeScalevSource().put({ ...snap(o, { externalId: `CUST-${o}`, name: "Pelanggan", phone: "+6281290019999" }), goodsNet: 150000, invoiceTotal: 160000, items: null });
    await runScalevReconcile(ctx.pool, src, { connectionId: ctx.demo.connectionId, kind: "reconcile", from: AT, to: null, now: () => AT });
    expect(src.calls.get).toBeGreaterThan(0);
    expect((await identities(id)).map((i) => i.value_enc)).toEqual(["erased:v1"]);
  });

  it("nomor yang dikosongkan retensi tidak diisi ulang oleh order lama, hanya oleh order baru", async () => {
    const o = uid("HP6");
    const c = `CUST-${o}`;
    await ingest(ctx, fx("order-created", o, uid("evt"), customer(c, "081290010006")));
    const id = await contactOf(o);
    await ctx.admin.query("update identities set value_enc = 'erased:v1' where contact_id = $1", [id]);
    await ingest(ctx, fx("payment-received", o, uid("evt"), customer(c, "081290010006")));
    expect(await numbers(id)).toEqual([null]);
    await ingest(ctx, fx("order-created", uid("HP6b"), uid("evt"), customer(c, "081290010006")));
    expect(await numbers(id)).toEqual(["+6281290010006"]);
  });
});

describe("backfill", () => {
  it("kering hanya angka, terapkan menulis sekali; detail API melengkapi order tanpa payload bernomor", async () => {
    const sejak = new Date("2026-12-01T00:00:00Z");
    const [a, b, c] = [uid("HP7a"), uid("HP7b"), uid("HP7c")];
    for (const [o, phone] of [[a, "081290010007"], [b, "0812-34"], [c, undefined]] as const) await ingest(ctx, fx("order-created", o!, uid("evt"), customer(`CUST-${o}`, phone)));
    const [ida, idb, idc] = [await contactOf(a), await contactOf(b), await contactOf(c)];
    await ctx.admin.query("delete from identities where contact_id = $1", [ida]);
    const semua = () => n("select count(*)::text as n from identities");
    const awal = await semua();

    const kering = await backfillPhones(ctx.pool, { terapkan: false, sejak });
    expect(await semua()).toBe(awal);
    expect(kering).toMatchObject({ disimpan: false, detail_api_dibaca: 0, galat: [] });
    expect(kering.identitas_baru).toBeGreaterThanOrEqual(1);
    expect(kering.nomor_tidak_valid).toBeGreaterThanOrEqual(1);
    expect(kering.tanpa_bidang).toBeGreaterThanOrEqual(1);
    expect(kering.order_dibaca).toBe(kering.nomor_valid + kering.nomor_tidak_valid + kering.tanpa_bidang);
    expect(kering.bidang).toContain("webhook:customer.phone");
    expect(JSON.stringify(kering)).not.toMatch(/8\d{9}|Pelanggan/);

    const terap = await backfillPhones(ctx.pool, { terapkan: true, sejak });
    expect(terap.identitas_baru).toBe(kering.identitas_baru);
    expect(terap.kontak_tanpa_nomor).toBe(kering.kontak_tanpa_nomor);
    expect(await semua()).toBe(awal + terap.identitas_baru);
    expect(await numbers(ida)).toEqual(["+6281290010007"]);
    expect((await backfillPhones(ctx.pool, { terapkan: true, sejak })).identitas_baru).toBe(0);

    const src = new FakeScalevSource().put({ ...snap(c, { externalId: `CUST-${c}`, name: "Pelanggan", phone: "+6281290010008" }) });
    const api = await backfillPhones(ctx.pool, { terapkan: true, sejak, klienUntuk: () => src });
    expect(api.detail_api_dibaca).toBeGreaterThanOrEqual(1);
    expect(api.identitas_baru).toBe(1);
    expect(api.kontak_tanpa_nomor).toBe(terap.kontak_tanpa_nomor - 1);
    expect(await numbers(idc)).toEqual(["+6281290010008"]);
    expect(await numbers(idb)).toEqual([]);
  });
});
