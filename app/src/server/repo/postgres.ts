import { demoClock } from "@/domain/clock";
import { dateToDay, defaultPeriod, toWibIso, wibDate } from "@/domain/metrics";
import { freezeOrders } from "@/domain/order-index";
import { loadMetaConfig } from "@/server/meta/config";
import { getPool } from "@/server/db/pool";
import { maybeOne, rows, toSafeInt, type Queryable } from "@/server/db/tx";
import type { SourceKey, SourceState, SourceStatus } from "@/types/api";
import { freshFlight } from "./flight";
import { createAdsReader } from "./postgres-ads";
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
  /** Produksi: iklan dari tabel sinkron Meta (jam sistem), tugas dan pipeline dari tabel asli; yang belum ada = kosong. */
  live?: boolean;
  /** Pool atau klien; default pool proses. Diberikan lambat agar tes dapat menyuntikkan koneksi sendiri. */
  db?: () => Queryable;
  /** Jam untuk menilai keterlambatan Meta. Bawaan: jam demo tetap bila fixtures (simulasi), jam sistem bila tidak. */
  now?: () => Date;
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
  // Tabel iklan P4: hasil sinkron Meta sintetis (test) atau akun nyata (live).
  const adsDb = opts.fixtures || opts.live
    ? createAdsReader({ db, now: opts.now ?? (opts.live ? () => new Date() : () => demoClock.now()), staleAfterMinutes: loadMetaConfig().staleAfterMinutes })
    : null;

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

  /** Target/pagu bulan WIB berjalan dari versi rencana terbaru; belum diisi = 0 (layar mengarahkan ke Target). */
  async function livePlan(storeCode: string, col: "revenue_goal" | "spend_limit"): Promise<number> {
    const month = `${wibDate((opts.now ?? (() => new Date()))()).slice(0, 7)}-01`;
    const r = await maybeOne<{ v: string | null }>(
      db(),
      `select ${col}::int8 as v from monthly_plans where store_id = $1 and product_id is null and month = $2::date order by version desc limit 1`,
      [await sid(storeCode), month],
    );
    return r?.v ? toSafeInt(r.v) : 0;
  }

  async function productRows(storeId: string) {
    return rows<{ pid: string; name: string; price: string; readiness: string; sales_status: string; jenis: string | null; image_url: string | null; attributes: { short?: string; kind?: string; color?: string } }>(
      db(),
      `select p.id as pid, p.name, p.price::int8 as price, p.readiness, p.sales_status, p.attributes, pm.jenis, pm.image_url
         from product_map pm join products p on p.id = pm.product_id
        where pm.store_id = $1
        order by ${NATURAL("pm.external_variant_id")}`,
      [storeId],
    );
  }

  /** UUID produk -> indeks produk per toko (urutan sama dengan getProducts). */
  async function productIndex(storeId: string): Promise<Map<string, number>> {
    return new Map((await productRows(storeId)).map((p, i) => [p.pid, i]));
  }

  async function contactRows(storeId: string) {
    return rows<{ id: string; display_name: string }>(
      db(),
      `select id, display_name from contacts where store_id = $1 order by ${NATURAL("external_id")}, id`,
      [storeId],
    );
  }

  async function loadOrders(storeId: string): Promise<readonly RawOrder[]> {
    const [prods, orders, orderAd] = await Promise.all([
      productRows(storeId),
      rows<{ external_id: string; date: string; contact_id: string | null; product_id: string | null; amount: string; paid: boolean }>(
        db(),
        `select o.external_id,
                to_char(coalesce(o.paid_on, o.ordered_on), 'YYYY-MM-DD') as date,
                o.contact_id,
                p.product_id,
                o.goods_net::int8 as amount,
                (o.paid_at is not null) as paid
           from orders o
           -- Produk item pertama per order, sekali jalan (bukan subkueri per order).
           left join (select distinct on (order_id) order_id, product_id from order_items
                       where store_id = $1 order by order_id, external_line) p on p.order_id = o.id
          where o.store_id = $1 and o.order_status <> 'draft'
          order by o.ordered_at, o.external_id`,
        [storeId],
      ),
      adsDb ? adsDb.attribution(storeId) : Promise.resolve(new Map()),
    ]);
    const pIdx = new Map(prods.map((p, i) => [p.pid, i]));
    // 100.000 baris, puluhan tanggal: tanggal diurai sekali per nilai, objek diisi langsung (tanpa spread).
    const days = new Map<string, number>();
    const dayOf = (date: string): number => days.get(date) ?? (days.set(date, dateToDay(date)), days.get(date)!);
    return freezeOrders(orders.map<RawOrder>((o) => {
      const a = orderAd.get(o.external_id);
      const row: RawOrder = {
        id: o.external_id,
        day: dayOf(o.date),
        date: o.date,
        // -1 = produk/kontak belum terpetakan (pencarian di dataset menghasilkan kosong)
        product: o.product_id ? (pIdx.get(o.product_id) ?? -1) : -1,
        // UUID, bukan urutan: daftar kontak yang berubah di antara dua pembacaan tidak boleh menggeser cakupan PIC (R-37).
        contact: o.contact_id ?? -1,
        amount: toSafeInt(o.amount),
        ad: a?.ad ?? null,
        status: o.paid ? "Lunas" : "Menunggu",
      };
      if (o.product_id) row.productKey = o.product_id;
      if (adsDb) {
        row.attr = a?.attr ?? "unmatched";
        row.waAssist = a?.waAssist ?? false;
        if (a?.byName) row.byName = true;
        row.ambiguousAds = a?.ambiguousAds ?? [];
      }
      return row;
    }));
  }

  // Cache daftar order per toko. Memuat 100.000 order + atribusi dan memetakannya ke objek memakan ~0,5 dtk, jadi hasil
  // dipakai ulang selama sidik jari data tidak berubah (jumlah dan waktu ubah terakhir tabel yang dibaca, plus revisi
  // outbox). Sidik jari dihitung sesudah permintaan datang, sehingga perubahan (webhook, SQL langsung, sinkron) tidak pernah
  // terlayani dengan data lama. Saat ada tulisan, permintaan serempak berbagi satu sidik jari dan satu pemuatan berikutnya
  // (freshFlight) alih-alih memuat sendiri-sendiri.
  const ordersCache = new Map<string, { fp: string; value: Promise<readonly RawOrder[]> }>();
  const fingerprintFlight = freshFlight<string>();
  const loadFlight = freshFlight<readonly RawOrder[]>();

  async function ordersFingerprint(storeId: string): Promise<string> {
    const r = await maybeOne<{ fp: string }>(
      db(),
      `select concat_ws('|',
         (select count(*) || ':' || coalesce(max(updated_at)::text, '') from orders where store_id = $1),
         (select count(*) from order_items where store_id = $1),
         (select count(*) || ':' || coalesce(max(created_at)::text, '') from credits where store_id = $1),
         (select count(*) from touches where store_id = $1),
         (select count(*) from product_map where store_id = $1),
         (select count(*) from contacts where store_id = $1),
         (select count(*) from ads),
         (select coalesce(max(revision), 0) from change_outbox where store_id = $1)) as fp`,
      [storeId],
    );
    return r?.fp ?? "";
  }

  /** Sidik jari terbaru yang dilihat pemanggil; selalu diambil sebelum pemuatan yang memakainya sebagai label. */
  const seen = new Map<string, string>();

  async function getOrdersCached(storeId: string): Promise<readonly RawOrder[]> {
    // Pemuatan yang belum mulai pasti segar bagi kita: ikut saja, tanpa menghitung sidik jari.
    const waiting = loadFlight.waiting(storeId);
    if (waiting) return waiting;
    const fp = await fingerprintFlight(storeId, () => ordersFingerprint(storeId));
    const hit = ordersCache.get(storeId);
    if (hit && hit.fp === fp) return hit.value;
    seen.set(storeId, fp);
    return loadFlight(storeId, () => {
      // Label = sidik jari terakhir SEBELUM memuat: tidak pernah lebih baru daripada datanya (paling buruk memuat sekali lagi).
      const value = loadOrders(storeId);
      ordersCache.set(storeId, { fp: seen.get(storeId)!, value });
      value.catch(() => {
        if (ordersCache.get(storeId)?.value === value) ordersCache.delete(storeId);
      });
      return value;
    });
  }

  return {
    async getProducts(storeCode) {
      const list = await productRows(await sid(storeCode));
      return list.map<RawProduct>((p, i) => ({
        id: i,
        key: p.pid,
        name: p.name,
        short: p.attributes.short ?? p.name,
        kind: p.attributes.kind ?? p.jenis ?? "",
        price: toSafeInt(p.price),
        status: p.sales_status === "active" ? "Aktif" : p.sales_status === "testing" ? "Diuji" : "Siap",
        color: p.attributes.color ?? "#64748b",
        ...(p.image_url ? { image: p.image_url } : {}),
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
      return list.map<RawContact>((c) => ({ id: c.id, name: c.display_name, consent: ok.has(c.id) }));
    },

    async getOrders(storeCode) {
      return getOrdersCached(await sid(storeCode));
    },

    getAds: async (s) => (adsDb ? adsDb.ads(await sid(s), await productIndex(await sid(s))) : fixture<RawAd[]>(s, "ads")),
    getInsights: async (s) => (adsDb ? adsDb.insights(await sid(s)) : fixture<RawInsight[]>(s, "insights")),
    getMetaStatus: async (s, range) => (adsDb ? adsDb.status(await sid(s), range) : null),
    getPeriodMetrics: async (s, level, from, to) => (adsDb ? adsDb.period(await sid(s), level, from, to) : null),
    getTasks: async (s) => {
      if (!opts.live) return fixture<RawTask[]>(s, "tasks");
      const list = await rows<{ title: string; order: string | null; owner: string | null }>(
        db(),
        `select t.title, o.external_id as "order", u.display_name as owner
           from tasks t
           left join deals d on d.id = t.deal_id
           left join orders o on o.id = d.result_order_id
           left join users u on u.id = t.assignee_id
          where t.store_id = $1 and t.status = 'open'
          order by t.created_at, t.id`,
        [await sid(s)],
      );
      return list.map<RawTask>((t, i) => ({ id: i + 1, title: t.title, order: t.order ?? "", owner: t.owner ?? "" }));
    },
    // Live: biaya nyata dihitung laporan keuangan (HPP berversi, fee order); ringkasan mentah tidak menambah perkiraan.
    getFinanceParams: async (s) => {
      if (!opts.live) return fixture<RawFinanceParams>(s, "finance_params");
      await sid(s);
      return { unitCost: 0, feeRate: 0, overheadDaily: 0 };
    },
    // Jumlah alur nyata (P5) bila ada; sebelum alur dibuat, jatuh ke angka fixture P1.
    getPipelineCount: async (s) => {
      const r = await maybeOne<{ n: string }>(db(), "select count(*)::text as n from pipelines p join stores st on st.id = p.store_id where st.code = $1 and p.status <> 'archived'", [s]);
      const n = Number(r?.n ?? 0);
      if (opts.live) return (await sid(s), n);
      return n > 0 ? n : fixture<number>(s, "pipeline_count");
    },
    getGoalBase: async (s) => (opts.live ? livePlan(s, "revenue_goal") : fixture<number>(s, "goal_base")),
    getAdBudget: async (s) => (opts.live ? livePlan(s, "spend_limit") : fixture<number>(s, "ad_budget")),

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
      // Meta: status turunan dari sinkron nyata (terlambat 60 menit, akses gagal, parsial) bila toko punya akun iklan.
      const meta = adsDb ? await adsDb.status(storeId, { ...defaultPeriod(), level: "ad" }) : null;
      if (meta) {
        out.meta = { status: meta.health.state, last_success_at: meta.health.lastCompleteAt ? toWibIso(meta.health.lastCompleteAt) : null };
      }
      return out;
    },
  };
}
