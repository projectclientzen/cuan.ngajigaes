import { dateToDay, toWibIso } from "@/domain/metrics";
import { getPool } from "@/server/db/pool";
import { maybeOne, rows, toSafeInt, type Queryable } from "@/server/db/tx";
import type { SourceKey, SourceState, SourceStatus } from "@/types/api";
import {
  NotAvailableError,
  StoreNotFoundError,
  type RawAd,
  type RawContact,
  type RawFinanceParams,
  type RawInsight,
  type RawOrder,
  type RawProduct,
  type RawTask,
  type Repository,
} from "./types";

export interface PostgresRepoOptions {
  /** Baca sim_fixtures (iklan, insight, tugas, parameter keuangan, target) yang tabel aslinya baru ada di P3-P5. false di live. */
  fixtures: boolean;
  /** Pool atau klien; default pool proses. Diberikan lambat agar tes dapat menyuntikkan koneksi sendiri. */
  db?: () => Queryable;
}

type FixtureKind = "ads" | "insights" | "tasks" | "finance_params" | "goal_base" | "ad_budget" | "pipeline_count" | "order_ad";

// Urutan natural (panjang dulu) supaya ID numerik seperti "2" mendahului "10". Dipakai juga untuk memetakan UUID -> indeks per toko.
const NATURAL = (col: string) => `length(coalesce(${col}, '')), ${col}`;

const PROVIDER_KEY: Record<string, SourceKey> = { scalev: "scalev", meta: "meta", woowa: "woowa" };
const SOURCE_STATES: readonly SourceState[] = ["live", "connected", "stale", "error", "pending_validation"];

/**
 * Repository PostgreSQL. Setiap kueri dibatasi `store_id` hasil resolusi kode toko, sehingga
 * tidak ada jalur membaca data toko lain. ID numerik pada bentuk mentah P1 adalah indeks urut
 * (natural) varian/kontak per toko; di seed uji sama dengan ID pada demo.json.
 */
