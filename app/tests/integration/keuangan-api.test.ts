// API keuangan dan target dengan sesi nyata (login → auth_sessions) pada database sementara berisi seed.
// Memeriksa peran, isolasi toko (F13), MFA untuk tulis, idempotensi biaya, pencairan, kunci optimis target.
import { randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";

let sid = "";
vi.mock("@/server/session", () => ({ getSession: async () => (sid ? { sid } : {}) }));

import { GET as getFinance } from "@/app/api/v1/finance/route";
import { GET as getFunds } from "@/app/api/v1/finance/funds/route";
import { GET as getExpenses, POST as postExpense } from "@/app/api/v1/finance/expenses/route";
import { POST as voidExpense } from "@/app/api/v1/finance/expenses/[id]/void/route";
import { GET as getCosts, POST as postCost } from "@/app/api/v1/finance/costs/route";
import { POST as reconcile } from "@/app/api/v1/finance/payouts/[id]/reconcile/route";
import { POST as postExport } from "@/app/api/v1/exports/route";
import { GET as getOverview } from "@/app/api/v1/overview/route";
import { GET as getTargets, POST as postTargets } from "@/app/api/v1/targets/route";
import { PUT as putTarget } from "@/app/api/v1/targets/[id]/route";
import { POST as postStale } from "@/app/api/v1/demo/meta-stale/route";
import { createDatabase, dropDatabase } from "../../scripts/lib/admin";
import { migrate } from "../../scripts/lib/migrate";
import { SEED_USERS, seedTestData } from "../../scripts/lib/seed";
import { loginWithPassword } from "../../src/server/auth-login";
import { withDatabase } from "../../src/server/db/url";
import { resetDemoState } from "../../src/server/demo-state";
import type { ApiError, FinanceCostsResponse, FinanceExpense, FinanceExpensesResponse, FinanceFundsResponse, FinanceResponse, OverviewResponse, TargetResponse } from "../../src/types/api";
import { lolosMfa, MFA_KEY, get, newPool, params, send, useTestMode } from "./auth-helpers";

const serverUrl = inject("serverUrl");
const dbName = `ng_it_fin_${process.pid}_${randomBytes(3).toString("hex")}`;
const pw = Object.fromEntries(SEED_USERS.map((u) => [u.login, randomBytes(9).toString("base64url")]));
const sessions: Record<string, string> = {};
let pool: Pool;

const body = async <T>(r: Response) => (await r.json()) as T;
const as = (k: keyof typeof sessions | null) => {
  sid = k ? sessions[k]! : "";
};
const line = (f: FinanceResponse, key: string) => f.statement.lines.find((l) => l.key === key)!;
const mfa = (k: string) => pool.query("update auth_sessions set mfa_verified_at = now() where id = $1", [sessions[k]]);
const fin = async (q = "") => body<FinanceResponse>(await getFinance(get(`/finance${q}`)));
const tgt = async (q = "") => body<TargetResponse>(await getTargets(get(`/targets${q}`)));
const put = (b: unknown, month = "2026-12") => putTarget(send("PUT", `/targets/${month}`, b), params(month));
const expense = (b: Record<string, unknown> = {}) => postExpense(send("POST", "/finance/expenses", { category: "tools", amount: 100_000, booked_on: "2026-12-10", external_ref: "INV-1", ...b }));
const outboxKinds = async () => (await pool.query<{ k: string }>("select entity_kind k from change_outbox o join stores s on s.id = o.store_id where s.code = 'store-demo' order by o.revision")).rows.map((r) => r.k);

beforeAll(async () => {
  await createDatabase(serverUrl, dbName);
  const url = withDatabase(serverUrl, dbName);
  await migrate(url);
  await seedTestData(url, pw);
  useTestMode(url);
  pool = newPool(url);
  for (const k of ["owner", "finance", "cs", "viewer", "marketing", "cs-b"] as const) {
    const u = SEED_USERS.find((x) => x.key === k)!;
    const r = await loginWithPassword(pool, { login: u.login, password: pw[u.login]!, ip: null, userAgent: "vitest", mfaKey: MFA_KEY });
    if (r.status !== "ok") throw new Error(`login ${k}: ${r.status}`);
    sessions[k] = r.sessionId;
    await lolosMfa(pool, r.sessionId);
  }
}, 90_000);
afterAll(async () => {
  await pool.end();
  await (await import("../../src/server/db/pool")).closePool?.().catch(() => undefined);
  await dropDatabase(serverUrl, dbName).catch(() => undefined);
});

describe("laporan dari PostgreSQL lewat API (mode test)", () => {
  it("angka kontrol sama dengan demo; pagu dari rencana; pencairan tersedia", async () => {
    as("owner");
    const f = await fin();
    const v = (k: string) => line(f, k).amount;
    expect([v("paid_revenue"), v("hpp"), v("gross_profit"), v("variable_costs"), v("ad_spend"), v("contribution_after_ads"), v("operating_costs"), v("operating_profit")]).toEqual([
      "52007000", "6276000", "45731000", "1300175", "12729000", "31701825", "3525000", "28176825",
    ]);
    expect(f.counts).toMatchObject({ paid_orders: 523, pending_orders: 22, refunds: 0 });
    expect(f.statement.provisional).toBe(false);
    expect(f.budget).toMatchObject({ month: "2026-12", limit: "24000000", spent: "12729000", remaining: "11271000", topups: "10000000", topup_count: 2 });
    expect(f.funds_available).toBe(true);
    expect(f.can_write).toBe(true);
    const o = await body<OverviewResponse>(await getOverview(get("/overview")));
    expect(o.metrics.operating_profit.value).toBe("28176825");
    // Keputusan MZ 23 Des 2026: gross profit Ringkasan = omzet lunas − belanja Meta (52.007.000 − 12.729.000),
    // bukan lagi laba kotor laporan (45.731.000, tetap ada di /finance).
    expect(o.metrics.gross_profit.value).toBe("39278000");
  });

  it("keuangan boleh; marketing, CS dan pengamat ditolak tanpa data (U12)", async () => {
    as("finance");
    expect((await getFinance(get("/finance"))).status).toBe(200);
    expect((await getFunds(get("/finance/funds"))).status).toBe(200);
    for (const k of ["marketing", "cs", "viewer"] as const) {
      as(k);
      for (const r of [await getFinance(get("/finance")), await getExpenses(get("/finance/expenses")), await getCosts(get("/finance/costs")), await getFunds(get("/finance/funds"))]) {
        expect(r.status, k).toBe(403);
        expect(await r.text()).not.toMatch(/52007000|Omzet/);
      }
      expect((await expense()).status, k).toBe(403);
    }
    as(null);
    expect((await getFinance(get("/finance"))).status).toBe(401);
  });

  it("F13: CS toko B membuka URL dan ekspor keuangan toko lain → 403 tanpa data; pemilik tidak bisa menyebut toko lain lewat parameter", async () => {
    as("cs-b");
    for (const r of [await getFinance(get("/finance?store_id=store-demo")), await getExpenses(get("/finance/expenses?store=store-demo")), await getFunds(get("/finance/funds?store_id=store-demo"))]) {
      expect(r.status).toBe(403);
      expect(await r.text()).not.toMatch(/52007000|SIM-PO|SIM-FEE/);
    }
    expect((await postExport(send("POST", "/exports", { kind: "finance", store_id: "store-demo", filters: {} }))).status).toBe(403);
    expect((await postExport(send("POST", "/exports", { kind: "finance", filters: {} }))).status).toBe(403); // CS tanpa finance.read
    as("owner");
    const r = await getFinance(get("/finance?store_id=store-b"));
    expect(r.status).toBe(403);
    expect((await body<ApiError>(r)).error.code).toBe("FORBIDDEN_STORE");
    const aud = await pool.query("select count(*)::int n from audit_log where action = 'access.denied' and entity = 'store'");
    expect(aud.rows[0].n).toBeGreaterThan(0);
  });

  it("pemilik pindah ke toko B: laporan, pagu dan biaya hanya milik toko B", async () => {
    as("owner");
    const store = (await pool.query<{ id: string }>("select id from stores where code = 'store-b'")).rows[0]!.id;
    await pool.query("update auth_sessions set store_id = $2 where id = $1", [sessions.owner, store]);
    try {
      const f = await fin();
      expect(f.scope.store_id).toBe("store-b");
      expect(line(f, "paid_revenue").amount).not.toBe("52007000");
      expect(f.budget.limit).toBe("5000000");
      expect(f.funds_available).toBe(true);
      const fu = await body<FinanceFundsResponse>(await getFunds(get("/finance/funds")));
      expect(fu.payouts).toEqual([]);
      const ex = await body<FinanceExpensesResponse>(await getExpenses(get("/finance/expenses")));
      expect(ex.rows.every((r) => !r.external_ref?.includes("store-demo"))).toBe(true);
    } finally {
      await pool.query("update auth_sessions set store_id = (select id from stores where code = 'store-demo') where id = $1", [sessions.owner]);
    }
  });
});

describe("tulis keuangan: MFA, idempotensi, audit, outbox", () => {
  it("tanpa MFA segar → 403 MFA_*; dengan MFA → 201 dan satu revisi outbox + audit", async () => {
    as("finance");
    const r = await expense({ external_ref: "INV-MFA" });
    expect(r.status).toBe(403);
    expect(["MFA_REQUIRED", "MFA_ENROLL_REQUIRED"]).toContain((await body<ApiError>(r)).error.code);
    await mfa("finance");
    const before = (await outboxKinds()).length;
    const ok = await expense({ external_ref: "INV-MFA", category: "vps", amount: 150_000 });
    expect(ok.status).toBe(201);
    const e = (await body<{ expense: FinanceExpense }>(ok)).expense;
    expect(e).toMatchObject({ category: "vps", cost_class: "operating", amount: "150000", source: "manual", created_by: "Dewi" });
    const kinds = await outboxKinds();
    expect(kinds.length).toBe(before + 1);
    expect(kinds.at(-1)).toBe("payment");
    const aud = await pool.query("select count(*)::int n from audit_log where action = 'finance.expense.create' and entity_id = $1", [e.id]);
    expect(aud.rows[0].n).toBe(1);
    // laba rugi memuat biaya pada tanggal pembukuan
    expect(line(await fin(), "operating_costs").amount).toBe("3675000");
    expect(line(await fin(), "gross_profit").amount).toBe("45731000");
  });

  it("referensi sama: isi sama → idempoten (tanpa revisi baru); isi berbeda → 409; satu baris di database", async () => {
    as("finance");
    const before = (await outboxKinds()).length;
    const again = await expense({ external_ref: "INV-MFA", category: "vps", amount: 150_000 });
    expect(again.status).toBe(200);
    expect((await body<{ created: boolean }>(again)).created).toBe(false);
    expect((await outboxKinds()).length).toBe(before);
    expect((await expense({ external_ref: "INV-MFA", category: "vps", amount: 1 })).status).toBe(409);
    const n = await pool.query("select count(*)::int n from expenses where external_ref = 'INV-MFA'");
    expect(n.rows[0].n).toBe(1);
  });

  it("dua permintaan serentak dengan referensi sama: tepat satu dibuat", async () => {
    as("finance");
    const [a, b] = await Promise.all([expense({ external_ref: "INV-RACE", amount: 777 }), expense({ external_ref: "INV-RACE", amount: 777 })]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    const n = await pool.query("select count(*)::int n from expenses where external_ref = 'INV-RACE'");
    expect(n.rows[0].n).toBe(1);
  });

  it("validasi 422; batalkan dengan alasan; fee dari penyedia tidak bisa dibatalkan dari API; tanggal depan ditolak", async () => {
    as("finance");
    for (const b of [{ category: "ad_spend" }, { amount: -5 }, { booked_on: "2099-01-01" }, { external_ref: undefined }]) {
      expect((await expense({ external_ref: "X", ...b })).status, JSON.stringify(b)).toBe(422);
    }
    const e = (await body<{ expense: FinanceExpense }>(await expense({ external_ref: "INV-VOID", category: "salary", amount: 500_000 }))).expense;
    const base = Number(line(await fin(), "operating_costs").amount);
    expect((await voidExpense(send("POST", "x", { reason: "a" }), params(e.id))).status).toBe(422);
    expect((await voidExpense(send("POST", "x", { reason: "Salah input" }), params(e.id))).status).toBe(200);
    expect(Number(line(await fin(), "operating_costs").amount)).toBe(base - 500_000);
    expect((await voidExpense(send("POST", "x", { reason: "Salah input" }), params(e.id))).status).toBe(409);
    expect((await voidExpense(send("POST", "x", { reason: "Coba" }), params("bukan-uuid"))).status).toBe(404);
    const list = await body<FinanceExpensesResponse>(await getExpenses(get("/finance/expenses?from=2026-12-10&to=2026-12-10")));
    expect(list.rows.find((r) => r.id === e.id)).toMatchObject({ voided: true, void_reason: "Salah input" });
    // biaya milik toko lain tidak bisa dibatalkan
    const other = (await pool.query<{ id: string }>("select e.id from expenses e join stores s on s.id = e.store_id where s.code = 'store-b' limit 1")).rows[0]!.id;
    expect((await voidExpense(send("POST", "x", { reason: "Lintas toko" }), params(other))).status).toBe(404);
  });

  it("daftar biaya: filter jenis, total aktif dan cursor", async () => {
    as("owner");
    const all = await body<FinanceExpensesResponse>(await getExpenses(get("/finance/expenses?from=2026-12-01&to=2026-12-15&limit=100&kelas=variable")));
    expect(all.rows.every((r) => r.cost_class === "variable")).toBe(true);
    expect(all.total_amount).toBe("1300175");
    const p1 = await body<FinanceExpensesResponse>(await getExpenses(get("/finance/expenses?from=2026-12-01&to=2026-12-15&limit=10")));
    expect(p1.next_cursor).toBe("10");
    const p2 = await body<FinanceExpensesResponse>(await getExpenses(get("/finance/expenses?from=2026-12-01&to=2026-12-15&limit=10&cursor=10")));
    expect(p2.rows.some((r) => p1.rows.some((x) => x.id === r.id))).toBe(false);
  });
});

describe("HPP berversi lewat API", () => {
  it("nol harus dikonfirmasi; versi ganda 409; produk toko lain 404; versi baru tercatat", async () => {
    as("finance");
    await mfa("finance");
    const c = await body<FinanceCostsResponse>(await getCosts(get("/finance/costs")));
    expect(c.editable).toBe(true);
    expect(c.rows).toHaveLength(6);
    const p = c.rows[0]!;
    const mk = (b: Record<string, unknown>) => postCost(send("POST", "/finance/costs", { product_id: p.product_id, unit_cost: 15_000, effective_on: "2026-12-10", reason: "Naik harga bahan", zero_confirmed: false, ...b }));
    expect((await mk({ unit_cost: 0 })).status).toBe(422);
    expect((await mk({ unit_cost: 5, zero_confirmed: true })).status).toBe(422);
    expect((await mk({ reason: "" })).status).toBe(422);
    const bProduct = (await pool.query<{ id: string }>("select pm.product_id id from product_map pm join stores s on s.id = pm.store_id where s.code = 'store-b' limit 1")).rows[0]!.id;
    expect((await mk({ product_id: bProduct })).status).toBe(404);
    expect((await mk({})).status).toBe(201);
    expect((await mk({})).status).toBe(409);
    expect((await mk({ unit_cost: 0, zero_confirmed: true, effective_on: "2026-12-11" })).status).toBe(201);
    const after = (await body<FinanceCostsResponse>(await getCosts(get("/finance/costs")))).rows.find((r) => r.product_id === p.product_id)!;
    expect(after.versions.map((v) => v.unit_cost)).toEqual(["0", "15000", "12000"]);
    expect(after.versions[0]).toMatchObject({ zero_confirmed: true });
    // order lama punya snapshot HPP sehingga laba kotor periode tidak berubah
    expect(line(await fin(), "hpp").amount).toBe("6276000");
    expect((await outboxKinds()).filter((k) => k === "product").length).toBe(2);
  });
});

describe("pencairan dan rekonsiliasi lewat API", () => {
  it("hasil harus sesuai selisih; belum masuk bank ditolak; catatan bertambah (append-only) dan terbaca", async () => {
    as("finance");
    await mfa("finance");
    const f = await body<FinanceFundsResponse>(await getFunds(get("/finance/funds?from=2026-12-01&to=2026-12-15")));
    const [p3, p2, p1] = f.payouts;
    const rc = (id: string, b: Record<string, unknown>) => reconcile(send("POST", "x", b), params(id));
    expect((await rc(p3!.id, { outcome: "matched", reason: "Sudah cocok" })).status).toBe(422); // belum masuk bank
    expect((await rc(p2!.id, { outcome: "matched", reason: "Sudah cocok" })).status).toBe(422); // ada selisih Rp2.500
    expect((await rc(p1!.id, { outcome: "difference_explained", reason: "Dijelaskan" })).status).toBe(422); // tidak ada selisih
    expect((await rc(p2!.id, { outcome: "difference_explained", reason: "x" })).status).toBe(422); // alasan pendek
    expect((await rc("bukan-uuid", { outcome: "matched", reason: "Sudah cocok" })).status).toBe(404);
    const ok = await rc(p2!.id, { outcome: "difference_explained", reason: "Biaya admin bank Rp2.500", evidence_ref: "MUT-0912" });
    expect(ok.status).toBe(201);
    expect((await body<{ difference: string }>(ok)).difference).toBe("2500");
    expect((await rc(p1!.id, { outcome: "matched", reason: "Cocok dengan mutasi" })).status).toBe(201);
    const after = await body<FinanceFundsResponse>(await getFunds(get("/finance/funds?from=2026-12-01&to=2026-12-15")));
    expect(after.payouts.find((p) => p.id === p2!.id)!.reconciliation).toMatchObject({ outcome: "difference_explained", reason: "Biaya admin bank Rp2.500" });
    expect(after.payouts.find((p) => p.id === p1!.id)!.reconciliation).toMatchObject({ outcome: "matched" });
    expect(after.payouts.find((p) => p.id === p3!.id)!.reconciliation).toBeNull();
    const n = await pool.query("select count(*)::int n from payout_reconciliations");
    expect(n.rows[0].n).toBe(2);
    expect((await pool.query("select count(*)::int n from audit_log where action = 'finance.payout.reconcile'")).rows[0].n).toBe(2);
    // pencairan tidak mengubah omzet atau biaya laporan
    expect(line(await fin(), "paid_revenue").amount).toBe("52007000");
  });
});

describe("refund dalam laporan, target dan Ringkasan", () => {
  it("refund pada tanggal konfirmasi: laporan memunculkan baris refund; basis penjualan bersih mengurangi realisasi target", async () => {
    // refund penuh atas satu order Des yang sudah lunas, dikonfirmasi 10 Des (HPP Rp12.000 pulih)
    const o = (await pool.query<{ id: string; item: string; store: string; amount: string; pay: string }>(
      `select o.id, i.id item, o.store_id store, i.line_net::text amount, p.id pay
         from orders o join order_items i on i.order_id = o.id join payments p on p.order_id = o.id join stores s on s.id = o.store_id
        where s.code = 'store-demo' and o.paid_on = '2026-12-05' order by o.external_id limit 1`,
    )).rows[0]!;
    const rf = (await pool.query<{ id: string }>(
      "insert into refunds (store_id, order_id, payment_id, external_ref, amount, refunded_at, status, evidence_ref) values ($1, $2, $3, 'RF-API', $4, '2026-12-10T09:00:00+07:00', 'confirmed', 'bukti') returning id",
      [o.store, o.id, o.pay, o.amount],
    )).rows[0]!;
    await pool.query("insert into refund_lines (store_id, order_id, refund_id, item_id, amount, cost_reversed) values ($1, $2, $3, $4, $5, 12000)", [o.store, o.id, rf.id, o.item, o.amount]);
    const refund = Number(o.amount);

    as("owner");
    const f = await fin();
    expect(line(f, "paid_revenue").amount).toBe("52007000"); // omzet tidak berubah (dibayar 5 Des)
    expect(line(f, "refunds").amount).toBe(String(refund));
    expect(line(f, "net_sales").amount).toBe(String(52_007_000 - refund));
    expect(line(f, "hpp").amount).toBe(String(6_276_000 - 12_000));
    expect(f.counts.refunds).toBe(1);
    // periode sebelum tanggal refund tidak melihatnya
    expect(line(await fin("?from=2026-12-01&to=2026-12-09"), "refunds").amount).toBe("0");

    const o2 = await body<OverviewResponse>(await getOverview(get("/overview")));
    // Gross profit (keputusan MZ) memakai omzet lunas apa adanya: refund tidak menguranginya.
    expect(o2.metrics.gross_profit.value).toBe("39278000");
    expect(o2.metrics.paid_revenue.value).toBe("52007000");

    // basis target: omzet lunas tidak berubah, penjualan bersih berkurang sebesar refund
    await mfa("owner");
    expect((await tgt()).target).toMatchObject({ actual: "52007000", basis: "paid_revenue" });
    expect((await put({ goal: 80_000_000, revision: 1, reason: "Dasar penjualan bersih", basis: "net_sales" })).status).toBe(200);
    const net = await tgt();
    expect(net.target).toMatchObject({ actual: String(52_007_000 - refund), basis: "net_sales", revision: 2 });
    expect(net.pnl!.days.at(-1)!.cumulative).toBe(net.target.actual); // akumulasi memakai metrik dasar target
    const o3 = await body<OverviewResponse>(await getOverview(get("/overview")));
    expect(o3.target!.actual).toBe(String(52_007_000 - refund));
    expect((await put({ goal: 80_000_000, revision: 2, reason: "Kembali ke omzet", basis: "paid_revenue" })).status).toBe(200);
    expect((await put({ goal: 80_000_000, revision: 3, reason: "Dasar gross profit", basis: "gross_profit" })).status).toBe(200);
    expect((await tgt()).target).toMatchObject({ actual: "39278000", actual_state: "complete", basis: "gross_profit", revision: 4 });
    as("viewer");
    expect((await tgt()).target).toMatchObject({ actual: null, pct: null, actual_state: "unavailable" });
    as("owner");
    expect((await put({ goal: 80_000_000, revision: 4, reason: "Kembali ke omzet", basis: "paid_revenue" })).status).toBe(200);
    expect((await tgt()).target.actual).toBe("52007000");
    // ekspor memuat baris refund
    const csv = await (await postExport(send("POST", "/exports", { kind: "finance", filters: { from: "2026-12-01", to: "2026-12-15" } }))).text();
    expect(csv).toContain("Refund");
    expect(csv).toContain("Penjualan bersih");
  });
});

describe("target berversi di database", () => {
  it("revisi awal dari seed; revisi baru menyimpan pagu, pelaku dan alasan; versi naik; outbox 'target'", async () => {
    as("owner");
    await mfa("owner");
    const t = await tgt();
    expect(t.history.at(-1)).toMatchObject({ revision: 1, goal: "80000000", reason: "Target awal bulan (data simulasi)", changed_by: "Sistem" });
    const cur = t.target.revision;
    const before = (await outboxKinds()).filter((k) => k === "target").length;
    const w = [...Array(30).fill(322), 340];
    const r = await put({ goal: 90_000_000, revision: cur, reason: "Kampanye Natal", spend_limit: 30_000_000, test_limit: 2_000_000, day_weights: w });
    expect(r.status).toBe(200);
    const n = await tgt();
    expect(n.target).toMatchObject({ goal: "90000000", revision: cur + 1, spend_limit: "30000000", test_limit: "2000000", configured: true });
    expect(n.target.day_weights).toEqual(w);
    expect(n.history[0]).toMatchObject({ revision: cur + 1, reason: "Kampanye Natal", changed_by: "Mas Zen", spend_limit: "30000000", custom_weights: true });
    expect(n.history).toHaveLength(cur + 1);
    expect((await outboxKinds()).filter((k) => k === "target").length).toBe(before + 1);
    expect((await fin()).budget).toMatchObject({ limit: "30000000", remaining: "17271000" });
    // baris DB: append-only dengan pelaku
    const row = (await pool.query("select version, changed_by, approved_by, day_weights from monthly_plans where month = '2026-12-01' and store_id = (select id from stores where code = 'store-demo') order by version desc limit 1")).rows[0];
    expect(row.version).toBe(cur + 1);
    expect(row.changed_by).not.toBeNull();
    expect(row.day_weights).toEqual(w);
  });

  it("edit serentak: dua penyunting dengan revisi sama → satu 200 dan satu 409; revisi lama ditolak dan tidak menimpa", async () => {
    as("owner");
    const cur = (await tgt()).target.revision;
    const [a, b] = await Promise.all([put({ goal: 71_000_000, revision: cur, reason: "A" }), put({ goal: 72_000_000, revision: cur, reason: "B" })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const winner = a.status === 200 ? "71000000" : "72000000";
    const t = await tgt();
    expect(t.target.goal).toBe(winner);
    expect(t.target.revision).toBe(cur + 1);
    const stale = await put({ goal: 10_000_000, revision: cur, reason: "lama" });
    expect(stale.status).toBe(409);
    expect((await body<ApiError>(stale)).error.code).toBe("CONFLICT");
    expect((await tgt()).target.goal).toBe(winner);
    // revisi tidak pernah berlubang atau ganda
    const versions = (await pool.query<{ version: number }>("select version from monthly_plans where month = '2026-12-01' and store_id = (select id from stores where code = 'store-demo') order by version")).rows.map((r) => r.version);
    expect(versions).toEqual(versions.map((_, i) => i + 1));
  });

  it("bulan tanpa rencana: 'Atur target'; POST membuat revisi 1, kedua kali 409; bulan lalu wajib beralasan; 422 untuk input buruk", async () => {
    as("owner");
    const jan = await tgt("?month=2027-01");
    expect(jan.target).toMatchObject({ month: "2027-01", configured: false, goal: "0", revision: 0, pct: 0, remaining: "0", status: null, days_closed: 0, days_in_month: 31 });
    expect(jan.history).toEqual([]);
    expect(jan.target).not.toHaveProperty("daily_need");
    const mk = (b: unknown) => postTargets(send("POST", "/targets", b));
    const created = await mk({ month: "2027-01", goal: 100_000_000, spend_limit: 20_000_000 });
    expect(created.status).toBe(201);
    const c = await body<TargetResponse>(created);
    expect(c.target).toMatchObject({ configured: true, revision: 1, goal: "100000000", days_closed: 0, remaining: "100000000" });
    expect((await mk({ month: "2027-01", goal: 50_000_000 })).status).toBe(409);
    expect((await mk({ month: "2026-10", goal: 50_000_000 })).status).toBe(422); // bulan berakhir tanpa alasan
    const past = await mk({ month: "2026-10", goal: 50_000_000, reason: "Koreksi periode" });
    expect(past.status).toBe(201);
    expect((await body<TargetResponse>(past)).target).toMatchObject({ days_closed: 31, days_left: 0, remaining: "50000000", goal: "50000000" }); // bulan final
    for (const bad of [{ goal: 50_000_000 }, { month: "2027-13", goal: 50_000_000 }, { month: "2027-02", goal: 5 }, { month: "2027-02", goal: 50_000_000, day_weights: Array(28).fill(100) }]) {
      expect((await mk(bad)).status, JSON.stringify(bad)).toBe(422);
    }
    expect((await put({ goal: 80_000_000, revision: 1 }, "2026-09")).status).toBe(422); // bulan lalu tanpa alasan
  });

  it("tanpa MFA segar perubahan target ditolak; CS tidak bisa membaca; pengamat hanya membaca", async () => {
    await lolosMfa(pool, sessions.owner!);
    as("owner");
    const r = await put({ goal: 80_000_000, revision: (await tgt()).target.revision, reason: "tanpa mfa" });
    expect(r.status).toBe(403);
    expect(["MFA_REQUIRED", "MFA_ENROLL_REQUIRED"]).toContain((await body<ApiError>(r)).error.code);
    as("cs");
    expect((await getTargets(get("/targets"))).status).toBe(403);
    as("viewer");
    expect((await getTargets(get("/targets"))).status).toBe(200);
    expect((await put({ goal: 80_000_000, revision: 1, reason: "x" })).status).toBe(403);
  });
});

describe("Meta tertunda pada mode test", () => {
  it("F06: belanja stale, laba sementara dengan penyebab, omzet tetap; pulih kembali lengkap", async () => {
    resetDemoState();
    as("owner");
    expect((await postStale(send("POST", "/demo/meta-stale", { stale: true }))).status).toBe(200);
    const f = await fin();
    expect(line(f, "ad_spend")).toMatchObject({ amount: "12729000", state: "stale" });
    expect(f.statement.provisional).toBe(true);
    expect(f.statement.causes.map((c) => c.code)).toContain("AD_SPEND_STALE");
    await postStale(send("POST", "/demo/meta-stale", { stale: false }));
    expect((await fin()).statement.causes.map((c) => c.code)).not.toContain("AD_SPEND_STALE");
  });

  it("U10: HPP kosong pada order baru menandai laba sementara dan menyebut SKU", async () => {
    as("owner");
    const s = (await pool.query<{ id: string }>("select id from stores where code = 'store-demo'")).rows[0]!.id;
    const prod = (await pool.query<{ id: string }>("insert into products (sku, name, price) values ('TANPA-HPP', 'Produk Tanpa HPP', 1000) returning id")).rows[0]!.id;
    await pool.query("insert into product_map (product_id, store_id, external_variant_id) values ($1, $2, 'tanpa-hpp')", [prod, s]);
    const o = (await pool.query<{ id: string }>(
      "insert into orders (store_id, external_id, ordered_at, order_status, payment_status, paid_at, goods_net, invoice_total, last_event_at) values ($1, 'NOHPP-1', '2026-12-12T10:00:00+07:00', 'confirmed', 'paid', '2026-12-12T10:05:00+07:00', 1000, 1000, now()) returning id",
      [s],
    )).rows[0]!;
    await pool.query("insert into order_items (store_id, order_id, product_id, external_line, qty, line_net) values ($1, $2, $3, 'L1', 1, 1000)", [s, o.id, prod]);
    const f = await fin();
    expect(f.statement.provisional).toBe(true);
    expect(f.statement.causes.find((c) => c.code === "HPP_MISSING")).toMatchObject({ count: 1 });
    expect(f.statement.missing_costs).toEqual([{ sku: "TANPA-HPP", name: "Produk Tanpa HPP", items: 1 }]);
    expect(line(f, "gross_profit").state).toBe("incomplete");
    expect(line(f, "paid_revenue").amount).toBe("52008000");
    const ov = await body<OverviewResponse>(await getOverview(get("/overview")));
    expect(ov.metrics.operating_profit.state).toBe("incomplete");
    expect(ov.metrics.paid_revenue.state).toBe("complete");
  });
});
