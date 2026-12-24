// "API baca Scalev" untuk detail order, rekonsiliasi dan backfill.
//  - FakeScalevSource: sumber sintetis di memori (uji dan simulasi). Tidak ada jaringan.
//  - HttpScalevReadClient: implementasi HTTP untuk live. TERKUNCI: hanya dapat dibuat bila connectorsEnabled
//    (env CONNECTORS_ENABLED, yang selalu false di demo/test) dan koneksi live berrahasia. Endpoint dan bentuk
//    respons MENUNGGU VALIDASI (lihat KONTRAK.md). Tidak dipanggil oleh tes mana pun.
import type { Env } from "../env";
import { resolveSecret } from "../secrets";
import { ConnectorDisabledError, DetailUnavailableError, scrub } from "./errors";
import { attributionKeys, normalizeOrderData, parseAttribution } from "./payload";
import type { OrderSnapshot, SnapshotAttribution } from "./types";

export interface ScalevOrderListItem {
  externalId: string;
  updatedAt: Date;
  paymentStatus: string | null;
  /** UTM bila daftar memuatnya (belum terbukti ada di detail). */
  attribution?: SnapshotAttribution | null;
  attributionKeys?: string[];
}

export interface ListOrdersQuery {
  updatedSince: Date | null;
  updatedUntil?: Date | null;
  cursor: string | null;
  limit: number;
}

export interface ScalevReadClient {
  listOrders(q: ListOrdersQuery): Promise<{ items: ScalevOrderListItem[]; nextCursor: string | null }>;
  /** Detail lengkap order, atau null bila tidak ada di sumber. */
  getOrder(externalId: string): Promise<OrderSnapshot | null>;
}

/** Sumber sintetis. Urutan daftar: (updatedAt, externalId) naik; kursor = indeks. */
export class FakeScalevSource implements ScalevReadClient {
  private orders = new Map<string, OrderSnapshot>();
  readonly calls = { list: 0, get: 0 };
  /** Bila diisi, listOrders melempar setelah sekian halaman (uji kegagalan di tengah). */
  failListAfterPages: number | null = null;
  /** ID yang membuat getOrder melempar (uji kegagalan per order). */
  failGetFor = new Set<string>();
  private pagesServed = 0;

  put(order: OrderSnapshot): this {
    if (!order.updatedAt) throw new Error("Snapshot sumber sintetis wajib punya updatedAt.");
    this.orders.set(order.externalId, structuredClone(order));
    return this;
  }
  remove(externalId: string): void {
    this.orders.delete(externalId);
  }
  size(): number {
    return this.orders.size;
  }

  async listOrders(q: ListOrdersQuery) {
    this.calls.list++;
    if (this.failListAfterPages !== null && this.pagesServed >= this.failListAfterPages) throw new Error("Sumber sintetis gagal (uji).");
    const all = [...this.orders.values()]
      .filter((o) => (!q.updatedSince || o.updatedAt! >= q.updatedSince) && (!q.updatedUntil || o.updatedAt! <= q.updatedUntil))
      .sort((a, b) => a.updatedAt!.getTime() - b.updatedAt!.getTime() || a.externalId.localeCompare(b.externalId));
    const start = q.cursor ? Number(q.cursor) : 0;
    const page = all.slice(start, start + q.limit);
    this.pagesServed++;
    const next = start + q.limit < all.length ? String(start + q.limit) : null;
    return {
      items: page.map((o) => ({ externalId: o.externalId, updatedAt: o.updatedAt!, paymentStatus: o.paymentStatus })),
      nextCursor: next,
    };
  }

  async getOrder(externalId: string) {
    this.calls.get++;
    if (this.failGetFor.has(externalId)) throw new Error("Sumber sintetis gagal untuk order ini (uji).");
    const o = this.orders.get(externalId);
    return o ? structuredClone(o) : null;
  }
}

/** Sumber sintetis bersama proses ini untuk koneksi simulasi (kosong sampai diisi uji/skrip). */
const g = globalThis as { __ngScalevSimSource?: FakeScalevSource };
export function simulationSource(): FakeScalevSource {
  return (g.__ngScalevSimSource ??= new FakeScalevSource());
}

export interface HttpClientOptions {
  baseUrl: string;
  apiKey: string;
  /** Wajib true; diturunkan dari env.connectorsEnabled. */
  enabled: boolean;
  fetchImpl?: typeof fetch;
}

/** Pola `store_id` pada OpenAPI Scalev GET /v3/products. */
export const STORE_ID_RE = /^(?:[1-9][0-9]*|store_[A-Za-z0-9]+)(,(?:[1-9][0-9]*|store_[A-Za-z0-9]+))*$/;

