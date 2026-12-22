// Perencana tawaran per kontak (spesifikasi 3.3 dan 4). Murni: menerima keadaan, mengembalikan aksi.
// Demo dan PostgreSQL hanya menjalankan aksinya, jadi keduanya berperilaku sama.
import { CLOSE_REASON, REFUSAL_DAYS, type MapVersion, type Rung, type Theme } from "./types";

export interface PlanCard {
  id: string;
  stage: string;
  /** Waktu akses aktif (lunas). */
  openedAt: Date;
  /** Waktu terakhir masuk kandidat. */
  kandidatAt: Date | null;
  passedTestimonial: boolean;
  originRefunded: boolean;
  /** Produk order asal termasuk komponen bundel. */
  sources: ReadonlySet<string>;
  /** Jumlah baris antrean kartu ini (semua keadaan). */
  queueCount: number;
}

export interface PlanEntry {
  cardId: string;
  rung: Rung;
  dueAt: Date;
}

export interface PlanOffer {
  id: string;
  open: boolean;
  stage: string;
  target: string;
  originRefunded: boolean;
  /** Masa berlaku tawaran dari Peta Produk; null untuk tawaran lain. */
  expiresAt: Date | null;
  /** Ada tinjauan order ganda; tidak ditutup otomatis. */
  ambiguous: boolean;
  /** Waktu ditutup manual sebagai hilang (penolakan). */
  refusedAt: Date | null;
}

export interface PlanInput {
  now: Date;
  consent: "granted" | "revoked" | "none";
  /** Ada tugas "Balas pelanggan" yang belum selesai: tawaran baru ditahan. */
  awaitingReply: boolean;
  owned: ReadonlySet<string>;
  refundedProducts: ReadonlySet<string>;
  /** Kartu after-sales yang masih terbuka. */
  cards: PlanCard[];
  /** Baris antrean berstatus queued. */
  queue: PlanEntry[];
  offers: PlanOffer[];
  themes: Theme[];
  /** Produk target yang tidak boleh ditawarkan sekarang. */
  unsellable?: ReadonlySet<string>;
}

export type PlanAction =
  | { type: "close_card"; cardId: string; stage: "selesai" | "hilang"; reason: string }
  | { type: "cancel_queue"; cardId: string; reason: string }
  | { type: "close_offer"; dealId: string; reason: string }
  | { type: "enqueue"; cardId: string; rungId: string; dueAt: Date }
  | { type: "skip"; cardId: string; rungId: string; reason: string }
  | { type: "offer"; cardId: string; rungId: string; rung: Rung; expiresAt: Date };

const HOUR = 3_600_000;

/** Versi yang berlaku untuk akses pada `at`; bila tema baru terbit sesudahnya, versi aktif sekarang. */
export function versionFor(theme: Theme, at: Date): MapVersion | null {
  if (theme.status !== "active") return null;
  const published = theme.versions.filter((v) => v.status !== "draft" && v.publishedAt);
  const atTime = published.filter((v) => v.publishedAt!.getTime() <= at.getTime()).sort((a, b) => b.version - a.version)[0];
  return atTime ?? published.find((v) => v.status === "active") ?? null;
}

export const byPriority = (a: Rung, b: Rung): number => a.priority - b.priority || a.createdAt.getTime() - b.createdAt.getTime() || (a.key < b.key ? -1 : 1);

export interface PreviewStep {
  rung: Rung;
  offeredAt: Date;
  expiresAt: Date;
}

/** Skenario "Simulasikan": pelanggan baru mengakses `source`, tiap tawaran dibiarkan sampai kedaluwarsa. Tanpa kirim. */
export function previewLadder(rungs: readonly Rung[], source: string, access: Date): PreviewStep[] {
  let free = access.getTime();
  return rungs
    .filter((r) => r.active && r.source === source)
    .sort(byPriority)
    .map((rung) => {
      const offeredAt = new Date(Math.max(free, access.getTime() + rung.delayHours * HOUR));
      const expiresAt = new Date(offeredAt.getTime() + rung.validHours * HOUR);
      free = expiresAt.getTime();
      return { rung, offeredAt, expiresAt };
    });
}

