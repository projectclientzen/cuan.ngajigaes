// Gross profit dan ROAS (keputusan MZ 23 Des 2026): omzet lunas − belanja iklan Meta. Fee Scalev ditampilkan sebagai "setelah fee".
import { beforeEach, describe, expect, it, vi } from "vitest";
import { actAs, currentTestSession, get, send, params } from "./api-helpers";

vi.mock("@/server/session", () => ({ getSession: async () => currentTestSession() }));

import { GET as getFinance } from "@/app/api/v1/finance/route";
import { GET as getOverview } from "@/app/api/v1/overview/route";
import { GET as getTargets } from "@/app/api/v1/targets/route";
import { PUT as putTarget } from "@/app/api/v1/targets/[id]/route";
import { POST as postStale } from "@/app/api/v1/demo/meta-stale/route";
import { POST as postExport } from "@/app/api/v1/exports/route";
import { buildStatement, emptyDay, grossProfit, roas, type DayAgg } from "@/domain/finance";
import { resetDemoState } from "@/server/demo-state";
import { resetDemoFinance } from "@/server/finance/demo";
import { resetDemoPlans } from "@/server/plans";
import { normalizeOrderData } from "@/server/scalev/payload";
import type { FinanceResponse, OverviewResponse, TargetResponse } from "@/types/api";

const day = (p: Partial<DayAgg>): DayAgg => ({ ...emptyDay("2026-12-01"), ...p });
const body = async <T>(r: Response) => (await r.json()) as T;
const overview = async () => body<OverviewResponse>(await getOverview(get("/overview")));
const targets = async () => body<TargetResponse>(await getTargets(get("/targets")));
const setBasis = () => putTarget(send("PUT", "/targets/2026-12", { goal: 80_000_000, revision: 1, basis: "gross_profit" }), params("2026-12"));

beforeEach(() => {
  resetDemoState();
  resetDemoFinance();
  resetDemoPlans();
  actAs("owner");
});

describe("definisi domain", () => {
  it("gross profit = omzet lunas − belanja; belanja belum diketahui bukan nol", () => {
    expect(grossProfit(98_000, 30_000)).toBe(68_000);
    expect(grossProfit(0, 30_000)).toBe(-30_000);
    expect(grossProfit(98_000, null)).toBeNull();
  });
  it("ROAS null bila belanja nol atau belum diketahui", () => {
    expect(roas(100_000, 25_000)).toBe(4);
    expect(roas(100_000, 0)).toBeNull();
    expect(roas(100_000, null)).toBeNull();
  });
  it("refund dan HPP tidak mengurangi gross profit; fee hanya mengurangi 'setelah fee'", () => {
    const s = buildStatement(
      [day({ paidOrders: 1, paidRevenue: 100_000, refundAmount: 10_000, hppGross: 5_000, adSpend: 40_000, variable: { payment_gateway: 700, transaction_fee: 300, commission: 9_000 }, variableRows: 3 })],
      { adSpendState: "complete" },
    );
    expect(s.gross).toEqual({ spend: 40_000, profit: 60_000, roas: 2.5, state: "complete", fee: 1_000, profit_after_fee: 59_000, fee_state: "complete", fee_pending_orders: 0 });
  });
  it("fee belum diterima: status tertunda, bukan nol; belanja belum tersedia: gross profit kosong", () => {
    const pending = buildStatement([day({ paidOrders: 2, paidRevenue: 200_000, feePendingOrders: 2, adSpend: 50_000 })], { adSpendState: "complete" });
    expect(pending.gross).toMatchObject({ profit: 150_000, fee: null, profit_after_fee: null, fee_state: "incomplete", fee_pending_orders: 2 });
    expect(pending.causes.map((c) => c.code)).toContain("FEE_PENDING");
    expect(pending.provisional).toBe(true);
    const none = buildStatement([day({ paidOrders: 1, paidRevenue: 100_000 })], { adSpendState: "unavailable" });
    expect(none.gross).toMatchObject({ spend: null, profit: null, roas: null, state: "unavailable", profit_after_fee: null });
  });
});

describe("fee dari payload order Scalev", () => {
  it("payment_fee dan scalev_fee dibulatkan ke rupiah; tidak ada = null (bukan nol); nol sah tetap nol", () => {
    expect(normalizeOrderData({ order_id: "A", payment_fee: "686.00", scalev_fee: "999.50" })).toMatchObject({ paymentFee: 686, scalevFee: 1000 });
    expect(normalizeOrderData({ order_id: "A" })).toMatchObject({ paymentFee: null, scalevFee: null });
    expect(normalizeOrderData({ order_id: "A", payment_fee: null, scalev_fee: "0.00" })).toMatchObject({ paymentFee: null, scalevFee: 0 });
    expect(normalizeOrderData({ order_id: "A", scalev_fee: "-5", payment_fee: "abc" })).toMatchObject({ paymentFee: null, scalevFee: null });
  });
});

describe("API demo", () => {
  it("ringkasan: gross profit, ROAS, dan seri harian memakai definisi yang sama", async () => {
    const o = await overview();
    expect(o.metrics.gross_profit).toEqual({ value: "39278000", state: "complete" });
    expect(o.metrics.roas.value).toBeCloseTo(52_007_000 / 12_729_000, 6);
    const last = o.series.at(-1)!;
    expect(Number(last.gross_profit)).toBe(Number(last.paid_revenue) - Number(last.ad_spend));
    const f = await body<FinanceResponse>(await getFinance(get("/finance")));
    expect(f.gross).toMatchObject({ profit: "39278000", spend: "12729000", fee: "1300175", profit_after_fee: "37977825", state: "complete", fee_state: "complete" });
    expect(f.statement.lines.find((l) => l.key === "operating_profit")!.amount).toBe("28176825");
  });

  it("Meta tertunda: gross profit sementara, bukan hilang atau nol", async () => {
    await postStale(send("POST", "/demo/meta-stale", { stale: true }));
    const o = await overview();
    expect(o.metrics.gross_profit.state).toBe("stale");
    expect(o.metrics.roas.state).toBe("stale");
    expect(o.metrics.gross_profit.value).not.toBeNull();
  });

  it("peran tanpa finance.read tidak menerima gross profit, termasuk lewat target berdasar gross profit", async () => {
    expect((await setBasis()).status).toBe(200);
    expect((await targets()).target).toMatchObject({ basis: "gross_profit", actual: "39278000", actual_state: "complete" });
    actAs("viewer");
    const t = (await targets()).target;
    expect(t).toMatchObject({ actual: null, pct: null, status: null, projection: null, actual_state: "unavailable" });
    const o = await overview();
    expect(o.metrics.gross_profit.value).toBeNull();
    expect(o.metrics.roas.value).toBeNull();
    expect(o.series.every((s) => s.gross_profit === null && s.ad_spend === null)).toBe(true);
    expect(o.target?.actual).toBeNull();
  });

  it("ekspor ringkasan memuat gross profit dan ROAS", async () => {
    const r = await postExport(send("POST", "/exports", { kind: "overview", filters: {} }));
    const csv = await r.text();
    expect(csv).toContain("Gross profit;39278000");
    expect(csv).toContain("ROAS");
  });
});
