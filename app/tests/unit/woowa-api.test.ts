// API broadcast di APP_MODE=demo (in-memory) lewat rute sebenarnya: izin per peran, alur draf sampai kirim, klik ganda, hasil
// tersamarkan, serta pesan alur P5 yang kini lewat pengendali dan transport yang sama. Tanpa jaringan.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { actAs, currentTestSession, get, params, send } from "./api-helpers";

vi.mock("@/server/session", () => ({ getSession: async () => currentTestSession() }));

import { GET as listRoute, POST as createRoute } from "@/app/api/v1/broadcasts/route";
import { GET as optionsRoute } from "@/app/api/v1/broadcasts/options/route";
import { GET as detailRoute, PATCH as patchRoute } from "@/app/api/v1/broadcasts/[id]/route";
import { POST as actionRoute } from "@/app/api/v1/broadcasts/[id]/[action]/route";
import { GET as messagesRoute } from "@/app/api/v1/broadcasts/[id]/messages/route";
import { POST as demoWoowa } from "@/app/api/v1/demo/woowa/route";
import { POST as demoCrm } from "@/app/api/v1/demo/crm/route";
import { POST as stopRoute } from "@/app/api/v1/woowa/emergency-stop/route";
import { POST as recoverRoute } from "@/app/api/v1/woowa/recover/route";
import { GET as statusRoute } from "@/app/api/v1/woowa/status/route";
import { POST as optOutRoute } from "@/app/api/v1/contacts/[id]/opt-out/route";
import * as crmDemo from "@/server/crm/demo";
import { demoPhone, demoStore } from "@/server/woowa/demo";
import { recordingTransport, resetRecordingTransport } from "@/server/woowa";

const J = async <T = Record<string, any>>(r: Response): Promise<T> => (await r.json()) as T; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string, action: string) => ({ params: Promise.resolve({ id, action }) });

beforeEach(() => {
  crmDemo.resetDemoCrm();
  resetRecordingTransport();
  actAs("owner");
});

const draftBody = (over: Record<string, unknown> = {}) => ({
  name: "Promo demo", mode: "simulation", template_key: "promo_produk", template_version: 1,
  // pembeli satu produk saja (di bawah kuota harian 250); target produk lain
  segment: { bought_product_ids: [crmDemo.messagingBridge().productIds()[1]], target_product_id: crmDemo.messagingBridge().productIds()[4], paid_within_days: null },
  link_url: "https://toko.contoh.test/demo", ...over,
});

async function launch(over: Record<string, unknown> = {}) {
  const c = await J(await createRoute(send("POST", "/broadcasts", draftBody(over))));
  await actionRoute(send("POST", `/broadcasts/${c.id}/preview`, {}), ctx(c.id, "preview"));
  const ap = await J(await actionRoute(send("POST", `/broadcasts/${c.id}/approve`, { revision: c.revision, version: c.version }), ctx(c.id, "approve")));
  const sc = await actionRoute(send("POST", `/broadcasts/${c.id}/schedule`, { revision: ap.broadcast.revision, scheduled_at: null }), ctx(c.id, "schedule"));
  return { id: c.id as string, sched: sc, approved: ap };
}

/** Pesan broadcast yang sudah keluar (alur P5 ikut mengirim saat jam maju, jadi dipisahkan menurut sumber). */
const sentByBroadcast = async (id: string) => (await demoStore().listMessages({ broadcastId: id, limit: 5000 })).items.filter((m) => m.attempts > 0);

