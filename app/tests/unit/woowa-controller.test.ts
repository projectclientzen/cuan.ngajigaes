import { describe, expect, it } from "vitest";
import { approve, cancel, createDraft, emergencyStop, pause, previewAudience, recover, resume, schedule, updateDraft } from "@/server/woowa/broadcasts";
import { checkMessageStatus, dispatchDue, dispatchMessage, reconcileUnknown } from "@/server/woowa/controller";
import { phoneDestKey } from "@/server/woowa/identity";
import { csActor, promoInput, rig, seedContacts, type Rig } from "./woowa-world";
import { CrmError } from "@/server/crm/common";

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return e instanceof CrmError ? e.code : "ERR";
  }
  return "OK";
};

async function launch(r: Rig, over: Record<string, unknown> = {}) {
  const b = await createDraft(r.deps, r.owner, promoInput(over));
  await previewAudience(r.deps, r.owner, b.id);
  const ap = await approve(r.deps, r.owner, b.id, { revision: b.revision, version: b.version });
  const s = await schedule(r.deps, r.owner, b.id, { revision: ap.revision, scheduled_at: null });
  return { id: b.id, ...s };
}

const e164Of = (r: Rig, cid: string) => `+62${r.world.phoneOf(cid)!.replace(/\D/g, "").replace(/^0/, "").replace(/^62/, "")}`;

