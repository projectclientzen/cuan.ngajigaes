// Alarm aktif ke pemilik (A2) terhadap PostgreSQL: putaran, deduplikasi, jeda ulang, pulih, detak worker, umur backup,
// kunci putaran, job worker, kegagalan kanal, dry-run dan konfigurasi tersimpan dengan audit.
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { effectivePermissions } from "@/domain/permissions";
import { PROPOSED_ALERT_CONFIG } from "@/domain/alerts";
import { buildAlertsView, evaluateNow, putAlertConfig, runPgAlertCycle } from "@/server/alerts/service";
import { LockedEmailNotifier, RecordingNotifier } from "@/server/alerts/notifier";
import type { AuthContext } from "@/server/auth";
import { UNRESTRICTED } from "@/server/auth-grants";
import { closePool } from "@/server/db/pool";
import { loadEnv } from "@/server/env";
import { recordBeat } from "@/server/ops/settings";
import type { AlertsResponse } from "@/types/ops";
import { scheduleOpsJobs } from "../../workers/ops";
import { tick } from "../../workers/index";
import { useTestMode } from "./auth-helpers";
import { cloneSeeded, type ScalevCtx } from "./scalev-helpers";

let sc: ScalevCtx;
let pool: Pool;
let owner: AuthContext;
const q1 = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []): Promise<T> => (await pool.query(sql, args)).rows[0] as T;
const env = loadEnv({ APP_MODE: "test", SESSION_SECRET: "x".repeat(40), DATABASE_URL: "postgres://x" });
// jam demo seed: tidak ada alarm (lihat ops-pemulihan.test.ts)
const T0 = new Date("2026-12-15T17:00:00Z");
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const events = async () => (await pool.query("select kind, delivery, channel, alert_key from alert_events order by id")).rows as { kind: string; delivery: string; channel: string; alert_key: string }[];

beforeAll(async () => {
  sc = await cloneSeeded();
  pool = sc.pool;
  useTestMode(sc.url);
  const ownerId = (await q1<{ id: string }>("select id from users where login = 'owner@ngajigaes.test'")).id;
  owner = { user: { id: ownerId, login: "owner", name: "owner", initials: "OW", role: "owner", roles: ["owner"] }, role: "owner", storeId: "store-demo", storeUuid: sc.demo.storeUuid, grants: UNRESTRICTED, permissions: effectivePermissions("owner", false), simulation: true, sessionId: null, mfaVerifiedAt: null };
});
afterAll(async () => {
  await closePool();
  await sc.drop();
});
beforeEach(async () => {
  await sc.admin.query("truncate alert_events, alert_state, ops_heartbeats, ops_settings");
  // Sinkron Meta seed berumur 15 Des; tes yang memakai jam nyata tidak boleh terpicu alarm Meta terlambat.
  await pool.query("update ad_accounts set last_complete_at = now() + interval '1 day'");
  await pool.query("delete from jobs where kind in ('x_dead', 'ops.alerts')");
});
afterEach(() => {
  delete process.env.OPS_EXPECTED_WORKERS;
  delete process.env.OPS_BACKUP_DIR;
});

const addDead = () => pool.query("insert into jobs (store_id, queue, kind, state, run_at, attempts) values ($1, 'outbox', 'x_dead', 'dead', $2, 5)", [sc.demo.storeUuid, at(-120)]);
const rec = () => new RecordingNotifier(() => T0);

