// Jalur APP_MODE=live dengan semua konektor mati (A7): startup menolak tanpa konfigurasi wajib dan tidak pernah jatuh ke demo,
// tidak ada panggilan jaringan keluar, dan worker tetap berjalan (pekerjaan konektor gagal aman, pekerjaan lain jalan).
// Seed telepon test (kontak berizin, tanpa izin, opt-out, nomor ganda) diverifikasi di blok terakhir.
import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loadEnv } from "@/server/env";
import { phoneDestKey } from "@/server/woowa/identity";
import { normalizePhoneId } from "@/domain/woowa/phone";
import { SEED_PHONES } from "../../scripts/lib/seed-phones";
import { cloneSeeded, type ScalevCtx } from "./scalev-helpers";
import { LIVE_IDENTITY_KEY, LIVE_MFA_KEY, LIVE_SESSION_SECRET } from "../kunci-uji-live";

let sc: ScalevCtx;
let pool: Pool;
const saved = { ...process.env };
const SECRET = LIVE_SESSION_SECRET;
const MFA = LIVE_MFA_KEY;

const liveEnv = (extra: Record<string, string> = {}): Record<string, string> => ({
  APP_MODE: "live",
  SESSION_SECRET: SECRET,
  DATABASE_URL: sc.url,
  MFA_ENCRYPTION_KEY: MFA,
  IDENTITY_KEY: LIVE_IDENTITY_KEY,
  CONNECTORS_ENABLED: "false",
  WOOWA_SEND_ENABLED: "false",
  ALERTS_ENABLED: "false",
  META_SYNC_ENABLED: "false",
  ...extra,
});
const useEnv = (e: Record<string, string>) => {
  for (const k of ["APP_MODE", "SESSION_SECRET", "DATABASE_URL", "MFA_ENCRYPTION_KEY", "IDENTITY_KEY", "CONNECTORS_ENABLED", "WOOWA_SEND_ENABLED", "ALERTS_ENABLED", "META_SYNC_ENABLED"]) delete process.env[k];
  Object.assign(process.env, e);
};
const rowsOf = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []): Promise<T[]> => (await pool.query(sql, args)).rows as T[];
const until = async (fn: () => Promise<boolean>, ms = 15_000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("batas waktu menunggu kondisi");
};

beforeAll(async () => {
  sc = await cloneSeeded();
  pool = sc.pool;
});
afterAll(async () => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  await sc.drop();
});
afterEach(() => vi.restoreAllMocks());

describe("startup live menolak konfigurasi tidak lengkap dan tidak jatuh ke demo", () => {
  it("loadEnv live: tiap rahasia wajib dicek, NODE_ENV=production tanpa APP_MODE ditolak", () => {
    expect(() => loadEnv({ APP_MODE: "live" })).toThrow(/SESSION_SECRET/);
    expect(() => loadEnv({ APP_MODE: "live", SESSION_SECRET: SECRET })).toThrow(/DATABASE_URL/);
    expect(() => loadEnv({ APP_MODE: "live", SESSION_SECRET: SECRET, DATABASE_URL: "postgres://x" })).toThrow(/MFA_ENCRYPTION_KEY/);
    expect(() => loadEnv({ NODE_ENV: "production" })).toThrow(/APP_MODE/);
    const e = loadEnv(liveEnv());
    expect(e).toMatchObject({ mode: "live", simulation: false, connectorsEnabled: false, woowaSendEnabled: false, alertsEnabled: false });
  });
  it("worker live tanpa DATABASE_URL gagal mulai, tidak berjalan sebagai demo", async () => {
    useEnv(liveEnv());
    delete process.env.DATABASE_URL;
    vi.resetModules();
    const w = await import("../../workers/index");
    await expect(w.startWorker(50)).rejects.toThrow(/live butuh DATABASE_URL/);
  });
  it("nomor tujuan live tanpa IDENTITY_KEY ditolak (tidak memakai kunci pengembangan)", async () => {
    useEnv(liveEnv());
    delete process.env.IDENTITY_KEY;
    vi.resetModules();
    const id = await import("@/server/woowa/identity");
    expect(() => id.phoneDestKey("+6281200000001")).toThrow(/IDENTITY_KEY/);
  });
  it("transport WooWa live dengan kirim mati tetap perekam, dan live penuh terkunci", async () => {
    useEnv(liveEnv());
    vi.resetModules();
    const { selectTransport } = await import("@/server/woowa");
    expect(selectTransport().constructor.name).toBe("RecordingTransport");
    const { LockedWoowaTransport } = await import("@/server/woowa/locked");
    expect(selectTransport(loadEnv(liveEnv({ CONNECTORS_ENABLED: "true", WOOWA_SEND_ENABLED: "true" }))).constructor).toBe(LockedWoowaTransport);
  });
});

