// Audit pixel Scalev dan nilai pembelian Meta live: aturan murni, paginasi, dan klien Meta dengan fetch tiruan.
import { describe, expect, it } from "vitest";
import { demoPixelRows } from "@/demo/pixel-orders";
import { pixelAudit, type PixelRow } from "@/domain/pixel-audit";
import { loadEnv } from "@/server/env";
import { purchaseValueStatus } from "@/server/meta/config";
import { HttpMetaReadClient, purchaseOf } from "@/server/meta/http-client";
import { ambilBarisPixel } from "@/server/scalev/pixel-audit";

const NOW = new Date("2026-12-23T09:00:00+07:00");
const flags = { truncated: false, simulated: false };
const row = (payment_status: unknown, is_purchase_fb: unknown, hariLalu = 1, gross_revenue: unknown = "100000.00"): PixelRow => ({
  payment_status,
  is_purchase_fb,
  draft_time: new Date(NOW.getTime() - hariLalu * 86_400_000).toISOString(),
  gross_revenue,
});

describe("audit pixel (domain)", () => {
  it("menghitung lunas/belum lunas × is_purchase_fb, persentase, dan nilai order belum lunas", () => {
    const a = pixelAudit(
      [row("paid", true), row("settled", true), row("refunded", true), row("paid", false), row("unpaid", true, 2, "98000.50"), row("expired", true), row("unpaid", false)],
      NOW,
      flags,
    );
    expect(a).toMatchObject({ paid_purchase: 3, paid_no_purchase: 1, unpaid_purchase: 2, unpaid_no_purchase: 1, unknown: 0, unpaid_share_pct: 40, unpaid_purchase_value: "198001" });
  });
  it("di luar 30 hari diabaikan; status, penanda atau waktu tak terbaca dihitung tidak diketahui", () => {
    const a = pixelAudit([row("paid", true, 31), row(null, true), row("aneh", true), row("paid", "true"), { payment_status: "paid", is_purchase_fb: true }], NOW, flags);
    expect(a).toMatchObject({ paid_purchase: 0, unpaid_purchase: 0, unknown: 4, unpaid_share_pct: null });
  });
  it("satu nilai tak terbaca membuat jumlah nilai tidak diketahui, bukan lebih kecil", () => {
    expect(pixelAudit([row("unpaid", true), row("unpaid", true, 1, null)], NOW, flags)).toMatchObject({ unpaid_purchase: 2, unpaid_purchase_value: null });
  });
  it("R-41: nilai order raksasa membuat jumlah tidak diketahui, bukan Infinity", () => {
    for (const v of ["9".repeat(400), 1e300]) expect(pixelAudit([row("unpaid", true, 1, v)], NOW, flags).unpaid_purchase_value).toBeNull();
  });
  it("fixture demo berada di atas batas peringatan", () => {
    const a = pixelAudit(demoPixelRows(NOW), NOW, { ...flags, simulated: true });
    expect(a).toMatchObject({ paid_purchase: 72, unpaid_purchase: 11, unknown: 0 });
    expect(a.unpaid_share_pct!).toBeGreaterThan(5);
  });
});

describe("paginasi audit pixel", () => {
  const client = (pages: PixelRow[][]) => {
    const cursors: (string | null)[] = [];
    return {
      cursors,
      listPixelRows: async (c: string | null) => {
        cursors.push(c);
        const i = c ? Number(c) : 0;
        return { data: pages[i]!.map((r) => ({ ...r, order_id: "RAHASIA", customer: { name: "x" } })), next_cursor: i + 1 < pages.length ? String(i + 1) : null };
      },
    };
  };
  const sleep = async () => undefined;

  it("mengikuti next_cursor dan membuang kolom lain", async () => {
    const c = client([[row("paid", true, 40)], [row("paid", true, 1)]]); // terlama dulu: tidak boleh berhenti di halaman 1
    const r = await ambilBarisPixel(c, NOW, sleep);
    expect(c.cursors).toEqual([null, "1"]);
    expect(r.baris).toHaveLength(2);
    expect(JSON.stringify(r)).not.toContain("RAHASIA");
  });
  it("urutan terbaru dulu: berhenti setelah melewati jendela 30 hari", async () => {
    const c = client([[row("paid", true, 1), row("paid", true, 2)], [row("paid", true, 31)], [row("paid", true, 40)]]);
    await ambilBarisPixel(c, NOW, sleep);
    expect(c.cursors).toEqual([null, "1"]);
  });
  it("kursor berulang dan bentuk respons asing menjadi galat", async () => {
    await expect(ambilBarisPixel({ listPixelRows: async () => ({ data: [], next_cursor: "a" }) }, NOW, sleep)).rejects.toThrow(/berulang/);
    await expect(ambilBarisPixel({ listPixelRows: async () => null }, NOW, sleep)).rejects.toThrow(/tidak berbentuk/);
  });
});

