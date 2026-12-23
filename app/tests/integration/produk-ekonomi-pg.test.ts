// A4 di PostgreSQL (mode test, DB sementara): batas CPA saran dan kontribusi produk memakai penjualan bersih per produk
// (omzet - refund menurut tanggal konfirmasi) dan biaya variabel nyata dari keuangan, bukan tarif tetap fixture.
// Urutan tes disengaja: skenario FEE_MISSING dulu (biaya yang dibatalkan tidak bisa dipulihkan), lalu biaya tanpa order,
// refund, dan biaya terikat order di luar tarif.
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { createDatabase, dropDatabase } from "../../scripts/lib/admin";
import { migrate } from "../../scripts/lib/migrate";
import { seedTestData, SEED_USERS } from "../../scripts/lib/seed";
import { withDatabase } from "../../src/server/db/url";
import { loginWithPassword } from "../../src/server/auth-login";
import type { FinanceResponse } from "../../src/types/api";
import type { ProductListResponse, ProductRow } from "../../src/types/produk";
import type { AdSuggestion, SuggestionsResponse } from "../../src/types/saran";
import { lolosMfa, fakeSession, get, MFA_KEY, newPool, useTestMode } from "./auth-helpers";

const sess = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("@/server/session", () => ({ getSession: async () => sess.current }));

const serverUrl = inject("serverUrl");
const OWNER = "owner@ngajigaes.test";
const FROM = "2026-12-01";
const TO = "2026-12-15";

let dbName: string;
let pool: Pool;
let passwords: Record<string, string>;
const body = async <T>(r: Response) => (await r.json()) as T;