export function planContact(input: PlanInput): PlanAction[] {
  const { now } = input;
  const out: PlanAction[] = [];
  const openOffers = new Set(input.offers.filter((o) => o.open).map((o) => o.id));
  const close = (o: PlanOffer, reason: string) => {
    out.push({ type: "close_offer", dealId: o.id, reason });
    openOffers.delete(o.id);
  };
  const closeCard = (cardId: string, stage: "selesai" | "hilang", reason: string) => {
    out.push({ type: "cancel_queue", cardId, reason });
    out.push({ type: "close_card", cardId, stage, reason });
  };

  if (input.consent === "revoked") {
    for (const c of input.cards) closeCard(c.id, "hilang", CLOSE_REASON.stop);
    for (const o of input.offers) if (o.open && o.expiresAt) close(o, CLOSE_REASON.stop);
    return out;
  }

  // Kartu yang sudah ditutup (manual, alur) tidak lagi punya antrean.
  const open = new Set(input.cards.map((c) => c.id));
  for (const id of new Set(input.queue.map((e) => e.cardId))) if (!open.has(id)) out.push({ type: "cancel_queue", cardId: id, reason: "Kartu after-sales ditutup" });
  const cards = input.cards.filter((c) => {
    if (!c.originRefunded) return true;
    closeCard(c.id, "hilang", CLOSE_REASON.refund);
    return false;
  });
  for (const o of input.offers) {
    if (!o.open) continue;
    if (o.originRefunded) close(o, CLOSE_REASON.refund);
    else if (o.expiresAt && !o.ambiguous) {
      if (now.getTime() > o.expiresAt.getTime()) close(o, CLOSE_REASON.expired);
      else if (input.owned.has(o.target)) close(o, CLOSE_REASON.owned);
    }
  }

  // Antrekan semua tangga untuk kartu yang baru menjadi kandidat.
  const kandidat = new Map(cards.filter((c) => c.stage === "kandidat").map((c) => [c.id, c]));
  const pending: PlanEntry[] = input.queue.filter((e) => kandidat.has(e.cardId));
  for (const c of kandidat.values()) {
    if (c.queueCount > 0) continue;
    const anchor = c.passedTestimonial && c.kandidatAt ? c.kandidatAt : c.openedAt;
    for (const theme of input.themes) {
      for (const rung of versionFor(theme, c.openedAt)?.rungs ?? []) {
        if (!rung.active || !c.sources.has(rung.source)) continue;
        const dueAt = new Date(anchor.getTime() + rung.delayHours * HOUR);
        out.push({ type: "enqueue", cardId: c.id, rungId: rung.id, dueAt });
        pending.push({ cardId: c.id, rung, dueAt });
      }
    }
  }

  const done = new Set<PlanEntry>();
  if (!input.awaitingReply && openOffers.size === 0) {
    const refusedSince = now.getTime() - REFUSAL_DAYS * 24 * HOUR;
    for (const e of [...pending].sort((a, b) => byPriority(a.rung, b.rung))) {
      const t = e.rung.target;
      const reason = input.owned.has(t)
        ? CLOSE_REASON.owned
        : input.refundedProducts.has(t)
          ? CLOSE_REASON.refundedTarget
          : input.offers.some((o) => o.target === t && o.refusedAt && o.refusedAt.getTime() >= refusedSince)
            ? CLOSE_REASON.refused
            : input.consent !== "granted"
              ? CLOSE_REASON.noConsent
              : null;
      if (reason) {
        out.push({ type: "skip", cardId: e.cardId, rungId: e.rung.id, reason });
        done.add(e);
        continue;
      }
      // Produk dijeda atau hilang di Scalev: antreannya menunggu (bisa kembali), tangga di bawahnya boleh jalan.
      if (input.unsellable?.has(t)) continue;
      // Prioritas tertinggi yang belum jatuh tempo tidak disalip oleh yang lebih rendah.
      if (e.dueAt.getTime() <= now.getTime()) {
        out.push({ type: "offer", cardId: e.cardId, rungId: e.rung.id, rung: e.rung, expiresAt: new Date(now.getTime() + e.rung.validHours * HOUR) });
        done.add(e);
      }
      break;
    }
  }

  for (const c of kandidat.values()) {
    if (pending.some((e) => e.cardId === c.id && !done.has(e))) continue;
    const had = c.queueCount > 0 || pending.some((e) => e.cardId === c.id);
    out.push({ type: "close_card", cardId: c.id, stage: "selesai", reason: had ? CLOSE_REASON.queueDone : CLOSE_REASON.noLadder });
  }
  return out;
}
