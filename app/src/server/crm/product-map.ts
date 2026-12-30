// Peta Produk dan after-sales di PostgreSQL: pelaksana aksi perencana (domain/product-map/plan.ts), balasan WA dan API peta.
// Semua operasi berbasis toko sesi; tidak ada pengiriman keluar (pesan hanya diantrekan ke pengendali dengan transport perekam).

import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { CLOSE_REASON, type OfferKind, type Rung, type ThemeStatus } from "@/domain/product-map/types";
import { planContact, previewLadder, type PlanAction, type PlanCard, type PlanEntry, type PlanOffer } from "@/domain/product-map/plan";
import { validateRungs } from "@/domain/product-map/validate";
import type { MetricDeal } from "@/domain/product-map/metrics";
import { SENT_STATUSES } from "@/domain/woowa/types";
import { audit } from "@/server/audit";
import type { AuthContext } from "@/server/auth";
import { appendOutbox } from "@/server/db/outbox";
import { maybeOne, rows, toSafeInt, withTx, type Queryable } from "@/server/db/tx";
import { realSendMode } from "@/server/woowa/live-switch";
import { NAMA_PILIHAN } from "@/server/scalev/picker";
import { destKeyOfContact } from "@/server/woowa/pg-outbound";
import type { z } from "zod";
import { CrmError, crmNow, db, parseId, requireStoreUuid } from "./common";
import * as demo from "./demo-maps";
import { assertCanRename, buildList, rungsFromInput, wibRange, type activateMapSchema, type DraftInput, type MapData, type rangeSchema, type simulateMapSchema, type ThemeData, type themeSchema } from "./product-map-shared";

export const REPLY_DUE_MS = 2 * 3_600_000;
const OFFER_TASK_DUE_MS = 24 * 3_600_000;
const REFUNDED = "('refunded', 'partial_refund')";

// ---- Muatan ----

export async function loadThemes(q: Queryable, storeUuid: string): Promise<ThemeData[]> {
  const themes = await rows<{ id: string; name: string; description: string; status: ThemeStatus }>(q, "select id, name, description, status from product_themes where store_id = $1 and status <> 'archived' order by created_at, name", [storeUuid]);
  const versions = await rows<{ id: string; theme_id: string; version: number; status: "draft" | "active" | "superseded"; revision: number; note: string | null; published_at: Date | null }>(
    q,
    "select id, theme_id, version, status, revision, note, published_at from theme_versions where store_id = $1 order by version",
    [storeUuid],
  );
  const rungs = await rows<RungRow>(q, `select ${RUNG_COLS} from theme_rungs r where r.store_id = $1`, [storeUuid]);
  return themes.map((t) => ({
    ...t,
    versions: versions
      .filter((v) => v.theme_id === t.id)
      .map((v) => ({ id: v.id, version: v.version, status: v.status, revision: v.revision, note: v.note, publishedAt: v.published_at, rungs: rungs.filter((r) => r.version_id === v.id).map(toRung) })),
  }));
}

interface RungRow {
  id: string; version_id: string; rung_key: string; source_id: string; target_id: string; kind: OfferKind; delay_hours: number; valid_hours: number; priority: number;
  template_key: string | null; template_version: number | null; active: boolean; first_created_at: Date;
}
const RUNG_COLS = "r.id, r.version_id, r.rung_key, r.source_id, r.target_id, r.kind, r.delay_hours, r.valid_hours, r.priority, r.template_key, r.template_version, r.active, r.first_created_at";
const toRung = (r: RungRow): Rung => ({
  id: r.id, key: r.rung_key, source: r.source_id, target: r.target_id, kind: r.kind, delayHours: r.delay_hours, validHours: r.valid_hours, priority: r.priority,
  templateKey: r.template_key, templateVersion: r.template_version, active: r.active, createdAt: r.first_created_at,
});

export async function awaitingReply(q: Queryable, storeUuid: string, contactId: string): Promise<boolean> {
  return (await maybeOne(q, "select 1 as x from tasks where store_id = $1 and contact_id = $2 and kind = 'reply' and status = 'open'", [storeUuid, contactId])) !== null;
}

