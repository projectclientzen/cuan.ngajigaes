// P4 · Worker dan penjadwal Meta (simulasi): antre per slot, dedupe, akun access_error dilewati, tanpa jaringan.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { claim } from "../../src/server/db/jobs";
import { FakeMetaSource } from "../../src/server/meta/source";
import { loadMetaConfig } from "../../src/server/meta/config";
import { configureMetaWorker, scheduleMetaJobs } from "../../workers/meta";
import { tick } from "../../workers/index";
import { cloneMeta, newAccount, row, totalSpend, testConfig, type MetaCtx } from "./meta-helpers";

let ctx: MetaCtx;
beforeAll(async () => {
  ctx = await cloneMeta();
});
afterAll(async () => {
  await ctx.drop();
});

const NOW = new Date("2026-12-15T10:00:00+07:00");

describe("penjadwal Meta", () => {
  it("mati bila META_SYNC_ENABLED=false (bawaan)", async () => {
    expect(loadMetaConfig({}).syncEnabled).toBe(false);
    expect(await scheduleMetaJobs(ctx.pool, NOW, loadMetaConfig({}))).toBe(0);
  });

  it("antre backfill, harian, malam dan periode per slot; ulang pada slot sama tidak menggandakan; akses gagal dilewati", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, src);
    src.putDaily(a.ext, [row("8001", "2026-12-15", "1000")]);
    await ctx.pool.query("delete from jobs");
    const cfg = { ...testConfig({ syncEnabled: true }) };
    // hanya akun yang dikenal sumber sintetis yang dijadwalkan (sumber bersama proses kosong => 0)
    expect(await scheduleMetaJobs(ctx.pool, NOW, cfg, {})).toBe(0);
    const n = await scheduleMetaJobs(ctx.pool, NOW, cfg, { force: true });
    expect(n).toBeGreaterThanOrEqual(7); // per akun: backfill + daily + nightly + 4 periode
    expect(await scheduleMetaJobs(ctx.pool, NOW, cfg, { force: true })).toBe(0); // slot sama
    const later = new Date(NOW.getTime() + 31 * 60_000);
    expect(await scheduleMetaJobs(ctx.pool, later, cfg, { force: true })).toBeGreaterThanOrEqual(1); // slot 30 menit berikutnya
    const kinds = (await ctx.pool.query<{ kind: string }>("select distinct kind from jobs where payload->>'accountId' = $1 order by 1", [a.accountId])).rows.map((r) => r.kind);
    expect(kinds).toEqual(["meta.backfill", "meta.daily", "meta.nightly", "meta.period"]);

    await ctx.pool.query("update ad_accounts set status = 'access_error' where id = $1", [a.accountId]);
    await ctx.pool.query("delete from jobs");
    expect(await scheduleMetaJobs(ctx.pool, new Date(NOW.getTime() + 3_600_000), cfg, { force: true })).toBe(
      Number((await ctx.pool.query<{ n: string }>("select count(*)::text as n from jobs")).rows[0]!.n),
    );
    expect((await ctx.pool.query("select 1 from jobs where payload->>'accountId' = $1", [a.accountId])).rowCount).toBe(0);
  });
});

describe("worker menjalankan pekerjaan Meta dengan sumber sintetis", () => {
  it("pekerjaan harian menerbitkan biaya; akses dicabut tidak membuat pekerjaan diulang", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, src);
    src.putDaily(a.ext, [row("8101", "2026-12-15", "25000")]);
    configureMetaWorker({ clientFor: async () => src, now: () => NOW, config: testConfig(), sleep: async () => undefined });
    await ctx.pool.query("delete from jobs");
    await ctx.pool.query("insert into jobs (queue, kind, payload) values ('reconcile', 'meta.daily', $1::jsonb)", [JSON.stringify({ accountId: a.accountId })]);
    // pool proses = DATABASE_URL seed, bukan klon: arahkan getPool ke klon lewat env agar handler memakai DB yang sama
    process.env.DATABASE_URL = ctx.url;
    const { closePool } = await import("../../src/server/db/pool");
    await closePool();
    expect(await tick("uji")).toBeGreaterThanOrEqual(1);
    expect(await totalSpend(ctx.pool, a.accountId)).toBe(25_000);

    src.revoked = true;
    await ctx.pool.query("insert into jobs (queue, kind, payload) values ('reconcile', 'meta.daily', $1::jsonb)", [JSON.stringify({ accountId: a.accountId })]);
    await tick("uji");
    const acc = await ctx.pool.query<{ status: string }>("select status from ad_accounts where id = $1", [a.accountId]);
    expect(acc.rows[0]!.status).toBe("access_error");
    const j = await ctx.pool.query<{ state: string }>("select state from jobs where kind = 'meta.daily' order by id desc limit 1");
    expect(j.rows[0]!.state).toBe("done"); // kegagalan dicatat di jendela sinkron, bukan percobaan ulang pekerjaan
    expect(await claim(ctx.pool, "reconcile", "x", 10)).toEqual([]);
    await closePool();
  });
});
