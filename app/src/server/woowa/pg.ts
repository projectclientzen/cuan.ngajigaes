// Penyimpanan pengiriman di PostgreSQL (APP_MODE=test dan live). Perilaku sama dengan penyimpanan memori; kunci tujuan memakai
// pg_advisory_xact_lock sehingga dua pekerja tidak memeriksa dan mengirim ke nomor yang sama bersamaan.
import type { Pool, PoolClient } from "pg";
import type { Audience, AudienceRow, Candidate } from "@/domain/woowa/audience";
import { DEFAULT_SERVICE, kindOf, REMINDER_TEMPLATE, SERVICE_PURPOSES, wibDayStart, type OrderFact, type SendFacts } from "@/domain/woowa/dispatch";
import { normalizePhoneId } from "@/domain/woowa/phone";
import { applyEvidence } from "@/domain/woowa/status";
import { findWoowaTemplate, linkBindingsOf, renderMessage, type Bindings } from "@/domain/woowa/templates";
import { isMarketing, PURPOSE_PRIORITY, type ExclusionReason, type MessageStatus } from "@/domain/woowa/types";
import { audit } from "@/server/audit";
import { CrmError, isUuid } from "@/server/crm/common";
import { cancelContactTokens } from "@/server/crm/runtime";
import { appendOutbox } from "@/server/db/outbox";
import { getEnv } from "@/server/env";
import { enqueue } from "@/server/db/jobs";
import { maybeOne, rows, toSafeInt, withTx, type Queryable } from "@/server/db/tx";
import { NAMA_PILIHAN } from "@/server/scalev/picker";
import { decryptValue, encryptValue, phoneDestKey } from "./identity";
import { linkAllowed } from "./locked";
import type {
  Broadcast, ClaimedSend, DestScope, EventResult, MessageEventRow, MessageFilter, NewBroadcast, NewMessage, OutMessage, ProviderEvent, SegmentSpec, SenderState, StopResult, StorePolicy, WoowaStore,
} from "./model";
import { phoneOfContact } from "./pg-outbound";
import type { LookupResult } from "./transport";

const SENT_SQL = "('sending','accepted','unknown','delivered','read','replied')";
const MARKETING_SQL = "('upsell','cross_sell','promo')";
/** Sama dengan kindOf(): pesan layanan = bukan broadcast dan bertujuan layanan. */
const SERVICE_SQL = `(source <> 'broadcast' and purpose in (${SERVICE_PURPOSES.map((p) => `'${p}'`).join(",")}))`;
const PRIORITY_SQL = `case purpose ${Object.entries(PURPOSE_PRIORITY).map(([k, v]) => `when '${k}' then ${v}`).join(" ")} else 9 end`;

interface MsgRow {
  id: string; store_id: string; source: OutMessage["source"]; source_ref: string; broadcast_id: string | null; contact_id: string; dest_key: string; purpose: OutMessage["purpose"];
  mode: OutMessage["mode"]; template_key: string; template_version: number; dedup_key: string; status: MessageStatus; hold_code: string | null; block_code: string | null;
  holds: number; attempts: number; not_before: Date; expires_at: Date | null; provider_ref: string | null; claimed_at: Date | null; accepted_at: Date | null; checked_at: Date | null;
  last_error: string | null; evidence_event_id: string | null; resolution: OutMessage["resolution"]; context: OutMessage["context"]; created_at: Date; updated_at: Date;
}
const toMsg = (r: MsgRow): OutMessage => ({
  id: r.id, storeId: r.store_id, source: r.source, sourceRef: r.source_ref, broadcastId: r.broadcast_id, contactId: r.contact_id, destKey: r.dest_key, purpose: r.purpose, mode: r.mode,
  templateKey: r.template_key, templateVersion: r.template_version, dedupKey: r.dedup_key, status: r.status, holdCode: r.hold_code, blockCode: r.block_code, holds: r.holds, attempts: r.attempts,
  notBefore: r.not_before, expiresAt: r.expires_at, providerRef: r.provider_ref, claimedAt: r.claimed_at, acceptedAt: r.accepted_at, checkedAt: r.checked_at, lastError: r.last_error,
  evidenceEventId: r.evidence_event_id, resolution: r.resolution, context: r.context ?? {}, createdAt: r.created_at, updatedAt: r.updated_at,
});

interface BcRow {
  id: string; store_id: string; name: string; mode: Broadcast["mode"]; template_key: string; template_version: number; segment: SegmentSpec; link_url: string | null; link_expires_at: Date | null;
  internal_numbers: string[]; version: number; revision: number; status: Broadcast["status"]; paused_from: Broadcast["pausedFrom"]; created_by: string; approved_by: string | null;
  approved_version: number | null; approved_at: Date | null; scheduled_at: Date | null; expires_at: Date | null; audience_frozen_at: Date | null; audience_counts: Broadcast["audienceCounts"];
  created_at: Date; updated_at: Date;
}
const toBc = (r: BcRow): Broadcast => ({
  id: r.id, storeId: r.store_id, name: r.name, mode: r.mode, templateKey: r.template_key, templateVersion: r.template_version, segment: r.segment, linkUrl: r.link_url, linkExpiresAt: r.link_expires_at,
  internalNumbers: r.internal_numbers.map(decryptValue).filter((n): n is string => n !== null), version: r.version, revision: r.revision, status: r.status, pausedFrom: r.paused_from, createdBy: r.created_by, approvedBy: r.approved_by,
  approvedVersion: r.approved_version, approvedAt: r.approved_at, scheduledAt: r.scheduled_at, expiresAt: r.expires_at, audienceFrozenAt: r.audience_frozen_at, audienceCounts: r.audience_counts,
  createdAt: r.created_at, updatedAt: r.updated_at,
});

const BC_COLS: Record<string, string> = {
  name: "name", mode: "mode", templateKey: "template_key", templateVersion: "template_version", segment: "segment", linkUrl: "link_url", linkExpiresAt: "link_expires_at", internalNumbers: "internal_numbers",
  version: "version", status: "status", pausedFrom: "paused_from", approvedBy: "approved_by", approvedVersion: "approved_version", approvedAt: "approved_at", scheduledAt: "scheduled_at",
  expiresAt: "expires_at", audienceFrozenAt: "audience_frozen_at", audienceCounts: "audience_counts",
};
const JSON_COLS = new Set(["segment", "audience_counts"]);