// ---- Putaran ----

/** Pesan tawaran peta yang sudah diterima penyedia (perekam) menandai peluang "ditawari": dasar atribusi order hasil. */
export async function markPetaOffered(tx: Queryable, storeUuid: string): Promise<number> {
  const r = await rows<{ id: string; at: Date }>(
    tx,
    `update deals d set stage = 'ditawari' from messages m
      where m.store_id = $1 and d.store_id = $1 and d.stage = 'siap_ditawari' and m.source = 'peta' and m.context->>'dealId' = d.id::text and m.status = any($2::text[])
      returning d.id, coalesce(m.claimed_at, m.updated_at) as at`,
    [storeUuid, SENT_STATUSES],
  );
  for (const d of r) {
    await tx.query("insert into stage_history (store_id, deal_id, source, previous_stage, next_stage, changed_at, reason) values ($1, $2, 'system', 'siap_ditawari', 'ditawari', $3, 'Pesan tawaran terkirim (simulasi)')", [storeUuid, d.id, d.at]);
  }
  return r.length;
}

async function planInputsFor(tx: Queryable, storeUuid: string, contactId: string) {
  const cards = await rows<{ id: string; stage: string; opened_at: Date; kandidat_at: Date | null; testimonial: boolean; refunded: boolean; sources: string[]; queue_count: string }>(
    tx,
    `select d.id, d.stage, d.opened_at,
            (select max(h.changed_at) from stage_history h where h.deal_id = d.id and h.next_stage = 'kandidat') as kandidat_at,
            exists (select 1 from stage_history h where h.deal_id = d.id and h.next_stage = 'minta_testimoni') as testimonial,
            coalesce((select o.payment_status in ${REFUNDED} from orders o where o.id = d.origin_order_id), false) as refunded,
            array(with recursive s(id) as (
                    select i.product_id from order_items i where i.order_id = d.origin_order_id and i.product_id is not null
                    union select bl.component_id from s join bundle_lines bl on bl.bundle_id = s.id)
                  select id::text from s) as sources,
            (select count(*) from offer_queue q where q.card_deal_id = d.id)::text as queue_count
       from deals d
      where d.store_id = $1 and d.contact_id = $2 and d.kind = 'after_sales' and d.closed_at is null
      order by d.opened_at, d.id for update of d`,
    [storeUuid, contactId],
  );
  const queue = await rows<RungRow & { card_deal_id: string; due_at: Date }>(
    tx,
    `select ${RUNG_COLS}, q.card_deal_id, q.due_at from offer_queue q join theme_rungs r on r.id = q.rung_id
       join theme_versions v on v.id = r.version_id join product_themes t on t.id = v.theme_id
      where q.store_id = $1 and q.contact_id = $2 and q.state = 'queued' and t.status <> 'archived'`,
    [storeUuid, contactId],
  );
  const offers = await rows<{ id: string; open: boolean; stage: string; target: string; refunded: boolean; expires_at: Date | null; ambiguous: boolean; refused_at: Date | null }>(
    tx,
    `select d.id, d.closed_at is null as open, d.stage, f.target_id as target,
            coalesce((select o.payment_status in ${REFUNDED} from orders o where o.id = d.origin_order_id), false) as refunded,
            (select q.expires_at from offer_queue q where q.offer_deal_id = d.id limit 1) as expires_at,
            coalesce(d.link_state = 'ambiguous', false) as ambiguous,
            (select max(h.changed_at) from stage_history h where h.deal_id = d.id and h.next_stage = 'hilang' and h.source = 'manual') as refused_at
       from deals d join offers f on f.id = d.offer_id
      where d.store_id = $1 and d.contact_id = $2 and d.kind in ('upsell', 'cross_sell')`,
    [storeUuid, contactId],
  );
  const owned = await rows<{ product_id: string }>(tx, "select product_id from ng_contact_products($1, $2)", [storeUuid, contactId]);
  const refunded = await rows<{ product_id: string }>(
    tx,
    `select distinct i.product_id from orders o join order_items i on i.order_id = o.id where o.store_id = $1 and o.contact_id = $2 and o.payment_status in ${REFUNDED} and i.product_id is not null`,
    [storeUuid, contactId],
  );
  const consent = (await maybeOne<{ s: "granted" | "revoked" | "none" }>(tx, "select ng_contact_consent($1, 'marketing') as s", [contactId]))?.s ?? "none";
  return {
    cards: cards.map((c): PlanCard => ({ id: c.id, stage: c.stage, openedAt: c.opened_at, kandidatAt: c.kandidat_at, passedTestimonial: c.testimonial, originRefunded: c.refunded, sources: new Set(c.sources), queueCount: toSafeInt(c.queue_count) })),
    queue: queue.map((r): PlanEntry => ({ cardId: r.card_deal_id, rung: toRung(r), dueAt: r.due_at })),
    offers: offers.map((o): PlanOffer => ({ id: o.id, open: o.open, stage: o.stage, target: o.target, originRefunded: o.refunded, expiresAt: o.expires_at, ambiguous: o.ambiguous, refusedAt: o.refused_at })),
    owned: new Set(owned.map((r) => r.product_id)),
    refundedProducts: new Set(refunded.map((r) => r.product_id)),
    consent,
    awaitingReply: await awaitingReply(tx, storeUuid, contactId),
    unsellable: new Set((await storeProducts(tx, storeUuid)).filter((p) => !p.active).map((p) => p.id)),
  };
}

