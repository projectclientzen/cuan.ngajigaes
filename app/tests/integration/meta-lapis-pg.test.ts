// Nilai pembelian menurut Meta pada PostgreSQL: disimpan lewat sinkron, tidak dihapus oleh sinkron yang tidak membawanya.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAdsReader } from "../../src/server/repo/postgres-ads";
import { FakeMetaSource } from "../../src/server/meta/source";
import { runDailySync } from "../../src/server/meta/sync";
import { cloneMeta, deps, insightCount, newAccount, row, type MetaCtx } from "./meta-helpers";

let ctx: MetaCtx;
beforeAll(async () => {
  ctx = await cloneMeta();
});
afterAll(async () => {
  await ctx.drop();
});

const NOW = "2026-12-11T09:00:00+07:00";
const range = { since: "2026-12-10", until: "2026-12-10" } as const;
const reader = () => createAdsReader({ db: () => ctx.pool, now: () => new Date(NOW), staleAfterMinutes: 60 });

describe("purchase value menurut Meta", () => {
  it("disimpan, terbaca, dan null dari sumber tidak menghapus nilai tersimpan", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, src);
    const sync = () => runDailySync(ctx.pool, deps(src, NOW), { accountId: a.accountId, kind: "manual", ...range });
    const read = () => reader().insights(a.storeUuid);

    src.putDaily(a.ext, [row("801", "2026-12-10", "100000", { purchases: 3, purchaseValue: "450000" }), row("802", "2026-12-10", "5000")]);
    expect((await sync()).status).toBe("published");
    expect(await read()).toMatchObject([{ purchases: 3, purchaseValue: 450000 }, { purchases: null, purchaseValue: null }]);

    src.putDaily(a.ext, [row("801", "2026-12-10", "110000")]);
    expect((await sync()).status).toBe("published");
    expect((await read())[0]).toMatchObject({ spend: 110000, purchases: 3, purchaseValue: 450000 });

    src.putDaily(a.ext, [row("801", "2026-12-10", "110000", { purchases: 4, purchaseValue: "600000" })]);
    await sync();
    expect((await read())[0]).toMatchObject({ purchases: 4, purchaseValue: 600000 });
    const audit = await ctx.pool.query("select after_redacted from audit_log where entity = 'ad_insight' and entity_id = '801:2026-12-10' order by at desc limit 1");
    expect(audit.rows[0]!.after_redacted).toMatchObject({ purchase_value: "600000.0000", purchases: 4 });
  });

  it("nilai negatif atau bukan angka menggagalkan jendela, tidak diterbitkan", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, src);
    src.putDaily(a.ext, [row("803", "2026-12-10", "1000", { purchaseValue: "-5" })]);
    const r = await runDailySync(ctx.pool, deps(src, NOW), { accountId: a.accountId, kind: "manual", ...range });
    expect(r).toMatchObject({ status: "partial", errorCode: "INVALID_ROW" });
    expect(await insightCount(ctx.pool, a.accountId)).toBe(0);
  });

  it("seed simulasi mengisi nilai pembelian", async () => {
    const r = await ctx.pool.query("select count(*)::int as n from ad_insights where purchase_value is not null");
    expect(r.rows[0]!.n).toBeGreaterThan(0);
  });
});