const mapPayment = (p: string | null, orderStatus: string | null, known: boolean): OrderFact => {
  if (!known) return "unknown";
  if (p && ["paid", "settled", "partial_refund", "refunded"].includes(p)) return "paid";
  if (p === "unpaid" || p === "pending") return orderStatus === "cancelled" || orderStatus === "deleted" ? "closed" : "unpaid";
  if (p === "failed" || p === "expired") return "closed";
  return "unknown";
};

// Antre nyata (broadcast selalu; alur hanya saat ada saklar menyala), dibuat sebelum batas, dan sudah waktunya.
const STALE_QUEUE = "store_id = $1 and status = 'queued' and mode = 'production' and created_at < $2 and (not_before <= $3 or hold_code is not null or attempts > 0) and (source = 'broadcast' or exists (select 1 from woowa_live_switch w where w.store_id = $1 and w.enabled))";

export class PgWoowaStore implements WoowaStore {
  constructor(
    private readonly pool: Pool,
    readonly storeId: string,
    private readonly clock: () => Date = () => new Date(),
    private readonly actorFallback: string | null = null,
  ) {}

  now(): Date {
    return this.clock();
  }

  // ---- broadcast
  async listBroadcasts(): Promise<Broadcast[]> {
    return (await rows<BcRow>(this.pool, "select * from broadcasts where store_id = $1 order by created_at desc, id", [this.storeId])).map(toBc);
  }
  async getBroadcast(id: string): Promise<Broadcast | null> {
    if (!isUuid(id)) return null;
    const r = await maybeOne<BcRow>(this.pool, "select * from broadcasts where id = $1 and store_id = $2", [id, this.storeId]);
    return r ? toBc(r) : null;
  }
  async insertBroadcast(n: NewBroadcast, now: Date): Promise<Broadcast> {
    const r = await maybeOne<BcRow>(
      this.pool,
      `insert into broadcasts (store_id, name, mode, template_key, template_version, segment, link_url, link_expires_at, internal_numbers, expires_at, created_by, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $12) returning *`,
      [this.storeId, n.name, n.mode, n.templateKey, n.templateVersion, JSON.stringify(n.segment), n.linkUrl, n.linkExpiresAt, n.internalNumbers.map(encryptValue), n.expiresAt, n.createdBy, now],
    );
    return toBc(r!);
  }
  async updateBroadcast(id: string, expectedRevision: number, patch: Partial<Broadcast>, now: Date, q: Queryable = this.pool): Promise<Broadcast | null> {
    const sets: string[] = [];
    const args: unknown[] = [id, this.storeId, expectedRevision, now];
    for (const [k, v] of Object.entries(patch)) {
      const col = BC_COLS[k];
      if (!col) continue;
      args.push(k === "internalNumbers" ? (v as string[]).map(encryptValue) : JSON_COLS.has(col) ? (v === null ? null : JSON.stringify(v)) : v);
      sets.push(`${col} = $${args.length}${JSON_COLS.has(col) ? "::jsonb" : ""}`);
    }
    const r = await maybeOne<BcRow>(q, `update broadcasts set ${sets.length ? sets.join(", ") + "," : ""} revision = revision + 1, updated_at = $4 where id = $1 and store_id = $2 and revision = $3 returning *`, args);
    return r ? toBc(r) : null;
  }

  // ---- audiens
  async loadCandidates(spec: SegmentSpec, now: Date): Promise<Candidate[]> {
    for (const id of [...spec.bought_product_ids, ...(spec.target_product_id ? [spec.target_product_id] : [])]) {
      if (!isUuid(id)) throw new CrmError(422, "VALIDATION", "ID produk pada segmen tidak valid.");
    }
    const since = spec.paid_within_days ? new Date(now.getTime() - spec.paid_within_days * 86_400_000) : null;
    const list = await rows<{ id: string; display_name: string; consent: "granted" | "revoked" | "none"; phone_enc: string | null; owns: boolean; irrelevant: string | null }>(
      this.pool,
      `with buyers as (
         select distinct o.contact_id from orders o
          where o.store_id = $1 and o.paid_at is not null and o.paid_at <= $2 and o.contact_id is not null
            and ($3::timestamptz is null or o.paid_at >= $3)
            and (cardinality($4::uuid[]) = 0 or exists (select 1 from order_items oi where oi.order_id = o.id and oi.product_id = any($4::uuid[])))
       )
       select c.id, c.display_name, ng_contact_consent(c.id, 'marketing') as consent,
              (select i.value_enc from identities i where i.contact_id = c.id and i.kind = 'phone' and i.verified_at is not null order by i.created_at, i.id limit 1) as phone_enc,
              ($5::uuid is not null and exists (select 1 from ng_contact_products($1, c.id) p where p.product_id = $5::uuid)) as owns,
              case
                when exists (select 1 from contact_tags t where t.contact_id = c.id and t.name = 'komplain') then 'Ada komplain terbuka'
                when exists (select 1 from orders o2 where o2.store_id = $1 and o2.contact_id = c.id and o2.paid_at is null and o2.payment_status in ('unpaid', 'pending') and o2.order_status not in ('cancelled', 'deleted')) then 'Ada pembayaran yang menunggu'
                when $5::uuid is not null and exists (select 1 from deals d join offers f on f.id = d.offer_id where d.contact_id = c.id and f.target_id = $5::uuid and d.stage not in ('menang', 'hilang')) then 'Penawaran produk ini sedang berjalan'
              end as irrelevant
         from buyers b join contacts c on c.id = b.contact_id
        where c.store_id = $1 order by c.id`,
      [this.storeId, now, since, spec.bought_product_ids, spec.target_product_id],
    );
    const norm = list.map((c) => normalizePhoneId(c.phone_enc ? decryptValue(c.phone_enc) : null));
    const keys = [...new Set(norm.filter((x): x is string => !!x).map(phoneDestKey))];
    const blocked = new Set((await rows<{ dest_key: string }>(this.pool, "select dest_key from message_blocks where store_id = $1 and dest_key = any($2::text[])", [this.storeId, keys])).map((r) => r.dest_key));
    const sent = new Map(
      (
        await rows<{ dest_key: string; n: string }>(
          this.pool,
          `select dest_key, count(*)::text as n from messages where store_id = $1 and dest_key = any($2::text[]) and purpose in ${MARKETING_SQL}
              and status in ${SENT_SQL} and claimed_at >= $3 group by dest_key`,
          [this.storeId, keys, new Date(now.getTime() - 7 * 86_400_000)],
        )
      ).map((r) => [r.dest_key, toSafeInt(r.n)]),
    );
    return list.map((c, i) => {
      const e = norm[i] ?? null;
      const key = e ? phoneDestKey(e) : null;
      return {
        contactId: c.id, name: c.display_name, rawPhone: c.phone_enc ? decryptValue(c.phone_enc) : null, consent: c.consent, ownsTarget: c.owns, irrelevant: c.irrelevant,
        blocked: key ? blocked.has(key) : false, promoSent7d: key ? (sent.get(key) ?? 0) : 0,
      };
    });
  }