/**
 * Ringkasan badan galat untuk diagnosis: hanya kunci galat/pesan yang dikenal, nilai dikutip disamarkan, maks 200 karakter.
 * Nilai kunci lain tidak pernah disalin (bisa data pelanggan).
 */
function ringkasGalat(text: string, apiKey: string): string {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return `badan bukan JSON, ${text.length} karakter`;
  }
  const bagian: string[] = [];
  const ambil = (v: unknown, label: string, depth: number) => {
    if (typeof v === "string" || typeof v === "number") bagian.push(`${label}=${v}`);
    else if (v && typeof v === "object" && depth < 3)
      for (const [k, x] of Object.entries(v)) ambil(x, Array.isArray(v) ? label : `${label}.${k}`, depth + 1);
  };
  const o = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  for (const k of ["code", "error", "message", "detail", "errors"]) ambil(o[k], k, 0);
  const isi = bagian.length ? bagian.join("; ") : `kunci: ${Object.keys(o).join(", ") || "-"}`;
  return scrub(isi.split(apiKey).join("<token>").replace(/(["'`])(?:(?!\1).)*\1/g, "<nilai>")).slice(0, 200);
}

const API_HOST = "api.scalev.com";

/** Host persis (tanpa port, tanpa userinfo): kunci API tidak boleh keluar ke tujuan lain. */
const isScalevUrl = (v: string): boolean => {
  const u = URL.canParse(v) ? new URL(v) : null;
  return !!u && u.protocol === "https:" && u.host === API_HOST && !u.username && !u.password;
};

export class HttpScalevReadClient implements ScalevReadClient {
  private readonly f: typeof fetch;
  constructor(private readonly o: HttpClientOptions) {
    if (!o.enabled) throw new ConnectorDisabledError("Konektor Scalev terkunci (CONNECTORS_ENABLED=false).");
    if (!/^https:\/\//.test(o.baseUrl)) throw new ConnectorDisabledError("Basis URL API Scalev harus https.");
    if (!o.apiKey) throw new ConnectorDisabledError("API key Scalev belum tersedia.");
    // fetchImpl hanya datang dari kode (uji dengan sumber tiruan); jaringan nyata terkunci ke host Scalev.
    if (!o.fetchImpl && !isScalevUrl(o.baseUrl)) throw new ConnectorDisabledError(`Basis URL API Scalev harus https://${API_HOST}/...`);
    this.f = o.fetchImpl ?? fetch;
  }

  /** `tries` > 1 mengulang hanya untuk 429 dan 5xx (hormati Retry-After, maks `maxWaitMs` per jeda). */
  private async get(path: string, params: Record<string, string | number | undefined> = {}, tries = 1, maxWaitMs = 5000): Promise<unknown> {
    const u = new URL(path, this.o.baseUrl.endsWith("/") ? this.o.baseUrl : this.o.baseUrl + "/");
    for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, String(v));
    for (let n = 1; ; n++) {
      const r = await this.f(u, { headers: { Authorization: `Bearer ${this.o.apiKey}`, Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(30_000) });
      if (r.status === 404) return null;
      if (r.ok) return r.json();
      if (n >= tries || (r.status !== 429 && r.status < 500)) {
        const info = r.status < 500 ? ` ${ringkasGalat(await r.text().catch(() => ""), this.o.apiKey)}` : "";
        throw new DetailUnavailableError(`API baca Scalev membalas ${r.status}.${info}`);
      }
      const after = r.headers.get("retry-after");
      const wait = after !== null && /^\d+$/.test(after) ? Number(after) * 1000 : 500 * 2 ** (n - 1);
      await new Promise((done) => setTimeout(done, Math.min(wait, maxWaitMs)));
    }
  }

  /** Katalog (scope product:list). Badan dikembalikan mentah; pengurai toleran ada di catalog.ts. */
  async listProducts(q: { storeId: string | null; cursor: string | null; pageSize: number; sumber?: string }): Promise<unknown> {
    if (q.storeId !== null && !STORE_ID_RE.test(q.storeId))
      throw new ConnectorDisabledError(`ID toko Scalev tidak valid: harus angka atau diawali store_ (sumber: ${q.sumber ?? "SCALEV_STORE_ID | stores.external_id"})`);
    return this.get("products", { page_size: q.pageSize, next_cursor: q.cursor ?? undefined, store_id: q.storeId ?? undefined }, 4);
  }

  /** Detail produk berikut varian (scope product:read). */
  getProduct(externalId: string): Promise<unknown> {
    return this.get(`products/${encodeURIComponent(externalId)}`, {}, 4);
  }

  /**
   * Kolom untuk audit pixel (scope order:list). Tanpa ID order dan data pelanggan. MENUNGGU VALIDASI: parameter
   * `columns` berasal dari katalog OpenAPI, belum dicoba pada akun nyata.
   */
  listPixelRows(cursor: string | null): Promise<unknown> {
    return this.get("orders", { page_size: 25, next_cursor: cursor ?? undefined, columns: "payment_status,is_purchase_fb,draft_time,gross_revenue" }, 4, 30_000);
  }

  async listOrders(q: ListOrdersQuery) {
    // Divalidasi terhadap Scalev nyata 2026-12-19: parameter paginasi bernama `next_cursor`
    // (bukan `cursor` — `cursor` diabaikan dan halaman yang sama terulang); daftar berisi
    // `last_updated_at` (bukan `updated_at`) dan `payment_status` bisa null (hanya ada di detail).
    const body = (await this.get("orders", {
      page_size: q.limit,
      next_cursor: q.cursor ?? undefined,
    }, 4, 30_000)) as { data?: { order_id: string; last_updated_at?: string; updated_at?: string; payment_status?: string | null }[]; next_cursor?: string | null } | null;
    const items = (body?.data ?? []).map((x) => ({
      attribution: parseAttribution(x as Record<string, unknown>),
      attributionKeys: attributionKeys(x),
      externalId: String(x.order_id),
      updatedAt: new Date(String(x.last_updated_at ?? x.updated_at ?? "")),
      paymentStatus: x.payment_status ?? null,
    }));
    // Scalev tidak mengenal `updated_after` (diabaikan senyap) → saring di sisi klien.
    const since = q.updatedSince?.getTime() ?? null;
    const until = q.updatedUntil?.getTime() ?? null;
    const filtered = items.filter((i) => {
      if (!Number.isFinite(i.updatedAt.getTime())) return true;
      const t = i.updatedAt.getTime();
      return (since === null || t >= since) && (until === null || t <= until);
    });
    return { items: filtered, nextCursor: body?.next_cursor ?? null };
  }

  async getOrder(externalId: string) {
    // Scalev nyata: detail order dikembalikan LANGSUNG di root (tanpa amplop `data`), beda dengan daftar.
    const body = (await this.get(`orders/${encodeURIComponent(externalId)}`, {}, 4, 30_000)) as Record<string, unknown> | null;
    if (!body) return null;
    const data = (body.data && typeof body.data === "object" ? (body.data as Record<string, unknown>) : body);
    if (!data.order_id && !data.id) return null;
    return normalizeOrderData(data);
  }
}

export interface ConnectionForClient {
  id: string;
  mode: "simulation" | "live";
  secret_ref: string | null;
  capabilities: Record<string, unknown>;
  /** false = dimatikan di Pengaturan. */
  enabled?: boolean;
}

/** Pemilih klien baca per koneksi. Simulasi selalu sumber sintetis; live hanya bila konektor diaktifkan. */
export function createReadClientForConnection(
  conn: ConnectionForClient,
  env: Pick<Env, "mode" | "connectorsEnabled">,
  opts: { apiBaseUrl?: string; fetchImpl?: typeof fetch } = {},
): ScalevReadClient {
  if (env.mode === "demo") throw new ConnectorDisabledError("Mode demo tidak memakai API baca.");
  if (conn.mode === "simulation") return simulationSource();
  if (env.mode !== "live" || !env.connectorsEnabled) throw new ConnectorDisabledError();
  if (conn.enabled === false) throw new ConnectorDisabledError("Koneksi Scalev dimatikan di Pengaturan.");
  // Referensi dari database (bisa diubah di luar Pengaturan) tidak boleh menunjuk rahasia bagian lain server.
  if (!opts.fetchImpl && !/^env:SCALEV_[A-Z0-9_]+$/.test(conn.secret_ref ?? "")) throw new ConnectorDisabledError("Referensi kunci API Scalev harus env:SCALEV_*.");
  const apiKey = resolveSecret(conn.secret_ref);
  const baseUrl = opts.apiBaseUrl ?? (typeof conn.capabilities.api_base === "string" ? conn.capabilities.api_base : process.env.SCALEV_API_BASE_URL || "https://api.scalev.com/v3");
  return new HttpScalevReadClient({ baseUrl, apiKey: apiKey ?? "", enabled: true, fetchImpl: opts.fetchImpl });
}
