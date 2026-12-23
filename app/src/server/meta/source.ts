// Sumber baca Meta Ads Insights. Hanya GET/baca; tidak ada operasi yang mengubah iklan.
//  - FakeMetaSource: sumber sintetis di memori (uji dan simulasi). Tanpa jaringan.
//  - HttpMetaReadClient (http-client.ts): implementasi live, TERKUNCI dan MENUNGGU VALIDASI Hermes.
import { MetaAccessError, MetaError, MetaRateLimitError } from "./errors";

export interface MetaAccountIdentity {
  /** Digit ID akun tanpa awalan act_. */
  accountExt: string;
  name: string;
  currency: string;
  timezoneName: string;
}

export interface MetaDailyRow {
  campaignExt: string;
  campaignName: string;
  adsetExt: string;
  adsetName: string;
  adExt: string;
  adName: string;
  /** Tanggal lokal akun (date_start = date_stop). */
  date: string;
  /** Desimal sebagai string (presisi sumber), mis. "203000" atau "27.5". */
  spend: string;
  impressions: number | null;
  linkClicks: number | null;
  /** Pembelian menurut Meta (atribusi). Kosong/null = tidak diambil; klien live belum memintanya (menunggu validasi). */
  purchases?: number | null;
  purchaseValue?: string | null;
  currency: string;
}

export type MetaLevel = "account" | "campaign" | "adset" | "ad";

export interface MetaPeriodRow {
  level: MetaLevel;
  /** ID entitas pada tingkat tsb; untuk account = ID akun tanpa act_. */
  entityExt: string;
  reach: number | null;
  frequency: string | null;
}

export interface DailyQuery {
  accountExt: string;
  since: string;
  until: string;
  cursor: string | null;
  limit: number;
}
export interface PeriodQuery {
  accountExt: string;
  level: MetaLevel;
  since: string;
  until: string;
  cursor: string | null;
  limit: number;
}

export interface MetaReadClient {
  getAccountIdentity(accountExt: string): Promise<MetaAccountIdentity>;
  listDailyInsights(q: DailyQuery): Promise<{ rows: MetaDailyRow[]; nextCursor: string | null }>;
  listPeriodMetrics(q: PeriodQuery): Promise<{ rows: MetaPeriodRow[]; nextCursor: string | null }>;
}

/** Sumber sintetis. Kursor = indeks. Mendukung penyuntikan kegagalan untuk H05, U25. */
export class FakeMetaSource implements MetaReadClient {
  private identities = new Map<string, MetaAccountIdentity>();
  private daily = new Map<string, Map<string, MetaDailyRow>>(); // accountExt -> "adExt|date" -> row
  private period = new Map<string, MetaPeriodRow[]>(); // accountExt|level|since|until -> rows
  readonly calls = { identity: 0, daily: 0, period: 0 };
  /** Halaman harian ke-N (0-based) dan seterusnya melempar PAGE_FAILED. */
  failDailyFromPage: number | null = null;
  /** Token dicabut / akun di luar cakupan: semua panggilan melempar MetaAccessError. */
  revoked = false;
  /** Lemparkan RATE_LIMITED sebanyak ini pada panggilan harian berikutnya. */
  rateLimitCount = 0;
  /** Kursor tidak pernah habis (uji perlindungan loop). */
  loopCursor = false;
  failPeriod = false;
  /** Akun yang boleh dibaca; null = semua yang terdaftar. */
  allowed: Set<string> | null = null;