  async replaceRecipients(broadcastId: string, audience: Audience): Promise<void> {
    await withTx(async (tx) => {
      await tx.query("delete from broadcast_recipients where broadcast_id = $1 and store_id = $2", [broadcastId, this.storeId]);
      for (const r of audience.rows) {
        await tx.query(
          `insert into broadcast_recipients (store_id, broadcast_id, contact_id, dest_key, state, exclusion, detail) values ($1, $2, $3, $4, $5, $6, $7)`,
          [this.storeId, broadcastId, r.contactId, r.e164 ? phoneDestKey(r.e164) : null, r.state, r.reason, r.detail],
        );
      }
    }, this.pool);
  }
  async listRecipients(broadcastId: string, f: { reason?: string; limit?: number } = {}): Promise<AudienceRow[]> {
    const args: unknown[] = [broadcastId, this.storeId];
    let cond = "";
    if (f.reason === "eligible") cond = "and r.state = 'eligible'";
    else if (f.reason) {
      args.push(f.reason);
      cond = `and r.exclusion = $${args.length}`;
    }
    args.push(f.limit ?? 1000);
    const list = await rows<{ contact_id: string; name: string; state: "eligible" | "excluded"; exclusion: ExclusionReason | null; detail: string | null }>(
      this.pool,
      `select r.contact_id, c.display_name as name, r.state, r.exclusion, r.detail from broadcast_recipients r join contacts c on c.id = r.contact_id
        where r.broadcast_id = $1 and r.store_id = $2 ${cond} order by r.contact_id limit $${args.length}`,
      args,
    );
    const who = await this.describeContacts(list.map((x) => x.contact_id));
    return list.map((x) => ({ contactId: x.contact_id, name: x.name, e164: who.get(x.contact_id)?.e164 ?? null, state: x.state, reason: x.exclusion, detail: x.detail }));
  }

  async describeContacts(ids: string[]): Promise<Map<string, { name: string; e164: string | null }>> {
    const list = await rows<{ id: string; display_name: string; phone_enc: string | null }>(
      this.pool,
      `select c.id, c.display_name, (select i.value_enc from identities i where i.contact_id = c.id and i.kind = 'phone' and i.verified_at is not null order by i.created_at, i.id limit 1) as phone_enc
         from contacts c where c.store_id = $1 and c.id = any($2::uuid[])`,
      [this.storeId, ids.filter(isUuid)],
    );
    return new Map(list.map((c) => [c.id, { name: c.display_name, e164: normalizePhoneId(c.phone_enc ? decryptValue(c.phone_enc) : null) }]));
  }

  async listProducts(): Promise<{ id: string; name: string }[]> {
    return rows<{ id: string; name: string }>(this.pool, `select p.id, ${NAMA_PILIHAN} as name from product_map m join products p on p.id = m.product_id where m.store_id = $1 order by name, p.id`, [this.storeId]);
  }

  async contactSummary(): Promise<{ contacts: number; granted: number }> {
    const r = await maybeOne<{ n: string; g: string }>(this.pool, "select count(*)::text as n, count(*) filter (where ng_contact_consent(id, 'marketing') = 'granted')::text as g from contacts where store_id = $1", [this.storeId]);
    return { contacts: toSafeInt(r?.n ?? "0"), granted: toSafeInt(r?.g ?? "0") };
  }

