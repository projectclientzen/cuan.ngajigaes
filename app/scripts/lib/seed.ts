// Seed data uji: dua toko, tujuh pengguna (lima peran), data P1 dari src/demo/demo.json.
// Deterministik (UUID v5), idempoten: menghapus seluruh data lalu mengisi ulang dalam satu transaksi.
import { createHash } from "node:crypto";
import { Client } from "pg";
import demo from "../../src/demo/demo.json";
import { hashPassword } from "../../src/server/db/password";
import { seedMetaSimulation } from "./seed-meta";
import { seedProduk } from "./seed-produk";
import { seedKeuangan } from "./seed-keuangan";
import { uuidv5 } from "./uuid";

export const STORE_DEMO = "store-demo";
export const STORE_B = "store-b";

export interface SeedUser {
  key: string;
  login: string;
  name: string;
  initials: string;
  role: "owner" | "marketing" | "cs" | "finance" | "viewer";
  /** kode toko; kosong = tidak ada akses */
  stores: string[];
  /** batasi ke produk (indeks di toko store-demo) */
  productScope?: number[];
}

export const SEED_USERS: readonly SeedUser[] = [
  { key: "owner", login: "owner@ngajigaes.test", name: "Mas Zen", initials: "MZ", role: "owner", stores: [STORE_DEMO, STORE_B] },
  { key: "marketing", login: "marketing@ngajigaes.test", name: "Rani", initials: "RA", role: "marketing", stores: [STORE_DEMO] },
  { key: "cs", login: "cs@ngajigaes.test", name: "Nisa", initials: "NI", role: "cs", stores: [STORE_DEMO] },
  { key: "finance", login: "finance@ngajigaes.test", name: "Dewi", initials: "DW", role: "finance", stores: [STORE_DEMO] },
  { key: "viewer", login: "viewer@ngajigaes.test", name: "Pengamat", initials: "PG", role: "viewer", stores: [STORE_DEMO] },
  // hanya store-b (uji isolasi toko)
  { key: "cs-b", login: "cs.b@ngajigaes.test", name: "Sari (Toko B)", initials: "SB", role: "cs", stores: [STORE_B] },
  // marketing terbatas pada dua produk (uji pembatasan produk)
  { key: "marketing-produk", login: "marketing.produk@ngajigaes.test", name: "Bima (produk terbatas)", initials: "BP", role: "marketing", stores: [STORE_DEMO], productScope: [0, 1] },
];

type Raw = {
  goal: number;
  adBudget: number;
  sources: Record<string, string>;
  products: { id: number; name: string; short: string; kind: string; price: number; status: "Aktif" | "Diuji" | "Siap"; color: string }[];
  ads: unknown[];
  contacts: { id: number; name: string; consent: boolean }[];
  orders: { id: string; day: number; date: string; product: number; contact: number; amount: number; ad: number | null; status: "Lunas" | "Menunggu" }[];
  insights: unknown[];
  tasks: unknown[];
  finance: { unitCost: number; feeRate: number; overheadDaily: number };
  flows: unknown[];
};

interface StoreData {
  code: string;
  name: string;
  externalId: string;
  products: Raw["products"];
  contacts: Raw["contacts"];
  orders: Raw["orders"];
  fixtures: Record<string, unknown>;
  sources: { provider: "scalev" | "meta" | "woowa"; status: string; at: string | null }[];
}

const d = demo as unknown as Raw;
const SEED_AT = "2026-11-15T00:00:00Z";
const DAY = "2026-12-15";
const at = (hhmm: string) => `${DAY}T${hhmm.replace(".", ":")}:00+07:00`;

