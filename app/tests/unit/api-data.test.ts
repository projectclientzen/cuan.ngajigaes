import { beforeEach, describe, expect, it, vi } from "vitest";
import { actAs, currentTestSession, get, params } from "./api-helpers";

vi.mock("@/server/session", () => ({ getSession: async () => currentTestSession() }));

import { GET as getOverview } from "@/app/api/v1/overview/route";
import { GET as getOrders } from "@/app/api/v1/orders/route";
import { GET as getOrderById } from "@/app/api/v1/orders/[id]/route";
import { GET as getAds } from "@/app/api/v1/ads/insights/route";
import { GET as getAdById } from "@/app/api/v1/ads/insights/[id]/route";
import { GET as getIntegrations } from "@/app/api/v1/integrations/route";
import { POST as postStale } from "@/app/api/v1/demo/meta-stale/route";
import { resetDemoState } from "@/server/demo-state";
import type { AdDetailResponse, AdsInsightsResponse, ApiError, IntegrationsResponse, OrderDetail, OrderListResponse, OverviewResponse } from "@/types/api";
import { send } from "./api-helpers";

beforeEach(() => {
  resetDemoState();
  actAs("owner");
});

const body = async <T>(r: Response) => (await r.json()) as T;

describe("autentikasi dan izin", () => {
  it("401 tanpa sesi di semua endpoint data", async () => {
    actAs(null);
    for (const res of [
      await getOverview(get("/overview")),
      await getOrders(get("/orders")),
      await getOrderById(get("/orders/NG15790"), params("NG15790")),
      await getAds(get("/ads/insights")),
      await getAdById(get("/ads/insights/AD-001"), params("AD-001")),
      await getIntegrations(),
    ]) {
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toContain("no-store");
    }
  });
  it("403: pengamat tidak boleh order; CS tidak boleh iklan", async () => {
    actAs("viewer");
    expect((await getOrders(get("/orders"))).status).toBe(403);
    expect((await getOrderById(get("/orders/NG15790"), params("NG15790"))).status).toBe(403);
    expect((await getOverview(get("/overview"))).status).toBe(200);
    actAs("cs");
    expect((await getAds(get("/ads/insights"))).status).toBe(403);
  });
});

