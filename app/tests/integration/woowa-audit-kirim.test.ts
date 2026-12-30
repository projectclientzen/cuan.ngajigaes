// Audit jalur kirim WooWa (KEAMANAN.md 3r, R-67 dst) terhadap PostgreSQL. Tidak ada jaringan keluar: satu-satunya tujuan
// adalah server tiruan di 127.0.0.1.
import { createHmac } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { closePool } from "@/server/db/pool";
import { loadEnv } from "@/server/env";
import { receiveWoowaWebhook } from "@/server/woowa/inbound";
import { encryptValue, phoneDestKey } from "@/server/woowa/identity";
import { selectTransport } from "@/server/woowa/index";
import { checkMessageStatus, reconcileUnknown } from "@/server/woowa/controller";
import { PgWoowaStore } from "@/server/woowa/pg";
import { LIVE_IDENTITY_KEY, LIVE_MFA_KEY, LIVE_SESSION_SECRET } from "../kunci-uji-live";
import { useTestMode } from "./auth-helpers";
import { cloneSeeded, type ScalevCtx } from "./scalev-helpers";

const NOW = new Date("2027-03-01T10:00:00+07:00");
const LIVE_OFF = loadEnv({ APP_MODE: "live", DATABASE_URL: "postgres://x", SESSION_SECRET: LIVE_SESSION_SECRET, MFA_ENCRYPTION_KEY: LIVE_MFA_KEY, IDENTITY_KEY: LIVE_IDENTITY_KEY });

let sc: ScalevCtx;
let pool: Pool;
let store: string;
let seq = 0;

const q1 = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []): Promise<T> => (await pool.query(sql, args)).rows[0] as T;
const woowa = () => new PgWoowaStore(pool, store, () => NOW);

async function contact(): Promise<{ id: string; phone: string }> {
  const n = ++seq;
  const id = (await q1<{ id: string }>("insert into contacts (store_id, external_id, display_name, first_seen) values ($1, $2, 'Contoh Audit', $3) returning id", [store, `AD-${n}`, NOW])).id;
  const phone = `+62812777${String(n).padStart(5, "0")}`;
  await pool.query("insert into identities (contact_id, kind, namespace, lookup_hash, value_enc, verified_at) values ($1, 'phone', 'wa', $2, $3, $4)", [id, createHmac("sha256", "ad").update(phone).digest("hex"), encryptValue(phone), NOW]);
  return { id, phone };
}

async function message(contactId: string, destKey: string, mode: "production" | "simulation" = "production"): Promise<string> {
  const dedup = `audit-${++seq}`;
  await woowa().insertMessages([{ storeId: store, source: "postpurchase", sourceRef: dedup, broadcastId: null, contactId, destKey, purpose: "info", mode, templateKey: "pascabeli_terima_kasih", templateVersion: 1, dedupKey: dedup, notBefore: NOW, expiresAt: null, context: {} }] as never, NOW);
  return (await q1<{ id: string }>("select id from messages where dedup_key = $1", [dedup])).id;
}

beforeAll(async () => {
  sc = await cloneSeeded();
  pool = sc.pool;
  useTestMode(sc.url);
  store = sc.demo.storeUuid;
}, 120_000);
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await closePool();
  await sc.drop();
});

describe("R-67: live dengan kirim mati tidak memutuskan nasib pesan nyata", () => {
  it("periksa status dan rekonsiliasi: unknown tetap unknown, tidak antre lagi", async () => {
    const c = await contact();
    const id = await message(c.id, phoneDestKey(c.phone));
    await pool.query("update messages set status = 'sending', claimed_at = $2 where id = $1", [id, NOW]);
    await woowa().markUnknown(id, "TIMEOUT_UNKNOWN", NOW, null);
    const transport = selectTransport(LIVE_OFF, {});
    const deps = { store: woowa(), transport, sendEnabled: false };
    expect(await checkMessageStatus(deps, id)).toBe("unknown");
    await reconcileUnknown(deps, { minAgeMinutes: 0 });
    expect(await q1("select status from messages where id = $1", [id])).toEqual({ status: "unknown" });
  });
});

