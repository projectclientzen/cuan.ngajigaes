// Penyimpanan pengiriman dalam memori (APP_MODE=demo dan tes domain). Perilakunya sama dengan penyimpanan PostgreSQL;
// data kontak, order dan kepemilikan datang dari "dunia" yang disuntikkan (CRM demo atau fixture tes).
import { randomUUID } from "node:crypto";
import type { Audience, AudienceRow, Candidate } from "@/domain/woowa/audience";
import { DEFAULT_SERVICE, kindOf, REMINDER_TEMPLATE, wibDayStart, type OrderFact, type SendFacts } from "@/domain/woowa/dispatch";
import { normalizePhoneId } from "@/domain/woowa/phone";
import { applyEvidence } from "@/domain/woowa/status";
import { findWoowaTemplate, linkBindingsOf, renderMessage, type Bindings, type TemplateStatus } from "@/domain/woowa/templates";
import { isMarketing, PURPOSE_PRIORITY, SENT_STATUSES, type MessageStatus } from "@/domain/woowa/types";
import { phoneDestKey } from "./identity";
import type {
  Broadcast, ClaimedSend, DestScope, EventResult, MessageEventRow, MessageFilter, NewBroadcast, NewMessage, OutMessage, ProviderEvent, SegmentSpec, SenderState, StopResult, StorePolicy, WoowaStore,
} from "./model";
import type { LookupResult } from "./transport";

/** Sumber fakta untuk penyimpanan memori: kontak, order, kepemilikan dan alur. */
export interface MemoryWorld {
  now(): Date;
  /** Kontak yang cocok dengan segmen (tanpa blokir dan frekuensi; itu dihitung penyimpanan). */
  segment(spec: SegmentSpec, now: Date): Omit<Candidate, "blocked" | "promoSent7d">[];
  phoneOf(contactId: string): string | null;
  nameOf(contactId: string): string;
  consentOf(contactId: string): "granted" | "revoked" | "none";
  paymentOf(orderId: string, now: Date): OrderFact;
  intentOf(intentId: string, now: Date): { status: "abandoned" | "other" | "unknown"; recoveryUrl: string | null; expiresAt: Date | null };
  orderOf(orderId: string): { externalId: string; amount: number; payUrl: string | null } | null;
  ownsProduct(contactId: string, productId: string, now: Date): boolean;
  productName(productId: string): string;
  /** Alur sumber dijeda (pesan alur). */
  pipelinePaused(sourceRef: string): boolean;
  /** Ada tugas "Balas pelanggan" terbuka: pesan Peta Produk dan after-sales ditahan. */
  awaitingReply(contactId: string): boolean;
  /** Cabut izin promosi semua identitas kontak dan batalkan token alur. Mengembalikan jumlah token dibatalkan. */
  revokeContact(contactId: string, source: string, now: Date): number;
  contactsByPhone(e164: string): string[];
  summary(): { contacts: number; granted: number };
  products(): { id: string; name: string }[];
}

const MIN = 60_000;
const TERMINAL_DEST: readonly MessageStatus[] = ["blocked", "cancelled", "failed"];

export class MemoryWoowaStore implements WoowaStore {
  readonly storeId: string;
  readonly broadcasts = new Map<string, Broadcast>();
  readonly recipients = new Map<string, Audience>();
  readonly messages = new Map<string, OutMessage>();
  readonly events = new Map<string, MessageEventRow>();
  readonly attempts: { messageId: string; n: number; at: Date; outcome: string; code: string | null }[] = [];
  readonly blocks = new Set<string>();
  readonly jobs = new Set<string>();
  readonly auditLog: { action: string; entityId: string | null; actor: string | null; detail: Record<string, unknown>; at: Date }[] = [];
  /** Uji: ubah status template tanpa mengubah katalog. */
  readonly templateStatus = new Map<string, TemplateStatus>();
  private dedup = new Map<string, string>();
  private locks = new Map<string, Promise<void>>();
  private sender: SenderState = { halted: false, haltedAt: null, haltedBy: null, reason: null };
  private policy: StorePolicy = { service: DEFAULT_SERVICE, internalNumbers: [] };

