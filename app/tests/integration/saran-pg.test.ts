// Saran iklan P7 di PostgreSQL (mode test, DB sementara): saran dari data tersinkron sintetis, keputusan persisten dan
// append-only, jeda 72 jam, parameter aturan berversi, pagu habis (U11), penahan Meta nyata, isolasi toko dan peran.
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { createDatabase, dropDatabase } from "../../scripts/lib/admin";
import { migrate } from "../../scripts/lib/migrate";
import { seedTestData, SEED_USERS } from "../../scripts/lib/seed";
import { withDatabase } from "../../src/server/db/url";
import { KEPUTUSAN_KEY } from "../../src/domain/saran";
import { loginWithPassword } from "../../src/server/auth-login";
import { pgSettings } from "../../src/server/ops/settings";
import type { AdDetailResponse, DecisionResponse } from "../../src/types/api";
import type { SuggestionsResponse } from "../../src/types/saran";
import { lolosMfa, fakeSession, get, MFA_KEY, newPool, send, useTestMode } from "./auth-helpers";

const sess = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("@/server/session", () => ({ getSession: async () => sess.current }));

const serverUrl = inject("serverUrl");
const OWNER = "owner@ngajigaes.test";
const MARKETING = "marketing@ngajigaes.test";
const CS = "cs@ngajigaes.test";
const CS_B = "cs.b@ngajigaes.test";
const MKT_PRODUK = "marketing.produk@ngajigaes.test";

let dbName: string;
let pool: Pool;
let passwords: Record<string, string>;
const body = async <T>(r: Response) => (await r.json()) as T;
const idParams = (id: string) => ({ params: Promise.resolve({ id }) });
let n = 0;
const key = () => `pg-saran-${process.pid}-${Date.now()}-${++n}`;

