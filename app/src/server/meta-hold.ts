// Penahanan saran iklan dan penandaan laba sementara (PRD 18, ERD 11.3). Dua sumber:
//  1. skenario demo "Meta tertunda" (pengaturan, hanya simulasi),
//  2. kesehatan sinkron nyata dari PostgreSQL (terlambat 60 menit, akses gagal, hasil parsial, akun tak sebanding).
import type { Dataset } from "./dataset";
import type { DemoState } from "./demo-state";

export interface MetaHold {
  /** Saran iklan ditahan dan biaya iklan/laba ditandai sementara. */
  held: boolean;
  /** Alasan mesin, mis. META_STALE, META_PARTIAL, META_ACCESS_ERROR. */
  reasons: string[];
  /** Hanya penilaian fatigue yang ditahan (reach/frequency belum lengkap). */
  fatigueHeld: boolean;
}

export function metaHold(ds: Pick<Dataset, "metaHealth">, st: Pick<DemoState, "metaStale">): MetaHold {
  const h = ds.metaHealth;
  const reasons = new Set<string>();
  if (st.metaStale) reasons.add("META_STALE");
  if (h?.holdRecommendations) for (const r of h.reasons) if (r !== "META_REACH_UNAVAILABLE") reasons.add(r);
  return { held: reasons.size > 0, reasons: [...reasons], fatigueHeld: !!h?.holdFatigue };
}