describe("GET /overview", () => {
  it("angka kontrol 1-15 Des dan envelope", async () => {
    const o = await body<OverviewResponse>(await getOverview(get("/overview")));
    expect(o.revision).toBe("demo-1");
    expect(o.simulation).toBe(true);
    expect(o.as_of).toBe("2026-12-15T23:59:00+07:00");
    expect(o.filters).toMatchObject({ from: "2026-12-01", to: "2026-12-15", compare: "previous" });
    expect(o.metrics.paid_revenue.value).toBe("52007000");
    expect(o.metrics.paid_orders.value).toBe(523);
    expect(o.metrics.ad_spend).toEqual({ value: "12729000", state: "complete" });
    // Keputusan MZ 23 Des 2026: gross profit = omzet lunas − belanja Meta (52.007.000 − 12.729.000).
    expect(o.metrics.gross_profit.value).toBe("39278000");
    expect(o.metrics.operating_profit.value).toBe("28176825");
    expect(o.previous.paid_revenue).toBe("41688000");
    expect(o.series).toHaveLength(30);
    expect(o.sources.meta.status).toBe("live");
    expect(o.recommendations).toEqual({ enabled: true, reasons: [] });
    expect(o.target).toMatchObject({ goal: "80000000", actual: "52007000", daily_need: "1749563", days_left: 16, can_edit: true, revision: 1 });
    expect(o.target!.pct).toBeCloseTo(65, 1);
    expect(o.top_products).toHaveLength(4);
    expect(o.priorities.map((p) => [p.kind, p.href])).toEqual([
      ["open_tasks", "/data?status=pending"],
      ["review_ad", "/iklan/AD-006"],
      ["ready_product", "/produk"],
    ]);
    expect(o.priorities[0]!.count).toBe(6);
  });

  it("peran tanpa finance.read: laba disembunyikan, data lain tetap", async () => {
    actAs("marketing");
    const o = await body<OverviewResponse>(await getOverview(get("/overview")));
    expect(o.metrics.operating_profit).toEqual({ value: null, state: "unavailable", reason: "FORBIDDEN_FIELD" });
    expect(o.metrics.gross_profit.value).toBeNull();
    expect(o.previous.operating_profit).toBeNull();
    expect(o.series.every((p) => p.operating_profit === null && p.gross_profit === null)).toBe(true);
    expect(o.metrics.paid_revenue.value).toBe("52007000");
    expect(o.target!.can_edit).toBe(false);
    actAs("finance");
    expect((await body<OverviewResponse>(await getOverview(get("/overview")))).metrics.operating_profit.value).toBe("28176825");
  });

  it("CS: tanpa target dan tanpa prioritas iklan", async () => {
    actAs("cs");
    const o = await body<OverviewResponse>(await getOverview(get("/overview")));
    expect(o.target).toBeNull();
    expect(o.priorities.map((p) => p.kind)).toEqual(["open_tasks", "ready_product"]);
    // Belanja iklan butuh ads.read: tidak boleh bocor lewat KPI, pembanding, seri atau produk.
    expect(o.metrics.ad_spend).toEqual({ value: null, state: "unavailable", reason: "FORBIDDEN_FIELD" });
    expect(o.previous.ad_spend).toBeNull();
    expect(o.series.every((s) => s.ad_spend === null)).toBe(true);
    expect(o.top_products.every((t) => t.spend === null)).toBe(true);
  });

  it("422 untuk periode tidak valid", async () => {
    for (const q of ["from=2026-12-10&to=2026-12-01", "from=2026-11-01&to=2026-12-01", "from=abc", "to=2026-12-16", "compare=bogus", "from=2026-02-30"]) {
      const r = await getOverview(get(`/overview?${q}`));
      expect(r.status, q).toBe(422);
      expect((await body<ApiError>(r)).error.code).toBeTruthy();
    }
  });

  it("periode lain dihitung ulang; pembanding sebagian di luar data ditandai", async () => {
    const o = await body<OverviewResponse>(await getOverview(get("/overview?from=2026-11-16&to=2026-11-20")));
    expect(o.previous.paid_revenue).toBeNull();
    expect(o.previous_range?.state).toBe("unavailable");
    const p = await body<OverviewResponse>(await getOverview(get("/overview?from=2026-11-18&to=2026-11-20")));
    expect(p.previous_range?.state).toBe("incomplete");
    expect(p.previous.paid_revenue).not.toBeNull();
    const n = await body<OverviewResponse>(await getOverview(get("/overview?from=2026-12-15&to=2026-12-15&compare=none")));
    expect(n.series).toHaveLength(1);
    expect(n.previous.paid_revenue).toBeNull();
    expect(n.previous_range).toBeNull();
    // target tidak bergantung pada periode terpilih
    expect(n.target!.actual).toBe("52007000");
  });

  it("Meta tertunda: nilai tetap, state stale, saran ditahan", async () => {
    actAs("owner");
    const r = await postStale(send("POST", "/demo/meta-stale", { stale: true }));
    expect(r.status).toBe(200);
    const o = await body<OverviewResponse>(await getOverview(get("/overview")));
    expect(o.revision).toBe("demo-2");
    expect(o.sources.meta).toEqual({ status: "stale", last_success_at: "2026-12-15T21:30:00+07:00" });
    expect(o.metrics.ad_spend).toEqual({ value: "12729000", state: "stale" });
    expect(o.metrics.operating_profit).toEqual({ value: "28176825", state: "stale" });
    expect(o.metrics.paid_revenue.state).toBe("complete");
    expect(o.recommendations).toEqual({ enabled: false, reasons: ["META_STALE"] });
    expect(o.priorities[1]).toMatchObject({ kind: "source_stale", href: "/pengaturan", title: "Sinkron iklan tertunda" });
    const a = await body<AdsInsightsResponse>(await getAds(get("/ads/insights")));
    expect(a.rows.every((x) => x.evaluation === "held")).toBe(true);
    expect(a.recommendations.enabled).toBe(false);
    // pulih
    await postStale(send("POST", "/demo/meta-stale", { stale: false }));
    const back = await body<OverviewResponse>(await getOverview(get("/overview")));
    expect(back.sources.meta.status).toBe("live");
    expect(back.revision).toBe("demo-3");
  });

  it("demo/meta-stale: hanya pemilik, validasi body", async () => {
    actAs("marketing");
    expect((await postStale(send("POST", "/demo/meta-stale", { stale: true }))).status).toBe(403);
    actAs("owner");
    expect((await postStale(send("POST", "/demo/meta-stale", { stale: "ya" }))).status).toBe(422);
    expect((await postStale(new Request("http://localhost/api/v1/demo/meta-stale", { method: "POST", body: "{bukan json" }))).status).toBe(422);
  });
});

