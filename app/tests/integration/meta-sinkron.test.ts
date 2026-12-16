// P4 · Sinkron Meta baca saja: staging, publikasi atomik, kegagalan parsial, koreksi, zona waktu (U25, H03–H05).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { computeMetaHealth } from "../../src/domain/meta";
import { loadMetaStatus } from "../../src/server/meta/health";
import { FakeMetaSource } from "../../src/server/meta/source";
import { runDailySync } from "../../src/server/meta/sync";
import { cloneMeta, deps, insightCount, newAccount, row, totalSpend, type MetaCtx } from "./meta-helpers";

let ctx: MetaCtx;
beforeAll(async () => {
  ctx = await cloneMeta();
});
afterAll(async () => {
  await ctx.drop();
});

const NOW1 = "2026-12-15T10:00:00+07:00";
const NOW2 = "2026-12-15T10:30:00+07:00";
const DAYS = ["2026-12-13", "2026-12-14", "2026-12-15"];
const seedRows = (ext = "5001") =>
  DAYS.flatMap((d, i) => [row(ext, d, String(100_000 + i * 1000)), row(String(Number(ext) + 1), d, String(50_000 + i * 500), { adName: "Iklan B" })]);

describe("sinkron harian per iklan", () => {
  it("menerbitkan semua halaman sekaligus; ambil dua kali tidak mengubah total (H04)", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, ctx.demo.storeUuid, src);
    src.putDaily(a.ext, seedRows());
    const r1 = await runDailySync(ctx.pool, deps(src, NOW1), { accountId: a.accountId, kind: "manual", since: "2026-12-13", until: "2026-12-15" });
    expect(r1.status).toBe("published");
    expect(r1.pages).toBe(3); // 6 baris, 2 per halaman
    expect(await insightCount(ctx.pool, a.accountId)).toBe(6);
    const total = await totalSpend(ctx.pool, a.accountId);
    expect(total).toBe(100_000 + 101_000 + 102_000 + 50_000 + 50_500 + 51_000);

    const r2 = await runDailySync(ctx.pool, deps(src, NOW2), { accountId: a.accountId, kind: "manual", since: "2026-12-13", until: "2026-12-15" });
    expect(r2.status).toBe("published");
    expect(await insightCount(ctx.pool, a.accountId)).toBe(6);
    expect(await totalSpend(ctx.pool, a.accountId)).toBe(total);
    // area staging dibersihkan setelah terbit
    const st = await ctx.pool.query("select 1 from ad_insight_staging s join ad_sync_windows w on w.id = s.window_id where w.account_id = $1", [a.accountId]);
    expect(st.rowCount).toBe(0);
    // hari berjalan lengkap: last_complete_at maju
    const acc = await ctx.pool.query<{ last_complete_at: Date }>("select last_complete_at from ad_accounts where id = $1", [a.accountId]);
    expect(acc.rows[0]!.last_complete_at.toISOString()).toBe(new Date(NOW2).toISOString());
  });

  it("koreksi satu nominal mengganti tepat satu baris dan meninggalkan audit (H04)", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, ctx.demo.storeUuid, src);
    src.putDaily(a.ext, seedRows("5101"));
    const q = { accountId: a.accountId, kind: "manual" as const, since: "2026-12-13", until: "2026-12-15" };
    await runDailySync(ctx.pool, deps(src, NOW1), q);
    const before = await totalSpend(ctx.pool, a.accountId);
    src.correct(a.ext, "5101", "2026-12-14", "90000");
    await runDailySync(ctx.pool, deps(src, NOW2), q);
    expect(await insightCount(ctx.pool, a.accountId)).toBe(6);
    expect(await totalSpend(ctx.pool, a.accountId)).toBe(before - 101_000 + 90_000);
    const audit = await ctx.pool.query<{ entity_id: string; before_redacted: { spend: string }; after_redacted: { spend: string } }>(
      "select entity_id, before_redacted, after_redacted from audit_log where action = 'ad_insight.corrected' and entity_id = '5101:2026-12-14'",
    );
    expect(audit.rowCount).toBe(1);
    expect(Number(audit.rows[0]!.before_redacted.spend)).toBe(101_000);
    expect(Number(audit.rows[0]!.after_redacted.spend)).toBe(90_000);
  });

  it("iklan tanpa order dan iklan tanpa impresi tetap menyumbang biaya; null berbeda dari nol (H03)", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, ctx.demo.storeUuid, src);
    src.putDaily(a.ext, [row("5201", "2026-12-15", "365000"), row("5202", "2026-12-15", "10000", { impressions: null, linkClicks: 0 })]);
    await runDailySync(ctx.pool, deps(src, NOW1), { accountId: a.accountId, kind: "daily" });
    expect(await totalSpend(ctx.pool, a.accountId)).toBe(375_000);
    const r = await ctx.pool.query<{ impressions: string | null; link_clicks: string | null }>(
      "select i.impressions::text, i.link_clicks::text from ad_insights i join ads a on a.id = i.ad_id where a.ad_ext = '5202' and i.account_id = $1", [a.accountId]);
    expect(r.rows[0]!.impressions).toBeNull();
    expect(r.rows[0]!.link_clicks).toBe("0");
  });
});

