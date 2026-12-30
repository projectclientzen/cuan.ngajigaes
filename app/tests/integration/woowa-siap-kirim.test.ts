// B7, B9 dan pesan unknown terhadap PostgreSQL. APP_MODE=test; pengiriman "terbuka" hanya dibuat lewat argumen env atau
// tiruan woowaSendUnlocked. Satu-satunya tujuan jaringan adalah server tiruan di 127.0.0.1.
import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { effectivePermissions } from "@/domain/permissions";
import type { AuthContext } from "@/server/auth";
import { isRestricted, UNRESTRICTED } from "@/server/auth-grants";
import { maskPhone } from "@/domain/woowa/phone";
import { CrmError } from "@/server/crm/common";
import { activatePipeline, cancelPipeline, createPipeline } from "@/server/crm/pipelines";
import { requestDataChange } from "@/server/privacy/erase";
import { activateMap, archiveMap, createTheme, listMaps, saveMapDraft } from "@/server/crm/product-map";
import { runTick } from "@/server/crm/runtime";
import { closePool } from "@/server/db/pool";
import { withTx } from "@/server/db/tx";
import * as api from "@/server/woowa/api";
import { encryptValue } from "@/server/woowa/identity";
import { recordingTransport } from "@/server/woowa/index";
import { realSendMode, setSwitch, switchStatus, testSend, type SwitchDeps } from "@/server/woowa/live-switch";
import { NotifapiTransport } from "@/server/woowa/notifapi";
import { PgWoowaStore } from "@/server/woowa/pg";
import { enqueuePostpurchase } from "@/server/woowa/pg-outbound";
import { reconcileSent } from "@/server/woowa/reconcile";
import { woowaTick } from "@/server/woowa/tick";
import { useTestMode } from "./auth-helpers";
import { cloneSeeded, type ScalevCtx } from "./scalev-helpers";

const gate = vi.hoisted(() => ({ force: false }));
vi.mock("@/server/woowa/locked", async (original) => {
  const real = await original<typeof import("@/server/woowa/locked")>();
  return { ...real, woowaSendUnlocked: (env: Parameters<typeof real.woowaSendUnlocked>[0]) => gate.force || real.woowaSendUnlocked(env) };
});

const T0 = new Date("2027-03-01T09:00:00+07:00");
const at = (day: number, hhmm: string) => new Date(`2027-03-${String(day).padStart(2, "0")}T${hhmm}:00+07:00`);
const INTERNAL = "+6281299900001";
const TOKEN_ACARA = "11111111-1111-4111-8111-111111111111";
const LIVE = { mode: "live", woowaSendEnabled: true, connectorsEnabled: true } as const;
const UNLOCKED_OFF = { mode: "live", woowaSendEnabled: false, connectorsEnabled: true } as const;
const TEST_ENV = { mode: "test", woowaSendEnabled: false, connectorsEnabled: false } as const;

let sc: ScalevCtx;
let pool: Pool;
let store: string;
let owner: AuthContext;
let ownerId: string;
let server: Server;
let baseUrl: string;
let reply: { status: number; body: unknown } = { status: 200, body: { msg_id: "WW-uji" } };
let calls: string[] = [];
let product: string;
let target: string;
let pipelineId: string;
let themeId: string;
let seq = 0;

const q1 = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []): Promise<T> => (await pool.query(sql, args)).rows[0] as T;
const rowsOf = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []): Promise<T[]> => (await pool.query(sql, args)).rows as T[];
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return e instanceof CrmError ? e.code : e instanceof Error ? e.message : "ERR";
  }
  return "OK";
};
const woowa = (now: Date) => new PgWoowaStore(pool, store, () => now);
const mock = () => new NotifapiTransport({ key: "KUNCI-TIRUAN", mode: "test", baseUrl, timeoutMs: 300, retryDelayMs: 1 });
const deps = (over: Partial<SwitchDeps> = {}): SwitchDeps => ({ pool, storeUuid: store, env: LIVE, transport: mock(), now: at(1, "10:00"), ...over });

async function contact(): Promise<string> {
  const n = ++seq;
  const id = (await q1<{ id: string }>("insert into contacts (store_id, external_id, display_name, first_seen) values ($1, $2, 'Contoh Kirim', $3) returning id", [store, `AA-${n}`, at(1, "08:00")])).id;
  const raw = `+62812888${String(n).padStart(5, "0")}`;
  const identity = await q1<{ id: string }>("insert into identities (contact_id, kind, namespace, lookup_hash, value_enc, verified_at) values ($1, 'phone', 'wa', $2, $3, $4) returning id", [id, createHmac("sha256", "aa").update(raw).digest("hex"), encryptValue(raw), at(1, "08:00")]);
  await pool.query("insert into consent_log (identity_id, purpose, status, source, proof_ref, recorded_at) values ($1, 'marketing', 'granted', 'uji', 'uji', $2)", [identity.id, at(1, "08:00")]);
  return id;
}

