// Atribusi akuisisi ke tingkat iklan (PRD 16, ERD 11.3). Bukti ID dan klik saja:
//  - ID iklan dari sumber dicocokkan PERSIS ke ads.ad_ext pada akun yang terhubung ke toko; nama dan pixel ID tidak dipakai,
//  - satu klasifikasi akuisisi per order (credits_one_class), bantuan WhatsApp sebagai kredit assist terpisah,
//  - kredit tidak pernah menambah omzet: omzet dihitung dari orders, dijumlahkan sekali per order.
import type { Pool } from "pg";
import { ATTRIBUTION_RULE_VERSION, classifyOrder, type EvidenceKind, type MatchStatus, type TouchInput, type TouchSource } from "@/domain/attribution";
import { appendOutbox } from "../db/outbox";
import type { SnapshotAttribution } from "../scalev/types";
import { maybeOne, rows, withTx, type Queryable } from "../db/tx";

export interface RecordTouchInput {
  storeId: string;
  orderId?: string | null;
  intentId?: string | null;
  contactId?: string | null;
  source: TouchSource;
  evidenceKind: EvidenceKind;
  clickRef?: string | null;
  utm?: Record<string, string>;
  /** ID iklan Meta dari sumber (mis. utm_content atau field klik). Hanya digit; dicocokkan persis. */
  adExt?: string | null;
  touchedAt: Date;
}

const clean = (u: Record<string, string> | undefined): Record<string, string> =>
  Object.fromEntries(Object.entries(u ?? {}).slice(0, 12).map(([k, v]) => [k.slice(0, 40), String(v).slice(0, 200)]));

/** Iklan dari kandidat ID (digit saja), dicocokkan PERSIS ke ads.ad_ext pada akun yang terhubung ke toko. */
async function matchAd(q: Queryable, storeId: string, candidates: readonly string[]): Promise<{ adId: string | null; match: MatchStatus }> {
  for (const ext of candidates) {
    if (!/^\d+$/.test(ext)) continue;
    const found = await rows<{ id: string }>(
      q,
      `select a.id::text from ads a
        where a.ad_ext = $1 and exists (select 1 from ad_store_links l where l.account_id = a.account_id and l.store_id = $2)`,
      [ext, storeId],
    );
    if (found.length === 1) return { adId: found[0]!.id, match: "matched" };
    if (found.length > 1) return { adId: null, match: "ambiguous" };
  }
  return { adId: null, match: "unmatched" };
}

/** Simpan satu jejak. Pencocokan iklan hanya lewat ID persis; hasil: matched, unmatched atau ambiguous. */
export async function recordTouch(q: Queryable, i: RecordTouchInput): Promise<{ id: string; matchStatus: MatchStatus; adId: string | null }> {
  const utm = clean(i.utm);
  const ext = (i.adExt ?? utm.utm_content ?? "").trim();
  let adId: string | null = null;
  let match: MatchStatus = "unmatched";
  if (i.source === "meta_paid") ({ adId, match } = await matchAd(q, i.storeId, [ext]));
  const r = await maybeOne<{ id: string }>(
    q,
    `insert into touches (store_id, contact_id, intent_id, order_id, ad_id, source, utm, click_ref, evidence_kind, match_status, touched_at)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11) returning id::text`,
    [i.storeId, i.contactId ?? null, i.intentId ?? null, i.orderId ?? null, adId, i.source, JSON.stringify(utm), i.clickRef ?? null, i.evidenceKind, match, i.touchedAt],
  );
  return { id: r!.id, matchStatus: match, adId };
}

const META_SOURCE = /^(fb|facebook|ig|instagram|meta|an|audience_network|msg|messenger|th|threads)$/i;
const PAID_MEDIUM = /paid|cpc|cpm|ppc|^ads?$/i;
const ORGANIC_MEDIUM = /organic|^bio$|link_?in_?bio/i;

export type OrderTouchResult = "baru" | "diperbarui" | "sama" | "kosong";

/**
 * Satu jejak Scalev per order (indeks unik origin='scalev'). Aman diulang: data baru digabung dengan yang tersimpan,
 * bukti tidak pernah turun, dan payload tanpa atribusi tidak menghapus apa pun. attribution=null = cocokkan ulang.
 * Pemanggil memegang kunci baris order.
 */