describe("kegagalan dan pemulihan (U25, H05)", () => {
  it("halaman kedua gagal: total parsial tidak menggantikan snapshot lengkap; saran ditahan; permintaan terbatas", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, ctx.demo.storeUuid, src);
    src.putDaily(a.ext, seedRows("5301"));
    const q = { accountId: a.accountId, kind: "manual" as const, since: "2026-12-13", until: "2026-12-15" };
    await runDailySync(ctx.pool, deps(src, NOW1), q);
    const complete = await totalSpend(ctx.pool, a.accountId);

    // sumber berubah (lebih besar) tetapi halaman kedua gagal
    src.correct(a.ext, "5301", "2026-12-13", "999999");
    src.failDailyFromPage = 1;
    const callsBefore = src.calls.daily;
    const r = await runDailySync(ctx.pool, deps(src, NOW2), q);
    expect(r.status).toBe("partial");
    expect(r.errorCode).toBe("PAGE_FAILED");
    expect(await totalSpend(ctx.pool, a.accountId)).toBe(complete); // snapshot lengkap tetap
    expect(src.calls.daily - callsBefore).toBeLessThanOrEqual(1 + 3); // halaman 1 sekali + maksimal 3 percobaan halaman 2: tanpa loop
    const st = await ctx.pool.query("select 1 from ad_insight_staging s join ad_sync_windows w on w.id = s.window_id where w.account_id = $1", [a.accountId]);
    expect(st.rowCount).toBe(0);

    const status = await loadMetaStatus(ctx.pool, ctx.demo.storeUuid, { from: "2026-12-15", to: "2026-12-15", level: "ad" }, D1(NOW2), 60);
    expect(status).not.toBeNull();
    expect(status!.health.holdRecommendations).toBe(true);
    expect(status!.health.reasons).toContain("META_PARTIAL");
    // last_complete_at tidak maju ke waktu percobaan gagal
    const acc = await ctx.pool.query<{ last_complete_at: Date; last_attempt_status: string }>("select last_complete_at, last_attempt_status from ad_accounts where id = $1", [a.accountId]);
    expect(acc.rows[0]!.last_complete_at.toISOString()).toBe(new Date(NOW1).toISOString());
    expect(acc.rows[0]!.last_attempt_status).toBe("partial");

    // pulih: sinkron berikutnya menerbitkan dan menutup masalah
    src.failDailyFromPage = null;
    const ok = await runDailySync(ctx.pool, deps(src, "2026-12-15T11:00:00+07:00"), q);
    expect(ok.status).toBe("published");
    const after = await loadMetaStatus(ctx.pool, ctx.demo.storeUuid, { from: "2026-12-15", to: "2026-12-15", level: "ad" }, D1("2026-12-15T11:00:00+07:00"), 60);
    expect(after!.health.reasons).not.toContain("META_PARTIAL");
  });

  it("akses dicabut: status error, tanpa percobaan berulang, data lama tetap (H05)", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, ctx.demo.storeUuid, src);
    src.putDaily(a.ext, seedRows("5401"));
    const q = { accountId: a.accountId, kind: "daily" as const };
    await runDailySync(ctx.pool, deps(src, NOW1), q);
    const total = await totalSpend(ctx.pool, a.accountId);
    src.revoked = true;
    const before = src.calls.identity + src.calls.daily;
    const r = await runDailySync(ctx.pool, deps(src, NOW2), q);
    expect(r.status).toBe("failed");
    expect(r.errorCode).toBe("ACCESS_DENIED");
    expect(src.calls.identity + src.calls.daily - before).toBe(1);
    expect(await totalSpend(ctx.pool, a.accountId)).toBe(total);
    const s = await loadMetaStatus(ctx.pool, ctx.demo.storeUuid, { from: "2026-12-15", to: "2026-12-15", level: "ad" }, D1(NOW2), 60);
    expect(s!.health.state).toBe("error");
    expect(s!.health.reasons).toContain("META_ACCESS_ERROR");
    expect(s!.health.provisionalCost).toBe(true);
    const conn = await ctx.pool.query<{ status: string }>("select status from connections where id = $1", [a.connectionId]);
    expect(conn.rows[0]!.status).toBe("error");
  });

  it("batas laju: percobaan ulang dengan jeda lalu berhasil; kursor berulang ditolak", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, ctx.demo.storeUuid, src);
    src.putDaily(a.ext, seedRows("5501"));
    const waits: number[] = [];
    src.rateLimitCount = 2;
    const r = await runDailySync(ctx.pool, deps(src, NOW1, { sleep: async (ms) => void waits.push(ms) }), { accountId: a.accountId, kind: "manual", since: "2026-12-13", until: "2026-12-15" });
    expect(r.status).toBe("published");
    expect(waits.length).toBe(2);

    const loop = new FakeMetaSource();
    const b = await newAccount(ctx.pool, ctx.demo.storeUuid, loop);
    loop.putDaily(b.ext, seedRows("5601"));
    loop.loopCursor = true;
    const r2 = await runDailySync(ctx.pool, deps(loop, NOW1), { accountId: b.accountId, kind: "manual", since: "2026-12-13", until: "2026-12-15" });
    expect(r2.status).toBe("partial");
    expect(r2.errorCode).toBe("CURSOR_LOOP");
    expect(await insightCount(ctx.pool, b.accountId)).toBe(0);
  });

  it("hasil lama yang selesai terlambat diabaikan", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, ctx.demo.storeUuid, src);
    src.putDaily(a.ext, [row("5701", "2026-12-15", "100000")]);
    await runDailySync(ctx.pool, deps(src, NOW2), { accountId: a.accountId, kind: "daily" });
    src.correct(a.ext, "5701", "2026-12-15", "1");
    const late = await runDailySync(ctx.pool, deps(src, NOW1), { accountId: a.accountId, kind: "daily" }); // mulai ekstraksi lebih awal
    expect(late.status).toBe("superseded");
    expect(await totalSpend(ctx.pool, a.accountId)).toBe(100_000);
  });

  it("baris lama yang hilang dari respons baru ditandai selisih, bukan dijadikan nol", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, ctx.demo.storeUuid, src);
    src.putDaily(a.ext, seedRows("5801"));
    const q = { accountId: a.accountId, kind: "manual" as const, since: "2026-12-13", until: "2026-12-15" };
    await runDailySync(ctx.pool, deps(src, NOW1), q);
    src.removeDaily(a.ext, "5801", "2026-12-14");
    await runDailySync(ctx.pool, deps(src, NOW2), q);
    expect(await insightCount(ctx.pool, a.accountId)).toBe(6); // baris tetap ada
    const d = await ctx.pool.query<{ old_spend: string; kind: string }>("select old_spend::text, kind from ad_insight_discrepancies where account_id = $1 and status = 'open'", [a.accountId]);
    expect(d.rows).toEqual([{ old_spend: "101000.0000", kind: "missing_in_new" }]);
    // muncul lagi → selisih selesai
    src.putDaily(a.ext, [row("5801", "2026-12-14", "101000")]);
    await runDailySync(ctx.pool, deps(src, "2026-12-15T11:00:00+07:00"), q);
    const open = await ctx.pool.query("select 1 from ad_insight_discrepancies where account_id = $1 and status = 'open'", [a.accountId]);
    expect(open.rowCount).toBe(0);
  });

  it("induk berpindah dikarantina (tidak dipindah diam-diam) dan jendela parsial", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, ctx.demo.storeUuid, src);
    src.putDaily(a.ext, [row("5901", "2026-12-15", "1000")]);
    await runDailySync(ctx.pool, deps(src, NOW1), { accountId: a.accountId, kind: "daily" });
    src.putDaily(a.ext, [row("5901", "2026-12-15", "2000", { adsetExt: "9999", adsetName: "Ad set lain" })]);
    const r = await runDailySync(ctx.pool, deps(src, NOW2), { accountId: a.accountId, kind: "daily" });
    expect(r.errorCode).toBe("PARENT_CONFLICT");
    expect(r.status).toBe("partial");
    expect(await totalSpend(ctx.pool, a.accountId)).toBe(1000);
  });

  it("jendela tumpang tindih yang sedang berjalan dilewati; jendela mati dibebaskan", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, ctx.demo.storeUuid, src);
    src.putDaily(a.ext, [row("6001", "2026-12-15", "1000")]);
    const run = await ctx.pool.query<{ id: string }>("insert into sync_runs (connection_id, kind, started_at) values ($1, 'daily', $2) returning id::text", [a.connectionId, NOW1]);
    await ctx.pool.query(
      "insert into ad_sync_windows (account_id, source_run_id, report_kind, starts_on, ends_on, params_hash, fetch_started_at) values ($1, $2, 'daily', '2026-12-15', '2026-12-15', 'x', $3)",
      [a.accountId, run.rows[0]!.id, NOW1],
    );
    const skip = await runDailySync(ctx.pool, deps(src, "2026-12-15T10:05:00+07:00"), { accountId: a.accountId, kind: "daily" });
    expect(skip.status).toBe("skipped");
    const freed = await runDailySync(ctx.pool, deps(src, "2026-12-15T10:30:00+07:00"), { accountId: a.accountId, kind: "daily" });
    expect(freed.status).toBe("published");
  });
});