describe("nilai pembelian Meta live", () => {
  const PIXEL = "offsite_conversion.fb_pixel_purchase";
  const a = (action_type: string, value: unknown) => ({ action_type, value });

  it("satu jenis per baris: pixel didahulukan, purchase cadangan, tidak pernah dijumlahkan", () => {
    expect(purchaseOf([a("purchase", "5"), a(PIXEL, "3")], [a("purchase", "900000"), a(PIXEL, "450000.5")])).toEqual({ purchases: 3, purchaseValue: "450000.5000" });
    expect(purchaseOf([a("purchase", "5"), a("link_click", "9")], [a("purchase", "900000")])).toEqual({ purchases: 5, purchaseValue: "900000.0000" });
  });
  it("R-41: angka di luar jangkauan kolom = belum diketahui, tidak menggagalkan sinkron belanja", () => {
    const buy = (value: unknown) => purchaseOf([{ action_type: "purchase", value }], [{ action_type: "purchase", value }]);
    for (const v of ["9".repeat(400), "1" + "0".repeat(16), "1" + "0".repeat(30), 1e22]) expect(buy(v)).toEqual({ purchases: null, purchaseValue: null });
    expect(buy("999999999999.5")).toEqual({ purchases: null, purchaseValue: "999999999999.5000" });
  });
  it("tanpa aksi pembelian = nol; bentuk asing atau nilai hilang = belum diketahui", () => {
    expect(purchaseOf(undefined, undefined)).toEqual({ purchases: 0, purchaseValue: "0" });
    expect(purchaseOf([a("link_click", "9")], [])).toEqual({ purchases: 0, purchaseValue: "0" });
    expect(purchaseOf("x", [])).toEqual({ purchases: null, purchaseValue: null });
    expect(purchaseOf([a(PIXEL, "3")], [])).toEqual({ purchases: 3, purchaseValue: null });
    expect(purchaseOf([a(PIXEL, "1.5")], [a(PIXEL, "-1")])).toEqual({ purchases: null, purchaseValue: null });
  });
  it("klien meminta actions dan action_values lalu mengurainya (fetch tiruan)", async () => {
    let url = "";
    const fetchImpl = (async (u: URL) => {
      url = String(u);
      return Response.json({ data: [{ ad_id: "1", date_start: "2026-12-22", spend: "10", actions: [a(PIXEL, "2")], action_values: [a(PIXEL, "270000")] }] });
    }) as unknown as typeof fetch;
    const c = new HttpMetaReadClient({ version: "v21.0", token: "tiruan", allowedAccounts: ["9"], enabled: true, baseUrl: "https://meta.tiruan", fetchImpl });
    const r = await c.listDailyInsights({ accountExt: "9", since: "2026-12-22", until: "2026-12-22", cursor: null, limit: 10 });
    expect(new URL(url).searchParams.get("fields")!.split(",")).toEqual(expect.arrayContaining(["actions", "action_values"]));
    expect(r.rows[0]).toMatchObject({ purchases: 2, purchaseValue: "270000.0000" });
  });
  it("status: simulasi di luar live, belum tervalidasi sampai flag menyala", () => {
    expect(loadEnv({ APP_MODE: "demo" }).metaPurchaseValueValidated).toBe(false);
    expect(purchaseValueStatus({ simulation: true, metaPurchaseValueValidated: false })).toBe("simulation");
    expect(purchaseValueStatus({ simulation: false, metaPurchaseValueValidated: false })).toBe("unvalidated");
    expect(purchaseValueStatus({ simulation: false, metaPurchaseValueValidated: true })).toBe("validated");
  });
});