async function history(tx: Queryable, storeUuid: string, dealId: string, prev: string | null, next: string, at: Date, reason: string): Promise<void> {
  await tx.query("insert into stage_history (store_id, deal_id, source, previous_stage, next_stage, changed_at, reason) values ($1, $2, 'system', $3, $4, $5, $6)", [storeUuid, dealId, prev, next, at, reason]);
}

async function closeDeal(tx: Queryable, storeUuid: string, dealId: string, stage: "selesai" | "hilang", reason: string, now: Date): Promise<boolean> {
  const prev = await maybeOne<{ stage: string }>(tx, "select stage from deals where id = $1 and closed_at is null for update", [dealId]);
  if (!prev) return false;
  await tx.query("update deals set stage = $2, closed_at = $3, loss_reason = $4 where id = $1", [dealId, stage, now, stage === "hilang" ? reason : null]);
  await history(tx, storeUuid, dealId, prev.stage, stage, now, reason);
  return true;
}

async function createOffer(tx: Queryable, storeUuid: string, contactId: string, a: Extract<PlanAction, { type: "offer" }>, now: Date): Promise<void> {
  const card = (await maybeOne<{ origin_order_id: string; pipeline_id: string | null; owner_id: string | null }>(tx, "select origin_order_id, pipeline_id, owner_id from deals where id = $1", [a.cardId]))!;
  const offer = (await maybeOne<{ id: string }>(
    tx,
    "insert into offers (source_id, target_id, kind, priority) values ($1, $2, $3, $4) on conflict (source_id, target_id, kind) do update set priority = offers.priority returning id",
    [a.rung.source, a.rung.target, a.rung.kind, a.rung.priority],
  ))!;
  const product = (await maybeOne<{ name: string; price: string }>(tx, "select name, price::text from products where id = $1", [a.rung.target]))!;
  const deal = await maybeOne<{ id: string }>(
    tx,
    `insert into deals (store_id, contact_id, owner_id, pipeline_id, kind, offer_id, origin_order_id, stage, potential, opened_at)
     values ($1, $2, $3, $4, $5, $6, $7, 'siap_ditawari', $8, $9)
     on conflict (origin_order_id, offer_id) where origin_order_id is not null and offer_id is not null do nothing returning id`,
    [storeUuid, contactId, card.owner_id, card.pipeline_id, a.rung.kind, offer.id, card.origin_order_id, toSafeInt(product.price), now],
  );
  if (!deal) {
    await tx.query("update offer_queue set state = 'skipped', reason = $3 where card_deal_id = $1 and rung_id = $2", [a.cardId, a.rungId, CLOSE_REASON.duplicate]);
    return;
  }
  await history(tx, storeUuid, deal.id, null, "siap_ditawari", now, "Tawaran dari Peta Produk");
  const q = (await maybeOne<{ id: string }>(
    tx,
    "update offer_queue set state = 'offered', offer_deal_id = $3, expires_at = $4, reason = null where card_deal_id = $1 and rung_id = $2 returning id",
    [a.cardId, a.rungId, deal.id, a.expiresAt],
  ))!;
  if (a.rung.templateKey) {
    const ctx = { dealId: deal.id, offerProductId: a.rung.target, defer: true, pausable: true };
    await tx.query(
      `insert into messages (store_id, source, source_ref, contact_id, dest_key, purpose, mode, template_key, template_version, dedup_key, not_before, expires_at, context)
       values ($1, 'peta', $2, $3, $4, $5, $12, $6, $7, $8, $9, $10, $11::jsonb) on conflict (store_id, dedup_key) do nothing`,
      [storeUuid, q.id, contactId, await destKeyOfContact(tx, contactId), a.rung.kind, a.rung.templateKey, a.rung.templateVersion, `peta:${q.id}`, now, a.expiresAt, JSON.stringify(ctx),
        await realSendMode(tx, storeUuid, `theme:${(await maybeOne<{ theme_id: string }>(tx, "select v.theme_id from theme_rungs g join theme_versions v on v.id = g.version_id where g.id = $1", [a.rungId]))!.theme_id}`)],
    );
  } else {
    await tx.query(
      `insert into tasks (store_id, deal_id, contact_id, assignee_id, kind, title, due_at, dedupe_key)
       values ($1, $2, $3, $4, 'follow_up', $5, $6, $7) on conflict (store_id, dedupe_key) where dedupe_key is not null do nothing`,
      [storeUuid, deal.id, contactId, card.owner_id, `Tawarkan ${product.name}`.slice(0, 160), new Date(now.getTime() + OFFER_TASK_DUE_MS), `peta:${q.id}`],
    );
  }
}

