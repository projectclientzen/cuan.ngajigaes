// P4 · CSV cadangan lalu API pulih (H08, U24), reach/frequency per tingkat (U26, F07), atribusi order (U08, U27, H07).
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { approveCsvImport, rejectCsvImport, requestCsvImport } from "../../src/server/meta/csv-import";
import { attributeOrders, recordTouch } from "../../src/server/meta/attribution";
import { loadMetaStatus } from "../../src/server/meta/health";
import { HttpMetaReadClient } from "../../src/server/meta/http-client";
import { FakeMetaSource } from "../../src/server/meta/source";
import { runDailySync, runPeriodSync } from "../../src/server/meta/sync";
import { cloneMeta, D, deps, insightCount, newAccount, row, totalSpend, type MetaCtx } from "./meta-helpers";

let ctx: MetaCtx;
let owner: string;
beforeAll(async () => {
  ctx = await cloneMeta();
  owner = (await ctx.pool.query<{ id: string }>("select id::text from users where login = 'owner@ngajigaes.test'")).rows[0]!.id;
});
afterAll(async () => {
  await ctx.drop();
});

const NOW = "2026-12-15T10:00:00+07:00";
const NOW2 = "2026-12-15T11:00:00+07:00";
const csv = (rows: string[], head = "Ad ID,Day,Amount spent,Impressions,Link clicks") => [head, ...rows].join("\n");