describe("GET /orders", () => {
  it("total_count dan paid_revenue dari seluruh hasil terfilter, bukan halaman", async () => {
    const r = await body<OrderListResponse>(await getOrders(get("/orders?limit=5")));
    expect(r.rows).toHaveLength(5);
    expect(r.total_count).toBeGreaterThanOrEqual(523);
    const paid = await body<OrderListResponse>(await getOrders(get("/orders?status=paid&limit=100")));
    expect(paid.total_count).toBe(523);
    expect(paid.totals.paid_revenue).toBe("52007000");
    expect(paid.rows).toHaveLength(100);
    expect(paid.page.next_cursor).toBe("100");
    expect(r.filters).toMatchObject({ from: "2026-12-01", to: "2026-12-15", status: "all", sort: "date_desc" });
  });

  it("kursor menelusuri tanpa duplikasi", async () => {
    const ids: string[] = [];
    let cursor: string | null = "0";
    let total = 0;
    while (cursor !== null) {
      const r: OrderListResponse = await body(await getOrders(get(`/orders?status=paid&limit=100&cursor=${cursor}`)));
      total = r.total_count;
      ids.push(...r.rows.map((x) => x.id));
      cursor = r.page.next_cursor;
    }
    expect(ids).toHaveLength(total);
    expect(new Set(ids).size).toBe(total);
  });

  it("filter atribusi dan iklan 0", async () => {
    const no = await body<OrderListResponse>(await getOrders(get("/orders?status=paid&attributed=no&limit=100")));
    expect(no.total_count).toBe(85);
    expect(no.rows.every((x) => x.ad_id === null)).toBe(true);
    const ad1 = await body<OrderListResponse>(await getOrders(get("/orders?status=paid&ad=AD-001&limit=100")));
    expect(ad1.total_count).toBe(174);
    expect(ad1.totals.paid_revenue).toBe("17226000");
    expect(ad1.rows.every((x) => x.ad_id === "AD-001")).toBe(true);
  });

  it("kontak: pemilik/CS penuh, marketing/keuangan tersamar; pencarian nama hanya bila penuh", async () => {
    const full = await body<OrderListResponse>(await getOrders(get("/orders?limit=3")));
    expect(full.rows[0]!.contact_label).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
    const name = full.rows[0]!.contact_label!;
    const byName = await body<OrderListResponse>(await getOrders(get(`/orders?q=${encodeURIComponent(name)}`)));
    expect(byName.total_count).toBeGreaterThan(0);
    for (const role of ["marketing", "finance"] as const) {
      actAs(role);
      const m = await body<OrderListResponse>(await getOrders(get("/orders?limit=100")));
      expect(m.rows.every((x) => /^[A-Z]\*{3}( [A-Z]\*{3})*$/.test(x.contact_label!))).toBe(true);
      const none = await body<OrderListResponse>(await getOrders(get(`/orders?q=${encodeURIComponent(name)}`)));
      expect(none.total_count).toBe(0);
    }
    actAs("cs");
    expect((await body<OrderListResponse>(await getOrders(get("/orders?limit=1")))).rows[0]!.contact_label).not.toContain("*");
  });

  it("pencarian ID dan produk", async () => {
    const r = await body<OrderListResponse>(await getOrders(get("/orders?q=ng15790")));
    expect(r.rows.map((x) => x.id)).toEqual(["NG15790"]);
    const p = await body<OrderListResponse>(await getOrders(get("/orders?q=thaharah&limit=100")));
    expect(p.total_count).toBeGreaterThan(0);
    expect(p.rows.every((x) => x.product_name.includes("Thaharah"))).toBe(true);
  });

  it("urutan dan batas input", async () => {
    const r = await body<OrderListResponse>(await getOrders(get("/orders?sort=amount_desc&limit=100")));
    const amounts = r.rows.map((x) => Number(x.amount));
    expect([...amounts].sort((a, b) => b - a)).toEqual(amounts);
    for (const q of ["limit=0", "limit=101", "limit=abc", "cursor=-1", "cursor=x", "status=refunded", "sort=hack", "product=1", "ad=AD-1", "attributed=maybe", "from=2026-12-20"]) {
      expect((await getOrders(get(`/orders?${q}`))).status, q).toBe(422);
    }
  });
});

