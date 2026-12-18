// A1 · rekonsiliasi Meta 7 hari di PostgreSQL (mode test), DB sementara sendiri:
// pembuatan dengan angka Ads Manager, selisih memblokir "cocok", pembuat tidak bisa menyetujui sendiri, MFA segar untuk tinjau,
// koreksi susulan membatalkan perbandingan, aturan integritas di basis data, label laporan lengkap, isolasi toko.
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { createDatabase, dropDatabase } from "../../scripts/lib/admin";
import { migrate } from "../../scripts/lib/migrate";
import { seedTestData, SEED_USERS } from "../../scripts/lib/seed";
import { withDatabase } from "../../src/server/db/url";
import { loginWithPassword } from "../../src/server/auth-login";
import type { AdsInsightsResponse, ApiError, ReconListResponse, ReconRowDto } from "../../src/types/api";
import { fakeSession, get, MFA_KEY, newPool, send, useTestMode } from "./auth-helpers";

const sess = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("@/server/session", () => ({ getSession: async () => sess.current }));

const serverUrl = inject("serverUrl");
const OWNER = "owner@ngajigaes.test";
const FINANCE = "finance@ngajigaes.test";
const MARKETING = "marketing@ngajigaes.test";
const CS = "cs@ngajigaes.test";
const CS_B = "cs.b@ngajigaes.test";
const ACC = "1200000001";
const FROM = "2026-12-08";
const TO = "2026-12-14";

let dbName: string;
let pool: Pool;
let passwords: Record<string, string>;
const body = async <T>(r: Response) => (await r.json()) as T;