  // ---- pesan
  private async insertOne(q: Queryable, m: NewMessage, now: Date): Promise<boolean> {
    const r = await maybeOne<{ id: string }>(
      q,
      `insert into messages (store_id, source, source_ref, broadcast_id, contact_id, dest_key, purpose, mode, template_key, template_version, dedup_key, not_before, expires_at, context, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15, $15)
       on conflict (store_id, dedup_key) do nothing returning id`,
      [this.storeId, m.source, m.sourceRef, m.broadcastId, m.contactId, m.destKey, m.purpose, m.mode, m.templateKey, m.templateVersion, m.dedupKey, m.notBefore, m.expiresAt, JSON.stringify(m.context), now],
    );
    return r !== null;
  }
  async insertMessages(list: NewMessage[], now: Date): Promise<number> {
    return withTx(async (tx) => {
      let n = 0;
      for (const m of list) if (await this.insertOne(tx, m, now)) n++;
      return n;
    }, this.pool);
  }
  async scheduleBroadcast(id: string, expectedRevision: number, patch: Partial<Broadcast>, jobKey: string, messages: NewMessage[], now: Date): Promise<{ ok: boolean; inserted: number; jobCreated: boolean }> {
    return withTx(async (tx) => {
      const b = await this.updateBroadcast(id, expectedRevision, patch, now, tx);
      if (!b) return { ok: false, inserted: 0, jobCreated: false };
      const job = await enqueue(tx, { queue: "outbox", kind: "broadcast.dispatch", storeId: this.storeId, payload: { broadcastId: id }, dedupeKey: jobKey, runAt: patch.scheduledAt ?? now });
      let inserted = 0;
      for (const m of messages) if (await this.insertOne(tx, m, now)) inserted++;
      await appendOutbox(tx, this.storeId, "contact", id);
      return { ok: true, inserted, jobCreated: job.created };
    }, this.pool);
  }
  async createJob(key: string, now: Date): Promise<boolean> {
    return (await enqueue(this.pool, { queue: "outbox", kind: "broadcast.dispatch", storeId: this.storeId, dedupeKey: key, runAt: now })).created;
  }
  async jobCount(prefix: string): Promise<number> {
    const r = await maybeOne<{ n: string }>(this.pool, "select count(*)::text as n from jobs where store_id = $1 and starts_with(dedupe_key, $2)", [this.storeId, prefix]);
    return toSafeInt(r?.n ?? "0");
  }
  async getMessage(id: string): Promise<OutMessage | null> {
    if (!isUuid(id)) return null;
    const r = await maybeOne<MsgRow>(this.pool, "select * from messages where id = $1 and store_id = $2", [id, this.storeId]);
    return r ? toMsg(r) : null;
  }
  async listMessages(f: MessageFilter): Promise<{ items: OutMessage[]; total: number }> {
    const args: unknown[] = [this.storeId];
    const where = ["store_id = $1"];
    if (f.broadcastId) { args.push(f.broadcastId); where.push(`broadcast_id = $${args.length}`); }
    if (f.status?.length) { args.push(f.status); where.push(`status = any($${args.length}::text[])`); }
    if (f.source) { args.push(f.source); where.push(`source = $${args.length}`); }
    if (f.contactId) { args.push(f.contactId); where.push(`contact_id = $${args.length}`); }
    const cond = where.join(" and ");
    const total = await maybeOne<{ n: string }>(this.pool, `select count(*)::text as n from messages where ${cond}`, args);
    args.push(f.limit ?? 100, f.offset ?? 0);
    const items = await rows<MsgRow>(this.pool, `select * from messages where ${cond} order by created_at, id limit $${args.length - 1} offset $${args.length}`, args);
    return { items: items.map(toMsg), total: toSafeInt(total?.n ?? "0") };
  }
  async countByStatus(f: { broadcastId?: string }): Promise<Record<string, number>> {
    const args: unknown[] = [this.storeId];
    let cond = "";
    if (f.broadcastId) { args.push(f.broadcastId); cond = "and broadcast_id = $2"; }
    const r = await rows<{ status: string; n: string; held: string }>(
      this.pool,
      `select status, count(*)::text as n, count(*) filter (where status = 'queued' and hold_code is not null)::text as held from messages where store_id = $1 ${cond} group by status`,
      args,
    );
    const out: Record<string, number> = {};
    for (const x of r) {
      out[x.status] = toSafeInt(x.n);
      if (toSafeInt(x.held) > 0) out.held = (out.held ?? 0) + toSafeInt(x.held);
    }
    return out;
  }
  async dueMessages(now: Date, limit: number): Promise<OutMessage[]> {
    const r = await rows<MsgRow>(
      this.pool,
      `select * from messages where store_id = $1 and status = 'queued' and not_before <= $2 order by ${PRIORITY_SQL}, not_before, created_at, id limit $3`,
      [this.storeId, now, limit],
    );
    return r.map(toMsg);
  }

