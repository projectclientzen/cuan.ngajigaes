// Pengaturan > Integrasi: koneksi Scalev/Meta hanya menyimpan referensi rahasia; tarik ulang lewat worker;
// rekonsiliasi harian 02.30 WIB dan alarm bila ada order yang tidak datang lewat webhook. Tanpa jaringan.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "../../src/server/auth";
import type { Env } from "../../src/server/env";
import { FakeScalevSource } from "../../src/server/scalev/read-client";
import { runScalevReconcile } from "../../src/server/scalev/reconcile";
import type { OrderSnapshot } from "../../src/server/scalev/types";
import { cloneSeeded, count, fx, orderRow, receive, uid, type ScalevCtx } from "./scalev-helpers";

const mode = vi.hoisted(() => ({ current: null as null | Partial<Env> }));
vi.mock("@/server/env", async (orig) => {
  const actual = await orig<typeof import("../../src/server/env")>();
  return { ...actual, getEnv: () => ({ ...actual.getEnv(), ...mode.current }) };
});

process.env.APP_MODE = "test";
let ctx: ScalevCtx;
let owner: AuthContext;
let ownerB: AuthContext;

const asOwner = async (login: string, storeUuid: string): Promise<AuthContext> => {
  const u = await ctx.pool.query<{ id: string }>("select id::text from users where login = $1", [login]);
  return { storeUuid, storeId: "x", user: { id: u.rows[0]!.id } } as unknown as AuthContext;
};

beforeAll(async () => {
  ctx = await cloneSeeded();
  process.env.DATABASE_URL = ctx.url;
  owner = await asOwner("owner@ngajigaes.test", ctx.demo.storeUuid);
  ownerB = await asOwner("owner@ngajigaes.test", ctx.storeB.storeUuid);
});
afterAll(async () => {
  mode.current = null;
  const { closePool } = await import("../../src/server/db/pool");
  await closePool();
  await ctx.drop();
});