describe("putaran alarm", () => {
  it("data seed pada jam demo: tidak ada alarm dan detak putaran tercatat", async () => {
    const r = await runPgAlertCycle(pool, { now: T0, env, notifier: rec() });
    expect(r).toMatchObject({ firing: 0, actions: [] });
    expect(await events()).toEqual([]);
    expect((await q1<{ info: { firing: number } }>("select info from ops_heartbeats where worker = 'alerts'")).info.firing).toBe(0);
  });

  it("pekerjaan mati: satu alarm, tidak berulang tiap menit, diulang setelah jeda, pulih saat beres", async () => {
    await addDead();
    const n = rec();
    const first = await runPgAlertCycle(pool, { now: T0, env, notifier: n });
    expect(first!.actions).toEqual([{ kind: "fire", key: "scalev:jobs.outbox", severity: "critical", delivery: "recorded" }]);
    for (let m = 1; m <= 120; m += 5) expect((await runPgAlertCycle(pool, { now: at(m), env, notifier: n }))!.actions).toEqual([]);
    expect(n.sent).toHaveLength(1);
    expect((await runPgAlertCycle(pool, { now: at(361), env, notifier: n }))!.actions.map((a) => a.kind)).toEqual(["repeat"]);
    await pool.query("delete from jobs where kind = 'x_dead'");
    expect((await runPgAlertCycle(pool, { now: at(366), env, notifier: n }))!.actions.map((a) => a.kind)).toEqual(["resolve"]);
    expect((await runPgAlertCycle(pool, { now: at(371), env, notifier: n }))!.actions).toEqual([]);
    expect((await events()).map((e) => e.kind)).toEqual(["fire", "repeat", "resolve"]);
    const st = await q1<{ state: string; notify_count: number; resolved_at: Date | null }>("select state, notify_count, resolved_at from alert_state where alert_key = 'scalev:jobs.outbox'");
    expect(st).toMatchObject({ state: "resolved", notify_count: 2 });
    expect(st.resolved_at).not.toBeNull();
  });

  it("kanal terkunci: pengiriman gagal dicatat (failed), tidak dicoba ulang tiap putaran, putaran tidak gagal", async () => {
    await addDead();
    const locked = new LockedEmailNotifier();
    const r = await runPgAlertCycle(pool, { now: T0, env, notifier: locked });
    expect(r!.actions[0]!.delivery).toBe("failed");
    await runPgAlertCycle(pool, { now: at(1), env, notifier: locked });
    const ev = await events();
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ delivery: "failed", channel: "email" });
    expect((await q1<{ error: string }>("select error from alert_events")).error).toMatch(/terkunci/);
  });

  it("dry-run: merencanakan tanpa mengirim, menulis status atau mencatat detak", async () => {
    await addDead();
    const n = rec();
    const r = await runPgAlertCycle(pool, { now: T0, env, notifier: n, dryRun: true });
    expect(r!.actions).toEqual([{ kind: "fire", key: "scalev:jobs.outbox", severity: "critical", delivery: "dry_run" }]);
    expect(n.sent).toHaveLength(0);
    expect((await q1<{ n: string }>("select count(*)::text as n from alert_state")).n).toBe("0");
    expect((await q1<{ n: string }>("select count(*)::text as n from ops_heartbeats")).n).toBe("0");
  });

  it("satu putaran pada satu waktu: kunci advisory yang dipegang proses lain membuat putaran dilewati", async () => {
    const other = await pool.connect();
    try {
      await other.query("select pg_advisory_lock(hashtextextended('ngajigaes:alerts', 0))");
      expect(await runPgAlertCycle(pool, { now: T0, env, notifier: rec() })).toBeNull();
    } finally {
      await other.query("select pg_advisory_unlock_all()");
      other.release();
    }
    expect(await runPgAlertCycle(pool, { now: T0, env, notifier: rec() })).not.toBeNull();
  });
});