async function paidOrder(contactId: string, when: Date): Promise<string> {
  const ext = `AA-O${++seq}`;
  return withTx(async (tx) => {
    const o = await tx.query<{ id: string }>(
      `insert into orders (store_id, contact_id, external_id, ordered_at, order_status, payment_status, paid_at, goods_net, invoice_total)
       values ($1, $2, $3, $4, 'pending', 'paid', $4, 50000, 50000) returning id`,
      [store, contactId, ext, when],
    );
    await tx.query("insert into order_items (store_id, order_id, product_id, external_line, qty, line_net, unit_cost_snapshot) values ($1, $2, $3, 'L1', 1, 50000, 0)", [store, o.rows[0]!.id, product]);
    return o.rows[0]!.id;
  }, pool);
}

async function runAt(t: Date): Promise<void> {
  await pool.query("insert into crm_clock (store_id, virtual_now) values ($1, $2) on conflict (store_id) do update set virtual_now = excluded.virtual_now", [store, t]);
  await runTick(pool, store, t);
  await woowaTick(store, t);
}

/** Jalankan jam harian sampai tawaran Peta Produk dibuat (setelah perjalanan after-sales); pesannya belum diproses pengirim. */
async function runUntilOffer(contactId: string, fromDay: number, hhmm: string): Promise<Date> {
  for (let d = fromDay; d <= fromDay + 14; d++) {
    const t = at(d, hhmm);
    await pool.query("update crm_clock set virtual_now = $2 where store_id = $1", [store, t]);
    await runTick(pool, store, t);
    if ((await messagesOf(contactId)).some((m) => m.source === "peta")) return t;
    await woowaTick(store, t);
  }
  throw new Error("tawaran tidak dibuat");
}

const messagesOf = (contactId: string) => rowsOf<{ id: string; source: string; mode: string; status: string; hold_code: string | null; block_code: string | null; template_key: string }>(
  "select id, source, mode, status, hold_code, block_code, template_key from messages where contact_id = $1 order by source, created_at", [contactId]);

beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      calls.push(req.url!.slice(1));
      res.writeHead(reply.status, { "content-type": "application/json" });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  sc = await cloneSeeded();
  pool = sc.pool;
  useTestMode(sc.url);
  store = sc.demo.storeUuid;
  ownerId = (await q1<{ id: string }>("select id from users where login = 'owner@ngajigaes.test'")).id;
  const csId = (await q1<{ id: string }>("select id from users where login = 'cs@ngajigaes.test'")).id;
  owner = {
    user: { id: ownerId, login: "owner", name: "owner", initials: "XX", role: "owner", roles: ["owner"] }, role: "owner", storeId: "store-demo", storeUuid: store, grants: UNRESTRICTED,
    permissions: effectivePermissions("owner", isRestricted(UNRESTRICTED)), simulation: true, sessionId: null, mfaVerifiedAt: null,
  };
  const byName = async (name: string) => (await q1<{ id: string }>("select distinct p.id from products p join product_map m on m.product_id = p.id where m.store_id = $1 and p.name = $2", [store, name])).id;
  product = await byName("365 Hari Bersama Al-Qur’an");
  target = await byName("Istri Prioritas Allah");
  await pool.query("update pipelines set status = 'archived' where store_id = $1 and status in ('active', 'paused')", [store]);
  await pool.query("insert into crm_clock (store_id, virtual_now) values ($1, $2) on conflict (store_id) do update set virtual_now = excluded.virtual_now", [store, at(1, "08:00")]);
  const p = await createPipeline(owner, { name: "After-sales uji kirim", template: "aftersales_ebook", params: { source_product_id: product, assignee_id: csId } } as never);
  await activatePipeline(owner, p.id, { revision: 1 } as never, "aa-1");
  pipelineId = p.id;
  themeId = (await createTheme(owner, { name: "Tema uji kirim", description: "" })).id;
  const draft = async () => (await listMaps(owner, {})).themes.find((t) => t.id === themeId)!.draft!;
  await saveMapDraft(owner, themeId, { name: "Tema uji kirim", description: "", revision: (await draft()).revision, rungs: [{ source: product, target, kind: "upsell", delay_hours: 0, valid_hours: 240, priority: 1, template_key: "tawaran_upsell", active: true }] });
  await activateMap(owner, themeId, { revision: (await draft()).revision, reason: "uji" });
}, 120_000);