function storeDemo(): StoreData {
  const orderAd: Record<string, number> = {};
  for (const o of d.orders) if (o.ad !== null) orderAd[o.id] = o.ad;
  return {
    code: STORE_DEMO,
    name: "NgajiGaes (toko demo, simulasi)",
    externalId: "sim-store-demo",
    products: d.products,
    contacts: d.contacts,
    orders: d.orders,
    fixtures: {
      ads: d.ads,
      insights: d.insights,
      tasks: d.tasks,
      finance_params: d.finance,
      goal_base: d.goal,
      ad_budget: d.adBudget,
      pipeline_count: d.flows.length,
      order_ad: orderAd,
    },
    sources: [
      { provider: "scalev", status: "live", at: at(d.sources.Scalev ?? "23.59") },
      { provider: "meta", status: "live", at: at(d.sources["Meta Ads"] ?? "23.30") },
      { provider: "woowa", status: "connected", at: at(d.sources.WooWa ?? "23.58") },
    ],
  };
}

function storeB(): StoreData {
  const products: Raw["products"] = [
    { id: 0, name: "Kelas Tajwid Dasar", short: "Tajwid", kind: "Kelas", price: 75000, status: "Aktif", color: "#2563eb" },
    { id: 1, name: "Jurnal Hafalan Anak", short: "Jurnal", kind: "Cetak", price: 150000, status: "Aktif", color: "#b45309" },
    { id: 2, name: "Paket Doa Harian", short: "Doa", kind: "E-book", price: 49000, status: "Siap", color: "#7c3aed" },
  ];
  const contacts = Array.from({ length: 20 }, (_, i) => ({ id: i, name: `Pelanggan B${String(i + 1).padStart(2, "0")}`, consent: i % 3 === 0 }));
  const orders: Raw["orders"] = Array.from({ length: 40 }, (_, i) => {
    const day = 20 + (i % 10);
    const product = i % 3;
    return {
      id: `NG${20001 + i}`,
      day,
      date: new Date(Date.UTC(2026, 10, 16) + day * 86_400_000).toISOString().slice(0, 10),
      product,
      contact: i % contacts.length,
      amount: products[product]!.price,
      ad: null,
      status: i % 7 === 6 ? "Menunggu" : "Lunas",
    };
  });
  // ID order yang sama dengan toko demo: sah karena unik per toko
  orders[0] = { ...orders[0]!, id: "NG15795" };
  return {
    code: STORE_B,
    name: "Toko B (simulasi)",
    externalId: "sim-store-b",
    products,
    contacts,
    orders,
    fixtures: {
      ads: [],
      insights: [],
      tasks: [],
      finance_params: { unitCost: 15000, feeRate: 0.03, overheadDaily: 50000 },
      goal_base: 20_000_000,
      ad_budget: 5_000_000,
      pipeline_count: 0,
      order_ad: {},
    },
    sources: [
      { provider: "scalev", status: "live", at: at("23.50") },
      { provider: "meta", status: "pending_validation", at: null },
      { provider: "woowa", status: "pending_validation", at: null },
    ],
  };
}

/** Insert massal lewat unnest. cols: [nama, tipe]. */
async function bulk(c: Client, table: string, cols: [string, string][], rows: unknown[][]): Promise<void> {
  if (rows.length === 0) return;
  const names = cols.map((x) => x[0]).join(", ");
  const sel = cols.map(([, t], i) => `$${i + 1}::${t}[]`).join(", ");
  const arrays = cols.map((_, i) => rows.map((r) => r[i]));
  await c.query(`insert into ${table} (${names}) select * from unnest(${sel})`, arrays);
}

const statusMap = (s: "Aktif" | "Diuji" | "Siap") =>
  s === "Aktif" ? { readiness: "ready", sales: "active" } : s === "Diuji" ? { readiness: "ready", sales: "testing" } : { readiness: "ready", sales: "inactive" };

export interface SeedSummary {
  stores: number;
  users: number;
  orders: Record<string, number>;
}

/** Hubungkan materi eksperimen seed ke iklan hasil sinkron (fungsi dari migrasi 0600). */
async function linkMaterialAds(url: string): Promise<void> {
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    await c.query("select ng_link_material_ads()");
  } finally {
    await c.end();
  }
}

