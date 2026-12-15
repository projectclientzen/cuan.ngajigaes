import { beforeEach, describe, expect, it, vi } from "vitest";
import { actAs, currentTestSession, get, params, send } from "./api-helpers";

vi.mock("@/server/session", () => ({ getSession: async () => currentTestSession() }));

import { GET as getTargets } from "@/app/api/v1/targets/route";
import { PUT as putTarget } from "@/app/api/v1/targets/[id]/route";
import { POST as postDecision } from "@/app/api/v1/decisions/route";
import { POST as postExport } from "@/app/api/v1/exports/route";
import { POST as postStale } from "@/app/api/v1/demo/meta-stale/route";
import { GET as getOverview } from "@/app/api/v1/overview/route";
import { GET as getOrders } from "@/app/api/v1/orders/route";
import { GET as getAdById } from "@/app/api/v1/ads/insights/[id]/route";
import { resetDemoState } from "@/server/demo-state";
import type { AdDetailResponse, ApiError, DecisionResponse, OrderListResponse, OverviewResponse, TargetResponse } from "@/types/api";

beforeEach(() => {
  resetDemoState();
  actAs("owner");
});

const body = async <T>(r: Response) => (await r.json()) as T;
const putGoal = (b: unknown, id = "2026-12") => putTarget(send("PUT", `/targets/${id}`, b), params(id));

describe("targets", () => {
  it("GET: target dasar Rp80 juta dengan rincian dan riwayat", async () => {
    const t = await body<TargetResponse>(await getTargets());
    expect(t.target).toMatchObject({
      month: "2026-12",
      goal: "80000000",
      actual: "52007000",
      remaining: "27993000",
      days_left: 16,
      daily_need: "1749563",
      revision: 1,
      days_closed: 15,
      days_in_month: 31,
      status: "ahead",
      orders: 523,
    });
    expect(t.target.expected_to_date).toBe(String(Math.round((80_000_000 * 15) / 31)));
    expect(t.target.projection).toBe(String(Math.round((52_007_000 / 15) * 31)));
    expect(t.history).toHaveLength(1);
    expect(t.history[0]).toMatchObject({ revision: 1, goal: "80000000" });
  });

  it("viewer boleh baca, CS tidak; hanya pemilik boleh ubah", async () => {
    actAs("viewer");
    const v = await body<TargetResponse>(await getTargets());
    expect(v.target.can_edit).toBe(false);
    expect((await putGoal({ goal: 60_000_000, revision: 1 })).status).toBe(403);
    actAs("cs");
    expect((await getTargets()).status).toBe(403);
    actAs(null);
    expect((await getTargets()).status).toBe(401);
    expect((await putGoal({ goal: 60_000_000, revision: 1 })).status).toBe(401);
  });

  it("PUT Rp60 juta: kebutuhan harian Rp499.563, revisi naik, riwayat bertambah", async () => {
    const r = await putGoal({ goal: 60_000_000, revision: 1, reason: "  Turunkan  " });
    expect(r.status).toBe(200);
    const t = await body<TargetResponse>(r);
    expect(t.target).toMatchObject({ goal: "60000000", daily_need: "499563", revision: 2 });
    expect(t.revision).toBe("demo-2");
    expect(t.history.map((h) => [h.revision, h.goal, h.reason])).toEqual([[2, "60000000", "Turunkan"], [1, "80000000", "Target awal bulan (data simulasi)"]]);
    expect(t.history[0]!.changed_by).toBe("Mas Zen");
    const o = await body<OverviewResponse>(await getOverview(get("/overview")));
    expect(o.target).toMatchObject({ goal: "60000000", daily_need: "499563" });
  });

  it("goal string digit diterima; terlampaui menghasilkan kebutuhan 0", async () => {
    const t = await body<TargetResponse>(await putGoal({ goal: "40000000", revision: 1 }));
    expect(t.target.goal).toBe("40000000");
    expect(t.target.daily_need).toBe("0");
    expect(t.target.remaining).toBe("0");
    expect(t.target.pct).toBeGreaterThan(100);
  });

  it("409 bila revisi basi", async () => {
    expect((await putGoal({ goal: 60_000_000, revision: 1 })).status).toBe(200);
    const stale = await putGoal({ goal: 70_000_000, revision: 1 });
    expect(stale.status).toBe(409);
    expect((await body<ApiError>(stale)).error.code).toBe("CONFLICT");
    expect((await body<TargetResponse>(await getTargets())).target.goal).toBe("60000000");
  });

  it("422 untuk input buruk; 404 untuk bulan lain", async () => {
    for (const b of [
      { goal: 99_999, revision: 1 },
      { goal: 1_000_000_000_000, revision: 1 },
      { goal: 60_000_000.5, revision: 1 },
      { goal: "60000000.5", revision: 1 },
      { goal: "-5", revision: 1 },
      { goal: -5_000_000, revision: 1 },
      { goal: "1e8", revision: 1 },
      { goal: 60_000_000 },
      { goal: 60_000_000, revision: 1.5 },
      { goal: 60_000_000, revision: 1, reason: "x".repeat(201) },
      {},
    ]) {
      expect((await putGoal(b)).status, JSON.stringify(b)).toBe(422);
    }
    expect((await getTargets()).status).toBe(200);
    expect((await body<TargetResponse>(await getTargets())).target.revision).toBe(1);
    expect((await putGoal({ goal: 60_000_000, revision: 1 }, "2026-11")).status).toBe(404);
  });
});

