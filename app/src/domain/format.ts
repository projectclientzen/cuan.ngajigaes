// Format id-ID. Uang di domain berupa integer rupiah (aman < 2^53); di API berupa string.
const ID = "id-ID";

export const num = (n: number): string => Math.round(n).toLocaleString(ID);

export function rp(n: number): string {
  const r = Math.round(n);
  return (r < 0 ? "−Rp" : "Rp") + Math.abs(r).toLocaleString(ID);
}

export function pct(v: number, digits = 1): string {
  return v.toLocaleString(ID, { minimumFractionDigits: digits, maximumFractionDigits: digits }) + "%";
}

export function mult(v: number, digits = 2): string {
  return v.toLocaleString(ID, { minimumFractionDigits: digits, maximumFractionDigits: digits }) + "×";
}

/** Ringkas jutaan: Rp3,2 jt. Di bawah 1 juta tampilkan nominal penuh. */
export function rpShort(n: number): string {
  if (Math.abs(n) < 1e6) return rp(n);
  const v = (Math.abs(n) / 1e6).toLocaleString(ID, { maximumFractionDigits: 1 });
  return (n < 0 ? "−Rp" : "Rp") + v + " jt";
}

/** Parse string uang API ("52007000") ke integer. Nilai hilang tetap null. */
export function parseMoney(s: string | null | undefined): number | null {
  if (s == null || !/^-?\d+$/.test(s)) return null;
  return Number(s);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

function wibParts(d: Date): { y: number; m: number; d: number; h: number; mi: number } {
  const p = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const get = (t: string) => Number(p.find((x) => x.type === t)?.value);
  return { y: get("year"), m: get("month"), d: get("day"), h: get("hour"), mi: get("minute") };
}

/** "15 Des 2026" (tanggal bisnis WIB). */
export function fmtDate(input: Date | string): string {
  const p = wibParts(typeof input === "string" ? new Date(input) : input);
  return `${p.d} ${MONTHS[p.m - 1]} ${p.y}`;
}

/** "15 Des 2026 · 09.30 WIB". */
export function fmtDateTime(input: Date | string): string {
  const dt = typeof input === "string" ? new Date(input) : input;
  return `${fmtDate(dt)} · ${fmtTime(dt)} WIB`;
}

/** "09.30" */
export function fmtTime(input: Date | string): string {
  const p = wibParts(typeof input === "string" ? new Date(input) : input);
  return `${String(p.h).padStart(2, "0")}.${String(p.mi).padStart(2, "0")}`;
}
