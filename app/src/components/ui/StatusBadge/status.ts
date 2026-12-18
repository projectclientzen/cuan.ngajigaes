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

/** Label singkat saran mesin P7 (PRD 17). Teks selalu ada; warna hanya penguat. */
export function suggestionBadge(action: string): BadgeSpec {
  switch (action) {
    case "data_hold":
      return { label: "Data tertunda", tone: "amber" };
    case "budget_exhausted":
      return { label: "Pagu habis", tone: "red" };
    case "loss_limit":
      return { label: "Batas rugi", tone: "red" };
    case "hold_scale":
      return { label: "Tahan scale", tone: "red" };
    case "reduce":
      return { label: "Turunkan", tone: "red" };
    case "fatigue":
      return { label: "Fatigue", tone: "amber" };
    case "increase":
      return { label: "Naikkan", tone: "green" };
    case "maintain":
      return { label: "Pertahankan", tone: "blue" };
    default:
      return { label: "Cek data", tone: "gray" };
  }
}