describe("worker live, semua konektor mati", () => {
  it("tanpa permintaan jaringan; pekerjaan konektor gagal aman dan pekerjaan lain tetap selesai; detak dicatat mode live", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("jaringan dilarang"));
    const httpSpy = vi.spyOn(http, "request").mockImplementation(() => {
      throw new Error("jaringan dilarang");
    });
    const httpsSpy = vi.spyOn(https, "request").mockImplementation(() => {
      throw new Error("jaringan dilarang");
    });
    const tlsSpy = vi.spyOn(tls, "connect").mockImplementation(() => {
      throw new Error("jaringan dilarang");
    });
    // Koneksi Scalev toko demo menjadi 'live': pekerjaan baca butuh konektor yang sengaja mati.
    await pool.query("update connections set mode = 'live', secret_ref = 'env:NG_UJI_TIDAK_ADA' where provider = 'scalev' and store_id = $1", [sc.demo.storeUuid]);
    await pool.query("delete from jobs");
    useEnv(liveEnv());
    vi.resetModules();
    const w = await import("../../workers/index");
    const { enqueue } = await import("@/server/db/jobs");
    await enqueue(pool, { queue: "reconcile", kind: "orders.sync", payload: { connectionId: sc.demo.connectionId, kind: "reconcile" }, dedupeKey: "live-uji-konektor", maxAttempts: 1 });
    await enqueue(pool, { queue: "outbox", kind: "ops.alerts", dedupeKey: "live-uji-alarm", maxAttempts: 1 });
    const stop = await w.startWorker(50);
    try {
      await until(async () => (await rowsOf<{ state: string }>("select state from jobs where dedupe_key = 'live-uji-alarm'"))[0]?.state === "done");
      await until(async () => ["failed", "dead"].includes((await rowsOf<{ state: string }>("select state from jobs where dedupe_key = 'live-uji-konektor'"))[0]?.state ?? ""));
      const conn = (await rowsOf<{ last_error: string }>("select last_error from jobs where dedupe_key = 'live-uji-konektor'"))[0]!;
      expect(conn.last_error).toMatch(/konektor|Konektor|dikunci|dimatikan/i);
      // setelah kegagalan konektor, worker masih menerima dan menyelesaikan pekerjaan baru
      await enqueue(pool, { queue: "outbox", kind: "ops.alerts", dedupeKey: "live-uji-alarm-2", maxAttempts: 1 });
      await until(async () => (await rowsOf<{ state: string }>("select state from jobs where dedupe_key = 'live-uji-alarm-2'"))[0]?.state === "done");
      await until(async () => (await rowsOf("select 1 from ops_heartbeats where worker = 'worker'")).length === 1);
      expect((await rowsOf<{ info: { mode: string } }>("select info from ops_heartbeats where worker = 'worker'"))[0]!.info.mode).toBe("live");
      // kanal alarm: ALERTS_ENABLED=false, jadi hanya perekam dan tidak ada riwayat 'sent'
      expect(await rowsOf("select 1 from alert_events where delivery = 'sent'")).toHaveLength(0);
    } finally {
      await stop();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(httpSpy).not.toHaveBeenCalled();
    expect(httpsSpy).not.toHaveBeenCalled();
    expect(tlsSpy).not.toHaveBeenCalled();
    // tidak ada pesan keluar nyata
    expect(await rowsOf("select 1 from messages where status in ('sending', 'accepted', 'delivered')")).toHaveLength(0);
  });
});

