/// <reference types="vite/client" />
// R-10: otorisasi negatif untuk SETIAP rute /api/v1 (mode test, PostgreSQL). Tabel ATURAN harus mencakup semua berkas
// rute: rute atau metode baru membuat tes ini gagal sampai izinnya ditulis di sini.
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { createDatabase, dropDatabase } from "../../scripts/lib/admin";
import { migrate } from "../../scripts/lib/migrate";
import { seedTestData, SEED_USERS } from "../../scripts/lib/seed";
import { effectivePermissions, type Permission, type Role } from "../../src/domain/permissions";
import { loginWithPassword } from "../../src/server/auth-login";
import { withDatabase } from "../../src/server/db/url";
import { fakeSession, get, MFA_KEY, newPool, send, useTestMode, type FakeSession } from "./auth-helpers";

const sess = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("@/server/session", () => ({ getSession: async () => sess.current }));

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const MODULES = import.meta.glob<Record<string, Handler>>("../../src/app/api/v1/**/route.ts");

/** Izin yang wajib; "sesi" = cukup masuk; "publik" = tanpa sesi; "tidak-ada" = 404 di luar mode demo. */
type Perlu = Permission | "sesi" | "publik" | "tidak-ada";
interface Aturan {
  perlu: Perlu;
  /** Nilai segmen dinamis yang menentukan izin (rute [action]). */
  params?: Record<string, string>;
}
const A = (perlu: Perlu, params?: Record<string, string>): Aturan => ({ perlu, params });
const aksi = (map: Record<string, Permission>): Aturan[] => Object.entries(map).map(([action, perlu]) => A(perlu, { action }));

const ATURAN: Record<string, Aturan[]> = {
  "GET ads/imports": [A("ads.read")],
  "POST ads/imports": [A("decisions.write")],
  "POST ads/imports/[id]/approve": [A("settings.write")],
  "GET ads/insights": [A("ads.read")],
  "GET ads/insights/[id]": [A("ads.read")],
  "GET ads/outside": [A("ads.read")],
  "POST ads/outside/pixel-audit": [A("settings.write")],
  "GET ads/reconciliations": [A("ads.read")],
  "POST ads/reconciliations": [A("ads.reconcile")],
  "POST ads/reconciliations/[id]/review": [A("ads.reconcile.review")],
  "GET ads/rules": [A("ads.read")],
  "POST ads/rules": [A("settings.write")],
  "GET ads/suggestions": [A("ads.read")],
  "GET alerts": [A("settings.read")],
  "PUT alerts/config": [A("settings.write")],
  "POST alerts/evaluate": [A("settings.write")],
  "GET auth/mfa": [A("sesi")],
  "POST auth/devices": [A("sesi")], // hanya milik sendiri: perangkat-tepercaya.test.ts
  "POST auth/mfa/confirm": [A("sesi")],
  "POST auth/mfa/enroll": [A("sesi")],
  "POST auth/mfa/verify": [A("sesi")],
  "POST auth/password": [A("sesi")], // alur lengkap: sandi-sementara.test.ts
  "POST auth/sessions": [A("sesi")], // cabut sesi orang lain: diuji terpisah
  "GET broadcasts": [A("broadcasts.read")],
  "POST broadcasts": [A("broadcasts.write")],
  "GET broadcasts/[id]": [A("broadcasts.read")],
  "PATCH broadcasts/[id]": [A("broadcasts.write")],
  "POST broadcasts/[id]/[action]": aksi({ preview: "broadcasts.write", approve: "broadcasts.approve", schedule: "broadcasts.approve", pause: "broadcasts.control", resume: "broadcasts.approve", cancel: "broadcasts.control" }),
  "GET broadcasts/[id]/messages": [A("broadcasts.read")],
  "GET broadcasts/options": [A("broadcasts.read")],
  "GET contacts": [A("contacts.read")],
  "GET contacts/[id]": [A("contacts.read")],
  "POST contacts/[id]/opt-out": [A("crm.write")],
  "POST contacts/[id]/tags": [A("crm.write")],
  "DELETE contacts/[id]/tags": [A("crm.write")],
  "GET crm/options": [A("pipelines.read")],
  "POST deals/[id]/stage": [A("crm.write")],
  "POST decisions": [A("decisions.write")],
  "POST demo/crm": [A("demo.control")],
  "POST demo/meta-stale": [A("demo.control")],
  "POST demo/produk-reset": [A("tidak-ada")],
  "POST demo/rekonsiliasi-reset": [A("tidak-ada")],
  "POST demo/woowa": [A("demo.control")],
  "GET events": [A("overview.read")],
  "GET experiments": [A("experiments.read")],
  "POST experiments": [A("experiments.write")],
  "GET experiments/[id]": [A("experiments.read")],
  "PATCH experiments/[id]": [A("experiments.write")],
  "POST experiments/[id]/[action]": [A("experiments.write", { action: "start" })],
  "POST experiments/export": [A("export.create")],
  "POST exports": [A("export.create")],
  "GET finance": [A("finance.read")],
  "GET finance/costs": [A("finance.read")],
  "POST finance/costs": [A("finance.write")],
  "GET finance/expenses": [A("finance.read")],
  "POST finance/expenses": [A("finance.write")],
  "POST finance/expenses/[id]/void": [A("finance.write")],
  "GET finance/funds": [A("finance.read")],
  "POST finance/payouts/[id]/reconcile": [A("finance.write")],
  "GET health": [A("publik")], // status dan nomor migrasi saja: diuji di migrasi-tertunda.test.ts
  "GET integrations": [A("overview.read")],
  "GET integrations/connections": [A("settings.read")],
  "PUT integrations/meta-accounts": [A("settings.write")],
  "PUT integrations/scalev": [A("settings.write")],
  "POST integrations/scalev/sync": [A("settings.write")],
  "GET me": [A("sesi")],
  "GET orders": [A("orders.read")],
  "GET orders/[id]": [A("orders.read")],
  "GET overview": [A("overview.read")],
  "GET pipelines": [A("pipelines.read")],
  "POST pipelines": [A("pipelines.edit")],
  "GET pipelines/[id]": [A("pipelines.read")],
  "PATCH pipelines/[id]": [A("pipelines.edit")],
  "POST pipelines/[id]/[action]": aksi({ validate: "pipelines.read", simulate: "pipelines.read", "new-draft": "pipelines.edit", activate: "pipelines.activate", pause: "pipelines.activate", resume: "pipelines.activate", cancel: "pipelines.activate", rollback: "pipelines.activate" }),
  "PUT pipelines/[id]/draft": [A("pipelines.edit")],
  "GET pipelines/[id]/monitor": [A("pipelines.read")],
  "GET privacy/requests": [A("settings.read")],
  "POST privacy/requests": [A("privacy.manage")],
  "GET privacy/retention": [A("settings.read")],
  "PUT privacy/retention": [A("privacy.manage")],
  "POST privacy/retention/run": [A("privacy.manage")],
  "POST contacts/tags/import": [A("crm.write")],
  "GET product-maps": [A("maps.summary")],
  "POST product-maps": [A("maps.edit")],
  "PUT product-maps/[id]/draft": [A("maps.edit")],
  "POST product-maps/[id]/activate": [A("maps.activate")],
  "POST product-maps/[id]/archive": [A("maps.activate")],
  "POST product-maps/simulate": [A("maps.read")],
  "GET products": [A("products.read")],
  "GET products/[id]": [A("products.read")],
  "PATCH products/[id]": [A("products.write")],
  "POST products/export": [A("export.create")],
  "GET products/unmapped": [A("products.read")],
  "POST products/sync": [A("settings.write")],
  "POST session": [A("publik")],
  "DELETE session": [A("publik")],
  "POST session/store": [A("sesi")],
  "GET targets": [A("targets.read")],
  "POST targets": [A("targets.write")],
  "PUT targets/[id]": [A("targets.write")],
  "GET tasks": [A("contacts.read")],
  "POST tasks": [A("crm.write")],
  "PATCH tasks/[id]": [A("crm.write")],
  "POST tasks/bulk": [A("crm.write")],
  "POST woowa/emergency-stop": [A("broadcasts.control")],
  "POST woowa/messages/[id]/check": [A("broadcasts.control")],
  "POST woowa/recover": [A("broadcasts.approve")],
  "GET woowa/status": [A("broadcasts.read")],
  "GET woowa/unresolved": [A("broadcasts.read")],
  "POST woowa/messages/[id]/resolve": [A("broadcasts.approve")],
  "GET woowa/policy": [A("settings.read")],
  "PUT woowa/policy": [A("settings.write")],
  "GET woowa/live": [A("overview.read")],
  "PUT woowa/live": [A("settings.write")],
  "POST woowa/live/test": [A("settings.write")],
};

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const routeName = (file: string) => file.replace("../../src/app/api/v1/", "").replace("/route.ts", "");

