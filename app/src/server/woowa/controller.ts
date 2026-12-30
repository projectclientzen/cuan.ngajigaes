// Pengendali kirim: SATU jalur untuk setiap pesan keluar (broadcast, alur P5, pascapembelian). Per tujuan (nomor) pemeriksaan
// dan klaim berjalan serial di bawah kunci tujuan, jadi dua sumber tidak dapat mengirim ke nomor yang sama bersamaan dan
// batas frekuensi dihitung konsisten. Urutan: (A) di bawah kunci tujuan: periksa semuanya lalu tandai "sending";
// (B) permintaan ke transport tanpa menahan kunci; (C) catat hasil. Timeout = unknown dan TIDAK dicoba ulang sampai status diperiksa.
import { decideSend, DEFAULT_LIMITS, retryDelayMinutes, type MessageMeta, type SendLimits } from "@/domain/woowa/dispatch";
import { applyEvidence } from "@/domain/woowa/status";
import type { MessageStatus } from "@/domain/woowa/types";
import type { ClaimedSend, OutMessage, WoowaStore } from "./model";
import { WoowaLockedError, type LookupResult, type SendResult, type WoowaTransport } from "./transport";

export interface DispatchDeps {
  store: WoowaStore;
  transport: WoowaTransport;
  /** Env: produksi hanya bila WOOWA_SEND_ENABLED di live. Selalu false di demo/test. */
  sendEnabled: boolean;
  limits?: SendLimits;
}

export type DispatchResult =
  | { id: string; result: "skipped" }
  | { id: string; result: "held" | "blocked"; code: string }
  | { id: string; result: "sent"; status: MessageStatus }
  | { id: string; result: "unknown" | "failed" | "retry"; code: string };

const metaOf = (m: OutMessage): MessageMeta => ({ source: m.source, purpose: m.purpose, mode: m.mode, attempts: m.attempts, holds: m.holds, expiresAt: m.expiresAt, defer: m.context.defer === true });
const RECHECK_CODES = new Set(["UNKNOWN_STATUS", "PAYMENT_UNVERIFIED"]);
const MIN = 60_000;
/** Penolakan pemutus pada satu pesan sebelum pesan itu digagalkan. */
const MAX_GATE_REJECTS = 5;

export async function dispatchMessage(deps: DispatchDeps, id: string): Promise<DispatchResult> {
  const { store, transport } = deps;
  const limits = deps.limits ?? DEFAULT_LIMITS;
  const now = store.now();
  const m0 = await store.getMessage(id);
  if (!m0 || m0.status !== "queued") return { id, result: "skipped" };

  type A = { kind: "skip" } | { kind: "held"; code: string } | { kind: "blocked"; code: string } | { kind: "send"; claim: ClaimedSend };
  const a = await store.withDestination<A>(m0.destKey, async (d) => {
    const m = await d.getMessage(id);
    if (!m || m.status !== "queued" || m.notBefore.getTime() > now.getTime()) return { kind: "skip" };
    const facts = { ...(await d.loadSendFacts(m, now)), transportReady: transport.ready(), realTransport: transport.real === true, sendEnabled: deps.sendEnabled };
    const dec = decideSend(metaOf(m), facts, limits);
    if (dec.action === "cancel") {
      await d.markBlocked(m.id, dec.code, now);
      return { kind: "blocked", code: dec.code };
    }
    if (dec.action === "hold") {
      await d.markHeld(m.id, dec.code, dec.until ?? new Date(now.getTime() + limits.recheckMinutes * MIN), now, RECHECK_CODES.has(dec.code));
      return { kind: "held", code: dec.code };
    }
    const claim = await d.claimSending(m.id, now);
    return claim ? { kind: "send", claim } : { kind: "skip" };
  });

  if (a.kind === "skip") return { id, result: "skipped" };
  if (a.kind !== "send") {
    await syncBroadcast(store, m0.broadcastId);
    return { id, result: a.kind, code: a.code };
  }

  // (B) Permintaan keluar. Lewat batas ini hasilnya bisa ambigu.
  const claimedAt = Date.now();
  const stillAllowed = async (): Promise<boolean> => {
    const m = await store.getMessage(id);
    if (!m) return false;
    // Jam penyimpanan dibekukan per putaran, jadi waktu yang sudah lewat ditambahkan agar jam kirim tetap tepat.
    const facts = await store.withDestination(m.destKey, (d) => d.loadSendFacts(m, new Date(now.getTime() + (Date.now() - claimedAt))));
    return decideSend(metaOf(m), { ...facts, transportReady: true, realTransport: transport.real === true, sendEnabled: deps.sendEnabled }, limits).action === "send";
  };
  let res: SendResult | { kind: "locked"; halt?: string };
  try {
    res = await transport.send({ idempotencyKey: a.claim.idempotencyKey, to: a.claim.to, text: a.claim.text, template: a.claim.template, stillAllowed });
  } catch (e) {
    res = e instanceof WoowaLockedError ? { kind: "locked", halt: e.halt } : { kind: "timeout" };
  }

  // (C) Catat hasil.
  const at = store.now();
  let out: DispatchResult;
  if (res.kind === "accepted") {
    await store.markAccepted(id, res.providerRef, at);
    out = { id, result: "sent", status: "accepted" };
  } else if (res.kind === "locked") {
    const end = await store.markGated(id, new Date(at.getTime() + limits.recheckMinutes * MIN), MAX_GATE_REJECTS, at);
    out = end === "failed" ? { id, result: "failed", code: "GATE_EXHAUSTED" } : { id, result: "retry", code: "TRANSPORT_DOWN" };
    if (res.halt) await autoStop(store, res.halt, at);
  } else if (res.kind === "rejected") {
    const delay = res.retryable ? retryDelayMinutes(a.claim.attempt, limits) : null;
    if (res.retryable && delay !== null) {
      await store.markRetry(id, new Date(at.getTime() + delay * MIN), res.code, at);
      out = { id, result: "retry", code: res.code };
    } else {
      const code = res.retryable ? "RETRIES_EXHAUSTED" : "PERMANENT_REJECT";
      await store.markFailed(id, code, at);
      out = { id, result: "failed", code };
    }
  } else {
    await store.markUnknown(id, "TIMEOUT_UNKNOWN", at, res.providerRef ?? null);
    out = { id, result: "unknown", code: "TIMEOUT_UNKNOWN" };
  }
  await syncBroadcast(store, m0.broadcastId);
  return out;
}

