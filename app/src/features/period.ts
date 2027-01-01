import { dataWindow, dateToDay, defaultPeriod, liveToday, MAX_RANGE_DAYS } from "@/domain/metrics";

export interface Preset {
  label: string;
  from: string;
  to: string;
}

const DEMO_PRESETS: readonly Preset[] = [
  { label: "1 – 15 Des 2026", from: "2026-12-01", to: "2026-12-15" },
  { label: "9 – 15 Des 2026", from: "2026-12-09", to: "2026-12-15" },
  { label: "15 Des 2026", from: "2026-12-15", to: "2026-12-15" },
];

export function presets(): readonly Preset[] {
  const today = liveToday();
  if (!today) return DEMO_PRESETS;
  const lastMonthEnd = addDaysIso(`${today.slice(0, 7)}-01`, -1);
  return [
    { label: "Bulan ini", ...defaultPeriod() },
    { label: "7 hari terakhir", from: addDaysIso(today, -6), to: today },
    { label: "30 hari terakhir", from: addDaysIso(today, -29), to: today },
    { label: "Bulan lalu", from: `${lastMonthEnd.slice(0, 7)}-01`, to: lastMonthEnd },
    { label: "Hari ini", from: today, to: today },
  ];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const ISO = /^\d{4}-\d{2}-\d{2}$/;

const part = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return { y, m, d };
};

/** "1 – 15 Des 2026", "15 Des 2026", "28 Nov – 3 Des 2026", atau "28 Des 2026 – 3 Jan 2027". */
export function periodLabel(from: string, to: string): string {
  const hit = presets().find((p) => p.from === from && p.to === to);
  if (hit) return hit.label;
  const a = part(from);
  const b = part(to);
  if (from === to) return `${a.d} ${MONTHS[a.m - 1]} ${a.y}`;
  if (a.y === b.y && a.m === b.m) return `${a.d} – ${b.d} ${MONTHS[b.m - 1]} ${b.y}`;
  return `${a.d} ${MONTHS[a.m - 1]}${a.y === b.y ? "" : ` ${a.y}`} – ${b.d} ${MONTHS[b.m - 1]} ${b.y}`;
}

/** Pesan galat rentang pilihan sendiri; null bila sah. Batasnya sama dengan resolvePeriod di server. */
export function rangeError(from: string, to: string): string | null {
  if (!ISO.test(from) || !ISO.test(to)) return "Isi tanggal Dari dan Sampai.";
  if (from > to) return "Tanggal Dari tidak boleh setelah tanggal Sampai.";
  const { first, last } = dataWindow();
  if (to > last) return liveToday() ? `Tanggal tidak boleh melewati hari ini (${longDateLabel(last)}).` : `Data hanya sampai ${longDateLabel(last)}.`;
  if (from < first) return `Data tersedia mulai ${longDateLabel(first)}.`;
  if (dateToDay(to) - dateToDay(from) + 1 > MAX_RANGE_DAYS) return `Rentang paling panjang ${MAX_RANGE_DAYS} hari.`;
  return null;
}

/** Periode dari URL; tidak valid → defaultPeriod(). */
export function readPeriod(sp: { get(name: string): string | null }): { from: string; to: string } {
  const from = sp.get("from");
  const to = sp.get("to");
  if (from && to && ISO.test(from) && ISO.test(to) && from <= to) return { from, to };
  return defaultPeriod();
}

/** Bangun query string dari objek; nilai kosong dibuang. */
export function qs(params: Record<string, string | number | null | undefined>): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : "";
}

/** "2026-12-15" → "15 Des". */
export function shortDateLabel(iso: string): string {
  const { d, m } = part(iso);
  return `${d} ${MONTHS[m - 1]}`;
}

/** "2026-12-15" → "15 Des 2026". */
export function longDateLabel(iso: string): string {
  const { d, m, y } = part(iso);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** Tambah hari pada tanggal bisnis "YYYY-MM-DD". */
export function addDaysIso(iso: string, days: number): string {
  const { y, m, d } = part(iso);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