beforeAll(async () => {
  dbName = `ng_it_ekon_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  await createDatabase(serverUrl, dbName);
  const url = withDatabase(serverUrl, dbName);
  await migrate(url);
  passwords = Object.fromEntries(SEED_USERS.map((u) => [u.login, "Sandi-" + u.key + "-12345"]));
  await seedTestData(url, passwords);
  useTestMode(url);
  pool = newPool(url);
  const r = await loginWithPassword(pool, { login: OWNER, password: passwords[OWNER]!, ip: null, userAgent: "vitest", mfaKey: MFA_KEY });
  if (r.status !== "ok") throw new Error("login gagal: " + r.status);
  const s = fakeSession();
  s.sid = r.sessionId;
  sess.current = s;
  await lolosMfa(pool, r.sessionId);
}, 90_000);
afterAll(async () => {
  sess.current = null;
  await pool.end();
  const { getPool } = await import("../../src/server/db/pool");
  await getPool().end().catch(() => {});
  await dropDatabase(serverUrl, dbName);
});

const STORE = "(select id from stores where code = 'store-demo')";
const FIRST = (col: string) => `(select i0.product_id from order_items i0 where i0.order_id = ${col} order by i0.external_line limit 1)`;

const listProducts = async (): Promise<ProductRow[]> => {
  const { GET } = await import("../../src/app/api/v1/products/route");
  return (await body<ProductListResponse>(await GET(get(`/products?from=${FROM}&to=${TO}`)))).rows;
};
const suggestions = async (): Promise<AdSuggestion[]> => {
  const { GET } = await import("../../src/app/api/v1/ads/suggestions/route");
  return (await body<SuggestionsResponse>(await GET(get("/ads/suggestions")))).suggestions;
};
const finance = async (): Promise<FinanceResponse> => {
  const { GET } = await import("../../src/app/api/v1/finance/route");
  return body<FinanceResponse>(await GET(get("/finance")));
};
const line = (f: FinanceResponse, key: string) => f.statement.lines.find((l) => l.key === key)!.amount;
const contributions = (rows: ProductRow[]) => new Map(rows.map((r) => [r.name, r.contribution]));
const money = (m: { value: string | null }) => Number(m.value);

/** Urutan produk sama dengan indeks "product-N" di aplikasi. */
async function productIds(): Promise<string[]> {
  const r = await pool.query<{ id: string }>(
    `select pm.product_id as id from product_map pm where pm.store_id = ${STORE} order by length(pm.external_variant_id), pm.external_variant_id`,
  );
  return r.rows.map((x) => x.id);
}
async function grossByProduct(): Promise<{ byProduct: Map<string, number>; store: number }> {
  const r = await pool.query<{ pid: string | null; gross: string }>(
    `select ${FIRST("o.id")} as pid, sum(o.goods_net)::int8 as gross from orders o
      where o.store_id = ${STORE} and o.paid_on between $1::date and $2::date group by 1`,
    [FROM, TO],
  );
  const byProduct = new Map<string, number>();
  let store = 0;
  for (const x of r.rows) {
    store += Number(x.gross);
    if (x.pid) byProduct.set(x.pid, Number(x.gross));
  }
  return { byProduct, store };
}
const productOf = async (name: string): Promise<string> => {
  const r = await pool.query<{ id: string }>(
    `select p.id from products p join product_map pm on pm.product_id = p.id where pm.store_id = ${STORE} and p.name = $1`,
    [name],
  );
  return r.rows[0]!.id;
};

let target: { name: string; id: string };
let baseRows: ProductRow[];
let voidedFees = 0;

describe("A4: ekonomi per produk dari keuangan (PostgreSQL)", () => {
  it("angka kontrol keuangan tetap; seed punya biaya transaksi terikat order untuk setiap order lunas", async () => {
    const f = await finance();
    expect([line(f, "paid_revenue"), line(f, "gross_profit"), line(f, "operating_profit")]).toEqual(["52007000", "45731000", "28176825"]);
    const orphan = await pool.query(
      `select count(*)::int n from orders o where o.store_id = ${STORE} and o.paid_on is not null
         and not exists (select 1 from expenses e where e.order_id = o.id and e.cost_class = 'variable' and e.voided_at is null)`,
    );
    expect(orphan.rows[0].n).toBe(0);
    baseRows = await listProducts();
    const sug = await suggestions();
    const withLimits = sug.find((s) => s.limits !== null);
    expect(withLimits).toBeTruthy();
    target = { name: withLimits!.product_name, id: await productOf(withLimits!.product_name) };
  });

  it("FEE_MISSING: produk beromzet tanpa baris biaya variabel ditahan, bukan dianggap bebas biaya", async () => {
    const admin = (await pool.query<{ id: string }>("select id from users limit 1")).rows[0]!.id;
    const v = await pool.query<{ n: number; amt: string }>(
      `with v as (
         update expenses e set voided_at = now(), voided_by = $1, void_reason = 'uji A4'
          where e.store_id = ${STORE} and e.cost_class = 'variable' and e.voided_at is null and e.order_id is not null
            and (select ${FIRST("e.order_id")}) = $2
          returning e.amount, e.booked_on)
       select count(*)::int n, coalesce(sum(amount) filter (where booked_on between $3::date and $4::date), 0)::text amt from v`,
      [admin, target.id, FROM, TO],
    );
    expect(v.rows[0]!.n).toBeGreaterThan(0);
    voidedFees = Number(v.rows[0]!.amt);

    const rows = await listProducts();
    const row = rows.find((r) => r.name === target.name)!;
    expect(row.contribution).toMatchObject({ value: null, state: "unavailable", reason: "FEE_MISSING" });
    // produk lain tidak ikut berubah
    const base = contributions(baseRows);
    for (const r of rows.filter((x) => x.name !== target.name)) expect(r.contribution).toEqual(base.get(r.name));

    const s = (await suggestions()).filter((x) => x.product_name === target.name);
    expect(s.length).toBeGreaterThan(0);
    for (const x of s) {
      expect(x.limits).toBeNull();
      expect(x.hold_codes).toContain("FEE_MISSING");
      expect(x.platform_change).toBe(false);
    }
  });

  it("biaya variabel tanpa order dialokasikan proporsional omzet kotor; produk kembali tersedia", async () => {
    const U = 1_000_000;
    await pool.query(
      `insert into expenses (store_id, cost_class, category, amount, booked_on, source, external_ref)
       values (${STORE}, 'variable', 'other_variable', $1, '2026-12-10', 'manual', 'UJI-A4-TANPA-ORDER')`,
      [U],
    );
    const { byProduct, store } = await grossByProduct();
    const rows = await listProducts();
    const base = contributions(baseRows);
    const ids = await productIds();
    for (const r of rows) {
      const idx = Number(r.id.replace("product-", ""));
      const gross = byProduct.get(ids[idx]!) ?? 0;
      const share = Math.round(U * (gross / store));
      const b = money(base.get(r.name)!);
      if (r.name === target.name) {
        // biaya langsungnya dibatalkan seluruhnya: hanya bagian alokasi yang menjadi biayanya
        expect(money(r.contribution)).toBe(b + voidedFees - share);
      } else if (r.contribution.value !== null && base.get(r.name)!.value !== null) {
        expect(money(r.contribution)).toBe(b - share);
      }
    }
    for (const x of (await suggestions()).filter((s) => s.product_name === target.name)) {
      expect(x.hold_codes).not.toContain("FEE_MISSING");
    }
  });

  it("refund terkonfirmasi (tanggal konfirmasi) memotong penjualan bersih dan memulihkan HPP; batas CPA turun", async () => {
    const before = await suggestions();
    const rowsBefore = await listProducts();
    const sBefore = before.find((s) => s.product_name === target.name && s.limits !== null);
    expect(sBefore).toBeTruthy();

    const o = (await pool.query<{ id: string; item: string; amount: string; pay: string }>(
      `select o.id, i.id item, i.line_net::text amount, p.id pay
         from orders o join order_items i on i.order_id = o.id join payments p on p.order_id = o.id
        where o.store_id = ${STORE} and o.paid_on between $1::date and $2::date and ${FIRST("o.id")} = $3
          and i.external_line = (select min(i2.external_line) from order_items i2 where i2.order_id = o.id)
        order by o.external_id limit 1`,
      [FROM, TO, target.id],
    )).rows[0]!;
    const A = Number(o.amount);
    const C = 12_000;
    const rf = (await pool.query<{ id: string }>(
      `insert into refunds (store_id, order_id, payment_id, external_ref, amount, refunded_at, status, evidence_ref)
       values (${STORE}, $1, $2, 'RF-A4', $3, '2026-12-10T09:00:00+07:00', 'confirmed', 'bukti') returning id`,
      [o.id, o.pay, A],
    )).rows[0]!;
    await pool.query(
      `insert into refund_lines (store_id, order_id, refund_id, item_id, amount, cost_reversed) values (${STORE}, $1, $2, $3, $4, $5)`,
      [o.id, rf.id, o.item, A, C],
    );

    const rowsAfter = await listProducts();
    const b = rowsBefore.find((r) => r.name === target.name)!;
    const a = rowsAfter.find((r) => r.name === target.name)!;
    expect(money(a.contribution)).toBe(money(b.contribution) - A + C);
    for (const r of rowsAfter.filter((x) => x.name !== target.name)) expect(r.contribution).toEqual(rowsBefore.find((x) => x.name === r.name)!.contribution);

    const sAfter = (await suggestions()).find((s) => s.key === sBefore!.key)!;
    expect(Number(sAfter.limits!.cpa_limit)).toBeLessThan(Number(sBefore!.limits!.cpa_limit));
  });

  it("refund yang belum dikonfirmasi tidak dihitung", async () => {
    const rowsBefore = await listProducts();
    const o = (await pool.query<{ id: string; pay: string }>(
      `select o.id, p.id pay from orders o join payments p on p.order_id = o.id
        where o.store_id = ${STORE} and o.paid_on between $1::date and $2::date and ${FIRST("o.id")} = $3
        order by o.external_id desc limit 1`,
      [FROM, TO, target.id],
    )).rows[0]!;
    await pool.query(
      `insert into refunds (store_id, order_id, payment_id, external_ref, amount, status) values (${STORE}, $1, $2, 'RF-A4-PENDING', 50000, 'pending')`,
      [o.id, o.pay],
    );
    const rowsAfter = await listProducts();
    expect(rowsAfter.find((r) => r.name === target.name)!.contribution).toEqual(rowsBefore.find((r) => r.name === target.name)!.contribution);
  });

  it("biaya terikat order di luar tarif masuk ke produk itu saja", async () => {
    const rowsBefore = await listProducts();
    const sBefore = (await suggestions()).find((s) => s.product_name === target.name && s.limits !== null)!;
    const o = (await pool.query<{ id: string; paid_on: string }>(
      `select o.id, o.paid_on::text from orders o
        where o.store_id = ${STORE} and o.paid_on between $1::date and $2::date and ${FIRST("o.id")} = $3
        order by o.external_id limit 1`,
      [FROM, TO, target.id],
    )).rows[0]!;
    const D = 45_000;
    await pool.query(
      `insert into expenses (store_id, order_id, cost_class, category, amount, booked_on, source, external_ref)
       values (${STORE}, $1, 'variable', 'payment_gateway', $2, $3::date, 'manual', 'UJI-A4-GATEWAY')`,
      [o.id, D, o.paid_on],
    );
    const rowsAfter = await listProducts();
    const b = rowsBefore.find((r) => r.name === target.name)!;
    const a = rowsAfter.find((r) => r.name === target.name)!;
    expect(money(a.contribution)).toBe(money(b.contribution) - D);
    for (const r of rowsAfter.filter((x) => x.name !== target.name)) expect(r.contribution).toEqual(rowsBefore.find((x) => x.name === r.name)!.contribution);
    const sAfter = (await suggestions()).find((s) => s.key === sBefore.key)!;
    expect(Number(sAfter.limits!.cpa_limit)).toBeLessThan(Number(sBefore.limits!.cpa_limit));
  });

  it("laporan keuangan tidak diubah oleh perhitungan per produk: omzet lunas tetap, biaya tercatat mengikuti pembukuan", async () => {
    const f = await finance();
    expect(line(f, "paid_revenue")).toBe("52007000");
    // refund 10 Des terkonfirmasi tampil di laporan; angka kontrol tanpa refund diuji pada tes pertama
    expect(Number(line(f, "refunds"))).toBeGreaterThan(0);
  });
});