beforeAll(async () => {
  dbName = `ng_it_rekon_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  await createDatabase(serverUrl, dbName);
  const url = withDatabase(serverUrl, dbName);
  await migrate(url);
  passwords = Object.fromEntries(SEED_USERS.map((u) => [u.login, "Sandi-" + u.key + "-12345"]));
  await seedTestData(url, passwords);
  useTestMode(url);
  pool = newPool(url);
});
afterAll(async () => {
  sess.current = null;
  await pool.end();
  const { getPool } = await import("../../src/server/db/pool");
  await getPool().end().catch(() => {});
  await dropDatabase(serverUrl, dbName);
});

async function loginAs(login: string, mfa = false): Promise<void> {
  const r = await loginWithPassword(pool, { login, password: passwords[login]!, ip: null, userAgent: "vitest", mfaKey: MFA_KEY });
  if (r.status !== "ok") throw new Error("login gagal: " + r.status);
  const s = fakeSession();
  s.sid = r.sessionId;
  sess.current = s;
  if (mfa) await pool.query("update auth_sessions set mfa_verified_at = now() where id = $1", [r.sessionId]);
}

const routes = async () => ({
  list: await import("../../src/app/api/v1/ads/reconciliations/route"),
  review: (await import("../../src/app/api/v1/ads/reconciliations/[id]/review/route")).POST,
  ads: (await import("../../src/app/api/v1/ads/insights/route")).GET,
});
const reviewReq = (r: Awaited<ReturnType<typeof routes>>, id: string, b: unknown) => r.review(send("POST", `/ads/reconciliations/${id}/review`, b), { params: Promise.resolve({ id }) });

/** Angka aplikasi untuk rentang uji langsung dari ad_insights (bukan lewat kode yang diuji). */
async function dbTotals() {
  const q = await pool.query<{ s: string; i: string; c: string }>(
    `select coalesce(sum(i.spend),0)::text s, coalesce(sum(i.impressions),0)::text i, coalesce(sum(i.link_clicks),0)::text c
       from ad_insights i join ad_accounts a on a.id = i.account_id where a.account_ext = $1 and i.report_date between $2 and $3`,
    [ACC, FROM, TO],
  );
  const x = q.rows[0]!;
  return { spend: String(Number(x.s)), impressions: Number(x.i), clicks: Number(x.c) };
}
const createReq = async (r: Awaited<ReturnType<typeof routes>>, extra: Record<string, unknown> = {}) => {
  const t = await dbTotals();
  return r.list.POST(send("POST", "/ads/reconciliations", { account_ext: ACC, from: FROM, to: TO, expected_spend: t.spend, expected_impressions: t.impressions, expected_link_clicks: t.clicks, ...extra }));
};

describe("rekonsiliasi Meta di PostgreSQL", () => {
  it("awal: none, label laporan lengkap ditahan; marketing melihat tapi tidak membuat; CS ditolak", async () => {
    const r = await routes();
    await loginAs(MARKETING);
    const ads = await body<AdsInsightsResponse>(await r.ads(get("/ads/insights")));
    expect(ads.reconciliation).toMatchObject({ status: "none", matched_fresh: false });
    expect(ads.full_report?.ready).toBe(false);
    expect(ads.full_report?.reasons).toContain("RECON_NONE");
    expect((await createReq(r)).status).toBe(403);
    await loginAs(CS);
    expect((await r.list.GET(get("/ads/reconciliations"))).status).toBe(403);
    await loginAs(FINANCE);
    const l = await body<ReconListResponse>(await r.list.GET(get("/ads/reconciliations")));
    expect(l).toMatchObject({ can_create: true, can_review: true, default_range: { from: FROM, to: TO } });
    expect(l.accounts.map((a) => a.account_ext)).toEqual([ACC]);
    expect(l.reconciliations).toEqual([]);
  });

  it("alur cocok: keuangan membuat, tinjau butuh MFA segar dan orang lain, lalu label terbuka", async () => {
    const r = await routes();
    await loginAs(FINANCE);
    const created = await createReq(r);
    expect(created.status).toBe(201);
    const row = (await body<{ reconciliation: ReconRowDto }>(created)).reconciliation;
    expect(row).toMatchObject({ status: "pending_review", discrepancy_count: 0, account_ext: ACC, from: FROM, to: TO, created_by_me: true, current: true });

    // Tanpa MFA segar: ditolak sebelum menyentuh data.
    const noMfa = await reviewReq(r, row.id, { decision: "matched", evidence_ref: "ekspor-ads-manager.csv" });
    expect(noMfa.status).toBe(403);
    expect((await body<ApiError>(noMfa)).error.code).toBe("MFA_ENROLL_REQUIRED");
    // Dengan MFA segar, pembuat tetap tidak boleh menyatakan cocok.
    await loginAs(FINANCE, true);
    const own = await reviewReq(r, row.id, { decision: "matched", evidence_ref: "ekspor-ads-manager.csv" });
    expect(own.status).toBe(409);
    expect((await body<ApiError>(own)).error.code).toBe("SAME_USER");

    await loginAs(OWNER, true);
    const ads0 = await body<AdsInsightsResponse>(await r.ads(get("/ads/insights")));
    expect(ads0.reconciliation?.status).toBe("pending_review");
    expect(ads0.full_report?.reasons).toContain("RECON_PENDING");
    const ok = await reviewReq(r, row.id, { decision: "matched", evidence_ref: "ekspor-ads-manager.csv sha256:ab12", note: "Cocok sampai rupiah" });
    expect(ok.status).toBe(200);
    expect((await body<{ reconciliation: ReconRowDto }>(ok)).reconciliation).toMatchObject({ status: "matched", reviewed_by: "Mas Zen", review_note: "Cocok sampai rupiah" });
    const ads1 = await body<AdsInsightsResponse>(await r.ads(get("/ads/insights")));
    expect(ads1.reconciliation).toMatchObject({ status: "matched", matched_fresh: true, from: FROM, to: TO });
    expect(ads1.full_report?.reasons ?? []).not.toContain("RECON_NONE");
    // Hanya alasan rekonsiliasi yang dilepas; sinkron lengkap tetap menentukan sisanya.
    expect(ads1.full_report?.reasons.filter((x) => x.startsWith("RECON_"))).toEqual([]);

    // Koreksi susulan pada ad_insights setelah cocok: label ditahan lagi (data berubah).
    await pool.query("update ad_insights set spend = spend + 1 where id = (select i.id from ad_insights i join ad_accounts a on a.id = i.account_id where a.account_ext = $1 and i.report_date = $2 order by i.id limit 1)", [ACC, FROM]);
    const ads2 = await body<AdsInsightsResponse>(await r.ads(get("/ads/insights")));
    expect(ads2.reconciliation).toMatchObject({ status: "matched", matched_fresh: false, data_changed: true });
    expect(ads2.full_report?.reasons).toContain("RECON_DATA_CHANGED");
    await pool.query("update ad_insights set spend = spend - 1 where id = (select i.id from ad_insights i join ad_accounts a on a.id = i.account_id where a.account_ext = $1 and i.report_date = $2 order by i.id limit 1)", [ACC, FROM]);
  });

  it("selisih: tidak bisa dinyatakan cocok (API dan basis data), tercatat sebagai mismatch dengan bukti", async () => {
    const r = await routes();
    await loginAs(FINANCE);
    const t = await dbTotals();
    const created = await createReq(r, { expected_spend: String(Number(t.spend) + 5000), expected_impressions: t.impressions - 3 });
    const row = (await body<{ reconciliation: ReconRowDto }>(created)).reconciliation;
    expect(row.discrepancy_count).toBe(2);
    expect(row.discrepancies.map((l) => [l.field, l.diff])).toEqual([["spend", "-5000"], ["impressions", "3"]]);
    await loginAs(OWNER, true);
    const blocked = await reviewReq(r, row.id, { decision: "matched", evidence_ref: "TIKET-77" });
    expect(blocked.status).toBe(409);
    expect((await body<ApiError>(blocked)).error.code).toBe("HAS_DISCREPANCY");
    // Pemeriksaan basis data berdiri sendiri: pembaruan langsung ke matched juga gagal.
    await expect(pool.query("update ad_reconciliations set status = 'matched', reviewer_id = (select id from users where login = $2), reviewed_at = now(), evidence_ref = 'TIKET-77' where id = $1", [row.id, OWNER])).rejects.toMatchObject({ code: "23514" });
    const rec = await reviewReq(r, row.id, { decision: "mismatch", evidence_ref: "TIKET-77", note: "Selisih belum dijelaskan" });
    expect(rec.status).toBe(200);
    const ads = await body<AdsInsightsResponse>(await r.ads(get("/ads/insights")));
    // Rekonsiliasi terbaru (rentang sama, dibuat paling akhir) adalah selisih: label ditahan.
    expect(ads.reconciliation).toMatchObject({ status: "mismatch", matched_fresh: false });
    expect(ads.full_report?.reasons).toContain("RECON_MISMATCH");
  });

  it("DB menolak pembuat sama dengan reviewer saat cocok, bukti terlalu pendek, dan rentang bukan 7 hari", async () => {
    const acc = (await pool.query<{ id: string }>("select id::text from ad_accounts where account_ext = $1", [ACC])).rows[0]!.id;
    const u = (await pool.query<{ id: string }>("select id::text from users where login = $1", [OWNER])).rows[0]!.id;
    const ins = (status: string, extra: string, from = FROM, to = TO) =>
      pool.query(
        `insert into ad_reconciliations (account_id, starts_on, ends_on, currency, expected_spend, actual_spend, status, created_by, reviewer_id, reviewed_at, evidence_ref ${extra ? "," + extra.split("=")[0] : ""})
         values ($1, $2, $3, 'IDR', 0, 0, $4, $5, ${status === "pending_review" ? "null, null, null" : "$5, now(), 'TIKET-1'"} ${extra ? "," + extra.split("=")[1] : ""})`,
        [acc, from, to, status, u],
      );
    await expect(ins("matched", "")).rejects.toMatchObject({ code: "23514" }); // empat mata
    await expect(ins("pending_review", "", FROM, "2026-12-13")).rejects.toMatchObject({ code: "23514" }); // bukan 7 hari
    await expect(pool.query("insert into ad_reconciliations (account_id, starts_on, ends_on, currency, expected_spend, actual_spend, status, reviewer_id, reviewed_at, evidence_ref) values ($1, $2, $3, 'IDR', 0, 0, 'mismatch', $4, now(), 'ab')", [acc, FROM, TO, u])).rejects.toMatchObject({ code: "23514" });
  });

  it("ekspor CSV per iklan per hari: baris yang berbeda tampil, berkas sama tidak ganda", async () => {
    const r = await routes();
    await loginAs(FINANCE);
    const one = (await pool.query<{ ad_ext: string; spend: string; impressions: string; link_clicks: string }>(
      `select ads.ad_ext, i.spend::text, i.impressions::text, i.link_clicks::text from ad_insights i join ads on ads.id = i.ad_id join ad_accounts a on a.id = i.account_id
        where a.account_ext = $1 and i.report_date = $2 and i.spend > 0 order by ads.ad_ext limit 1`,
      [ACC, FROM],
    )).rows[0]!;
    // Berkas hanya memuat satu baris, jadi totalnya dari baris itu; total aplikasi lebih besar => selisih total + baris yang hilang di ekspor.
    const csv = `Ad ID,Day,Amount spent,Impressions,Link clicks\n${one.ad_ext},${FROM},${Number(one.spend) + 100},${one.impressions},${one.link_clicks}\n`;
    const mk = () => r.list.POST(send("POST", "/ads/reconciliations", { account_ext: ACC, from: FROM, to: TO, expected_spend: String(Number(one.spend) + 100), expected_impressions: Number(one.impressions), expected_link_clicks: Number(one.link_clicks), csv, file_name: "ekspor.csv" }));
    const a = await mk();
    expect(a.status).toBe(201);
    const row = (await body<{ reconciliation: ReconRowDto }>(a)).reconciliation;
    expect(row).toMatchObject({ input_kind: "csv", row_count: 1 });
    const adLine = row.discrepancies.find((l) => l.kind === "ad_day" && l.key === `${one.ad_ext}|${FROM}` && l.field === "spend");
    expect(adLine).toMatchObject({ expected: String(Number(one.spend) + 100), actual: String(Number(one.spend)), diff: "-100" });
    const b = await mk();
    expect(b.status).toBe(200);
    expect((await body<{ replay: boolean }>(b)).replay).toBe(true);
    expect((await pool.query("select count(*)::int n from ad_reconciliations where file_sha256 is not null")).rows[0]!.n).toBe(1);
    // Mata uang berbeda di berkas ditolak parser.
    const usd = await r.list.POST(send("POST", "/ads/reconciliations", { account_ext: ACC, from: FROM, to: TO, expected_spend: "1", expected_impressions: 1, expected_link_clicks: 1, csv: `Ad ID,Day,Amount spent,Currency\n${one.ad_ext},${FROM},1,USD\n` }));
    expect(usd.status).toBe(422);
    expect((await body<ApiError>(usd)).error.code).toBe("INVALID_CSV");
  });

  it("audit tercatat dan isolasi toko: pemilik yang berpindah ke toko B tidak melihat, membuat atau meninjau rekonsiliasi toko demo", async () => {
    const r = await routes();
    const a = await pool.query<{ action: string }>("select action from audit_log where entity = 'ad_reconciliation' order by id");
    expect(a.rows.map((x) => x.action)).toEqual(expect.arrayContaining(["ad_reconciliation.create", "ad_reconciliation.matched", "ad_reconciliation.mismatch"]));
    expect(JSON.stringify((await pool.query("select after_redacted from audit_log where entity = 'ad_reconciliation'")).rows)).not.toMatch(/EAA|token|secret/i);

    await loginAs(OWNER, true);
    const pending = await body<ReconListResponse>(await r.list.GET(get("/ads/reconciliations")));
    expect(pending.reconciliations.length).toBeGreaterThan(0);
    const demoId = pending.reconciliations[0]!.id;
    const statusBefore = (await pool.query<{ status: string }>("select status from ad_reconciliations where id = $1", [demoId])).rows[0]!.status;
    const storeRoute = (await import("../../src/app/api/v1/session/store/route")).POST;
    expect((await storeRoute(send("POST", "/session/store", { store_id: "store-b" }))).status).toBe(200);
    await pool.query("update auth_sessions set mfa_verified_at = now() where id = $1", [sess.current!.sid]);
    const other = await body<ReconListResponse>(await r.list.GET(get("/ads/reconciliations")));
    expect(other.reconciliations).toEqual([]);
    expect(other.accounts).toEqual([]);
    expect(other.summary.status).toBe("none");
    expect((await createReq(r)).status).toBe(404); // akun toko demo tidak dikenal di toko B
    const rev = await reviewReq(r, demoId, { decision: "mismatch", evidence_ref: "TIKET-9" });
    expect(rev.status).toBe(404);
    const unchanged = (await pool.query<{ status: string }>("select status from ad_reconciliations where id = $1", [demoId])).rows[0]!.status;
    expect(unchanged).toBe(statusBefore);
  });
});
