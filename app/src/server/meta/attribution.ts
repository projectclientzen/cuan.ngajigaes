// Atribusi akuisisi ke tingkat iklan (PRD 16, ERD 11.3). Bukti ID dan klik saja:
//  - ID iklan dari sumber dicocokkan PERSIS ke ads.ad_ext pada akun yang terhubung ke toko; nama dan pixel ID tidak dipakai,
//  - satu klasifikasi akuisisi per order (credits_one_class), bantuan WhatsApp sebagai kredit assist terpisah,
//  - kredit tidak pernah menambah omzet: omzet dihitung dari orders, dijumlahkan sekali per order.
import type { Pool } from "pg";
import { ATTRIBUTION_RULE_VERSION, classifyOrder, type EvidenceKind, type MatchStatus, type TouchInput, type TouchSource } from "@/domain/attribution";
import { appendOutbox } from "../db/outbox";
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

/** Simpan satu jejak. Pencocokan iklan hanya lewat ID persis; hasil: matched, unmatched atau ambiguous. */
export async function recordTouch(q: Queryable, i: RecordTouchInput): Promise<{ id: string; matchStatus: MatchStatus; adId: string | null }> {
  const utm = clean(i.utm);
  const ext = (i.adExt ?? utm.utm_content ?? "").trim();
  let adId: string | null = null;
  let match: MatchStatus = "unmatched";
  if (i.source === "meta_paid" && /^\d+$/.test(ext)) {
    const found = await rows<{ id: string }>(
      q,
      `select a.id::text from ads a
        where a.ad_ext = $1 and exists (select 1 from ad_store_links l where l.account_id = a.account_id and l.store_id = $2)`,
      [ext, i.storeId],
    );
    if (found.length === 1) {
      adId = found[0]!.id;
      match = "matched";
    } else if (found.length > 1) match = "ambiguous";
  }
  const r = await maybeOne<{ id: string }>(
    q,
    `insert into touches (store_id, contact_id, intent_id, order_id, ad_id, source, utm, click_ref, evidence_kind, match_status, touched_at)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11) returning id::text`,
    [i.storeId, i.contactId ?? null, i.intentId ?? null, i.orderId ?? null, adId, i.source, JSON.stringify(utm), i.clickRef ?? null, i.evidenceKind, match, i.touchedAt],
  );
  return { id: r!.id, matchStatus: match, adId };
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
  const ords = await rows<OrderRow>(
    pool,
    `select id::text, intent_id::text, contact_id::text, ordered_at, paid_at from orders
      where store_id = $1 and order_status <> 'draft' ${opts.orderIds ? "and id = any($2::uuid[])" : ""}
      order by ordered_at, id`,
    opts.orderIds ? [storeUuid, opts.orderIds] : [storeUuid],
  );
  let changed = 0;
  const CH = 400;
  for (let off = 0; off < ords.length; off += CH) {
    const chunk = ords.slice(off, off + CH);
    const ids = chunk.map((o) => o.id);
    const intents = chunk.map((o) => o.intent_id).filter((x): x is string => !!x);
    const contacts = chunk.map((o) => o.contact_id).filter((x): x is string => !!x);
    const touches = await rows<TouchRow>(
      pool,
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
      pool, "select order_id::text, kind, touch_id::text, basis from credits where order_id = any($1::uuid[])", [ids]);
    const sig = (orderId: string, kind: string, touch: string | null, basis: string) => `${orderId}|${kind}|${touch ?? ""}|${basis}`;
    const have = new Set(existing.map((e) => sig(e.order_id, e.kind, e.touch_id, e.basis)));
    const want = new Set<string>();
    for (const { o, c } of results) {
      want.add(sig(o.id, c.kind, c.touchId, c.basis));
      for (const a of c.assistTouchIds) want.add(sig(o.id, "assist", a, "WHATSAPP_ASSIST"));
    }
    const same = have.size === want.size && [...want].every((x) => have.has(x));
    if (same) continue;

    await withTx(async (tx) => {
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
    }, pool);
    changed += results.length;
  }
  return { orders: ords.length, changed };
}