/** Jalankan perencana untuk setiap kontak yang punya kartu, antrean atau tawaran peta terbuka. `onCardLost` membatalkan token alur. */
export async function planProductMaps(pool: Pool, storeUuid: string, now: Date, onCardLost: (tx: Queryable, dealId: string) => Promise<void>): Promise<number> {
  const contacts = await rows<{ contact_id: string }>(
    pool,
    `select contact_id from deals where store_id = $1 and kind = 'after_sales' and closed_at is null
     union select contact_id from offer_queue where store_id = $1 and state = 'queued'
     union select d.contact_id from offer_queue q join deals d on d.id = q.offer_deal_id where q.store_id = $1 and d.closed_at is null`,
    [storeUuid],
  );
  if (!contacts.length) return 0;
  const themes = await loadThemes(pool, storeUuid);
  let applied = 0;
  for (const { contact_id: contactId } of contacts) {
    applied += await withTx(async (tx) => {
      // Satu putaran per kontak pada satu waktu: mencegah dua pekerja membuat dua tawaran aktif.
      await tx.query("select pg_advisory_xact_lock(hashtextextended($1, 41))", [contactId]);
      const actions = planContact({ now, themes, ...(await planInputsFor(tx, storeUuid, contactId)) });
      let n = 0;
      for (const a of actions) {
        switch (a.type) {
          case "cancel_queue":
            n += (await tx.query("update offer_queue set state = 'cancelled', reason = $2 where card_deal_id = $1 and state = 'queued'", [a.cardId, a.reason])).rowCount ?? 0;
            break;
          case "close_card":
            if (await closeDeal(tx, storeUuid, a.cardId, a.stage, a.reason, now)) n++;
            if (a.stage === "hilang") await onCardLost(tx, a.cardId);
            break;
          case "close_offer":
            if (await closeDeal(tx, storeUuid, a.dealId, "hilang", a.reason, now)) n++;
            await tx.query("update messages set status = 'blocked', block_code = 'OFFER_CLOSED', hold_code = null, updated_at = $3 where store_id = $1 and context->>'dealId' = $2 and status = 'queued'", [storeUuid, a.dealId, now]);
            break;
          case "enqueue":
            n += (await tx.query(
              "insert into offer_queue (store_id, contact_id, card_deal_id, rung_id, due_at) values ($1, $2, $3, $4, $5) on conflict (card_deal_id, rung_id) do nothing",
              [storeUuid, contactId, a.cardId, a.rungId, a.dueAt],
            )).rowCount ?? 0;
            break;
          case "skip":
            n += (await tx.query("update offer_queue set state = 'skipped', reason = $3 where card_deal_id = $1 and rung_id = $2 and state = 'queued'", [a.cardId, a.rungId, a.reason])).rowCount ?? 0;
            break;
          case "offer":
            await createOffer(tx, storeUuid, contactId, a, now);
            n++;
            break;
        }
      }
      if (n) {
        await appendOutbox(tx, storeUuid, "product_map", null);
        await appendOutbox(tx, storeUuid, "contact", null);
      }
      return n;
    }, pool);
  }
  return applied;
}