describe("R-68: STOP berlaku pada nomor yang dituju, bukan kunci saat antre", () => {
  it("pesan berkunci nophone tidak dikirim ke nomor yang sudah diblokir", async () => {
    const c = await contact();
    const id = await message(c.id, `nophone:${c.id}`, "simulation");
    await pool.query("insert into message_blocks (store_id, dest_key, source, evidence, blocked_at) values ($1, $2, 'stop', 'uji', $3)", [store, phoneDestKey(c.phone), NOW]);
    const facts = await woowa().withDestination(`nophone:${c.id}`, async (d) => d.loadSendFacts((await d.getMessage(id))!, NOW));
    expect(facts.destinationBlocked).toBe(true);
  });

  it("klaim mencatat kunci nomor yang dipakai", async () => {
    const c = await contact();
    const id = await message(c.id, `nophone:${c.id}`, "simulation");
    expect(await woowa().withDestination(`nophone:${c.id}`, (d) => d.claimSending(id, NOW))).toMatchObject({ to: c.phone });
    expect(await q1("select dest_key from messages where id = $1", [id])).toEqual({ dest_key: phoneDestKey(c.phone) });
  });
});

describe("R-70: STOP tanpa nomor pengirim", () => {
  const body = (id: string) => Buffer.from(JSON.stringify({ message: "STOP", contact_name: "Bunda Contoh", id }));

  it("kirim terkunci: hanya dicatat", async () => {
    expect((await receiveWoowaWebhook(pool, body("AD-1"), {}, () => false)).status).toBe(200);
    expect((await woowa().getSender()).halted).toBe(false);
  });

  it("kirim terbuka: semua pengiriman dihentikan, dan ulangan yang sama tidak menghentikan lagi sesudah dibuka", async () => {
    expect((await receiveWoowaWebhook(pool, body("AD-2"), {}, () => true)).status).toBe(200);
    expect(await woowa().getSender()).toMatchObject({ halted: true, reason: expect.stringContaining("STOP tanpa nomor") });
    await woowa().setSender({ halted: false, haltedAt: null, haltedBy: null, reason: null });
    expect((await receiveWoowaWebhook(pool, body("AD-2"), {}, () => true)).body.status).toBe("duplikat");
    expect((await woowa().getSender()).halted).toBe(false);
  });
});

describe("R-72: tautan kirim nyata hanya pada host yang diizinkan", () => {
  it("pesan produksi bertautan di luar daftar tidak mendapat tautan; simulasi tidak terpengaruh", async () => {
    vi.stubEnv("APP_MODE", "live");
    vi.stubEnv("SESSION_SECRET", LIVE_SESSION_SECRET);
    vi.stubEnv("MFA_ENCRYPTION_KEY", LIVE_MFA_KEY);
    vi.stubEnv("WOOWA_LINK_HOSTS", "ngajigaes.test");
    vi.stubEnv("IDENTITY_KEY", LIVE_IDENTITY_KEY);
    // getEnv menyimpan hasil pertama per modul: muat ulang supaya pg.ts melihat mode live.
    vi.resetModules();
    const { PgWoowaStore: LiveStore } = await import("@/server/woowa/pg");
    const liveStore = () => new LiveStore(pool, store, () => NOW);
    const c = await contact();
    const bc = (await q1<{ id: string }>(
      `insert into broadcasts (store_id, name, mode, template_key, template_version, segment, link_url, status, created_by)
       values ($1, 'Uji tautan', 'production', 'promo_produk', 1, '{}', 'https://jahat.example/x', 'draft', (select id from users limit 1)) returning id`,
      [store],
    )).id;
    const factsOf = async (url: string, mode: string) => {
      await pool.query("update broadcasts set link_url = $2 where id = $1", [bc, url]);
      const dedup = `audit-link-${++seq}`;
      await liveStore().insertMessages([{ storeId: store, source: "broadcast", sourceRef: bc, broadcastId: bc, contactId: c.id, destKey: dedup, purpose: "promo", mode, templateKey: "promo_produk", templateVersion: 1, dedupKey: dedup, notBefore: NOW, expiresAt: null, context: {} }] as never, NOW);
      return liveStore().withDestination(dedup, async (d) => d.loadSendFacts((await d.getMessage((await q1<{ id: string }>("select id from messages where dedup_key = $1", [dedup])).id))!, NOW));
    };
    expect((await factsOf("https://jahat.example/x", "production")).link).toBe("missing");
    expect((await factsOf("https://toko.ngajigaes.test/x", "production")).link).toBe("ok");
    expect((await factsOf("https://jahat.example/x", "simulation")).link).toBe("ok");
    vi.unstubAllEnvs();
    useTestMode(sc.url);
  });
});