describe("CSV cadangan lalu API pulih (U24, H08)", () => {
  it("CSV disetujui menerbitkan biaya; API pulih menggantikan cakupan yang sama tanpa penjumlahan dua kali", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, src);
    // API normal untuk 13-14 Des, lalu API macet untuk 15 Des
    src.putDaily(a.ext, [row("7001", "2026-12-13", "100000"), row("7001", "2026-12-14", "110000"), row("7002", "2026-12-14", "40000")]);
    await runDailySync(ctx.pool, deps(src, NOW), { accountId: a.accountId, kind: "manual", since: "2026-12-13", until: "2026-12-14" });
    const base = await totalSpend(ctx.pool, a.accountId);
    expect(base).toBe(250_000);

    const file = csv(["7001,2026-12-15,120000,5000,90", "7002,2026-12-15,30000,3000,40"]);
    const req = await requestCsvImport(ctx.pool, { storeUuid: a.storeUuid, accountId: a.accountId, csv: file, reason: "API Meta tertunda sejak pagi", fileName: "ads-15des.csv", requestedBy: owner, now: D(NOW) });
    expect(req.ok).toBe(true);
    if (!req.ok) return;
    // belum disetujui: angka laporan tidak berubah
    expect(await totalSpend(ctx.pool, a.accountId)).toBe(base);

    // pemohon tidak boleh menyetujui sendiri
    const self = await approveCsvImport(ctx.pool, { storeUuid: a.storeUuid, sourceId: req.sourceId, approverId: owner, now: D(NOW) });
    expect(self.ok).toBe(false);
    const approver = (await ctx.pool.query<{ id: string }>("select id::text from users where login = 'finance@ngajigaes.test'")).rows[0]!.id;
    const ok = await approveCsvImport(ctx.pool, { storeUuid: a.storeUuid, sourceId: req.sourceId, approverId: approver, now: D(NOW) });
    expect(ok).toEqual({ ok: true, rows: 2, replay: false });
    expect(await totalSpend(ctx.pool, a.accountId)).toBe(base + 150_000);
    const kinds = await ctx.pool.query<{ source_kind: string; n: string }>("select source_kind, count(*)::text as n from ad_insights where account_id = $1 group by 1 order by 1", [a.accountId]);
    expect(kinds.rows).toEqual([{ source_kind: "csv_recovery", n: "2" }, { source_kind: "meta_api", n: "3" }]);

    // persetujuan ulang aman (idempoten), impor ulang berkas sama tidak membuat sumber kedua
    expect((await approveCsvImport(ctx.pool, { storeUuid: a.storeUuid, sourceId: req.sourceId, approverId: approver, now: D(NOW) })).ok).toBe(true);
    const again = await requestCsvImport(ctx.pool, { storeUuid: a.storeUuid, accountId: a.accountId, csv: file, reason: "ulang", fileName: "ads-15des.csv", requestedBy: owner, now: D(NOW) });
    expect(again.ok && again.replay).toBe(true);
    expect(await totalSpend(ctx.pool, a.accountId)).toBe(base + 150_000);
    expect((await ctx.pool.query("select 1 from ad_sources where account_id = $1", [a.accountId])).rowCount).toBe(1);

    // cakupan harian kini lengkap (CSV disetujui menutup 15 Des) dan ditandai sebagai CSV aktif
    const st = await loadMetaStatus(ctx.pool, a.storeUuid, { from: "2026-12-13", to: "2026-12-15", level: "ad" }, D(NOW), 60);
    expect(st!.sync.daily.missing_days).toEqual([]);
    expect(st!.sync.csv_recovery_active).toBe(true);

    // API pulih: angka Meta menggantikan baris CSV pada kunci yang sama; satu angka dikoreksi
    src.putDaily(a.ext, [row("7001", "2026-12-15", "121000"), row("7002", "2026-12-15", "30000")]);
    const rec = await runDailySync(ctx.pool, deps(src, NOW2), { accountId: a.accountId, kind: "manual", since: "2026-12-15", until: "2026-12-15" });
    expect(rec.status).toBe("published");
    expect(await insightCount(ctx.pool, a.accountId)).toBe(5);
    expect(await totalSpend(ctx.pool, a.accountId)).toBe(base + 151_000);
    const k2 = await ctx.pool.query<{ source_kind: string }>("select distinct source_kind from ad_insights where account_id = $1", [a.accountId]);
    expect(k2.rows).toEqual([{ source_kind: "meta_api" }]);
    const src2 = await ctx.pool.query<{ status: string }>("select status from ad_sources where account_id = $1", [a.accountId]);
    expect(src2.rows[0]!.status).toBe("superseded");
    // jejak sumber: audit mencatat pergantian
    const aud = await ctx.pool.query("select 1 from audit_log where entity = 'ad_insight' and entity_id like '7001:2026-12-15' and action = 'ad_insight.corrected'");
    expect(aud.rowCount).toBeGreaterThanOrEqual(1);
  });

  it("CSV tanpa kolom ID iklan, nama saja, iklan tak dikenal, mata uang beda atau rumus ditolak", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, src);
    src.putDaily(a.ext, [row("7101", "2026-12-14", "1000")]);
    await runDailySync(ctx.pool, deps(src, NOW), { accountId: a.accountId, kind: "manual", since: "2026-12-14", until: "2026-12-14" });
    const base = { storeUuid: a.storeUuid, accountId: a.accountId, reason: "uji", fileName: "x.csv", requestedBy: null, now: D(NOW) };
    const byName = await requestCsvImport(ctx.pool, { ...base, csv: csv(["Iklan 7101,2026-12-15,500"], "Ad name,Day,Amount spent") });
    expect(byName).toMatchObject({ ok: false, code: "INVALID_CSV" });
    const unknown = await requestCsvImport(ctx.pool, { ...base, csv: csv(["999,2026-12-15,500,1,1"]) });
    expect(unknown).toMatchObject({ ok: false, code: "UNKNOWN_ADS" });
    const cur = await requestCsvImport(ctx.pool, { ...base, csv: csv(["7101,2026-12-15,500,1,1,USD"], "Ad ID,Day,Amount spent,Impressions,Link clicks,Currency") });
    expect(cur).toMatchObject({ ok: false, code: "INVALID_CSV" });
    const formula = await requestCsvImport(ctx.pool, { ...base, csv: csv(["7101,2026-12-15,=1+1,1,1"]) });
    expect(formula).toMatchObject({ ok: false, code: "INVALID_CSV" });
    const future = await requestCsvImport(ctx.pool, { ...base, csv: csv(["7101,2026-12-20,500,1,1"]) });
    expect(future).toMatchObject({ ok: false, code: "OUT_OF_SCOPE" });
    const dupRow = await requestCsvImport(ctx.pool, { ...base, csv: csv(["7101,2026-12-15,500,1,1", "7101,2026-12-15,600,1,1"]) });
    expect(dupRow).toMatchObject({ ok: false, code: "INVALID_CSV" });
    // toko lain tidak dapat mengimpor ke akun ini
    const other = await requestCsvImport(ctx.pool, { ...base, storeUuid: ctx.demo.storeUuid, csv: csv(["7101,2026-12-15,500,1,1"]) });
    expect(other).toMatchObject({ ok: false, code: "ACCOUNT_NOT_FOUND" });
    expect(await totalSpend(ctx.pool, a.accountId)).toBe(1000);
  });

  it("pengajuan ditolak tidak mengubah angka dan tidak meninggalkan staging", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, src);
    src.putDaily(a.ext, [row("7201", "2026-12-14", "1000")]);
    await runDailySync(ctx.pool, deps(src, NOW), { accountId: a.accountId, kind: "manual", since: "2026-12-14", until: "2026-12-14" });
    const r = await requestCsvImport(ctx.pool, { storeUuid: a.storeUuid, accountId: a.accountId, csv: csv(["7201,2026-12-14,9999,1,1"]), reason: "uji tolak", fileName: "t.csv", requestedBy: owner, now: D(NOW) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(await rejectCsvImport(ctx.pool, { storeUuid: a.storeUuid, sourceId: r.sourceId, actorId: owner, reason: "salah berkas" })).toBe(true);
    expect(await totalSpend(ctx.pool, a.accountId)).toBe(1000);
    expect((await ctx.pool.query("select 1 from ad_insight_staging s join ad_sync_windows w on w.id = s.window_id where w.account_id = $1", [a.accountId])).rowCount).toBe(0);
  });
});

