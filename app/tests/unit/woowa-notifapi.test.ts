// Adaptor nyata WooWa tanpa jaringan: pengurai respons/payload, pemilihan transport, penjaga alamat, token webhook,
// batas laju, gerbang pesan simulasi dan alat cek kontrak.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decideSend, type MessageMeta, type SendFacts } from "@/domain/woowa/dispatch";
import { loadEnv } from "@/server/env";
import { selectTransport } from "@/server/woowa";
import { rateLimited, tokenMatches } from "@/server/woowa/inbound";
import { LockedWoowaTransport } from "@/server/woowa/locked";
import { NotifapiTransport } from "@/server/woowa/notifapi";
import { isDisconnected, isNotRegistered, maskShape, parseAck, parseInbound, parseReport, parseSendResponse, parseStatusResponse } from "@/server/woowa/parse";
import { ringkas } from "../../scripts/woowa-bentuk";
import { RecordingTransport } from "@/server/woowa/recording";
import { periksa } from "../../scripts/woowa-cek-kontrak";
import { crossOriginReason } from "@/server/security-headers";
import { LIVE_IDENTITY_KEY, LIVE_MFA_KEY, LIVE_SESSION_SECRET } from "../kunci-uji-live";

afterEach(() => vi.restoreAllMocks());

const KEY = { WOOWA_API_KEY: "kunci-uji-bukan-asli-123" };
const live = { SESSION_SECRET: LIVE_SESSION_SECRET, APP_MODE: "live", DATABASE_URL: "postgres://x", MFA_ENCRYPTION_KEY: LIVE_MFA_KEY, IDENTITY_KEY: LIVE_IDENTITY_KEY };
const unlocked = { ...live, WOOWA_SEND_ENABLED: "true", CONNECTORS_ENABLED: "true" };

describe("pemilihan transport nyata", () => {
  it("hanya live + kedua flag + kunci yang memilih notifapi", () => {
    expect(selectTransport(loadEnv(unlocked), KEY)).toBeInstanceOf(NotifapiTransport);
    expect(selectTransport(loadEnv(unlocked), {})).toBeInstanceOf(LockedWoowaTransport);
    for (const env of [live, { ...live, WOOWA_SEND_ENABLED: "true" }, { ...live, CONNECTORS_ENABLED: "true" }]) expect(selectTransport(loadEnv(env), KEY)).toBeInstanceOf(RecordingTransport);
  });
  it("demo dan test tidak bisa memilih notifapi walau flag dan kunci ada", () => {
    for (const APP_MODE of ["demo", "test"]) {
      const env = loadEnv({ ...unlocked, APP_MODE });
      expect(selectTransport(env, KEY)).toBeInstanceOf(RecordingTransport);
      expect(selectTransport({ ...env, woowaSendEnabled: true, connectorsEnabled: true }, KEY)).toBeInstanceOf(RecordingTransport);
    }
  });
  it("konstruktor menolak demo, host luar di test, dan penggantian alamat di live", () => {
    const make = (o: object) => () => new NotifapiTransport({ key: "k", mode: "test", ...o });
    expect(make({ mode: "demo" })).toThrow();
    expect(make({})).toThrow(/127\.0\.0\.1/);
    expect(make({ baseUrl: "https://notifapi.com" })).toThrow();
    expect(make({ baseUrl: "http://127.0.0.1.evil.test:80" })).toThrow();
    expect(make({ mode: "live", baseUrl: "http://127.0.0.1:1" })).toThrow();
    expect(make({ baseUrl: "http://127.0.0.1:4444" })).not.toThrow();
  });
  it("kunci tidak ikut tercetak saat objek diserialisasi", () => {
    const t = new NotifapiTransport({ key: "RAHASIA-SEKALI", mode: "live" });
    expect(JSON.stringify(t)).not.toContain("RAHASIA-SEKALI");
  });
});