export async function recordOrderTouch(
  q: Queryable,
  i: { storeId: string; orderId: string; orderedAt: Date; attribution: SnapshotAttribution | null },
): Promise<OrderTouchResult> {
  const old = await maybeOne<{ ad_id: string | null; source: TouchSource; utm: Record<string, string>; click_ref: string | null; evidence_kind: EvidenceKind; match_status: MatchStatus; touched_at: Date }>(
    q, "select ad_id::text, source, utm, click_ref, evidence_kind, match_status, touched_at from touches where order_id = $1 and origin = 'scalev'", [i.orderId]);
  if (!old && !i.attribution) return "kosong";

  const utm = clean({ ...old?.utm, ...i.attribution?.utm });
  const click = i.attribution?.click ?? (old?.click_ref ? { ref: old.click_ref, at: old.touched_at } : null);
  const ids = [utm.utm_content, utm.utm_id, utm.utm_term].map((v) => (v ?? "").trim()).filter((v) => /^\d+$/.test(v));
  const ad = await matchAd(q, i.storeId, ids);
  const src = utm.utm_source ?? "";
  const medium = utm.utm_medium ?? "";
  // Berbayar: ID iklan cocok, medium berbayar, atau sumber Meta dengan ID sepanjang ID iklan (iklan belum tersinkron).
  const paid =
    ad.match !== "unmatched" ||
    (!ORGANIC_MEDIUM.test(medium) && ((PAID_MEDIUM.test(medium) && (src === "" || META_SOURCE.test(src))) || (META_SOURCE.test(src) && ids.some((v) => v.length >= 10))));
  const source: TouchSource = paid ? "meta_paid" : ORGANIC_MEDIUM.test(medium) ? "organic" : "unknown";
  // Klik hanya bukti bila berbayar dan waktunya tidak sesudah order dibuat (jam peramban bisa meleset).
  const isClick = paid && click !== null && click.at.getTime() <= i.orderedAt.getTime();
  const evidence: EvidenceKind = isClick ? "click_id" : paid ? "checkout_utm" : "none";
  // Cookie klik juga disimpan bila belum terbukti berbayar, supaya iklan yang tersinkron belakangan tetap mendapat kliknya.
  const keep = click !== null && evidence !== "checkout_utm" ? click : null;
  // Tanpa klik, waktu jejak = waktu checkout; tidak pernah waktu bayar.
  const values = [ad.adId, source, JSON.stringify(utm), keep?.ref ?? null, evidence, ad.match, keep?.at ?? i.orderedAt];

  if (!old) {
    await q.query(
      `insert into touches (store_id, order_id, ad_id, source, utm, click_ref, evidence_kind, match_status, touched_at, origin)
       values ($8, $9, $1, $2, $3::jsonb, $4, $5, $6, $7, 'scalev')`,
      [...values, i.storeId, i.orderId],
    );
    return "baru";
  }
  const r = await q.query(
    `update touches set ad_id = $1, source = $2, utm = $3::jsonb, click_ref = $4, evidence_kind = $5, match_status = $6, touched_at = $7
      where order_id = $8 and origin = 'scalev'
        and (ad_id, source, utm, click_ref, evidence_kind, match_status, touched_at)
            is distinct from ($1::uuid, $2::text, $3::jsonb, $4::text, $5::text, $6::text, $7::timestamptz)`,
    [...values, i.orderId],
  );
  return r.rowCount ? "diperbarui" : "sama";
}

interface OrderRow {
  id: string;
  intent_id: string | null;
  contact_id: string | null;
  ordered_at: Date;
  paid_at: Date | null;
}
interface TouchRow {
  id: string;
  order_id: string | null;
  intent_id: string | null;
  contact_id: string | null;
  source: TouchSource;
  evidence_kind: EvidenceKind;
  match_status: MatchStatus;
  ad_id: string | null;
  touched_at: Date;
}

export interface AttributeResult {
  orders: number;
  changed: number;
}

/**
 * Hitung ulang klasifikasi akuisisi order toko (semua, atau subset `orderIds`). Idempoten: menjalankan ulang tanpa
 * perubahan jejak tidak mengubah apa pun dan tidak menambah revisi.
 */
export async function attributeOrders(pool: Pool, storeUuid: string, opts: { orderIds?: string[] } = {}): Promise<AttributeResult> {
  const ords = await selectOrders(pool, storeUuid, opts.orderIds);
  let changed = 0;
  const CH = 400;
  for (let off = 0; off < ords.length; off += CH) {
    changed += await classifyChunk(pool, storeUuid, ords.slice(off, off + CH), (fn) => withTx(fn, pool));
  }
  return { orders: ords.length, changed };
}

