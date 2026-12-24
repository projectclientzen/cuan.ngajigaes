// Atribusi akuisisi (PRD 16, ERD 11.3). Murni: menerima order dan jejak, mengembalikan SATU klasifikasi
// akuisisi per order ditambah bantuan WhatsApp terpisah. Tidak memakai pixel ID; pencocokan nama iklan (keputusan
// pemilik 24 Des 2026) terjadi saat jejak disimpan, di sini hanya statusnya yang dibaca.

export const ATTRIBUTION_RULE_VERSION = "attr-2";
/** Klik berbayar terakhir yang dapat diverifikasi dalam 7 hari sebelum order. */
export const CLICK_WINDOW_MS = 7 * 86_400_000;
/** Batas pembayaran 7 hari sejak order (usulan PRD 16; parameter uji). */
export const PAY_WINDOW_MS = 7 * 86_400_000;

export type TouchSource = "meta_paid" | "whatsapp" | "organic" | "unknown";
export type EvidenceKind = "click_id" | "checkout_utm" | "whatsapp_message" | "none";
export type MatchStatus = "matched" | "unmatched" | "ambiguous";

export interface TouchInput {
  id: string;
  source: TouchSource;
  evidenceKind: EvidenceKind;
  matchStatus: MatchStatus;
  /** ID internal iklan; hanya terisi bila ID dari sumber cocok persis dengan ad_ext. */
  adId: string | null;
  touchedAt: Date;
}

export interface OrderInput {
  orderedAt: Date;
  paidAt: Date | null;
}

/** primary = kredit paid ke satu iklan; sisanya adalah kelas tanpa kredit iklan. */
export type AcquisitionKind = "primary" | "checkout_utm" | "ambiguous" | "organic" | "unmatched";

export interface Classification {
  kind: AcquisitionKind;
  /** Jejak yang menjadi dasar (primary, atau bukti untuk kelas lain); null bila tidak ada. */
  touchId: string | null;
  adId: string | null;
  /** Kandidat iklan untuk kelas ambigu. */
  candidates: string[];
  basis: string;
  /** Bantuan WhatsApp: dicatat terpisah, tidak mengubah kelas utama dan tidak menambah omzet. */
  assistTouchIds: string[];
}

export function classifyOrder(order: OrderInput, touches: readonly TouchInput[]): Classification {
  const o = order.orderedAt.getTime();
  const assists = touches
    .filter((t) => t.evidenceKind === "whatsapp_message" && t.source === "whatsapp" && t.touchedAt.getTime() >= o - CLICK_WINDOW_MS && t.touchedAt.getTime() <= o + PAY_WINDOW_MS)
    .map((t) => t.id);
  const base = { candidates: [] as string[], assistTouchIds: assists };

  if (order.paidAt && order.paidAt.getTime() - o > PAY_WINDOW_MS) {
    return { ...base, kind: "unmatched", touchId: null, adId: null, basis: "PAYMENT_AFTER_WINDOW" };
  }

  const clicks = touches.filter(
    (t) => t.evidenceKind === "click_id" && t.source === "meta_paid" && t.touchedAt.getTime() <= o && t.touchedAt.getTime() >= o - CLICK_WINDOW_MS,
  );
  if (clicks.length > 0) {
    const latest = Math.max(...clicks.map((t) => t.touchedAt.getTime()));
    const last = clicks.filter((t) => t.touchedAt.getTime() === latest);
    const ads = [...new Set(last.map((t) => t.adId).filter((x): x is string => x !== null))].sort();
    if (last.some((t) => t.matchStatus === "ambiguous") || ads.length > 1) {
      return { ...base, kind: "ambiguous", touchId: last[0]!.id, adId: null, candidates: ads, basis: "AMBIGUOUS_LAST_CLICK" };
    }
    const hit = last.find((t) => t.matchStatus === "matched" && t.adId !== null);
    if (hit) return { ...base, kind: "primary", touchId: hit.id, adId: hit.adId, basis: "LAST_PAID_CLICK_7D" };
    return { ...base, kind: "unmatched", touchId: last[0]!.id, adId: null, basis: "CLICK_AD_ID_UNRESOLVED" };
  }

  const organic = touches.filter((t) => t.source === "organic");
  if (organic.length > 0) return { ...base, kind: "organic", touchId: organic[0]!.id, adId: null, basis: "KNOWN_ORGANIC_SOURCE" };

  const utm = touches.filter((t) => t.evidenceKind === "checkout_utm" && t.source === "meta_paid");
  if (utm.length > 0) {
    // Kredit hanya dari UTM dalam jendela yang sama dengan klik; di luar itu tetap dicatat tanpa kredit iklan.
    const recent = utm.filter((t) => t.touchedAt.getTime() <= o && t.touchedAt.getTime() >= o - CLICK_WINDOW_MS);
    const t = (recent.length > 0 ? recent : utm).reduce((a, b) => (b.touchedAt > a.touchedAt ? b : a));
    if (recent.length > 0 && t.matchStatus === "ambiguous") return { ...base, kind: "ambiguous", touchId: t.id, adId: null, basis: "AMBIGUOUS_UTM" };
    if (recent.length > 0 && t.matchStatus === "matched" && t.adId !== null) return { ...base, kind: "primary", touchId: t.id, adId: t.adId, basis: "UTM_CHECKOUT_AD" };
    return { ...base, kind: "checkout_utm", touchId: t.id, adId: null, basis: "UTM_CHECKOUT_ONLY" };
  }

  return { ...base, kind: "unmatched", touchId: null, adId: null, basis: assists.length > 0 ? "WHATSAPP_ONLY" : "NO_EVIDENCE" };
}