export async function seedTestData(url: string, passwords: Record<string, string>): Promise<SeedSummary> {
  const hashes = new Map<string, string>();
  for (const u of SEED_USERS) {
    const pw = passwords[u.login];
    if (!pw) throw new Error(`Sandi untuk ${u.login} tidak tersedia.`);
    hashes.set(u.login, await hashPassword(pw));
  }
  const stores = [storeDemo(), storeB()];
  const c = new Client({ connectionString: url, application_name: "ngajigaes-seed" });
  await c.connect();
  const summary: SeedSummary = { stores: stores.length, users: SEED_USERS.length, orders: {} };
  try {
    await c.query("BEGIN");
    await c.query("truncate stores, users, products restart identity cascade");

    const storeId = (code: string) => uuidv5("store:" + code);
    for (const s of stores) {
      await c.query("insert into stores (id, code, external_id, name, created_at) values ($1, $2, $3, $4, clock_timestamp())", [storeId(s.code), s.code, s.externalId, s.name]);
    }

    // produk + pemetaan varian
    const prodId = (code: string, idx: number) => uuidv5(`product:${code}:${idx}`);
    for (const s of stores) {
      for (const p of s.products) {
        const m = statusMap(p.status);
        await c.query(
          "insert into products (id, sku, name, price, readiness, sales_status, attributes) values ($1, $2, $3, $4, $5, $6, $7)",
          [prodId(s.code, p.id), `SIM-${s.code.toUpperCase()}-${p.id}`, p.name, p.price, m.readiness, m.sales, JSON.stringify({ short: p.short, kind: p.kind, color: p.color })],
        );
        await c.query("insert into product_map (id, product_id, store_id, external_variant_id) values ($1, $2, $3, $4)", [
          uuidv5(`pmap:${s.code}:${p.id}`),
          prodId(s.code, p.id),
          storeId(s.code),
          String(p.id),
        ]);
      }
    }

    // pengguna dan hak akses
    for (const u of SEED_USERS) {
      const uid = uuidv5("user:" + u.key);
      await c.query("insert into users (id, login, display_name, initials, roles, password_hash) values ($1, $2, $3, $4, $5, $6)", [
        uid, u.login, u.name, u.initials, [u.role], hashes.get(u.login),
      ]);
      for (const code of u.stores) {
        if (u.productScope) {
          for (const pi of u.productScope) {
            await c.query("insert into access_grants (id, user_id, store_id, product_id, scope) values ($1, $2, $3, $4, 'product')", [
              uuidv5(`grant:${u.key}:${code}:p${pi}`), uid, storeId(code), prodId(code, pi),
            ]);
          }
        } else {
          await c.query("insert into access_grants (id, user_id, store_id, scope) values ($1, $2, $3, 'store')", [uuidv5(`grant:${u.key}:${code}`), uid, storeId(code)]);
        }
      }
    }

    for (const s of stores) {
      const sid = storeId(s.code);
      const cid = (i: number) => uuidv5(`contact:${s.code}:${i}`);
      const iid = (i: number) => uuidv5(`identity:${s.code}:${i}`);

      await bulk(c, "contacts", [["id", "uuid"], ["store_id", "uuid"], ["external_id", "text"], ["display_name", "text"], ["first_seen", "timestamptz"]],
        s.contacts.map((x) => [cid(x.id), sid, String(x.id), x.name, SEED_AT]));
      await bulk(c, "identities", [["id", "uuid"], ["contact_id", "uuid"], ["kind", "text"], ["namespace", "text"], ["lookup_hash", "text"], ["value_enc", "text"]],
        s.contacts.map((x) => [iid(x.id), cid(x.id), "provider_id", "seed", createHash("sha256").update(`seed:${s.code}:${x.id}`).digest("hex"), "seed-sintetis"]));
      await bulk(c, "consent_log", [["id", "uuid"], ["identity_id", "uuid"], ["purpose", "text"], ["status", "text"], ["source", "text"], ["policy_version", "text"], ["recorded_at", "timestamptz"]],
        s.contacts.filter((x) => x.consent).map((x) => [uuidv5(`consent:${s.code}:${x.id}`), iid(x.id), "marketing", "granted", "seed", "sim-1", SEED_AT]));

      // order: urutan jam dalam satu hari mengikuti urutan array sumber
      const perDay = new Map<string, number>();
      const oRows: unknown[][] = [];
      const iRows: unknown[][] = [];
      const pRows: unknown[][] = [];
      for (const o of s.orders) {
        const n = perDay.get(o.date) ?? 0;
        perDay.set(o.date, n + 1);
        const orderedAt = new Date(new Date(`${o.date}T06:00:00+07:00`).getTime() + n * 10 * 60_000);
        const paid = o.status === "Lunas";
        const paidAt = paid ? new Date(orderedAt.getTime() + 3 * 60_000) : null;
        const oid = uuidv5(`order:${s.code}:${o.id}`);
        oRows.push([oid, sid, cid(o.contact), o.id, orderedAt.toISOString(), paid ? "confirmed" : "pending", paid ? "paid" : "pending", paidAt?.toISOString() ?? null, o.amount, o.amount, (paidAt ?? orderedAt).toISOString()]);
        iRows.push([uuidv5(`item:${s.code}:${o.id}:L1`), sid, oid, prodId(s.code, o.product), "L1", 1, o.amount, (s.fixtures.finance_params as { unitCost: number }).unitCost]);
        pRows.push([uuidv5(`pay:${s.code}:${o.id}`), sid, oid, "PAY-" + o.id, o.amount, paid ? "paid" : "pending", "simulasi", paidAt?.toISOString() ?? null]);
      }
      await bulk(c, "orders",
        [["id", "uuid"], ["store_id", "uuid"], ["contact_id", "uuid"], ["external_id", "text"], ["ordered_at", "timestamptz"], ["order_status", "text"], ["payment_status", "text"], ["paid_at", "timestamptz"], ["goods_net", "bigint"], ["invoice_total", "bigint"], ["last_event_at", "timestamptz"]],
        oRows);
      await bulk(c, "order_items",
        [["id", "uuid"], ["store_id", "uuid"], ["order_id", "uuid"], ["product_id", "uuid"], ["external_line", "text"], ["qty", "int"], ["line_net", "bigint"], ["unit_cost_snapshot", "bigint"]],
        iRows);
      await bulk(c, "payments",
        [["id", "uuid"], ["store_id", "uuid"], ["order_id", "uuid"], ["external_payment_id", "text"], ["amount", "bigint"], ["status", "text"], ["method", "text"], ["paid_at", "timestamptz"]],
        pRows);
      summary.orders[s.code] = s.orders.length;

      for (const src of s.sources) {
        await c.query(
          "insert into connections (id, store_id, provider, external_account, mode, status, last_success_at, capabilities) values ($1, $2, $3, $4, 'simulation', $5, $6, $7)",
          [uuidv5(`conn:${s.code}:${src.provider}`), sid, src.provider, `sim-${s.code}`, src.status, src.at, JSON.stringify({ simulated: true })],
        );
      }
      for (const [kind, payload] of Object.entries(s.fixtures)) {
        await c.query("insert into sim_fixtures (store_id, kind, payload) values ($1, $2, $3::jsonb)", [sid, kind, JSON.stringify(payload)]);
      }
      // revisi dasar toko = 1 (snapshot awal)
      await c.query("select ng_append_outbox($1, null, 'resync', null)", [sid]);
    }

    await seedProduk(c, { storeId, prodId, userId: (key) => uuidv5("user:" + key), productCounts: Object.fromEntries(stores.map((s) => [s.code, s.products.length])) }, stores.map((s) => s.code));
    await seedKeuangan(c); // P3: HPP, biaya, pencairan, saldo, top-up dan rencana target
    await c.query("insert into audit_log (actor_id, entity, entity_id, action, reason) values (null, 'seed', 'test', 'seed.test', 'Seed data uji (simulasi)')");
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    await c.end();
  }
  // P4: akun iklan, biaya harian, reach dan jejak klik lewat jalur sinkron sintetis (bukan INSERT langsung).
  await seedMetaSimulation(url);
  // P3 x P4: materi eksperimen (ad_ref dari seed) dihubungkan ke iklan hasil sinkron lewat kunci asing.
  await linkMaterialAds(url);
  return summary;
}
