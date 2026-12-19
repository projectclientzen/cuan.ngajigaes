// Klien HTTP Meta Graph (Insights) untuk mode live. TERKUNCI dan MENUNGGU VALIDASI Hermes:
//  - tidak dapat dibuat bila konektor mati (CONNECTORS_ENABLED=false, selalu begitu di demo/test),
//  - hanya metode GET ke graph.facebook.com, token hanya di header Authorization (bukan URL),
//  - URL paginasi dari Meta tidak pernah disimpan; hanya kursor `after` yang dikirim ulang sebagai parameter,
//  - bentuk respons dan nama field belum dicocokkan dengan akun nyata (lihat BRIEF-HERMES-META-ADS.md bagian 4).
// Tidak dipanggil oleh tes mana pun terhadap jaringan: tes memakai fetchImpl palsu.
import type { Env } from "../env";
import { resolveSecret } from "../secrets";
import { ConnectorDisabledError, MetaAccessError, MetaError, MetaRateLimitError } from "./errors";
import type { DailyQuery, MetaAccountIdentity, MetaDailyRow, MetaPeriodRow, MetaReadClient, PeriodQuery } from "./source";

export interface HttpMetaOptions {
  /** Versi Graph API yang dikunci eksplisit, mis. dari META_GRAPH_VERSION. Wajib. */
  version: string;
  token: string;
  /** Daftar ID akun yang diizinkan (META_AD_ACCOUNT_IDS). Akun lain ditolak sebelum ada permintaan. */
  allowedAccounts: readonly string[];
  /** Wajib true; diturunkan dari env.connectorsEnabled. */
  enabled: boolean;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const BASE = "https://graph.facebook.com";
const DAILY_FIELDS = "account_id,campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,date_start,date_stop,spend,impressions,inline_link_clicks";

const numOrNull = (v: unknown): number | null => (v === undefined || v === null || v === "" ? null : Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : null);

/**
 * Meta mengirim frequency dengan presisi 5–6 desimal (mis. "1.11617", "1.141288"), sedangkan kolom
 * ad_period_metrics.frequency bertipe numeric(10,4) dan validator hanya menerima ≤4 desimal.
 * Normalisasi di sisi baca (pembulatan 4 desimal) — terbukti dari respons nyata 2026-12-19.
 */
export const freqOrNull = (v: unknown): string | null => {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return n.toFixed(4);
};

export class HttpMetaReadClient implements MetaReadClient {
  private readonly f: typeof fetch;
  constructor(private readonly o: HttpMetaOptions) {
    if (!o.enabled) throw new ConnectorDisabledError();
    const base = o.baseUrl ?? BASE;
    if (!/^https:\/\//.test(base)) throw new ConnectorDisabledError("Basis URL Meta harus https.");
    if (!/^v\d+\.\d+$/.test(o.version)) throw new ConnectorDisabledError("Versi Graph API wajib dikunci (mis. v21.0).");
    if (!o.token) throw new ConnectorDisabledError("Token Meta belum tersedia di referensi rahasia server.");
    this.f = o.fetchImpl ?? fetch;
  }

  private assertAllowed(accountExt: string): void {
    if (!/^\d+$/.test(accountExt) || !this.o.allowedAccounts.includes(accountExt)) throw new MetaAccessError("Akun di luar cakupan yang diizinkan.");
  }

  /** GET saja. Parameter menjadi query string; token tidak pernah masuk URL. */
  private async get(path: string, params: Record<string, string | number | undefined>): Promise<Record<string, unknown>> {
    const u = new URL(`/${this.o.version}/${path}`, this.o.baseUrl ?? BASE);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, String(v));
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.o.timeoutMs ?? 30_000);
    try {
      const r = await this.f(u, { method: "GET", headers: { Authorization: `Bearer ${this.o.token}`, Accept: "application/json" }, redirect: "error", signal: ctl.signal });
      if (r.status === 401 || r.status === 403) throw new MetaAccessError();
      if (r.status === 429) {
        const ra = Number(r.headers.get("retry-after"));
        throw new MetaRateLimitError(Number.isFinite(ra) && ra > 0 ? ra * 1000 : null);
      }
      if (!r.ok) throw new MetaError("PAGE_FAILED", `Meta membalas status ${r.status}.`);
      return (await r.json()) as Record<string, unknown>;
    } catch (e) {
      if (e instanceof MetaError) throw e;
      throw new MetaError("TIMEOUT", "Permintaan ke Meta gagal atau melewati batas waktu.");
    } finally {
      clearTimeout(timer);
    }
  }

