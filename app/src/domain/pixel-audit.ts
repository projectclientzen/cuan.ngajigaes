// Audit pixel Scalev (murni): berapa event Purchase Meta yang berasal dari order belum lunas. Hanya menghasilkan agregat.
// Dugaan, perlu konfirmasi: `is_purchase_fb=true` berarti order itu mengirim event Purchase pixel.
import type { PixelAudit } from "@/types/api";

export const PIXEL_WINDOW_DAYS = 30;
/** Di atas ini lapis 2 dan 3 dianggap terlalu tinggi. */
export const PIXEL_WARN_PCT = 5;

const PAID = new Set(["paid", "settled", "refunded", "partial_refund", "partially_refunded"]); // pernah jadi uang
const UNPAID = new Set(["unpaid", "pending", "waiting", "failed", "expired"]);

export interface PixelRow {
  payment_status?: unknown;
  is_purchase_fb?: unknown;
  draft_time?: unknown;
  gross_revenue?: unknown;
}

export const pixelTime = (r: PixelRow): number => (typeof r.draft_time === "string" ? Date.parse(r.draft_time) : NaN);

const rupiah = (v: unknown): number | null => {
  const n = typeof v === "number" || (typeof v === "string" && /^\d+(\.\d{1,2})?$/.test(v)) ? Number(v) : NaN;
  return n >= 0 && n <= 1e15 ? n : null;
};

export function pixelAudit(rows: readonly PixelRow[], now: Date, o: { truncated: boolean; simulated: boolean }): PixelAudit {
  const from = new Date(now.getTime() - PIXEL_WINDOW_DAYS * 86_400_000);
  const c = { paid_purchase: 0, paid_no_purchase: 0, unpaid_purchase: 0, unpaid_no_purchase: 0, unknown: 0 };
  let value: number | null = 0;
  for (const r of rows) {
    const t = pixelTime(r);
    if (t < from.getTime() || t > now.getTime()) continue;
    const status = typeof r.payment_status === "string" ? r.payment_status.toLowerCase() : "";
    const paid = PAID.has(status);
    if (Number.isNaN(t) || (!paid && !UNPAID.has(status)) || typeof r.is_purchase_fb !== "boolean") {
      c.unknown++;
      continue;
    }
    c[`${paid ? "paid" : "unpaid"}_${r.is_purchase_fb ? "purchase" : "no_purchase"}`]++;
    if (!paid && r.is_purchase_fb) {
      const v = rupiah(r.gross_revenue);
      value = value === null || v === null ? null : value + v;
    }
  }
  const total = c.paid_purchase + c.unpaid_purchase;
  return {
    checked_at: now.toISOString(),
    from: from.toISOString(),
    to: now.toISOString(),
    ...c,
    unpaid_purchase_value: value === null ? null : String(Math.round(value)),
    unpaid_share_pct: total === 0 ? null : (c.unpaid_purchase / total) * 100,
    ...o,
  };
}
