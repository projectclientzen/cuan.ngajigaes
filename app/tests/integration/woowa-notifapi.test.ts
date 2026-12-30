// Adaptor notifapi terhadap server HTTP tiruan di 127.0.0.1 dengan penyimpanan PostgreSQL, dan webhook masuk WooWa.
// Tidak ada permintaan ke host luar: konstruktor mode test hanya menerima loopback.
import { createHmac, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closePool } from "@/server/db/pool";
import { recover } from "@/server/woowa/broadcasts";
import { dispatchDue, dispatchMessage } from "@/server/woowa/controller";
import { testSend } from "@/server/woowa/live-switch";
import { encryptValue, phoneDestKey } from "@/server/woowa/identity";
import { NotifapiTransport } from "@/server/woowa/notifapi";
import { PgWoowaStore } from "@/server/woowa/pg";
import { enqueuePostpurchase } from "@/server/woowa/pg-outbound";
import { reconcileReport, reconcileSent } from "@/server/woowa/reconcile";
import { useTestMode } from "./auth-helpers";
import { cloneSeeded, type ScalevCtx } from "./scalev-helpers";

const KEY = "KUNCI-TIRUAN-TIDAK-NYATA";
const TOKEN = "t".repeat(40);
const OLD_TOKEN = "u".repeat(40);
const T0 = new Date("2027-03-01T10:00:00+07:00");

type Mock = { status: number; body?: unknown; delayMs?: number };
let server: Server;
let baseUrl: string;
let calls: { method: string; path: string; body: Record<string, string> }[] = [];
let replies: Record<string, Mock[]> = {};
const on = (path: string, ...m: Mock[]) => (replies[path] = m);
const sent = (path: string) => calls.filter((c) => c.path === path);

let sc: ScalevCtx;
let pool: Pool;
let storeA: string;
let contacts: string[];
let logs: string[] = [];

const api = () => new NotifapiTransport({ key: KEY, mode: "test", baseUrl, timeoutMs: 300, retryDelayMs: 1 });
const store = () => new PgWoowaStore(pool, storeA, () => T0);
const deps = () => ({ store: store(), transport: api(), sendEnabled: true });
const phoneAt = (i: number) => `+62813770000${String(i).padStart(2, "0")}`;

/** Pesan pascapembelian produksi untuk kontak ke-i. */
async function message(i: number, mode = "production"): Promise<string> {
  const o = await pool.query<{ id: string }>(
    `insert into orders (store_id, contact_id, external_id, ordered_at, order_status, payment_status, paid_at, goods_net, invoice_total)
     values ($1, $2, $3, $4, 'pending', 'paid', $4, 50000, 50000) returning id`,
    [storeA, contacts[i], `NA-${randomUUID()}`, new Date(T0.getTime() - 3_600_000)],
  );
  await enqueuePostpurchase(pool, storeA, o.rows[0]!.id, T0);
  const m = await pool.query<{ id: string }>("update messages set mode = $2 where dedup_key = $1 returning id", [`postpurchase:${o.rows[0]!.id}`, mode]);
  return m.rows[0]!.id;
}
const state = async (id: string) => (await pool.query("select status, hold_code, block_code, provider_ref, attempts from messages where id = $1", [id])).rows[0];

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const path = req.url!.slice(1);
      calls.push({ method: req.method!, path, body: JSON.parse(raw) });
      const queue = replies[path] ?? [{ status: 200, body: {} }];
      const m = queue.length > 1 ? queue.shift()! : queue[0]!;
      setTimeout(() => {
        res.writeHead(m.status, { "content-type": "application/json" });
        res.end(typeof m.body === "string" ? m.body : JSON.stringify(m.body ?? {}));
      }, m.delayMs ?? 0);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  sc = await cloneSeeded();
  pool = sc.pool;
  useTestMode(sc.url);
  storeA = sc.demo.storeUuid;
  contacts = (await pool.query<{ id: string }>("select id from contacts where store_id = $1 order by id limit 12", [storeA])).rows.map((r) => r.id);
  for (const [i, id] of contacts.entries()) {
    await pool.query("update identities set verified_at = null where contact_id = $1 and kind = 'phone'", [id]);
    await pool.query("insert into identities (contact_id, kind, namespace, lookup_hash, value_enc, verified_at) values ($1, 'phone', 'wa', $2, $3, $4)", [id, createHmac("sha256", "na").update(phoneAt(i)).digest("hex"), encryptValue(phoneAt(i)), T0]);
  }
});