// ---- Balasan WA (adaptor simulasi) ----

/** Catat balasan masuk: buat tugas "Balas pelanggan" (satu yang terbuka per kontak). Isi pesan tidak disimpan. */
export async function recordReply(tx: Queryable, storeUuid: string, contactId: string, externalId: string, now: Date): Promise<{ recorded: boolean; task: boolean }> {
  const c = await maybeOne<{ owner_id: string | null }>(tx, "select owner_id from contacts where id = $1 and store_id = $2", [contactId, storeUuid]);
  if (!c) throw new CrmError(404, "NOT_FOUND", "Kontak tidak ditemukan.");
  const reply = await maybeOne<{ id: string }>(
    tx,
    "insert into contact_replies (store_id, contact_id, external_id, received_at) values ($1, $2, $3, $4) on conflict (store_id, external_id) do nothing returning id",
    [storeUuid, contactId, externalId, now],
  );
  if (!reply) return { recorded: false, task: false };
  let task = false;
  if (!(await awaitingReply(tx, storeUuid, contactId))) {
    const deal = await maybeOne<{ id: string }>(tx, "select id from deals where store_id = $1 and contact_id = $2 and kind <> 'acquisition' and closed_at is null order by opened_at desc limit 1", [storeUuid, contactId]);
    await tx.query(
      `insert into tasks (store_id, deal_id, contact_id, assignee_id, kind, title, due_at, dedupe_key, created_at)
       values ($1, $2, $3, $4, 'reply', 'Balas pelanggan', $5, $6, $7)`,
      [storeUuid, deal?.id ?? null, contactId, c.owner_id, new Date(now.getTime() + REPLY_DUE_MS), `reply:${reply.id}`, now],
    );
    task = true;
  }
  await appendOutbox(tx, storeUuid, "contact", null);
  await appendOutbox(tx, storeUuid, "product_map", null);
  return { recorded: true, task };
}

// ---- API ----

async function storeProducts(q: Queryable, storeUuid: string): Promise<{ id: string; name: string; active: boolean }[]> {
  return rows(
    q,
    `select p.id, ${NAMA_PILIHAN} as name, p.sales_status in ('active', 'testing') and m.missing_at is null as active
       from products p join product_map m on m.product_id = p.id where m.store_id = $1 order by p.name`,
    [storeUuid],
  );
}

async function metricDeals(q: Queryable, storeUuid: string): Promise<MetricDeal[]> {
  const r = await rows<{ id: string; source: string; target: string; kind: string; offered_at: Date | null; interested_at: Date | null; won: boolean; value: string }>(
    q,
    `select d.id, f.source_id as source, f.target_id as target, f.kind,
            (select min(h.changed_at) from stage_history h where h.deal_id = d.id and h.next_stage in ('ditawari', 'berminat')) as offered_at,
            (select min(h.changed_at) from stage_history h where h.deal_id = d.id and h.next_stage = 'berminat') as interested_at,
            d.stage = 'menang' as won, coalesce(d.actual_value, 0)::text as value
       from deals d join offers f on f.id = d.offer_id where d.store_id = $1 and d.kind in ('upsell', 'cross_sell')`,
    [storeUuid],
  );
  return r.map((x) => ({ id: x.id, source: x.source, target: x.target, kind: x.kind, offeredAt: x.offered_at, interestedAt: x.interested_at, won: x.won, value: toSafeInt(x.value) }));
}

