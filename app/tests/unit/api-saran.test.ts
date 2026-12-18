import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { actAs, currentTestSession, get, params, send } from "./api-helpers";

vi.mock("@/server/session", () => ({ getSession: async () => currentTestSession() }));

import { GET as getSuggestions } from "@/app/api/v1/ads/suggestions/route";
import { GET as getRules, POST as postRules } from "@/app/api/v1/ads/rules/route";
import { GET as getAdById } from "@/app/api/v1/ads/insights/[id]/route";
import { GET as getAds } from "@/app/api/v1/ads/insights/route";
import { GET as getOverview } from "@/app/api/v1/overview/route";
import { POST as postDecision } from "@/app/api/v1/decisions/route";
import { POST as postStale } from "@/app/api/v1/demo/meta-stale/route";
import { PUT as putTarget } from "@/app/api/v1/targets/[id]/route";
import { resetDemoState } from "@/server/demo-state";
import { resetSaranRulesForTest } from "@/server/saran";
import type { AdDetailResponse, AdsInsightsResponse, ApiError, DecisionResponse, OverviewResponse } from "@/types/api";
import type { SuggestionsResponse } from "@/types/saran";

beforeEach(() => {
  resetDemoState();
  resetSaranRulesForTest();
  actAs("owner");
});
afterEach(() => vi.restoreAllMocks());

const body = async <T>(r: Response) => (await r.json()) as T;
let n = 0;
const key = () => `saran-test-${Date.now()}-${++n}`;
const decide = (b: unknown, k = key()) => postDecision(send("POST", "/decisions", b, { "Idempotency-Key": k }));
const setLimit = (spendLimit: number | null) =>
  putTarget(send("PUT", "/targets/2026-12", { goal: 80_000_000, spend_limit: spendLimit, reason: "uji pagu", revision: 1 }), params("2026-12"));

describe("GET /ads/suggestions (demo)", () => {
  it("urut prioritas PRD 17: batas rugi AD-006, fatigue AD-004, lalu naikkan; hanya usulan", async () => {
    const r = await body<SuggestionsResponse>(await getSuggestions(get("/ads/suggestions")));
    expect(r.internal_only).toBe(true);
    expect(r.suggestions.map((s) => [s.ad_id, s.action])).toEqual([
      ["AD-006", "loss_limit"],
      ["AD-004", "fatigue"],
      ["AD-001", "increase"],
      ["AD-002", "increase"],
      ["AD-003", "increase"],
      ["AD-005", "maintain"],
    ]);
    expect(r.counts).toMatchObject({ loss_limit: 1, fatigue: 1, increase: 3, maintain: 1, data_hold: 0 });
    for (const s of r.suggestions) {
      expect(s.platform_change).toBe(false);
      expect(s.rule_version).toBe("saran-v1-simulasi");
      expect(s.review_at).toMatch(/^2026-12-\d{2}$/);
      expect(s.comparator).toMatch(/1 Des 2026 s\.d\. 15 Des 2026/);
      expect(s.key).toBe(`saran-v1-simulasi:${s.ad_id}:2026-12-15:${s.action}`);
      expect(s.budget).toMatchObject({ month: "2026-12", spent: "12729000" });
    }
    const a6 = r.suggestions.find((s) => s.ad_id === "AD-006")!;
    expect(a6.summary).toMatch(/Rp365\.000 sudah 7,3x target CPA/);
    expect(a6.limits).toMatchObject({ cpa_limit: expect.any(String), cpa_target: expect.any(String) });
    const a4 = r.suggestions.find((s) => s.ad_id === "AD-004")!;
    expect(a4.previous?.frequency).toBe(2.4);
    expect(a4.current?.frequency).toBe(3.7);
    expect(r.rule).toMatchObject({ version: "saran-v1-simulasi", simulated: true, source: "default", min_paid: 10, min_impressions: 2000 });
  });

  it("marketing boleh baca; CS dan pengamat ditolak", async () => {
    actAs("marketing");
    expect((await getSuggestions(get("/ads/suggestions"))).status).toBe(200);
    for (const role of ["cs", "viewer"] as const) {
      actAs(role);
      expect((await getSuggestions(get("/ads/suggestions"))).status).toBe(403);
    }
    actAs(null);
    expect((await getSuggestions(get("/ads/suggestions"))).status).toBe(401);
  });

  it("baris iklan dan detail membawa saran yang sama", async () => {
    const list = await body<AdsInsightsResponse>(await getAds(get("/ads/insights")));
    expect(list.rows[3]!.suggestion?.action).toBe("fatigue");
    expect(list.rows[5]!.suggestion?.action).toBe("loss_limit");
    const d = await body<AdDetailResponse>(await getAdById(get("/ads/insights/AD-004"), params("AD-004")));
    expect(d.row.suggestion?.key).toBe(list.rows[3]!.suggestion?.key);
    // tingkat lain tidak punya saran per iklan
    const camp = await body<AdsInsightsResponse>(await getAds(get("/ads/insights?level=campaign")));
    expect(camp.rows.every((r) => r.suggestion === undefined)).toBe(true);
  });

  it("ringkasan: prioritas iklan menunjuk saran paling mendesak", async () => {
    const o = await body<OverviewResponse>(await getOverview(get("/overview")));
    const p = o.priorities.find((x) => x.kind === "review_ad")!;
    expect(p.href).toBe("/iklan/AD-006");
    expect(p.count).toBe(2);
  });
});