describe("reach dan frequency per tingkat (U26, F07, H06)", () => {
  it("diambil langsung per tingkat dan rentang; belanja tidak berubah; tidak dijumlahkan dari harian", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, src);
    src.putDaily(a.ext, [
      row("7301", "2026-12-14", "100000", { campaignExt: "8001", adsetExt: "8101" }),
      row("7301", "2026-12-15", "100000", { campaignExt: "8001", adsetExt: "8101" }),
      row("7302", "2026-12-14", "50000", { campaignExt: "8001", adsetExt: "8101", adName: "B" }),
      row("7302", "2026-12-15", "50000", { campaignExt: "8001", adsetExt: "8101", adName: "B" }),
    ]);
    const q = { accountId: a.accountId, kind: "manual" as const, since: "2026-12-14", until: "2026-12-15" };
    await runDailySync(ctx.pool, deps(src, NOW), q);
    const spend0 = await totalSpend(ctx.pool, a.accountId);

    // reach akun < jumlah reach iklan (orang yang sama melihat dua iklan)
    src.putPeriod(a.ext, "ad", "2026-12-14", "2026-12-15", [
      { level: "ad", entityExt: "7301", reach: 6000, frequency: "1.8000" },
      { level: "ad", entityExt: "7302", reach: 3000, frequency: "1.5" },
      { level: "ad", entityExt: "7399", reach: 1, frequency: "1" }, // bukan milik akun: dilewati
    ]);
    src.putPeriod(a.ext, "campaign", "2026-12-14", "2026-12-15", [{ level: "campaign", entityExt: "8001", reach: 7500, frequency: "1.9" }]);
    src.putPeriod(a.ext, "account", "2026-12-14", "2026-12-15", [{ level: "account", entityExt: a.ext, reach: 7500, frequency: "1.9" }]);
    for (const level of ["ad", "campaign", "account"] as const) {
      const r = await runPeriodSync(ctx.pool, deps(src, NOW2), { accountId: a.accountId, level, since: "2026-12-14", until: "2026-12-15" });
      expect(r.status).toBe("published");
    }
    expect(await totalSpend(ctx.pool, a.accountId)).toBe(spend0);
    const m = await ctx.pool.query<{ level: string; entity_ext: string; reach: string }>("select level, entity_ext, reach::text from ad_period_metrics where account_id = $1 order by level, entity_ext", [a.accountId]);
    expect(m.rows.map((x) => `${x.level}:${x.entity_ext}:${x.reach}`)).toEqual(["account:" + a.ext + ":7500", "ad:7301:6000", "ad:7302:3000", "campaign:8001:7500"]);
    // reach kampanye tidak sama dengan jumlah reach iklan
    expect(7500).toBeLessThan(6000 + 3000);

    const st = await loadMetaStatus(ctx.pool, a.storeUuid, { from: "2026-12-14", to: "2026-12-15", level: "campaign" }, D(NOW2), 60);
    expect(st!.sync.period.complete).toBe(true);
    // rentang lain atau tingkat lain belum diambil: dilaporkan tidak lengkap (bukan dikira-kira dari harian)
    const other = await loadMetaStatus(ctx.pool, a.storeUuid, { from: "2026-12-14", to: "2026-12-15", level: "adset" }, D(NOW2), 60);
    expect(other!.sync.period).toMatchObject({ complete: false, reason: "PERIOD_NOT_FETCHED" });
    // belanja harian tetap lengkap
    expect(st!.sync.daily.complete).toBe(true);
  });

  it("frequency 6 desimal dari klien HTTP tiruan lolos validasi dan tersimpan 4 desimal", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, src);
    src.putDaily(a.ext, [row("7501", "2026-12-15", "1000"), row("7502", "2026-12-15", "2000")]);
    await runDailySync(ctx.pool, deps(src, NOW), { accountId: a.accountId, kind: "daily" });
    const body = { data: [{ ad_id: "7501", reach: "900", frequency: "1.141288" }, { ad_id: "7502", reach: "800", frequency: "1.11617" }] };
    const calls: string[] = [];
    const http = new HttpMetaReadClient({
      version: "v21.0", token: "TOKEN-UJI", allowedAccounts: [a.ext], enabled: true,
      fetchImpl: (async (u: URL, init: RequestInit) => { calls.push(`${init.method} ${String(u)}`); const isInsights = new URL(String(u)).pathname.endsWith("/insights"); return new Response(JSON.stringify(isInsights ? body : { account_id: a.ext, name: "Akun uji", currency: "IDR", timezone_name: "Asia/Jakarta" }), { status: 200 }); }) as unknown as typeof fetch,
    });
    const r = await runPeriodSync(ctx.pool, deps(src, NOW2, { client: http }), { accountId: a.accountId, level: "ad", since: "2026-12-15", until: "2026-12-15" });
    expect(r.status).toBe("published");
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.startsWith("GET "))).toBe(true);
    const m = await ctx.pool.query<{ entity_ext: string; frequency: string }>("select entity_ext, frequency::text from ad_period_metrics where account_id = $1 order by entity_ext", [a.accountId]);
    expect(m.rows).toEqual([{ entity_ext: "7501", frequency: "1.1413" }, { entity_ext: "7502", frequency: "1.1162" }]);
  });

  it("laporan periode gagal hanya menahan fatigue, bukan seluruh saran (H05)", async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, src);
    src.putDaily(a.ext, [row("7401", "2026-12-15", "1000")]);
    await runDailySync(ctx.pool, deps(src, NOW), { accountId: a.accountId, kind: "daily" });
    src.putPeriod(a.ext, "ad", "2026-12-15", "2026-12-15", [{ level: "ad", entityExt: "7401", reach: 10, frequency: "1" }]);
    await runPeriodSync(ctx.pool, deps(src, NOW), { accountId: a.accountId, level: "ad", since: "2026-12-15", until: "2026-12-15" });
    src.failPeriod = true;
    const bad = await runPeriodSync(ctx.pool, deps(src, NOW2), { accountId: a.accountId, level: "ad", since: "2026-12-15", until: "2026-12-15" });
    expect(bad.status).toBe("failed");
    const st = await loadMetaStatus(ctx.pool, a.storeUuid, { from: "2026-12-15", to: "2026-12-15", level: "ad" }, D(NOW2), 60);
    expect(st!.health.holdFatigue).toBe(true);
    expect(st!.health.holdRecommendations).toBe(false);
    expect(st!.health.provisionalCost).toBe(false);
    // data lama reach tetap tersimpan
    expect((await ctx.pool.query("select 1 from ad_period_metrics where account_id = $1", [a.accountId])).rowCount).toBe(1);
  });
});