describe("worker mati dan backup", () => {
  it("OPS_EXPECTED_WORKERS: detak basi = alarm kritis, detak segar = tidak ada alarm, belum pernah = hanya peringatan", async () => {
    process.env.OPS_EXPECTED_WORKERS = "worker,crm,woowa";
    const n = rec();
    // belum pernah berdetak: peringatan, di bawah tingkat kirim (kritis), jadi tidak dikirim
    expect((await runPgAlertCycle(pool, { now: T0, env, notifier: n }))!.actions).toEqual([]);
    await recordBeat(pool, "worker", {}, at(-10));
    await recordBeat(pool, "crm", {}, at(-1));
    await recordBeat(pool, "woowa", {}, at(-30));
    const r = await runPgAlertCycle(pool, { now: T0, env, notifier: n });
    expect(r!.actions.map((a) => [a.kind, a.key, a.severity])).toEqual([["fire", "umum:worker.worker", "critical"], ["fire", "woowa:worker.woowa", "critical"]]);
    for (const w of ["worker", "crm", "woowa"] as const) await recordBeat(pool, w, {}, at(14));
    expect((await runPgAlertCycle(pool, { now: at(15), env, notifier: n }))!.actions.map((a) => a.kind)).toEqual(["resolve", "resolve"]);
  });

  it("umur backup: direktori kosong = alarm, backup segar = pulih, backup lebih tua dari batas = alarm", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ng-backup-"));
    try {
      process.env.OPS_BACKUP_DIR = dir;
      const n = rec();
      expect((await runPgAlertCycle(pool, { now: new Date(), env, notifier: n }))!.actions.map((a) => [a.kind, a.key])).toEqual([["fire", "umum:backup"]]);
      const f = join(dir, "ngajigaes-20261218T020000Z.dump.age");
      writeFileSync(f, "x");
      expect((await runPgAlertCycle(pool, { now: new Date(), env, notifier: n }))!.actions.map((a) => a.kind)).toEqual(["resolve"]);
      const old = new Date(Date.now() - 30 * 3_600_000);
      utimesSync(f, old, old);
      const r = await runPgAlertCycle(pool, { now: new Date(Date.now() + 20 * 60_000), env, notifier: n });
      expect(r!.actions.map((a) => a.kind)).toEqual(["fire"]);
      expect((await q1<{ detail: string }>("select detail from alert_state where alert_key = 'umum:backup'")).detail).toMatch(/jam lalu \(batas 26 jam\)/);
      // direktori tidak ada: alarm, bukan galat
      process.env.OPS_BACKUP_DIR = join(dir, "tidak-ada");
      mkdirSync(dir, { recursive: true });
      expect((await runPgAlertCycle(pool, { now: new Date(), env, notifier: n }))).not.toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("evaluasi dari web (Pengaturan), tanpa volume backup", () => {
  const aktif = async () => ((await (await evaluateNow(owner)).json()) as AlertsResponse).active.filter((x) => x.key === "umum:backup");

  it("OPS_BACKUP_DIR dari env_file tanpa direktori tidak memunculkan alarm backup", async () => {
    process.env.OPS_BACKUP_DIR = join(tmpdir(), "ng-backup-tidak-ada");
    expect(await aktif()).toEqual([]);
    expect((await events()).filter((e) => e.alert_key === "umum:backup")).toEqual([]);
  });

  it("alarm backup dari putaran worker dipertahankan apa adanya, tidak dipulihkan oleh web", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ng-backup-"));
    try {
      process.env.OPS_BACKUP_DIR = dir; // worker: direktori kosong
      await runPgAlertCycle(pool, { env, notifier: rec() });
      process.env.OPS_BACKUP_DIR = join(dir, "tidak-ada"); // web
      expect(await aktif()).toMatchObject([{ detail: "tidak ada berkas backup (*.dump.age) di direktori backup", notify_count: 1 }]);
      expect((await events()).filter((e) => e.alert_key === "umum:backup").map((e) => e.kind)).toEqual(["fire"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("worker: job berkala", () => {
  it("scheduleOpsJobs idempoten per slot; tick menjalankan job dan mencatat riwayat", async () => {
    await addDead();
    const now = new Date();
    await scheduleOpsJobs(pool, now);
    await scheduleOpsJobs(pool, now);
    expect((await q1<{ n: string }>("select count(*)::text as n from jobs where kind = 'ops.alerts'")).n).toBe("1");
    const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await tick("uji-1");
    spy.mockRestore();
    expect((await q1<{ state: string }>("select state from jobs where kind = 'ops.alerts'")).state).toBe("done");
    expect((await events()).map((e) => [e.kind, e.delivery, e.channel])).toEqual([["fire", "recorded", "recorder"]]);
    expect((await q1<{ n: string }>("select count(*)::text as n from ops_heartbeats where worker = 'alerts'")).n).toBe("1");
  });
});

describe("tampilan dan konfigurasi (API server)", () => {
  it("tampilan memuat alarm aktif, riwayat dan usulan; konfigurasi tersimpan sebagai keputusan dengan audit", async () => {
    await addDead();
    await runPgAlertCycle(pool, { now: new Date(), env, notifier: rec() });
    let v = await buildAlertsView(owner);
    expect(v).toMatchObject({ decision: "proposed", evaluator: "worker", channel: { name: "recorder", external: false } });
    expect(v.active.map((a) => a.key)).toEqual(["scalev:jobs.outbox"]);
    expect(v.history.map((h) => h.kind)).toEqual(["fire"]);
    expect(v.last_evaluated_at).not.toBeNull();
    const res = await putAlertConfig(owner, new Request("http://localhost/api/v1/alerts/config", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ config: { ...PROPOSED_ALERT_CONFIG, repeat_minutes: 120 } }) }));
    expect(res.status).toBe(200);
    v = (await res.json()) as AlertsResponse;
    expect(v).toMatchObject({ decision: "decided", revision: 1, config: { repeat_minutes: 120 } });
    expect((await q1<{ n: string }>("select count(*)::text as n from audit_log where action = 'alerts.config'")).n).toBe("1");
    expect((await q1<{ decision: string; decided_by: string }>("select decision, decided_by from ops_settings where key = 'alerts.config'")).decided_by).toBe(owner.user.id);
    // konfigurasi baru dipakai putaran berikut: jeda ulang 120 menit
    await pool.query("update alert_state set last_notified_at = now() - interval '121 minutes'");
    expect((await runPgAlertCycle(pool, { now: new Date(), env, notifier: rec() }))!.actions.map((a) => a.kind)).toEqual(["repeat"]);
  });
});
