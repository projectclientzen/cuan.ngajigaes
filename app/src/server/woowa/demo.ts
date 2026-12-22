// Pengiriman untuk APP_MODE=demo: penyimpanan memori di atas CRM demo (jam, kontak, order dan kepemilikan yang sama).
// Transport selalu perekam; tidak ada pesan keluar. Nomor telepon sintetis dibuat deterministik dan dimasukkan sengaja
// beberapa kasus (nomor sama dalam dua format, nomor tidak valid, tanpa nomor) agar penyaringan audiens dapat dilihat.
import { normalizePhoneId } from "@/domain/woowa/phone";
import { drainFlowMessages, crmGeneration, markPetaOffered, messagingBridge, setDealClosedHook, setOptOutHook, type FlowMessageInfo } from "@/server/crm/demo";
import { SENT_STATUSES } from "@/domain/woowa/types";
import { dispatchDue, reconcileUnknown, type DispatchDeps } from "./controller";
import { phoneDestKey } from "./identity";
import type { NewMessage } from "./model";
import { MemoryWoowaStore, type MemoryWorld } from "./memory";
import { recordingTransport } from "./index";

const base = (i: number): string => `8${String(1_000_000_000 + i * 977).padStart(10, "0")}`;
const fmt = (n: string, v: number): string => {
  switch (v % 3) {
    case 0: return `0${n.slice(0, 3)}-${n.slice(3, 7)}-${n.slice(7)}`;
    case 1: return `+62 ${n.slice(0, 3)} ${n.slice(3, 7)} ${n.slice(7)}`;
    default: return `62${n}`;
  }
};

/** Nomor sintetis kontak ke-i. Kasus khusus: 11 dan 21 memakai nomor kontak 10 dan 20 dalam format lain (nomor ganda); 30 tidak valid; 31 tanpa nomor. */
export function demoPhone(i: number): string | null {
  if (i === 31) return null;
  if (i === 30) return "0812-345";
  if (i === 11) return fmt(base(10), 2);
  if (i === 21) return fmt(base(20), 2);
  return fmt(base(i), i);
}

function createDemoWorld(): MemoryWorld {
  const b = messagingBridge();
  const phones = new Map<string, string | null>(b.contactIds().map((id, i) => [id, demoPhone(i)]));
  const pid = (e164: string) => normalizePhoneId(e164);
  return {
    now: () => b.now(),
    segment: (spec, now) => b.segment(spec, now).map((c) => ({ ...c, rawPhone: phones.get(c.contactId) ?? null })),
    phoneOf: (id) => phones.get(id) ?? null,
    nameOf: (id) => b.nameOf(id),
    consentOf: (id) => b.consentOf(id),
    paymentOf: (orderId, now) => (b.orderPaid(orderId, now) ? "paid" : "unpaid"),
    // Data checkout belum ada di simulasi (sama seperti CRM demo): status belum pasti.
    intentOf: () => ({ status: "unknown", recoveryUrl: null, expiresAt: null }),
    orderOf: (id) => {
      const o = b.order(id);
      return o ? { externalId: o.externalId, amount: o.amount, payUrl: `https://bayar.contoh.test/${o.externalId}` } : null;
    },
    ownsProduct: (cid, productId, now) => b.owns(cid, productId, now),
    productName: (id) => b.productName(id),
    pipelinePaused: (tokenId) => b.pipelinePaused(tokenId),
    awaitingReply: (contactId) => b.awaitingReply(contactId),
    revokeContact: (cid, source, now) => b.revokeContact(cid, source, now),
    products: () => b.productIds().map((id) => ({ id, name: b.productName(id) })),
    summary: () => ({ contacts: b.contactIds().length, granted: b.contactIds().filter((id) => b.consentOf(id) === "granted").length }),
    contactsByPhone: (e164) => [...phones.entries()].filter(([, raw]) => raw && pid(raw) === e164).map(([id]) => id),
  };
}

const g = globalThis as { __ngWoowaDemo?: { gen: object; store: MemoryWoowaStore } };

export function demoStore(): MemoryWoowaStore {
  const gen = crmGeneration();
  if (g.__ngWoowaDemo?.gen === gen) return g.__ngWoowaDemo.store;
  recordingTransport().clearLog();
  const world = createDemoWorld();
  const store = new MemoryWoowaStore(world, "demo");
  g.__ngWoowaDemo = { gen, store };
  // STOP lewat CS membatalkan antrean kontak itu seketika (bukan menunggu pemeriksaan terakhir).
  setOptOutHook((contactId, now) => void store.cancelQueued({ contactId }, "OPT_OUT", now));
  setDealClosedHook((dealId, code, now) => void store.cancelQueued({ dealId }, code, now));
  void syncFlowMessages(store);
  return store;
}

/** Pesan yang dihasilkan alur P5 diantrekan ke pengendali yang sama dengan broadcast. */
export async function syncFlowMessages(store: MemoryWoowaStore): Promise<number> {
  const list = drainFlowMessages();
  const msgs: NewMessage[] = list.map((m: FlowMessageInfo) => {
    const e164 = normalizePhoneId(store.world.phoneOf(m.contactId));
    const source = m.source ?? "flow";
    const sourceRef = m.sourceRef ?? m.tokenId;
    return {
      storeId: store.storeId, source, sourceRef, broadcastId: null, contactId: m.contactId, destKey: e164 ? phoneDestKey(e164) : `nophone:${m.contactId}`,
      purpose: m.purpose as NewMessage["purpose"], mode: "simulation", templateKey: m.templateKey, templateVersion: m.templateVersion, dedupKey: source === "peta" ? `peta:${sourceRef}` : `flow:${m.tokenId}:${m.stepKey}`,
      notBefore: m.at, expiresAt: m.expiresAt ?? null, context: { dealId: m.dealId, ...(m.orderId ? { orderId: m.orderId } : {}), ...(m.offerProductId ? { offerProductId: m.offerProductId } : {}), stepKey: m.stepKey, ...(m.defer ? { defer: true, pausable: true } : {}) },
    };
  });
  return store.insertMessages(msgs, store.now());
}

export function demoDeps(): DispatchDeps {
  return { store: demoStore(), transport: recordingTransport(), sendEnabled: false };
}

/** Setelah jam CRM demo berjalan: antrekan pesan alur, kirim yang jatuh tempo, periksa pesan yang hasilnya belum diketahui. */
export async function afterDemoTick(): Promise<{ queued: number; sent: number; held: number; blocked: number }> {
  const deps = demoDeps();
  const queued = await syncFlowMessages(deps.store as MemoryWoowaStore);
  const sum = await dispatchDue(deps, { limit: 500 });
  await reconcileUnknown(deps, { minAgeMinutes: 2 });
  for (const m of (deps.store as MemoryWoowaStore).messages.values()) {
    if (m.source === "peta" && m.context.dealId && SENT_STATUSES.includes(m.status)) markPetaOffered(m.context.dealId, m.claimedAt ?? m.updatedAt);
  }
  return { queued, sent: sum.sent, held: sum.held, blocked: sum.blocked };
}
