// Mode live: ringkasan, iklan, saran, target dan pagu dibaca dari tabel asli (order, sinkron Meta, rencana bulanan),
// bukan dari sim_fixtures. DB kosong tanpa seed; tanggal mengikuti jam sistem seperti produksi.
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { migrate } from "../../scripts/lib/migrate";
import { dayToDate, dateToDay, wibDate } from "../../src/domain/metrics";
import { effectivePermissions } from "../../src/domain/permissions";
import type { AuthContext } from "../../src/server/auth";
import { UNRESTRICTED } from "../../src/server/auth-grants";
import { buildAdsInsights } from "../../src/server/ads";
import { buildOverview } from "../../src/server/overview";
import { parsePeriod } from "../../src/server/params";
import { getRepository } from "../../src/server/repo";
import { registerAdAccount } from "../../src/server/meta/accounts";
import { FakeMetaSource } from "../../src/server/meta/source";
import { runDailySync } from "../../src/server/meta/sync";
import { getPool } from "../../src/server/db/pool";
import { LIVE_IDENTITY_KEY, LIVE_MFA_KEY, LIVE_SESSION_SECRET } from "../kunci-uji-live";
import { tempDatabase } from "./helpers";
import { deps, row } from "./meta-helpers";

const serverUrl = inject("serverUrl");
const saved = { ...process.env };
const STORE = "utama";
const now = new Date();
const today = wibDate(now);
// Jendela saran matang live = 14 s.d. 8 hari lalu.
const matured = dayToDate(dateToDay(today) - 10);

let db: Awaited<ReturnType<typeof tempDatabase>>;
let pool: Pool;
let ctx: AuthContext;

beforeAll(async () => {
  db = await tempDatabase(serverUrl);
  await migrate(db.url);
  Object.assign(process.env, {
    APP_MODE: "live",
    DATABASE_URL: db.url,
    SESSION_SECRET: LIVE_SESSION_SECRET,
    MFA_ENCRYPTION_KEY: LIVE_MFA_KEY,
    IDENTITY_KEY: LIVE_IDENTITY_KEY,
    CONNECTORS_ENABLED: "false",
  });
  pool = new Pool({ connectionString: db.url, max: 2 });
  const id = async (sql: string, args: unknown[] = []) => (await pool.query<{ id: string }>(sql, args)).rows[0]!.id;

  const store = await id("insert into stores (code, external_id, name) values ($1, 'ext-utama', 'Toko Utama') returning id::text", [STORE]);
  const user = await id("insert into users (login, display_name, roles) values ('pemilik@toko.internal', 'Pemilik', array['owner']) returning id::text");
  const product = await id("insert into products (sku, name, price, readiness, sales_status) values ('SKU-1', 'Produk Nyata', 150000, 'ready', 'active') returning id::text");
  await pool.query("insert into product_map (product_id, store_id, external_variant_id) values ($1, $2, 'v1')", [product, store]);
  const order = await id(
    `insert into orders (store_id, external_id, ordered_at, paid_at, order_status, payment_status, goods_net, invoice_total)
     values ($1, 'NYATA-1', $2, $2, 'confirmed', 'paid', 150000, 150000) returning id::text`,
    [store, now],
  );
  await pool.query("insert into order_items (store_id, order_id, product_id, external_line, qty, line_net) values ($1, $2, $3, '1', 1, 150000)", [store, order, product]);

  const connection = await id("insert into connections (store_id, provider, external_account, mode, status) values ($1, 'meta', 'akun-1', 'simulation', 'connected') returning id::text", [store]);
  const src = new FakeMetaSource();
  const identity = { accountExt: "7000000001", name: "Akun uji", currency: "IDR", timezoneName: "Asia/Jakarta" };
  src.setIdentity(identity);
  const accountId = await registerAdAccount(pool, { connectionId: connection, identity, storeId: store, startsOn: matured });
  src.putDaily(identity.accountExt, [row("9201", today, "50000"), row("9201", matured, "70000")]);
  const sync = await runDailySync(pool, deps(src, now.toISOString()), { accountId, kind: "backfill" });
  expect(sync.status).toBe("published");

  await pool.query(
    `insert into monthly_plans (store_id, month, basis, revenue_goal, spend_limit, version, reason, changed_by, approved_by)
     values ($1, $2::date, 'paid_revenue', 30000000, 9000000, 1, 'uji', $3, $3)`,
    [store, `${today.slice(0, 7)}-01`, user],
  );

  ctx = {
    user: { id: user, login: "pemilik@toko.internal", name: "Pemilik", initials: "PM", role: "owner", roles: ["owner"] },
    role: "owner",
    storeId: STORE,
    storeUuid: store,
    grants: UNRESTRICTED,
    permissions: effectivePermissions(["owner"], false),
    simulation: false,
    sessionId: null,
    mfaVerifiedAt: null,
  };
});

afterAll(async () => {
  await getPool().end().catch(() => {});
  await pool.end();
  await db.drop();
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
});

const period = () => {
  const p = parsePeriod({ from: today, to: today });
  if (!p.ok) throw new Error("periode ditolak");
  return p.value;
};

describe("repository live membaca tabel asli", () => {
  it("order, iklan, insight, target dan pagu berasal dari tabel", async () => {
    const repo = getRepository();
    expect((await repo.getOrders(STORE)).map((o) => [o.id, o.amount, o.status])).toEqual([["NYATA-1", 150000, "Lunas"]]);
    expect((await repo.getAds(STORE)).map((a) => a.ext)).toEqual(["9201"]);
    expect((await repo.getInsights(STORE)).map((i) => i.spend).sort()).toEqual([50000, 70000]);
    expect(await repo.getGoalBase(STORE)).toBe(30_000_000);
    expect(await repo.getAdBudget(STORE)).toBe(9_000_000);
  });

  it("ringkasan hari ini = 1 order Rp150.000 dan belanja Rp50.000, target dari rencana bulan berjalan", async () => {
    const o = await buildOverview(ctx, period());
    expect(Number(o.metrics.paid_revenue.value)).toBe(150_000);
    expect(Number(o.metrics.ad_spend.value)).toBe(50_000);
    expect(Number(o.metrics.paid_orders.value)).toBe(1);
    expect(o.target?.goal).toBe("30000000");
  });

  it("layar iklan: baris dari sinkron Meta, saran memakai rentang matang dari tabel, tanpa teks data sintetis", async () => {
    const a = await buildAdsInsights(ctx, period());
    expect(a.rows).toHaveLength(1);
    expect(Number(a.rows[0]!.spend)).toBe(50_000);
    expect(a.unattributed_orders).toBe(1);
    expect(a.rows[0]!.suggestion?.current?.spend).toBe("70000");
    expect(JSON.stringify(a)).not.toMatch(/1–15 Des|sintetis/);
  });
});