/** Klasifikasi satu order di dalam transaksi pemanggil (jalur order Scalev). */
export async function attributeOrderTx(tx: Queryable, storeUuid: string, orderId: string): Promise<void> {
  await classifyChunk(tx, storeUuid, await selectOrders(tx, storeUuid, [orderId]), (fn) => fn(tx));
}

const selectOrders = (q: Queryable, storeUuid: string, orderIds?: string[]) =>
  rows<OrderRow>(
    q,
    `select id::text, intent_id::text, contact_id::text, ordered_at, paid_at from orders
      where store_id = $1 and order_status <> 'draft' ${orderIds ? "and id = any($2::uuid[])" : ""}
      order by ordered_at, id`,
    orderIds ? [storeUuid, orderIds] : [storeUuid],
  );

async function classifyChunk(q: Queryable, storeUuid: string, chunk: OrderRow[], write: (fn: (tx: Queryable) => Promise<void>) => Promise<void>): Promise<number> {
  if (chunk.length === 0) return 0;
  const ids = chunk.map((o) => o.id);
  const intents = chunk.map((o) => o.intent_id).filter((x): x is string => !!x);
  const contacts = chunk.map((o) => o.contact_id).filter((x): x is string => !!x);
  const touches = await rows<TouchRow>(
    q,
    `select id::text, order_id::text, intent_id::text, contact_id::text, source, evidence_kind, match_status, ad_id::text, touched_at
       from touches where store_id = $1 and (order_id = any($2::uuid[]) or intent_id = any($3::uuid[]) or (order_id is null and intent_id is null and contact_id = any($4::uuid[])))`,
    [storeUuid, ids, intents, contacts],
  );
  const byOrder = (o: OrderRow): TouchInput[] =>
    touches
      .filter((t) => t.order_id === o.id || (t.order_id === null && t.intent_id !== null && t.intent_id === o.intent_id) || (t.order_id === null && t.intent_id === null && t.contact_id !== null && t.contact_id === o.contact_id))
      .map((t) => ({ id: t.id, source: t.source, evidenceKind: t.evidence_kind, matchStatus: t.match_status, adId: t.ad_id, touchedAt: t.touched_at }));

  const results = chunk.map((o) => ({ o, c: classifyOrder({ orderedAt: o.ordered_at, paidAt: o.paid_at }, byOrder(o)) }));
  const existing = await rows<{ order_id: string; kind: string; touch_id: string | null; basis: string }>(
    q, "select order_id::text, kind, touch_id::text, basis from credits where order_id = any($1::uuid[])", [ids]);
  const sig = (orderId: string, kind: string, touch: string | null, basis: string) => `${orderId}|${kind}|${touch ?? ""}|${basis}`;
  const have = new Set(existing.map((e) => sig(e.order_id, e.kind, e.touch_id, e.basis)));
  const want = new Set<string>();
  for (const { o, c } of results) {
    want.add(sig(o.id, c.kind, c.touchId, c.basis));
    for (const a of c.assistTouchIds) want.add(sig(o.id, "assist", a, "WHATSAPP_ASSIST"));
  }
  const same = have.size === want.size && [...want].every((x) => have.has(x));
  if (same) return 0;

  await write(async (tx) => {
    for (const { o, c } of results) {
      await tx.query(
        `insert into credits (store_id, order_id, touch_id, kind, rule_version, basis, candidates)
         values ($1, $2, $3, $4, $5, $6, $7::jsonb)
         on conflict (order_id) where kind <> 'assist' do update set
           touch_id = excluded.touch_id, kind = excluded.kind, rule_version = excluded.rule_version, basis = excluded.basis, candidates = excluded.candidates`,
        [storeUuid, o.id, c.touchId, c.kind, ATTRIBUTION_RULE_VERSION, c.basis, JSON.stringify(c.candidates)],
      );
      await tx.query("delete from credits where order_id = $1 and kind = 'assist' and not (touch_id = any($2::uuid[]))", [o.id, c.assistTouchIds]);
      for (const a of c.assistTouchIds) {
        await tx.query(
          `insert into credits (store_id, order_id, touch_id, kind, rule_version, basis) values ($1, $2, $3, 'assist', $4, 'WHATSAPP_ASSIST')
           on conflict (order_id, touch_id, kind) where kind = 'assist' do nothing`,
          [storeUuid, o.id, a, ATTRIBUTION_RULE_VERSION],
        );
      }
    }
    await appendOutbox(tx, storeUuid, "ad", null);
  });
  return results.length;
}
