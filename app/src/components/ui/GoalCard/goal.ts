/** Persentase realisasi (boleh > 100). null bila target kosong/0 atau realisasi hilang. */
export function goalPct(actual: number | null, goal: number | null): number | null {
  if (actual == null || goal == null || goal <= 0) return null;
  return (actual / goal) * 100;
}

/** Lebar batang progres: berhenti di 100%, tidak negatif. */
export function trackWidth(pct: number | null): number {
  if (pct == null || !Number.isFinite(pct)) return 0;
  return Math.min(100, Math.max(0, pct));
}