export function createPostgresRepository(opts: PostgresRepoOptions): Repository {
  const db = (): Queryable => (opts.db ? opts.db() : getPool());
  const storeCache = new Map<string, string>();

  async function sid(code: string): Promise<string> {
    const hit = storeCache.get(code);
    if (hit) return hit;
    const r = await maybeOne<{ id: string }>(db(), "select id from stores where code = $1 and status = 'active'", [code]);
    if (!r) throw new StoreNotFoundError(code);
    storeCache.set(code, r.id);
    return r.id;
  }

  async function fixture<T>(storeCode: string, kind: FixtureKind): Promise<T> {
    if (!opts.fixtures) throw new NotAvailableError(`Data ${kind}`);
    const id = await sid(storeCode);
    const r = await maybeOne<{ payload: T }>(db(), "select payload from sim_fixtures where store_id = $1 and kind = $2", [id, kind]);
    if (!r) throw new NotAvailableError(`Data ${kind} untuk toko ${storeCode}`);
    return r.payload;
  }

  async function productRows(storeId: string) {
    return rows<{ pid: string; name: string; price: string; readiness: string; sales_status: string; attributes: { short?: string; kind?: string; color?: string } }>(
      db(),
      `select p.id as pid, p.name, p.price::int8 as price, p.readiness, p.sales_status, p.attributes
         from product_map pm join products p on p.id = pm.product_id
        where pm.store_id = $1
        order by ${NATURAL("pm.external_variant_id")}`,
      [storeId],
    );
  }

  async function contactRows(storeId: string) {
    return rows<{ id: string; display_name: string }>(
      db(),
      `select id, display_name from contacts where store_id = $1 order by ${NATURAL("external_id")}, id`,
      [storeId],
    );
  }

  return {
    async getProducts(storeCode) {
      const list = await productRows(await sid(storeCode));
      return list.map<RawProduct>((p, i) => ({
        id: i,
        name: p.name,
        short: p.attributes.short ?? p.name,
        kind: p.attributes.kind ?? "",
        price: toSafeInt(p.price),
        status: p.sales_status === "active" ? "Aktif" : p.sales_status === "testing" ? "Diuji" : "Siap",
        color: p.attributes.color ?? "#64748b",
      }));
    },

    async getContacts(storeCode) {
      const storeId = await sid(storeCode);
      const list = await contactRows(storeId);
      // Izin pemasaran berlaku bila catatan terbaru per identitas berstatus granted (ERD 9).
      const granted = await rows<{ contact_id: string }>(
        db(),
        `select distinct i.contact_id
           from identities i
           join contacts c on c.id = i.contact_id
          where c.store_id = $1
            and coalesce((select cl.status = 'granted' from consent_log cl
                           where cl.identity_id = i.id and cl.purpose = 'marketing'
                           order by cl.recorded_at desc, cl.id desc limit 1), false)`,
        [storeId],
      );
      const ok = new Set(granted.map((g) => g.contact_id));
      return list.map<RawContact>((c, i) => ({ id: i, name: c.display_name, consent: ok.has(c.id) }));
    },

    async getOrders(storeCode) {
      const storeId = await sid(storeCode);
      const [prods, contacts, orders, orderAd] = await Promise.all([
        productRows(storeId),
        contactRows(storeId),
        rows<{ external_id: string; date: string; contact_id: string | null; product_id: string | null; amount: string; paid: boolean }>(
          db(),
          `select o.external_id,
                  to_char(coalesce(o.paid_on, o.ordered_on), 'YYYY-MM-DD') as date,
                  o.contact_id,
                  (select i.product_id from order_items i where i.order_id = o.id order by i.external_line limit 1) as product_id,
                  o.goods_net::int8 as amount,
                  (o.paid_at is not null) as paid
             from orders o
            where o.store_id = $1 and o.order_status <> 'draft'
            order by o.ordered_at, o.external_id`,
          [storeId],
        ),
        opts.fixtures ? fixture<Record<string, number>>(storeCode, "order_ad") : Promise.resolve<Record<string, number>>({}),
      ]);
      const pIdx = new Map(prods.map((p, i) => [p.pid, i]));
      const cIdx = new Map(contacts.map((c, i) => [c.id, i]));
      return orders.map<RawOrder>((o) => ({
        id: o.external_id,
        day: dateToDay(o.date),
        date: o.date,
        // -1 = produk/kontak belum terpetakan (pencarian di dataset menghasilkan kosong)
        product: o.product_id ? (pIdx.get(o.product_id) ?? -1) : -1,
        contact: o.contact_id ? (cIdx.get(o.contact_id) ?? -1) : -1,
        amount: toSafeInt(o.amount),
        ad: Object.hasOwn(orderAd, o.external_id) ? orderAd[o.external_id]! : null,
        status: o.paid ? "Lunas" : "Menunggu",
      }));
    },

    getAds: async (s) => fixture<RawAd[]>(s, "ads"),
    getInsights: async (s) => fixture<RawInsight[]>(s, "insights"),
    getTasks: async (s) => fixture<RawTask[]>(s, "tasks"),
    getFinanceParams: async (s) => fixture<RawFinanceParams>(s, "finance_params"),
    // Jumlah alur nyata (P5) bila ada; sebelum alur dibuat, jatuh ke angka fixture P1.
    getPipelineCount: async (s) => {
      const r = await maybeOne<{ n: string }>(db(), "select count(*)::text as n from pipelines p join stores st on st.id = p.store_id where st.code = $1 and p.status <> 'archived'", [s]);
      const n = Number(r?.n ?? 0);
      return n > 0 ? n : fixture<number>(s, "pipeline_count");
    },
    getGoalBase: async (s) => fixture<number>(s, "goal_base"),
    getAdBudget: async (s) => fixture<number>(s, "ad_budget"),

    async getSourcesBase(storeCode) {
      const storeId = await sid(storeCode);
      const list = await rows<{ provider: string; status: string; last_success_at: Date | null }>(
        db(),
        `select provider, status, last_success_at from connections
          where store_id = $1 order by last_success_at desc nulls last, created_at`,
        [storeId],
      );
      const out: Record<SourceKey, SourceStatus> = {
        scalev: { status: "pending_validation", last_success_at: null },
        meta: { status: "pending_validation", last_success_at: null },
        woowa: { status: "pending_validation", last_success_at: null },
      };
      const seen = new Set<SourceKey>();
      for (const c of list) {
        const key = PROVIDER_KEY[c.provider];
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out[key] = {
          status: (SOURCE_STATES as readonly string[]).includes(c.status) ? (c.status as SourceState) : "error",
          last_success_at: c.last_success_at ? toWibIso(c.last_success_at) : null,
        };
      }
      return out;
    },
  };
}