  async getAccountIdentity(accountExt: string): Promise<MetaAccountIdentity> {
    this.assertAllowed(accountExt);
    const b = await this.get(`act_${accountExt}`, { fields: "id,account_id,name,currency,timezone_name" });
    return { accountExt: String(b.account_id ?? ""), name: String(b.name ?? ""), currency: String(b.currency ?? ""), timezoneName: String(b.timezone_name ?? "") };
  }

  async listDailyInsights(q: DailyQuery) {
    this.assertAllowed(q.accountExt);
    // MENUNGGU VALIDASI: nama field dan paginasi `paging.cursors.after` belum dicocokkan dengan akun nyata.
    const b = await this.get(`act_${q.accountExt}/insights`, {
      level: "ad",
      time_increment: 1,
      time_range: JSON.stringify({ since: q.since, until: q.until }),
      fields: DAILY_FIELDS,
      limit: q.limit,
      after: q.cursor ?? undefined,
    });
    const data = (Array.isArray(b.data) ? b.data : []) as Record<string, unknown>[];
    const rows: MetaDailyRow[] = data.map((x) => ({
      campaignExt: String(x.campaign_id ?? ""),
      campaignName: String(x.campaign_name ?? ""),
      adsetExt: String(x.adset_id ?? ""),
      adsetName: String(x.adset_name ?? ""),
      adExt: String(x.ad_id ?? ""),
      adName: String(x.ad_name ?? ""),
      date: String(x.date_start ?? ""),
      spend: String(x.spend ?? ""),
      impressions: numOrNull(x.impressions),
      linkClicks: numOrNull(x.inline_link_clicks),
      currency: "", // diisi pemanggil dari identitas akun yang sudah divalidasi
    }));
    const paging = b.paging as { cursors?: { after?: string }; next?: string } | undefined;
    return { rows, nextCursor: paging?.next ? (paging.cursors?.after ?? null) : null };
  }

  async listPeriodMetrics(q: PeriodQuery) {
    this.assertAllowed(q.accountExt);
    const idField = { account: "account_id", campaign: "campaign_id", adset: "adset_id", ad: "ad_id" }[q.level];
    const b = await this.get(`act_${q.accountExt}/insights`, {
      level: q.level,
      time_increment: "all_days",
      time_range: JSON.stringify({ since: q.since, until: q.until }),
      fields: `${idField},reach,frequency`,
      limit: q.limit,
      after: q.cursor ?? undefined,
    });
    const data = (Array.isArray(b.data) ? b.data : []) as Record<string, unknown>[];
    const rows: MetaPeriodRow[] = data.map((x) => ({
      level: q.level,
      entityExt: String(x[idField] ?? ""),
      reach: numOrNull(x.reach),
      frequency: freqOrNull(x.frequency),
    }));
    const paging = b.paging as { cursors?: { after?: string }; next?: string } | undefined;
    return { rows, nextCursor: paging?.next ? (paging.cursors?.after ?? null) : null };
  }
}

export interface MetaConnectionForClient {
  id: string;
  mode: "simulation" | "live";
  secret_ref: string | null;
  capabilities: Record<string, unknown>;
}

/** Klien per koneksi. Simulasi selalu sumber sintetis; live hanya bila konektor diaktifkan, berreferensi rahasia dan berversi terkunci. */
export function createMetaClientForConnection(
  conn: MetaConnectionForClient,
  env: Pick<Env, "mode" | "connectorsEnabled">,
  simulation: () => MetaReadClient,
  opts: { version?: string; allowedAccounts?: readonly string[]; fetchImpl?: typeof fetch } = {},
): MetaReadClient {
  if (env.mode === "demo") throw new ConnectorDisabledError("Mode demo tidak memakai Meta.");
  if (conn.mode === "simulation") return simulation();
  if (env.mode !== "live" || !env.connectorsEnabled) throw new ConnectorDisabledError();
  return new HttpMetaReadClient({
    version: opts.version ?? (typeof conn.capabilities.graph_version === "string" ? conn.capabilities.graph_version : process.env.META_GRAPH_VERSION ?? ""),
    token: resolveSecret(conn.secret_ref) ?? "",
    allowedAccounts: opts.allowedAccounts ?? (process.env.META_AD_ACCOUNT_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    enabled: true,
    fetchImpl: opts.fetchImpl,
  });
}