afterAll(async () => {
  await closePool();
  await sc.drop();
  await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => {
  gate.force = false;
  calls = [];
  reply = { status: 200, body: { msg_id: "WW-uji" } };
  delete (globalThis as { __ngWoowaGate?: unknown }).__ngWoowaGate;
});

describe("B7 jam kirim layanan di PostgreSQL", () => {
  it("bawaan: pesan layanan pukul 19.00 ditahan; setelah dipilih 21.00 terkirim (tiruan)", async () => {
    const a = await contact();
    await paidOrder(a, T0);
    await runAt(at(1, "19:00"));
    const before = (await messagesOf(a)).filter((m) => m.source === "flow");
    expect(before.length).toBeGreaterThan(0);
    expect(before[0]).toMatchObject({ mode: "simulation", status: "queued", hold_code: "OUTSIDE_WINDOW" });

    await api.putPolicy(owner, { service: { end_hour: 21, skip_daily_limit: true, max_reminders_per_event: 2 } });
    expect((await api.getPolicy(owner)).service).toMatchObject({ end_hour: 21, skip_daily_limit: true, max_reminders_per_event: 2 });
    const b = await contact();
    await paidOrder(b, at(1, "19:05"));
    await runAt(at(1, "19:10"));
    expect((await messagesOf(b)).find((m) => m.source === "flow")).toMatchObject({ status: "accepted" });
  });

  it("pengingat acara dihitung per token; batas harian mengabaikan pesan layanan bila dipilih", async () => {
    const c = await contact();
    const s = woowa(at(1, "10:00"));
    const base = { storeId: store, source: "flow" as const, sourceRef: TOKEN_ACARA, broadcastId: null, contactId: c, destKey: "dest-acara", purpose: "info" as const, mode: "simulation" as const, templateKey: "webinar_pengingat", templateVersion: 1, holds: 0, notBefore: at(1, "10:00"), expiresAt: null, context: {}, createdAt: at(1, "10:00"), updatedAt: at(1, "10:00") };
    expect(await s.insertMessages([{ ...base, dedupKey: "acara-1" }, { ...base, dedupKey: "acara-2" }] as never, at(1, "10:00"))).toBe(2);
    await pool.query("update messages set status = 'accepted', claimed_at = $1 where dedup_key = 'acara-1'", [at(1, "09:30")]);
    const second = (await q1<{ id: string }>("select id from messages where dedup_key = 'acara-2'")).id;
    const f = await s.withDestination("dest-acara", async (d) => d.loadSendFacts((await d.getMessage(second))!, at(1, "10:00")));
    expect(f).toMatchObject({ eventReminders: 1, sentAuto24h: 0, service: { endHour: 21, skipDailyLimit: true, maxRemindersPerEvent: 2 } });
    await pool.query("delete from messages where source_ref = $1", [TOKEN_ACARA]);
  });
});

describe("B9 saklar kirim nyata", () => {
  const flow = () => `pipeline:${pipelineId}`;

  it("tidak bisa nyala di demo/test, server terkunci, atau tanpa adaptor nyata; alur asing ditolak", async () => {
    expect(await code(setSwitch(deps({ env: TEST_ENV }), ownerId, { flow_key: flow(), on: true }))).toBe("LIVE_ONLY");
    expect(await code(setSwitch(deps({ env: UNLOCKED_OFF }), ownerId, { flow_key: flow(), on: true }))).toBe("SEND_DISABLED");
    expect(await code(setSwitch(deps({ transport: recordingTransport() }), ownerId, { flow_key: flow(), on: true }))).toBe("TRANSPORT_NOT_READY");
    expect(await code(testSend(deps({ env: TEST_ENV }), ownerId, { flow_key: flow(), number: INTERNAL }))).toBe("LIVE_ONLY");
    expect(await code(setSwitch(deps(), ownerId, { flow_key: "theme:00000000-0000-4000-8000-000000000000", on: true }))).toBe("NOT_FOUND");
    expect(await code(api.putSwitch(owner, { flow_key: flow(), on: true }))).toBe("LIVE_ONLY");
    expect(await api.liveStatus(owner)).toMatchObject({ available: false, unlocked: false, on: [] });
    expect(calls).toEqual([]);
  });

  it("wajib uji internal berhasil ke nomor tercatat; STOP dan jam kirim tetap berlaku saat uji", async () => {
    expect(await code(setSwitch(deps(), ownerId, { flow_key: flow(), on: true }))).toBe("TEST_REQUIRED");
    expect(await code(testSend(deps(), ownerId, { flow_key: flow(), number: INTERNAL }))).toBe("NOT_INTERNAL_NUMBER");
    await api.putPolicy(owner, { service: { end_hour: 18, skip_daily_limit: false, max_reminders_per_event: null }, internal_numbers: [INTERNAL] });
    expect(await code(testSend(deps({ now: at(1, "22:00") }), ownerId, { flow_key: flow(), number: INTERNAL }))).toBe("OUTSIDE_WINDOW");
    expect(calls).toEqual([]);

    reply = { status: 400, body: { error: "nomor" } };
    expect(await testSend(deps(), ownerId, { flow_key: flow(), number: INTERNAL })).toMatchObject({ ok: false });
    expect(await code(setSwitch(deps(), ownerId, { flow_key: flow(), on: true }))).toBe("TEST_REQUIRED");

    reply = { status: 200, body: { msg_id: "WW-uji" } };
    expect(await testSend(deps(), ownerId, { flow_key: flow(), number: "0812 9990 0001" })).toMatchObject({ ok: true, code: null });
    // uji satu alur tidak membuka alur lain
    expect(await code(setSwitch(deps(), ownerId, { flow_key: `theme:${themeId}`, on: true }))).toBe("TEST_REQUIRED");
    const logged = await rowsOf<{ dest_masked: string }>("select dest_masked from woowa_flow_tests");
    expect(JSON.stringify(logged)).not.toContain("81299900001");
    expect((await q1<{ n: string }>("select count(*)::text as n from audit_log where action = 'woowa.flow_test'")).n).toBe("2");
  });

  it("mati → simulation; nyala → production hanya bila server terbuka; dimatikan → antrean kembali simulation", async () => {
    for (const key of [`theme:${themeId}`, "postpurchase"]) expect((await testSend(deps(), ownerId, { flow_key: key, number: INTERNAL })).ok).toBe(true);
    for (const key of [flow(), `theme:${themeId}`, "postpurchase"]) await setSwitch(deps(), ownerId, { flow_key: key, on: true });
    expect((await switchStatus(pool, store)).on).toHaveLength(3);
    expect(await realSendMode(pool, store, flow(), LIVE)).toBe("production");
    // saklar tersimpan tetap tidak berlaku bila server terkunci
    expect(await realSendMode(pool, store, flow(), UNLOCKED_OFF)).toBe("simulation");
    expect(await realSendMode(pool, store, flow(), TEST_ENV)).toBe("simulation");

    gate.force = true; // jalur antrean sungguhan memakai env proses (test): anggap server terbuka
    const c = await contact();
    const order = await paidOrder(c, at(2, "19:00"));
    expect(await enqueuePostpurchase(pool, store, order, at(2, "19:00"))).toBe("queued");
    await runUntilOffer(c, 2, "19:05");
    const queued = await messagesOf(c);
    expect(new Set(queued.map((m) => m.source))).toEqual(new Set(["flow", "peta", "postpurchase"]));
    expect(queued.map((m) => m.mode)).toEqual(queued.map(() => "production"));
    const waiting = queued.filter((m) => m.status === "queued").map((m) => m.id);
    expect(queued.filter((m) => m.status === "queued").map((m) => m.source)).toContain("peta");

    for (const key of [flow(), `theme:${themeId}`, "postpurchase"]) expect((await setSwitch(deps(), ownerId, { flow_key: key, on: false })).reverted).toBeGreaterThan(0);
    // hanya yang masih antre yang dikembalikan
    expect((await messagesOf(c)).filter((m) => waiting.includes(m.id)).map((m) => m.mode)).toEqual(waiting.map(() => "simulation"));
    expect(await realSendMode(pool, store, flow(), LIVE)).toBe("simulation");
  });

  it("R-31: nomor kontak pelanggan (toko mana pun) ditolak sebagai nomor uji, juga bila jadi kontak sesudah disimpan", async () => {
    await contact();
    const customer = `+62812888${String(seq).padStart(5, "0")}`;
    const input = { service: { end_hour: 18 as const, skip_daily_limit: false, max_reminders_per_event: null } };
    expect(await code(api.putPolicy(owner, { ...input, internal_numbers: [customer] }))).toBe("NUMBER_IS_CONTACT");
    expect(await woowa(at(1, "10:00")).matchesContact([INTERNAL])).toBe(false);
    await woowa(at(1, "10:00")).setPolicy({ service: { endHour: 18, skipDailyLimit: false, maxRemindersPerEvent: null }, internalNumbers: [INTERNAL, customer] }, ownerId, at(1, "10:00"));
    calls = [];
    expect(await code(testSend(deps(), ownerId, { flow_key: "postpurchase", number: customer }))).toBe("NUMBER_IS_CONTACT");
    expect(calls).toEqual([]);
    await api.putPolicy(owner, { ...input, internal_numbers: [INTERNAL] });
  });

  it("R-30: saklar dimatikan saat pesan sedang dikirim lalu ditolak sementara: tidak dikirim lagi sebagai nyata", async () => {
    await testSend(deps(), ownerId, { flow_key: "postpurchase", number: INTERNAL });
    await setSwitch(deps(), ownerId, { flow_key: "postpurchase", on: true });
    gate.force = true;
    const c = await contact();
    const order = await paidOrder(c, at(15, "10:00"));
    await enqueuePostpurchase(pool, store, order, at(15, "10:00"));
    const s = woowa(at(15, "10:00"));
    const m = await q1<{ id: string; dest_key: string }>("select id, dest_key from messages where dedup_key = $1", [`postpurchase:${order}`]);
    await s.withDestination(m.dest_key, (d) => d.claimSending(m.id, at(15, "10:00")));
    await setSwitch(deps(), ownerId, { flow_key: "postpurchase", on: false });
    await s.markRetry(m.id, at(15, "10:00"), "TEMPORARY", at(15, "10:00"));
    expect(await s.withDestination(m.dest_key, (d) => d.claimSending(m.id, at(15, "10:01")))).toBeNull();
    expect(await q1("select status, mode from messages where id = $1", [m.id])).toEqual({ status: "queued", mode: "simulation" });
  });

  it("R-31: audit mencatat nomor uji dan tujuan uji, tersamarkan", async () => {
    const logged = await rowsOf<{ action: string; after_redacted: Record<string, unknown> }>("select action, after_redacted from audit_log where action in ('woowa.policy', 'woowa.flow_test')");
    expect(logged.find((r) => r.action === "woowa.flow_test")!.after_redacted.destination).toMatch(/^\+62 812-\*{4}-0001#[0-9a-f]{8}$/);
    expect(JSON.stringify(logged)).toMatch(/"test_numbers":\["\+62 812-\*{4}-0001#/);
    expect(JSON.stringify(logged)).not.toContain("81299900001");
  });

  it("mode nyata tidak pernah memakai tautan contoh: pesan bertautan diblokir", async () => {
    gate.force = false;
    await testSend(deps(), ownerId, { flow_key: `theme:${themeId}`, number: INTERNAL });
    await setSwitch(deps(), ownerId, { flow_key: `theme:${themeId}`, on: true });
    gate.force = true;
    const c = await contact();
    await paidOrder(c, at(16, "10:00"));
    recordingTransport().reset();
    await woowaTick(store, await runUntilOffer(c, 16, "10:05"));
    const peta = (await messagesOf(c)).find((m) => m.source === "peta")!;
    expect(peta).toMatchObject({ mode: "production" });
    expect(peta).toMatchObject({ status: "blocked", block_code: "LINK_INVALID" });
    const key = (await q1<{ dedup_key: string }>("select dedup_key from messages where contact_id = $1 and source = 'peta'", [c])).dedup_key;
    expect(recordingTransport().sends.map((x) => x.request.idempotencyKey)).not.toContain(key);
    await setSwitch(deps(), ownerId, { flow_key: `theme:${themeId}`, on: false });
  });
});

describe("R-80: batalkan alur dan arsipkan tema", () => {
  it("pesan yang sudah antre ikut diblokir", async () => {
    const c = await contact();
    await paidOrder(c, at(20, "19:00"));
    await runUntilOffer(c, 20, "19:05");
    const queued = async () => (await messagesOf(c)).filter((m) => m.status === "queued").map((m) => m.source);
    expect(new Set(await queued())).toEqual(new Set(["flow", "peta"]));
    await archiveMap(owner, themeId, "uji");
    expect(new Set(await queued())).toEqual(new Set(["flow"]));
    await cancelPipeline(owner, pipelineId, "uji");
    expect(await queued()).toEqual([]);
    expect((await messagesOf(c)).filter((m) => m.status === "blocked").map((m) => m.block_code)).toEqual(expect.arrayContaining(["OFFER_CLOSED", "PIPELINE_CANCELLED"]));
  });
});

describe("pesan unknown di PostgreSQL", () => {
  async function unknown(dedup: string, providerRef: string | null): Promise<string> {
    const c = await contact();
    const s = woowa(at(31, "10:00"));
    await s.insertMessages([{ storeId: store, source: "postpurchase", sourceRef: dedup, broadcastId: null, contactId: c, destKey: dedup, purpose: "post_purchase", mode: "production", templateKey: "pascabeli_terima_kasih", templateVersion: 1, dedupKey: dedup, notBefore: at(31, "10:00"), expiresAt: null, context: {} }] as never, at(31, "10:00"));
    const id = (await q1<{ id: string }>("select id from messages where dedup_key = $1", [dedup])).id;
    await pool.query("update messages set status = 'sending', claimed_at = $2 where id = $1", [id, at(31, "10:00")]);
    await s.markUnknown(id, "TIMEOUT_UNKNOWN", at(31, "10:00"), providerRef);
    return id;
  }
  const row = (id: string) => q1<{ status: string; resolution: string | null; block_code: string | null }>("select status, resolution, block_code from messages where id = $1", [id]);

  it("balasan kirim yang meragukan tetapi menyebut msg_id: hasil tetap tidak diketahui, msg_id dibawa untuk ditanyakan", async () => {
    reply = { status: 200, body: { success: false, msg_id: "WW-ragu" } };
    const r = await mock().send({ idempotencyKey: "aa-ragu", to: INTERNAL, text: "uji", template: { key: "pascabeli_terima_kasih", version: 1 } });
    expect(r).toEqual({ kind: "timeout", providerRef: "WW-ragu" });
  });

  it("msg_id yang tersimpan diselesaikan otomatis oleh pemeriksaan status, tanpa kirim", async () => {
    const id = await unknown("aa-auto", "WW-terlambat");
    reply = { status: 200, body: { status: "delivered" } };
    await reconcileSent(pool, woowa(at(31, "11:00")), mock(), at(31, "11:00"));
    expect((await row(id)).status).toBe("delivered");
    expect(calls).not.toContain("async_send_message");
  });

  it("R-29: bukti dan alasan tidak masuk audit dan hilang saat data pelanggan dihapus", async () => {
    const id = await unknown("aa-hapus", null);
    await api.resolve(owner, id, { outcome: "sent", evidence: "dibalas Bu Contoh Rahasia", reason: "Bu Contoh Rahasia sudah membalas" });
    const note = () => q1<{ resolution_note: string | null; contact_id: string }>("select resolution_note, contact_id from messages where id = $1", [id]);
    const before = await note();
    expect(before.resolution_note).toContain("Contoh Rahasia");
    expect(JSON.stringify(await rowsOf("select after_redacted, reason from audit_log where entity_id = $1", [id]))).not.toContain("Rahasia");
    await requestDataChange(owner, { kind: "erase", contact_id: before.contact_id, reason: "permintaan hapus" } as never);
    expect((await note()).resolution_note).toBeNull();
  });

  it("putusan pemilik dan 'biarkan tidak pasti' tersimpan; daftar tersamarkan; recover lanjut", async () => {
    const sent = await unknown("aa-sent", null);
    const notSent = await unknown("aa-not", null);
    const left = await unknown("aa-left", null);
    const list = await api.unresolved(owner);
    expect(list.items.map((i) => i.id)).toEqual(expect.arrayContaining([sent, notSent, left]));
    expect(JSON.stringify(list)).not.toMatch(/\+62812888\d{5}/);

    await api.resolve(owner, sent, { outcome: "sent", evidence: "centang dua di WhatsApp", reason: "sudah dicek" });
    await api.resolve(owner, notSent, { outcome: "not_sent", evidence: "", reason: "tidak ada di WhatsApp" });
    expect(await row(sent)).toMatchObject({ status: "accepted", resolution: "owner_sent" });
    expect(await row(notSent)).toMatchObject({ status: "failed", resolution: "owner_not_sent", block_code: "OWNER_NOT_SENT" });

    await api.stop(owner, { reason: "uji pemulihan" });
    const base = { reason: "aman", confirm_payments: true as const, confirm_optouts: true as const };
    expect(await code(api.recoverSending(owner, { ...base, confirm_sent: true, accept_unknown: false }))).toBe("UNRESOLVED_MESSAGES");
    expect((await api.recoverSending(owner, { ...base, confirm_sent: false, accept_unknown: true })).left_unknown).toBeGreaterThanOrEqual(1);
    expect(await row(left)).toMatchObject({ status: "unknown", resolution: "left_unknown" });
    expect((await api.unresolved(owner)).items.find((i) => i.id === left)).toMatchObject({ left: true, can_resolve: true });
    expect((await q1<{ n: string }>("select count(*)::text as n from audit_log where action = 'woowa.resolve_unknown'")).n).toBe("3");
  });
});

describe("celah rendah R-33..R-35", () => {
  const queue = async (dedup: string, contactId: string, source: "flow" | "broadcast", created: Date) => {
    const bc = source === "broadcast" ? (await q1<{ id: string }>("insert into broadcasts (store_id, name, mode, template_key, template_version, created_by) values ($1, 'Uji basi', 'production', 'promo_umum', 1, $2) returning id", [store, ownerId])).id : null;
    return (await q1<{ id: string }>(
      `insert into messages (store_id, source, source_ref, broadcast_id, contact_id, dest_key, purpose, mode, template_key, template_version, dedup_key, not_before, created_at)
       values ($1, $2, $3, $4, $5, $3, 'info', 'production', 'webinar_pengingat', 1, $3, $6, $6) returning id`,
      [store, source, dedup, bc, contactId, created],
    )).id;
  };
  const state = (id: string) => q1<{ status: string; mode: string; provider_ref: string | null }>("select status, mode, provider_ref from messages where id = $1", [id]);

  it("R-33: hapus data mengosongkan ID penyedia di pesan, bukti dan uji kirim, apa pun bentuknya", async () => {
    const c = await contact();
    const raw = `+62812888${String(seq).padStart(5, "0")}`;
    const ref = `true_${raw.slice(1)}@c.us_ABC`;
    const id = await queue("r33", c, "flow", at(16, "09:00"));
    await pool.query("update messages set status = 'accepted', provider_ref = $2 where id = $1", [id, ref]);
    const s = woowa(at(16, "09:05"));
    await s.recordProviderEvent({ eventKey: `status:${ref}:delivered`, kind: "delivered", providerRef: ref, occurredAt: at(16, "09:05") }, at(16, "09:05"));
    await pool.query("insert into woowa_flow_tests (store_id, flow_key, template_key, dest_masked, ok, provider_ref) values ($1, 'postpurchase', 'x', $2, true, $3)", [store, maskPhone(raw), ref]);
    await woowa(at(16, "09:00")).setPolicy({ service: { endHour: 18, skipDailyLimit: false, maxRemindersPerEvent: null }, internalNumbers: [INTERNAL, raw] }, ownerId, at(16, "09:00"));

    await requestDataChange(owner, { kind: "erase", contact_id: c, reason: "permintaan hapus" } as never);

    const dump = JSON.stringify(await rowsOf("select provider_ref, event_key from message_events where message_id = $1 union all select provider_ref, dedup_key from messages where id = $1 union all select provider_ref, code from woowa_flow_tests where provider_ref = $2", [id, ref]));
    expect(dump).not.toContain(raw.slice(1));
    expect((await woowa(at(16, "09:00")).getPolicy()).internalNumbers).toEqual([INTERNAL]);
    // Jawaban yang datang belakangan (pesan sedang dikirim saat dihapus) tidak menulis ID-nya lagi.
    await pool.query("update messages set provider_ref = $2 where id = $1", [id, ref]);
    await s.recordProviderEvent({ eventKey: `cb:${ref}:read`, kind: "read", providerRef: ref, idempotencyKey: "r33", occurredAt: at(16, "09:10") }, at(16, "09:10"));
    expect((await state(id)).provider_ref).toBeNull();
    expect(JSON.stringify(await rowsOf("select provider_ref, event_key from message_events where message_id = $1", [id]))).not.toContain(raw.slice(1));
    // Bukti tetap append-only bagi aplikasi.
    await expect(pool.query("update message_events set provider_ref = 'x' where message_id = $1", [id])).rejects.toThrow(/permission denied/);
    await expect(sc.admin.query("update message_events set provider_ref = 'x' where message_id = $1", [id])).rejects.toThrow(/append-only/);
  });

  it("R-34: nomor uji internal tidak tersimpan polos", async () => {
    await api.putPolicy(owner, { service: { end_hour: 18, skip_daily_limit: false, max_reminders_per_event: null }, internal_numbers: [INTERNAL] });
    const stored = (await q1<{ config: string }>("select config::text as config from woowa_policy where store_id = $1", [store])).config;
    expect(stored).not.toContain(INTERNAL.slice(1));
    expect((await woowa(at(16, "10:00")).getPolicy()).internalNumbers).toEqual([INTERNAL]);
  });

  it("R-35: Buka kembali menolak antrean nyata lama sampai pemilik memilih", async () => {
    const c = await contact();
    const now = (await q1<{ t: Date }>("select virtual_now as t from crm_clock where store_id = $1", [store])).t;
    const old = new Date(now.getTime() - 16 * 60_000);
    const flowId = await queue("r35-flow", c, "flow", old);
    const freshId = await queue("r35-baru", c, "flow", now);
    const base = { reason: "aman", confirm_payments: true as const, confirm_optouts: true as const, confirm_sent: true, accept_unknown: true };
    await pool.query("update woowa_live_switch set enabled = false where store_id = $1", [store]);
    await api.stop(owner, { reason: "uji antrean" });
    // Tanpa saklar menyala, antrean alur lama tidak meminta pilihan.
    expect(await api.recoverSending(owner, base)).toMatchObject({ halted: false });
    const bcId = await queue("r35-bc", c, "broadcast", old);
    await pool.query("insert into woowa_live_switch (store_id, flow_key, enabled) values ($1, 'postpurchase', true) on conflict (store_id, flow_key) do update set enabled = true", [store]);
    await api.stop(owner, { reason: "uji antrean" });
    expect(await code(api.recoverSending(owner, base))).toBe("STALE_QUEUE");
    expect((await api.status(owner)).halted).toBe(true);
    expect(await api.recoverSending(owner, { ...base, stale_queue: "simulate" })).toMatchObject({ halted: false });
    expect(await state(flowId)).toMatchObject({ status: "queued", mode: "simulation" });
    expect(await state(bcId)).toMatchObject({ status: "cancelled" });
    expect(await state(freshId)).toMatchObject({ status: "queued", mode: "production" });
    const audit = await q1<{ after_redacted: unknown }>("select after_redacted from audit_log where action = 'woowa.recover' and after_redacted::text like '%simulate%'");
    expect(audit).toBeTruthy();

    const keep = await queue("r35-kirim", c, "flow", old);
    await api.stop(owner, { reason: "uji antrean" });
    await api.recoverSending(owner, { ...base, stale_queue: "send" });
    expect(await state(keep)).toMatchObject({ status: "queued", mode: "production" });
  });

  it("R-35: broadcast basi ditahan walau tidak ada saklar menyala; bawaan dibatalkan", async () => {
    await pool.query("update woowa_live_switch set enabled = false where store_id = $1", [store]);
    await pool.query("update messages set status = 'cancelled', block_code = 'UJI' where store_id = $1 and status = 'queued'", [store]);
    const c = await contact();
    const now = (await q1<{ t: Date }>("select virtual_now as t from crm_clock where store_id = $1", [store])).t;
    const old = new Date(now.getTime() - 16 * 60_000);
    const bcId = await queue("r35-tanpa-saklar", c, "broadcast", old);
    const flowId = await queue("r35-alur-tanpa-saklar", c, "flow", old);
    const base = { reason: "aman", confirm_payments: true as const, confirm_optouts: true as const, confirm_sent: true, accept_unknown: true };
    await api.stop(owner, { reason: "uji antrean" });
    expect(await code(api.recoverSending(owner, base))).toBe("STALE_QUEUE");
    await api.recoverSending(owner, { ...base, stale_queue: "simulate" });
    expect(await state(bcId)).toMatchObject({ status: "cancelled" });
    expect(await state(flowId)).toMatchObject({ status: "queued", mode: "production" });
  });

  it("R-39: nomor uji broadcast terenkripsi dan dibuang saat data pemiliknya dihapus, juga bila sudah terjadwal", async () => {
    const c = await contact();
    const raw = `+62812888${String(seq).padStart(5, "0")}`;
    const s = woowa(at(16, "10:00"));
    const b = await s.insertBroadcast({ name: "Uji nomor", mode: "internal_test", templateKey: "promo_umum", templateVersion: 1, segment: { bought_product_ids: [], target_product_id: null, paid_within_days: null }, linkUrl: null, linkExpiresAt: null, internalNumbers: [INTERNAL, raw], expiresAt: null, createdBy: ownerId } as never, at(16, "10:00"));
    const stored = async () => (await q1<{ v: string }>("select internal_numbers::text as v from broadcasts where id = $1", [b.id])).v;
    expect(await stored()).not.toContain(raw.slice(1));
    expect(await stored()).not.toContain(INTERNAL.slice(1));
    expect((await s.getBroadcast(b.id))!.internalNumbers).toEqual([INTERNAL, raw]);
    await pool.query("update broadcasts set status = 'scheduled', approved_by = $2, approved_version = version, audience_frozen_at = now() where id = $1", [b.id, ownerId]);
    await requestDataChange(owner, { kind: "erase", contact_id: c, reason: "permintaan hapus" } as never);
    expect((await s.getBroadcast(b.id))!.internalNumbers).toEqual([INTERNAL]);
    // Sesudah terjadwal, nomor tetap tidak bisa ditambah atau diganti.
    await expect(pool.query("update broadcasts set internal_numbers = internal_numbers || array['baru'] where id = $1", [b.id])).rejects.toThrow(/tidak dapat diubah/);
  });
});