beforeEach(async () => {
  calls = [];
  replies = {};
  logs = [];
  delete (globalThis as { __ngWoowaGate?: unknown }).__ngWoowaGate;
  vi.restoreAllMocks();
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation((...a) => void logs.push(a.map(String).join(" ")));
  await sc.admin.query("truncate message_attempts, message_events, messages, broadcast_recipients, broadcasts, message_blocks, woowa_sender, woowa_inbound cascade");
});

afterAll(async () => {
  server.closeAllConnections();
  server.close();
  await closePool();
  await sc.drop();
});

describe("kirim lewat server tiruan", () => {
  it("diterima: kunci di body, nomor 62 tanpa plus, msg_id tersimpan", async () => {
    on("async_send_message", { status: 200, body: { data: { msg_id: "WW-1" } } });
    const id = await message(0);
    expect(await dispatchMessage(deps(), id)).toMatchObject({ result: "sent" });
    expect(await state(id)).toMatchObject({ status: "accepted", provider_ref: "WW-1" });
    expect(sent("async_send_message")[0]!.body).toMatchObject({ key: KEY, phone_no: phoneAt(0).slice(1) });
    expect(sent("check_number")).toHaveLength(1);
  });

  it("pesan bermode simulasi tidak pernah keluar", async () => {
    const id = await message(1, "simulation");
    expect(await dispatchMessage(deps(), id)).toMatchObject({ result: "held", code: "SIMULATION_ONLY" });
    expect(calls).toHaveLength(0);
  });

  it.each([
    ["respons tak dikenal", { status: 200, body: { status: "success" } }],
    ["teks biasa", { status: 200, body: "OK" }],
    ["5xx", { status: 502 }],
    ["timeout", { status: 200, body: { msg_id: "terlambat" }, delayMs: 600 }],
  ] as const)("%s: unknown ditahan, satu permintaan kirim saja", async (_n, mock) => {
    on("async_send_message", mock);
    const id = await message(2);
    expect(await dispatchMessage(deps(), id)).toMatchObject({ result: "unknown" });
    await dispatchDue(deps());
    expect(await state(id)).toMatchObject({ status: "unknown", attempts: 1, provider_ref: null });
    expect(sent("async_send_message")).toHaveLength(1);
  });

  it("4xx isi permintaan (400): gagal tanpa pengulangan", async () => {
    on("async_send_message", { status: 400, body: { error: "nomor" } });
    const id = await message(3);
    expect(await dispatchMessage(deps(), id)).toMatchObject({ result: "failed" });
    expect(sent("async_send_message")).toHaveLength(1);
  });

  const sender = () => store().getSender();
  const statuses = async (ids: string[]) => Promise.all(ids.map(async (id) => (await state(id)).status));
  const messages = async (n: number) => {
    const list = [];
    for (let i = 0; i < n; i++) list.push(await message(i));
    return list;
  };

  it.each([
    ["401", { status: 401 }],
    ["403", { status: 403 }],
    ["400 berisi invalid key", { status: 400, body: { message: "invalid key" } }],
  ] as const)("%s tiga kali beruntun: henti darurat otomatis, tidak ada pesan gagal, pulih hanya manual", async (_n, mock) => {
    on("async_send_message", mock);
    const list = await messages(5);
    await dispatchDue(deps());
    await dispatchDue(deps());
    expect(sent("async_send_message")).toHaveLength(3);
    expect(await statuses(list)).toEqual(["queued", "queued", "queued", "queued", "queued"]);
    expect(await sender()).toMatchObject({ halted: true, haltedBy: null, reason: expect.stringContaining("Otomatis: WooWa menolak kunci") });
    expect((await pool.query("select 1 from audit_log where action = 'woowa.auto_stop' and store_id = $1", [storeA])).rowCount).toBeGreaterThan(0);

    // Kunci sudah dibetulkan: tanpa pemulihan manual tetap tidak ada yang keluar.
    on("async_send_message", { status: 200, body: { msg_id: "WW-pulih" } });
    const later = { store: new PgWoowaStore(pool, storeA, () => new Date(T0.getTime() + 2 * 3_600_000)), transport: api(), sendEnabled: true };
    await dispatchDue(later);
    expect(sent("async_send_message")).toHaveLength(3);
    await recover(later, { id: "owner", can: () => true }, { reason: "kunci sudah diganti", confirm_payments: true, confirm_optouts: true, confirm_sent: true });
    const after = { ...later, store: new PgWoowaStore(pool, storeA, () => new Date(T0.getTime() + 4 * 3_600_000)) };
    await dispatchDue(after);
    expect((await statuses(list)).filter((s) => s === "accepted").length).toBeGreaterThan(0);
  });

  it("R-28: penolakan pemutus tidak menambah attempts; yang ke-5 pada pesan yang sama menggagalkannya", async () => {
    on("async_send_message", { status: 429 });
    const id = await message(0);
    const round = async (i: number) => {
      delete (globalThis as { __ngWoowaGate?: unknown }).__ngWoowaGate; // jeda 15 menit sudah lewat
      await dispatchDue({ store: new PgWoowaStore(pool, storeA, () => new Date(T0.getTime() + i * 20 * 60_000)), transport: api(), sendEnabled: true });
    };
    for (let i = 0; i < 4; i++) await round(i);
    expect(await state(id)).toMatchObject({ status: "queued", attempts: 0 });
    await round(4);
    expect(await state(id)).toMatchObject({ status: "failed", block_code: "GATE_EXHAUSTED", attempts: 0 });
    await round(5);
    expect(sent("async_send_message")).toHaveLength(5);
  });

  it("penolakan kunci yang diselingi hasil lain tidak menghentikan pengirim", async () => {
    const no = { status: 401 };
    on("async_send_message", no, no, { status: 400, body: { error: "nomor" } }, no, no, { status: 200, body: { msg_id: "WW" } });
    await messages(6);
    await dispatchDue(deps());
    expect(sent("async_send_message")).toHaveLength(6);
    expect(await sender()).toMatchObject({ halted: false });
  });

  it.each([404, 429])("%s: jeda sementara tanpa henti darurat, antrean berhenti memanggil", async (status) => {
    on("async_send_message", { status });
    const a = await message(3);
    const b = await message(4);
    await dispatchDue(deps());
    await dispatchDue(deps());
    for (const id of [a, b]) expect(await state(id)).toMatchObject({ status: "queued", block_code: null });
    expect(sent("async_send_message")).toHaveLength(1);
    expect(await sender()).toMatchObject({ halted: false });
  });

  it("tiga respons tak dikenal beruntun membuka pemutus: sisa antrean tidak ikut menjadi unknown", async () => {
    on("async_send_message", { status: 200, body: {} });
    const list = [];
    for (let i = 0; i < 5; i++) list.push(await message(i));
    await dispatchDue(deps());
    const statuses = await Promise.all(list.map(async (id) => (await state(id)).status));
    expect(statuses.sort()).toEqual(["queued", "queued", "unknown", "unknown", "unknown"]);
    expect(sent("async_send_message")).toHaveLength(3);
  });

  it("nomor jelas tidak terdaftar: tidak dikirim", async () => {
    on("check_number", { status: 200, body: { exists: false } });
    const id = await message(4);
    expect(await dispatchMessage(deps(), id)).toMatchObject({ result: "failed" });
    expect(sent("async_send_message")).toHaveLength(0);
  });

  it("server tidak bisa dihubungi: pasti belum terkirim, dijadwalkan ulang", async () => {
    const id = await message(5);
    const tmp = createServer();
    await new Promise<void>((r) => tmp.listen(0, "127.0.0.1", r));
    const closed = `http://127.0.0.1:${(tmp.address() as AddressInfo).port}`;
    await new Promise((r) => tmp.close(r));
    const down = new NotifapiTransport({ key: KEY, mode: "test", baseUrl: closed, retryDelayMs: 1 });
    expect(await dispatchMessage({ store: store(), transport: down, sendEnabled: true }, id)).toMatchObject({ result: "retry", code: "NETWORK" });
    expect(await state(id)).toMatchObject({ status: "queued" });
  });

  it("endpoint baca diulang saat 5xx (terbatas), tidak saat 4xx", async () => {
    on("status_msg_id", { status: 500 }, { status: 503 }, { status: 200, body: { status: "read" } });
    expect(await api().status("x")).toBe("read");
    expect(sent("status_msg_id")).toHaveLength(3);
    calls = [];
    on("status_msg_id", { status: 500 });
    expect(await api().status("x")).toBeNull();
    expect(sent("status_msg_id")).toHaveLength(3);
    calls = [];
    on("qr_status", { status: 403 });
    expect(await api().health()).toBe("gagal");
    expect(sent("qr_status")).toHaveLength(1);
  });

  it("log tidak memuat kunci, nomor penuh atau isi respons", async () => {
    on("async_send_message", { status: 200, body: { rahasia: phoneAt(6) } });
    await dispatchMessage(deps(), await message(6));
    on("check_number", { status: 400, body: { key: KEY } });
    await api().checkNumber(phoneAt(6));
    const all = logs.join("\n");
    expect(all).toContain("check_number client 400");
    expect(all).not.toContain(KEY);
    expect(all).not.toContain(phoneAt(6).slice(1));
    expect(all).not.toContain("rahasia");
  });
});

