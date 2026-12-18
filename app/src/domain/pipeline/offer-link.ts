// Tautan order hasil penawaran ke order tujuan terverifikasi (U07, PRD 10). Murni: tidak membaca jam, DB atau jaringan.
// Aturan: order tujuan = order lunas kontak yang sama berisi produk tujuan, dibayar sejak bukti "ditawari" sampai masa berlaku habis.
// Tepat satu kandidat bebas -> tertaut. Dua kandidat atau lebih, atau kandidat tunggal yang sudah dipakai peluang lain -> ambigu
// (dicatat tanpa atribusi, menunggu tinjauan). Tidak ada tebakan "yang terdekat".

/** Masa berlaku bawaan bila penawaran tidak menetapkan valid_hours: 7 hari (jendela penawaran PRD 12). */
export const DEFAULT_OFFER_VALID_HOURS = 168;

export interface OfferWindow {
  from: Date;
  to: Date;
}

export function offerWindow(offeredAt: Date, validHours: number | null): OfferWindow {
  const h = validHours !== null && validHours > 0 ? validHours : DEFAULT_OFFER_VALID_HOURS;
  return { from: offeredAt, to: new Date(offeredAt.getTime() + h * 3_600_000) };
}

export interface CandidateOrder {
  orderId: string;
  paidAt: Date;
  /** Jumlah line_net baris produk tujuan pada order ini. */
  targetValue: number;
  /** true bila order sudah menjadi order hasil peluang lain (indeks unik deals.result_order_id). */
  takenByOtherDeal: boolean;
}

export type LinkReason = "MULTIPLE_CANDIDATES" | "ORDER_TAKEN";

export type LinkDecision =
  | { kind: "none" }
  | { kind: "linked"; orderId: string; paidAt: Date; actualValue: number }
  | { kind: "ambiguous"; reason: LinkReason; orderIds: string[] };

export interface LinkInput {
  offeredAt: Date;
  validHours: number | null;
  originOrderId: string | null;
  candidates: readonly CandidateOrder[];
}

export function decideOfferLink(input: LinkInput): LinkDecision {
  const w = offerWindow(input.offeredAt, input.validHours);
  const eligible = input.candidates
    .filter((c) => c.orderId !== input.originOrderId && c.paidAt.getTime() >= w.from.getTime() && c.paidAt.getTime() <= w.to.getTime())
    .sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime() || (a.orderId < b.orderId ? -1 : 1));
  if (eligible.length === 0) return { kind: "none" };
  if (eligible.length > 1) return { kind: "ambiguous", reason: "MULTIPLE_CANDIDATES", orderIds: eligible.map((c) => c.orderId) };
  const only = eligible[0]!;
  if (only.takenByOtherDeal) return { kind: "ambiguous", reason: "ORDER_TAKEN", orderIds: [only.orderId] };
  return { kind: "linked", orderId: only.orderId, paidAt: only.paidAt, actualValue: only.targetValue };
}

export const LINK_REASON_TEXT: Record<LinkReason, string> = {
  MULTIPLE_CANDIDATES: "Ada lebih dari satu order tujuan yang cocok dalam masa berlaku penawaran. Dicatat tanpa atribusi sampai ditinjau.",
  ORDER_TAKEN: "Order tujuan sudah terhubung ke peluang lain. Dicatat tanpa atribusi sampai ditinjau.",
};
