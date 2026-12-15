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
  const expectedToDate = hasGoal ? Math.round((i.goal * daysClosed) / i.daysInMonth) : 0;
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