describe("POST /decisions", () => {
  const payload = { ad_id: "AD-004", choice: "defer", reason: "Tunggu materi baru", review_at: "2026-12-22" };
  const post = (b: unknown, key: string | null = "key-12345678") => postDecision(send("POST", "/decisions", b, key ? { "idempotency-key": key } : {}));

  it("mencatat keputusan; muncul di detail iklan", async () => {
    const r = await post(payload);
    expect(r.status).toBe(201);
    const d = await body<DecisionResponse>(r);
    expect(d.decision).toMatchObject({ id: "DEC-001", ad_id: "AD-004", choice: "defer", review_at: "2026-12-22", decided_by: "Mas Zen" });
    expect(d.revision).toBe("demo-2");
    const det = await body<AdDetailResponse>(await getAdById(get("/ads/insights/AD-004"), params("AD-004")));
    expect(det.latest_decision?.id).toBe("DEC-001");
  });

  it("idempotensi: kunci sama + payload sama = hasil sama tanpa duplikat", async () => {
    const a = await body<DecisionResponse>(await post(payload));
    const second = await post(payload);
    expect(second.headers.get("idempotent-replay")).toBe("true");
    expect(await body<DecisionResponse>(second)).toEqual(a);
    const det = await body<AdDetailResponse>(await getAdById(get("/ads/insights/AD-004"), params("AD-004")));
    expect(det.latest_decision?.id).toBe("DEC-001");
    // kunci baru → catatan baru
    expect((await body<DecisionResponse>(await post(payload, "key-87654321"))).decision.id).toBe("DEC-002");
  });

  it("409 untuk kunci sama dengan payload berbeda", async () => {
    await post(payload);
    const r = await post({ ...payload, choice: "approve" });
    expect(r.status).toBe(409);
    expect((await body<ApiError>(r)).error.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("422: tanpa kunci, alasan pendek, pilihan, iklan atau tanggal salah", async () => {
    expect((await post(payload, null)).status).toBe(422);
    expect((await post(payload, "pendek")).status).toBe(422);
    for (const b of [
      { ...payload, reason: "ab" },
      { ...payload, reason: "x".repeat(301) },
      { ...payload, choice: "hapus" },
      { ...payload, ad_id: "AD-4" },
      { ...payload, ad_id: "AD-099" },
      { ...payload, review_at: "besok" },
    ]) {
      expect((await post(b)).status, JSON.stringify(b)).toBe(422);
    }
  });

  it("izin: marketing boleh; keuangan, CS dan pengamat tidak", async () => {
    actAs("marketing");
    expect((await post(payload)).status).toBe(201);
    for (const r of ["finance", "cs", "viewer"] as const) {
      actAs(r);
      expect((await post(payload)).status, r).toBe(403);
    }
    actAs(null);
    expect((await post(payload)).status).toBe(401);
  });

  it("409 RECOMMENDATIONS_HELD saat Meta tertunda; ulangan sukses sebelumnya tetap dikembalikan", async () => {
    const ok = await post(payload);
    expect(ok.status).toBe(201);
    await postStale(send("POST", "/demo/meta-stale", { stale: true }));
    const held = await post({ ...payload, ad_id: "AD-001" }, "key-other-1234");
    expect(held.status).toBe(409);
    expect((await body<ApiError>(held)).error.code).toBe("RECOMMENDATIONS_HELD");
    expect((await post(payload)).status).toBe(201);
  });
});

describe("POST /exports", () => {
  const exp = (b: unknown) => postExport(send("POST", "/exports", b));
  const lines = (csv: string) => csv.replace(/^\ufeff/, "").split("\r\n").filter((l, i, a) => !(i === a.length - 1 && l === ""));

  it("orders: jumlah baris = total_count, header dan meta sesuai kontrak", async () => {
    const filters = { from: "2026-12-01", to: "2026-12-15", status: "paid" };
    const r = await exp({ kind: "orders", filters });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(r.headers.get("content-disposition")).toBe('attachment; filename="NgajiGaes-simulasi-orders-2026-12-01_2026-12-15.csv"');
    expect(r.headers.get("cache-control")).toContain("no-store");
    // Response.text() membuang BOM, jadi periksa byte mentah.
    expect([...new Uint8Array(await r.clone().arrayBuffer()).slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = await r.text();
    expect(text.startsWith("# Cakupan:")).toBe(true);
    const ls = lines(text);
    const metaCount = ls.filter((l) => l.replace("\ufeff", "").startsWith("#")).length;
    expect(ls.some((l) => l.startsWith("# Revisi: demo-1"))).toBe(true);
    expect(ls.some((l) => l.startsWith("# Data simulasi: ya"))).toBe(true);
    expect(ls[metaCount]!.split(";")[0]).toBe("ID order");
    const list = await body<OrderListResponse>(await getOrders(get("/orders?status=paid")));
    expect(ls.length - metaCount - 1).toBe(list.total_count);
    expect(r.headers.get("x-export-rows")).toBe(String(list.total_count));
  });

  it("orders: kata kunci q tidak bisa membentuk sel rumus di baris meta", async () => {
    const text = await (await exp({ kind: "orders", filters: { q: 'x;=HYPERLINK("http://evil","k")' } })).text();
    const scope = lines(text).find((l) => l.startsWith("# Cakupan:"))!;
    expect(scope).not.toContain(";");
    expect(scope).not.toContain('"');
  });

  it("orders: masking identik dengan daftar; pengamat ditolak; kind tanpa izin ditolak", async () => {
    actAs("marketing");
    const text = await (await exp({ kind: "orders", filters: { status: "paid" } })).text();
    const rows = lines(text).filter((l) => /^NG\d+;/.test(l));
    expect(rows).toHaveLength(523);
    expect(rows.every((l) => /;[A-Z]\*{3}( [A-Z]\*{3})*;/.test(l))).toBe(true);
    actAs("viewer");
    expect((await exp({ kind: "overview", filters: {} })).status).toBe(403);
    actAs("cs");
    expect((await exp({ kind: "orders", filters: {} })).status).toBe(403);
    actAs("finance");
    expect((await exp({ kind: "ads", filters: {} })).status).toBe(200);
  });

  it("ads: satu baris per iklan; overview: tanpa laba untuk peran tanpa finance.read", async () => {
    const ads = lines(await (await exp({ kind: "ads", filters: {} })).text());
    expect(ads.filter((l) => /^AD-\d{3};/.test(l))).toHaveLength(6);
    const own = await (await exp({ kind: "overview", filters: {} })).text();
    expect(own).toContain("Laba operasional;28176825;21776800");
    actAs("marketing");
    const mk = await (await exp({ kind: "overview", filters: {} })).text();
    expect(mk).toContain("Laba operasional;;;unavailable:FORBIDDEN_FIELD");
  });

  it("Meta tertunda tercantum pada baris meta", async () => {
    await postStale(send("POST", "/demo/meta-stale", { stale: true }));
    expect(await (await exp({ kind: "ads", filters: {} })).text()).toContain("# Status Meta: tertunda");
  });

  it("422 untuk body dan filter salah", async () => {
    expect((await exp({ kind: "pdf" })).status).toBe(422);
    expect((await exp({ kind: "orders", filters: { status: "x" } })).status).toBe(422);
    expect((await exp({ kind: "orders", filters: { from: "2026-12-10", to: "2026-12-01" } })).status).toBe(422);
    expect((await exp({ kind: "ads", filters: { from: 5 } })).status).toBe(422);
    actAs(null);
    expect((await exp({ kind: "orders", filters: {} })).status).toBe(401);
  });
});