describe("atribusi order (U08, U27, H07)", () => {
  let storeUuid: string;
  let accountExt: string;
  const ads: Record<string, string> = {};

  async function mkOrder(ext: string, orderedAt: string, goods: number, paid = true, paidAtIso?: string): Promise<string> {
    const id = randomUUID();
    await ctx.pool.query(
      `insert into orders (id, store_id, external_id, ordered_at, order_status, payment_status, paid_at, goods_net, invoice_total, last_event_at)
       values ($1, $2, $3, $4, 'confirmed', $5, $6, $7, $7, $4)`,
      [id, storeUuid, ext, orderedAt, paid ? "paid" : "pending", paid ? (paidAtIso ? new Date(paidAtIso) : new Date(new Date(orderedAt).getTime() + 180_000)) : null, goods],
    );
    return id;
  }
  const classOf = async (orderId: string) =>
    (await ctx.pool.query<{ kind: string; basis: string; ad_ext: string | null; candidates: string[] }>(
      `select c.kind, c.basis, a.ad_ext, c.candidates from credits c left join touches t on t.id = c.touch_id left join ads a on a.id = t.ad_id
        where c.order_id = $1 and c.kind <> 'assist'`, [orderId])).rows[0]!;
  const assistsOf = async (orderId: string) => Number((await ctx.pool.query<{ n: string }>("select count(*)::text as n from credits where order_id = $1 and kind = 'assist'", [orderId])).rows[0]!.n);

  beforeAll(async () => {
    const src = new FakeMetaSource();
    const a = await newAccount(ctx.pool, src);
    storeUuid = a.storeUuid;
    accountExt = a.ext;
    src.putDaily(a.ext, [row("7501", "2026-12-15", "1000", { adName: "Materi A" }), row("7502", "2026-12-15", "1000", { adName: "Materi B", adsetExt: "9102" })]);
    await runDailySync(ctx.pool, deps(src, NOW), { accountId: a.accountId, kind: "daily" });
    for (const r of (await ctx.pool.query<{ id: string; ad_ext: string }>("select id::text, ad_ext from ads where account_id = $1", [a.accountId])).rows) ads[r.ad_ext] = r.id;
  });

  const T = (min: number) => new Date(new Date("2026-12-15T09:00:00+07:00").getTime() + min * 60_000);

  it("order dengan ID iklan valid, tanpa ID, ambigu, UTM saja dan dibantu WA masing-masing dihitung sekali; omzet tidak bertambah", async () => {
    const oA = await mkOrder("ATR-A", "2026-12-15T09:00:00+07:00", 100_000); // iklan + WA
    const oB = await mkOrder("ATR-B", "2026-12-15T09:10:00+07:00", 80_000); // tanpa ID
    const oC = await mkOrder("ATR-C", "2026-12-15T09:20:00+07:00", 60_000); // ambigu
    const oD = await mkOrder("ATR-D", "2026-12-15T09:30:00+07:00", 40_000); // UTM checkout saja
    const oE = await mkOrder("ATR-E", "2026-12-15T09:40:00+07:00", 30_000); // klik, tetapi hanya nama (bukan ID)
    const oF = await mkOrder("ATR-F", "2026-12-15T09:50:00+07:00", 20_000, false); // belum lunas

    await recordTouch(ctx.pool, { storeId: storeUuid, orderId: oA, source: "meta_paid", evidenceKind: "click_id", clickRef: "clk-A", adExt: "7501", touchedAt: T(-30) });
    await recordTouch(ctx.pool, { storeId: storeUuid, orderId: oA, source: "whatsapp", evidenceKind: "whatsapp_message", touchedAt: T(-10) });
    const t1 = await recordTouch(ctx.pool, { storeId: storeUuid, orderId: oC, source: "meta_paid", evidenceKind: "click_id", clickRef: "clk-C1", adExt: "7501", touchedAt: T(10) });
    const t2 = await recordTouch(ctx.pool, { storeId: storeUuid, orderId: oC, source: "meta_paid", evidenceKind: "click_id", clickRef: "clk-C2", adExt: "7502", touchedAt: T(10) });
    expect([t1.matchStatus, t2.matchStatus]).toEqual(["matched", "matched"]);
    await recordTouch(ctx.pool, { storeId: storeUuid, orderId: oD, source: "meta_paid", evidenceKind: "checkout_utm", utm: { utm_content: "7501", utm_source: "facebook" }, touchedAt: T(25) });
    const byName = await recordTouch(ctx.pool, { storeId: storeUuid, orderId: oE, source: "meta_paid", evidenceKind: "click_id", clickRef: "clk-E", utm: { utm_content: "Materi A", utm_campaign: "Kampanye Uji" }, touchedAt: T(30) });
    expect(byName).toMatchObject({ matchStatus: "unmatched", adId: null });
    // ID iklan akun lain (di luar cakupan toko) tidak cocok
    const foreign = await recordTouch(ctx.pool, { storeId: ctx.demo.storeUuid, orderId: null, source: "meta_paid", evidenceKind: "click_id", clickRef: "clk-X", adExt: "7501", touchedAt: T(0) });
    expect(foreign.matchStatus).toBe("unmatched");

    const r1 = await attributeOrders(ctx.pool, storeUuid);
    expect(r1.orders).toBe(6);
    expect(await classOf(oA)).toMatchObject({ kind: "primary", ad_ext: "7501", basis: "LAST_PAID_CLICK_7D" });
    expect(await assistsOf(oA)).toBe(1);
    expect(await classOf(oB)).toMatchObject({ kind: "unmatched", basis: "NO_EVIDENCE" });
    const c = await classOf(oC);
    expect(c.kind).toBe("ambiguous");
    expect(c.candidates.length).toBe(2);
    // attr-2: UTM checkout ber-ID iklan persis mendapat kredit.
    expect(await classOf(oD)).toMatchObject({ kind: "primary", ad_ext: "7501", basis: "UTM_CHECKOUT_AD" });
    expect(await classOf(oE)).toMatchObject({ kind: "unmatched", basis: "CLICK_AD_ID_UNRESOLVED" });
    expect(await classOf(oF)).toMatchObject({ kind: "unmatched" });

    // satu klasifikasi per order; kredit primary maksimal satu per order (order A dan D)
    const per = await ctx.pool.query<{ n: string }>("select max(n)::text as n from (select count(*) as n from credits where store_id = $1 and kind <> 'assist' group by order_id) x", [storeUuid]);
    expect(per.rows[0]!.n).toBe("1");
    const prim = await ctx.pool.query<{ n: string }>("select count(*)::text as n from credits where store_id = $1 and kind = 'primary'", [storeUuid]);
    expect(prim.rows[0]!.n).toBe("2");

    // omzet bisnis dihitung dari orders (sekali per order); bantuan WA dan kredit iklan tidak menambah
    const rev = await ctx.pool.query<{ total: string; ad: string; wa: string }>(
      `select sum(o.goods_net)::text as total,
              coalesce(sum(o.goods_net) filter (where exists (select 1 from credits c where c.order_id = o.id and c.kind = 'primary')), 0)::text as ad,
              coalesce(sum(o.goods_net) filter (where exists (select 1 from credits c where c.order_id = o.id and c.kind = 'assist')), 0)::text as wa
         from orders o where o.store_id = $1 and o.paid_at is not null`, [storeUuid]);
    expect(rev.rows[0]).toEqual({ total: String(100_000 + 80_000 + 60_000 + 40_000 + 30_000), ad: "140000", wa: "100000" });
    // join naif credits x orders akan menggandakan omzet order A (primary + assist): pastikan itu yang dihindari
    const naive = await ctx.pool.query<{ s: string }>("select sum(o.goods_net)::text as s from orders o join credits c on c.order_id = o.id where o.id = $1", [oA]);
    expect(naive.rows[0]!.s).toBe("200000");

    // idempoten: ulang tanpa perubahan jejak tidak mengubah apa pun
    const rev0 = await ctx.pool.query<{ r: string }>("select last_revision::text as r from store_revisions where store_id = $1", [storeUuid]);
    const r2 = await attributeOrders(ctx.pool, storeUuid);
    expect(r2.changed).toBe(0);
    const rev1 = await ctx.pool.query<{ r: string }>("select last_revision::text as r from store_revisions where store_id = $1", [storeUuid]);
    expect(rev1.rows[0]!.r).toBe(rev0.rows[0]!.r);
    void accountExt;
  });

  it("klik yang lebih lama di luar 7 hari dan pembayaran lewat batas tidak diberi kredit", async () => {
    const oG = await mkOrder("ATR-G", "2026-12-15T10:00:00+07:00", 10_000);
    await recordTouch(ctx.pool, { storeId: storeUuid, orderId: oG, source: "meta_paid", evidenceKind: "click_id", clickRef: "clk-G", adExt: "7501", touchedAt: new Date("2026-12-07T09:00:00+07:00") });
    await attributeOrders(ctx.pool, storeUuid, { orderIds: [oG] });
    expect(await classOf(oG)).toMatchObject({ kind: "unmatched", basis: "NO_EVIDENCE" });

    const oH = await mkOrder("ATR-H", "2026-12-01T10:00:00+07:00", 10_000, true, "2026-12-10T10:00:00+07:00");
    await recordTouch(ctx.pool, { storeId: storeUuid, orderId: oH, source: "meta_paid", evidenceKind: "click_id", clickRef: "clk-H", adExt: "7501", touchedAt: new Date("2026-12-01T09:30:00+07:00") });
    await attributeOrders(ctx.pool, storeUuid, { orderIds: [oH] });
    expect(await classOf(oH)).toMatchObject({ kind: "unmatched", basis: "PAYMENT_AFTER_WINDOW" });
  });

  it("UTM tidak dapat mengaku sebagai klik dan kredit primary kedua per order ditolak basis data", async () => {
    await expect(ctx.pool.query("insert into touches (store_id, source, evidence_kind, click_ref, touched_at) values ($1, 'meta_paid', 'checkout_utm', 'x', now())", [storeUuid])).rejects.toMatchObject({ code: "23514" });
    const oI = await mkOrder("ATR-I", "2026-12-15T11:00:00+07:00", 5_000);
    const t = await recordTouch(ctx.pool, { storeId: storeUuid, orderId: oI, source: "meta_paid", evidenceKind: "click_id", clickRef: "clk-I", adExt: "7501", touchedAt: T(120) });
    await attributeOrders(ctx.pool, storeUuid, { orderIds: [oI] });
    await expect(ctx.pool.query("insert into credits (store_id, order_id, touch_id, kind, rule_version, basis) values ($1, $2, $3, 'primary', 'x', 'x')", [storeUuid, oI, t.id])).rejects.toMatchObject({ code: "23505" });
  });
});
