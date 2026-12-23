// Mode live: ringkasan, gross profit, iklan, saran, target dan pagu dihitung dari tabel asli (order, sinkron Meta,
// rencana bulanan), bukan dari sim_fixtures. DB kosong tanpa seed; jam sistem dikunci supaya angkanya pasti.
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { migrate } from "../../scripts/lib/migrate";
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
const now = new Date("2027-02-15T05:00:00Z"); // 15 Feb 12.00 WIB
const paidDay = "2027-02-14";
// Jendela saran matang live = 14 s.d. 8 hari lalu (1-7 Feb).
const matured = "2027-02-05";

let db: Awaited<ReturnType<typeof tempDatabase>>;
let pool: Pool;
let ctx: AuthContext;

beforeAll(async () => {
  vi.useFakeTimers({ now, toFake: ["Date"] });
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
    [store, `${paidDay}T10:00:00+07:00`],
  );
  await pool.query("insert into order_items (store_id, order_id, product_id, external_line, qty, line_net) values ($1, $2, $3, '1', 1, 150000)", [store, order, product]);

  const connection = await id("insert into connections (store_id, provider, external_account, mode, status) values ($1, 'meta', 'akun-1', 'simulation', 'connected') returning id::text", [store]);
  const src = new FakeMetaSource();
  const identity = { accountExt: "7000000001", name: "Akun uji", currency: "IDR", timezoneName: "Asia/Jakarta" };
  src.setIdentity(identity);
  const accountId = await registerAdAccount(pool, { connectionId: connection, identity, storeId: store, startsOn: matured });
  src.putDaily(identity.accountExt, [row("9201", paidDay, "50000"), row("9201", matured, "70000")]);
  const sync = await runDailySync(pool, deps(src, now.toISOString()), { accountId, kind: "backfill" });
  expect(sync.status).toBe("published");

  await pool.query(
    `insert into monthly_plans (store_id, month, basis, revenue_goal, spend_limit, version, reason, changed_by, approved_by)
     values ($1, $2::date, 'paid_revenue', 30000000, 9000000, 1, 'uji', $3, $3)`,
    [store, "2027-02-01", user],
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
  vi.useRealTimers();
});

// Periode bawaan layar: 1-15 Feb.
const period = () => {
  const p = parsePeriod({});
  if (!p.ok) throw new Error("periode ditolak");
  return p.value;
};

describe("repository live membaca tabel asli", () => {
  it("order, iklan, insight, target dan pagu berasal dari tabel", async () => {
    const repo = getRepository();
    expect((await repo.getOrders(STORE)).map((o) => [o.id, o.date, o.amount, o.status])).toEqual([["NYATA-1", paidDay, 150000, "Lunas"]]);
    expect((await repo.getAds(STORE)).map((a) => a.ext)).toEqual(["9201"]);
    expect((await repo.getInsights(STORE)).map((i) => [i.date, i.spend])).toEqual([[matured, 70000], [paidDay, 50000]]);
    expect(await repo.getGoalBase(STORE)).toBe(30_000_000);
    expect(await repo.getAdBudget(STORE)).toBe(9_000_000);
  });

  it("ringkasan: omzet 150.000, belanja 120.000, gross profit 30.000, ROAS 1,25 dan target bulan berjalan", async () => {
    const o = await buildOverview(ctx, period());
    expect(o.metrics.paid_revenue.value).toBe("150000");
    expect(o.metrics.paid_orders.value).toBe(1);
    expect(o.metrics.ad_spend.value).toBe("120000");
    expect(o.metrics.gross_profit.value).toBe("30000");
    expect(o.metrics.roas.value).toBe(1.25);
    expect(o.target).toMatchObject({ goal: "30000000", actual: "150000", remaining: "29850000", spend_limit: "9000000", days_in_month: 28, configured: true });
  });

  it("layar iklan: baris dari sinkron Meta, saran memakai rentang matang dari tabel, tanpa teks data sintetis", async () => {
    const a = await buildAdsInsights(ctx, period());
    expect(a.rows).toHaveLength(1);
    expect(a.rows[0]!.spend).toBe("120000");
    expect(a.summary.spend).toBe("120000");
    expect(a.unattributed_orders).toBe(1);
    expect(a.rows[0]!.suggestion?.current?.spend).toBe("70000");
    expect(JSON.stringify(a)).not.toMatch(/1–15 Des|sintetis/);
  });

  it("target berbasis gross profit: aktual = omzet lunas dikurangi belanja Meta", async () => {
    await pool.query(
      `insert into monthly_plans (store_id, month, basis, revenue_goal, spend_limit, version, reason, changed_by, approved_by)
       values ($1, '2027-02-01', 'gross_profit', 1000000, 9000000, 2, 'uji', $2, $2)`,
      [ctx.storeUuid, ctx.user.id],
    );
    const o = await buildOverview(ctx, period());
    expect(o.target).toMatchObject({ basis: "gross_profit", goal: "1000000", actual: "30000", pct: 3 });
  });
});