describe("GET /orders/{id}", () => {
  it("pemilik: order lunas teratribusi", async () => {
    const o = await body<OrderDetail>(await getOrderById(get("/orders/NG15790"), params("NG15790")));
    expect(o.order.id).toBe("NG15790");
    expect(o.contact?.identity).toBe("full");
    expect(o.contact?.phone).toBeNull();
    expect(o.product.id).toMatch(/^product-\d$/);
    expect(o.revision).toBe("demo-1");
  });
  it("lunas: paid_at sintetis; menunggu: null; atribusi null untuk order tanpa iklan", async () => {
    const list = await body<OrderListResponse>(await getOrders(get("/orders?status=all&limit=100&sort=date_asc&from=2026-12-01&to=2026-12-15")));
    const paid = list.rows.find((x) => x.status === "paid" && x.ad_id)!;
    const dp = await body<OrderDetail>(await getOrderById(get(`/orders/${paid.id}`), params(paid.id)));
    expect(dp.order.paid_at).toBe(`${paid.date}T12:00:00+07:00`);
    expect(dp.paid_at_note).toBeTruthy();
    expect(dp.attribution?.ad_id).toBe(paid.ad_id);
    const pend = await body<OrderListResponse>(await getOrders(get("/orders?status=pending&limit=1")));
    const dq = await body<OrderDetail>(await getOrderById(get(`/orders/${pend.rows[0]!.id}`), params(pend.rows[0]!.id)));
    expect(dq.order.paid_at).toBeNull();
    const un = await body<OrderListResponse>(await getOrders(get("/orders?attributed=no&limit=1")));
    const du = await body<OrderDetail>(await getOrderById(get(`/orders/${un.rows[0]!.id}`), params(un.rows[0]!.id)));
    expect(du.attribution).toBeNull();
  });
  it("marketing melihat kontak tersamar", async () => {
    actAs("marketing");
    const o = await body<OrderDetail>(await getOrderById(get("/orders/NG15790"), params("NG15790")));
    expect(o.contact?.identity).toBe("masked");
    expect(o.contact?.name).toMatch(/\*/);
    expect(o.order.contact_label).toMatch(/\*/);
  });
  it("422 untuk format salah, 404 bila tidak ada", async () => {
    expect((await getOrderById(get("/orders/abc"), params("abc"))).status).toBe(422);
    expect((await getOrderById(get("/orders/NG1"), params("NG1"))).status).toBe(422);
    expect((await getOrderById(get("/orders/NG99999"), params("NG99999"))).status).toBe(404);
  });
});