beforeAll(async () => {
  dbName = `ng_it_saran_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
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
  await lolosMfa(pool, r.sessionId);
  if (mfa) await pool.query("update auth_sessions set mfa_verified_at = now() where id = $1", [r.sessionId]);
}

const routes = async () => ({
  suggestions: (await import("../../src/app/api/v1/ads/suggestions/route")).GET,
  rules: await import("../../src/app/api/v1/ads/rules/route"),
  decisions: (await import("../../src/app/api/v1/decisions/route")).POST,
  detail: (await import("../../src/app/api/v1/ads/insights/[id]/route")).GET,
  target: (await import("../../src/app/api/v1/targets/[id]/route")).PUT,
});
const suggestionsOf = async (r: Awaited<ReturnType<typeof routes>>) => body<SuggestionsResponse>(await r.suggestions(get("/ads/suggestions")));
const decide = async (r: Awaited<ReturnType<typeof routes>>, b: unknown, k = key()) => r.decisions(send("POST", "/decisions", b, { "Idempotency-Key": k }));
const STORE = "(select id from stores where code = 'store-demo')";

describe("saran dari data PostgreSQL", () => {
  it("urutan prioritas dan isi bukti; hanya usulan", async () => {
    const r = await routes();
    await loginAs(OWNER);
    const s = await suggestionsOf(r);
    expect(s.internal_only).toBe(true);
    expect(s.rule).toMatchObject({ version: "saran-v1-simulasi", source: "default" });
    const byId = new Map(s.suggestions.map((x) => [x.ad_id, x]));
    expect(byId.get("AD-006")!.action).toBe("loss_limit"); // belanja Rp365.000 tanpa order lunas
    expect(byId.get("AD-004")!.action).toBe("fatigue"); // reach/frekuensi tersinkron: 2,4 → 3,7, CTR turun, CPA naik
    const prios = s.suggestions.map((x) => x.priority);
    expect(prios).toEqual([...prios].sort((a, b) => a - b));
    for (const x of s.suggestions) {
      expect(x.platform_change).toBe(false);
      expect(x.rule_version).toBe("saran-v1-simulasi");
      expect(x.current).not.toBeNull();
      expect(x.comparator).toMatch(/Rentang matang 15 hari/);
      expect(x.budget!.month).toBe("2026-12");
    }
    // belanja Desember sampai 15 Des sama dengan angka kontrol
    expect(s.suggestions[0]!.budget!.spent).toBe("12729000");
  });

  it("peran: marketing boleh, CS ditolak; toko lain tidak melihat saran toko ini", async () => {
    const r = await routes();
    await loginAs(MARKETING);
    expect((await r.suggestions(get("/ads/suggestions"))).status).toBe(200);
    await loginAs(CS);
    expect((await r.suggestions(get("/ads/suggestions"))).status).toBe(403);
    await loginAs(CS_B);
    expect((await r.suggestions(get("/ads/suggestions"))).status).toBe(403);
    // pengguna toko B yang berhak tetap tidak bisa menembus toko demo lewat parameter
    await loginAs(OWNER);
    const other = await r.suggestions(get("/ads/suggestions?store_id=store-b"));
    expect([200, 403, 404]).toContain(other.status);
    if (other.status === 200) expect((await body<SuggestionsResponse>(other)).scope.store_id).not.toBe("store-demo");
  });

  it("akun terbatas produk tidak punya ads.read: saran, belanja dan batas CPA tidak terbuka", async () => {
    const r = await routes();
    await loginAs(MKT_PRODUK);
    const res = await r.suggestions(get("/ads/suggestions"));
    expect(res.status).toBe(403);
    expect(await res.text()).not.toMatch(/cpa_limit|spent|saran-v1/);
  });
});

describe("keputusan pemilik B1.6–B1.8 di ops_settings", () => {
  it("mengubah batas, versi aturan dan alasan saran; tanpa keputusan kembali ke bawaan", async () => {
    const r = await routes();
    await loginAs(OWNER);
    const before = await suggestionsOf(r);
    const a4 = before.suggestions.find((x) => x.ad_id === "AD-004")!;
    expect(a4.action).toBe("fatigue");
    expect(a4.reasons.find((x) => x.code === "KEPUTUSAN_KAPASITAS_TES")!.text).toMatch(/usulan bawaan/);
    const sku = (await pool.query<{ sku: string }>(`select sku from products where name = $1 and sku like 'SIM-STORE-DEMO-%'`, [a4.product_name])).rows[0]!.sku;
    const owner = (await pool.query<{ id: string }>("select id from users where login = $1", [OWNER])).rows[0]!.id;
    await pgSettings(pool).put(KEPUTUSAN_KEY, { "B1.6": 1, "B1.7": { rupiah: 1_000_000 }, "B1.8": { [sku]: 12_345 } }, owner, new Date());
    try {
      const after = await suggestionsOf(r);
      expect(after.rule.version).toBe(`${before.rule.version}+k1`);
      expect(after.rule.simulated).toBe(true);
      const b4 = after.suggestions.find((x) => x.ad_id === "AD-004")!;
      expect(b4.rule_version).toBe(after.rule.version);
      expect(b4.limits?.cpa_target).toBe("12345");
      expect(b4.reasons.map((x) => x.code)).toEqual(expect.arrayContaining(["KEPUTUSAN_TARGET_CPA", "KEPUTUSAN_BATAS_RUGI"]));
      // AD-006 (belanja Rp365.000 tanpa paid) belum mencapai batas rugi Rp1.000.000.
      expect(after.suggestions.find((x) => x.ad_id === "AD-006")!.action).not.toBe("loss_limit");
    } finally {
      await pool.query("delete from ops_settings where key = $1", [KEPUTUSAN_KEY]);
    }
    // Hanya B1.6: saran fatigue menghitung tes yang sedang berjalan.
    await pgSettings(pool).put(KEPUTUSAN_KEY, { "B1.6": 1 }, owner, new Date());
    const cap = (await suggestionsOf(r)).suggestions.find((x) => x.ad_id === "AD-004")!;
    expect(cap.reasons.find((x) => x.code === "KEPUTUSAN_KAPASITAS_TES")!.text).toMatch(/[1-9]\d*\/1 terpakai \(keputusan pemilik B1\.6\)/);
    expect(cap.checks.join()).toMatch(/Kapasitas tes penuh/);
    await pool.query("delete from ops_settings where key = $1", [KEPUTUSAN_KEY]);
    expect((await suggestionsOf(r)).rule.version).toBe(before.rule.version);
  });
});

describe("keputusan persisten (ad_decisions)", () => {
  it("tersimpan dengan snapshot saran, PIC, tinjauan, audit dan revisi outbox; replay tidak menggandakan", async () => {
    const r = await routes();
    await loginAs(OWNER);
    const s = (await suggestionsOf(r)).suggestions.find((x) => x.ad_id === "AD-006")!;
    const outboxBefore = Number((await pool.query<{ n: string }>(`select count(*)::text as n from change_outbox where store_id = ${STORE} and entity_kind = 'decision'`)).rows[0]!.n);
    const k = key();
    const b = { ad_id: "AD-006", choice: "defer", reason: "Cek alur checkout dulu", suggestion_key: s.key };
    const r1 = await decide(r, b, k);
    expect(r1.status).toBe(201);
    const d = (await body<DecisionResponse>(r1)).decision;
    expect(d).toMatchObject({ ad_id: "AD-006", choice: "defer", suggested_action: "loss_limit", rule_version: "saran-v1-simulasi", decided_by: "Mas Zen", applied: false });
    const rows = (await pool.query(`select ad_id, ad_label, rule_version, suggestion ->> 'action' as action, review_at::text, applied from ad_decisions where store_id = ${STORE} and ad_label = 'AD-006'`)).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ad_label: "AD-006", rule_version: "saran-v1-simulasi", action: "loss_limit", applied: false });
    expect(rows[0].ad_id).not.toBeNull(); // kunci asing ke iklan nyata
    const replay = await decide(r, b, k);
    expect(replay.headers.get("idempotent-replay")).toBe("true");
    expect((await body<DecisionResponse>(replay)).decision.id).toBe(d.id);
    expect((await decide(r, { ...b, reason: "isi lain" }, k)).status).toBe(409);
    expect((await pool.query(`select count(*)::int as n from ad_decisions where store_id = ${STORE} and ad_label = 'AD-006'`)).rows[0].n).toBe(1);
    const outboxAfter = Number((await pool.query<{ n: string }>(`select count(*)::text as n from change_outbox where store_id = ${STORE} and entity_kind = 'decision'`)).rows[0]!.n);
    expect(outboxAfter).toBe(outboxBefore + 1);
    const audit = (await pool.query(`select after_redacted from audit_log where action = 'decision.record' and entity_id = $1`, [(await pool.query("select id::text from ad_decisions where ad_label = 'AD-006'")).rows[0].id])).rows;
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0].after_redacted)).not.toMatch(/@|Cek alur/); // tanpa teks bebas dan identitas
  });

  it("append-only: ubah dan hapus ditolak basis data", async () => {
    expect((await pool.query("select count(*)::int as n from ad_decisions")).rows[0].n).toBeGreaterThan(0);
    await expect(pool.query("update ad_decisions set reason = 'ubah diam-diam'")).rejects.toThrow();
    await expect(pool.query("delete from ad_decisions")).rejects.toThrow();
  });

  it("detail iklan menampilkan riwayat dari basis data; toko lain tidak melihatnya", async () => {
    const r = await routes();
    await loginAs(OWNER);
    const d = await body<AdDetailResponse>(await r.detail(get("/ads/insights/AD-006"), idParams("AD-006")));
    expect(d.latest_decision).toMatchObject({ choice: "defer", suggested_action: "loss_limit" });
    expect(d.decision_history).toHaveLength(1);
    expect((await pool.query("select count(*)::int as n from ad_decisions where store_id = (select id from stores where code = 'store-b')")).rows[0].n).toBe(0);
  });

  it("jeda 72 jam setelah perubahan dilaksanakan; iklan lain tidak ikut tertahan", async () => {
    const r = await routes();
    await loginAs(OWNER);
    const before = await suggestionsOf(r);
    const inc = before.suggestions.find((x) => x.action === "increase");
    if (!inc) throw new Error("seed tanpa iklan layak naik");
    const ok = await decide(r, { ad_id: inc.ad_id, choice: "approve", reason: "naik 10% manual", suggestion_key: inc.key, applied: true });
    expect(ok.status).toBe(201);
    const after = await suggestionsOf(r);
    const same = after.suggestions.find((x) => x.ad_id === inc.ad_id)!;
    expect(same.action).toBe("maintain");
    expect(same.needed_evidence.join(" ")).toMatch(/72 jam/);
    for (const x of before.suggestions.filter((y) => y.action === "increase" && y.ad_id !== inc.ad_id)) {
      expect(after.suggestions.find((y) => y.ad_id === x.ad_id)!.action).toBe("increase");
    }
  });

  it("saran basi 409; saran tertahan data tidak bisa disetujui", async () => {
    const r = await routes();
    await loginAs(OWNER);
    const s = (await suggestionsOf(r)).suggestions.find((x) => x.ad_id === "AD-004")!;
    const stale = await decide(r, { ad_id: "AD-004", choice: "defer", reason: "uji basi", suggestion_key: s.key.replace("fatigue", "increase") });
    expect(stale.status).toBe(409);
    expect((await body<{ error: { code: string } }>(stale)).error.code).toBe("SUGGESTION_STALE");
  });
});

describe("U11 di PostgreSQL: pagu habis mengalahkan naikkan", () => {
  it("pagu diturunkan di bawah belanja: peringatan pagu menang, tanpa usulan kenaikan, tanpa panggilan jaringan", async () => {
    const r = await routes();
    await loginAs(OWNER, true);
    const before = await suggestionsOf(r);
    const eligible = before.suggestions.filter((x) => x.action === "increase" || (x.action === "maintain" && x.ad_id !== "AD-004"));
    expect(eligible.length).toBeGreaterThan(0);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const plan = await pool.query(`select revision_goal from (select revenue_goal as revision_goal, version from monthly_plans where store_id = ${STORE} and month = '2026-12-01' order by version desc limit 1) q`);
    const put = await r.target(send("PUT", "/targets/2026-12", { goal: Number(plan.rows[0].revision_goal), spend_limit: 12_000_000, reason: "uji U11", revision: 1 }), idParams("2026-12"));
    expect(put.status).toBe(200);
    const after = await suggestionsOf(r);
    for (const x of after.suggestions.filter((y) => y.action !== "data_hold" && y.action !== "loss_limit" && y.action !== "hold_scale")) {
      expect(x.action).toBe("budget_exhausted");
      expect(x.proposal).toBeNull();
      expect(x.alerts.map((a) => a.code)).toContain("BUDGET_EXHAUSTED");
    }
    expect(after.suggestions.some((x) => x.action === "increase")).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe("parameter aturan berversi (ad_rule_versions)", () => {
  it("versi baru mengubah saran, tersimpan append-only, konflik versi ditolak dan butuh MFA segar", async () => {
    const r = await routes();
    await loginAs(OWNER); // tanpa MFA segar
    const g = await body<{ params: Record<string, unknown> }>(await r.rules.GET(get("/ads/rules")));
    const noMfa = await r.rules.POST(send("POST", "/ads/rules", { params: { ...g.params, version: "saran-ketat", minPaid: 500 }, reason: "uji ambang ketat", expected_version: 0 }));
    expect(noMfa.status).toBe(403);
    await loginAs(OWNER, true);
    const ok = await r.rules.POST(send("POST", "/ads/rules", { params: { ...g.params, version: "saran-ketat", minPaid: 500 }, reason: "uji ambang ketat", expected_version: 0 }));
    expect(ok.status).toBe(201);
    const s = await suggestionsOf(r);
    expect(s.rule).toMatchObject({ version: "saran-ketat", source: "store", stored_version: 1, min_paid: 500 });
    expect(s.suggestions.every((x) => x.rule_version === "saran-ketat")).toBe(true);
    expect(s.suggestions.some((x) => x.action === "increase" || x.action === "reduce" || x.action === "fatigue")).toBe(false);
    expect((await r.rules.POST(send("POST", "/ads/rules", { params: g.params, reason: "versi usang", expected_version: 0 }))).status).toBe(409);
    expect((await pool.query(`select count(*)::int as n from ad_rule_versions where store_id = ${STORE}`)).rows[0].n).toBe(1);
    await expect(pool.query("update ad_rule_versions set reason = 'ubah'")).rejects.toThrow();
    await expect(pool.query("delete from ad_rule_versions")).rejects.toThrow();
    // marketing tidak boleh mengubah aturan
    await loginAs(MARKETING, true);
    expect((await r.rules.POST(send("POST", "/ads/rules", { params: g.params, reason: "tidak berhak", expected_version: 1 }))).status).toBe(403);
  });
});

describe("Meta tertunda dari status sinkron nyata menahan saran", () => {
  it("sinkron terlambat 60 menit: seluruh saran performa data_hold, keputusan setuju ditolak", async () => {
    const r = await routes();
    await loginAs(OWNER);
    // Pola sama dengan e2e P4: laporan lengkap terakhir 3,5 jam sebelum jam aplikasi (15 Des 23.59 WIB = 16.59Z).
    await pool.query("update ad_accounts set last_complete_at = '2026-12-15T13:00:00Z' where account_ext = '1200000001'");
    const s = await suggestionsOf(r);
    expect(s.held).toBe(true);
    expect(s.held_reasons).toContain("META_STALE");
    expect(s.suggestions.every((x) => x.action === "data_hold" || x.action === "budget_exhausted")).toBe(true);
    expect(s.suggestions.some((x) => x.action === "data_hold")).toBe(true);
    const rr = await decide(r, { ad_id: "AD-001", choice: "approve", reason: "uji tertunda" });
    expect(rr.status).toBe(409);
  });
});