describe("fase 4a: WooWa baca saja di live", () => {
  it("webhook menerima tanpa CONNECTORS_ENABLED; balasan dan STOP tercatat; putaran kirim tidak menyentuh jaringan", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("jaringan dilarang"));
    const TOKEN = "9f2c7a1e4b8d0365c1a9e7f4d2b6803591ce4a7b";
    const toko = (await rowsOf<{ code: string }>("select code from stores where id = $1", [sc.demo.storeUuid]))[0]!.code;
    useEnv(liveEnv());
    vi.stubEnv("WOOWA_WEBHOOK_TOKEN", TOKEN);
    vi.stubEnv("WOOWA_WEBHOOK_STORE", toko);
    vi.resetModules();
    const { POST } = await import("@/app/api/webhooks/woowa/[token]/route");
    const post = async (token: string, body: object) =>
      (await POST(new Request("http://localhost/x", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ token }) })).status;
    expect(await post("salah", {})).toBe(404);
    expect(await post(TOKEN, { uji: "hermes" })).toBe(200);
    expect(await post(TOKEN, { from: "6281299990001", message: "STOP", id: "4A-1" })).toBe(200);
    expect((await rowsOf<{ outcome: string }>("select outcome from woowa_inbound order by received_at")).map((r) => r.outcome)).toEqual(["unrecognized", "stop"]);

    // Konektor lain menyala dan kunci terisi: putaran worker-woowa tetap memakai perekam.
    useEnv(liveEnv({ CONNECTORS_ENABLED: "true" }));
    vi.stubEnv("WOOWA_API_KEY", "kunci-uji-bukan-asli-123");
    vi.resetModules();
    const { depsFor } = await import("@/server/woowa/tick");
    const deps = depsFor(sc.demo.storeUuid, new Date());
    expect(deps).toMatchObject({ sendEnabled: false, transport: { name: "recording" } });
    const { tickAllStores } = await import("../../workers/woowa");
    await tickAllStores();
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });
});

describe("seed telepon APP_MODE=test", () => {
  it("membuat kontak berizin, tanpa izin, opt-out, ganda dan belum terverifikasi; idempoten", async () => {
    useEnv({ APP_MODE: "test", SESSION_SECRET: SECRET, DATABASE_URL: sc.url });
    vi.resetModules();
    const { seedPhones: seed } = await import("../../scripts/lib/seed-phones");
    const r1 = await seed(pool);
    expect(r1.created).toBe(SEED_PHONES.length);
    expect(r1.byScenario).toEqual({ berizin: 3, tanpa_izin: 2, opt_out: 2, ganda: 2, belum_verifikasi: 1 });
    const r2 = await seed(pool);
    expect(r2).toMatchObject({ created: 0, existing: SEED_PHONES.length });

    const state = async (key: string) =>
      (await rowsOf<{ s: string; verified: boolean; contact_id: string }>(
        "select ng_contact_consent(i.contact_id, 'marketing') as s, (i.verified_at is not null) as verified, i.contact_id from identities i where i.kind = 'phone' and i.namespace = 'wa' and i.lookup_hash = $1",
        [(await import("node:crypto")).createHmac("sha256", "seed-woowa").update(SEED_PHONES.find((p) => p.key === key)!.raw).digest("hex")],
      ))[0]!;
    expect((await state("berizin-1")).s).toBe("granted");
    expect((await state("tanpa-izin-1")).s).not.toBe("granted");
    expect((await state("opt-out-1")).s).toBe("revoked");
    expect((await state("belum-verifikasi")).verified).toBe(false);
    // opt-out tetap diblokir lewat hash nomor, termasuk nomor yang ditulis dengan format berbeda
    for (const k of ["opt-out-1", "opt-out-2"]) {
      const dest = phoneDestKey(normalizePhoneId(SEED_PHONES.find((p) => p.key === k)!.raw)!);
      expect(await rowsOf("select 1 from message_blocks where store_id = $1 and dest_key = $2", [sc.demo.storeUuid, dest])).toHaveLength(1);
    }
    // nomor ganda: dua kontak berbeda, satu tujuan
    const a = await state("ganda-a");
    const b = await state("ganda-b");
    expect(a.contact_id).not.toBe(b.contact_id);
    expect(phoneDestKey(normalizePhoneId(SEED_PHONES.find((p) => p.key === "ganda-a")!.raw)!)).toBe(phoneDestKey(normalizePhoneId(SEED_PHONES.find((p) => p.key === "ganda-b")!.raw)!));
    // tidak ada nomor mentah di tabel
    for (const p of SEED_PHONES) expect(await rowsOf("select 1 from identities where position($1 in value_enc) > 0 or position($1 in lookup_hash) > 0", [p.raw])).toHaveLength(0);
  });
});
