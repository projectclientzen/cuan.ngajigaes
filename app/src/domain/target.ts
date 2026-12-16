// Target omzet bulanan. Fungsi murni, aman diimpor klien untuk pratinjau.

export interface TargetInput {
  /** Target omzet (integer rupiah). ≤ 0 = belum ditetapkan. */
  goal: number;
  /** Omzet lunas sampai hari selesai terakhir. */
  actual: number;
  /** Jumlah order lunas pembentuk `actual`. */
  orders: number;
  daysInMonth: number;
  /** Hari yang sudah ditutup (0..daysInMonth). */
  daysClosed: number;
  /** Bobot harian dalam basis poin (jumlah 10000, panjang daysInMonth). null/kosong = merata. */
  weights?: readonly number[] | null;
}

export type TargetStatus = "ahead" | "on_track" | "behind";

export interface TargetCalc {
  goal: number;
  actual: number;
  /** null bila target belum ditetapkan. Boleh > 100. */
  pct: number | null;
  remaining: number;
  daysLeft: number;
  /** ceil(sisa / sisa hari). 0 bila terlampaui; null bila tak ada sisa hari. */
  dailyNeed: number | null;
  expectedToDate: number;
  gap: number;
  status: TargetStatus | null;
  projection: number | null;
  avgOrder: number | null;
  ordersPerDayNeeded: number | null;
  exceeded: boolean;
}

/** Selisih di dalam ±2% dari target-sampai-hari-ini dianggap on_track. */
export const ON_TRACK_TOLERANCE = 0.02;

export function daysInMonth(year: number, month1: number): number {
  return new Date(Date.UTC(year, month1, 0)).getUTCDate();
}

export function computeTarget(i: TargetInput): TargetCalc {
  const daysClosed = Math.min(Math.max(Math.trunc(i.daysClosed), 0), i.daysInMonth);
  const daysLeft = i.daysInMonth - daysClosed;
  const hasGoal = i.goal > 0;
  const remaining = hasGoal ? Math.max(0, i.goal - i.actual) : 0;
  const exceeded = hasGoal && remaining === 0;
  const dailyNeed = !hasGoal ? null : remaining === 0 ? 0 : daysLeft === 0 ? null : Math.ceil(remaining / daysLeft);
  const expectedToDate = hasGoal ? expectedByDay(i.goal, daysClosed, i.daysInMonth, i.weights) : 0;
  const gap = i.actual - expectedToDate;
  const status: TargetStatus | null = !hasGoal
    ? null
    : Math.abs(gap) <= expectedToDate * ON_TRACK_TOLERANCE
      ? "on_track"
      : gap > 0
        ? "ahead"
        : "behind";
  const avg = i.orders > 0 ? i.actual / i.orders : 0;
  const ordersPerDayNeeded =
    !hasGoal || avg <= 0 ? null : remaining === 0 ? 0 : daysLeft === 0 ? null : Math.ceil(remaining / daysLeft / avg);
  return {
    goal: i.goal,
    actual: i.actual,
    pct: hasGoal ? (i.actual / i.goal) * 100 : null,
    remaining,
    daysLeft,
    dailyNeed,
    expectedToDate,
    gap,
    status,
    projection: daysClosed > 0 ? Math.round((i.actual / daysClosed) * i.daysInMonth) : null,
    avgOrder: avg > 0 ? Math.round(avg) : null,
    ordersPerDayNeeded,
    exceeded,
  };
}

/** Total bobot basis poin yang berlaku (bobot harian harus berjumlah tepat ini). */
export const WEIGHT_TOTAL = 10_000;

/** Bobot valid: panjang sesuai bulan, bilangan bulat tidak negatif, jumlah tepat 100%. */
export function weightsValid(weights: readonly number[], daysInMonthN: number): boolean {
  return weights.length === daysInMonthN && weights.every((w) => Number.isInteger(w) && w >= 0) && weights.reduce((a, b) => a + b, 0) === WEIGHT_TOTAL;
}

/** Target kumulatif sampai akhir hari ke-`day` (1..n). Merata bila bobot kosong. */
export function expectedByDay(goal: number, day: number, daysInMonthN: number, weights?: readonly number[] | null): number {
  const d = Math.min(Math.max(Math.trunc(day), 0), daysInMonthN);
  if (!weights || weights.length === 0) return Math.round((goal * d) / daysInMonthN);
  let w = 0;
  for (let k = 0; k < d; k++) w += weights[k] ?? 0;
  return Math.round(Number((BigInt(goal) * BigInt(w)) / BigInt(WEIGHT_TOTAL)));
}

/** Target per hari (bulat, jumlah = goal). Sisa pembulatan ke hari berbobot terbesar. */
export function dailyTargets(goal: number, daysInMonthN: number, weights?: readonly number[] | null): number[] {
  const w = weights && weights.length === daysInMonthN ? weights : Array.from({ length: daysInMonthN }, () => 1);
  const total = w.reduce((a, b) => a + b, 0);
  const parts = w.map((x) => Number((BigInt(goal) * BigInt(x)) / BigInt(total)));
  let big = 0;
  w.forEach((x, k) => {
    if (x > w[big]!) big = k;
  });
  parts[big]! += goal - parts.reduce((a, b) => a + b, 0);
  return parts;
}

export interface ChildSplit {
  /** Nominal anak yang sudah dialokasikan (jumlah pecahan). */
  allocated: number;
  /** Induk dikurangi pecahan anak; selalu ≥ 0 bila valid. */
  unallocated: number;
  /** false bila pecahan anak melebihi induk. */
  ok: boolean;
}

/** Pecahan per produk harus cocok dengan induk atau menyisakan pos belum dialokasikan; induk dan anak tidak dijumlahkan. */
export function splitTarget(parentGoal: number, childGoals: readonly number[]): ChildSplit {
  const allocated = childGoals.reduce((a, b) => a + b, 0);
  return { allocated, unallocated: Math.max(0, parentGoal - allocated), ok: allocated <= parentGoal };
}