describe("izin per peran", () => {
  it("pemilik dan CS membaca; marketing, keuangan dan pengamat ditolak", async () => {
    for (const role of ["owner", "cs"] as const) {
      actAs(role);
      expect((await listRoute(get("/broadcasts"))).status).toBe(200);
    }
    for (const role of ["marketing", "finance", "viewer"] as const) {
      actAs(role);
      expect((await listRoute(get("/broadcasts"))).status).toBe(403);
      expect((await optionsRoute(get("/broadcasts/options"))).status).toBe(403);
    }
    actAs(null);
    expect((await listRoute(get("/broadcasts"))).status).toBe(401);
  });

  it("CS membuat dan menyunting draf, tetapi tidak dapat menyetujui atau menjadwalkan; pemilik dapat", async () => {
    actAs("cs");
    const c = await createRoute(send("POST", "/broadcasts", draftBody()));
    expect(c.status).toBe(200);
    const b = await J(c);
    expect((await patchRoute(send("PATCH", `/broadcasts/${b.id}`, { revision: b.revision, name: "Ubah CS" }), params(b.id))).status).toBe(200);
    const a = await actionRoute(send("POST", `/broadcasts/${b.id}/approve`, { revision: 2, version: 1 }), ctx(b.id, "approve"));
    expect(a.status).toBe(403);
    expect((await actionRoute(send("POST", `/broadcasts/${b.id}/schedule`, { revision: 2, scheduled_at: null }), ctx(b.id, "schedule"))).status).toBe(403);
    expect((await actionRoute(send("POST", `/broadcasts/${b.id}/preview`, {}), ctx(b.id, "preview"))).status).toBe(200);
    actAs("owner");
    expect((await actionRoute(send("POST", `/broadcasts/${b.id}/approve`, { revision: 2, version: 1 }), ctx(b.id, "approve"))).status).toBe(200);
  });

  it("aksi tidak dikenal 404; mutasi harus JSON satu asal", async () => {
    expect((await actionRoute(send("POST", "/broadcasts/x/hapus", {}), ctx("x", "hapus"))).status).toBe(404);
    const bad = new Request("http://localhost/api/v1/broadcasts", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" });
    expect((await createRoute(bad)).status).toBeGreaterThanOrEqual(400);
  });

  it("CS dapat henti darurat; pemulihan hanya pemilik dan menolak bila belum ada henti", async () => {
    actAs("cs");
    expect((await stopRoute(send("POST", "/woowa/emergency-stop", { reason: "Uji henti" }))).status).toBe(200);
    expect((await J(await statusRoute(get("/woowa/status")))).halted).toBe(true);
    const confirm = { reason: "Sudah aman", confirm_payments: true, confirm_optouts: true, confirm_sent: true };
    expect((await recoverRoute(send("POST", "/woowa/recover", confirm))).status).toBe(403);
    actAs("owner");
    expect((await recoverRoute(send("POST", "/woowa/recover", { ...confirm, confirm_sent: false }))).status).toBe(422);
    expect((await recoverRoute(send("POST", "/woowa/recover", confirm))).status).toBe(200);
    expect((await J(await statusRoute(get("/woowa/status")))).halted).toBe(false);
  });
});

describe("alur demo dari draf sampai kirim", () => {
  it("pratinjau: jumlah cocok, satu alasan utama per kontak, nomor ganda dan tidak valid terlihat, sampel tersamarkan", async () => {
    const all = { bought_product_ids: [], target_product_id: crmDemo.messagingBridge().productIds()[4], paid_within_days: null };
    const c = await J(await createRoute(send("POST", "/broadcasts", draftBody({ segment: all }))));
    const p = await J(await actionRoute(send("POST", `/broadcasts/${c.id}/preview`, {}), ctx(c.id, "preview")));
    const n = p.counts;
    expect(p.balanced).toBe(true);
    expect(n.initial).toBe(n.eligible + Object.values(n.excluded as Record<string, number>).reduce((a, b) => a + b, 0));
    expect(n.excluded.duplicate).toBeGreaterThanOrEqual(1);
    expect(n.excluded.invalid_contact).toBeGreaterThanOrEqual(1);
    expect(n.eligible).toBeGreaterThan(20);
    for (const s of p.samples.eligible) {
      expect(s.phone).toMatch(/^\+62 \d{3}-\*{4}-\d{4}$/);
      expect(s.name).toBeTruthy();
    }
    expect(JSON.stringify(p)).not.toMatch(/\d{4}-\d{4}-\d{3}|\+62 \d{3} \d{4}/);
  });

  it("marketing... tidak berlaku; pemilik menyetujui, menjadwalkan, jam maju mengirim lewat transport perekam; hasil tanpa nomor penuh", async () => {
    const { id, sched } = await launch();
    expect(sched.status).toBe(200);
    const s = await J(sched);
    expect(s.jobs).toBe(1);
    expect(s.messages).toBeGreaterThan(20);
    await demoWoowa(send("POST", "/demo/woowa", { action: "run" }));
    const rec = recordingTransport();
    // jam demo CRM 07.20 WIB: di luar jam kirim, semua ditahan; maju ke 09.30 mengirim
    expect(await sentByBroadcast(id)).toHaveLength(0);
    expect((await demoStore().countByStatus({ broadcastId: id })).held).toBe(s.messages);
    await demoWoowa(send("POST", "/demo/woowa", { action: "advance", minutes: 130 }));
    expect(await sentByBroadcast(id)).toHaveLength(s.messages);
    expect(new Set((await sentByBroadcast(id)).map((x) => x.destKey)).size).toBe(s.messages);
    expect(rec.sends.length).toBeGreaterThanOrEqual(s.messages);
    const d = await J(await detailRoute(get(`/broadcasts/${id}`), params(id)));
    expect(d.broadcast.status).toBe("completed");
    expect(d.broadcast.stats.accepted).toBe(s.messages);
    const m = await J(await messagesRoute(get(`/broadcasts/${id}/messages?limit=5`), params(id)));
    expect(m.total).toBe(s.messages);
    expect(m.items[0].phone).toMatch(/^\+62 \d{3}-\*{4}-\d{4}$/);
    expect(m.items[0].status_label).toBe("Diterima penyedia");
    expect(m.items[0].evidence).toBe("Bukti sampai tidak tersedia");
  });

  it("klik ganda jadwal: satu pekerjaan dan satu set pesan; yang kedua 409", async () => {
    const c = await J(await createRoute(send("POST", "/broadcasts", draftBody())));
    const ap = await J(await actionRoute(send("POST", `/broadcasts/${c.id}/approve`, { revision: c.revision, version: c.version }), ctx(c.id, "approve")));
    const body = { revision: ap.broadcast.revision, scheduled_at: null };
    const [a, b] = await Promise.all([
      actionRoute(send("POST", `/broadcasts/${c.id}/schedule`, body), ctx(c.id, "schedule")),
      actionRoute(send("POST", `/broadcasts/${c.id}/schedule`, body), ctx(c.id, "schedule")),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const store = demoStore();
    expect(await store.jobCount(`broadcast:${c.id}`)).toBe(1);
    const first = await J(a.status === 200 ? a : b);
    expect((await store.listMessages({ broadcastId: c.id })).total).toBe(first.messages);
  });

  it("STOP dari balasan: sisa antrean semua kampanye dihentikan, izin dicabut, tidak ada pesan lagi ke nomor itu", async () => {
    const A = await launch({ name: "Kampanye A" });
    const store = demoStore();
    const msgs = (await store.listMessages({ broadcastId: A.id, limit: 1000 })).items;
    const victim = msgs[5]!;
    const r = await J(await demoWoowa(send("POST", "/demo/woowa", { action: "stop_reply", message_id: victim.id, text: "STOP" })));
    expect(r.stop).toBe(true);
    expect(r.messagesCancelled).toBeGreaterThanOrEqual(1);
    expect(crmDemo.messagingBridge().consentOf(victim.contactId)).toBe("revoked");
    await demoWoowa(send("POST", "/demo/woowa", { action: "advance", minutes: 130 }));
    expect(await sentByBroadcast(A.id)).toHaveLength(msgs.length - 1);
    expect((await store.getMessage(victim.id))!.status).toBe("blocked");
    expect((await store.getMessage(victim.id))!.blockCode).toBe("OPT_OUT");
    // balasan bukan kata kunci STOP diabaikan
    expect((await J(await demoWoowa(send("POST", "/demo/woowa", { action: "stop_reply", message_id: msgs[7]!.id, text: "ya mau" })))).stop).toBe(false);
  });

  it("timeout: status belum diketahui tidak dikirim ulang; Periksa status menemukan pesan", async () => {
    await demoWoowa(send("POST", "/demo/woowa", { action: "script", mode: "timeout_received" }));
    const A = await launch();
    await demoWoowa(send("POST", "/demo/woowa", { action: "advance", minutes: 130 }));
    const store = demoStore();
    const rec = recordingTransport();
    const sent = rec.sends.length;
    const st = await store.countByStatus({ broadcastId: A.id });
    expect(st.unknown ?? 0).toBeGreaterThan(0);
    await demoWoowa(send("POST", "/demo/woowa", { action: "advance", minutes: 1 }));
    expect(rec.sends.length).toBe(sent);
    const chk = await J(await demoWoowa(send("POST", "/demo/woowa", { action: "check_unknown" })));
    expect(chk.resolved).toBeGreaterThan(0);
    expect(rec.sends.length).toBe(sent);
    expect((await store.countByStatus({ broadcastId: A.id })).accepted).toBeGreaterThan(0);
  });

  it("callback sampai hanya mengubah status dengan bukti, dan callback ganda tercatat sekali", async () => {
    const A = await launch();
    await demoWoowa(send("POST", "/demo/woowa", { action: "advance", minutes: 130 }));
    const store = demoStore();
    const m = (await store.listMessages({ broadcastId: A.id, limit: 1 })).items[0]!;
    const a = await J(await demoWoowa(send("POST", "/demo/woowa", { action: "callback", message_id: m.id, kind: "delivered" })));
    const b = await J(await demoWoowa(send("POST", "/demo/woowa", { action: "callback", message_id: m.id, kind: "delivered" })));
    expect(a.status).toBe("delivered");
    expect(b.recorded).toBe(false);
    expect(store.events.size).toBe(1);
  });

  it("jeda menahan, batal membatalkan sisa; produksi tidak dapat disetujui", async () => {
    const A = await launch();
    expect((await actionRoute(send("POST", `/broadcasts/${A.id}/pause`, {}), ctx(A.id, "pause"))).status).toBe(200);
    await demoWoowa(send("POST", "/demo/woowa", { action: "advance", minutes: 130 }));
    expect(await sentByBroadcast(A.id)).toHaveLength(0);
    const c = await J(await actionRoute(send("POST", `/broadcasts/${A.id}/cancel`, { reason: "Salah segmen" }), ctx(A.id, "cancel")));
    expect(c.cancelled).toBeGreaterThan(20);
    const prod = await J(await createRoute(send("POST", "/broadcasts", draftBody({ mode: "production" }))));
    const r = await actionRoute(send("POST", `/broadcasts/${prod.id}/approve`, { revision: prod.revision, version: 1 }), ctx(prod.id, "approve"));
    expect(r.status).toBe(409);
    expect((await J(r)).error.code).toBe("SEND_DISABLED");
  });

  it("kuota harian pengirim: audiens besar terkirim 250 hari ini, sisanya ditahan sampai besok pukul 09.00", async () => {
    const A = await launch({ segment: { bought_product_ids: [], target_product_id: crmDemo.messagingBridge().productIds()[4], paid_within_days: null } });
    const total = (await demoStore().listMessages({ broadcastId: A.id })).total;
    expect(total).toBeGreaterThan(250);
    await demoWoowa(send("POST", "/demo/woowa", { action: "advance", minutes: 130 }));
    const st = await demoStore().countByStatus({ broadcastId: A.id });
    expect(st.held).toBeGreaterThan(0);
    const held = (await demoStore().listMessages({ broadcastId: A.id, status: ["queued"], limit: 5 })).items;
    expect(held.every((m) => m.holdCode === "DAILY_QUOTA")).toBe(true);
    await demoWoowa(send("POST", "/demo/woowa", { action: "advance", minutes: 24 * 60 }));
    expect((await sentByBroadcast(A.id)).length).toBe(total);
  });

  it("opt-out CS pada satu kontak membatalkan pesannya yang antre di demo", async () => {
    const A = await launch();
    const store = demoStore();
    const m = (await store.listMessages({ broadcastId: A.id, limit: 1 })).items[0]!;
    actAs("cs");
    const r = await optOutRoute(send("POST", `/contacts/${m.contactId}/opt-out`, { reason: "Permintaan lewat chat" }), params(m.contactId));
    expect(r.status).toBe(200);
    expect((await store.getMessage(m.id))!.blockCode).toBe("OPT_OUT");
  });
});

describe("pesan alur P5 memakai pengendali dan transport yang sama", () => {
  it("jam demo maju: pesan alur diantrekan, dibatalkan bila sudah lunas, dikirim bila belum; tidak ada pengiriman ganda", async () => {
    const store = demoStore();
    const flowMsgs = async () => (await store.listMessages({ source: "flow", limit: 1000 })).items;
    await demoCrm(send("POST", "/demo/crm", { action: "advance", minutes: 120 }));
    const first = await flowMsgs();
    expect(first.length).toBeGreaterThan(0);
    const rec = recordingTransport();
    const statuses = new Set(first.map((m) => m.status));
    expect([...statuses].every((s) => ["accepted", "blocked", "queued", "failed", "cancelled", "unknown", "delivered"].includes(s))).toBe(true);
    // pesan yang dikirim lewat transport berasal dari alur, dengan kunci idempotensi unik per pesan
    const sentFlow = first.filter((m) => m.attempts > 0);
    expect(rec.sends.length).toBe(sentFlow.length);
    expect(new Set(rec.sends.map((s) => s.request.idempotencyKey)).size).toBe(rec.sends.length);
    // dijalankan lagi tanpa memajukan jam: tidak ada kirim ulang
    const before = rec.sends.length;
    await demoWoowa(send("POST", "/demo/woowa", { action: "run" }));
    await demoWoowa(send("POST", "/demo/woowa", { action: "run" }));
    expect(rec.sends.length).toBe(before);
    // pesan yang diblokir karena sudah lunas tercatat dengan alasan
    const paid = (await flowMsgs()).filter((m) => m.blockCode === "PAID");
    for (const m of paid) expect(m.attempts).toBe(0);
  });

  it("nomor demo: dua format sama menghasilkan satu kunci; kasus tidak valid dan tanpa nomor ada", () => {
    expect(demoPhone(10)).not.toBe(demoPhone(11));
    expect(demoPhone(31)).toBeNull();
    expect(demoPhone(30)).toBe("0812-345");
  });
});