describe("gerbang pesan simulasi pada adaptor nyata", () => {
  const meta: MessageMeta = { source: "flow", purpose: "info", mode: "simulation", attempts: 0, holds: 0, expiresAt: null };
  const facts: SendFacts = {
    now: new Date("2027-03-01T10:00:00+07:00"), sendEnabled: true, senderHalted: false, transportReady: true, paused: false, cancelled: false, destinationBlocked: false, consent: "granted",
    payment: "na", intent: "na", owns: "na", link: "na", versionOk: true, templateApproved: true, internalAllowed: "na", sentAuto24h: 0, sentPromo7d: 0, sentToday: 0,
  };
  it("simulasi ditahan bila transport nyata, dikirim bila perekam; produksi tetap jalan", () => {
    expect(decideSend(meta, { ...facts, realTransport: true })).toMatchObject({ action: "hold", code: "SIMULATION_ONLY" });
    expect(decideSend(meta, facts)).toEqual({ action: "send" });
    expect(decideSend({ ...meta, mode: "production" }, { ...facts, realTransport: true })).toEqual({ action: "send" });
  });
});

describe("pengurai respons yang toleran tetapi tidak menebak", () => {
  it("kirim: msg_id dari kandidat field; tak dikenal atau gagal = null", () => {
    expect(parseSendResponse({ msg_id: "A1" })).toEqual({ msgId: "A1" });
    expect(parseSendResponse({ status: "success", data: { message_id: 77 } })).toEqual({ msgId: "77" });
    for (const bad of ["success", "", null, [], {}, { status: "success" }, { id: "perangkat-1" }, { success: false, msg_id: "x" }, { status: "error", msg_id: "x" }, { error: "invalid key", msg_id: "x" }]) {
      expect(parseSendResponse(bad), JSON.stringify(bad)).toBeNull();
    }
  });
  it("status: hanya kata bukti persis; 'success', 'sent', 'received' dan 'failed' tidak mengubah apa pun", () => {
    expect(parseStatusResponse({ data: { status: "READ" } })).toBe("read");
    expect(parseStatusResponse({ msg_status: "delivered", status: "success" })).toBe("delivered");
    for (const s of ["success", "sent", "received", "failed", "unread", "not delivered"]) expect(parseStatusResponse({ status: s }), s).toBeNull();
    expect(parseReport({ data: [{ msg_id: "a", status: "read" }, { msg_id: "b", status: "sent" }, { status: "read" }] })).toEqual([{ msgId: "a", kind: "read" }]);
  });
  it("nomor tidak terdaftar hanya bila jawabannya jelas", () => {
    for (const v of [{ exists: false }, { data: { registered: false } }, { status: "not_exist" }, "not registered"]) expect(isNotRegistered(v), JSON.stringify(v)).toBe(true);
    for (const v of [{}, { status: false }, { status: "success" }, "error", { exists: true }]) expect(isNotRegistered(v), JSON.stringify(v)).toBe(false);
  });
  it("masuk: nomor dinormalisasi; grup dan gema keluar diabaikan", () => {
    expect(parseInbound({ data: { from: "6281233000001@c.us", text: "STOP", msg_id: "m1" } })).toEqual({ phone: "+6281233000001", text: "STOP", msgId: "m1", ignore: false });
    expect(parseInbound({ phone_no: "0812-3300-0001", message: "halo" })).toMatchObject({ phone: "+6281233000001", text: "halo", msgId: null });
    expect(parseInbound({ from: "12036@g.us", message: "STOP" })).toMatchObject({ phone: null, ignore: true });
    expect(parseInbound({ from: "6281233000001", message: "x", from_me: true }).ignore).toBe(true);
    expect(parseInbound({ apa: "saja" }).phone).toBeNull();
    // Nomor perangkat sendiri di akar tidak mengalahkan field pengirim.
    expect(parseInbound({ phone_no: "6281200000009", data: { from: "6281233000001", message: "STOP" } }).phone).toBe("+6281233000001");
  });
  it("R-27: kandidat yang bukan nomor dilewati; akhiran @g.us di kandidat mana pun menandai grup", () => {
    const nomor = "6281233000001";
    for (const v of [{ sender: "Budi Santoso" }, { from: "123456789012345@lid" }, { chat_id: "wamid.HBgLNjI4MTIz" }])
      expect(parseInbound({ ...v, phone_no: nomor, message: "STOP" }), JSON.stringify(v)).toMatchObject({ phone: "+6281233000001", ignore: false });
    expect(parseInbound({ from: nomor, chat_id: "120363000000000000@g.us", message: "STOP" })).toMatchObject({ phone: null, ignore: true });
  });
  it("R-21: id generik (bisa id percakapan) bukan msgId", () => {
    expect(parseInbound({ id: "6281233000001@c.us", phone_no: "6281233000001", message: "halo" }).msgId).toBeNull();
  });
  it("perangkat terputus hanya bila jawabannya jelas", () => {
    for (const v of [{ status: "disconnected" }, { data: { connected: false } }, { message: "Belum terhubung" }, "not_connected"]) expect(isDisconnected(v), JSON.stringify(v)).toBe(true);
    for (const v of [{}, { status: false }, { status: "success" }, { status: "connected" }, { error: "disconnected_reason_unknown" }, "error"]) expect(isDisconnected(v), JSON.stringify(v)).toBe(false);
  });
  it("bentuk tersamar tidak memuat nomor atau isi", () => {
    const s = JSON.stringify(maskShape({ from: "6281233000001@c.us", message: "rahasia keluarga", n: 6281233000001, "6281233000001": { a: ["Budi"] } }));
    expect(s).not.toMatch(/6281233|rahasia|Budi/);
    expect(s).toContain("message");
  });
  it("kunci yang memuat nama, nomor berpemisah atau teks ikut disamarkan", () => {
    const s = JSON.stringify(maskShape({ "Budi Santoso": 1, "+62 812-3300-0001": 2, "6281233000001@c.us": "x", "halo kak": 3, data: [{ msg_id: "abc", from_me: false, "x-output": "y", pushName: "Budi" }] }));
    expect(s).not.toMatch(/Budi|812|halo/);
    expect(s).toContain('"msg_id":"«teks:3»","from_me":false,"x-output":"«teks:1»","pushName":"«teks:4»"');
  });
});