describe("alur broadcast: draf sampai kirim", () => {
  it("draf → pratinjau → persetujuan → jadwal → kirim; seluruh pesan lewat transport tiruan sekali", async () => {
    const r = rig();
    seedContacts(r.world, 6);
    const { id, messages } = await launch(r);
    expect(messages).toBe(6);
    const sum = await dispatchDue(r.deps);
    expect(sum.sent).toBe(6);
    expect(r.transport.sends).toHaveLength(6);
    expect(new Set(r.transport.sends.map((s) => s.request.to)).size).toBe(6);
    expect(r.transport.sends[0]!.request.text).toMatch(/^Halo Kontak,/);
    expect(r.transport.sends[0]!.request.text).toContain("https://toko.contoh.test/paket-fiqih");
    const b = await r.store.getBroadcast(id);
    expect(b!.status).toBe("completed");
    expect((await r.store.countByStatus({ broadcastId: id })).accepted).toBe(6);
  });

  it("CS dapat membuat draf tetapi tidak dapat menyetujui atau menjadwalkan", async () => {
    const r = rig();
    seedContacts(r.world, 2);
    const b = await createDraft(r.deps, csActor, promoInput());
    expect(await code(approve(r.deps, csActor, b.id, { revision: b.revision, version: b.version }))).toBe("FORBIDDEN");
    expect(await code(schedule(r.deps, csActor, b.id, { revision: b.revision, scheduled_at: null }))).toBe("FORBIDDEN");
  });

  it("F12: klik ganda menjadwalkan satu pekerjaan dan satu set pesan", async () => {
    const r = rig();
    seedContacts(r.world, 5);
    const b = await createDraft(r.deps, r.owner, promoInput());
    const ap = await approve(r.deps, r.owner, b.id, { revision: b.revision, version: b.version });
    const input = { revision: ap.revision, scheduled_at: null };
    const res = await Promise.allSettled([schedule(r.deps, r.owner, b.id, input), schedule(r.deps, r.owner, b.id, input)]);
    expect(res.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const rej = res.find((x) => x.status === "rejected") as PromiseRejectedResult;
    expect((rej.reason as CrmError).status).toBe(409);
    expect(await r.store.jobCount(`broadcast:${b.id}`)).toBe(1);
    expect((await r.store.listMessages({ broadcastId: b.id })).total).toBe(5);
    // klik ketiga setelah selesai tetap menolak tanpa efek
    expect(await code(schedule(r.deps, r.owner, b.id, input))).toBe("ALREADY_SCHEDULED");
    expect((await r.store.listMessages({ broadcastId: b.id })).total).toBe(5);
  });

  it("mengubah isi setelah persetujuan memerlukan persetujuan baru; persetujuan terikat versi", async () => {
    const r = rig();
    seedContacts(r.world, 3);
    const b = await createDraft(r.deps, r.owner, promoInput());
    const ap = await approve(r.deps, r.owner, b.id, { revision: b.revision, version: b.version });
    expect(ap.status).toBe("approved");
    const edited = await updateDraft(r.deps, r.owner, b.id, { revision: ap.revision, link_url: "https://toko.contoh.test/lain" });
    expect(edited.status).toBe("draft");
    expect(edited.version).toBe(2);
    expect(edited.approvedBy).toBeNull();
    expect(await code(schedule(r.deps, r.owner, b.id, { revision: edited.revision, scheduled_at: null }))).toBe("BAD_STATE");
    expect(await code(approve(r.deps, r.owner, b.id, { revision: edited.revision, version: 1 }))).toBe("VERSION_CHANGED");
    // revisi lama ditolak (edit serentak)
    expect(await code(updateDraft(r.deps, r.owner, b.id, { revision: ap.revision, name: "Nama lain" }))).toBe("CONFLICT");
  });

  it("nama saja yang berubah tidak menaikkan versi", async () => {
    const r = rig();
    seedContacts(r.world, 2);
    const b = await createDraft(r.deps, r.owner, promoInput());
    const e = await updateDraft(r.deps, r.owner, b.id, { revision: b.revision, name: "Judul baru" });
    expect(e.version).toBe(1);
  });

  it("mode produksi tidak dapat disetujui bila pengiriman dimatikan; template promo wajib tautan; template alur ditolak", async () => {
    const r = rig();
    seedContacts(r.world, 2);
    const b = await createDraft(r.deps, r.owner, promoInput({ mode: "production" }));
    expect(await code(approve(r.deps, r.owner, b.id, { revision: b.revision, version: 1 }))).toBe("SEND_DISABLED");
    expect(await code(createDraft(r.deps, r.owner, promoInput({ link_url: null })))).toBe("LINK_REQUIRED");
    expect(await code(createDraft(r.deps, r.owner, promoInput({ template_key: "pengingat_bayar" })))).toBe("TEMPLATE_PURPOSE");
    expect(await code(createDraft(r.deps, r.owner, promoInput({ mode: "internal_test" })))).toBe("INTERNAL_NUMBERS_REQUIRED");
  });

  it("uji internal hanya meloloskan nomor yang disetujui", async () => {
    const r = rig();
    const ids = seedContacts(r.world, 5);
    const { id } = await launch(r, { mode: "internal_test", internal_numbers: [r.world.phoneOf(ids[1]!), r.world.phoneOf(ids[3]!)] });
    expect((await r.store.getBroadcast(id))!.audienceCounts!.eligible).toBe(2);
    await dispatchDue(r.deps);
    expect(r.transport.sends).toHaveLength(2);
  });
});

describe("evaluasi ulang per penerima saat kirim", () => {
  it("izin dicabut, produk sudah dimiliki dan template ditarik setelah persetujuan membatalkan penerima itu saja", async () => {
    const r = rig();
    const ids = seedContacts(r.world, 5);
    const { id } = await launch(r);
    r.world.contacts.get(ids[0]!)!.consent = "revoked";
    r.world.contacts.get(ids[1]!)!.owned.add("P-FIQIH");
    await dispatchDue(r.deps);
    expect(r.transport.sends).toHaveLength(3);
    const all = (await r.store.listMessages({ broadcastId: id })).items;
    expect(all.filter((m) => m.status === "blocked").map((m) => m.blockCode).sort()).toEqual(["ALREADY_OWNED", "OPT_OUT"]);
  });

  it("template ditarik atau tautan kedaluwarsa sebelum kirim membatalkan semua pesan", async () => {
    const r = rig();
    seedContacts(r.world, 3);
    await launch(r);
    r.store.templateStatus.set("promo_produk@1", "retired");
    await dispatchDue(r.deps);
    expect(r.transport.sends).toHaveLength(0);
    expect((await r.store.listMessages({})).items.every((m) => m.blockCode === "TEMPLATE_RETIRED")).toBe(true);

    const r2 = rig();
    seedContacts(r2.world, 2);
    await launch(r2, { link_expires_at: "2026-12-15T12:00:00+07:00" });
    r2.world.advance(180); // 13.00 WIB, tautan sudah lewat
    await dispatchDue(r2.deps);
    expect(r2.transport.sends).toHaveLength(0);
    expect((await r2.store.listMessages({})).items.every((m) => m.blockCode === "LINK_INVALID")).toBe(true);
  });

  it("di luar jam kirim ditahan sampai 09.00 WIB lalu dikirim; masa berlaku tidak bergeser", async () => {
    const r = rig();
    seedContacts(r.world, 2);
    r.world.clock = new Date("2026-12-15T19:30:00+07:00");
    const { id } = await launch(r, { expires_at: "2026-12-16T09:30:00+07:00" });
    await dispatchDue(r.deps);
    expect(r.transport.sends).toHaveLength(0);
    const held = (await r.store.listMessages({ broadcastId: id })).items;
    expect(held.every((m) => m.holdCode === "OUTSIDE_WINDOW" && m.notBefore.getTime() === new Date("2026-12-16T09:00:00+07:00").getTime())).toBe(true);
    r.world.clock = new Date("2026-12-16T09:00:00+07:00");
    await dispatchDue(r.deps);
    expect(r.transport.sends).toHaveLength(2);
    // pesan lain yang baru lewat 09.30 sudah kedaluwarsa
    const r2 = rig();
    seedContacts(r2.world, 1);
    r2.world.clock = new Date("2026-12-15T19:30:00+07:00");
    await launch(r2, { expires_at: "2026-12-16T09:30:00+07:00" });
    await dispatchDue(r2.deps);
    r2.world.clock = new Date("2026-12-16T09:45:00+07:00");
    await dispatchDue(r2.deps);
    expect(r2.transport.sends).toHaveLength(0);
    expect((await r2.store.listMessages({})).items[0]!.blockCode).toBe("EXPIRED");
  });

  it("kuota harian menahan sisanya ke hari berikutnya", async () => {
    const r = rig({ limits: { windowStartHour: 9, windowEndHour: 18, maxAutoPer24h: 1, maxPromoPer7d: 2, dailyQuota: 3, retryDelaysMin: [5], recheckMinutes: 15, maxHolds: 8 } });
    seedContacts(r.world, 5);
    await launch(r);
    await dispatchDue(r.deps);
    expect(r.transport.sends).toHaveLength(3);
    const held = (await r.store.listMessages({ status: ["queued"] })).items;
    expect(held).toHaveLength(2);
    expect(held.every((m) => m.holdCode === "DAILY_QUOTA")).toBe(true);
    r.world.clock = new Date("2026-12-16T09:00:00+07:00");
    await dispatchDue(r.deps);
    expect(r.transport.sends).toHaveLength(5);
  });
});

async function flowMessage(r: Rig, cid: string, purpose: "payment_reminder" | "checkout_recovery", ctx: Record<string, string>, key: string, laterMin = 0) {
  const e164 = e164Of(r, cid);
  const tpl = purpose === "payment_reminder" ? "pengingat_bayar" : "checkout_pulih";
  await r.store.insertMessages(
    [{ storeId: "store-test", source: "flow", sourceRef: `token-${key}`, broadcastId: null, contactId: cid, destKey: phoneDestKey(e164), purpose, mode: "simulation", templateKey: tpl, templateVersion: 1, dedupKey: `flow:${key}`, notBefore: new Date(r.store.now().getTime() + laterMin * 60_000), expiresAt: null, context: ctx }],
    r.store.now(),
  );
  return (await r.store.listMessages({ source: "flow" })).items.find((m) => m.dedupKey === `flow:${key}`)!;
}

describe("U03: pemeriksaan terakhir menjelang kirim", () => {
  it("sudah bayar tepat sebelum antrean mengirim: pesan dibatalkan, tidak ada permintaan keluar", async () => {
    const r = rig();
    seedContacts(r.world, 1);
    r.world.orders.set("o1", { externalId: "NG1", amount: 180000, payUrl: "https://bayar.contoh.test/NG1", pay: "unpaid" });
    const m = await flowMessage(r, "c001", "payment_reminder", { orderId: "o1" }, "a");
    r.world.orders.get("o1")!.pay = "paid"; // lunas setelah pesan antre
    const out = await dispatchMessage(r.deps, m.id);
    expect(out).toEqual({ id: m.id, result: "blocked", code: "PAID" });
    expect(r.transport.sends).toHaveLength(0);
  });

  it("pembayaran tidak terverifikasi ditahan (bukan dikirim, bukan dibatalkan) lalu dikirim saat terverifikasi", async () => {
    const r = rig();
    seedContacts(r.world, 1);
    r.world.orders.set("o1", { externalId: "NG1", amount: 180000, payUrl: "https://bayar.contoh.test/NG1", pay: "unknown" });
    const m = await flowMessage(r, "c001", "payment_reminder", { orderId: "o1" }, "a");
    expect(await dispatchMessage(r.deps, m.id)).toMatchObject({ result: "held", code: "PAYMENT_UNVERIFIED" });
    expect(r.transport.sends).toHaveLength(0);
    r.world.orders.get("o1")!.pay = "unpaid";
    r.world.advance(16);
    expect(await dispatchMessage(r.deps, m.id)).toMatchObject({ result: "sent" });
    expect(r.transport.sends).toHaveLength(1);
    expect(r.transport.sends[0]!.request.text).toContain("Rp180.000");
  });

  it("status yang tak kunjung pasti berakhir dibatalkan, tidak ditahan selamanya", async () => {
    const r = rig();
    seedContacts(r.world, 1);
    r.world.orders.set("o1", { externalId: "NG1", amount: 1, payUrl: "https://x.test", pay: "unknown" });
    const m = await flowMessage(r, "c001", "payment_reminder", { orderId: "o1" }, "a");
    for (let i = 0; i < 8; i++) {
      await dispatchMessage(r.deps, m.id);
      r.world.advance(16);
    }
    expect((await r.store.getMessage(m.id))!.blockCode).toBe("UNCERTAIN_EXHAUSTED");
    expect(r.transport.sends).toHaveLength(0);
  });

  it("pengingat bayar mendahului pemulihan checkout; yang kedua melewati batas frekuensi 1 pesan otomatis per 24 jam", async () => {
    const r = rig();
    seedContacts(r.world, 1);
    r.world.orders.set("o1", { externalId: "NG1", amount: 1, payUrl: "https://x.test", pay: "unpaid" });
    r.world.intents.set("i1", { status: "abandoned", recoveryUrl: "https://pulih.test/1", expiresAt: null });
    await flowMessage(r, "c001", "checkout_recovery", { intentId: "i1" }, "rec");
    await flowMessage(r, "c001", "payment_reminder", { orderId: "o1" }, "pay");
    await dispatchDue(r.deps);
    expect(r.transport.sends).toHaveLength(1);
    expect(r.transport.sends[0]!.request.template.key).toBe("pengingat_bayar");
    const rec = (await r.store.listMessages({})).items.find((m) => m.dedupKey === "flow:rec")!;
    expect(rec.blockCode).toBe("FREQUENCY_LIMIT");
  });

  it("dua pengirim bersamaan untuk satu pesan hanya mengirim sekali", async () => {
    const r = rig();
    seedContacts(r.world, 1);
    r.world.orders.set("o1", { externalId: "NG1", amount: 1, payUrl: "https://x.test", pay: "unpaid" });
    const m = await flowMessage(r, "c001", "payment_reminder", { orderId: "o1" }, "a");
    await Promise.all([dispatchMessage(r.deps, m.id), dispatchMessage(r.deps, m.id), dispatchMessage(r.deps, m.id)]);
    expect(r.transport.sends).toHaveLength(1);
  });
});

describe("U04: nomor ganda dan STOP lintas kampanye", () => {
  it("nomor sama dalam dua format: satu penerima; STOP menghentikan sisa antrean semua kampanye dan alur", async () => {
    const r = rig();
    seedContacts(r.world, 4);
    r.world.add({ id: "c010", phone: "0812-1000-013" }); // sama dengan c001 (format lain)
    r.world.contacts.get("c001")!.phone = "+62 812 1000 013";
    r.world.contacts.get("c001")!.tokens = 2;
    const a = await launch(r);
    expect(a.broadcast.audienceCounts!.initial).toBe(5);
    expect(a.broadcast.audienceCounts!.eligible).toBe(4);
    expect(a.broadcast.audienceCounts!.excluded.duplicate).toBe(1);
    const b = await launch(r, { name: "Promo kedua" });
    r.world.orders.set("oX", { externalId: "NGX", amount: 1, payUrl: "https://x.test", pay: "unpaid" });
    const flowMsg = await flowMessage(r, "c004", "payment_reminder", { orderId: "oX" }, "x", 120); // masih antre, belum jatuh tempo
    // kirim sebagian saja
    await dispatchDue(r.deps, { limit: 2 });
    expect(r.transport.sends).toHaveLength(2);
    const sentTo = new Set(r.transport.sends.map((s) => s.request.to));
    const remaining = (await r.store.listMessages({ status: ["queued"] })).items;
    expect(remaining.length).toBeGreaterThan(0);
    // STOP dari salah satu penerima yang belum dikirim, di kedua kampanye
    const target = remaining.find((m) => m.broadcastId === a.broadcast.id && m.contactId === "c004")!;
    const phone = e164Of(r, target.contactId);
    expect(sentTo.has(phone)).toBe(false);
    const res = await r.store.stopDestination(phone, "stop_reply", "evt-stop-1", r.store.now(), null);
    expect(res.blocked).toBe(true);
    expect(res.messagesCancelled).toBe(3); // dua kampanye dan satu pesan alur
    const after = (await r.store.listMessages({ status: ["blocked"] })).items;
    expect(after.filter((m) => m.destKey === phoneDestKey(phone)).map((m) => m.broadcastId ?? "alur").sort()).toEqual([a.broadcast.id, b.broadcast.id, "alur"].sort());
    expect((await r.store.getMessage(flowMsg.id))!.blockCode).toBe("OPT_OUT");
    expect(after.every((m) => m.blockCode === "OPT_OUT")).toBe(true);
    // bukti disimpan dan callback ganda tidak mengulang
    expect(r.store.events.get("evt-stop-1")?.kind).toBe("stop_keyword");
    expect((await r.store.stopDestination(phone, "stop_reply", "evt-stop-1", r.store.now(), null)).duplicate).toBe(true);
    // sisa dikirim, nomor yang STOP tidak pernah
    await dispatchDue(r.deps);
    expect(r.transport.sends.some((s) => s.request.to === phone)).toBe(false);
    expect(r.world.revoked).toContain(target.contactId);
  });

  it("STOP pada nomor ganda menghitung semua profil dengan nomor itu dan membatalkan token alur", async () => {
    const r = rig();
    seedContacts(r.world, 2);
    r.world.add({ id: "c020", phone: "+62 812 1000 013" });
    r.world.contacts.get("c020")!.tokens = 3;
    r.world.contacts.get("c001")!.tokens = 1;
    const res = await r.store.stopDestination("+628121000013", "stop_reply", "evt-2", r.store.now(), null);
    expect(res.contactsRevoked).toBe(2);
    expect(res.tokensCancelled).toBe(4);
  });
});

describe("U05: timeout setelah permintaan dikirim", () => {
  it("status unknown, tidak ada percobaan ganda sebelum verifikasi, lalu pemeriksaan menemukan pesan diterima", async () => {
    const r = rig();
    r.transport.setScript("timeout_received");
    seedContacts(r.world, 1);
    const { id } = await launch(r);
    await dispatchDue(r.deps);
    const m = (await r.store.listMessages({ broadcastId: id })).items[0]!;
    expect(m.status).toBe("unknown");
    expect(r.transport.sends).toHaveLength(1);
    // antrean berikutnya, beberapa putaran, jam maju: tetap tidak ada kirim ulang
    for (let i = 0; i < 4; i++) {
      r.world.advance(20);
      await dispatchDue(r.deps);
    }
    expect(r.transport.sends).toHaveLength(1);
    expect(await checkMessageStatus(r.deps, m.id)).toBe("accepted");
    expect(r.transport.sends).toHaveLength(1);
    expect((await r.store.getBroadcast(id))!.status).toBe("completed");
  });

  it("tidak ditemukan pada penyedia yang dapat dicari secara otoritatif: dicoba ulang satu kali dengan kunci yang sama", async () => {
    const r = rig();
    r.transport.setScript((_, n) => (n === 1 ? "timeout_lost" : "accept"));
    seedContacts(r.world, 1);
    await launch(r);
    await dispatchDue(r.deps);
    const m = (await r.store.listMessages({})).items[0]!;
    expect(await checkMessageStatus(r.deps, m.id)).toBe("queued");
    r.world.advance(10);
    await dispatchDue(r.deps);
    expect(r.transport.sends).toHaveLength(2);
    expect(r.transport.sends[0]!.request.idempotencyKey).toBe(r.transport.sends[1]!.request.idempotencyKey);
    expect((await r.store.getMessage(m.id))!.status).toBe("accepted");
  });

  it("pemeriksaan gagal atau penyedia tidak otoritatif: tetap unknown dan tidak pernah dikirim ulang", async () => {
    const r = rig();
    r.transport.setScript("timeout_lost");
    seedContacts(r.world, 1);
    await launch(r);
    await dispatchDue(r.deps);
    const m = (await r.store.listMessages({})).items[0]!;
    r.transport.lookupFails = true;
    expect(await checkMessageStatus(r.deps, m.id)).toBe("unknown");
    r.transport.lookupFails = false;
    (r.transport as { authoritativeLookup: boolean }).authoritativeLookup = false;
    expect(await checkMessageStatus(r.deps, m.id)).toBe("unknown");
    r.world.advance(60);
    await dispatchDue(r.deps);
    expect(r.transport.sends).toHaveLength(1);
    expect(await reconcileUnknown(r.deps)).toEqual({ checked: 1, resolved: 0 });
  });

  it("penolakan sementara dicoba ulang dengan jeda bertambah lalu gagal setelah habis; penolakan permanen langsung gagal", async () => {
    const r = rig();
    r.transport.setScript("reject_temporary");
    seedContacts(r.world, 1);
    await launch(r);
    for (let i = 0; i < 6; i++) {
      await dispatchDue(r.deps);
      r.world.advance(50);
    }
    const m = (await r.store.listMessages({})).items[0]!;
    expect(r.transport.sends).toHaveLength(4); // 1 awal + 3 ulang (5, 15, 45 menit)
    expect(m.status).toBe("failed");
    expect(m.blockCode).toBe("RETRIES_EXHAUSTED");

    const r2 = rig();
    r2.transport.setScript("reject_permanent");
    seedContacts(r2.world, 1);
    await launch(r2);
    await dispatchDue(r2.deps);
    expect((await r2.store.listMessages({})).items[0]!.blockCode).toBe("PERMANENT_REJECT");
    expect(r2.transport.sends).toHaveLength(1);
  });
});

describe("U22: callback dan bukti status", () => {
  it("callback ganda tercatat sekali; sampai hanya dengan bukti; status tanpa bukti tetap tidak diketahui", async () => {
    const r = rig();
    seedContacts(r.world, 2);
    await launch(r);
    await dispatchDue(r.deps);
    const [m1, m2] = (await r.store.listMessages({})).items;
    const ev = { eventKey: "cb-1", kind: "delivered" as const, providerRef: m1!.providerRef, occurredAt: r.store.now() };
    const a = await r.store.recordProviderEvent(ev, r.store.now());
    const b = await r.store.recordProviderEvent(ev, r.store.now());
    expect(a).toMatchObject({ recorded: true, matched: true, status: "delivered" });
    expect(b.recorded).toBe(false);
    expect(r.store.events.size).toBe(1);
    expect((await r.store.getMessage(m1!.id))!.evidenceEventId).toBe(r.store.events.get("cb-1")!.id);
    // callback telat tidak memundurkan
    await r.store.recordProviderEvent({ eventKey: "cb-0", kind: "accepted", providerRef: m1!.providerRef, occurredAt: r.store.now() }, r.store.now());
    expect((await r.store.getMessage(m1!.id))!.status).toBe("delivered");
    // pesan lain tanpa callback: tetap "diterima penyedia", tidak pernah "sampai"
    expect((await r.store.getMessage(m2!.id))!.status).toBe("accepted");
    expect((await r.store.getMessage(m2!.id))!.evidenceEventId).toBeNull();
    // callback yatim dicatat tetapi tidak mengubah pesan mana pun
    const orphan = await r.store.recordProviderEvent({ eventKey: "cb-x", kind: "delivered", providerRef: "tidak-ada", occurredAt: r.store.now() }, r.store.now());
    expect(orphan).toMatchObject({ recorded: true, matched: false, status: null });
  });

  it("pesan unknown tanpa bukti tetap unknown; callback sampai membuktikan pesan terkirim", async () => {
    const r = rig();
    r.transport.setScript("timeout_received");
    seedContacts(r.world, 1);
    await launch(r);
    await dispatchDue(r.deps);
    const m = (await r.store.listMessages({})).items[0]!;
    expect(m.status).toBe("unknown");
    const ev = r.transport.progress(m.dedupKey, "delivered")!;
    const res = await r.store.recordProviderEvent({ eventKey: ev.eventKey, kind: "delivered", idempotencyKey: m.dedupKey, providerRef: ev.providerRef, occurredAt: r.store.now() }, r.store.now());
    expect(res.status).toBe("delivered");
  });
});

describe("jeda, batal, henti darurat dan pemulihan", () => {
  it("jeda menahan antrean, lanjut melepas, batal membatalkan sisa tetapi tidak yang sudah keluar", async () => {
    const r = rig();
    seedContacts(r.world, 6);
    const { id } = await launch(r);
    await dispatchDue(r.deps, { limit: 2 });
    await pause(r.deps, r.owner, id);
    await dispatchDue(r.deps);
    expect(r.transport.sends).toHaveLength(2);
    expect((await r.store.countByStatus({ broadcastId: id })).held).toBe(4);
    await resume(r.deps, r.owner, id);
    r.world.advance(16);
    await dispatchDue(r.deps, { limit: 2 });
    expect(r.transport.sends).toHaveLength(4);
    const c = await cancel(r.deps, r.owner, id, { reason: "Salah segmen" });
    expect(c.cancelled).toBe(2);
    r.world.advance(30);
    await dispatchDue(r.deps);
    expect(r.transport.sends).toHaveLength(4);
    const st = await r.store.countByStatus({ broadcastId: id });
    expect(st.accepted).toBe(4);
    expect(st.cancelled).toBe(2);
    expect(await code(cancel(r.deps, r.owner, id, { reason: "lagi" }))).toBe("BAD_STATE");
  });

  it("CS dapat menjeda dan menghentikan, tetapi tidak dapat melanjutkan atau memulihkan", async () => {
    const r = rig();
    seedContacts(r.world, 3);
    const { id } = await launch(r);
    await pause(r.deps, csActor, id);
    expect(await code(resume(r.deps, csActor, id))).toBe("FORBIDDEN");
    await emergencyStop(r.deps, csActor, { reason: "Ada keluhan massal" });
    expect(await code(recover(r.deps, csActor, { reason: "ok", confirm_payments: true, confirm_optouts: true, confirm_sent: true }))).toBe("FORBIDDEN");
  });

  it("henti darurat menahan semua pengiriman sampai pemulihan; pemulihan menolak bila ada pesan unknown", async () => {
    const r = rig();
    r.transport.setScript((_, n) => (n === 1 ? "timeout_lost" : "accept"));
    seedContacts(r.world, 4);
    await launch(r);
    await dispatchDue(r.deps, { limit: 1 }); // satu pesan timeout (unknown)
    await emergencyStop(r.deps, r.owner, { reason: "Uji henti darurat" });
    r.world.advance(20);
    await dispatchDue(r.deps);
    expect(r.transport.sends).toHaveLength(1);
    expect(await code(recover(r.deps, r.owner, { reason: "sudah aman", confirm_payments: true, confirm_optouts: true, confirm_sent: true }))).toBe("UNRESOLVED_MESSAGES");
    const unk = (await r.store.listMessages({ status: ["unknown"] })).items[0]!;
    await checkMessageStatus(r.deps, unk.id);
    await recover(r.deps, r.owner, { reason: "sudah aman", confirm_payments: true, confirm_optouts: true, confirm_sent: true });
    r.world.advance(20);
    await dispatchDue(r.deps);
    expect(r.transport.sends.length).toBeGreaterThan(3);
    expect(await code(recover(r.deps, r.owner, { reason: "lagi", confirm_payments: true, confirm_optouts: true, confirm_sent: true }))).toBe("NOT_HALTED");
  });

  it("pemulihan memeriksa ulang setiap pesan: yang kini STOP tidak ikut terkirim", async () => {
    const r = rig();
    const ids = seedContacts(r.world, 3);
    await launch(r);
    await emergencyStop(r.deps, r.owner, { reason: "Uji" });
    r.world.contacts.get(ids[0]!)!.consent = "revoked";
    await recover(r.deps, r.owner, { reason: "aman", confirm_payments: true, confirm_optouts: true, confirm_sent: true });
    await dispatchDue(r.deps);
    expect(r.transport.sends).toHaveLength(2);
  });
});