describe("kontrak permintaan sesuai collection.json", () => {
  it("URL, metode dan nama field body tiap endpoint yang dipakai", async () => {
    const t = api();
    await t.send({ idempotencyKey: "k", to: phoneAt(0), text: "halo", template: { key: "x", version: 1 } });
    await t.status("M-1");
    await t.report("today");
    await t.health();
    expect(calls.map((c) => [c.method, c.path, Object.keys(c.body).sort().join(",")])).toEqual([
      ["POST", "check_number", "key,phone_no"],
      ["POST", "async_send_message", "key,message,phone_no"],
      ["POST", "status_msg_id", "key,msg_id"],
      ["POST", "report_json", "key,time_choose"],
      ["POST", "qr_status", "key"],
    ]);
  });
});

describe("putaran worker dengan adaptor nyata", () => {
  it("paling banyak 5 kiriman per putaran dan pesan unknown tidak dihitung sebagai kerja (worker bisa tidur)", async () => {
    // Dua unknown lalu berhasil, dua kali: tidak pernah tiga beruntun, jadi pemutus tidak ikut campur.
    const u = { status: 200, body: {} };
    const ok = { status: 200, body: { msg_id: "WW" } };
    on("async_send_message", u, u, ok, u, u, ok);
    for (let i = 0; i < 7; i++) await message(i);
    vi.resetModules();
    vi.doMock("@/server/woowa/index", async () => {
      // Kelas dari modul yang baru dimuat, supaya `instanceof` di tick.ts berlaku.
      const fresh = await import("@/server/woowa/notifapi");
      return { selectTransport: () => new fresh.NotifapiTransport({ key: KEY, mode: "test", baseUrl }), woowaSendUnlocked: () => true };
    });
    const { woowaTick } = await import("@/server/woowa/tick");
    const rounds = [];
    for (let i = 0; i < 3; i++) rounds.push(await woowaTick(storeA, new Date(T0.getTime() + i * 5 * 60_000)));
    vi.doUnmock("@/server/woowa/index");
    await (await import("@/server/db/pool")).closePool();
    expect(rounds.map((r) => [r.sent, r.unknown, r.checked])).toEqual([[1, 4, 0], [2, 0, 0], [0, 0, 0]]);
    expect((await pool.query("select 1 from jobs where kind = 'woowa.report' and store_id = $1", [storeA])).rowCount).toBe(1);
  });
});

