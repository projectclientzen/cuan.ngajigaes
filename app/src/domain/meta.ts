// Aturan murni Meta Ads (tanpa basis data dan jaringan): zona waktu akun vs WIB, kesehatan sinkron, pembulatan.
// Rujukan: ERD 11.2–11.3, Brief Hermes bagian 5, PRD 18.

export const WIB_OFFSET_MIN = 7 * 60;
/** Usulan: sinkron 30 menit, terlambat 60 menit, cek ulang 7 hari tiap malam (dapat diatur lewat env, lihat server/meta/config). */
export const META_DEFAULTS = { intervalMinutes: 30, staleAfterMinutes: 60, recheckDays: 7, backfillDays: 30 } as const;

export type IsoDay = string;

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

/** Zona IANA valid? (tolak nama yang tidak dikenal runtime) */
export function isValidTimeZone(tz: string): boolean {
  try {
    fmt(tz);
    return true;
  } catch {
    return false;
  }
}

/** Komponen waktu dinding di zona tz untuk instan UTC `at`. */
function wall(tz: string, at: Date): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  const p = Object.fromEntries(fmt(tz).formatToParts(at).filter((x) => x.type !== "literal").map((x) => [x.type, Number(x.value)])) as Record<string, number>;
  return { y: p.year!, mo: p.month!, d: p.day!, h: p.hour!, mi: p.minute!, s: p.second! };
}

/** Selisih zona terhadap UTC dalam menit pada instan `at` (WIB = +420). */
export function tzOffsetMinutes(tz: string, at: Date): number {
  const w = wall(tz, at);
  const asUtc = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s);
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/** Tanggal kalender lokal di zona tz (YYYY-MM-DD). Dipakai untuk "hari ini" menurut akun, bukan WIB. */
export function localDate(tz: string, at: Date): IsoDay {
  const w = wall(tz, at);
  return `${String(w.y).padStart(4, "0")}-${String(w.mo).padStart(2, "0")}-${String(w.d).padStart(2, "0")}`;
}