describe("zona waktu dan mata uang akun", () => {
  it("hari berjalan mengikuti zona akun, bukan WIB; akun berbeda zona/mata uang tidak digabung", async () => {
    const src = new FakeMetaSource();
    // 16 Des 03.00 UTC = 15 Des 22.00 di New York (WIB sudah 16 Des 10.00)
    const a = await newAccount(ctx.pool, ctx.demo.storeUuid, src, { tz: "America/New_York", currency: "USD" });
    src.putDaily(a.ext, [row("6101", "2026-12-15", "12.5", { currency: "USD" })]);
    const r = await runDailySync(ctx.pool, deps(src, "2026-12-16T03:00:00Z"), { accountId: a.accountId, kind: "daily" });
    expect(r.status).toBe("published");
    const d = await ctx.pool.query<{ report_date: string }>("select to_char(report_date, 'YYYY-MM-DD') as report_date from ad_insights where account_id = $1", [a.accountId]);
    expect(d.rows[0]!.report_date).toBe("2026-12-15"); // tanggal lokal akun dipertahankan

    const s = await loadMetaStatus(ctx.pool, ctx.demo.storeUuid, { from: "2026-12-15", to: "2026-12-15", level: "ad" }, D1("2026-12-16T03:05:00Z"), 60);
    expect(s!.health.incomparableAccounts).toContain(a.ext);
    expect(s!.health.reasons).toContain("META_ACCOUNT_INCOMPARABLE");
  });

  it("mata uang berubah di sumber: ditolak dan dicatat, tanpa data baru", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, ctx.demo.storeUuid, src);
    src.putDaily(a.ext, [row("6201", "2026-12-15", "1000")]);
    src.setIdentity({ accountExt: a.ext, name: "x", currency: "USD", timezoneName: "Asia/Jakarta" });
    const r = await runDailySync(ctx.pool, deps(src, NOW1), { accountId: a.accountId, kind: "daily" });
    expect(r.errorCode).toBe("CURRENCY_MISMATCH");
    expect(await insightCount(ctx.pool, a.accountId)).toBe(0);
    const d = await ctx.pool.query("select 1 from ad_insight_discrepancies where account_id = $1 and kind = 'currency_mismatch'", [a.accountId]);
    expect(d.rowCount).toBe(1);
  });

  it("akun di luar cakupan sumber ditolak (H01)", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, ctx.demo.storeUuid, src);
    src.allowed = new Set(["111"]);
    const r = await runDailySync(ctx.pool, deps(src, NOW1), { accountId: a.accountId, kind: "daily" });
    expect(r.errorCode).toBe("ACCESS_DENIED");
  });
});

describe("kesehatan murni", () => {
  it("terlambat setelah 60 menit tanpa penerbitan lengkap", () => {
    const acc = { accountExt: "1", currency: "IDR", timezoneName: "Asia/Jakarta", enabled: true, status: "ok" as const, lastCompleteAt: D1("2026-12-15T09:00:00+07:00"), lastPeriodCompleteAt: D1("2026-12-15T09:00:00+07:00"), lastAttemptStatus: "succeeded" as const, lastPeriodStatus: "succeeded" as const, openProblem: false };
    expect(computeMetaHealth([acc], D1("2026-12-15T09:59:00+07:00")).holdRecommendations).toBe(false);
    const late = computeMetaHealth([acc], D1("2026-12-15T10:01:00+07:00"));
    expect(late.reasons).toContain("META_STALE");
    expect(late.holdRecommendations).toBe(true);
  });
});

function D1(s: string): Date {
  return new Date(s);
}