/** Akun uji: lima peran di store-demo, dua akun bercakupan terbatas, dan pemilik khusus toko B. */
const AKUN: { login: string; role: Role; restricted: boolean }[] = [
  ...(["owner", "marketing", "cs", "finance", "viewer"] as const).map((role) => ({ login: `${role}@ngajigaes.test`, role, restricted: false })),
  { login: "marketing.produk@ngajigaes.test", role: "marketing", restricted: true },
  { login: "pic@ngajigaes.test", role: "cs", restricted: true },
];
const OWNER_B = "owner.b@ngajigaes.test";

const serverUrl = inject("serverUrl");
let dbName: string;
let pool: Pool;
let passwords: Record<string, string>;
const sessions = new Map<string, FakeSession>();
/** ID nyata milik store-demo. */
const ids = {} as Record<"contact" | "task" | "deal" | "pipeline" | "broadcast" | "message" | "expense" | "payout" | "recon" | "source" | "cs" | "order" | "theme", string>;

const one = async (sql: string, v: unknown[] = []) => (await pool.query<{ id: string }>(sql, v)).rows[0]!.id;

async function as(login: string | null): Promise<void> {
  if (login === null) {
    sess.current = fakeSession();
    return;
  }
  let s = sessions.get(login);
  if (!s) {
    const r = await loginWithPassword(pool, { login, password: passwords[login]!, ip: null, userAgent: "vitest", mfaKey: MFA_KEY });
    if (r.status !== "ok") throw new Error(`login ${login} gagal: ${r.status}`);
    s = fakeSession();
    s.sid = r.sessionId;
    // MFA segar: penolakan yang diuji harus datang dari izin atau cakupan, bukan dari langkah MFA.
    await pool.query("update auth_sessions set mfa_verified_at = now() + interval '1 hour' where id = $1", [r.sessionId]);
    sessions.set(login, s);
  }
  sess.current = s;
}