/** Henti darurat oleh sistem. Pemulihannya sama dengan yang manual: hanya pemilik, lewat `recover`. */
export async function autoStop(store: WoowaStore, reason: string, now: Date): Promise<void> {
  if ((await store.getSender()).halted) return;
  await store.setSender({ halted: true, haltedAt: now, haltedBy: null, reason });
  await store.audit("woowa.auto_stop", null, null, { reason }, now);
}

export interface DueSummary {
  considered: number;
  sent: number;
  held: number;
  blocked: number;
  unknown: number;
  failed: number;
  retry: number;
}

/** Proses pesan queued yang jatuh tempo, terurut prioritas (pengingat bayar mendahului pemulihan checkout, dst.). */
export async function dispatchDue(deps: DispatchDeps, opts: { limit?: number } = {}): Promise<DueSummary> {
  const sum: DueSummary = { considered: 0, sent: 0, held: 0, blocked: 0, unknown: 0, failed: 0, retry: 0 };
  const due = await deps.store.dueMessages(deps.store.now(), opts.limit ?? 100);
  for (const m of due) {
    const r = await dispatchMessage(deps, m.id);
    if (r.result === "skipped") continue;
    sum.considered++;
    if (r.result === "sent") sum.sent++;
    else sum[r.result]++;
  }
  return sum;
}

/**
 * Periksa status satu pesan yang hasilnya belum diketahui. Kirim ulang hanya bila penyedia dapat dicari secara otoritatif
 * dan pesan tidak ditemukan; selain itu tetap unknown. Tidak pernah mengirim di sini.
 */
export async function checkMessageStatus(deps: DispatchDeps, id: string): Promise<MessageStatus | null> {
  const { store, transport } = deps;
  const limits = deps.limits ?? DEFAULT_LIMITS;
  const m = await store.getMessage(id);
  if (!m || m.status !== "unknown") return m?.status ?? null;
  let r: LookupResult;
  try {
    r = await transport.lookup(m.dedupKey);
  } catch {
    r = { kind: "error" };
  }
  const now = store.now();
  const delay = retryDelayMinutes(m.attempts, limits);
  // Pesan yang sudah dibiarkan "tidak pasti" oleh pemilik tidak pernah diantrekan ulang atau digagalkan otomatis.
  const left = m.resolution === "left_unknown";
  const status = await store.applyLookup(id, r, { retryAt: !left && transport.authoritativeLookup && delay !== null ? new Date(now.getTime() + delay * MIN) : null, exhausted: !left && delay === null }, now);
  await syncBroadcast(store, m.broadcastId);
  return status;
}

/**
 * Periksa pesan unknown. Worker memakai masa tunggu singkat (`minAgeMinutes`) supaya status penyedia sempat tersedia dan
 * keadaan "belum diketahui" tetap terlihat; tombol Periksa status memeriksa seketika.
 */
export async function reconcileUnknown(deps: DispatchDeps, opts: { minAgeMinutes?: number } = {}): Promise<{ checked: number; resolved: number }> {
  const { items: all } = await deps.store.listMessages({ status: ["unknown"], limit: 200 });
  const cutoff = deps.store.now().getTime() - (opts.minAgeMinutes ?? 0) * MIN;
  const items = all.filter((m) => !m.resolution && (m.claimedAt ?? m.updatedAt).getTime() <= cutoff);
  let resolved = 0;
  for (const m of items) {
    const s = await checkMessageStatus(deps, m.id);
    if (s && s !== "unknown") resolved++;
  }
  return { checked: items.length, resolved };
}

/** Perbarui status broadcast dari keadaan pesannya: scheduled → running → completed. */
export async function syncBroadcast(store: WoowaStore, broadcastId: string | null): Promise<void> {
  if (!broadcastId) return;
  const b = await store.getBroadcast(broadcastId);
  if (!b || (b.status !== "scheduled" && b.status !== "running")) return;
  const c = await store.countByStatus({ broadcastId });
  const waiting = (c.queued ?? 0) + (c.sending ?? 0) + (c.unknown ?? 0);
  const total = Object.values(c).reduce((x, y) => x + y, 0);
  if (total === 0) return;
  const started = total - (c.queued ?? 0) > 0;
  const next = waiting === 0 ? "completed" : started ? "running" : "scheduled";
  if (next !== b.status) await store.updateBroadcast(b.id, b.revision, { status: next }, store.now());
}

export { applyEvidence };