async function mapData(q: Queryable, storeUuid: string, range: z.output<typeof rangeSchema>, now: Date): Promise<MapData> {
  const themes = await loadThemes(q, storeUuid);
  const products = await storeProducts(q, storeUuid);
  const { from, to, fromDay, toDay } = wibRange(range, now);
  const sources = [...new Set(themes.flatMap((t) => t.versions.flatMap((v) => v.rungs.map((r) => r.source))))];
  // shortcut: fungsi kepemilikan dipanggil per kontak; ganti dengan kueri set bila kontak toko sudah puluhan ribu.
  const owners = sources.length
    ? await rows<{ product_id: string; n: string }>(q, "select p.product_id, count(*)::text as n from contacts c cross join lateral ng_contact_products(c.store_id, c.id) p where c.store_id = $1 and p.product_id = any($2::uuid[]) group by 1", [storeUuid, sources])
    : [];
  const queued = await rows<{ source: string; target: string; kind: string }>(
    q,
    `select r.source_id as source, r.target_id as target, r.kind from offer_queue x join theme_rungs r on r.id = x.rung_id where x.store_id = $1 and x.state = 'queued'
     union all
     select r.source_id, r.target_id, r.kind from messages m join offer_queue x on x.id::text = m.source_ref join theme_rungs r on r.id = x.rung_id
      where m.store_id = $1 and m.source = 'peta' and m.status = 'queued' and m.hold_code = 'FREQUENCY_LIMIT'`,
    [storeUuid],
  );
  return {
    themes,
    products,
    metrics: { deals: await metricDeals(q, storeUuid), owners: new Map(owners.map((o) => [o.product_id, toSafeInt(o.n)])), queued, from, to },
    range: { fromDay, toDay },
    demo: false,
  };
}

export async function listMaps(ctx: AuthContext, range: z.output<typeof rangeSchema>) {
  if (!ctx.storeUuid) return demo.listMaps(ctx, range);
  const storeUuid = requireStoreUuid(ctx);
  return buildList(ctx, await mapData(db(), storeUuid, range, await crmNow(storeUuid)));
}

async function lockedTheme(tx: Queryable, storeUuid: string, id: string) {
  const t = await maybeOne<{ id: string; status: ThemeStatus; name: string; description: string }>(tx, "select id, status, name, description from product_themes where id = $1 and store_id = $2 for update", [parseId(id, "Tema"), storeUuid]);
  if (!t) throw new CrmError(404, "NOT_FOUND", "Tema tidak ditemukan.");
  if (t.status === "archived") throw new CrmError(409, "ARCHIVED", "Tema sudah diarsipkan.");
  return t;
}

export async function createTheme(ctx: AuthContext, input: z.output<typeof themeSchema>) {
  if (!ctx.storeUuid) return demo.createTheme(input);
  const storeUuid = requireStoreUuid(ctx);
  return withTx(async (tx) => {
    const t = (await maybeOne<{ id: string }>(tx, "insert into product_themes (store_id, name, description) values ($1, $2, $3) returning id", [storeUuid, input.name, input.description]))!;
    await tx.query("insert into theme_versions (store_id, theme_id, version) values ($1, $2, 1)", [storeUuid, t.id]);
    await audit(tx, { action: "product_map.create", entity: "product_theme", entityId: t.id, storeUuid, actorId: ctx.user.id });
    await appendOutbox(tx, storeUuid, "product_map", t.id);
    return { id: t.id };
  }, db());
}

