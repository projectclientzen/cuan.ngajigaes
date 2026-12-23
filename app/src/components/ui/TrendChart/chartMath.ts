import type { PointInfo, PointStatus } from "@/domain/data-status";
import { isNum } from "../Sparkline/curve";

export type ChartFormat = "money" | "count" | "ratio";

export interface TrendPoint {
  /** Tanggal periode ini (YYYY-MM-DD, WIB). */
  date: string;
  value: number | null;
  /** Tanggal pembanding pada posisi yang sama. */
  previousDate: string;
  previousValue: number | null;
  /** F16: status data titik periode ini. Kosong = final. */
  info?: PointInfo;
}

export const isNonFinal = (p: { info?: PointInfo } | undefined): boolean => !!p?.info && p.info.status !== "final";

export interface StyledSegment {
  start: number;
  end: number;
  /** final = garis penuh; sementara dan parsial = garis putus dengan pola berbeda. */
  style: PointStatus;
}

const SEVERITY: Record<PointStatus, number> = { final: 0, provisional: 1, partial: 2 };

/**
 * Pecah rentang bernilai menjadi segmen bergaya. Ruas k→k+1 mengikuti status terburuk di antara kedua ujungnya,
 * jadi garis menuju titik sementara ikut putus-putus. Segmen berurutan yang bergaya sama digabung dan berbagi titik ujung.
 */
export function styledSegments(run: { start: number; end: number }, status: readonly PointStatus[]): StyledSegment[] {
  const out: StyledSegment[] = [];
  for (let k = run.start; k < run.end; k++) {
    const a = status[k] ?? "final";
    const b = status[k + 1] ?? "final";
    const style = SEVERITY[a] >= SEVERITY[b] ? a : b;
    const last = out[out.length - 1];
    if (last && last.style === style && last.end === k) last.end = k + 1;
    else out.push({ start: k, end: k + 1, style });
  }
  return out;
}

/** Blok hari berurutan yang berstatus sama dan bukan final (untuk pita latar). */
export function statusBlocks(status: readonly PointStatus[]): { start: number; end: number; status: PointStatus }[] {
  const out: { start: number; end: number; status: PointStatus }[] = [];
  status.forEach((s, i) => {
    if (s === "final") return;
    const last = out[out.length - 1];
    if (last && last.status === s && last.end === i - 1) last.end = i;
    else out.push({ start: i, end: i, status: s });
  });
  return out;
}

const MONEY_STEPS = [1, 2, 2.5, 5, 10];
const COUNT_STEPS = [1, 2, 5, 10];

/** Langkah "bagus" (1, 2, 2,5, 5 × 10^n) paling kecil yang ≥ raw. */
export function niceStep(raw: number, steps: readonly number[] = MONEY_STEPS): number {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  if (steps === COUNT_STEPS && raw <= 1) return 1;
  const exp = Math.floor(Math.log10(raw));
  const base = 10 ** exp;
  const f = raw / base;
  const m = steps.find((s) => f <= s + 1e-9) ?? 10;
  return m * base;
}

export interface Scale {
  min: number;
  max: number;
  step: number;
  /** Nilai gridline dari bawah ke atas (ticks + 1 buah). */
  values: number[];
}

/**
 * Skala bersama untuk kedua deret (periode ini dan pembanding). Selalu memuat 0, mendukung negatif,
 * dan menghasilkan `ticks` interval sama besar.
 */
export function niceScale(values: readonly (number | null | undefined)[], format: ChartFormat = "money", ticks = 5): Scale {
  const nums = values.filter(isNum);
  const lo = Math.min(0, ...nums);
  const hi = Math.max(0, ...nums);
  const steps = format === "count" ? COUNT_STEPS : MONEY_STEPS;
  const empty = hi === lo;
  let step = empty ? (format === "money" ? 200000 : 1) : niceStep((hi - lo) / ticks, steps);
  for (let i = 0; i < 60; i++) {
    const min = lo < 0 ? Math.floor(lo / step + 1e-9) * step : 0;
    const max = min + step * ticks;
    if (max >= hi - 1e-9) {
      return { min, max, step, values: Array.from({ length: ticks + 1 }, (_, k) => min + k * step) };
    }
    step = niceStep(step * 1.0001, steps);
  }
  return { min: 0, max: step * ticks, step, values: Array.from({ length: ticks + 1 }, (_, k) => k * step) };
}

