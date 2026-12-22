import type { OrderFact } from "@/domain/woowa/dispatch";
import type { Actor } from "@/server/woowa/broadcasts";
import type { DispatchDeps } from "@/server/woowa/controller";
import type { SegmentSpec } from "@/server/woowa/model";
import { MemoryWoowaStore, type MemoryWorld } from "@/server/woowa/memory";
import { RecordingTransport } from "@/server/woowa/recording";

export interface WContact {
  id: string;
  name: string;
  phone: string | null;
  consent: "granted" | "revoked" | "none";
  owned: Set<string>;
  irrelevant?: string | null;
  tokens?: number;
}

/** Dunia sintetis untuk tes: jam tetap yang dapat dimajukan, kontak, order dan niat checkout sederhana. */
export class TestWorld implements MemoryWorld {
  clock = new Date("2026-12-15T10:00:00+07:00"); // jam kirim WIB
  contacts = new Map<string, WContact>();
  orders = new Map<string, { externalId: string; amount: number; payUrl: string | null; pay: OrderFact }>();
  intents = new Map<string, { status: "abandoned" | "other" | "unknown"; recoveryUrl: string | null; expiresAt: Date | null }>();
  pausedPipelines = new Set<string>();
  revoked: string[] = [];

  add(c: Partial<WContact> & { id: string }): WContact {
    const full: WContact = { name: `Kontak ${c.id}`, phone: null, consent: "granted", owned: new Set(), ...c };
    this.contacts.set(c.id, full);
    return full;
  }
  advance(minutes: number): void {
    this.clock = new Date(this.clock.getTime() + minutes * 60_000);
  }
  now = () => this.clock;
  segment(_s: SegmentSpec) {
    return [...this.contacts.values()].map((c) => ({
      contactId: c.id, name: c.name, rawPhone: c.phone, consent: c.consent, ownsTarget: _s.target_product_id ? c.owned.has(_s.target_product_id) : false, irrelevant: c.irrelevant ?? null,
    }));
  }
  phoneOf = (id: string) => this.contacts.get(id)?.phone ?? null;
  nameOf = (id: string) => this.contacts.get(id)?.name ?? "";
  consentOf = (id: string) => this.contacts.get(id)?.consent ?? "none";
  paymentOf = (orderId: string): OrderFact => this.orders.get(orderId)?.pay ?? "unknown";
  intentOf = (id: string) => this.intents.get(id) ?? { status: "unknown" as const, recoveryUrl: null, expiresAt: null };
  orderOf = (id: string) => {
    const o = this.orders.get(id);
    return o ? { externalId: o.externalId, amount: o.amount, payUrl: o.payUrl } : null;
  };
  ownsProduct = (cid: string, pid: string) => this.contacts.get(cid)?.owned.has(pid) ?? false;
  productName = (id: string) => `Produk ${id}`;
  pipelinePaused = (ref: string) => this.pausedPipelines.has(ref);
  awaitingReply = () => false;
  revokeContact(cid: string): number {
    const c = this.contacts.get(cid);
    if (c) c.consent = "revoked";
    this.revoked.push(cid);
    return c?.tokens ?? 0;
  }
  products() {
    return [{ id: "P-FIQIH", name: "Produk P-FIQIH" }];
  }
  summary() {
    const all = [...this.contacts.values()];
    return { contacts: all.length, granted: all.filter((c) => c.consent === "granted").length };
  }
  contactsByPhone(e164: string): string[] {
    const digits = e164.replace(/\D/g, "");
    return [...this.contacts.values()].filter((c) => c.phone && c.phone.replace(/\D/g, "").replace(/^0/, "62").endsWith(digits.slice(2))).map((c) => c.id);
  }
}

export interface Rig {
  world: TestWorld;
  store: MemoryWoowaStore;
  transport: RecordingTransport;
  deps: DispatchDeps;
  owner: Actor;
  cs: Actor;
}

export const ownerActor: Actor = { id: "owner-1", can: () => true };
export const csActor: Actor = { id: "cs-1", can: (p) => p === "broadcasts.write" || p === "broadcasts.control" };

export function rig(over: Partial<DispatchDeps> = {}): Rig {
  const world = new TestWorld();
  const store = new MemoryWoowaStore(world, "store-test");
  const transport = new RecordingTransport();
  return { world, store, transport, deps: { store, transport, sendEnabled: false, ...over }, owner: ownerActor, cs: csActor };
}

/** Kontak dengan nomor unik 0812-xxxx. */
export function seedContacts(w: TestWorld, n: number): string[] {
  const ids: string[] = [];
  for (let i = 1; i <= n; i++) {
    const id = `c${String(i).padStart(3, "0")}`;
    w.add({ id, phone: `0812${String(1000000 + i * 13).padStart(7, "0")}` });
    ids.push(id);
  }
  return ids;
}

export const promoInput = (over: Record<string, unknown> = {}) => ({
  name: "Promo paket fiqih",
  mode: "simulation" as const,
  template_key: "promo_produk",
  template_version: 1,
  segment: { bought_product_ids: [], target_product_id: "P-FIQIH", paid_within_days: null },
  link_url: "https://toko.contoh.test/paket-fiqih",
  link_expires_at: null,
  internal_numbers: [],
  expires_at: null,
  ...over,
});