export async function saveMapDraft(ctx: AuthContext, rawId: string, input: DraftInput) {
  if (!ctx.storeUuid) return demo.saveMapDraft(ctx, rawId, input);
  const storeUuid = requireStoreUuid(ctx);
  return withTx(async (tx) => {
    const theme = await lockedTheme(tx, storeUuid, rawId);
    assertCanRename(ctx, theme, input);
    let draft = await maybeOne<{ id: string; revision: number; version: number }>(tx, "select id, revision, version from theme_versions where theme_id = $1 and status = 'draft'", [theme.id]);
    if ((draft?.revision ?? 0) !== input.revision) {
      throw new CrmError(409, "REVISION_CONFLICT", "Draf sudah diubah di tempat lain. Muat versi terbaru.", { current_revision: draft?.revision ?? 0 });
    }
    const known = await rows<{ rung_key: string; at: Date }>(
      tx,
      "select r.rung_key, min(r.first_created_at) as at from theme_rungs r join theme_versions v on v.id = r.version_id where v.theme_id = $1 group by r.rung_key",
      [theme.id],
    );
    const born = new Map(known.map((k) => [k.rung_key, k.at]));
    const now = await crmNow(storeUuid, tx);
    // Selang 1 ms per baris menjaga urutan "dibuat lebih dulu" di dalam satu penyimpanan.
    const fresh = input.rungs.map((r, i) => (r.key && born.has(r.key) ? born.get(r.key)! : new Date(now.getTime() + i)));
    const rungs = rungsFromInput(input.rungs, () => randomUUID(), () => now).map((r, i) => ({ ...r, createdAt: fresh[i]! }));
    if (!draft) {
      draft = (await maybeOne<{ id: string; revision: number; version: number }>(
        tx,
        "insert into theme_versions (store_id, theme_id, version) select $1, $2, coalesce(max(version), 0) + 1 from theme_versions where theme_id = $2 returning id, revision, version",
        [storeUuid, theme.id],
      ))!;
    } else {
      await tx.query("update theme_versions set revision = revision + 1 where id = $1", [draft.id]);
      draft.revision += 1;
    }
    await tx.query("delete from theme_rungs where version_id = $1", [draft.id]);
    const products = new Set((await storeProducts(tx, storeUuid)).map((p) => p.id));
    for (const r of rungs) {
      if (!products.has(r.source) || !products.has(r.target)) throw new CrmError(422, "PRODUCT_MISSING", "Produk yang dipilih tidak ada di toko ini.");
      if (r.source === r.target) throw new CrmError(422, "SAME_PRODUCT", "Produk asal dan tujuan harus berbeda.");
      await tx.query(
        `insert into theme_rungs (store_id, version_id, rung_key, source_id, target_id, kind, delay_hours, valid_hours, priority, template_key, template_version, active, first_created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [storeUuid, draft.id, r.key, r.source, r.target, r.kind, r.delayHours, r.validHours, r.priority, r.templateKey, r.templateVersion, r.active, r.createdAt],
      );
    }
    await tx.query("update product_themes set name = $2, description = $3 where id = $1", [theme.id, input.name, input.description]);
    await audit(tx, { action: "product_map.draft", entity: "product_theme", entityId: theme.id, storeUuid, actorId: ctx.user.id, after: { version: draft.version, rungs: rungs.length } });
    await appendOutbox(tx, storeUuid, "product_map", theme.id);
    const names = new Map((await storeProducts(tx, storeUuid)).filter((p) => p.active).map((p) => [p.id, p.name]));
    return { version: draft.version, revision: draft.revision, issues: validateRungs(rungs, (id) => names.get(id) ?? null) };
  }, db());
}

export async function activateMap(ctx: AuthContext, rawId: string, input: z.output<typeof activateMapSchema>) {
  if (!ctx.storeUuid) return demo.activateMap(rawId, input);
  const storeUuid = requireStoreUuid(ctx);
  return withTx(async (tx) => {
    const theme = await lockedTheme(tx, storeUuid, rawId);
    const draft = await maybeOne<{ id: string; revision: number; version: number }>(tx, "select id, revision, version from theme_versions where theme_id = $1 and status = 'draft'", [theme.id]);
    if (!draft) throw new CrmError(409, "NO_DRAFT", "Tidak ada draf untuk diaktifkan.");
    if (draft.revision !== input.revision) throw new CrmError(409, "REVISION_CONFLICT", "Draf berubah setelah Anda meninjaunya. Tinjau ulang.", { current_revision: draft.revision });
    const rungs = (await rows<RungRow>(tx, `select ${RUNG_COLS} from theme_rungs r where r.version_id = $1`, [draft.id])).map(toRung);
    const names = new Map((await storeProducts(tx, storeUuid)).filter((p) => p.active).map((p) => [p.id, p.name]));
    const issues = validateRungs(rungs, (id) => names.get(id) ?? null);
    if (issues.length) throw new CrmError(422, "VALIDATION_FAILED", "Aktivasi ditolak. Perbaiki anak tangga yang ditandai.", { issues });
    const now = await crmNow(storeUuid, tx);
    await tx.query("update theme_versions set status = 'superseded' where theme_id = $1 and status = 'active'", [theme.id]);
    await tx.query("update theme_versions set status = 'active', published_at = $2, approved_by = $3, note = $4 where id = $1", [draft.id, now, ctx.user.id, input.reason]);
    await tx.query("update product_themes set status = 'active' where id = $1", [theme.id]);
    await audit(tx, { action: "product_map.activate", entity: "product_theme", entityId: theme.id, storeUuid, actorId: ctx.user.id, reason: input.reason, after: { version: draft.version } });
    await appendOutbox(tx, storeUuid, "product_map", theme.id);
    return { version: draft.version };
  }, db());
}

export async function archiveMap(ctx: AuthContext, rawId: string, reason: string) {
  if (!ctx.storeUuid) return demo.archiveMap(rawId);
  const storeUuid = requireStoreUuid(ctx);
  return withTx(async (tx) => {
    const theme = await lockedTheme(tx, storeUuid, rawId);
    await tx.query("update product_themes set status = 'archived' where id = $1", [theme.id]);
    await tx.query(
      `update offer_queue set state = 'cancelled', reason = 'Tema diarsipkan' where store_id = $1 and state = 'queued'
          and rung_id in (select r.id from theme_rungs r join theme_versions v on v.id = r.version_id where v.theme_id = $2)`,
      [storeUuid, theme.id],
    );
    // R-80: tawaran tema ini yang sudah antre sebagai pesan juga tidak boleh keluar.
    await tx.query(
      `update messages set status = 'blocked', block_code = 'OFFER_CLOSED', hold_code = null, updated_at = $3 where store_id = $1 and source = 'peta' and status = 'queued'
          and source_ref in (select o.id::text from offer_queue o join theme_rungs g on g.id = o.rung_id join theme_versions v on v.id = g.version_id where v.theme_id = $2)`,
      [storeUuid, theme.id, await crmNow(storeUuid, tx)],
    );
    await audit(tx, { action: "product_map.archive", entity: "product_theme", entityId: theme.id, storeUuid, actorId: ctx.user.id, reason });
    await appendOutbox(tx, storeUuid, "product_map", theme.id);
    return { status: "archived" as const };
  }, db());
}

/** "Simulasikan": pemeriksaan dan urutan tawaran untuk pelanggan contoh. Tidak menyimpan dan tidak mengirim. */
export function simulate(products: { id: string; name: string; active: boolean }[], input: z.output<typeof simulateMapSchema>, now: Date) {
  const rungs = rungsFromInput(input.rungs, () => randomUUID(), () => now).map((r, i) => ({ ...r, createdAt: new Date(now.getTime() + i) }));
  const names = new Map(products.filter((p) => p.active).map((p) => [p.id, p.name]));
  const name = (id: string) => products.find((p) => p.id === id)?.name ?? "?";
  return {
    issues: validateRungs(rungs, (id) => names.get(id) ?? null),
    steps: previewLadder(rungs, input.source.toLowerCase(), now).map((s) => ({
      target_name: name(s.rung.target), kind: s.rung.kind, priority: s.rung.priority, offered_at: s.offeredAt.toISOString(), expires_at: s.expiresAt.toISOString(), message: s.rung.templateKey !== null,
    })),
  };
}

export async function simulateMap(ctx: AuthContext, input: z.output<typeof simulateMapSchema>) {
  if (!ctx.storeUuid) return demo.simulateMap(input);
  const storeUuid = requireStoreUuid(ctx);
  return simulate(await storeProducts(db(), storeUuid), input, await crmNow(storeUuid));
}