export function addDays(day: IsoDay, n: number): IsoDay {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function daysBetween(from: IsoDay, to: IsoDay): number {
  const f = (s: string) => {
    const [y, m, d] = s.split("-").map(Number) as [number, number, number];
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((f(to) - f(from)) / 86_400_000);
}

/** Setiap tanggal inklusif dari..sampai. */
export function eachDay(from: IsoDay, to: IsoDay): IsoDay[] {
  const out: IsoDay[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Batas hari akun sama dengan WIB? Bila tidak, laporan tidak boleh digabung dengan hari WIB tanpa kebijakan konversi (ERD 11.2). */
export function boundaryMatchesWib(tz: string, at: Date): boolean {
  return isValidTimeZone(tz) && tzOffsetMinutes(tz, at) === WIB_OFFSET_MIN;
}

/** Uang sumber (string desimal) -> rupiah bulat. Pembulatan setengah ke atas, dilakukan SETELAH agregasi. */
export function roundIdr(v: number): number {
  return Math.round(v); // nominal laporan tidak negatif, jadi Math.round = setengah ke atas
}

/** Nominal desimal → satuan 1/10000 (BigInt) agar tanpa galat floating point. Menolak format selain digit[.hingga 4 desimal]. */
export function scaledDecimal(v: string | number): bigint {
  const s = typeof v === "number" ? v.toFixed(4) : v;
  const m = /^(-?)(\d+)(?:\.(\d{0,4}))?$/.exec(s.trim());
  if (!m) throw new Error(`Nominal tidak valid: ${s}`);
  const n = BigInt(m[2]!) * 10_000n + BigInt((m[3] ?? "").padEnd(4, "0"));
  return m[1] === "-" ? -n : n;
}

/** Jumlahkan nominal desimal, kembalikan string desimal tanpa pembulatan (maks 4 desimal). */
export function sumDecimal(values: readonly (string | number)[]): string {
  let scaled = 0n;
  for (const v of values) scaled += scaledDecimal(v);
  const sign = scaled < 0n ? "-" : "";
  const abs = scaled < 0n ? -scaled : scaled;
  const int = abs / 10_000n;
  const frac = (abs % 10_000n).toString().padStart(4, "0").replace(/0+$/, "");
  return sign + int.toString() + (frac ? "." + frac : "");
}

/** Nominal sama sampai presisi sumber (maks 4 desimal). */
export function decimalsEqual(a: string | number, b: string | number): boolean {
  return scaledDecimal(a) === scaledDecimal(b);
}

/** Jumlahkan nominal desimal dalam satuan 1/10000 agar tanpa galat floating point, lalu bulatkan sekali. */
export function sumDecimalToIdr(values: readonly (string | number)[]): number {
  const scaled = values.reduce((s, v) => s + scaledDecimal(v), 0n);
  const q = scaled / 10_000n;
  const r = scaled % 10_000n;
  return Number(r * 2n >= 10_000n ? q + 1n : q);
}

// ---------- kesehatan ----------

export type MetaHealthState = "live" | "stale" | "error" | "pending_validation";

export interface MetaAccountSnapshot {
  accountExt: string;
  currency: string;
  timezoneName: string;
  enabled: boolean;
  status: "pending_validation" | "ok" | "access_error" | "disabled";
  lastCompleteAt: Date | null;
  lastPeriodCompleteAt: Date | null;
  lastAttemptStatus: "succeeded" | "partial" | "failed" | null;
  lastPeriodStatus: "succeeded" | "partial" | "failed" | null;
  /** Jendela terbaru berstatus partial/failed yang belum disusul jendela harian lengkap yang lebih baru. */
  openProblem: boolean;
}

export interface MetaHealth {
  state: MetaHealthState;
  /** Waktu laporan harian lengkap terakhir (paling lama di antara akun). */
  lastCompleteAt: Date | null;
  /** Alasan mesin (mis. META_STALE). Kosong bila sehat. */
  reasons: string[];
  /** Saran iklan ditahan seluruhnya (akses gagal, parsial, terlambat, akun tak sebanding). */
  holdRecommendations: boolean;
  /** Hanya penilaian fatigue yang ditahan (reach/frequency gagal). */
  holdFatigue: boolean;
  /** Biaya iklan belum lengkap: laba ditandai sementara. */
  provisionalCost: boolean;
  /** Akun yang tidak digabung (mata uang bukan IDR atau batas hari bukan WIB). */
  incomparableAccounts: string[];
}

export function computeMetaHealth(accounts: readonly MetaAccountSnapshot[], now: Date, staleAfterMinutes: number = META_DEFAULTS.staleAfterMinutes): MetaHealth {
  const usable = accounts.filter((a) => a.enabled && a.status !== "disabled");
  if (usable.length === 0) {
    return { state: "pending_validation", lastCompleteAt: null, reasons: ["META_NOT_CONFIGURED"], holdRecommendations: true, holdFatigue: false, provisionalCost: true, incomparableAccounts: [] };
  }
  const reasons = new Set<string>();
  const incomparable: string[] = [];
  let holdFatigue = false;
  let oldest: Date | null = null;
  let anyNeverComplete = false;
  let accessError = false;
  for (const a of usable) {
    if (a.currency !== "IDR" || !boundaryMatchesWib(a.timezoneName, now)) {
      incomparable.push(a.accountExt);
      reasons.add("META_ACCOUNT_INCOMPARABLE");
      continue;
    }
    if (a.status === "access_error") {
      accessError = true;
      reasons.add("META_ACCESS_ERROR");
    }
    if (a.status === "pending_validation" || !a.lastCompleteAt) anyNeverComplete = true;
    if (a.lastCompleteAt && (!oldest || a.lastCompleteAt < oldest)) oldest = a.lastCompleteAt;
    if (a.openProblem || a.lastAttemptStatus === "partial" || a.lastAttemptStatus === "failed") reasons.add("META_PARTIAL");
    if (a.lastCompleteAt && now.getTime() - a.lastCompleteAt.getTime() > staleAfterMinutes * 60_000) reasons.add("META_STALE");
    // Kegagalan reach saja: hanya fatigue yang ditahan.
    if (a.lastPeriodStatus === "failed" || a.lastPeriodStatus === "partial" || !a.lastPeriodCompleteAt) holdFatigue = true;
  }
  if (anyNeverComplete) reasons.add("META_NOT_SYNCED");
  const hold = reasons.size > 0;
  if (holdFatigue) reasons.add("META_REACH_UNAVAILABLE");
  const state: MetaHealthState = accessError ? "error" : reasons.has("META_NOT_SYNCED") && !oldest ? "pending_validation" : hold ? "stale" : "live";
  return {
    state,
    lastCompleteAt: oldest,
    reasons: [...reasons],
    holdRecommendations: hold,
    holdFatigue,
    // Biaya belum lengkap: stale, parsial, error, belum pernah sinkron atau akun tak sebanding.
    provisionalCost: hold,
    incomparableAccounts: incomparable,
  };
}