describe("perangkat terputus", () => {
  const tick = async (at: Date) => {
    vi.resetModules();
    vi.doMock("@/server/woowa/index", async () => {
      const fresh = await import("@/server/woowa/notifapi");
      return { selectTransport: () => new fresh.NotifapiTransport({ key: KEY, mode: "test", baseUrl }), woowaSendUnlocked: () => true };
    });
    const { woowaTick } = await import("@/server/woowa/tick");
    const r = await woowaTick(storeA, at);
    vi.doUnmock("@/server/woowa/index");
    await (await import("@/server/db/pool")).closePool();
    return r;
  };

  it("qr_status jelas terputus: henti darurat sebelum ada kiriman", async () => {
    on("qr_status", { status: 200, body: { data: { status: "disconnected" } } });
    const id = await message(0);
    expect(await tick(T0)).toMatchObject({ sent: 0 });
    expect(sent("async_send_message")).toHaveLength(0);
    expect(await state(id)).toMatchObject({ status: "queued" });
    expect(await store().getSender()).toMatchObject({ halted: true, reason: expect.stringContaining("perangkat WooWa terputus") });
  });

  it("qr_status gagal atau tidak dikenal bukan bukti terputus", async () => {
    on("qr_status", { status: 500 });
    on("async_send_message", { status: 200, body: { msg_id: "WW" } });
    await message(1);
    expect(await tick(T0)).toMatchObject({ sent: 1 });
    expect(await store().getSender()).toMatchObject({ halted: false });
  });
});