  constructor(readonly world: MemoryWorld, storeId = "demo") {
    this.storeId = storeId;
  }

  now(): Date {
    return this.world.now();
  }

  // ---- broadcast
  async listBroadcasts(): Promise<Broadcast[]> {
    return [...this.broadcasts.values()].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }
  async getBroadcast(id: string): Promise<Broadcast | null> {
    return this.broadcasts.get(id) ?? null;
  }
  async insertBroadcast(n: NewBroadcast, now: Date): Promise<Broadcast> {
    const b: Broadcast = {
      id: randomUUID(), storeId: this.storeId, ...n, version: 1, revision: 1, status: "draft", pausedFrom: null, approvedBy: null, approvedVersion: null, approvedAt: null,
      scheduledAt: null, audienceFrozenAt: null, audienceCounts: null, createdAt: now, updatedAt: now,
    };
    this.broadcasts.set(b.id, b);
    return { ...b };
  }
  async updateBroadcast(id: string, expectedRevision: number, patch: Partial<Broadcast>, now: Date): Promise<Broadcast | null> {
    const b = this.broadcasts.get(id);
    if (!b || b.revision !== expectedRevision) return null;
    const next = { ...b, ...patch, id: b.id, revision: b.revision + 1, updatedAt: now };
    this.broadcasts.set(id, next);
    return { ...next };
  }

  // ---- audiens
  async loadCandidates(spec: SegmentSpec, now: Date): Promise<Candidate[]> {
    return this.world.segment(spec, now).map((c) => {
      const e164 = normalizePhoneId(c.rawPhone);
      const key = e164 ? phoneDestKey(e164) : null;
      return {
        ...c,
        blocked: key ? this.blocks.has(key) : false,
        promoSent7d: key ? this.countSent((m) => m.destKey === key && isMarketing(m.purpose), new Date(now.getTime() - 7 * 86_400_000)) : 0,
      };
    });
  }
  async replaceRecipients(broadcastId: string, audience: Audience): Promise<void> {
    this.recipients.set(broadcastId, audience);
  }
  async listRecipients(broadcastId: string, filter: { reason?: string; limit?: number } = {}): Promise<AudienceRow[]> {
    const rows = this.recipients.get(broadcastId)?.rows ?? [];
    const f = filter.reason ? rows.filter((r) => (filter.reason === "eligible" ? r.state === "eligible" : r.reason === filter.reason)) : rows;
    return f.slice(0, filter.limit ?? 1000);
  }