  setIdentity(i: MetaAccountIdentity): this {
    this.identities.set(i.accountExt, { ...i });
    return this;
  }
  /** Tambah atau ganti baris harian (kunci: iklan + tanggal). */
  putDaily(accountExt: string, rows: readonly MetaDailyRow[]): this {
    const m = this.daily.get(accountExt) ?? new Map<string, MetaDailyRow>();
    for (const r of rows) m.set(`${r.adExt}|${r.date}`, { ...r });
    this.daily.set(accountExt, m);
    return this;
  }
  /** Koreksi nominal satu baris (uji H04). */
  correct(accountExt: string, adExt: string, date: string, spend: string): void {
    const r = this.daily.get(accountExt)?.get(`${adExt}|${date}`);
    if (!r) throw new Error("Baris sintetis tidak ada.");
    r.spend = spend;
  }
  removeDaily(accountExt: string, adExt: string, date: string): void {
    this.daily.get(accountExt)?.delete(`${adExt}|${date}`);
  }
  putPeriod(accountExt: string, level: MetaLevel, since: string, until: string, rows: readonly MetaPeriodRow[]): this {
    this.period.set(`${accountExt}|${level}|${since}|${until}`, rows.map((r) => ({ ...r })));
    return this;
  }
  /** Sumber sintetis ini punya data/identitas untuk akun tsb? (penjadwal tidak memicu akun yang tidak dikenal) */
  knows(accountExt: string): boolean {
    return this.identities.has(accountExt) || this.daily.has(accountExt);
  }
  dailyCount(accountExt: string): number {
    return this.daily.get(accountExt)?.size ?? 0;
  }

  private guard(accountExt: string): void {
    if (this.revoked) throw new MetaAccessError();
    if (this.allowed && !this.allowed.has(accountExt)) throw new MetaAccessError("Akun di luar cakupan yang diizinkan.");
    if (!this.identities.has(accountExt) && !this.daily.has(accountExt)) throw new MetaAccessError("Akun tidak dikenal oleh sumber.");
  }

  async getAccountIdentity(accountExt: string): Promise<MetaAccountIdentity> {
    this.calls.identity++;
    this.guard(accountExt);
    const i = this.identities.get(accountExt);
    if (!i) throw new MetaAccessError("Identitas akun tidak tersedia.");
    return { ...i };
  }

  async listDailyInsights(q: DailyQuery) {
    this.calls.daily++;
    this.guard(q.accountExt);
    if (this.rateLimitCount > 0) {
      this.rateLimitCount--;
      throw new MetaRateLimitError(1);
    }
    const looping = q.cursor === "loop";
    const start = q.cursor && !looping ? Number(q.cursor) : 0;
    const page = Math.floor(start / q.limit);
    if (this.failDailyFromPage !== null && page >= this.failDailyFromPage) throw new MetaError("PAGE_FAILED", "Halaman gagal diambil (sintetis).");
    const all = [...(this.daily.get(q.accountExt)?.values() ?? [])]
      .filter((r) => r.date >= q.since && r.date <= q.until)
      .sort((a, b) => a.date.localeCompare(b.date) || a.adExt.localeCompare(b.adExt));
    const rows = looping ? [] : all.slice(start, start + q.limit).map((r) => ({ ...r }));
    // loopCursor: sumber tidak pernah selesai dan mengulang kursor yang sama.
    const next = this.loopCursor ? "loop" : start + q.limit < all.length ? String(start + q.limit) : null;
    return { rows, nextCursor: next };
  }

  async listPeriodMetrics(q: PeriodQuery) {
    this.calls.period++;
    this.guard(q.accountExt);
    if (this.failPeriod) throw new MetaError("PAGE_FAILED", "Laporan periode gagal (sintetis).");
    const all = this.period.get(`${q.accountExt}|${q.level}|${q.since}|${q.until}`) ?? [];
    const start = q.cursor ? Number(q.cursor) : 0;
    const rows = all.slice(start, start + q.limit).map((r) => ({ ...r }));
    return { rows, nextCursor: start + q.limit < all.length ? String(start + q.limit) : null };
  }
}

/** Sumber sintetis bersama proses ini untuk koneksi simulasi (kosong sampai diisi uji atau skrip). */
const g = globalThis as { __ngMetaSimSource?: FakeMetaSource };
export function simulationMetaSource(): FakeMetaSource {
  return (g.__ngMetaSimSource ??= new FakeMetaSource());
}