describe("GET /ads/insights", () => {
  it("ringkasan dan baris sesuai angka kontrol", async () => {
    const a = await body<AdsInsightsResponse>(await getAds(get("/ads/insights")));
    expect(a.summary).toEqual({ spend: "12729000", paid_orders_attributed: 438, attributed_revenue: expect.any(String), roas: expect.any(Number), cpa: "29062", spend_without_orders: "365000", meta: expect.any(Object) });
    // Keputusan MZ 23 Des 2026 (lapis 2): klaim Meta (fixture sintetis) terpisah dari order dan omzet internal.
    expect(a.summary.meta).toMatchObject({ purchases: 333, purchase_value: "45855000", profit: "33126000" });
    expect(a.summary.roas).toBeCloseTo(3.43, 2);
    expect(a.unattributed_orders).toBe(85);
    expect(a.rows.map((r) => r.evaluation)).toEqual(["ok", "watch", "ok", "fatigue", "watch", "insufficient"]);
    expect(a.rows[5]).toMatchObject({ id: "AD-006", cpa: null, paid_orders: 0, spend: "365000" });
    expect(a.rows[0]!.ctr).toBeCloseTo((4716 / 178321) * 100, 4);
    expect(a.frequency_note).toBeNull();
    expect(a.previous_summary?.spend).toBe("10160000");
  });
  it("rentang lain: frekuensi null dengan alasan, evaluasi data belum cukup", async () => {
    const a = await body<AdsInsightsResponse>(await getAds(get("/ads/insights?from=2026-12-09&to=2026-12-15")));
    expect(a.rows.every((r) => r.frequency === null && r.evaluation === "insufficient")).toBe(true);
    expect(a.frequency_note).toBeTruthy();
  });
  it("viewer dan CS ditolak, input buruk 422", async () => {
    expect((await getAds(get("/ads/insights?from=bad"))).status).toBe(422);
    actAs("viewer");
    expect((await getAds(get("/ads/insights"))).status).toBe(403);
  });
});

describe("GET /ads/insights/{id}", () => {
  it("detail AD-004: fatigue, pembanding, reach dan order teratribusi", async () => {
    const d = await body<AdDetailResponse>(await getAdById(get("/ads/insights/AD-004"), params("AD-004")));
    expect(d.row.evaluation).toBe("fatigue");
    expect(d.row.note).toContain("Frekuensi naik");
    expect(d.previous).not.toBeNull();
    expect(d.reach).toBe(Math.round(117746 / 3.7));
    expect(d.orders_total).toBe(54);
    expect(d.orders).toHaveLength(54);
    expect(d.recommendations.enabled).toBe(true);
    expect(d.latest_decision).toBeNull();
  });
  it("AD-006: tanpa order, CPA null", async () => {
    const d = await body<AdDetailResponse>(await getAdById(get("/ads/insights/AD-006"), params("AD-006")));
    expect(d.row.cpa).toBeNull();
    expect(d.orders).toEqual([]);
  });
  it("404 dan 422", async () => {
    expect((await getAdById(get("/ads/insights/AD-099"), params("AD-099"))).status).toBe(404);
    expect((await getAdById(get("/ads/insights/foo"), params("foo"))).status).toBe(422);
  });
  it("rentang lain: reach null dengan catatan", async () => {
    const d = await body<AdDetailResponse>(await getAdById(get("/ads/insights/AD-001?from=2026-12-09&to=2026-12-15"), params("AD-001")));
    expect(d.reach).toBeNull();
    expect(d.reach_note).toBeTruthy();
  });
});

describe("GET /integrations", () => {
  it("tiga sumber simulasi; Meta tertunda tercermin", async () => {
    const i = await body<IntegrationsResponse>(await getIntegrations());
    expect(i.integrations.map((x) => x.key)).toEqual(["scalev", "meta", "woowa"]);
    expect(i.integrations.every((x) => x.simulated)).toBe(true);
    await postStale(send("POST", "/demo/meta-stale", { stale: true }));
    const s = await body<IntegrationsResponse>(await getIntegrations());
    expect(s.integrations[1]).toMatchObject({ status: "stale", last_success_at: "2026-12-15T21:30:00+07:00" });
    expect(s.integrations[1]!.message).toContain("21.30");
  });
});