  // ---- pesan
  async insertMessages(list: NewMessage[], now: Date): Promise<number> {
    let n = 0;
    for (const m of list) {
      if (this.dedup.has(m.dedupKey)) continue;
      const row: OutMessage = {
        ...m, id: randomUUID(), status: "queued", holdCode: null, blockCode: null, holds: 0, attempts: 0, providerRef: null, claimedAt: null, acceptedAt: null, checkedAt: null,
        lastError: null, evidenceEventId: null, resolution: null, createdAt: now, updatedAt: now,
      };
      this.messages.set(row.id, row);
      this.dedup.set(row.dedupKey, row.id);
      n++;
    }
    return n;
  }
  async scheduleBroadcast(id: string, expectedRevision: number, patch: Partial<Broadcast>, jobKey: string, messages: NewMessage[], now: Date): Promise<{ ok: boolean; inserted: number; jobCreated: boolean }> {
    const updated = await this.updateBroadcast(id, expectedRevision, patch, now);
    if (!updated) return { ok: false, inserted: 0, jobCreated: false };
    const jobCreated = await this.createJob(jobKey);
    const inserted = await this.insertMessages(messages, now);
    return { ok: true, inserted, jobCreated };
  }
  async describeContacts(ids: string[]): Promise<Map<string, { name: string; e164: string | null }>> {
    return new Map(ids.map((id) => [id, { name: this.world.nameOf(id), e164: normalizePhoneId(this.world.phoneOf(id)) }]));
  }
  async listProducts(): Promise<{ id: string; name: string }[]> {
    return this.world.products();
  }
  async contactSummary(): Promise<{ contacts: number; granted: number }> {
    return this.world.summary();
  }
  async createJob(key: string): Promise<boolean> {
    if (this.jobs.has(key)) return false;
    this.jobs.add(key);
    return true;
  }
  async jobCount(prefix: string): Promise<number> {
    return [...this.jobs].filter((k) => k.startsWith(prefix)).length;
  }
  async getMessage(id: string): Promise<OutMessage | null> {
    const m = this.messages.get(id);
    return m ? { ...m, context: { ...m.context } } : null;
  }
  async listMessages(f: MessageFilter): Promise<{ items: OutMessage[]; total: number }> {
    const all = [...this.messages.values()]
      .filter((m) => (!f.broadcastId || m.broadcastId === f.broadcastId) && (!f.status || f.status.includes(m.status)) && (!f.source || m.source === f.source) && (!f.contactId || m.contactId === f.contactId))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1));
    return { items: all.slice(f.offset ?? 0, (f.offset ?? 0) + (f.limit ?? 100)).map((m) => ({ ...m })), total: all.length };
  }
  async countByStatus(f: { broadcastId?: string }): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const m of this.messages.values()) {
      if (f.broadcastId && m.broadcastId !== f.broadcastId) continue;
      out[m.status] = (out[m.status] ?? 0) + 1;
      if (m.status === "queued" && m.holdCode) out.held = (out.held ?? 0) + 1;
    }
    return out;
  }
  async dueMessages(now: Date, limit: number): Promise<OutMessage[]> {
    return [...this.messages.values()]
      .filter((m) => m.status === "queued" && m.notBefore.getTime() <= now.getTime())
      .sort((a, b) => PURPOSE_PRIORITY[a.purpose] - PURPOSE_PRIORITY[b.purpose] || a.notBefore.getTime() - b.notBefore.getTime() || a.createdAt.getTime() - b.createdAt.getTime())
      .slice(0, limit)
      .map((m) => ({ ...m }));
  }

  private countSent(pred: (m: OutMessage) => boolean, since: Date, exceptId?: string): number {
    let n = 0;
    for (const m of this.messages.values()) {
      if (m.id === exceptId || !SENT_STATUSES.includes(m.status) || !m.claimedAt || m.claimedAt.getTime() < since.getTime()) continue;
      if (pred(m)) n++;
    }
    return n;
  }

  async withDestination<T>(destKey: string, fn: (d: DestScope) => Promise<T>): Promise<T> {
    const prev = this.locks.get(destKey) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((r) => (release = r));
    const chain = prev.then(() => mine);
    this.locks.set(destKey, chain);
    await prev;
    try {
      return await fn(this.scope());
    } finally {
      release();
      if (this.locks.get(destKey) === chain) this.locks.delete(destKey);
    }
  }

  private bindings(m: OutMessage, now: Date): { bindings: Bindings; expired: boolean } {
    const b: Bindings = { "contact.first_name": this.world.nameOf(m.contactId) };
    let expired = false;
    const ctx = m.context;
    if (ctx.orderId) {
      const o = this.world.orderOf(ctx.orderId);
      if (o) {
        b["order.external_id"] = o.externalId;
        b["order.amount"] = String(o.amount);
        b["order.pay_url"] = o.payUrl;
      }
    }
    if (ctx.intentId) {
      const i = this.world.intentOf(ctx.intentId, now);
      b["intent.recovery_url"] = i.recoveryUrl;
      if (i.expiresAt && i.expiresAt.getTime() < now.getTime()) expired = true;
    }
    if (ctx.offerProductId) b["offer.product_name"] = this.world.productName(ctx.offerProductId);
    const br = m.broadcastId ? this.broadcasts.get(m.broadcastId) : null;
    if (br) {
      b["offer.url"] = br.linkUrl;
      if (br.linkExpiresAt && br.linkExpiresAt.getTime() < now.getTime()) expired = true;
      if (br.segment.target_product_id) b["offer.product_name"] = this.world.productName(br.segment.target_product_id);
    } else if (ctx.offerProductId) b["offer.url"] = `https://toko.contoh.test/produk/${ctx.offerProductId.slice(0, 8)}`;
    return { bindings: b, expired };
  }

  private scope(): DestScope {
    return {
      getMessage: (id) => this.getMessage(id),
      loadSendFacts: async (m, now) => this.facts(m, now),
      markBlocked: async (id, code, now) => this.patch(id, { status: "blocked", blockCode: code, holdCode: null }, now),
      markHeld: async (id, code, until, now, countHold) => {
        const m = this.messages.get(id)!;
        this.patch(id, { holdCode: code, notBefore: until, holds: m.holds + (countHold ? 1 : 0) }, now);
      },
      claimSending: async (id, now) => this.claim(id, now),
    };
  }

  private patch(id: string, p: Partial<OutMessage>, now: Date): void {
    const m = this.messages.get(id);
    if (m) this.messages.set(id, { ...m, ...p, updatedAt: now });
  }

  private facts(m: OutMessage, now: Date): SendFacts {
    const w = this.world;
    const tpl = findWoowaTemplate(m.templateKey, m.templateVersion);
    const status = this.templateStatus.get(`${m.templateKey}@${m.templateVersion}`) ?? tpl?.status;
    const b = m.broadcastId ? this.broadcasts.get(m.broadcastId) : null;
    const e164 = w.phoneOf(m.contactId) ? normalizePhoneId(w.phoneOf(m.contactId)) : null;
    const { bindings, expired } = this.bindings(m, now);
    const needsLink = tpl ? linkBindingsOf(tpl).length > 0 : false;
    const link = !needsLink || !tpl ? "na" : renderMessage(tpl, bindings).missingLink ? "missing" : expired ? "expired" : "ok";
    const p = m.purpose;
    let payment: OrderFact = "na";
    if ((p === "payment_reminder" || p === "post_purchase") && m.context.orderId) payment = w.paymentOf(m.context.orderId, now);
    let intent: SendFacts["intent"] = "na";
    if (p === "checkout_recovery") intent = m.context.intentId ? w.intentOf(m.context.intentId, now).status : "unknown";
    let owns: SendFacts["owns"] = "na";
    if (isMarketing(p)) {
      const target = m.context.offerProductId ?? b?.segment.target_product_id ?? null;
      if (target) owns = w.ownsProduct(m.contactId, target, now);
    }
    const dayStart = wibDayStart(now);
    return {
      now,
      sendEnabled: false,
      senderHalted: this.sender.halted,
      transportReady: true,
      paused: b ? b.status === "paused" : (m.source === "flow" && w.pipelinePaused(m.sourceRef)) || (m.context.pausable === true && w.awaitingReply(m.contactId)),
      cancelled: b ? b.status === "cancelled" : false,
      destinationBlocked: this.blocks.has(m.destKey),
      consent: w.consentOf(m.contactId),
      payment,
      intent,
      owns,
      link,
      versionOk: b ? b.approvedVersion === b.version && b.status !== "draft" : true,
      templateApproved: status === "approved",
      internalAllowed: m.mode === "internal_test" ? !!e164 && !!b?.internalNumbers.includes(e164) : "na",
      service: this.policy.service,
      eventReminders: m.source === "flow" && m.templateKey === REMINDER_TEMPLATE
        ? this.countSent((x) => x.sourceRef === m.sourceRef && x.templateKey === REMINDER_TEMPLATE, new Date(0), m.id)
        : 0,
      sentAuto24h: this.countSent((x) => x.destKey === m.destKey && x.source !== "broadcast" && !(this.policy.service.skipDailyLimit && kindOf(x.source, x.purpose) === "layanan"), new Date(now.getTime() - 86_400_000), m.id),
      sentPromo7d: this.countSent((x) => x.destKey === m.destKey && isMarketing(x.purpose), new Date(now.getTime() - 7 * 86_400_000), m.id),
      sentToday: this.countSent(() => true, dayStart, m.id),
    };
  }

  private claim(id: string, now: Date): ClaimedSend | null {
    const m = this.messages.get(id);
    if (!m || m.status !== "queued") return null;
    const e164 = normalizePhoneId(this.world.phoneOf(m.contactId));
    const tpl = findWoowaTemplate(m.templateKey, m.templateVersion);
    if (!e164 || !tpl) {
      this.patch(id, { status: "blocked", blockCode: "NO_DESTINATION" }, now);
      return null;
    }
    const text = renderMessage(tpl, this.bindings(m, now).bindings).text;
    const attempt = m.attempts + 1;
    this.patch(id, { status: "sending", attempts: attempt, claimedAt: now, holdCode: null }, now);
    this.attempts.push({ messageId: id, n: attempt, at: now, outcome: "requested", code: null });
    return { attempt, to: e164, text, template: { key: m.templateKey, version: m.templateVersion }, idempotencyKey: m.dedupKey };
  }

  async markAccepted(id: string, providerRef: string, now: Date): Promise<void> {
    // Hasil terlambat tidak menimpa putusan pemilik atas pesan `sending` yang basi.
    if (this.messages.get(id)?.resolution) return;
    this.patch(id, { status: "accepted", providerRef, acceptedAt: now, lastError: null }, now);
    this.attempts.push({ messageId: id, n: this.messages.get(id)!.attempts, at: now, outcome: "accepted", code: null });
  }
  async markUnknown(id: string, code: string, now: Date, providerRef: string | null = null): Promise<void> {
    if (this.messages.get(id)?.resolution) return;
    this.patch(id, { status: "unknown", lastError: code, checkedAt: null, ...(providerRef ? { providerRef } : {}) }, now);
    this.attempts.push({ messageId: id, n: this.messages.get(id)!.attempts, at: now, outcome: "timeout", code });
  }
  async markRetry(id: string, notBefore: Date, code: string, now: Date): Promise<void> {
    this.patch(id, { status: "queued", notBefore, lastError: code, holdCode: null }, now);
    this.attempts.push({ messageId: id, n: this.messages.get(id)!.attempts, at: now, outcome: "rejected_temporary", code });
  }
  async markGated(id: string, notBefore: Date, max: number, now: Date): Promise<"queued" | "failed"> {
    const m = this.messages.get(id)!;
    this.attempts.push({ messageId: id, n: m.attempts, at: now, outcome: "rejected_temporary", code: "GATE_REJECT" });
    const failed = this.attempts.filter((a) => a.messageId === id && a.code === "GATE_REJECT").length >= max;
    this.patch(id, { status: failed ? "failed" : "queued", attempts: m.attempts - 1, notBefore, blockCode: failed ? "GATE_EXHAUSTED" : null, lastError: failed ? "GATE_EXHAUSTED" : "TRANSPORT_DOWN", holdCode: null }, now);
    return failed ? "failed" : "queued";
  }
  async markFailed(id: string, code: string, now: Date): Promise<void> {
    this.patch(id, { status: "failed", blockCode: code, lastError: code }, now);
    this.attempts.push({ messageId: id, n: this.messages.get(id)!.attempts, at: now, outcome: "rejected_permanent", code });
  }

  async applyLookup(id: string, r: LookupResult, o: { retryAt: Date | null; exhausted: boolean }, now: Date): Promise<MessageStatus> {
    const m = this.messages.get(id);
    if (!m || m.status !== "unknown") return m?.status ?? "unknown";
    if (r.kind === "found") {
      const ev = this.addEvent({ eventKey: r.evidenceKey, kind: r.state, providerRef: r.providerRef, messageId: id, occurredAt: now, matched: true }, now);
      const res = applyEvidence(m.status, r.state);
      this.patch(id, { status: res.next, providerRef: m.providerRef ?? r.providerRef, acceptedAt: m.acceptedAt ?? now, checkedAt: now, evidenceEventId: ev.id, lastError: null }, now);
      return res.next;
    }
    if (r.kind === "not_found" && o.retryAt) {
      this.patch(id, { status: "queued", notBefore: o.retryAt, checkedAt: now, lastError: "LOOKUP_NOT_FOUND" }, now);
      return "queued";
    }
    if (r.kind === "not_found" && o.exhausted) {
      this.patch(id, { status: "failed", blockCode: "RETRIES_EXHAUSTED", checkedAt: now }, now);
      return "failed";
    }
    this.patch(id, { checkedAt: now }, now);
    return "unknown";
  }

  private addEvent(e: Omit<MessageEventRow, "id" | "recordedAt">, now: Date): MessageEventRow {
    const row: MessageEventRow = { ...e, id: randomUUID(), recordedAt: now };
    this.events.set(e.eventKey, row);
    return row;
  }

  async recordProviderEvent(e: ProviderEvent, now: Date): Promise<EventResult> {
    if (this.events.has(e.eventKey)) {
      const old = this.events.get(e.eventKey)!;
      return { recorded: false, matched: old.matched, status: old.messageId ? (this.messages.get(old.messageId)?.status ?? null) : null, messageId: old.messageId };
    }
    const m = [...this.messages.values()].find((x) => (e.providerRef && x.providerRef === e.providerRef) || (e.idempotencyKey && x.dedupKey === e.idempotencyKey));
    const ev = this.addEvent({ eventKey: e.eventKey, kind: e.kind, providerRef: e.providerRef ?? null, messageId: m?.id ?? null, occurredAt: e.occurredAt, matched: !!m }, now);
    if (!m) return { recorded: true, matched: false, status: null, messageId: null };
    const res = applyEvidence(m.status, e.kind);
    if (res.changed) {
      this.patch(m.id, {
        status: res.next, providerRef: m.providerRef ?? e.providerRef ?? null, acceptedAt: m.acceptedAt ?? now, evidenceEventId: res.next === "failed" ? m.evidenceEventId : ev.id,
        lastError: res.next === "failed" ? "PROVIDER_FAILED" : m.lastError,
      }, now);
    }
    return { recorded: true, matched: true, status: res.next, messageId: m.id };
  }

  async cancelQueued(f: { broadcastId?: string; contactId?: string; destKey?: string; sourceRef?: string; source?: OutMessage["source"]; dealId?: string }, code: string, now: Date): Promise<number> {
    let n = 0;
    for (const m of this.messages.values()) {
      if (m.status !== "queued") continue;
      if (f.broadcastId && m.broadcastId !== f.broadcastId) continue;
      if (f.contactId && m.contactId !== f.contactId) continue;
      if (f.destKey && m.destKey !== f.destKey) continue;
      if (f.sourceRef && m.sourceRef !== f.sourceRef) continue;
      if (f.source && m.source !== f.source) continue;
      if (f.dealId && m.context.dealId !== f.dealId) continue;
      this.patch(m.id, { status: code === "OPT_OUT" ? "blocked" : "cancelled", blockCode: code, holdCode: null }, now);
      n++;
    }
    return n;
  }

  async stopDestination(e164: string, source: string, evidence: string, now: Date, actor: string | null): Promise<StopResult> {
    const key = phoneDestKey(e164);
    if (this.events.has(evidence)) return { duplicate: true, blocked: this.blocks.has(key), messagesCancelled: 0, contactsRevoked: 0, tokensCancelled: 0 };
    this.addEvent({ eventKey: evidence, kind: "stop_keyword", providerRef: null, messageId: null, occurredAt: now, matched: true }, now);
    this.blocks.add(key);
    let tokens = 0;
    const contacts = this.world.contactsByPhone(e164);
    for (const c of contacts) tokens += this.world.revokeContact(c, source, now);
    const cancelled = await this.cancelQueued({ destKey: key }, "OPT_OUT", now);
    await this.audit("woowa.stop", null, actor, { source, contacts: contacts.length, messages_cancelled: cancelled, tokens_cancelled: tokens }, now);
    return { duplicate: false, blocked: true, messagesCancelled: cancelled, contactsRevoked: contacts.length, tokensCancelled: tokens };
  }

  async unresolvedCount(): Promise<number> {
    let n = 0;
    for (const m of this.messages.values()) if ((m.status === "sending" || m.status === "unknown") && m.resolution !== "left_unknown") n++;
    return n;
  }
  private uncertain(m: OutMessage, staleBefore: Date): boolean {
    return m.status === "unknown" || (m.status === "sending" && !!m.claimedAt && m.claimedAt.getTime() <= staleBefore.getTime());
  }
  async resolveUncertain(id: string, outcome: "sent" | "not_sent", r: { note: string; by: string }, staleBefore: Date, now: Date): Promise<boolean> {
    const m = this.messages.get(id);
    if (!m || !this.uncertain(m, staleBefore)) return false;
    this.patch(id, {
      ...(outcome === "sent" ? { status: "accepted", resolution: "owner_sent", acceptedAt: now, lastError: null } : { status: "failed", resolution: "owner_not_sent", blockCode: "OWNER_NOT_SENT", lastError: "OWNER_NOT_SENT" }),
    }, now);
    return true;
  }
  // Penyimpanan memori (demo) tidak punya saklar kirim nyata, jadi hanya broadcast nyata yang bisa basi (R-35).
  private staleQueue(createdBefore: Date, now: Date): OutMessage[] {
    return [...this.messages.values()].filter((m) => m.source === "broadcast" && m.status === "queued" && m.mode === "production" && m.createdAt < createdBefore && (m.notBefore <= now || m.holdCode !== null || m.attempts > 0));
  }
  async countStaleQueue(createdBefore: Date, now: Date): Promise<number> {
    return this.staleQueue(createdBefore, now).length;
  }
  async dropStaleQueue(createdBefore: Date, now: Date): Promise<number> {
    const stale = this.staleQueue(createdBefore, now);
    for (const m of stale) this.patch(m.id, { status: "cancelled", blockCode: "STALE_AFTER_HALT", holdCode: null }, now);
    return stale.length;
  }
  async leaveUnknown(_by: string, staleBefore: Date, now: Date): Promise<number> {
    let n = 0;
    for (const m of [...this.messages.values()]) {
      if (m.resolution === "left_unknown" || !this.uncertain(m, staleBefore)) continue;
      this.patch(m.id, { status: "unknown", resolution: "left_unknown" }, now);
      n++;
    }
    return n;
  }
  async matchesContact(e164s: string[]): Promise<boolean> {
    return e164s.some((n) => this.world.contactsByPhone(n).length > 0);
  }
  async getPolicy(): Promise<StorePolicy> {
    return structuredClone(this.policy);
  }
  async setPolicy(p: StorePolicy): Promise<void> {
    this.policy = structuredClone(p);
  }
  async getSender(): Promise<SenderState> {
    return { ...this.sender };
  }
  async setSender(s: SenderState): Promise<void> {
    this.sender = { ...s };
  }
  async audit(action: string, entityId: string | null, actor: string | null, detail: Record<string, unknown>, at: Date): Promise<void> {
    this.auditLog.push({ action, entityId, actor, detail, at });
  }

  /** Hanya untuk tes: jumlah pesan yang pernah keluar (permintaan ke transport). */
  sentCount(): number {
    return [...this.messages.values()].filter((m) => m.attempts > 0).length;
  }
}

export { TERMINAL_DEST, MIN };
