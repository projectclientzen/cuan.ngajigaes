// Audit pixel Scalev pada PostgreSQL: live lewat fetch tiruan, hanya agregat yang tersimpan, kegagalan tidak menimpa.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditPixelSemuaToko, auditPixelToko } from "../../src/server/scalev/pixel-audit";
import { schedulePixelAuditJob } from "../../workers/scalev";
import { cloneSeeded, type ScalevCtx } from "./scalev-helpers";

const LIVE = { mode: "live" as const, connectorsEnabled: true };
process.env.NG_TEST_SCALEV_KEY = "kunci-baca-tiruan";

let ctx: ScalevCtx;
let toko: string;
beforeAll(async () => {
  ctx = await cloneSeeded();
  toko = (await ctx.pool.query<{ id: string }>("select id from stores where code = 'store-demo'")).rows[0]!.id;
});
afterAll(async () => {
  await ctx.drop();
});

const NOW = new Date("2026-12-23T09:00:00+07:00");
const order = (payment_status: string, is_purchase_fb: boolean, order_id: string) => ({ order_id, payment_status, is_purchase_fb, draft_time: "2026-12-20T10:00:00+07:00", gross_revenue: "135000.00", customer_name: "Nama Rahasia" });
const stored = async () => (await ctx.pool.query<{ result: Record<string, unknown> }>("select result from scalev_pixel_audits where store_id = $1", [toko])).rows;
const noSleep = async () => undefined;

describe("audit pixel", () => {
  it("live tanpa koneksi live atau konektor mati ditolak tanpa panggilan", async () => {
    const fetchImpl = (async () => {
      throw new Error("tidak boleh dipanggil");
    }) as typeof fetch;
    await expect(auditPixelToko(ctx.pool, toko, { env: LIVE, fetchImpl })).rejects.toThrow(/CONNECTORS_ENABLED/);
    await expect(auditPixelToko(ctx.pool, toko, { env: { mode: "live", connectorsEnabled: false }, fetchImpl })).rejects.toThrow(/CONNECTORS_ENABLED/);
    expect(await stored()).toEqual([]);
  });

  it("test memakai fixture sintetis, tanpa fetch", async () => {
    const r = await auditPixelToko(ctx.pool, toko, { env: { mode: "test", connectorsEnabled: false }, now: NOW });
    expect(r.simulated).toBe(true);
    expect((await stored())[0]!.result).toMatchObject({ unpaid_purchase: 11, simulated: true });
  });

  it("live: GET orders berkolom terbatas, simpan agregat saja; galat tidak menimpa hasil lama", async () => {
    await ctx.pool.query("update connections set mode = 'live', secret_ref = 'env:NG_TEST_SCALEV_KEY', capabilities = '{\"api_base\": \"https://scalev.tiruan/v3\"}' where store_id = $1 and provider = 'scalev'", [toko]);
    const urls: URL[] = [];
    let status = 200;
    const fetchImpl = (async (u: URL, init?: RequestInit) => {
      expect(init?.method ?? "GET").toBe("GET");
      urls.push(u);
      const page2 = u.searchParams.get("next_cursor") === "p2";
      return new Response(JSON.stringify({ data: page2 ? [order("unpaid", true, "ORD-2")] : [order("paid", true, "ORD-1")], next_cursor: page2 ? null : "p2" }), { status, headers: { "retry-after": "0" } });
    }) as unknown as typeof fetch;

    const later = new Date(NOW.getTime() + 60_000);
    const r = await auditPixelSemuaToko(ctx.pool, { env: LIVE, fetchImpl, now: later, sleep: noSleep });
    expect(r).toEqual({ diperiksa: 1, galat: [] });
    expect(urls[0]!.pathname).toBe("/v3/orders");
    expect(urls[0]!.searchParams.get("columns")).toBe("payment_status,is_purchase_fb,draft_time,gross_revenue");
    expect(urls[0]!.searchParams.get("page_size")).toBe("25");
    const saved = (await stored())[0]!.result;
    expect(saved).toMatchObject({ paid_purchase: 1, unpaid_purchase: 1, unpaid_share_pct: 50, unpaid_purchase_value: "135000", simulated: false });
    const auditRow = await ctx.pool.query("select after_redacted from audit_log where action = 'pixel.audit' order by at desc limit 1");
    expect(JSON.stringify([saved, auditRow.rows])).not.toMatch(/ORD-|Rahasia/);

    status = 403;
    const gagal = await auditPixelSemuaToko(ctx.pool, { env: LIVE, fetchImpl, sleep: noSleep });
    expect(gagal.diperiksa).toBe(0);
    expect(gagal.galat[0]).toMatch(/403/);
    expect((await stored())[0]!.result).toEqual(saved);
  });

  it("jadwal harian hanya bila konektor aktif, satu job per hari", async () => {
    expect(await schedulePixelAuditJob(ctx.pool, NOW, { connectorsEnabled: false })).toBe(false);
    expect(await schedulePixelAuditJob(ctx.pool, NOW, { connectorsEnabled: true })).toBe(true);
    expect(await schedulePixelAuditJob(ctx.pool, NOW, { connectorsEnabled: true })).toBe(false);
  });
});