describe("bentuk payload nyata (fase 4a)", () => {
  const kunci = "kunci-rahasia-palsu-0001";
  const pesan = {
    contact_name: "",
    direction: "in",
    filename: "",
    group_flag: "0",
    hour: "10",
    keyword: "",
    media: "",
    message: "STOP",
    message_type: "text",
    my_number: "628000000009",
    quote_from: "",
    quote_message: "",
    scan_number: "628000000009",
    sender_name: "Budi Palsu",
  };
  // Nomor palsu 6281200000xxx: pola 62800000xxxx ditolak normalizePhoneId (seluler wajib 628xx dengan 8 di depan).
  const nomor = "6281200000001";
  const masuk = { ...pesan, contact_name: "\u202a+62 812-0000-0001\u202c", my_number: "6281200000009", scan_number: "6281200000009" };
  const ack = { type: "message_ack", results: { ack: { id: "true_x", ack: 3, serialized: "true_6281200000001@c.us_ABCDEF" }, apiKey: kunci } };

  it("pesan masuk: pengirim dari contact_name yang berupa nomor; teks dan media dari message", () => {
    expect(parseInbound(masuk)).toEqual({ phone: `+${nomor}`, text: "STOP", msgId: null, ignore: false });
    expect(parseInbound({ ...masuk, message_type: "image", media: "x", filename: "a.jpg", message: "" })).toMatchObject({ phone: `+${nomor}`, ignore: false });
  });
  it("nama tersimpan, sender_name, scan_number dan nomor sendiri tidak dipakai sebagai pengirim", () => {
    for (const v of [{ contact_name: "Budi Palsu" }, { contact_name: "Budi", sender_name: nomor, scan_number: nomor }, { contact_name: masuk.my_number }])
      expect(parseInbound({ ...masuk, ...v }).phone, JSON.stringify(v)).toBeNull();
  });
  it("grup dan pesan keluar diabaikan", () => {
    for (const v of [{ group_flag: "1" }, { group_flag: true }, { direction: "out" }, { direction: "OUTGOING" }]) expect(parseInbound({ ...masuk, ...v }).ignore, JSON.stringify(v)).toBe(true);
    for (const v of [{ group_flag: 0 }, { group_flag: false }, { direction: "IN" }]) expect(parseInbound({ ...masuk, ...v }).ignore, JSON.stringify(v)).toBe(false);
  });
  it("callback ack dikenali; apiKey dan id tidak ikut ke hasil, bentuk tersimpan, ringkasan atau cek-kontrak", () => {
    const m = parseInbound(ack);
    expect(m).toEqual({ phone: null, text: null, msgId: null, ignore: true, ack: true });
    const dir = mkdtempSync(join(tmpdir(), "woowa-"));
    writeFileSync(join(dir, "webhook-ack.json"), JSON.stringify(ack));
    const out = [JSON.stringify(m), JSON.stringify(maskShape(ack)), ...ringkas([{ outcome: "ack", shape: maskShape(ack), received_at: new Date() }]), ...periksa(dir).lines].join("\n");
    for (const rahasia of [kunci, "true_x", "6281200000001", "ABCDEF"]) expect(out).not.toContain(rahasia);
    expect(out).toContain('"apiKey":"«teks:24»"');
    expect(out).toContain("ack");
  });
  it("parseAck: hanya id, serialized dan angka; arti terendah, angka tak dikenal tidak pernah berarti gagal", () => {
    expect(parseAck(ack)).toEqual({ id: "true_x", serialized: "true_6281200000001@c.us_ABCDEF", kind: "delivered" });
    const kind = (n: unknown) => parseAck({ results: { ack: { id: "A", ack: n } } }).kind;
    expect([1, "2", 3, "4", 5].map(kind)).toEqual(["accepted", "accepted", "delivered", "read", "read"]);
    for (const n of [0, -1, 6, 9, "x", null, undefined, true]) expect(kind(n), String(n)).toBeNull();
    expect(parseAck({ results: { apiKey: kunci } })).toEqual({ id: null, serialized: null, kind: null });
    expect(maskShape(ack)).toMatchObject({ results: { ack: { ack: 3, id: "«teks:6»" }, apiKey: "«teks:24»" } });
  });
  it("bentuk tersamar: nilai pilihan tampil, nomor ditandai, nomor sendiri dibedakan, teks bebas tidak", () => {
    expect(maskShape(masuk)).toMatchObject({ direction: "in", message_type: "text", group_flag: "0", contact_name: "«nomor:19»", my_number: "«nomor:13»", scan_number: "«nomor-sendiri»", sender_name: "«teks:10»", message: "«teks:4»" });
    expect(maskShape({ type: "halo apa kabar", direction: nomor })).toEqual({ type: "«teks:14»", direction: "«nomor:13»" });
  });
  it("ringkasan: satu contoh per kombinasi kunci dan hitungan nilai pilihan", () => {
    const baris = [masuk, masuk, ack, { uji: "x" }].map((v, i) => ({ outcome: "unrecognized", shape: maskShape(v), received_at: new Date(1000 * i) }));
    const out = ringkas(baris).join("\n");
    expect(out.match(/\[\d+x /g)).toHaveLength(3);
    expect(out).toContain("[2x unrecognized]");
    for (const s of ['"message_ack": 1', '"in": 2', '"text": 2']) expect(out).toContain(s);
    expect(out).not.toMatch(/Budi|628\d{4}|kunci-rahasia/);
  });
});

describe("token webhook dan batas laju", () => {
  const a = "a".repeat(32);
  const b = "b".repeat(32);
  it("menerima token aktif dan sebelumnya; menolak salah, kosong dan yang terlalu pendek", () => {
    const env = { WOOWA_WEBHOOK_TOKEN: a, WOOWA_WEBHOOK_TOKEN_PREVIOUS: b };
    expect(tokenMatches(a, env)).toBe(true);
    expect(tokenMatches(b, env)).toBe(true);
    expect(tokenMatches("c".repeat(32), env)).toBe(false);
    expect(tokenMatches("", {})).toBe(false);
    expect(tokenMatches("pendek", { WOOWA_WEBHOOK_TOKEN: "pendek" })).toBe(false);
  });
  it("R-25: di live token lemah ditolak walau cukup panjang", () => {
    expect(tokenMatches(a, { APP_MODE: "live", WOOWA_WEBHOOK_TOKEN: a })).toBe(false);
    const kuat = "9f2c7a1e4b8d0365c1a9e7f4d2b6803591ce4a7b";
    expect(tokenMatches(kuat, { APP_MODE: "live", WOOWA_WEBHOOK_TOKEN: kuat })).toBe(true);
  });
  it("membatasi 120 per menit per alamat", () => {
    for (let i = 0; i < 120; i++) expect(rateLimited("x", 60_000)).toBe(false);
    expect(rateLimited("x", 60_000)).toBe(true);
    expect(rateLimited("y", 60_000)).toBe(false);
    expect(rateLimited("x", 120_000)).toBe(false);
  });
});

describe("rute webhook (tanpa database)", () => {
  const call = async (env: Record<string, string>, token: string, body = "{}") => {
    vi.resetModules();
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    const { POST } = await import("@/app/api/webhooks/woowa/[token]/route");
    const r = await POST(new Request("http://localhost/api/webhooks/woowa/x", { method: "POST", body }), { params: Promise.resolve({ token }) });
    vi.unstubAllEnvs();
    return r.status;
  };
  const t = "t".repeat(40);
  it("demo 404, token salah 404, isi besar 413", async () => {
    expect(await call({ APP_MODE: "demo", WOOWA_WEBHOOK_TOKEN: t }, t)).toBe(404);
    expect(await call({ APP_MODE: "test", WOOWA_WEBHOOK_TOKEN: t }, "s".repeat(40))).toBe(404);
    expect(await call({ APP_MODE: "test", WOOWA_WEBHOOK_TOKEN: t }, t, "x".repeat(65 * 1024))).toBe(413);
  });
  it("R-26: batas laju hanya untuk token salah; token sah tidak pernah dijawab 429", async () => {
    vi.resetModules();
    vi.stubEnv("APP_MODE", "test");
    vi.stubEnv("WOOWA_WEBHOOK_TOKEN", t);
    const { POST } = await import("@/app/api/webhooks/woowa/[token]/route");
    const hit = async (token: string, body: string) => (await POST(new Request("http://localhost/x", { method: "POST", body }), { params: Promise.resolve({ token }) })).status;
    let last = 0;
    for (let i = 0; i < 121; i++) last = await hit("salah", "{}");
    expect(last).toBe(429);
    expect(await hit(t, "x".repeat(65 * 1024))).toBe(413);
    vi.unstubAllEnvs();
  });
});

describe("penjaga proksi", () => {
  it("POST webhook WooWa dari server lain tidak diblokir CSRF, juga bila token memuat titik", () => {
    for (const pathname of ["/api/webhooks/woowa/abc", "/api/webhooks/woowa/a.b.c"])
      expect(crossOriginReason({ method: "POST", pathname, origin: "https://penyedia.test", host: "app.test", forwardedHost: null, secFetchSite: "cross-site" })).toBeNull();
  });
});

describe("woowa:cek-kontrak", () => {
  it("mengenali sampel yang cocok, menandai yang tidak, dan tidak mencetak isi", () => {
    const dir = mkdtempSync(join(tmpdir(), "woowa-"));
    writeFileSync(join(dir, "send-1.json"), JSON.stringify({ msg_id: "A" }));
    writeFileSync(join(dir, "webhook-1.json"), JSON.stringify({ from: "6281233000001", message: "isi pribadi" }));
    writeFileSync(join(dir, "status-1.json"), JSON.stringify({ aneh: 1 }));
    const r = periksa(dir);
    expect(r.gagal).toBe(1);
    expect(r.lines.join("\n")).not.toMatch(/6281233|isi pribadi/);
    expect(periksa(join(dir, "kosong")).gagal).toBe(1);
  });
});

describe("woowa:bentuk", () => {
  it("ringkasan memuat jumlah, jalur dan contoh tersamar tanpa nilai asli", () => {
    const shape = maskShape({ data: [{ from: "6281233000001", message: "rahasia" }] });
    const out = ringkas([{ outcome: "unknown_number", shape, received_at: new Date("2026-12-25T01:00:00Z") }]).join("\n");
    expect(out).toContain("unknown_number: 1");
    expect(out).toContain("data[].from");
    expect(out).toContain("terakhir 2026-12-25T01:00:00.000Z");
    expect(out).not.toMatch(/6281233|rahasia/);
    expect(ringkas([])).toEqual(["Belum ada event."]);
  });
});