describe("rekonsiliasi status", () => {
  it("status_msg_id menaikkan pesan diterima menjadi dibaca, tidak ditanya lagi sebelum jeda; report_json hanya untuk pesan kita", async () => {
    on("async_send_message", { status: 200, body: { msg_id: "WW-7" } }, { status: 200, body: { msg_id: "WW-8" } });
    const a = await message(7);
    const b = await message(8);
    await dispatchMessage(deps(), a);
    await dispatchMessage(deps(), b);
    on("status_msg_id", { status: 200, body: { status: "read" } }, { status: 200, body: { apa: 1 } });
    expect(await reconcileSent(pool, store(), api(), T0)).toEqual({ checked: 2, updated: 1 });
    expect(await reconcileSent(pool, store(), api(), T0)).toEqual({ checked: 0, updated: 0 });
    expect([(await state(a)).status, (await state(b)).status].sort()).toEqual(["accepted", "read"]);
    on("report_json", { status: 200, body: { data: [{ msg_id: "WW-8", status: "delivered" }, { msg_id: "MANUAL", status: "read" }] } });
    expect(await reconcileReport(pool, store(), api(), T0)).toEqual({ items: 2, matched: 1 });
    expect((await pool.query("select 1 from message_events where provider_ref = 'MANUAL'")).rowCount).toBe(0);
  });
});

