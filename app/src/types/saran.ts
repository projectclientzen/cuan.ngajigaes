// Kontrak API saran iklan (P7, PRD 17). Nilai uang berupa string, tanggal WIB.
import type { Envelope, IsoDate, IsoDateTime, Money } from "./api";

export type SuggestionAction = "data_hold" | "budget_exhausted" | "loss_limit" | "hold_scale" | "reduce" | "fatigue" | "increase" | "maintain";

export interface SuggestionPeriod {
  from: IsoDate;
  to: IsoDate;
  spend: Money;
  impressions: number;
  link_clicks: number;
  paid_orders: number;
  cpa: Money | null;
  /** Persen. */
  ctr: number | null;
  frequency: number | null;
}

export interface SuggestionLimits {
  /** Penjualan bersih - HPP - biaya variabel per order. */
  cpa_limit: Money;
  /** null bila margin tidak menyisakan kontribusi yang diinginkan. */
  cpa_target: Money | null;
  roas_break_even: number | null;
  roas_target: number | null;
  contribution_per_order: Money;
}

export interface SuggestionAlert {
  action: SuggestionAction;
  code: string;
  text: string;
}

export interface AdSuggestion {
  /** Kunci stabil: versi aturan, iklan, hari evaluasi dan jenis saran. */
  key: string;
  ad_id: string;
  ad_name: string;
  product_name: string;
  action: SuggestionAction;
  /** 1 kualitas data ... 6 pertahankan. */
  priority: number;
  title: string;
  summary: string;
  reasons: { code: string; text: string }[];
  /** Peringatan yang tetap tampil walau saran utama lain (mis. pagu habis saat data belum matang). */
  alerts: SuggestionAlert[];
  needed_evidence: string[];
  hold_codes: string[];
  limits: SuggestionLimits | null;
  proposal: { kind: "increase" | "reduce"; step_pct: number; note: string } | null;
  checks: string[];
  current: SuggestionPeriod | null;
  previous: SuggestionPeriod | null;
  /** Penjelasan pembanding, mis. "1–15 Des 2026 vs 16–30 Nov 2026 (rentang matang 15 hari)". */
  comparator: string;
  budget: { month: string; limit: Money | null; spent: Money; remaining: Money | null } | null;
  rule_version: string;
  evaluated_at: IsoDateTime;
  review_at: IsoDate;
  pic: { id: string; name: string } | null;
  /** Selalu false: aplikasi tidak mengubah platform iklan. */
  platform_change: false;
}

export interface SuggestionRuleInfo {
  version: string;
  /** Asal parameter: bawaan mode, atau versi tersimpan per toko. */
  source: "default" | "store";
  /** Nomor versi tersimpan; null untuk bawaan. */
  stored_version: number | null;
  window_days: number;
  maturity_lag_days: number;
  min_paid: number;
  min_impressions: number;
  contribution_per_order: Money;
  loss_limit_multiple: number;
  reduce_cpa_ratio: number;
  fatigue: { frequency_up: number; ctr_down: number; cpa_up: number };
  increase_cpa_ratio: number;
  step_pct: { increase: number; reduce: number };
  cooldown_hours: number;
  /** true bila profil simulasi (bukan kalibrasi bisnis). */
  simulated: boolean;
}

export interface SuggestionsResponse extends Envelope {
  rule: SuggestionRuleInfo;
  suggestions: AdSuggestion[];
  counts: Record<SuggestionAction, number>;
  held: boolean;
  held_reasons: string[];
  /** true di semua respons: tidak ada perubahan platform iklan dari aplikasi ini. */
  internal_only: true;
}
