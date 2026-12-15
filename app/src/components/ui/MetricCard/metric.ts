import type { BadgeTone } from "../StatusBadge/status";

/** Persen perubahan. null bila salah satu nilai hilang atau pembanding 0 (tidak sebanding). */
export function changePct(current: number | null | undefined, previous: number | null | undefined): number | null {
  if (current == null || previous == null || !Number.isFinite(current) || !Number.isFinite(previous)) return null;
  if (previous === 0) return null;
  return ((current - previous) / Math.abs(previous)) * 100;
}

export type MetricKind = "benefit" | "cost";

export interface ChangeView {
  direction: "up" | "down" | "flat";
  tone: BadgeTone;
  /** Besaran tanpa tanda, mis. "24,8%". */
  text: string;
  /** Kata kerja untuk pembaca layar: "naik", "turun", "tidak berubah". */
  verb: string;
}

/** Warna: kenaikan hijau hanya untuk metrik menguntungkan; kenaikan belanja kuning. */
export function changeView(pct: number, kind: MetricKind = "benefit"): ChangeView {
  const rounded = Math.round(Math.abs(pct) * 10) / 10;
  const text = rounded.toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + "%";
  if (rounded === 0) return { direction: "flat", tone: "gray", text, verb: "tidak berubah" };
  const up = pct > 0;
  let tone: BadgeTone;
  if (kind === "cost") tone = up ? "amber" : "gray";
  else tone = up ? "green" : "red";
  return {
    direction: up ? "up" : "down",
    tone,
    text,
    verb: up ? "naik" : "turun",
  };
}

/** Pilih ukuran huruf nilai agar nominal panjang tetap utuh. */
export function valueSize(text: string): "md" | "sm" | "xs" {
  if (text.length <= 14) return "md";
  if (text.length <= 17) return "sm";
  return "xs";
}
