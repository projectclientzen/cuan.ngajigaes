// U07 terhadap PostgreSQL: order hasil penawaran (upsell/cross-sell) ditautkan ke order tujuan yang terverifikasi.
// Tepat satu order lunas berisi produk tujuan dalam masa berlaku -> tertaut dan menang (nilai aktual = baris produk tujuan saja).
// Dua kandidat, atau kandidat yang sudah dipakai peluang lain -> ambigu: dicatat, tanpa atribusi. Tidak ada tebakan.
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { effectivePermissions, type Role } from "@/domain/permissions";
import type { AuthContext } from "@/server/auth";
import { isRestricted, UNRESTRICTED, type StoreGrants } from "@/server/auth-grants";
import { getContact } from "@/server/crm/contacts";
import { runTick } from "@/server/crm/runtime";
import { closePool } from "@/server/db/pool";
import { connect, expectPgError } from "./helpers";
import { cloneSeeded, type ScalevCtx } from "./scalev-helpers";
import { useTestMode } from "./auth-helpers";

let sc: ScalevCtx;
let pool: Pool;
let storeA: string;
let storeB: string;
let owner: AuthContext;
let products: string[] = [];
let contacts: string[] = [];

const T0 = new Date("2027-04-01T09:00:00+07:00");
const at = (hours: number) => new Date(T0.getTime() + hours * 3_600_000);

function mkCtx(role: Role, userId: string, code: string, storeUuid: string, grants: StoreGrants = UNRESTRICTED): AuthContext {
  return {
    user: { id: userId, login: role, name: role, initials: "XX", role, roles: [role] }, role, storeId: code, storeUuid, grants,
    permissions: effectivePermissions(role, isRestricted(grants)), simulation: true, sessionId: null, mfaVerifiedAt: null,
  };
}

const q1 = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []): Promise<T> => (await pool.query(sql, args)).rows[0] as T;
const rowsOf = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []): Promise<T[]> => (await pool.query(sql, args)).rows as T[];

