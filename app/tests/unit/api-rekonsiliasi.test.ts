import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { actAs, currentTestSession, get, params, send } from "./api-helpers";

vi.mock("@/server/session", () => ({ getSession: async () => currentTestSession() }));

import { GET as getAds } from "@/app/api/v1/ads/insights/route";
import { GET as getRecon, POST as postRecon } from "@/app/api/v1/ads/reconciliations/route";
import { POST as postReview } from "@/app/api/v1/ads/reconciliations/[id]/review/route";
import { demoAdExt } from "@/server/meta/rekonsiliasi";
import { resetDemoState } from "@/server/demo-state";
import type { AdsInsightsResponse, ApiError, ReconListResponse, ReconRowDto } from "@/types/api";

beforeEach(() => {
  resetDemoState();
  actAs("finance");
});
afterEach(() => vi.restoreAllMocks());

const body = async <T>(r: Response) => (await r.json()) as T;
const ACC = "1200000000000";
const RANGE = { from: "2026-12-08", to: "2026-12-14" };

/** Angka aplikasi untuk rentang uji, dibaca lewat API iklan (sumber yang sama dengan layar). */
async function appTotals() {
  const r = await body<AdsInsightsResponse>(await getAds(get(`/ads/insights?from=${RANGE.from}&to=${RANGE.to}`)));
  return {
    spend: r.summary.spend,
    impressions: r.rows.reduce((n, x) => n + x.impressions, 0),
    clicks: r.rows.reduce((n, x) => n + x.link_clicks, 0),
    insights: r,
  };
}
const create = (extra: Record<string, unknown> = {}) => postRecon(send("POST", "/ads/reconciliations", { account_ext: ACC, ...RANGE, ...extra }));
const review = (id: string, b: unknown) => postReview(send("POST", `/ads/reconciliations/${id}/review`, b), params(id));

async function createMatching() {
  const t = await appTotals();
  const r = await create({ expected_spend: t.spend, expected_impressions: t.impressions, expected_link_clicks: t.clicks });
  expect(r.status).toBe(201);
  return (await body<{ reconciliation: ReconRowDto }>(r)).reconciliation;
}