  // ---- kunci tujuan
  async withDestination<T>(destKey: string, fn: (d: DestScope) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`${this.storeId}:${destKey}`]);
      const out = await fn(this.scope(client));
      await client.query("COMMIT");
      return out;
    } catch (e) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  private scope(c: PoolClient): DestScope {
    return {
      getMessage: async (id) => {
        const r = await maybeOne<MsgRow>(c, "select * from messages where id = $1 and store_id = $2 for update", [id, this.storeId]);
        return r ? toMsg(r) : null;
      },
      loadSendFacts: (m, now) => this.facts(c, m, now),
      markBlocked: async (id, code, now) => {
        await c.query("update messages set status = 'blocked', block_code = $2, hold_code = null, updated_at = $3 where id = $1", [id, code, now]);
        await appendOutbox(c, this.storeId, "contact", id);
      },
      markHeld: async (id, code, until, now, countHold) => {
        await c.query("update messages set hold_code = $2, not_before = $3, holds = holds + $5, updated_at = $4 where id = $1", [id, code, until, now, countHold ? 1 : 0]);
      },
      claimSending: (id, now) => this.claim(c, id, now),
    };
  }

  private async bindings(q: Queryable, m: OutMessage, b: Broadcast | null, now: Date): Promise<{ bindings: Bindings; expired: boolean; e164: string | null }> {
    const bind: Bindings = {};
    // Bentuk tautan bayar, pemulihan dan produk dari Scalev belum divalidasi: di luar simulasi dibiarkan kosong
    // sehingga pesan bertautan diblokir (LINK_INVALID), bukan mengirim tautan contoh ke pelanggan.
    const sample = (url: string): string | null => (m.mode === "simulation" ? url : null);
    let expired = false;
    const contact = await maybeOne<{ display_name: string }>(q, "select display_name from contacts where id = $1", [m.contactId]);
    bind["contact.first_name"] = contact?.display_name ?? "";
    const e164 = await phoneOfContact(q, m.contactId);
    if (m.context.orderId) {
      const o = await maybeOne<{ external_id: string; invoice_total: string; pay_ref: string | null }>(q, "select external_id, invoice_total::text, pay_ref from orders where id = $1 and store_id = $2", [m.context.orderId, this.storeId]);
      if (o) {
        bind["order.external_id"] = o.external_id;
        bind["order.amount"] = o.invoice_total;
        // Bentuk tautan nyata menunggu validasi Scalev; di simulasi, adanya pay_ref berarti tautan bayar tersedia.
        bind["order.pay_url"] = o.pay_ref ? sample(`https://bayar.contoh.test/${o.external_id}`) : null;
      }
    }
    if (m.context.intentId) {
      const i = await maybeOne<{ recovery_ref: string | null; expires_at: Date | null }>(q, "select recovery_ref, expires_at from intents where id = $1 and store_id = $2", [m.context.intentId, this.storeId]);
      bind["intent.recovery_url"] = i?.recovery_ref ? sample(`https://checkout.contoh.test/pulih/${i.recovery_ref}`) : null;
      if (i?.expires_at && i.expires_at.getTime() < now.getTime()) expired = true;
    }
    const target = m.context.offerProductId ?? b?.segment.target_product_id ?? null;
    if (target) {
      const p = await maybeOne<{ name: string }>(q, "select name from products where id = $1", [target]);
      bind["offer.product_name"] = p?.name ?? "produk";
    }
    if (b) {
      // R-72: di live, tautan yang benar-benar keluar harus di domain yang diizinkan; selain itu pesan diblokir.
      bind["offer.url"] = m.mode !== "simulation" && getEnv().mode === "live" && b.linkUrl && !linkAllowed(b.linkUrl) ? null : b.linkUrl;
      if (b.linkExpiresAt && b.linkExpiresAt.getTime() < now.getTime()) expired = true;
    } else if (target) bind["offer.url"] = sample(`https://toko.contoh.test/produk/${target.slice(0, 8)}`);
    return { bindings: bind, expired, e164 };
  }

  private async facts(c: Queryable, m: OutMessage, now: Date): Promise<SendFacts> {
    const b = m.broadcastId ? await this.getBroadcastOn(c, m.broadcastId) : null;
    const tpl = findWoowaTemplate(m.templateKey, m.templateVersion);
    const { bindings, expired, e164 } = await this.bindings(c, m, b, now);
    const needsLink = tpl ? linkBindingsOf(tpl).length > 0 : false;
    const link = !needsLink || !tpl ? "na" : renderMessage(tpl, bindings).missingLink ? "missing" : expired ? "expired" : "ok";
    const consent = (await maybeOne<{ s: "granted" | "revoked" | "none" }>(c, "select ng_contact_consent($1, 'marketing') as s", [m.contactId]))?.s ?? "none";
    // R-68: kunci saat antre bisa `nophone:` atau nomor lama; blokir dan batas frekuensi mengikuti nomor yang benar-benar dituju.
    const destKeys = e164 ? [...new Set([m.destKey, phoneDestKey(e164)])] : [m.destKey];
    const blocked = (await maybeOne<{ x: number }>(c, "select 1 as x from message_blocks where store_id = $1 and dest_key = any($2::text[])", [this.storeId, destKeys])) !== null;
    const p = m.purpose;
    let payment: OrderFact = "na";
    if ((p === "payment_reminder" || p === "post_purchase") && m.context.orderId) {
      const o = await maybeOne<{ payment_status: string; order_status: string; paid_at: Date | null }>(c, "select payment_status, order_status, paid_at from orders where id = $1 and store_id = $2", [m.context.orderId, this.storeId]);
      payment = o?.paid_at ? "paid" : mapPayment(o?.payment_status ?? null, o?.order_status ?? null, !!o);
    }
    let intent: SendFacts["intent"] = "na";
    if (p === "checkout_recovery") {
      if (!m.context.intentId) intent = "unknown";
      else {
        const i = await maybeOne<{ status: string; has_order: boolean }>(c, "select status, exists (select 1 from orders o where o.store_id = i.store_id and o.intent_id = i.id) as has_order from intents i where i.id = $1 and i.store_id = $2", [m.context.intentId, this.storeId]);
        intent = !i ? "unknown" : i.status === "abandoned" && !i.has_order ? "abandoned" : "other";
      }
    }
    let owns: SendFacts["owns"] = "na";
    if (isMarketing(p)) {
      const target = m.context.offerProductId ?? b?.segment.target_product_id ?? null;
      if (target) owns = (await maybeOne<{ x: number }>(c, "select 1 as x from ng_contact_products($1, $2) where product_id = $3::uuid", [this.storeId, m.contactId, target])) !== null;
    }
    let paused = false;
    if (b) paused = b.status === "paused";
    else if (m.source === "flow") {
      const pl = await maybeOne<{ status: string }>(c, "select p.status from flow_tokens ft join runs r on r.id = ft.run_id join pipelines p on p.id = r.pipeline_id where ft.id = $1::uuid", [m.sourceRef]);
      paused = pl?.status === "paused";
    }
    // Pelanggan membalas: pesan Peta Produk dan after-sales menunggu sampai tugas "Balas pelanggan" selesai.
    if (!paused && m.context.pausable) paused = (await maybeOne(c, "select 1 as x from tasks where store_id = $1 and contact_id = $2 and kind = 'reply' and status = 'open'", [this.storeId, m.contactId])) !== null;
    const sender = await this.getSenderOn(c);
    const { service } = await this.getPolicyOn(c);
    const count = async (extra: string, since: Date, args: unknown[] = []): Promise<number> =>
      toSafeInt((await maybeOne<{ n: string }>(c, `select count(*)::text as n from messages where store_id = $1 and id <> $2 and status in ${SENT_SQL} and claimed_at >= $3 ${extra}`, [this.storeId, m.id, since, ...args]))?.n ?? "0");
    return {
      now, sendEnabled: false, senderHalted: sender.halted, transportReady: true, paused, cancelled: b ? b.status === "cancelled" : false, destinationBlocked: blocked, consent, payment, intent, owns, link,
      versionOk: b ? b.approvedVersion === b.version && b.status !== "draft" : true,
      templateApproved: tpl?.status === "approved",
      internalAllowed: m.mode === "internal_test" ? !!e164 && !!b?.internalNumbers.includes(e164) : "na",
      service,
      eventReminders: kindOf(m.source, m.purpose) === "layanan" && m.templateKey === REMINDER_TEMPLATE && service.maxRemindersPerEvent !== null
        ? await count("and source_ref = $4 and template_key = $5", new Date(0), [m.sourceRef, REMINDER_TEMPLATE])
        : 0,
      sentAuto24h: await count(`and dest_key = any($4::text[]) and source <> 'broadcast'${service.skipDailyLimit ? ` and not ${SERVICE_SQL}` : ""}`, new Date(now.getTime() - 86_400_000), [destKeys]),
      sentPromo7d: await count(`and dest_key = any($4::text[]) and purpose in ${MARKETING_SQL}`, new Date(now.getTime() - 7 * 86_400_000), [destKeys]),
      sentToday: await count("", wibDayStart(now)),
    };
  }

  private async getBroadcastOn(q: Queryable, id: string): Promise<Broadcast | null> {
    const r = await maybeOne<BcRow>(q, "select * from broadcasts where id = $1 and store_id = $2", [id, this.storeId]);
    return r ? toBc(r) : null;
  }

  private async claim(c: Queryable, id: string, now: Date): Promise<ClaimedSend | null> {
    const row = await maybeOne<MsgRow>(c, "select * from messages where id = $1 and store_id = $2 and status = 'queued' for update", [id, this.storeId]);
    if (!row) return null;
    if (row.mode === "production" && (await this.revertIfSwitchedOff(c, id, now))) return null;
    const m = toMsg(row);
    const tpl = findWoowaTemplate(m.templateKey, m.templateVersion);
    const b = m.broadcastId ? await this.getBroadcastOn(c, m.broadcastId) : null;
    const { bindings, e164 } = await this.bindings(c, m, b, now);
    if (!e164 || !tpl) {
      await c.query("update messages set status = 'blocked', block_code = 'NO_DESTINATION', hold_code = null, updated_at = $2 where id = $1", [id, now]);
      return null;
    }
    const attempt = m.attempts + 1;
    await c.query("update messages set status = 'sending', attempts = $2, claimed_at = $3, hold_code = null, updated_at = $3, dest_key = $4 where id = $1", [id, attempt, now, phoneDestKey(e164)]);
    await c.query("insert into message_attempts (message_id, n, outcome, at) values ($1, $2, 'requested', $3)", [id, attempt, now]);
    return { attempt, to: e164, text: renderMessage(tpl, bindings).text, template: { key: m.templateKey, version: m.templateVersion }, idempotencyKey: m.dedupKey };
  }

  /** Pesan yang antre lagi (gagal sementara) sesudah saklar alurnya dimatikan kembali ke simulasi, tidak dikirim. */
  private async revertIfSwitchedOff(q: Queryable, id: string, now: Date): Promise<boolean> {
    const r = await q.query(
      `update messages m set mode = 'simulation', updated_at = $3 where m.id = $2 and m.store_id = $1 and exists (
         select 1 from woowa_live_switch w where w.store_id = $1 and not w.enabled and w.flow_key = case m.source
           when 'postpurchase' then 'postpurchase'
           when 'flow' then (select 'pipeline:' || r.pipeline_id from flow_tokens t join runs r on r.id = t.run_id where t.id::text = m.source_ref)
           when 'peta' then (select 'theme:' || v.theme_id from offer_queue o join theme_rungs g on g.id = o.rung_id join theme_versions v on v.id = g.version_id where o.id::text = m.source_ref)
         end)`,
      [this.storeId, id, now],
    );
    return (r.rowCount ?? 0) > 0;
  }

  private async attempt(q: Queryable, id: string, outcome: string, code: string | null, now: Date): Promise<void> {
    await q.query("insert into message_attempts (message_id, n, outcome, code, at) select id, greatest(attempts, 1), $2, $3, $4 from messages where id = $1", [id, outcome, code, now]);
  }

  // shortcut: mendekripsi semua nomor seperti STOP; hanya dipakai saat pemilik menyimpan atau menguji nomor internal.
  async matchesContact(e164s: string[]): Promise<boolean> {
    const want = new Set(e164s);
    const all = await rows<{ value_enc: string }>(this.pool, "select value_enc from identities where kind = 'phone'");
    return all.some((i) => want.has(normalizePhoneId(decryptValue(i.value_enc)) ?? ""));
  }

  private async getPolicyOn(q: Queryable): Promise<StorePolicy> {
    const r = await maybeOne<{ config: Partial<StorePolicy> }>(q, "select config from woowa_policy where store_id = $1", [this.storeId]);
    return { service: { ...DEFAULT_SERVICE, ...r?.config.service }, internalNumbers: (r?.config.internalNumbers ?? []).map(decryptValue).filter((n): n is string => n !== null) };
  }
  getPolicy(): Promise<StorePolicy> {
    return this.getPolicyOn(this.pool);
  }
  async setPolicy(p: StorePolicy, by: string, now: Date): Promise<void> {
    await this.pool.query(
      `insert into woowa_policy (store_id, config, updated_by, updated_at) values ($1, $2::jsonb, $3, $4)
       on conflict (store_id) do update set config = excluded.config, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      [this.storeId, JSON.stringify({ ...p, internalNumbers: p.internalNumbers.map(encryptValue) }), isUuid(by) ? by : null, now],
    );
  }

  async resolveUncertain(id: string, outcome: "sent" | "not_sent", r: { note: string; by: string }, staleBefore: Date, now: Date): Promise<boolean> {
    if (!isUuid(id)) return false;
    return withTx(async (tx) => {
      const set = outcome === "sent"
        ? "status = 'accepted', resolution = 'owner_sent', accepted_at = coalesce(accepted_at, $6), last_error = null"
        : "status = 'failed', resolution = 'owner_not_sent', block_code = 'OWNER_NOT_SENT', last_error = 'OWNER_NOT_SENT'";
      const done = await tx.query(
        `update messages set ${set}, resolution_note = $3, resolved_by = $4, resolved_at = $6, updated_at = $6
          where id = $1 and store_id = $2 and (status = 'unknown' or (status = 'sending' and claimed_at <= $5))`,
        [id, this.storeId, r.note, isUuid(r.by) ? r.by : null, staleBefore, now],
      );
      if (!done.rowCount) return false;
      await appendOutbox(tx, this.storeId, "contact", id);
      return true;
    }, this.pool);
  }
  async countStaleQueue(createdBefore: Date, now: Date): Promise<number> {
    return toSafeInt((await maybeOne<{ n: string }>(this.pool, `select count(*)::text as n from messages where ${STALE_QUEUE}`, [this.storeId, createdBefore, now]))?.n ?? "0");
  }

  /** Antrean nyata yang basi tidak keluar: broadcast dibatalkan, pesan alur kembali ke simulasi (seperti saklar dimatikan). */
  async dropStaleQueue(createdBefore: Date, now: Date): Promise<number> {
    const r = await this.pool.query(
      `update messages set mode = case when source = 'broadcast' then mode else 'simulation' end,
              status = case when source = 'broadcast' then 'cancelled' else status end,
              block_code = case when source = 'broadcast' then 'STALE_AFTER_HALT' else block_code end,
              hold_code = null, updated_at = $3
        where ${STALE_QUEUE}`,
      [this.storeId, createdBefore, now],
    );
    return r.rowCount ?? 0;
  }

  async leaveUnknown(by: string, staleBefore: Date, now: Date): Promise<number> {
    const r = await this.pool.query(
      `update messages set status = 'unknown', resolution = 'left_unknown', resolved_by = $2, resolved_at = $4, updated_at = $4
        where store_id = $1 and resolution is distinct from 'left_unknown' and (status = 'unknown' or (status = 'sending' and claimed_at <= $3))`,
      [this.storeId, isUuid(by) ? by : null, staleBefore, now],
    );
    return r.rowCount ?? 0;
  }

  async markAccepted(id: string, providerRef: string, now: Date): Promise<void> {
    await withTx(async (tx) => {
      await tx.query("update messages set status = 'accepted', provider_ref = $2, accepted_at = $3, last_error = null, updated_at = $3 where id = $1 and status in ('sending', 'unknown') and resolution is null", [id, providerRef, now]);
      await this.attempt(tx, id, "accepted", null, now);
      await appendOutbox(tx, this.storeId, "contact", id);
    }, this.pool);
  }
  async markUnknown(id: string, code: string, now: Date, providerRef: string | null = null): Promise<void> {
    await withTx(async (tx) => {
      await tx.query("update messages set status = 'unknown', last_error = $2, provider_ref = coalesce($4, provider_ref), checked_at = null, updated_at = $3 where id = $1 and status = 'sending' and resolution is null", [id, code, now, providerRef]);
      await this.attempt(tx, id, "timeout", code, now);
      await appendOutbox(tx, this.storeId, "contact", id);
    }, this.pool);
  }
  async markRetry(id: string, notBefore: Date, code: string, now: Date): Promise<void> {
    await withTx(async (tx) => {
      await tx.query("update messages set status = 'queued', not_before = $2, last_error = $3, hold_code = null, updated_at = $4 where id = $1 and status = 'sending'", [id, notBefore, code, now]);
      await this.attempt(tx, id, "rejected_temporary", code, now);
    }, this.pool);
  }
  async markGated(id: string, notBefore: Date, max: number, now: Date): Promise<"queued" | "failed"> {
    return withTx(async (tx) => {
      await this.attempt(tx, id, "rejected_temporary", "GATE_REJECT", now);
      const n = toSafeInt((await maybeOne<{ n: string }>(tx, "select count(*)::text as n from message_attempts where message_id = $1 and code = 'GATE_REJECT'", [id]))?.n ?? "0");
      const failed = n >= max;
      await tx.query(
        "update messages set status = $2, attempts = attempts - 1, not_before = $3, block_code = $4, last_error = $5, hold_code = null, updated_at = $6 where id = $1 and status = 'sending'",
        [id, failed ? "failed" : "queued", notBefore, failed ? "GATE_EXHAUSTED" : null, failed ? "GATE_EXHAUSTED" : "TRANSPORT_DOWN", now],
      );
      if (failed) await appendOutbox(tx, this.storeId, "contact", id);
      return failed ? "failed" : "queued";
    }, this.pool);
  }
  async markFailed(id: string, code: string, now: Date): Promise<void> {
    await withTx(async (tx) => {
      await tx.query("update messages set status = 'failed', block_code = $2, last_error = $2, updated_at = $3 where id = $1 and status = 'sending'", [id, code, now]);
      await this.attempt(tx, id, "rejected_permanent", code, now);
      await appendOutbox(tx, this.storeId, "contact", id);
    }, this.pool);
  }

  private async insertEvent(q: Queryable, e: { eventKey: string; kind: MessageEventRow["kind"]; providerRef: string | null; messageId: string | null; occurredAt: Date; matched: boolean }, now: Date): Promise<string | null> {
    const r = await maybeOne<{ id: string }>(
      q,
      `insert into message_events (store_id, message_id, event_key, kind, provider_ref, occurred_at, matched, recorded_at) values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (store_id, event_key) do nothing returning id`,
      [this.storeId, e.messageId, e.eventKey, e.kind, e.providerRef, e.occurredAt, e.matched, now],
    );
    return r?.id ?? null;
  }

  async applyLookup(id: string, r: LookupResult, o: { retryAt: Date | null; exhausted: boolean }, now: Date): Promise<MessageStatus> {
    return withTx(async (tx) => {
      const row = await maybeOne<MsgRow>(tx, "select * from messages where id = $1 and store_id = $2 for update", [id, this.storeId]);
      if (!row || row.status !== "unknown") return row?.status ?? "unknown";
      if (r.kind === "found") {
        const res = applyEvidence("unknown", r.state);
        let evId = await this.insertEvent(tx, { eventKey: r.evidenceKey, kind: r.state, providerRef: r.providerRef, messageId: id, occurredAt: now, matched: true }, now);
        if (!evId) evId = (await maybeOne<{ id: string }>(tx, "select id from message_events where store_id = $1 and event_key = $2", [this.storeId, r.evidenceKey]))!.id;
        await tx.query(
          "update messages set status = $2, provider_ref = coalesce(provider_ref, $3), accepted_at = coalesce(accepted_at, $4), checked_at = $4, evidence_event_id = $5, last_error = null, updated_at = $4 where id = $1",
          [id, res.next, r.providerRef, now, evId],
        );
        await appendOutbox(tx, this.storeId, "contact", id);
        return res.next;
      }
      if (r.kind === "not_found" && o.retryAt) {
        await tx.query("update messages set status = 'queued', not_before = $2, checked_at = $3, last_error = 'LOOKUP_NOT_FOUND', updated_at = $3 where id = $1", [id, o.retryAt, now]);
        return "queued";
      }
      if (r.kind === "not_found" && o.exhausted) {
        await tx.query("update messages set status = 'failed', block_code = 'RETRIES_EXHAUSTED', checked_at = $2, updated_at = $2 where id = $1", [id, now]);
        return "failed";
      }
      await tx.query("update messages set checked_at = $2, updated_at = $2 where id = $1", [id, now]);
      return "unknown";
    }, this.pool);
  }

  async recordProviderEvent(e: ProviderEvent, now: Date): Promise<EventResult> {
    return withTx(async (tx) => {
      const existing = await maybeOne<{ id: string; message_id: string | null; matched: boolean }>(tx, "select id, message_id, matched from message_events where store_id = $1 and event_key = $2", [this.storeId, e.eventKey]);
      if (existing) {
        const st = existing.message_id ? (await maybeOne<{ status: MessageStatus }>(tx, "select status from messages where id = $1", [existing.message_id]))?.status ?? null : null;
        return { recorded: false, matched: existing.matched, status: st, messageId: existing.message_id };
      }
      const row = await maybeOne<MsgRow>(
        tx,
        "select * from messages where store_id = $1 and ((provider_ref is not null and provider_ref = $2) or dedup_key = $3) for update",
        [this.storeId, e.providerRef ?? null, e.idempotencyKey ?? null],
      );
      const evId = await this.insertEvent(tx, { eventKey: e.eventKey, kind: e.kind, providerRef: e.providerRef ?? null, messageId: row?.id ?? null, occurredAt: e.occurredAt, matched: !!row }, now);
      if (!evId) return { recorded: false, matched: !!row, status: row?.status ?? null, messageId: row?.id ?? null };
      if (!row) return { recorded: true, matched: false, status: null, messageId: null };
      const res = applyEvidence(row.status, e.kind);
      if (res.changed) {
        await tx.query(
          `update messages set status = $2, provider_ref = coalesce(provider_ref, $3), accepted_at = coalesce(accepted_at, $4),
                  evidence_event_id = case when $2 = 'failed' then evidence_event_id else $5::uuid end, last_error = case when $2 = 'failed' then 'PROVIDER_FAILED' else last_error end, updated_at = $4
            where id = $1`,
          [row.id, res.next, e.providerRef ?? null, now, evId],
        );
        await appendOutbox(tx, this.storeId, "contact", row.id);
      }
      return { recorded: true, matched: true, status: res.next, messageId: row.id };
    }, this.pool);
  }

  async cancelQueued(f: { broadcastId?: string; contactId?: string; destKey?: string; sourceRef?: string; source?: OutMessage["source"] }, code: string, now: Date): Promise<number> {
    const args: unknown[] = [this.storeId, code === "OPT_OUT" ? "blocked" : "cancelled", code, now];
    const where = ["store_id = $1", "status = 'queued'"];
    for (const [k, col] of [["broadcastId", "broadcast_id"], ["contactId", "contact_id"], ["destKey", "dest_key"], ["sourceRef", "source_ref"], ["source", "source"]] as const) {
      const v = f[k];
      if (v) { args.push(v); where.push(`${col} = $${args.length}`); }
    }
    const r = await this.pool.query(`update messages set status = $2, block_code = $3, hold_code = null, updated_at = $4 where ${where.join(" and ")}`, args);
    return r.rowCount ?? 0;
  }

  async stopDestination(e164: string, source: string, evidence: string, now: Date, actor: string | null): Promise<StopResult> {
    const key = phoneDestKey(e164);
    return withTx(async (tx) => {
      const evId = await this.insertEvent(tx, { eventKey: evidence, kind: "stop_keyword", providerRef: null, messageId: null, occurredAt: now, matched: true }, now);
      if (!evId) return { duplicate: true, blocked: true, messagesCancelled: 0, contactsRevoked: 0, tokensCancelled: 0 };
      await tx.query("insert into message_blocks (store_id, dest_key, source, evidence, blocked_at) values ($1, $2, $3, $4, $5) on conflict (store_id, dest_key) do nothing", [this.storeId, key, source, evidence, now]);
      const ids = await rows<{ contact_id: string; identity_id: string; value_enc: string }>(
        tx,
        "select i.contact_id, i.id as identity_id, i.value_enc from identities i join contacts c on c.id = i.contact_id where c.store_id = $1 and i.kind = 'phone'",
        [this.storeId],
      );
      const contacts = new Set<string>();
      for (const i of ids) if (normalizePhoneId(decryptValue(i.value_enc)) === e164) contacts.add(i.contact_id);
      let tokens = 0;
      for (const cid of contacts) {
        await tx.query("select id from contacts where id = $1 and store_id = $2 for update", [cid, this.storeId]);
        for (const i of await rows<{ id: string }>(tx, "select id from identities where contact_id = $1", [cid])) {
          const last = await maybeOne<{ status: string }>(tx, "select status from consent_log where identity_id = $1 and purpose = 'marketing' order by recorded_at desc, (status = 'revoked') desc, id limit 1", [i.id]);
          if (last?.status === "revoked") continue;
          await tx.query("insert into consent_log (identity_id, purpose, status, source, proof_ref, policy_version, recorded_at) values ($1, 'marketing', 'revoked', $2, $3, 'woowa-1', $4)", [i.id, source, `stop:${evidence}`, now]);
        }
        tokens += await cancelContactTokens(tx, this.storeId, cid, "OPT_OUT", now);
        await appendOutbox(tx, this.storeId, "contact", cid);
      }
      const cancelled = (await tx.query("update messages set status = 'blocked', block_code = 'OPT_OUT', hold_code = null, updated_at = $3 where store_id = $1 and dest_key = $2 and status = 'queued'", [this.storeId, key, now])).rowCount ?? 0;
      await audit(tx, { action: "woowa.stop", entity: "destination", entityId: key.slice(0, 12), storeUuid: this.storeId, actorId: actor ?? this.actorFallback, after: { source, contacts: contacts.size, messages_cancelled: cancelled, tokens_cancelled: tokens } });
      return { duplicate: false, blocked: true, messagesCancelled: cancelled, contactsRevoked: contacts.size, tokensCancelled: tokens };
    }, this.pool);
  }

  async unresolvedCount(): Promise<number> {
    return toSafeInt((await maybeOne<{ n: string }>(this.pool, "select count(*)::text as n from messages where store_id = $1 and status in ('sending', 'unknown') and resolution is distinct from 'left_unknown'", [this.storeId]))?.n ?? "0");
  }

  private async getSenderOn(q: Queryable): Promise<SenderState> {
    const r = await maybeOne<{ halted: boolean; halted_at: Date | null; halted_by: string | null; reason: string | null }>(q, "select halted, halted_at, halted_by, reason from woowa_sender where store_id = $1", [this.storeId]);
    return { halted: r?.halted ?? false, haltedAt: r?.halted_at ?? null, haltedBy: r?.halted_by ?? null, reason: r?.reason ?? null };
  }
  getSender(): Promise<SenderState> {
    return this.getSenderOn(this.pool);
  }
  async setSender(s: SenderState): Promise<void> {
    await this.pool.query(
      `insert into woowa_sender (store_id, halted, halted_at, halted_by, reason, updated_at) values ($1, $2, $3, $4, $5, now())
       on conflict (store_id) do update set halted = excluded.halted, halted_at = excluded.halted_at, halted_by = excluded.halted_by, reason = excluded.reason, updated_at = now()`,
      [this.storeId, s.halted, s.haltedAt, isUuid(s.haltedBy ?? "") ? s.haltedBy : null, s.reason],
    );
  }
  async audit(action: string, entityId: string | null, actor: string | null, detail: Record<string, unknown>): Promise<void> {
    await audit(this.pool, { action, entity: action.startsWith("woowa") ? "sender" : "broadcast", entityId, storeUuid: this.storeId, actorId: actor && isUuid(actor) ? actor : null, after: detail });
  }
}
