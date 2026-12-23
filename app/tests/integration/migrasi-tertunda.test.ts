// Database tertinggal dari kode (kejadian staging: berhenti di 0960): terlihat di health, log start dan alarm, lalu pulih.
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { migrate, MIGRATIONS_DIR } from "../../scripts/lib/migrate";
import { GET } from "../../src/app/api/v1/health/route";
import { RecordingNotifier } from "../../src/server/alerts/notifier";
import { runPgAlertCycle } from "../../src/server/alerts/service";
import { migrationStatus, warnPendingMigrations } from "../../src/server/db/migration-status";
import { closePool, getPool } from "../../src/server/db/pool";
import { loadEnv } from "../../src/server/env";
import { useTestMode } from "./auth-helpers";
import { tempDatabase } from "./helpers";

const semua = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
const lama = semua.filter((f) => f <= "0960_z");
const terakhir = semua.at(-1)!.slice(0, 4);
const env = loadEnv({ APP_MODE: "test", SESSION_SECRET: "x".repeat(40), DATABASE_URL: "postgres://x" });

let db: Awaited<ReturnType<typeof tempDatabase>>;
let pool: Pool;
let dirLama: string;
const health = async () => {
  const r = await GET();
  return { kode: r.status, teks: await r.text() };
};

beforeAll(async () => {
  dirLama = mkdtempSync(join(tmpdir(), "ng-migrasi-"));
  for (const f of lama) copyFileSync(join(MIGRATIONS_DIR, f), join(dirLama, f));
  db = await tempDatabase(inject("serverUrl"));
  pool = new Pool({ connectionString: db.url });
  useTestMode(db.url);
});
afterAll(async () => {
  await closePool();
  await pool.end();
  await db.drop();
  rmSync(dirLama, { recursive: true, force: true });
});

describe("migrasi tertunda", () => {
  it("database kosong: semua tertunda", async () => {
    expect(await migrationStatus(pool)).toEqual({ pending: semua.length, latest_applied: null, latest_available: terakhir });
  });

  it("berhenti di 0960: health degraded, log satu baris, alarm kritis; setelah db:migrate ok dan pulih", async () => {
    await migrate(db.url, { dir: dirLama });
    const tertunda = semua.length - lama.length;

    const h = await health();
    expect(h.kode).toBe(200);
    expect(JSON.parse(h.teks)).toEqual({ status: "degraded", migrations: { pending: tertunda, latest_applied: "0960", latest_available: terakhir } });
    expect(h.teks).not.toContain("/");

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await warnPendingMigrations("web", pool);
    expect(warn.mock.calls).toEqual([[expect.stringContaining(`[web] PERINGATAN: ${tertunda} migrasi database tertunda`)]]);

    const n = new RecordingNotifier();
    const putaran = () => runPgAlertCycle(pool, { env, notifier: n });
    const kunci = "umum:db.migrations_pending";
    expect((await putaran())!.actions).toContainEqual({ kind: "fire", key: kunci, severity: "critical", delivery: "recorded" });

    await migrate(db.url);
    warn.mockClear();
    await warnPendingMigrations("web", pool);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
    expect(JSON.parse((await health()).teks)).toEqual({ status: "ok", migrations: { pending: 0, latest_applied: terakhir, latest_available: terakhir } });
    expect((await putaran())!.actions).toContainEqual({ kind: "resolve", key: kunci, severity: "critical", delivery: "recorded" });
  });

  it("database tidak terjangkau: 503 tanpa pesan galat", async () => {
    await closePool();
    useTestMode("postgres://x:y@127.0.0.1:1/tidak_ada");
    const h = await health();
    expect([h.kode, JSON.parse(h.teks)]).toEqual([503, { status: "degraded", migrations: null }]);
    await closePool();
    useTestMode(db.url);
  });

  it("R-43: banjir permintaan serentak berbagi satu pemeriksaan database", async () => {
    const q = vi.spyOn(getPool(), "query");
    const res = await Promise.all(Array.from({ length: 20 }, () => GET()));
    expect(res.every((r) => r.status === 200)).toBe(true);
    expect(q.mock.calls.length).toBe(2); // to_regclass + daftar migrasi
    q.mockRestore();
    expect((await GET()).status).toBe(200); // sesudah selesai, permintaan berikutnya memeriksa lagi
  });

  it("folder migrasi hilang tidak dilaporkan sebagai 0 tertunda", async () => {
    await expect(migrationStatus(pool, join(dirLama, "tidak-ada"))).rejects.toThrow();
  });
});
