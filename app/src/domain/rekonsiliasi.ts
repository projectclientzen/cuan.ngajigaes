// Rekonsiliasi Meta 7 hari tutup (H02, U25). Murni: membandingkan angka Ads Manager yang diketik manusia (dan opsional
// ekspor CSV per iklan per hari) dengan angka tersimpan di aplikasi. Tanpa float: belanja dibandingkan sebagai desimal
// 4 digit (sama dengan numeric(20,4) di ad_insights). Aturan "selisih yang belum selesai memblokir kelulusan" ada di sini.
import { createHash } from "node:crypto";
import { addDays, eachDay, type IsoDay } from "./meta";

export const RECON_DAYS = 7;
/** Rekonsiliasi matched dianggap segar selama hari tutup terakhirnya tidak lebih lama dari ini (mengikuti cek ulang 7 hari tiap malam). */
export const RECON_FRESH_DAYS = 14;
export const RECON_MAX_LINES = 200;

export type ReconStatus = "pending_review" | "matched" | "mismatch";
export type ReconField = "spend" | "impressions" | "link_clicks";

export interface AppInsightRow {
  adExt: string;
  date: IsoDay;
  /** Desimal teks, mis. "125000" atau "125000.5". */
  spend: string;
  impressions: number | null;
  linkClicks: number | null;
}

export interface ExpectedRow {
  adExt: string;
  date: IsoDay;
  spend: string;
  impressions: number | null;
  linkClicks: number | null;
}

export interface ReconLine {
  /** total = seluruh akun pada rentang; ad_day = satu iklan pada satu hari. */
  kind: "total" | "ad_day";
  key: string;
  field: ReconField;
  /** Angka Ads Manager; null bila tidak ada pada ekspor. */
  expected: string | null;
  /** Angka aplikasi; null bila tidak tersimpan (mis. impresi null). */
  actual: string | null;
  /** actual - expected untuk nilai numerik; null bila salah satunya kosong. */
  diff: string | null;
}

export interface ReconTotals {
  spend: string;
  impressions: number;
  linkClicks: number;
}

export interface ReconInput {
  expected: ReconTotals;
  /** Ekspor per iklan per hari (opsional). */
  expectedRows: readonly ExpectedRow[] | null;
  app: readonly AppInsightRow[];
}

export interface ReconComparison {
  actual: { spend: string; impressions: number | null; linkClicks: number | null };
  lines: ReconLine[];
  /** Jumlah selisih sebenarnya; lines dipotong di RECON_MAX_LINES. */
  discrepancyCount: number;
  truncated: boolean;
  matched: boolean;
  actualHash: string;
}

const SCALE = 10_000n;

/** "125000.5" → 1255000n (satuan 1/10.000). Mengembalikan null bila format tidak valid. */
export function parseDec4(s: string): bigint | null {
  const m = /^(\d{1,16})(?:\.(\d{1,4}))?$/.exec(s.trim());
  if (!m) return null;
  return BigInt(m[1]!) * SCALE + BigInt((m[2] ?? "").padEnd(4, "0") || "0");
}

export function fmtDec4(v: bigint): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = a / SCALE;
  const frac = (a % SCALE).toString().padStart(4, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}

/** Rentang tutup tepat 7 hari: berakhir sebelum hari ini menurut zona akun. */
export function validateReconRange(from: IsoDay, to: IsoDay, today: IsoDay): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return "Tanggal harus YYYY-MM-DD.";
  if (addDays(from, RECON_DAYS - 1) !== to) return `Rentang harus tepat ${RECON_DAYS} hari berurutan.`;
  if (to >= today) return "Rentang harus berakhir sebelum hari ini menurut zona akun (hari tutup). Hari berjalan belum final.";
  return null;
}

/** Rentang bawaan: 7 hari tutup terakhir. */
export function defaultReconRange(today: IsoDay): { from: IsoDay; to: IsoDay } {
  const to = addDays(today, -1);
  return { from: addDays(to, -(RECON_DAYS - 1)), to };
}