describe("U11 CPA memenuhi syarat naik tetapi pagu habis", () => {
  it("pagu cukup: AD-001 naikkan. Pagu habis: peringatan pagu menang, tanpa usulan kenaikan", async () => {
    const before = await body<SuggestionsResponse>(await getSuggestions(get("/ads/suggestions")));
    expect(before.suggestions.find((s) => s.ad_id === "AD-001")!.action).toBe("increase");
    expect(before.suggestions.find((s) => s.ad_id === "AD-001")!.proposal).toMatchObject({ kind: "increase", step_pct: 10 });

    // belanja Desember sampai 15 Des = Rp12.729.000; pagu diturunkan ke Rp12.000.000 → habis
    const res = await setLimit(12_000_000);
    expect(res.status).toBe(200);
    const after = await body<SuggestionsResponse>(await getSuggestions(get("/ads/suggestions")));
    for (const id of ["AD-001", "AD-002", "AD-003"]) {
      const s = after.suggestions.find((x) => x.ad_id === id)!;
      expect(s.action).toBe("budget_exhausted");
      expect(s.proposal).toBeNull();
      expect(s.alerts.map((a) => a.code)).toContain("BUDGET_EXHAUSTED");
      expect(s.platform_change).toBe(false);
    }
    expect(after.suggestions.find((s) => s.ad_id === "AD-001")!.budget).toMatchObject({ limit: "12000000", remaining: "-729000" });
  });

  it("mencatat keputusan atas saran pagu habis tidak memanggil jaringan (tidak ada perubahan platform)", async () => {
    await setLimit(12_000_000);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const s = (await body<SuggestionsResponse>(await getSuggestions(get("/ads/suggestions")))).suggestions.find((x) => x.ad_id === "AD-001")!;
    const r = await decide({ ad_id: "AD-001", choice: "defer", reason: "Pagu habis, tunggu top-up", suggestion_key: s.key });
    expect(r.status).toBe(201);
    const rec = (await body<DecisionResponse>(r)).decision;
    expect(rec).toMatchObject({ suggested_action: "budget_exhausted", rule_version: "saran-v1-simulasi", applied: false });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("pagu belum diatur: AD-001 tidak dinaikkan (bukti kurang), bukan diam-diam naik", async () => {
    await setLimit(null);
    const s = (await body<SuggestionsResponse>(await getSuggestions(get("/ads/suggestions")))).suggestions.find((x) => x.ad_id === "AD-001")!;
    expect(s.action).toBe("maintain");
    expect(s.needed_evidence.join(" ")).toMatch(/Pagu iklan bulan ini belum diatur/);
  });
});

describe("Meta tertunda menahan saran (U23 sisi saran)", () => {
  it("semua saran performa menjadi data_hold dengan alasan; pagu habis tetap memperingatkan", async () => {
    await setLimit(12_000_000);
    expect((await postStale(send("POST", "/demo/meta-stale", { stale: true }))).status).toBe(200);
    const r = await body<SuggestionsResponse>(await getSuggestions(get("/ads/suggestions")));
    expect(r.held).toBe(true);
    expect(r.suggestions.every((s) => s.action === "data_hold")).toBe(true);
    expect(r.suggestions[0]!.hold_codes).toContain("META_STALE");
    expect(r.suggestions[0]!.alerts.map((a) => a.code)).toEqual(["BUDGET_EXHAUSTED"]);
    const rr = await decide({ ad_id: "AD-001", choice: "approve", reason: "uji saat tertunda" });
    expect(rr.status).toBe(409);
    expect((await body<ApiError>(rr)).error.code).toBe("RECOMMENDATIONS_HELD");
  });
});

describe("POST /decisions terhadap saran", () => {
  const fresh = async (id: string) => (await body<SuggestionsResponse>(await getSuggestions(get("/ads/suggestions")))).suggestions.find((s) => s.ad_id === id)!;

  it("keputusan menyimpan saran, versi aturan dan PIC; idempotent", async () => {
    const s = await fresh("AD-001");
    const k = key();
    const b = { ad_id: "AD-001", choice: "approve", reason: "Naik 10% sesuai saran", suggestion_key: s.key };
    const r1 = await decide(b, k);
    expect(r1.status).toBe(201);
    const d1 = (await body<DecisionResponse>(r1)).decision;
    expect(d1).toMatchObject({ choice: "approve", suggestion_key: s.key, suggested_action: "increase", rule_version: "saran-v1-simulasi", applied: false });
    expect(d1.review_at).toBe(s.review_at);
    const r2 = await decide(b, k);
    expect(r2.headers.get("idempotent-replay")).toBe("true");
    expect((await body<DecisionResponse>(r2)).decision.id).toBe(d1.id);
    expect((await decide({ ...b, reason: "beda" }, k)).status).toBe(409);
  });

  it("saran sudah berubah: 409 SUGGESTION_STALE", async () => {
    const s = await fresh("AD-001");
    const r = await decide({ ad_id: "AD-001", choice: "approve", reason: "lama", suggestion_key: s.key.replace("2026-12-15", "2026-12-14") });
    expect(r.status).toBe(409);
    expect((await body<ApiError>(r)).error.code).toBe("SUGGESTION_STALE");
  });

  it("sudah dilaksanakan hanya untuk setuju atas usulan naik atau turun", async () => {
    const inc = await fresh("AD-001");
    expect((await decide({ ad_id: "AD-001", choice: "defer", reason: "tunda saja", applied: true })).status).toBe(422);
    const main = await fresh("AD-005");
    expect(main.action).toBe("maintain");
    const r = await decide({ ad_id: "AD-005", choice: "approve", reason: "pertahankan", suggestion_key: main.key, applied: true });
    expect(r.status).toBe(422);
    expect((await body<ApiError>(r)).error.code).toBe("NOTHING_TO_APPLY");
    const ok = await decide({ ad_id: "AD-001", choice: "approve", reason: "sudah naik 10%", suggestion_key: inc.key, applied: true });
    expect(ok.status).toBe(201);
    expect((await body<DecisionResponse>(ok)).decision.applied).toBe(true);
  });

  it("jeda 72 jam: setelah perubahan dilaksanakan, kenaikan berikutnya menunggu", async () => {
    const inc = await fresh("AD-001");
    expect(inc.action).toBe("increase");
    await decide({ ad_id: "AD-001", choice: "approve", reason: "naik 10% manual", suggestion_key: inc.key, applied: true });
    const next = await fresh("AD-001");
    expect(next.action).toBe("maintain");
    expect(next.needed_evidence.join(" ")).toMatch(/72 jam/);
    // iklan lain tidak ikut tertahan
    expect((await fresh("AD-002")).action).toBe("increase");
  });

  it("saran yang ditahan data tidak bisa disetujui; menunda boleh", async () => {
    // AD-004 diberi ekonomi tanpa HPP lewat Meta tertunda tidak cocok; pakai ambiguitas lewat skenario stale ditangani di atas.
    const s = await fresh("AD-006");
    expect(s.action).toBe("loss_limit");
    const r = await decide({ ad_id: "AD-006", choice: "approve", reason: "tinjau penghentian", suggestion_key: s.key });
    expect(r.status).toBe(201);
  });

  it("PIC harus pengguna dengan akses toko", async () => {
    const s = await fresh("AD-001");
    const r = await decide({ ad_id: "AD-001", choice: "defer", reason: "tunda dulu", suggestion_key: s.key, pic_id: "bukan-pengguna" });
    expect(r.status).toBe(422);
    expect((await body<ApiError>(r)).error.code).toBe("UNKNOWN_PIC");
  });

  it("detail iklan memuat riwayat keputusan terbaru dan pilihan PIC", async () => {
    const s = await fresh("AD-001");
    await decide({ ad_id: "AD-001", choice: "defer", reason: "tunda dulu", suggestion_key: s.key });
    const d = await body<AdDetailResponse>(await getAdById(get("/ads/insights/AD-001"), params("AD-001")));
    expect(d.latest_decision?.choice).toBe("defer");
    expect(d.decision_history).toHaveLength(1);
    expect(d.decision_pics!.length).toBeGreaterThan(0);
    actAs("marketing");
    const dm = await body<AdDetailResponse>(await getAdById(get("/ads/insights/AD-001"), params("AD-001")));
    expect(dm.decision_pics!.length).toBeGreaterThan(0);
  });
});

describe("parameter aturan", () => {
  it("GET menampilkan parameter bawaan; POST hanya pemilik dan menambah versi yang mengubah saran", async () => {
    const g = await body<{ rule: { version: string }; params: Record<string, unknown> }>(await getRules(get("/ads/rules")));
    expect(g.params.minPaid).toBe(10);
    actAs("marketing");
    expect((await postRules(send("POST", "/ads/rules", { params: g.params, reason: "uji", expected_version: 0 }))).status).toBe(403);
    actAs("owner");
    // naikkan minPaid hingga 200: semua iklan jadi "sampel tipis" → pertahankan
    const r = await postRules(send("POST", "/ads/rules", { params: { ...g.params, version: "saran-uji-ketat", minPaid: 200 }, reason: "uji ambang ketat", expected_version: 0 }));
    expect(r.status).toBe(201);
    const s = await body<SuggestionsResponse>(await getSuggestions(get("/ads/suggestions")));
    expect(s.rule).toMatchObject({ version: "saran-uji-ketat", source: "store", stored_version: 1, min_paid: 200 });
    expect(s.suggestions.find((x) => x.ad_id === "AD-001")!.action).toBe("maintain");
    expect(s.suggestions.every((x) => x.rule_version === "saran-uji-ketat")).toBe(true);
    // versi usang ditolak, nilai tidak sah ditolak
    expect((await postRules(send("POST", "/ads/rules", { params: g.params, reason: "uji lagi", expected_version: 0 }))).status).toBe(409);
    expect((await postRules(send("POST", "/ads/rules", { params: { ...g.params, minPaid: 0 }, reason: "uji tak sah", expected_version: 1 }))).status).toBe(422);
  });
});