async function call(key: string, o: { params?: Record<string, string>; query?: string; body?: unknown } = {}): Promise<Response> {
  const [method, name] = key.split(" ") as [string, string];
  const mod = await MODULES[`../../src/app/api/v1/${name}/route.ts`]!();
  const path = "/" + name.replace(/\[(\w+)\]/g, (_, p: string) => encodeURIComponent(o.params?.[p] ?? "x")) + (o.query ?? "");
  const req = method === "GET" ? get(path) : send(method, path, o.body ?? {}, { "idempotency-key": "uji-otorisasi-0001" });
  return mod[method]!(req, { params: Promise.resolve(o.params ?? {}) });
}

/** Penolakan hanya boleh berisi { error: { code, message } }, tanpa data apa pun. */
async function ditolak(res: Response, label: string, status: number[], code?: RegExp): Promise<void> {
  const text = await res.text();
  expect(status, `${label} → ${res.status} ${text.slice(0, 200)}`).toContain(res.status);
  const body = JSON.parse(text) as { error: { code: string; message: string } };
  expect(Object.keys(body), label).toEqual(["error"]);
  expect(Object.keys(body.error).sort(), label).toEqual(["code", "message"]);
  if (code) expect(body.error.code, label).toMatch(code);
  expect(text, label).not.toMatch(/ngajigaes\.test|@|\+62|\bNG\d{4}|Pelanggan|Nadia/);
}