/** Bukti hanya referensi (nama berkas, nomor tiket, hash). Tolak yang menyerupai token atau rahasia. */
export function evidenceProblem(v: string): string | null {
  const t = v.trim();
  if (t.length < 3 || t.length > 200) return "Referensi bukti 3–200 karakter.";
  if (/(EAA[A-Za-z0-9]{20,}|access_token|bearer\s|token=|secret|password|sandi|api[_-]?key)/i.test(t)) return "Referensi bukti tidak boleh memuat token, sandi atau rahasia. Tulis nama berkas atau nomor tiket saja.";
  if (/[\r\n]/.test(t)) return "Referensi bukti satu baris.";
  return null;
}

const rowKey = (adExt: string, date: string) => `${adExt}|${date}`;

/** Sidik jari kanonis baris aplikasi pada rentang. Berubah bila ada baris, nilai atau tanggal yang berbeda. */
export function appHash(app: readonly AppInsightRow[]): string {
  const lines = app
    .map((r) => `${r.adExt}|${r.date}|${fmtDec4(parseDec4(r.spend) ?? 0n)}|${r.impressions ?? "n"}|${r.linkClicks ?? "n"}`)
    .sort();
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

export function compareRecon(input: ReconInput): ReconComparison {
  const lines: ReconLine[] = [];
  let count = 0;
  const push = (l: ReconLine) => {
    count++;
    if (lines.length < RECON_MAX_LINES) lines.push(l);
  };

  let spend = 0n;
  let impressions: number | null = 0;
  let clicks: number | null = 0;
  for (const r of input.app) {
    spend += parseDec4(r.spend) ?? 0n;
    impressions = impressions === null || r.impressions === null ? null : impressions + r.impressions;
    clicks = clicks === null || r.linkClicks === null ? null : clicks + r.linkClicks;
  }
  const actual = { spend: fmtDec4(spend), impressions, linkClicks: clicks };

  const expSpend = parseDec4(input.expected.spend) ?? 0n;
  if (expSpend !== spend) push({ kind: "total", key: "akun", field: "spend", expected: fmtDec4(expSpend), actual: fmtDec4(spend), diff: fmtDec4(spend - expSpend) });
  const numField = (field: "impressions" | "link_clicks", exp: number, act: number | null) => {
    if (act === null) push({ kind: "total", key: "akun", field, expected: String(exp), actual: null, diff: null });
    else if (act !== exp) push({ kind: "total", key: "akun", field, expected: String(exp), actual: String(act), diff: String(act - exp) });
  };
  numField("impressions", input.expected.impressions, impressions);
  numField("link_clicks", input.expected.linkClicks, clicks);

  if (input.expectedRows) {
    const exp = new Map(input.expectedRows.map((r) => [rowKey(r.adExt, r.date), r]));
    const app = new Map(input.app.map((r) => [rowKey(r.adExt, r.date), r]));
    const keys = [...new Set([...exp.keys(), ...app.keys()])].sort();
    for (const k of keys) {
      const e = exp.get(k);
      const a = app.get(k);
      const eSpend = e ? (parseDec4(e.spend) ?? 0n) : 0n;
      const aSpend = a ? (parseDec4(a.spend) ?? 0n) : 0n;
      if (eSpend !== aSpend) push({ kind: "ad_day", key: k, field: "spend", expected: e ? fmtDec4(eSpend) : null, actual: a ? fmtDec4(aSpend) : null, diff: fmtDec4(aSpend - eSpend) });
      // Impresi dan klik hanya dibandingkan bila ekspor memuatnya (kolom opsional pada CSV).
      if (e && e.impressions !== null && a) {
        if (a.impressions === null) push({ kind: "ad_day", key: k, field: "impressions", expected: String(e.impressions), actual: null, diff: null });
        else if (a.impressions !== e.impressions) push({ kind: "ad_day", key: k, field: "impressions", expected: String(e.impressions), actual: String(a.impressions), diff: String(a.impressions - e.impressions) });
      }
      if (e && e.linkClicks !== null && a) {
        if (a.linkClicks === null) push({ kind: "ad_day", key: k, field: "link_clicks", expected: String(e.linkClicks), actual: null, diff: null });
        else if (a.linkClicks !== e.linkClicks) push({ kind: "ad_day", key: k, field: "link_clicks", expected: String(e.linkClicks), actual: String(a.linkClicks), diff: String(a.linkClicks - e.linkClicks) });
      }
    }
  }
  return { actual, lines, discrepancyCount: count, truncated: count > lines.length, matched: count === 0, actualHash: appHash(input.app) };
}

/** Jumlah ekspor CSV harus sama dengan angka total yang diketik; selisih berarti salah ketik atau berkas salah rentang. */
export function csvTotalsProblem(rows: readonly ExpectedRow[], expected: ReconTotals, from: IsoDay, to: IsoDay): string | null {
  const days = new Set(eachDay(from, to));
  const out = rows.find((r) => !days.has(r.date));
  if (out) return `Berkas memuat tanggal ${out.date} di luar rentang ${from} s.d. ${to}.`;
  let spend = 0n;
  for (const r of rows) spend += parseDec4(r.spend) ?? 0n;
  if (spend !== (parseDec4(expected.spend) ?? 0n)) return `Jumlah belanja berkas (${fmtDec4(spend)}) tidak sama dengan angka total yang diketik (${expected.spend}).`;
  if (rows.every((r) => r.impressions !== null)) {
    const s = rows.reduce((n, r) => n + (r.impressions ?? 0), 0);
    if (s !== expected.impressions) return `Jumlah impresi berkas (${s}) tidak sama dengan angka total yang diketik (${expected.impressions}).`;
  }
  if (rows.every((r) => r.linkClicks !== null)) {
    const s = rows.reduce((n, r) => n + (r.linkClicks ?? 0), 0);
    if (s !== expected.linkClicks) return `Jumlah klik tautan berkas (${s}) tidak sama dengan angka total yang diketik (${expected.linkClicks}).`;
  }
  return null;
}

export interface ReconFreshness {
  /** matched dan hari tutup terakhirnya masih dalam RECON_FRESH_DAYS. */
  fresh: boolean;
}

export function isReconFresh(endsOn: IsoDay, today: IsoDay): boolean {
  return endsOn >= addDays(today, -RECON_FRESH_DAYS);
}

export interface FullReportInput {
  /** Alasan tahan dari mesin (META_STALE dll.). */
  holdReasons: readonly string[];
  /** null = toko tanpa status sinkron PostgreSQL (demo): kelengkapan harian tidak diperiksa. */
  dailyComplete: boolean | null;
  recon: { status: "none" | ReconStatus; matched_fresh: boolean; data_changed: boolean };
}

/** Label "laporan lengkap" hanya bila biaya harian lengkap, saran tidak ditahan dan rekonsiliasi terakhir cocok, segar, dan datanya tidak berubah. */
export function fullReport(i: FullReportInput): { ready: boolean; reasons: string[] } {
  const reasons: string[] = [...i.holdReasons];
  if (i.dailyComplete === false) reasons.push("DAILY_INCOMPLETE");
  if (i.recon.status === "none") reasons.push("RECON_NONE");
  else if (i.recon.status === "pending_review") reasons.push("RECON_PENDING");
  else if (i.recon.status === "mismatch") reasons.push("RECON_MISMATCH");
  else if (i.recon.data_changed) reasons.push("RECON_DATA_CHANGED");
  else if (!i.recon.matched_fresh) reasons.push("RECON_STALE");
  return { ready: reasons.length === 0, reasons };
}