interface Line { product: string; net: number }
/** Order dengan baris produk eksplisit. paidAt null = belum lunas. */
async function mkOrder(ext: string, contactId: string, paidAt: Date | null, lines: Line[], store = storeA): Promise<string> {
  const total = lines.reduce((a, l) => a + l.net, 0);
  const c = await pool.connect();
  try {
    await c.query("begin");
    const r = await c.query<{ id: string }>(
      `insert into orders (store_id, contact_id, external_id, ordered_at, order_status, payment_status, paid_at, goods_net, invoice_total)
       values ($1, $2, $3, $4, 'confirmed', $5, $6, $7, $7) returning id`,
      [store, contactId, ext, paidAt ?? at(-1), paidAt ? "paid" : "unpaid", paidAt, total],
    );
    let i = 0;
    for (const l of lines) {
      await c.query("insert into order_items (store_id, order_id, product_id, external_line, qty, line_net, unit_cost_snapshot) values ($1, $2, $3, $4, 1, $5, 0)", [store, r.rows[0]!.id, l.product, `L${++i}`, l.net]);
    }
    await c.query("commit");
    return r.rows[0]!.id;
  } catch (e) {
    await c.query("rollback").catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

let offerSeq = 0;
/** Peluang lanjutan yang sudah "ditawari" pada offeredAt. Order asal berisi produk asal. */
async function mkOfferDeal(contactId: string, offeredAt: Date, opts: { validHours?: number | null; stage?: string } = {}) {
  const [source, target] = [products[0]!, products[1]!];
  const kind = offerSeq++ % 2 === 0 ? "upsell" : "cross_sell";
  const offer = await q1<{ id: string }>(
    `insert into offers (source_id, target_id, kind, valid_hours) values ($1, $2, $3, $4)
     on conflict (source_id, target_id, kind) do update set valid_hours = excluded.valid_hours returning id`,
    [source, target, kind, opts.validHours === undefined ? 72 : opts.validHours],
  );
  const origin = await mkOrder(`ASAL-${offerSeq}-${contactId.slice(0, 4)}`, contactId, at(-48), [{ product: source, net: 50_000 }]);
  const stage = opts.stage ?? "ditawari";
  const deal = await q1<{ id: string }>(
    `insert into deals (store_id, contact_id, kind, offer_id, origin_order_id, stage, potential, opened_at)
     values ($1, $2, $3, $4, $5, $6, 90000, $7) returning id`,
    [storeA, contactId, kind, offer.id, origin, stage, offeredAt],
  );
  await pool.query("insert into stage_history (store_id, deal_id, source, previous_stage, next_stage, changed_at, reason) values ($1, $2, 'flow', 'siap_ditawari', $3, $4, 'Terkirim')", [storeA, deal.id, stage, offeredAt]);
  return { id: deal.id, origin, offerId: offer.id };
}
const dealRow = (id: string) =>
  q1<{ stage: string; result_order_id: string | null; link_state: string | null; link_reason: string | null; actual_value: string | null; closed_at: Date | null; ext: string | null }>(
    `select d.stage, d.result_order_id, d.link_state, d.link_reason, d.actual_value::text, d.closed_at, o.external_id as ext
       from deals d left join orders o on o.id = d.result_order_id where d.id = $1`,
    [id],
  );

beforeAll(async () => {
  sc = await cloneSeeded();
  pool = sc.pool;
  useTestMode(sc.url);
  storeA = sc.demo.storeUuid;
  storeB = sc.storeB.storeUuid;
  const u = await q1<{ id: string }>("select id from users where login = 'owner@ngajigaes.test'");
  owner = mkCtx("owner", u.id, "store-demo", storeA);
  products = (await rowsOf<{ product_id: string }>("select product_id from product_map where store_id = $1 order by external_variant_id::int limit 4", [storeA])).map((x) => x.product_id);
  contacts = (await rowsOf<{ id: string }>("select id from contacts where store_id = $1 order by external_id::int limit 12", [storeA])).map((x) => x.id);
});
afterAll(async () => {
  await closePool();
  await sc.drop();
});

describe("U07: tautan order hasil penawaran", () => {
  it("tepat satu order lunas berisi produk tujuan: tertaut, menang, nilai aktual hanya baris produk tujuan", async () => {
    const d = await mkOfferDeal(contacts[0]!, at(0));
    // order campuran: produk tujuan Rp60.000 + produk lain Rp40.000; yang masuk nilai aktual hanya Rp60.000
    const res = await mkOrder("HASIL-1", contacts[0]!, at(5), [{ product: products[1]!, net: 60_000 }, { product: products[2]!, net: 40_000 }]);
    const stats = await runTick(pool, storeA, at(6));
    expect(stats.offersLinked).toBeGreaterThanOrEqual(1);
    const r = await dealRow(d.id);
    expect(r).toMatchObject({ stage: "menang", result_order_id: res, link_state: "linked", link_reason: null, actual_value: "60000", ext: "HASIL-1" });
    expect(r.closed_at!.toISOString()).toBe(at(5).toISOString());
    const h = await rowsOf<{ previous_stage: string; next_stage: string; source: string; reason: string }>("select previous_stage, next_stage, source, reason from stage_history where deal_id = $1 order by changed_at, id", [d.id]);
    expect(h.at(-1)).toMatchObject({ previous_stage: "ditawari", next_stage: "menang", source: "event", reason: "Order hasil penawaran terverifikasi" });
    // tidak ada kartu akuisisi kedua untuk order yang sudah terhubung ke alur B
    expect((await q1<{ n: string }>("select count(*)::text n from deals where result_order_id = $1", [res])).n).toBe("1");
    // idempoten: putaran berikutnya tidak mengubah apa pun
    const again = await runTick(pool, storeA, at(7));
    expect(again.offersLinked).toBe(0);
    expect(await dealRow(d.id)).toMatchObject({ stage: "menang", actual_value: "60000" });
    // kontak melihat tautan dan nilai aktual
    const detail = await getContact(owner, contacts[0]!);
    const deal = detail.deals.find((x) => x.id === d.id)!;
    expect(deal.link).toMatchObject({ state: "linked", candidates: [] });
    expect(deal.actual_value).toBe("60000");
    expect(deal.result_order).toBe("HASIL-1");
  });

  it("dua order tujuan dalam masa berlaku: ditandai ambigu, tanpa atribusi dan tidak menang; kandidat tercatat", async () => {
    const d = await mkOfferDeal(contacts[1]!, at(0));
    const a = await mkOrder("AMBIGU-A", contacts[1]!, at(10), [{ product: products[1]!, net: 50_000 }]);
    const b = await mkOrder("AMBIGU-B", contacts[1]!, at(20), [{ product: products[1]!, net: 50_000 }]);
    const stats = await runTick(pool, storeA, at(21));
    expect(stats.offersAmbiguous).toBeGreaterThanOrEqual(1);
    expect(await dealRow(d.id)).toMatchObject({ stage: "ditawari", result_order_id: null, link_state: "ambiguous", link_reason: "MULTIPLE_CANDIDATES", actual_value: null });
    const cands = (await rowsOf<{ order_id: string }>("select order_id from deal_link_candidates where deal_id = $1", [d.id])).map((x) => x.order_id).sort();
    expect(cands).toEqual([a, b].sort());
    const detail = await getContact(owner, contacts[1]!);
    expect(detail.deals.find((x) => x.id === d.id)!.link).toMatchObject({ state: "ambiguous", reason: "MULTIPLE_CANDIDATES", candidates: ["AMBIGU-A", "AMBIGU-B"] });
    // putaran ulang tidak menandai ulang atau menebak
    const again = await runTick(pool, storeA, at(22));
    expect(again.offersAmbiguous).toBe(0);
    expect(await dealRow(d.id)).toMatchObject({ link_state: "ambiguous", result_order_id: null });
  });

  it("bukan kandidat: belum lunas, dibayar sebelum ditawari, setelah masa berlaku, kontak lain, atau tanpa produk tujuan", async () => {
    const d = await mkOfferDeal(contacts[2]!, at(100), { validHours: 24 });
    await mkOrder("BELUM-LUNAS", contacts[2]!, null, [{ product: products[1]!, net: 50_000 }]);
    await mkOrder("SEBELUM", contacts[2]!, at(99), [{ product: products[1]!, net: 50_000 }]);
    await mkOrder("TERLAMBAT", contacts[2]!, at(100 + 25), [{ product: products[1]!, net: 50_000 }]);
    await mkOrder("KONTAK-LAIN", contacts[3]!, at(105), [{ product: products[1]!, net: 50_000 }]);
    await mkOrder("PRODUK-LAIN", contacts[2]!, at(105), [{ product: products[2]!, net: 50_000 }]);
    await runTick(pool, storeA, at(130));
    expect(await dealRow(d.id)).toMatchObject({ stage: "ditawari", result_order_id: null, link_state: null });
    expect((await q1<{ n: string }>("select count(*)::text n from deal_link_candidates where deal_id = $1", [d.id])).n).toBe("0");
    // tepat di batas masa berlaku masih sah
    await mkOrder("BATAS", contacts[2]!, at(100 + 24), [{ product: products[1]!, net: 50_000 }]);
    await runTick(pool, storeA, at(131));
    expect(await dealRow(d.id)).toMatchObject({ stage: "menang", link_state: "linked", ext: "BATAS" });
  });

  it("tanpa bukti ditawari (masih siap_ditawari) tidak ada atribusi walau kontak membeli produk tujuan", async () => {
    const d = await mkOfferDeal(contacts[4]!, at(0), { stage: "siap_ditawari" });
    await mkOrder("ORGANIK", contacts[4]!, at(5), [{ product: products[1]!, net: 50_000 }]);
    await runTick(pool, storeA, at(6));
    expect(await dealRow(d.id)).toMatchObject({ stage: "siap_ditawari", result_order_id: null, link_state: null });
  });

  it("kandidat tunggal yang sudah dipakai peluang lain: ambigu ORDER_TAKEN, bukan ditimpa", async () => {
    const d = await mkOfferDeal(contacts[5]!, at(0));
    const taken = await mkOrder("DIPAKAI", contacts[5]!, at(5), [{ product: products[1]!, net: 50_000 }]);
    await pool.query("insert into deals (store_id, contact_id, kind, result_order_id, stage, potential, opened_at, closed_at) values ($1, $2, 'acquisition', $3, 'menang', 50000, $4, $4)", [storeA, contacts[5], taken, at(5)]);
    await runTick(pool, storeA, at(6));
    expect(await dealRow(d.id)).toMatchObject({ stage: "ditawari", result_order_id: null, link_state: "ambiguous", link_reason: "ORDER_TAKEN" });
    expect((await q1<{ result_order_id: string }>("select result_order_id from deals where kind = 'acquisition' and result_order_id = $1", [taken])).result_order_id).toBe(taken);
  });

  it("putaran toko lain tidak menyentuh peluang toko ini", async () => {
    const d = await mkOfferDeal(contacts[6]!, at(0));
    await mkOrder("HASIL-TOKO", contacts[6]!, at(5), [{ product: products[1]!, net: 50_000 }]);
    await runTick(pool, storeB, at(6));
    expect(await dealRow(d.id)).toMatchObject({ stage: "ditawari", link_state: null, result_order_id: null });
    await runTick(pool, storeA, at(7));
    expect(await dealRow(d.id)).toMatchObject({ stage: "menang", link_state: "linked" });
  });

  it("batas basis data: akuisisi tidak boleh bertautan; nilai aktual hanya untuk tertaut; ambigu wajib beralasan; kandidat append-only", async () => {
    const c = await connect(sc.adminUrl);
    try {
      await c.query("begin");
      await expectPgError(c, "23514", "insert into deals (store_id, contact_id, kind, stage, link_state, link_reason) values ($1, $2, 'acquisition', 'prospek', 'ambiguous', 'MULTIPLE_CANDIDATES')", [storeA, contacts[7]]);
      await c.query("rollback");
      await c.query("begin");
      await expectPgError(c, "23514", "insert into deals (store_id, contact_id, kind, stage, actual_value) values ($1, $2, 'acquisition', 'prospek', 10)", [storeA, contacts[7]]);
      await c.query("rollback");
      await c.query("begin");
      const d = await mkOfferDeal(contacts[8]!, at(0));
      await expectPgError(c, "23514", "update deals set link_state = 'ambiguous' where id = $1", [d.id]);
      await c.query("rollback");
      await c.query("begin");
      await expectPgError(c, "23514", "update deals set link_state = 'linked' where id = $1", [d.id]);
      await c.query("rollback");
      await mkOrder("KAND-X", contacts[8]!, at(5), [{ product: products[1]!, net: 1 }]);
      await mkOrder("KAND-Y", contacts[8]!, at(6), [{ product: products[1]!, net: 1 }]);
      await runTick(pool, storeA, at(7));
      await c.query("begin");
      await expectPgError(c, "55000", "delete from deal_link_candidates where deal_id = $1", [d.id]);
      await c.query("rollback");
    } finally {
      await c.end();
    }
  });
});
