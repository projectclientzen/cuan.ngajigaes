// Bulan bisnis berjalan (WIB) dan hari selesai. Dipisah dari targets.ts agar rencana (plans.ts) dan laporan
// keuangan memakai definisi yang sama tanpa impor melingkar.
import { wibDate } from "@/domain/metrics";
import { daysInMonth } from "@/domain/target";

export interface MonthWindow {
  /** "2026-12" */
  id: string;
  /** Hari pertama, "2026-12-01". */
  start: string;
  /** Hari terakhir kalender, "2026-12-31". */
  end: string;
  /** Tanggal hari selesai terakhir dalam bulan (hari ini bila bulan berjalan). */
  closed: string;
  daysInMonth: number;
  /** Hari yang sudah selesai: 0 bila bulan belum mulai, daysInMonth bila bulan sudah berakhir. */
  daysClosed: number;
}

export const isMonthId = (s: unknown): s is string => typeof s === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

/** Jendela bulan `id` terhadap waktu `now`. Bulan lalu = final, bulan depan = belum ada hari selesai. */
export function monthWindow(id: string, now: Date): MonthWindow {
  const [y, m] = id.split("-").map(Number) as [number, number];
  const n = daysInMonth(y, m);
  const cur = currentMonth(now);
  const closedDays = id < cur.id ? n : id > cur.id ? 0 : cur.daysClosed;
  const pad = (v: number) => String(v).padStart(2, "0");
  return {
    id,
    start: `${y}-${pad(m)}-01`,
    end: `${y}-${pad(m)}-${pad(n)}`,
    closed: `${y}-${pad(m)}-${pad(Math.max(closedDays, 1))}`,
    daysInMonth: n,
    daysClosed: closedDays,
  };
}

/** Bulan berjalan dan hari selesai. Pada demo, hari ini (15 Des 23.59 WIB) dihitung sebagai hari yang sudah ditutup. */
export function currentMonth(now: Date) {
  const closed = wibDate(now);
  const [y, m, d] = closed.split("-").map(Number) as [number, number, number];
  return { id: `${y}-${String(m).padStart(2, "0")}`, start: `${y}-${String(m).padStart(2, "0")}-01`, closed, daysInMonth: daysInMonth(y, m), daysClosed: d };
}
