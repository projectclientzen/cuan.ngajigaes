import type { AdEvaluation, OrderStatus } from "@/types/api";

export type BadgeTone = "green" | "amber" | "red" | "blue" | "gray";

export interface BadgeSpec {
  label: string;
  tone: BadgeTone;
}

/** Kontrak belum memuat "insufficient"; diterima agar server boleh menambahkannya. */
export type AdEvaluationInput = AdEvaluation | "insufficient";

/** Pemetaan evaluasi iklan ke label dan warna (teks selalu ada, warna bukan satu-satunya penanda). */
export function evaluationBadge(evaluation: AdEvaluationInput | string): BadgeSpec {
  switch (evaluation) {
    case "ok":
      return { label: "ROAS ≥ 3,5×", tone: "green" };
    case "watch":
      return { label: "Pantau", tone: "amber" };
    case "fatigue":
      return { label: "Cek materi", tone: "red" };
    case "held":
      return { label: "Tertunda", tone: "amber" };
    case "insufficient":
    case "no_orders":
    default:
      return { label: "Cek data", tone: "gray" };
  }
}

export function orderStatusBadge(status: OrderStatus): BadgeSpec {
  switch (status) {
    case "paid":
      return { label: "Lunas", tone: "green" };
    case "pending":
      return { label: "Menunggu", tone: "amber" };
    case "refunded":
      return { label: "Refund", tone: "red" };
    case "cancelled":
      return { label: "Batal", tone: "gray" };
  }
}