const nf = (v: number, max = 0) => v.toLocaleString("id-ID", { maximumFractionDigits: max });

/** Label sumbu: "5 jt", "0,5 jt", "0"; hitungan tanpa satuan. */
export function formatAxis(v: number, format: ChartFormat): string {
  if (v === 0) return "0";
  const sign = v < 0 ? "−" : "";
  const a = Math.abs(v);
  if (format === "ratio") return sign + nf(a, 2) + "×";
  return format === "count" ? sign + nf(a) : sign + nf(a / 1e6, 2) + " jt";
}

/** Nilai untuk tooltip dan tabel. null → "Belum ada data". */
export function formatPointValue(v: number | null, format: ChartFormat): string {
  if (v == null) return "Belum ada data";
  if (format === "ratio") return nf(v, 2) + "×";
  const r = Math.round(v);
  const sign = r < 0 ? "−" : "";
  return format === "count" ? sign + nf(Math.abs(r)) : sign + "Rp" + nf(Math.abs(r));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

/** "2026-12-15" → "15 Des". */
export function shortDate(iso: string): string {
  const [, m, d] = iso.split("-");
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? ""}`;
}

/** "2026-12-15" → "15 Des 2026". */
export function longDate(iso: string): string {
  return `${shortDate(iso)} ${iso.slice(0, 4)}`;
}

export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  const f = from.split("-").map(Number) as [number, number, number];
  const t = to.split("-").map(Number) as [number, number, number];
  return Math.round((Date.UTC(t[0], t[1] - 1, t[2]) - Date.UTC(f[0], f[1] - 1, f[2])) / 86400000);
}

export interface SeriesRow {
  date: string;
  value: number | null;
}

/** Pasangkan periode ini (from..to) dengan periode sebelumnya yang sama panjang. Tanggal tanpa data → null. */
export function buildTrendPoints(rows: readonly SeriesRow[], from: string, to: string, infoOf?: (date: string) => PointInfo | undefined): TrendPoint[] {
  const map = new Map(rows.map((r) => [r.date, r.value] as const));
  const n = daysBetween(from, to) + 1;
  const prevFrom = addDays(from, -n);
  return Array.from({ length: n }, (_, i) => {
    const date = addDays(from, i);
    const previousDate = addDays(prevFrom, i);
    const info = infoOf?.(date);
    return { date, value: map.get(date) ?? null, previousDate, previousValue: map.get(previousDate) ?? null, ...(info && info.status !== "final" ? { info } : {}) };
  });
}

/** Rentang indeks berurutan yang berisi nilai (garis diputus di data null). */
export function toRuns(values: readonly (number | null | undefined)[]): { start: number; end: number }[] {
  const runs: { start: number; end: number }[] = [];
  let start = -1;
  values.forEach((v, i) => {
    if (isNum(v)) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      runs.push({ start, end: i - 1 });
      start = -1;
    }
  });
  if (start >= 0) runs.push({ start, end: values.length - 1 });
  return runs;
}

/** Tick tanggal yang tampil untuk n titik dengan kelipatan `step`. Tick terakhir selalu tampil. */
export function visibleTicks(n: number, step: number): boolean[] {
  return Array.from({ length: n }, (_, i) => {
    if (i === n - 1) return true;
    if (i % step !== 0) return false;
    return n - 1 - i >= step / 2;
  });
}

export interface TickPlan {
  /** Tampil di desktop (>900px). */
  wide: boolean[];
  /** Tampil di ≤900px (tick minor disembunyikan). */
  narrow: boolean[];
}

export function tickPlan(n: number): TickPlan {
  const step = Math.max(1, Math.ceil(n / 12));
  return { wide: visibleTicks(n, step), narrow: visibleTicks(n, step * 2) };
}

/** Posisi vertikal titik dalam persen dari atas plot (0 = max, 100 = min). */
export function yPercent(v: number, min: number, max: number): number {
  return max === min ? 100 : ((max - v) / (max - min)) * 100;
}

/** Kelipatan tick agar label (±56 px) tidak berdempetan pada lebar plot tertentu. */
export function tickStepFor(n: number, widthPx: number, labelPx = 56): number {
  if (!(widthPx > 0)) return Math.max(1, Math.ceil(n / 12));
  return Math.max(1, Math.ceil((n * labelPx) / widthPx));
}