describe("webhook masuk", () => {
  const post = async (body: unknown, token = TOKEN) => {
    const { POST } = await import("@/app/api/webhooks/woowa/[token]/route");
    const r = await POST(new Request("http://localhost/api/webhooks/woowa/x", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }), { params: Promise.resolve({ token }) });
    return { status: r.status, body: (await r.json()) as { status: string } };
  };
  const count = async (sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rowCount;
  const contactCount = () => count("select 1 from contacts");

  let storeB: string;
  beforeAll(async () => {
    const stores = (await pool.query<{ id: string; code: string }>("select id, code from stores where status = 'active'")).rows;
    process.env.WOOWA_WEBHOOK_STORE = stores.find((s) => s.id === storeA)!.code;
    storeB = stores.find((s) => s.id !== storeA)!.id;
    process.env.WOOWA_WEBHOOK_TOKEN = TOKEN;
    process.env.WOOWA_WEBHOOK_TOKEN_PREVIOUS = OLD_TOKEN;
  });
  afterAll(() => {
    delete process.env.WOOWA_WEBHOOK_TOKEN;
    delete process.env.WOOWA_WEBHOOK_TOKEN_PREVIOUS;
    delete process.env.WOOWA_WEBHOOK_STORE;
  });

  it("balasan kontak dikenal: contact_replies dan tugas sekali, payload ganda idempoten, isi tidak disimpan", async () => {
    const before = (await count("select 1 from contact_replies"))!;
    const body = { from: phoneAt(9).slice(1), message: "kak mau tanya rahasia", id: "IN-1" };
    expect(await post(body)).toEqual({ status: 200, body: { status: "diterima" } });
    expect(await post(body)).toEqual({ status: 200, body: { status: "duplikat" } });
    expect(await count("select 1 from contact_replies")).toBe(before + 1);
    expect(await count("select 1 from tasks where contact_id = $1 and kind = 'reply' and status = 'open'", [contacts[9]])).toBe(1);
    const saved = JSON.stringify((await pool.query("select outcome, shape from woowa_inbound")).rows);
    expect(saved).toContain('"reply"');
    expect(saved).not.toMatch(/rahasia|6281377/);
  });

  it("STOP memblokir tujuan dan membatalkan antrean; token lama diterima saat rotasi", async () => {
    const id = await message(10);
    expect((await post({ data: { phone_no: phoneAt(10).slice(1), message: "Stop." } }, OLD_TOKEN)).status).toBe(200);
    expect(await count("select 1 from message_blocks where store_id = $1 and dest_key = $2", [storeA, phoneDestKey(phoneAt(10))])).toBe(1);
    expect(await state(id)).toMatchObject({ status: "blocked", block_code: "OPT_OUT" });
    expect((await pool.query("select ng_contact_consent($1, 'marketing') as s", [contacts[10]])).rows[0].s).toBe("revoked");
  });

  it("R-21: id yang tetap per percakapan tidak menelan STOP", async () => {
    const id = `${phoneAt(11).slice(1)}@c.us`;
    await post({ from: id, id, message: "halo" });
    expect((await post({ from: id, id, message: "STOP" })).body.status).toBe("diterima");
    expect(await count("select 1 from message_blocks where store_id = $1 and dest_key = $2", [storeA, phoneDestKey(phoneAt(11))])).toBe(1);
  });

  it("R-24: balasan hanya dicatat di toko pemilik token; STOP berlaku di semua toko", async () => {
    const other = (await pool.query<{ id: string }>("select id from contacts where store_id = $1 order by id limit 1", [storeB])).rows[0]!.id;
    await pool.query("insert into identities (contact_id, kind, namespace, lookup_hash, value_enc) values ($1, 'phone', 'wa', $2, $3)", [other, createHmac("sha256", "nb").update(phoneAt(8)).digest("hex"), encryptValue(phoneAt(8))]);
    const replies = (contact: string) => count("select 1 from contact_replies where contact_id = $1", [contact]);
    const [mine, theirs] = [(await replies(contacts[8]!))!, (await replies(other))!];
    await post({ from: phoneAt(8), message: "halo" });
    expect([await replies(contacts[8]!), await replies(other)]).toEqual([mine + 1, theirs]);
    await post({ from: phoneAt(8), message: "STOP" });
    expect(await count("select 1 from message_blocks where dest_key = $1 and store_id = any($2)", [phoneDestKey(phoneAt(8)), [storeA, storeB]])).toBe(2);
  });

  it("R-24: tanpa WOOWA_WEBHOOK_STORE balasan diabaikan, STOP tetap diproses", async () => {
    const code = process.env.WOOWA_WEBHOOK_STORE;
    delete process.env.WOOWA_WEBHOOK_STORE;
    const before = await count("select 1 from contact_replies");
    await post({ from: phoneAt(7), message: "halo lagi" });
    expect(await count("select 1 from contact_replies")).toBe(before);
    expect((await pool.query("select outcome from woowa_inbound")).rows).toEqual([{ outcome: "ignored" }]);
    await post({ from: phoneAt(7), message: "STOP" });
    expect(await count("select 1 from message_blocks where store_id = $1 and dest_key = $2", [storeA, phoneDestKey(phoneAt(7))])).toBe(1);
    process.env.WOOWA_WEBHOOK_STORE = code;
  });

  it.each([
    ["nama di sender", { sender: "Budi Santoso" }],
    ["@lid di from", { from: "123456789012345@lid" }],
    ["chat_id buram", { chat_id: "wamid.HBgLNjI4MTIz" }],
  ])("R-27: STOP dengan %s tetap memblokir nomornya", async (_n, extra) => {
    await post({ ...extra, phone_no: phoneAt(5).slice(1), message: "STOP" });
    expect(await count("select 1 from message_blocks where store_id = $1 and dest_key = $2", [storeA, phoneDestKey(phoneAt(5))])).toBe(1);
  });

  it("R-21: STOP tidak pernah dilewati cek ulangan", async () => {
    const body = { from: phoneAt(6), message: "STOP", msg_id: "S-1" };
    await post(body);
    // Seolah penghentian pertama tidak tersimpan padahal event sudah tercatat.
    await sc.admin.query("truncate message_events, message_blocks cascade");
    expect((await post(body)).body.status).toBe("diterima");
    expect(await count("select 1 from message_blocks where store_id = $1 and dest_key = $2", [storeA, phoneDestKey(phoneAt(6))])).toBe(1);
  });

  it("nomor tak dikenal: disimpan tanpa membuat kontak; STOP tetap memblokir nomornya", async () => {
    const before = await contactCount();
    await post({ from: "628999000111", message: "halo" });
    expect((await pool.query("select outcome from woowa_inbound")).rows).toEqual([{ outcome: "unknown_number" }]);
    await post({ from: "628999000111", message: "BERHENTI" });
    expect(await count("select 1 from message_blocks where store_id = $1 and dest_key = $2", [storeA, phoneDestKey("+628999000111")])).toBe(1);
    expect(await contactCount()).toBe(before);
  });

  it("bentuk pesan nyata: balasan kontak dikenal tercatat, STOP memblokir; ack tidak menyimpan apiKey", async () => {
    const pesan = (contact_name: string, message: string) => ({ contact_name, direction: "in", group_flag: "0", message, message_type: "text", my_number: "6281200000009", sender_name: "Budi Palsu", hour: "10" });
    const before = await count("select 1 from contact_replies where contact_id = $1", [contacts[4]]);
    await post(pesan(`+62 ${phoneAt(4).slice(3)}`, "halo kak"));
    expect(await count("select 1 from contact_replies where contact_id = $1", [contacts[4]])).toBe(before! + 1);
    await post({ type: "message_ack", results: { ack: { id: "true_x", ack: 3, serialized: "s" }, apiKey: "kunci-rahasia-palsu-0001" } });
    expect((await pool.query("select outcome from woowa_inbound order by received_at")).rows).toEqual([{ outcome: "reply" }, { outcome: "ack" }]);
    expect(JSON.stringify((await pool.query("select * from woowa_inbound")).rows)).not.toMatch(/kunci-rahasia|true_x|Budi|halo/);
    await post(pesan(phoneAt(4).slice(1), "STOP"));
    expect(await count("select 1 from message_blocks where store_id = $1 and dest_key = $2", [storeA, phoneDestKey(phoneAt(4))])).toBe(1);
  });

  describe("callback ack", () => {
    const APIKEY = "kunci-rahasia-palsu-0001";
    const ack = (id: string, level: unknown, extra: Record<string, unknown> = {}) => ({ type: "message_ack", results: { ack: { id, ack: level, serialized: `true_x@c.us_${id}`, ...extra }, apiKey: APIKEY } });
    const events = async () => (await pool.query("select kind, matched from message_events where event_key like 'ack:%' order by recorded_at, kind")).rows;
    const marks = async () => (await pool.query("select shape->>'_cocok' as c from woowa_inbound where outcome = 'ack' order by received_at")).rows.map((r) => r.c);
    const sendOne = async (i: number, msgId: string) => {
      on("async_send_message", { status: 200, body: { msg_id: msgId } });
      const id = await message(i);
      await dispatchMessage(deps(), id);
      return id;
    };

    it("menaikkan status saja: diterima, sampai, dibaca; angka tak dikenal dan ack telat tidak mengubah", async () => {
      const id = await sendOne(0, "WW-ACK-1");
      const status = async () => (await state(id)).status;
      for (const [level, want] of [[0, "accepted"], [-1, "accepted"], [9, "accepted"], [2, "accepted"], [3, "delivered"], [4, "read"], [1, "read"]] as const) {
        expect((await post(ack("WW-ACK-1", level))).status).toBe(200);
        expect(await status(), `ack ${level}`).toBe(want);
      }
      expect((await state(id)).block_code).toBeNull();
      expect(await marks()).toEqual(Array(7).fill("pesan:id"));
    });

    it("idempoten: body sama = duplikat; arti sama dengan body lain hanya satu event", async () => {
      const id = await sendOne(1, "WW-ACK-2");
      expect((await post(ack("WW-ACK-2", 3))).body.status).toBe("diterima");
      expect((await post(ack("WW-ACK-2", 3))).body.status).toBe("duplikat");
      expect((await post(ack("WW-ACK-2", 3, { ulang: 1 }))).body.status).toBe("diterima");
      expect(await events()).toEqual([{ kind: "delivered", matched: true }]);
      expect((await state(id)).status).toBe("delivered");
    });

    it("cocok lewat serialized; pesan unknown ber-msg_id terbukti keluar", async () => {
      on("async_send_message", { status: 200, body: { status: "error", msg_id: "true_x@c.us_S1" } });
      const id = await message(2);
      expect(await dispatchMessage(deps(), id)).toMatchObject({ result: "unknown" });
      await post(ack("S1", 3));
      expect((await state(id)).status).toBe("delivered");
      expect(await marks()).toEqual(["pesan:serialized"]);
    });

    it("ack tanpa pesan cocok tetap 'ack' dan ID-nya tidak disimpan", async () => {
      const id = await sendOne(3, "WW-ACK-3");
      await post(ack("PESAN-MANUAL", 4));
      expect((await state(id)).status).toBe("accepted");
      expect(await events()).toEqual([]);
      expect(await marks()).toEqual(["tidak"]);
      expect(JSON.stringify((await pool.query("select * from woowa_inbound")).rows)).not.toContain("PESAN-MANUAL");
    });

    it("dibatasi toko pemilik nomor", async () => {
      const id = await sendOne(9, "WW-ACK-4");
      const code = process.env.WOOWA_WEBHOOK_STORE;
      try {
        process.env.WOOWA_WEBHOOK_STORE = (await pool.query<{ code: string }>("select code from stores where id = $1", [storeB])).rows[0]!.code;
        await post(ack("WW-ACK-4", 4));
        delete process.env.WOOWA_WEBHOOK_STORE;
        await post(ack("WW-ACK-4", 3));
      } finally {
        process.env.WOOWA_WEBHOOK_STORE = code;
      }
      expect((await state(id)).status).toBe("accepted");
      expect(await events()).toEqual([]);
    });

    it("apiKey tidak masuk basis data maupun log", async () => {
      const id = await sendOne(0, "WW-ACK-5");
      await post(ack("WW-ACK-5", 3));
      expect((await state(id)).status).toBe("delivered");
      for (const table of ["woowa_inbound", "message_events", "messages", "audit_log"]) expect(JSON.stringify((await pool.query(`select * from ${table}`)).rows), table).not.toContain(APIKEY);
      expect(logs.join("\n")).not.toContain(APIKEY);
    });

    it("uji internal per alur: ack ditandai cocok dan audit menyimpan bentuk respons tanpa nilai", async () => {
      const number = "+6281299990001";
      const policy = await store().getPolicy();
      await store().setPolicy({ ...policy, internalNumbers: [number] }, (await pool.query<{ id: string }>("select id from users limit 1")).rows[0]!.id, T0);
      on("async_send_message", { status: 200, body: { data: { msg_id: "WW-UJI" }, info: "isi-rahasia-respons" } });
      const actor = (await pool.query<{ id: string }>("select id from users limit 1")).rows[0]!.id;
      const env = { mode: "live", woowaSendEnabled: true, connectorsEnabled: true } as const;
      expect(await testSend({ pool, storeUuid: storeA, env, transport: api(), now: T0 }, actor, { flow_key: "postpurchase", number })).toMatchObject({ ok: true });
      await post(ack("WW-UJI", 3));
      expect(await marks()).toEqual(["uji:id"]);
      const after = (await pool.query("select after_redacted as a from audit_log where action = 'woowa.flow_test' order by at desc limit 1")).rows[0].a;
      expect(after.bentuk_respons).toEqual({ data: { msg_id: "«teks:6»" }, info: "«teks:19»" });
      await store().setPolicy(policy, actor, T0);
    });
  });

  it("bentuk tak dikenal disimpan 200; bukan JSON 400; token salah 404 tanpa jejak", async () => {
    expect((await post({ aneh: true })).status).toBe(200);
    expect((await post("bukan json")).status).toBe(400);
    expect((await post({ from: phoneAt(11), message: "STOP" }, "z".repeat(40))).status).toBe(404);
    expect((await pool.query("select outcome from woowa_inbound")).rows).toEqual([{ outcome: "unrecognized" }]);
    expect(await count("select 1 from message_blocks")).toBe(0);
  });
});