beforeAll(async () => {
  dbName = `ng_it_rute_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  await createDatabase(serverUrl, dbName);
  const url = withDatabase(serverUrl, dbName);
  await migrate(url);
  passwords = Object.fromEntries(SEED_USERS.map((u) => [u.login, "Sandi-" + u.key + "-12345"]));
  await seedTestData(url, passwords);
  useTestMode(url);
  // Sapuan semua rute x semua peran melebihi batas laju nyata; batas nyata diuji di rate-limit.test.ts.
  process.env.NG_RATE_FACTOR = "100";
  pool = newPool(url);

  const demo = await one("select id from stores where code = 'store-demo'");
  const storeB = await one("select id from stores where code = 'store-b'");
  // PIC (hanya kontak yang ditugaskan) dan pemilik yang HANYA punya toko B.
  for (const [login, role, store, scope] of [["pic@ngajigaes.test", "cs", demo, "assigned"], [OWNER_B, "owner", storeB, "store"]] as const) {
    const id = await one("insert into users (login, display_name, initials, roles, password_hash) select $1, $1, 'XX', $2, password_hash from users where login = 'cs@ngajigaes.test' returning id", [login, [role]]);
    await pool.query("insert into access_grants (user_id, store_id, scope, roles) values ($1, $2, $3, $4)", [id, store, scope, [role]]);
    passwords[login] = passwords["cs@ngajigaes.test"]!;
  }

  ids.cs = await one("select id from users where login = 'cs@ngajigaes.test'");
  ids.contact = await one("select id from contacts where store_id = $1 order by external_id limit 1", [demo]);
  ids.order = "NG15794";
  ids.task = await one("insert into tasks (store_id, contact_id, kind, title) values ($1, $2, 'follow_up', 'Tugas uji') returning id", [demo, ids.contact]);
  ids.deal = await one("insert into deals (store_id, contact_id) values ($1, $2) returning id", [demo, ids.contact]);
  ids.message = await one(
    `insert into messages (store_id, source, source_ref, contact_id, dest_key, purpose, template_key, template_version, dedup_key, status, not_before, mode)
     values ($1, 'postpurchase', 'uji', $2, 'uji-dest', 'info', 'uji', 1, 'uji-dedup', 'queued', now(), 'simulation') returning id`,
    [demo, ids.contact],
  );
  ids.expense = await one("select id from expenses where store_id = $1 and voided_at is null limit 1", [demo]);
  ids.payout = await one("select id from payouts where store_id = $1 and status = 'received' limit 1", [demo]);
  const account = await one("select account_id as id from ad_store_links where store_id = $1 limit 1", [demo]);
  ids.recon = await one(
    "insert into ad_reconciliations (account_id, starts_on, ends_on, currency, expected_spend, actual_spend) values ($1, '2026-12-01', '2026-12-07', 'IDR', 1, 1) returning id",
    [account],
  );
  ids.source = await one(
    "insert into ad_sources (account_id, source_kind, starts_on, ends_on, reason, evidence_ref) values ($1, 'csv_recovery', '2026-12-01', '2026-12-02', 'uji', 'uji.csv') returning id",
    [account],
  );

  await as("owner@ngajigaes.test");
  const pl = await call("POST pipelines", { body: { name: "Alur uji otorisasi", template: "blank" } });
  ids.pipeline = ((await pl.json()) as { id?: string; pipeline?: { id: string } }).id ?? (await one("select id from pipelines where store_id = $1 limit 1", [demo]));
  const bc = await call("POST broadcasts", { body: { name: "Broadcast uji", template_key: "promo_produk", link_url: "https://contoh.example/penawaran" } });
  expect(bc.status, await bc.clone().text()).toBeLessThan(300);
  ids.broadcast = await one("select id from broadcasts where store_id = $1 limit 1", [demo]);
  const th = await call("POST product-maps", { body: { name: "Tema uji otorisasi" } });
  ids.theme = ((await th.json()) as { id: string }).id;
}, 120_000);

afterAll(async () => {
  sess.current = null;
  delete process.env.NG_RATE_FACTOR;
  await pool.end();
  const { getPool } = await import("../../src/server/db/pool");
  await getPool().end().catch(() => {});
  await dropDatabase(serverUrl, dbName);
});

const semua = Object.entries(ATURAN).flatMap(([key, list]) => list.map((a) => ({ key, ...a, label: `${key}${a.params?.action ? ` (${a.params.action})` : ""}` })));
const terlindung = semua.filter((r) => r.perlu !== "publik" && r.perlu !== "tidak-ada");

describe("R-10: inventaris rute", () => {
  it("setiap berkas rute dan metode tercantum di ATURAN, tanpa sisa", async () => {
    const nyata: string[] = [];
    for (const [file, load] of Object.entries(MODULES)) {
      const mod = await load();
      for (const m of METHODS) if (mod[m]) nyata.push(`${m} ${routeName(file)}`);
    }
    expect(nyata.sort()).toEqual(Object.keys(ATURAN).sort());
  });
});

describe("R-10: rute di luar /api/v1", () => {
  // Rute tanpa sesi harus disebut satu per satu; rute publik baru (mis. webhook lain) menggagalkan tes ini sampai ditinjau.
  it("hanya webhook Scalev (bertanda tangan) dan WooWa (token di path)", () => {
    const semuaRute = Object.keys(import.meta.glob("../../src/app/**/route.ts"));
    expect(semuaRute.filter((f) => !f.startsWith("../../src/app/api/v1/")).sort()).toEqual([
      "../../src/app/api/webhooks/orderscalev/route.ts",
      "../../src/app/api/webhooks/scalev/[connection]/route.ts",
      "../../src/app/api/webhooks/woowa/[token]/route.ts",
    ]);
  });

  // 404 di mode demo diuji di tests/unit/woowa-notifapi.test.ts (mode di-cache per proses, jadi tidak diganti di sini).
  it("webhook WooWa: token salah 404 walau pemanggil punya sesi pemilik", async () => {
    await as("owner@ngajigaes.test");
    process.env.WOOWA_WEBHOOK_TOKEN = "v".repeat(40);
    const { POST } = await import("@/app/api/webhooks/woowa/[token]/route");
    const res = await POST(new Request("http://localhost/api/webhooks/woowa/x", { method: "POST", body: "{}" }), { params: Promise.resolve({ token: "w".repeat(40) }) });
    delete process.env.WOOWA_WEBHOOK_TOKEN;
    expect(res.status).toBe(404);
  });
});

describe("R-10: otorisasi negatif", () => {
  it("tanpa sesi: setiap rute terlindung 401", async () => {
    await as(null);
    for (const r of terlindung) await ditolak(await call(r.key, { params: r.params }), r.label, [401], /^UNAUTHENTICATED$/);
  });

  it("rute reset demo 404 di luar mode demo", async () => {
    await as("owner@ngajigaes.test");
    for (const r of semua.filter((x) => x.perlu === "tidak-ada")) await ditolak(await call(r.key), r.label, [404]);
  });

  it.each(AKUN)("$login: rute di luar izinnya 403", async ({ login, role, restricted }) => {
    await as(login);
    const izin = effectivePermissions(role, restricted);
    const dilarang = terlindung.filter((r) => r.perlu !== "sesi" && !izin.includes(r.perlu as Permission));
    for (const r of dilarang) await ditolak(await call(r.key, { params: r.params }), `${login} ${r.label}`, [403], /^FORBIDDEN$/);
  });

  it("sesi sandi sementara: setiap rute terlindung 403 kecuali MFA dan ganti sandi", async () => {
    await as("owner@ngajigaes.test");
    const tandai = (on: boolean) =>
      pool.query("update users set password_must_change = $1, temp_password_expires_at = case when $1 then now() + interval '1 hour' end where login = 'owner@ngajigaes.test'", [on]);
    await tandai(true);
    try {
      const dibatasi = terlindung.filter((r) => !/ auth\/(mfa|password)/.test(r.key));
      expect(terlindung.length - dibatasi.length).toBe(5);
      for (const r of dibatasi) await ditolak(await call(r.key, { params: r.params }), r.label, [403], /^PASSWORD_CHANGE_REQUIRED$/);
      await ditolak(await call("GET alerts", { query: "?peek" }), "GET alerts?peek", [403], /^PASSWORD_CHANGE_REQUIRED$/);
    } finally {
      await tandai(false);
    }
  });

  it("pemilik yang belum lolos authenticator: setiap rute terlindung 403 kecuali rute MFA (R-48)", async () => {
    await as("owner@ngajigaes.test");
    const sid = sessions.get("owner@ngajigaes.test")!.sid;
    await pool.query("update auth_sessions set mfa_verified_at = null where id = $1", [sid]);
    try {
      const dibatasi = terlindung.filter((r) => !/ auth\/mfa/.test(r.key));
      expect(terlindung.length - dibatasi.length).toBe(4);
      for (const r of dibatasi) await ditolak(await call(r.key, { params: r.params }), r.label, [403], /^MFA_ENROLL_REQUIRED$/);
      await ditolak(await call("GET alerts", { query: "?peek" }), "GET alerts?peek", [403], /^MFA_ENROLL_REQUIRED$/);
    } finally {
      await pool.query("update auth_sessions set mfa_verified_at = now() + interval '1 hour' where id = $1", [sid]);
    }
  });

  it("menyebut toko lain (?store_id) 403 FORBIDDEN_STORE pada setiap rute berizin", async () => {
    await as("owner@ngajigaes.test");
    for (const r of terlindung.filter((x) => x.perlu !== "sesi")) {
      await ditolak(await call(r.key, { params: r.params, query: "?store_id=store-b" }), r.label, [403], /^FORBIDDEN_STORE$/);
    }
  });
});

/** Keadaan baris toko demo yang menjadi sasaran; harus sama sebelum dan sesudah percobaan dari toko B. */
/** Impor tag yang menyebut kontak di luar cakupan: dilaporkan tidak cocok, tidak ada tag yang ditulis. */
async function tidakCocok(): Promise<void> {
  const res = await call("POST contacts/tags/import", { body: { csv: `kontak,tag\n${ids.contact},uji-impor`, apply: true } });
  expect(res.status, await res.clone().text()).toBe(200);
  expect(await res.json()).toMatchObject({ to_add: 0, unmatched_count: 1 });
}

const sidikJari = async () =>
  JSON.stringify(
    (
      await pool.query(
        `select (select row_to_json(t) from tasks t where id = $1) as task, (select row_to_json(d) from deals d where id = $2) as deal,
                (select row_to_json(p) from pipelines p where id = $3) as pipeline, (select row_to_json(b) from broadcasts b where id = $4) as broadcast,
                (select row_to_json(m) from messages m where id = $5) as message, (select voided_at from expenses where id = $6) as expense,
                (select count(*) from payout_reconciliations where payout_id = $7) as payout, (select status from ad_reconciliations where id = $8) as recon,
                (select status from ad_sources where id = $9) as source, (select count(*) from contact_tags where contact_id = $10) as tags,
                (select count(*) from consent_log) as consent, (select count(*) from tasks) as tasks, (select count(*) from message_blocks) as blocks,
                (select count(*) from data_subject_requests) as requests, (select display_name from contacts where id = $10) as name,
                (select row_to_json(h) from product_themes h where id = $11) as theme, (select count(*) from theme_versions where theme_id = $11) as theme_versions`,
        [ids.task, ids.deal, ids.pipeline, ids.broadcast, ids.message, ids.expense, ids.payout, ids.recon, ids.source, ids.contact, ids.theme],
      )
    ).rows[0],
  );

describe("R-10: ID milik toko lain (pemilik toko B, semua izin dan MFA segar)", () => {
  it("setiap rute ber-ID menolak ID toko demo dan tidak mengubah apa pun", async () => {
    await as(OWNER_B);
    const sebelum = await sidikJari();
    const kasus: [string, Record<string, string>, unknown?][] = [
      ["GET contacts/[id]", { id: ids.contact }],
      ["POST contacts/[id]/opt-out", { id: ids.contact }, { reason: "uji otorisasi" }],
      ["POST contacts/[id]/tags", { id: ids.contact }, { name: "uji" }],
      ["DELETE contacts/[id]/tags", { id: ids.contact }, { name: "uji" }],
      ["POST tasks", {}, { contact_id: ids.contact, title: "uji" }],
      ["PATCH tasks/[id]", { id: ids.task }, { status: "done" }],
      ["POST deals/[id]/stage", { id: ids.deal }, { stage: "hilang", reason: "uji otorisasi", loss_reason: "uji" }],
      ["GET pipelines/[id]", { id: ids.pipeline }],
      ["PATCH pipelines/[id]", { id: ids.pipeline }, { name: "diambil alih" }],
      ["PUT pipelines/[id]/draft", { id: ids.pipeline }, { revision: 1, steps: [], edges: [] }],
      ["GET pipelines/[id]/monitor", { id: ids.pipeline }],
      ...["validate", "simulate", "new-draft", "activate", "pause", "resume", "cancel", "rollback"].map(
        (action): [string, Record<string, string>, unknown] => ["POST pipelines/[id]/[action]", { id: ids.pipeline, action }, { reason: "uji otorisasi", target_version: 1, revision: 1 }],
      ),
      ["GET broadcasts/[id]", { id: ids.broadcast }],
      ["PATCH broadcasts/[id]", { id: ids.broadcast }, { revision: 1, name: "diambil alih" }],
      ...["preview", "approve", "schedule", "pause", "resume", "cancel"].map(
        (action): [string, Record<string, string>, unknown] => ["POST broadcasts/[id]/[action]", { id: ids.broadcast, action }, { revision: 1, version: 1, reason: "uji otorisasi" }],
      ),
      ["POST woowa/messages/[id]/check", { id: ids.message }],
      ["POST finance/expenses/[id]/void", { id: ids.expense }, { reason: "uji otorisasi" }],
      ["POST finance/payouts/[id]/reconcile", { id: ids.payout }, { outcome: "matched", reason: "uji otorisasi" }],
      ["POST ads/reconciliations/[id]/review", { id: ids.recon }, { decision: "matched", evidence_ref: "bukti-uji.png" }],
      ["POST ads/imports/[id]/approve", { id: ids.source }],
      ["GET orders/[id]", { id: ids.order }],
      ["PUT product-maps/[id]/draft", { id: ids.theme }, { name: "diambil alih", description: "", revision: 1, rungs: [] }],
      ["POST product-maps/[id]/activate", { id: ids.theme }, { revision: 1, reason: "uji otorisasi" }],
      ["POST product-maps/[id]/archive", { id: ids.theme }, { reason: "uji otorisasi" }],
      ["POST privacy/requests", {}, { contact_id: ids.contact, kind: "erase", reason: "uji otorisasi lintas toko" }],
      // Simulasi balasan WA: kontak toko lain tidak boleh bisa "membalas" (tugas CS dan jeda alur).
      ["POST demo/crm", {}, { action: "reply", contact_id: ids.contact }],
    ];
    for (const [key, params, body] of kasus) {
      await ditolak(await call(key, { params, body }), `${key} ${params.action ?? ""}`, [404]);
    }
    expect(await sidikJari()).toBe(sebelum);
  });

  it("penugasan massal, pesan broadcast, daftar dan sesi: tidak ada baris toko demo", async () => {
    await as(OWNER_B);
    const sebelum = await sidikJari();
    const bulk = (await (await call("POST tasks/bulk", { body: { ids: [ids.task], assignee_id: null } })).json()) as { changed: number };
    expect(bulk.changed).toBe(0);
    await tidakCocok();
    const msgs = await call("GET broadcasts/[id]/messages", { params: { id: ids.broadcast } });
    if (msgs.status === 200) expect(((await msgs.json()) as { total: number }).total).toBe(0);
    else expect(msgs.status).toBe(404);
    for (const key of ["GET contacts", "GET tasks", "GET pipelines", "GET broadcasts", "GET privacy/requests"]) {
      const res = await call(key);
      expect(res.status, key).toBe(200);
      const text = await res.text();
      for (const id of [ids.contact, ids.task, ids.pipeline, ids.broadcast]) expect(text, key).not.toContain(id);
    }
    // cabut sesi pengguna yang tidak punya akses ke toko sesi
    await ditolak(await call("POST auth/sessions", { body: { user_id: ids.cs } }), "cabut sesi toko lain", [403], /^FORBIDDEN$/);
    expect(await sidikJari()).toBe(sebelum);
  });

  it("cabut sesi pengguna lain butuh access.manage", async () => {
    for (const a of AKUN.filter((x) => x.role !== "owner")) {
      await as(a.login);
      await ditolak(await call("POST auth/sessions", { body: { user_id: ids.cs } }), a.login, [403], /^FORBIDDEN$/);
    }
  });
});

describe("R-10: akun bercakupan terbatas", () => {
  it("PIC: kontak, peluang dan tugas yang bukan penugasannya 404", async () => {
    await as("pic@ngajigaes.test");
    const sebelum = await sidikJari();
    const kasus: [string, Record<string, string>, unknown?][] = [
      ["GET contacts/[id]", { id: ids.contact }],
      ["POST contacts/[id]/opt-out", { id: ids.contact }, { reason: "uji otorisasi" }],
      ["POST contacts/[id]/tags", { id: ids.contact }, { name: "uji" }],
      ["POST tasks", {}, { contact_id: ids.contact, title: "uji" }],
      ["PATCH tasks/[id]", { id: ids.task }, { status: "done" }],
      ["POST deals/[id]/stage", { id: ids.deal }, { stage: "hilang", reason: "uji otorisasi", loss_reason: "uji" }],
      ["GET orders/[id]", { id: ids.order }],
    ];
    for (const [key, params, body] of kasus) await ditolak(await call(key, { params, body }), key, [404]);
    await tidakCocok();
    for (const key of ["GET contacts", "GET tasks"]) {
      expect(((await (await call(key)).json()) as { total: number }).total, key).toBe(0);
    }
    expect(await sidikJari()).toBe(sebelum);
  });

  it("akun terbatas produk: kontak dan alur CRM ditolak, produk di luar cakupan 404", async () => {
    await as("marketing.produk@ngajigaes.test");
    for (const [key, params] of [["GET contacts", {}], ["GET contacts/[id]", { id: ids.contact }], ["GET tasks", {}], ["GET pipelines", {}], ["GET pipelines/[id]", { id: ids.pipeline }], ["GET pipelines/[id]/monitor", { id: ids.pipeline }],
      // R-12: pilihan editor, validasi dan simulasi mengikuti cakupan rute kontak; Peta Produk dicabut dari akun terbatas.
      ["GET crm/options", {}], ["POST pipelines/[id]/[action]", { id: ids.pipeline, action: "validate" }], ["POST pipelines/[id]/[action]", { id: ids.pipeline, action: "simulate" }],
      ["GET product-maps", {}], ["POST product-maps/simulate", {}]] as const) {
      await ditolak(await call(key, { params }), `${key} ${"action" in params ? params.action : ""}`, [403], /^FORBIDDEN$/);
    }
    await ditolak(await call("GET products/[id]", { params: { id: "product-4" } }), "produk di luar cakupan", [404]);
    await ditolak(await call("PATCH products/[id]", { params: { id: "product-4" }, body: { revision: 1, sales_status: "paused" } }), "ubah produk (marketing tanpa products.write)", [403], /^FORBIDDEN$/);
    await ditolak(await call("GET products/unmapped"), "varian belum terpetakan", [403], /^FORBIDDEN$/);
  });
});

describe("R-11 regresi: Pantau alur hanya memuat peserta milik PIC", () => {
  it("PIC tanpa kontak: tanpa nama dan hitungan nol; setelah ditugaskan hanya pesertanya", async () => {
    await as("owner@ngajigaes.test");
    const product = await one("select m.product_id as id from product_map m join stores s on s.id = m.store_id where s.code = 'store-demo' limit 1");
    const made = await call("POST pipelines", { body: { name: "Alur uji PIC", template: "aftersales_ebook", params: { source_product_id: product } } });
    const { id, workflow_id } = (await made.json()) as { id: string; workflow_id: string };
    const edge = (await pool.query<{ id: string; from_step_id: string; to_step_id: string; step_key: string; store_id: string }>(
      "select e.id, e.from_step_id, e.to_step_id, s.step_key, s.store_id from flow_edges e join steps s on s.id = e.to_step_id where e.workflow_id = $1 limit 1", [workflow_id],
    )).rows[0]!;
    const run = await one("insert into runs (store_id, pipeline_id, workflow_id, trigger_key) values ($1, $2, $3, 'access.granted:uji-pic') returning id", [edge.store_id, id, workflow_id]);
    const token = async (key: string, state: string) =>
      one(
        `insert into flow_tokens (store_id, run_id, workflow_id, deal_id, contact_id, current_step_id, participant_key, state, outcome, finished_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8::text, case when $8::text = 'done' then 'done' end, case when $8::text = 'done' then now() end) returning id`,
        [edge.store_id, run, workflow_id, ids.deal, ids.contact, edge.to_step_id, key, state],
      );
    const active = await token("a", "active");
    await token("b", "done");
    await pool.query("insert into flow_history (store_id, token_id, step_id, edge_id, entered_at, left_at, result) values ($1, $2, $3, $4, now(), now(), 'passed')", [edge.store_id, active, edge.from_step_id, edge.id]);

    type Monitor = { participants: { name: string }[]; steps: Record<string, { running: number; done: number }>; edges: { count: number }[]; outcomes: { count: number }[]; versions: { participants: { running: number; done: number } }[] };
    const monitor = async () => {
      const res = await call("GET pipelines/[id]/monitor", { params: { id }, query: `?step=${edge.step_key}` });
      const text = await res.text();
      expect(res.status, text).toBe(200);
      const m = JSON.parse(text) as Monitor;
      const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
      return {
        text,
        angka: [m.participants.length, m.steps[edge.step_key]!.running, m.steps[edge.step_key]!.done, sum(m.edges.map((e) => e.count)), sum(m.outcomes.map((o) => o.count)), m.versions[0]!.participants.running, m.versions[0]!.participants.done],
      };
    };
    const nama = (await pool.query<{ display_name: string }>("select display_name from contacts where id = $1", [ids.contact])).rows[0]!.display_name;

    const pemilik = await monitor();
    expect(pemilik.angka).toEqual([2, 1, 1, 1, 1, 1, 1]);
    expect(pemilik.text).toContain(nama);

    await as("pic@ngajigaes.test");
    // Daftar dan detail alur: hitungan peserta juga menurut PIC, bukan se-toko.
    type Hitung = { running: number; done: number; cancelled: number };
    const daftar = async () => ((await (await call("GET pipelines")).json()) as { pipelines: { id: string; participants: Hitung }[] }).pipelines.find((p) => p.id === id)!.participants;
    const detail = async () => ((await (await call("GET pipelines/[id]", { params: { id } })).json()) as { versions: { participants: Hitung }[] }).versions[0]!.participants;
    expect(await daftar()).toEqual({ running: 0, done: 0, cancelled: 0 });
    expect(await detail()).toEqual({ running: 0, done: 0, cancelled: 0 });
    await as("owner@ngajigaes.test");
    expect(await daftar()).toEqual({ running: 1, done: 1, cancelled: 0 });
    expect(await detail()).toEqual({ running: 1, done: 1, cancelled: 0 });
    await as("pic@ngajigaes.test");

    const kosong = await monitor();
    expect(kosong.angka).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(kosong.text).not.toContain(nama);
    expect(kosong.text).not.toContain(ids.contact);

    await pool.query("update contacts set owner_id = (select id from users where login = 'pic@ngajigaes.test') where id = $1", [ids.contact]);
    try {
      expect((await monitor()).angka).toEqual([2, 1, 1, 1, 1, 1, 1]);
    } finally {
      await pool.query("update contacts set owner_id = null where id = $1", [ids.contact]);
    }
  });
});

describe("R-10 regresi: sisa dana tes tidak bocor ke akun tanpa ads.read", () => {
  it("penahanan FUNDS tidak memuat angka, di detail dan di tindakan start", async () => {
    await as("marketing.produk@ngajigaes.test");
    const list = (await (await call("GET products")).json()) as { rows: { id: string; readiness: string }[] };
    const cakupan = list.rows.filter((r) => r.readiness === "ready");
    expect(cakupan.length).toBeGreaterThan(0);
    await as("owner@ngajigaes.test");
    // Iklan harus milik produk eksperimen: coba berurutan sampai cocok.
    let dibuat: Response | undefined;
    for (let n = 1; n <= 40 && dibuat?.status !== 201 && dibuat?.status !== 200; n++) {
      dibuat = await call("POST experiments", {
        body: { product_id: cakupan[0]!.id, title: "Uji dana", hypothesis: "Hipotesis uji", variable: "Materi", kind: "creative", spend_cap: 999_999_999_999, loss_limit: 100_000, materials: [{ arm: "variant", label: "Materi A", ad_id: `AD-${String(n).padStart(3, "0")}` }] },
      });
    }
    expect(dibuat!.status, await dibuat!.clone().text()).toBeLessThan(300);
    const { id, revision } = ((await dibuat!.json()) as { experiment: { id: string; revision: number } }).experiment;

    await as("marketing.produk@ngajigaes.test");
    const detail = (await (await call("GET experiments/[id]", { params: { id } })).json()) as { funds: unknown; held: Record<string, string> };
    expect(detail.funds).toBeNull();
    expect(detail.held.start).toBe("Dana tes tidak cukup untuk eksperimen ini.");
    const start = await call("POST experiments/[id]/[action]", { params: { id, action: "start" }, body: { revision } });
    expect(start.status).toBe(409);
    expect(await start.json()).toEqual({ error: { code: "FUNDS", message: "Dana tes tidak cukup untuk eksperimen ini." } });

    // Akun dengan ads.read tetap melihat angkanya.
    await as("marketing@ngajigaes.test");
    const penuh = (await (await call("GET experiments/[id]", { params: { id } })).json()) as { held: Record<string, string> };
    expect(penuh.held.start).toMatch(/Tersedia -?\d+/);
  });
});

describe("Agen V: Peta Produk, rentang dan sesi", () => {
  let tema: string;
  let rung: Record<string, unknown>;

  beforeAll(async () => {
    const [a, b] = (await pool.query<{ id: string }>(
      "select p.id from products p join product_map m on m.product_id = p.id join stores s on s.id = m.store_id where s.code = 'store-demo' and p.sales_status in ('active','testing') group by p.id order by p.id limit 2",
    )).rows;
    rung = { source: a!.id, target: b!.id, kind: "upsell", delay_hours: 0, valid_hours: 24, priority: 1 };
    await as("owner@ngajigaes.test");
    tema = ((await (await call("POST product-maps", { body: { name: "Tema aktif uji" } })).json()) as { id: string }).id;
    const draf = await call("PUT product-maps/[id]/draft", { params: { id: tema }, body: { name: "Tema aktif uji", description: "", revision: 1, rungs: [rung] } });
    expect(draf.status, await draf.clone().text()).toBe(200);
  });

  it("aktivasi dan arsip menuntut MFA segar, walau pemilik", async () => {
    await as("owner@ngajigaes.test");
    const sid = sessions.get("owner@ngajigaes.test")!.sid;
    await pool.query("update auth_sessions set mfa_verified_at = null where id = $1", [sid]);
    try {
      for (const key of ["POST product-maps/[id]/activate", "POST product-maps/[id]/archive"]) {
        await ditolak(await call(key, { params: { id: tema }, body: { revision: 2, reason: "uji MFA" } }), key, [403], /^MFA_/);
      }
    } finally {
      await pool.query("update auth_sessions set mfa_verified_at = now() + interval '1 hour' where id = $1", [sid]);
    }
  });

  it("nama tema aktif tidak berubah lewat draf oleh akun tanpa izin aktivasi", async () => {
    await as("owner@ngajigaes.test");
    const aktif = await call("POST product-maps/[id]/activate", { params: { id: tema }, body: { revision: 2, reason: "uji" } });
    expect(aktif.status, await aktif.clone().text()).toBe(200);
    await as("marketing@ngajigaes.test");
    const ganti = await call("PUT product-maps/[id]/draft", { params: { id: tema }, body: { name: "Diganti marketing", description: "", revision: 0, rungs: [rung] } });
    await ditolak(ganti, "ganti nama tema aktif", [403], /^FORBIDDEN$/);
    expect((await pool.query("select name from product_themes where id = $1", [tema])).rows[0]).toEqual({ name: "Tema aktif uji" });
    // Draf anak tangga tanpa mengganti nama tetap boleh.
    const draf = await call("PUT product-maps/[id]/draft", { params: { id: tema }, body: { name: "Tema aktif uji", description: "", revision: 0, rungs: [rung] } });
    expect(draf.status, await draf.clone().text()).toBe(200);
  });

  it("rentang tanggal tidak sah dijawab 422, bukan 500", async () => {
    await as("owner@ngajigaes.test");
    for (const query of ["?to=2026-99-99", "?from=2026-99-99", "?from=2026-12-20&to=2026-12-01"]) {
      await ditolak(await call("GET product-maps", { query }), query, [422], /^VALIDATION$/);
    }
  });

  it("pita alarm (?peek) tidak memperpanjang sesi dari tab yang ditinggal (R-45)", async () => {
    await as("owner@ngajigaes.test");
    const sid = sessions.get("owner@ngajigaes.test")!.sid;
    const lama = new Date(Date.now() - 30 * 60_000);
    const terakhir = async () => (await pool.query<{ last_seen_at: Date }>("select last_seen_at from auth_sessions where id = $1", [sid])).rows[0]!.last_seen_at;
    await pool.query("update auth_sessions set last_seen_at = $2 where id = $1", [sid, lama]);
    expect((await call("GET alerts", { query: "?peek=1" })).status).toBe(200);
    expect(await terakhir()).toEqual(lama);
    // Membuka daftar alarm tanpa peek adalah tindakan pengguna: sesi diperpanjang.
    expect((await call("GET alerts")).status).toBe(200);
    expect((await terakhir()).getTime()).toBeGreaterThan(lama.getTime());
  });

  it("pemeriksaan ulang SSE tidak memperpanjang sesi menganggur", async () => {
    await as("owner@ngajigaes.test");
    const sid = sessions.get("owner@ngajigaes.test")!.sid;
    process.env.NG_LIVE_RECHECK_MS = "200";
    const ctl = new AbortController();
    try {
      const events = (await MODULES["../../src/app/api/v1/events/route.ts"]!()).GET!;
      const res = await events(new Request("http://localhost/api/v1/events", { signal: ctl.signal }), { params: Promise.resolve({}) });
      expect(res.status).toBe(200);
      const lama = new Date(Date.now() - 30 * 60_000);
      await pool.query("update auth_sessions set last_seen_at = $2 where id = $1", [sid, lama]);
      await new Promise((r) => setTimeout(r, 900));
      expect((await pool.query<{ last_seen_at: Date }>("select last_seen_at from auth_sessions where id = $1", [sid])).rows[0]!.last_seen_at).toEqual(lama);
    } finally {
      ctl.abort();
      delete process.env.NG_LIVE_RECHECK_MS;
    }
  });
});