const svc = () => import("../../src/server/integrations");
const form = { store_id_scalev: "12345", webhook_secret_ref: "env:SCALEV_WEBHOOK_SIGNING_SECRET", api_key_ref: "env:SCALEV_API_KEY", enabled: true };
const body = async (r: Response) => (await r.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const snap = (externalId: string, over: Partial<OrderSnapshot> = {}): OrderSnapshot => ({
  externalId, orderedAt: new Date("2026-12-10T02:00:00Z"), orderStatus: "confirmed", paymentStatus: "paid",
  paidAt: new Date("2026-12-10T02:05:00Z"), settledAt: null, goodsNet: 150000, invoiceTotal: 160000, payRef: null,
  customer: { externalId: `CUST-${externalId}`, name: "Pelanggan Sintetis" },
  items: [{ line: "L1", variantId: "0", qty: 1, net: 150000 }],
  payment: { externalId: `PAY-${externalId}`, amount: 160000, status: "paid", method: "va_simulasi", paidAt: new Date("2026-12-10T02:05:00Z"), settledAt: null },
  paymentFee: 4000, scalevFee: 1000, refund: null, updatedAt: new Date("2026-12-10T02:05:00Z"), ...over,
});

describe("koneksi Scalev", () => {
  it("menyimpan referensi saja; nilai rahasia dan referensi di luar SCALEV_* ditolak tanpa digemakan", async () => {
    const { scalevSchema } = await svc();
    for (const webhook_secret_ref of ["whsec_abc123nilaiasli", "env:SESSION_SECRET", "env:DATABASE_URL", "local:berkas"]) {
      const r = scalevSchema.safeParse({ ...form, webhook_secret_ref });
      expect(r.success, webhook_secret_ref).toBe(false);
      expect(JSON.stringify(r.error!.issues)).not.toContain("abc123nilaiasli");
    }
    expect(scalevSchema.safeParse({ ...form, api_key_ref: "env:MFA_ENCRYPTION_KEY" }).success).toBe(false);
    expect(scalevSchema.safeParse({ ...form, store_id_scalev: "toko saya" }).success).toBe(false);
    expect(scalevSchema.safeParse({ ...form, secret: "x" }).success).toBe(false);
    expect(scalevSchema.safeParse({ ...form, store_id_scalev: "12345,678" }).success).toBe(false);
    expect(scalevSchema.parse({ ...form, webhook_secret_ref: "" }).webhook_secret_ref).toBeNull();
  });

  it("simpan lalu baca: ada/tidak tanpa nilai; ID toko tidak boleh dipakai dua toko; tercatat di audit", async () => {
    const { saveScalevConnection, integrationStatus } = await svc();
    expect((await saveScalevConnection(owner, form)).status).toBe(200);
    expect((await saveScalevConnection(ownerB, form)).status).toBe(409);
    process.env.SCALEV_WEBHOOK_SIGNING_SECRET = "nilai-rahasia-yang-tidak-boleh-keluar";
    try {
      const out = await body(await integrationStatus(owner));
      expect(out.scalev).toMatchObject({ store_id_scalev: "12345", webhook_secret_ref: "env:SCALEV_WEBHOOK_SIGNING_SECRET", webhook_secret_present: true, api_key_present: false, enabled: true });
      expect(JSON.stringify(out)).not.toContain("nilai-rahasia-yang-tidak-boleh-keluar");
    } finally {
      delete process.env.SCALEV_WEBHOOK_SIGNING_SECRET;
    }
    expect(await count(ctx, "select 1 from audit_log where action = 'connection.update' and after_redacted->>'webhook_ref' = 'env:SCALEV_WEBHOOK_SIGNING_SECRET'")).toBe(1);
  });

  it("live: hanya satu koneksi aktif yang boleh menerima webhook", async () => {
    const { saveScalevConnection } = await svc();
    mode.current = { mode: "live" };
    try {
      expect((await saveScalevConnection(owner, form)).status).toBe(200);
      const second = await saveScalevConnection(ownerB, { ...form, store_id_scalev: "999" });
      expect(second.status).toBe(409);
      expect((await body(second)).error.code).toBe("WEBHOOK_CONNECTION_EXISTS");
      // Toko B boleh tanpa webhook (hanya tarik API); webhook tetap menuju toko pertama.
      // Kunci akun Scalev toko B harus berbeda (R-58).
      expect((await saveScalevConnection(ownerB, { ...form, store_id_scalev: "999", webhook_secret_ref: null, api_key_ref: "env:SCALEV_API_KEY_B" })).status).toBe(200);
      const { POST } = await import("../../src/app/api/webhooks/orderscalev/route");
      const call = () => POST(new Request("http://localhost/api/webhooks/orderscalev", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
      // Tidak ambigu: diteruskan ke penerima (503 karena rahasia belum ada di server).
      mode.current = null;
      expect((await body(await call())).code).not.toBe("AMBIGUOUS_CONNECTION");
      await ctx.pool.query("update connections set enabled = false where mode = 'live'");
      expect((await body(await call())).status).toBe("belum_ada_koneksi_scalev_live");
    } finally {
      mode.current = null;
      await ctx.pool.query("delete from connections where mode = 'live' and provider = 'scalev'");
    }
  });

  it("koneksi dimatikan: webhook dijawab 503 supaya Scalev mengulang", async () => {
    await ctx.pool.query("update connections set enabled = false, webhook_secret_ref = 'env:NG_TEST_SCALEV_SECRET' where id = $1", [ctx.demo.connectionId]);
    try {
      const r = await receive(ctx, fx("payment-received", uid("mati")));
      expect(r).toMatchObject({ status: 503, body: { code: "CONNECTION_DISABLED" } });
    } finally {
      await ctx.pool.query("update connections set enabled = true where id = $1", [ctx.demo.connectionId]);
    }
  });
});

describe("dua toko, satu akun Scalev (R-58)", () => {
  it("live: koneksi toko kedua dengan kunci yang sama ditolak, lewat nama referensi maupun nilai", async () => {
    const { saveScalevConnection } = await svc();
    const tokoB = { ...form, store_id_scalev: "999", webhook_secret_ref: null };
    mode.current = { mode: "live" };
    process.env.SCALEV_API_KEY = process.env.SCALEV_API_KEY_B = "kunci-akun-sama";
    try {
      expect((await saveScalevConnection(owner, form)).status).toBe(200);
      for (const api_key_ref of ["env:SCALEV_API_KEY", "env:SCALEV_API_KEY_B"]) {
        const r = await saveScalevConnection(ownerB, { ...tokoB, api_key_ref });
        expect(r.status, api_key_ref).toBe(409);
        const { error } = await body(r);
        expect(error.code).toBe("SHARED_API_KEY");
        expect(error.message).toContain("dua kali");
        expect(JSON.stringify(error)).not.toContain("kunci-akun-sama");
      }
      // Dimatikan boleh disimpan; kunci akun lain boleh aktif; toko pertama tetap bisa mengubah koneksinya.
      expect((await saveScalevConnection(ownerB, { ...tokoB, enabled: false })).status).toBe(200);
      process.env.SCALEV_API_KEY_B = "kunci-akun-lain";
      expect((await saveScalevConnection(ownerB, { ...tokoB, api_key_ref: "env:SCALEV_API_KEY_B" })).status).toBe(200);
      expect((await saveScalevConnection(owner, form)).status).toBe(200);
    } finally {
      mode.current = null;
      delete process.env.SCALEV_API_KEY;
      delete process.env.SCALEV_API_KEY_B;
      await ctx.pool.query("delete from connections where mode = 'live' and provider = 'scalev'");
    }
  });

  it("tarik ulang dan rekonsiliasi toko kedua gagal tanpa memanggil API; toko pertama tetap jalan", async () => {
    const { requestOrderSync } = await svc();
    const tambah = async (storeUuid: string, ext: string, umur: string) =>
      (await ctx.pool.query<{ id: string }>(
        "insert into connections (store_id, provider, external_account, mode, secret_ref, created_at) values ($1, 'scalev', $2, 'live', 'env:SCALEV_API_KEY', now() - $3::interval) returning id::text",
        [storeUuid, ext, umur],
      )).rows[0]!.id;
    // Baris dari SQL manual atau env yang belakangan diisi sama: penjaga simpan tidak pernah melihatnya.
    const pertama = await tambah(ctx.demo.storeUuid, "kembar-a", "2 days");
    const kedua = await tambah(ctx.storeB.storeUuid, "kembar-b", "1 day");
    const src = new FakeScalevSource().put(snap(uid("KEMBAR")));
    try {
      const r = await runScalevReconcile(ctx.pool, src, { connectionId: kedua, kind: "backfill" });
      expect(r).toMatchObject({ status: "failed", created: 0 });
      expect(r.errors[0]!.message).toContain("dua kali");
      expect(src.calls).toEqual({ list: 0, get: 0 });

      mode.current = { mode: "live", connectorsEnabled: true };
      process.env.SCALEV_API_KEY = "kunci-akun-sama";
      const minta = await requestOrderSync(ownerB, { from: "2026-12-01", to: "2026-12-12" }, new Date("2026-12-12T03:00:00Z"));
      expect((await body(minta)).error.code).toBe("SHARED_API_KEY");

      expect(await runScalevReconcile(ctx.pool, src, { connectionId: pertama, kind: "backfill" })).toMatchObject({ status: "succeeded", created: 1 });
    } finally {
      mode.current = null;
      delete process.env.SCALEV_API_KEY;
      await ctx.pool.query("delete from jobs where kind = 'orders.sync'");
      await ctx.pool.query("update connections set enabled = false where id in ($1, $2)", [pertama, kedua]);
    }
  });
});

describe("tarik ulang", () => {
  const NOW = new Date("2026-12-12T03:00:00Z");

  it("menolak masa depan dan lebih dari 90 hari; antre sekali; worker menerapkan tanpa pesan pascapembelian", async () => {
    const { requestOrderSync } = await svc();
    expect((await requestOrderSync(owner, { from: "2026-12-10", to: "2026-12-20" }, NOW)).status).toBe(422);
    expect((await requestOrderSync(owner, { from: "2026-09-01", to: "2026-12-10" }, NOW)).status).toBe(422);
    expect((await requestOrderSync(owner, { from: "2026-12-10", to: "2026-12-09" }, NOW)).status).toBe(422);
    expect((await requestOrderSync(owner, { from: "2026-12-01", to: "2026-12-12" }, NOW)).status).toBe(202);
    const again = await requestOrderSync(owner, { from: "2026-12-01", to: "2026-12-12" }, NOW);
    expect((await body(again)).error.code).toBe("SYNC_BUSY");

    const order = uid("TARIK");
    const src = new FakeScalevSource().put(snap(order));
    const { configureScalevWorker } = await import("../../workers/scalev");
    configureScalevWorker({ readClientFor: async () => src, now: () => NOW });
    const { tick } = await import("../../workers/index");
    await tick("uji", () => false, ["reconcile"]);

    const row = (await orderRow(ctx, order))!;
    expect(row.payment_status).toBe("paid");
    expect(await count(ctx, "select 1 from jobs where dedupe_key = $1", [`postpurchase:${row.id}`])).toBe(0);
    // Seed punya run bertanggal belakangan: saring ke koneksi ini dan run yang punya hitungan.
    const run = await ctx.pool.query("select kind, status, result from sync_runs where connection_id = $1 and result is not null", [ctx.demo.connectionId]);
    expect(run.rows[0]).toMatchObject({ kind: "backfill", status: "succeeded", result: { baru: 1, berubah: 0, sama: 0, selisih: 1, gagal: 0 } });
    // Selesai: boleh meminta lagi.
    expect((await requestOrderSync(owner, { from: "2026-12-01", to: "2026-12-12" }, NOW)).status).toBe(202);
    await ctx.pool.query("delete from jobs where kind = 'orders.sync'");
  });
});

describe("rekonsiliasi harian", () => {
  it("dijadwalkan sekali per tanggal WIB pukul 02.30, hanya koneksi live aktif dengan konektor menyala", async () => {
    const { scheduleScalevReconcileJobs } = await import("../../workers/scalev");
    await ctx.pool.query("insert into connections (store_id, provider, external_account, mode, secret_ref) values ($1, 'scalev', 'live-jadwal', 'live', 'env:SCALEV_API_KEY')", [ctx.demo.storeUuid]);
    try {
      const now = new Date("2026-12-11T17:10:00Z"); // 12 Des 00.10 WIB
      expect(await scheduleScalevReconcileJobs(ctx.pool, now, { connectorsEnabled: false })).toBe(0);
      expect(await scheduleScalevReconcileJobs(ctx.pool, now, { connectorsEnabled: true })).toBe(1);
      expect(await scheduleScalevReconcileJobs(ctx.pool, now, { connectorsEnabled: true })).toBe(0);
      const j = await ctx.pool.query("select run_at, payload from jobs where kind = 'orders.sync'");
      expect(j.rows[0].run_at.toISOString()).toBe("2026-12-11T19:30:00.000Z");
      expect(j.rows[0].payload).toMatchObject({ kind: "nightly", from: "2026-12-08T17:00:00.000Z" });
    } finally {
      await ctx.pool.query("delete from jobs where kind = 'orders.sync'");
      await ctx.pool.query("delete from connections where external_account = 'live-jadwal'");
    }
  });

  it("order tanpa webhook = selisih dan alarm; fee yang menyusul diisi tanpa dihitung selisih; run kedua bersih", async () => {
    const order = uid("MALAM");
    const src = new FakeScalevSource().put(snap(order, { paymentFee: null, scalevFee: null }));
    const opts = { connectionId: ctx.demo.connectionId, kind: "nightly" as const, from: new Date("2026-12-09T17:00:00Z") };

    const first = await runScalevReconcile(ctx.pool, src, opts);
    expect(first.result).toMatchObject({ baru: 1, selisih: 1 });

    // Fee muncul belakangan tanpa waktu perubahan baru, dan jendela sudah lewat: tetap diperiksa ulang.
    src.put(snap(order));
    const second = await runScalevReconcile(ctx.pool, src, { ...opts, from: new Date("2026-12-11T00:00:00Z") });
    expect(second.result).toMatchObject({ baru: 0, selisih: 0, gagal: 0 });
    const fee = await ctx.pool.query("select payment_fee::int as p, scalev_fee::int as s from orders where store_id = $1 and external_id = $2", [ctx.demo.storeUuid, order]);
    expect(fee.rows[0]).toEqual({ p: 4000, s: 1000 });
    const third = await runScalevReconcile(ctx.pool, src, opts);
    expect(third).toMatchObject({ created: 0, changed: 0, result: { baru: 0, berubah: 0, selisih: 0 } });

    // Alarm hanya untuk koneksi live: ubah mode koneksi uji sebentar dengan run terakhir yang berselisih.
    const { runChecks } = await import("../../src/server/ops/checks");
    await ctx.pool.query("update connections set mode = 'live', secret_ref = 'env:SCALEV_API_KEY' where id = $1", [ctx.demo.connectionId]);
    try {
      const item = async () => (await runChecks(ctx.pool)).find((i) => i.name.startsWith("rekonsiliasi."));
      expect((await item())?.level).toBe("ok");
      await ctx.pool.query("update sync_runs set result = result || '{\"selisih\": 2, \"alasan\": {\"baru\": 1, \"status\": 1}}' where id = $1", [third.syncRunId]);
      expect(await item()).toMatchObject({ level: "alarm", area: "scalev" });
      expect((await item())!.detail).toContain("selisih 2 order (baru 1, status 1)");
    } finally {
      await ctx.pool.query("update connections set mode = 'simulation', secret_ref = null where id = $1", [ctx.demo.connectionId]);
    }
  });
});

describe("pemeriksaan antrean", () => {
  it("tarik ulang yang lama tidak dianggap macet; lewat 6 jam baru alarm; antrean lain tetap 15 menit", async () => {
    const { runChecks } = await import("../../src/server/ops/checks");
    const put = (queue: string, minutes: number) =>
      ctx.pool.query(
        "insert into jobs (queue, kind, state, run_at, locked_at, locked_by) values ($1, 'orders.sync', 'running', now(), now() - make_interval(mins => $2), 'uji')",
        [queue, minutes],
      );
    const level = async (name: string) => (await runChecks(ctx.pool)).find((i) => i.name === name)!.level;
    try {
      await put("reconcile", 60);
      await ctx.pool.query("insert into jobs (queue, kind, run_at) values ('reconcile', 'catalog.sync', now() - interval '40 minutes')");
      expect(await level("jobs.reconcile")).toBe("ok");
      await put("reconcile", 7 * 60);
      expect(await level("jobs.reconcile")).toBe("alarm");
      await put("inbox", 20);
      expect(await level("jobs.inbox")).toBe("alarm");
    } finally {
      await ctx.pool.query("delete from jobs where locked_by = 'uji' or (queue = 'reconcile' and kind = 'catalog.sync')");
    }
  });
});

describe("akun iklan Meta", () => {
  it("format act_, terhubung ke toko aktif, bisa dimatikan, tanpa token di database", async () => {
    const { saveMetaAccount, metaAccountSchema, integrationStatus } = await svc();
    for (const account_id of ["1234567890", "act_abc", "act_1"]) expect(metaAccountSchema.safeParse({ account_id, enabled: true }).success).toBe(false);
    expect((await saveMetaAccount(owner, { account_id: "act_5550001112223", enabled: true })).status).toBe(200);
    process.env.META_AD_ACCOUNT_IDS = "5550001112223";
    try {
      const list = (await body(await integrationStatus(owner))).meta_accounts as { account_id: string }[];
      expect(list.find((a) => a.account_id === "act_5550001112223")).toMatchObject({ enabled: true, status: "pending_validation", allowlisted: true });
    } finally {
      delete process.env.META_AD_ACCOUNT_IDS;
    }
    expect((await saveMetaAccount(owner, { account_id: "act_5550001112223", enabled: false })).status).toBe(200);
    expect(await count(ctx, "select 1 from ad_accounts a join ad_store_links l on l.account_id = a.id where a.account_ext = '5550001112223' and not a.enabled")).toBe(1);
    expect(await count(ctx, "select 1 from connections where provider = 'meta' and secret_ref is not null")).toBe(0);
  });
});