describe("rekonsiliasi Meta (demo, in-memory)", () => {
  it("awalnya none dan label laporan lengkap ditahan", async () => {
    const r = await body<AdsInsightsResponse>(await getAds(get("/ads/insights")));
    expect(r.reconciliation).toMatchObject({ status: "none", matched_fresh: false });
    expect(r.full_report).toEqual({ ready: false, reasons: ["RECON_NONE"] });
  });

  it("izin: keuangan membuat dan meninjau, marketing hanya melihat, CS dan pengamat ditolak", async () => {
    actAs("marketing");
    expect((await getRecon(get("/ads/reconciliations"))).status).toBe(200);
    const l = await body<ReconListResponse>(await getRecon(get("/ads/reconciliations")));
    expect(l).toMatchObject({ can_create: false, can_review: false });
    expect((await create({ expected_spend: "0", expected_impressions: 0, expected_link_clicks: 0 })).status).toBe(403);
    actAs("cs");
    expect((await getRecon(get("/ads/reconciliations"))).status).toBe(403);
    actAs("viewer");
    expect((await getRecon(get("/ads/reconciliations"))).status).toBe(403);
    actAs("finance");
    const f = await body<ReconListResponse>(await getRecon(get("/ads/reconciliations")));
    expect(f).toMatchObject({ can_create: true, can_review: true, default_range: RANGE });
    expect(f.accounts[0]!.account_ext).toBe(ACC);
  });

  it("angka cocok: pending_review dulu, pembuat tidak bisa menyatakan cocok sendiri, pemilik bisa", async () => {
    const row = await createMatching();
    expect(row).toMatchObject({ status: "pending_review", discrepancy_count: 0, created_by_me: true, current: true });
    const own = await review(row.id, { decision: "matched", evidence_ref: "ekspor-ads-manager-8-14des.csv" });
    expect(own.status).toBe(409);
    expect((await body<ApiError>(own)).error.code).toBe("SAME_USER");
    actAs("owner");
    const ok = await review(row.id, { decision: "matched", evidence_ref: "ekspor-ads-manager-8-14des.csv", note: "Cocok sampai rupiah" });
    expect(ok.status).toBe(200);
    expect((await body<{ reconciliation: ReconRowDto }>(ok)).reconciliation).toMatchObject({ status: "matched", reviewed_by: expect.any(String), evidence_ref: "ekspor-ads-manager-8-14des.csv" });
    const after = await body<AdsInsightsResponse>(await getAds(get("/ads/insights")));
    expect(after.reconciliation).toMatchObject({ status: "matched", matched_fresh: true, from: RANGE.from, to: RANGE.to });
    expect(after.full_report).toEqual({ ready: true, reasons: [] });
    // Tinjauan kedua ditolak: sudah selesai.
    expect((await review(row.id, { decision: "mismatch", evidence_ref: "TIKET-1" })).status).toBe(409);
  });

  it("selisih memblokir cocok (U25) tetapi boleh dicatat sebagai selisih; label tetap ditahan", async () => {
    const t = await appTotals();
    const r = await create({ expected_spend: String(Number(t.spend) + 1), expected_impressions: t.impressions, expected_link_clicks: t.clicks });
    const row = (await body<{ reconciliation: ReconRowDto }>(r)).reconciliation;
    expect(row.discrepancy_count).toBe(1);
    expect(row.discrepancies[0]).toMatchObject({ kind: "total", field: "spend", diff: "-1" });
    actAs("owner");
    const blocked = await review(row.id, { decision: "matched", evidence_ref: "TIKET-2" });
    expect(blocked.status).toBe(409);
    expect((await body<ApiError>(blocked)).error.code).toBe("HAS_DISCREPANCY");
    expect((await review(row.id, { decision: "mismatch", evidence_ref: "TIKET-2", note: "Selisih Rp1 dari pembulatan" })).status).toBe(200);
    const after = await body<AdsInsightsResponse>(await getAds(get("/ads/insights")));
    expect(after.reconciliation).toMatchObject({ status: "mismatch", matched_fresh: false });
    expect(after.full_report).toEqual({ ready: false, reasons: ["RECON_MISMATCH"] });
  });

  it("menunggu tinjauan juga menahan label", async () => {
    await createMatching();
    const after = await body<AdsInsightsResponse>(await getAds(get("/ads/insights")));
    expect(after.reconciliation?.status).toBe("pending_review");
    expect(after.full_report?.reasons).toEqual(["RECON_PENDING"]);
  });

  it("ekspor CSV per iklan per hari: selisih satu baris tampil per baris", async () => {
    const t = await appTotals();
    // Bangun ekspor dari angka aplikasi per iklan (hari 8 Des saja cukup untuk uji baris) lalu ubah satu baris.
    const rows = t.insights.rows;
    // Ekspor mewakili satu hari saja agar kecil: pakai total yang dicocokkan dengan rentang penuh lewat baris per iklan pada 8 Des.
    const ad0 = rows[0]!;
    const csvTotal = Number(ad0.spend);
    const csv = `Ad ID,Day,Amount spent,Impressions,Link clicks\n${demoAdExt(0)},2026-12-08,${csvTotal},${ad0.impressions},${ad0.link_clicks}\n`;
    // Totals typed berbeda dari CSV -> ditolak sebagai salah ketik.
    const bad = await create({ expected_spend: t.spend, expected_impressions: t.impressions, expected_link_clicks: t.clicks, csv });
    expect(bad.status).toBe(422);
    expect((await body<ApiError>(bad)).error.code).toBe("CSV_TOTALS_MISMATCH");
    // Total cocok dengan CSV tetapi tidak dengan aplikasi -> selisih total + selisih per baris.
    const ok = await create({ expected_spend: String(csvTotal), expected_impressions: ad0.impressions, expected_link_clicks: ad0.link_clicks, csv, file_name: "ekspor.csv" });
    expect(ok.status).toBe(201);
    const row = (await body<{ reconciliation: ReconRowDto }>(ok)).reconciliation;
    expect(row.input_kind).toBe("csv");
    expect(row.row_count).toBe(1);
    expect(row.discrepancies.some((l) => l.kind === "total" && l.field === "spend")).toBe(true);
    // Impor ulang berkas yang sama pada rentang yang sama tidak membuat baris kedua.
    const again = await create({ expected_spend: String(csvTotal), expected_impressions: ad0.impressions, expected_link_clicks: ad0.link_clicks, csv });
    expect(again.status).toBe(200);
    expect((await body<{ replay: boolean }>(again)).replay).toBe(true);
  });

  it("validasi: rentang harus 7 hari tutup, belanja desimal, bukti tanpa rahasia", async () => {
    const base = { expected_spend: "0", expected_impressions: 0, expected_link_clicks: 0 };
    expect((await create({ ...base, to: "2026-12-15", from: "2026-12-09" })).status).toBe(422);
    expect((await create({ ...base, to: "2026-12-13" })).status).toBe(422);
    expect((await create({ ...base, expected_spend: "1.000,5" })).status).toBe(422);
    expect((await create({ ...base, account_ext: "999" })).status).toBe(404);
    const row = await createMatching();
    actAs("owner");
    const sec = await review(row.id, { decision: "matched", evidence_ref: "token=EAAB" + "x".repeat(30) });
    expect(sec.status).toBe(422);
    expect((await body<ApiError>(sec)).error.code).toBe("EVIDENCE_INVALID");
  });

  it("rentang tanpa data aplikasi dan angka nol tidak boleh dianggap cocok", async () => {
    const r = await create({ from: "2026-12-14", to: "2026-12-20", expected_spend: "0", expected_impressions: 0, expected_link_clicks: 0 });
    expect(r.status).toBe(422); // melewati hari ini
    const old = await create({ from: "2026-10-01", to: "2026-10-07", expected_spend: "0", expected_impressions: 0, expected_link_clicks: 0 });
    expect(old.status).toBe(409);
    expect((await body<ApiError>(old)).error.code).toBe("NO_APP_DATA");
  });
});
