import { describe, expect, it } from "vitest";
import { decideSend, DEFAULT_SERVICE, kindOf, type MessageMeta, type SendFacts, type ServiceRules } from "@/domain/woowa/dispatch";
import { approve, createDraft, emergencyStop, previewAudience, recover, resolveMessage, resolveSchema, schedule } from "@/server/woowa/broadcasts";
import { checkMessageStatus, dispatchDue, reconcileUnknown } from "@/server/woowa/controller";
import { policyDto, savePolicy } from "@/server/woowa/settings";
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

const at = (hhmm: string) => new Date(`2026-12-15T${hhmm}:00+07:00`);
const service = (o: Partial<ServiceRules> = {}): ServiceRules => ({ ...DEFAULT_SERVICE, ...o });
const layanan: MessageMeta = { source: "flow", purpose: "info", mode: "simulation", attempts: 0, holds: 0, expiresAt: null };
const facts = (o: Partial<SendFacts> = {}): SendFacts => ({
  now: at("10:00"), sendEnabled: false, senderHalted: false, transportReady: true, paused: false, cancelled: false, destinationBlocked: false, consent: "granted",
  payment: "na", intent: "na", owns: "na", link: "na", versionOk: true, templateApproved: true, internalAllowed: "na", sentAuto24h: 0, sentPromo7d: 0, sentToday: 0, ...o,
});
const verdict = (m: MessageMeta, f: SendFacts) => {
  const d = decideSend(m, f);
  return d.action === "send" ? "send" : `${d.action}:${d.code}`;
};

describe("R-35 antrean basi di penyimpanan memori", () => {
  it("hanya broadcast nyata yang sudah jatuh tempo, dan dibatalkan", async () => {
    const r = rig();
    const now = r.store.now();
    const old = new Date(now.getTime() - 16 * 60_000);
    const base = { storeId: "s", sourceRef: "x", contactId: "c", destKey: "d", purpose: "promo" as const, mode: "production" as const, templateKey: "promo_umum", templateVersion: 1, holds: 0, expiresAt: null, context: {}, createdAt: old, updatedAt: old };
    await r.store.insertMessages([
      { ...base, source: "broadcast", broadcastId: "b", notBefore: old, dedupKey: "basi" },
      { ...base, source: "broadcast", broadcastId: "b", notBefore: new Date(now.getTime() + 3_600_000), dedupKey: "nanti" },
      { ...base, source: "flow", broadcastId: null, notBefore: old, dedupKey: "alur" },
    ] as never, old);
    const cutoff = new Date(now.getTime() - 15 * 60_000);
    expect(await r.store.countStaleQueue(cutoff, now)).toBe(1);
    expect(await r.store.dropStaleQueue(cutoff, now)).toBe(1);
    expect(await r.store.countStaleQueue(cutoff, now)).toBe(0);
  });
});

describe("B7 jam kirim per jenis pesan", () => {
  it("jenis pesan: hanya info dan pascabeli dari alur yang layanan; broadcast selalu promosi", () => {
    expect(kindOf("flow", "info")).toBe("layanan");
    expect(kindOf("postpurchase", "post_purchase")).toBe("layanan");
    expect(kindOf("broadcast", "info")).toBe("promosi");
    for (const p of ["promo", "upsell", "cross_sell", "payment_reminder", "checkout_recovery"] as const) expect(kindOf("flow", p)).toBe("promosi");
  });

  it("bawaan sama dengan aturan lama", () => {
    expect(verdict(layanan, facts({ now: at("19:00"), service: DEFAULT_SERVICE }))).toBe("hold:OUTSIDE_WINDOW");
    expect(verdict(layanan, facts({ sentAuto24h: 1, service: DEFAULT_SERVICE }))).toBe("cancel:FREQUENCY_LIMIT");
  });

  it("layanan sampai 21.00 bila dipilih; promosi tetap berhenti 18.00; 21.00-08.00 tidak pernah", () => {
    expect(verdict(layanan, facts({ now: at("19:00"), service: service({ endHour: 21 }) }))).toBe("send");
    expect(verdict({ ...layanan, purpose: "upsell" }, facts({ now: at("19:00"), service: service({ endHour: 21 }) }))).toBe("hold:OUTSIDE_WINDOW");
    for (const t of ["21:00", "23:30", "07:59"]) expect(verdict(layanan, facts({ now: at(t), service: service({ endHour: 21 }) })), t).toBe("hold:OUTSIDE_WINDOW");
    // nilai di luar pilihan tetap dijepit
    expect(verdict(layanan, facts({ now: at("22:00"), service: service({ endHour: 24 as 21 }) }))).toBe("hold:OUTSIDE_WINDOW");
  });

  it("batas 1 per 24 jam bisa dilepas hanya untuk layanan", () => {
    const f = facts({ sentAuto24h: 1, service: service({ skipDailyLimit: true }) });
    expect(verdict(layanan, f)).toBe("send");
    expect(verdict({ ...layanan, purpose: "upsell" }, f)).toBe("cancel:FREQUENCY_LIMIT");
  });

  it("batas pengingat per acara; STOP tetap mengalahkan semua opsi", () => {
    const s = service({ maxRemindersPerEvent: 2 });
    expect(verdict(layanan, facts({ service: s, eventReminders: 1 }))).toBe("send");
    expect(verdict(layanan, facts({ service: s, eventReminders: 2 }))).toBe("cancel:EVENT_REMINDER_LIMIT");
    expect(verdict(layanan, facts({ destinationBlocked: true, service: service({ endHour: 21, skipDailyLimit: true }) }))).toBe("cancel:OPT_OUT");
  });

  it("hanya pemilik yang menyimpan; nomor dinormalkan, disamarkan, dan tidak terhapus bila tidak dikirim", async () => {
    const r = rig();
    const input = { service: { end_hour: 21 as const, skip_daily_limit: true, max_reminders_per_event: 2 }, internal_numbers: ["0812 3000 0001", "+6281230000001"] };
    expect(await code(savePolicy(r.deps, csActor, input))).toBe("FORBIDDEN");
    const dto = await savePolicy(r.deps, r.owner, input);
    expect(dto.internal_numbers).toHaveLength(1);
    expect(JSON.stringify(dto)).not.toContain("81230000001");
    await savePolicy(r.deps, r.owner, { service: input.service });
    expect((await r.store.getPolicy()).internalNumbers).toEqual(["+6281230000001"]);
    expect(await code(savePolicy(r.deps, r.owner, { ...input, internal_numbers: ["123"] }))).toBe("INVALID_NUMBER");
    const customer = r.world.phoneOf(seedContacts(r.world, 1)[0]!)!;
    expect(await code(savePolicy(r.deps, r.owner, { ...input, internal_numbers: ["081230000001", customer] }))).toBe("NUMBER_IS_CONTACT");
    expect(policyDto(await r.store.getPolicy()).promotion.end_hour).toBe(18);
  });
});

async function launch(r: Rig) {
  const b = await createDraft(r.deps, r.owner, promoInput());
  await previewAudience(r.deps, r.owner, b.id);
  const ap = await approve(r.deps, r.owner, b.id, { revision: b.revision, version: b.version });
  await schedule(r.deps, r.owner, b.id, { revision: ap.revision, scheduled_at: null });
  return b.id;
}
/** n pesan unknown, sisanya terkirim. */
async function withUnknown(n: number, total = 3, script: "timeout_lost" | "timeout_received" = "timeout_lost") {
  const r = rig();
  r.transport.setScript((_, i) => (i <= n ? script : "accept"));
  seedContacts(r.world, total);
  const id = await launch(r);
  await dispatchDue(r.deps);
  const unknown = (await r.store.listMessages({ status: ["unknown"] })).items;
  expect(unknown).toHaveLength(n);
  return { r, id, unknown };
}
const answer = { reason: "sudah dicek di WhatsApp" };

describe("pesan unknown", () => {
  it("putusan pemilik: terkirim dan tidak terkirim; broadcast selesai; tidak ada kirim ulang; teraudit", async () => {
    const { r, id, unknown } = await withUnknown(2);
    const sends = r.transport.sends.length;
    await resolveMessage(r.deps, r.owner, unknown[0]!.id, resolveSchema.parse({ outcome: "sent", evidence: "centang dua, +62 812-3456-7890", ...answer }));
    await resolveMessage(r.deps, r.owner, unknown[1]!.id, resolveSchema.parse({ outcome: "not_sent", ...answer }));
    const a = (await r.store.getMessage(unknown[0]!.id))!;
    const b = (await r.store.getMessage(unknown[1]!.id))!;
    expect([a.status, a.resolution]).toEqual(["accepted", "owner_sent"]);
    expect([b.status, b.resolution, b.blockCode]).toEqual(["failed", "owner_not_sent", "OWNER_NOT_SENT"]);
    expect((await r.store.getBroadcast(id))!.status).toBe("completed");
    expect(JSON.stringify(r.store.auditLog)).not.toContain("3456");
    r.world.advance(120);
    await dispatchDue(r.deps);
    await reconcileUnknown(r.deps, { minAgeMinutes: 0 });
    expect(r.transport.sends).toHaveLength(sends);
    expect(await code(resolveMessage(r.deps, r.owner, a.id, resolveSchema.parse({ outcome: "not_sent", ...answer })))).toBe("NOT_UNCERTAIN");
  });

  it("terkirim wajib bukti, alasan wajib, dan bukan pemilik ditolak", async () => {
    expect(resolveSchema.safeParse({ outcome: "sent", ...answer }).success).toBe(false);
    expect(resolveSchema.safeParse({ outcome: "not_sent" }).success).toBe(false);
    const { r, unknown } = await withUnknown(1);
    expect(await code(resolveMessage(r.deps, csActor, unknown[0]!.id, resolveSchema.parse({ outcome: "not_sent", ...answer })))).toBe("FORBIDDEN");
  });

  it("recover lanjut dengan unknown ditandai: tidak dihitung lagi, tidak diperiksa ulang otomatis, tidak dikirim ulang", async () => {
    const { r, unknown } = await withUnknown(1);
    const base = { reason: "aman", confirm_payments: true as const, confirm_optouts: true as const };
    await emergencyStop(r.deps, r.owner, { reason: "Uji" });
    expect(await code(recover(r.deps, r.owner, { ...base, confirm_sent: true }))).toBe("UNRESOLVED_MESSAGES");
    await expect(recover(r.deps, r.owner, { ...base, accept_unknown: true })).resolves.toEqual({ halted: false, left_unknown: 1 });
    const m = (await r.store.getMessage(unknown[0]!.id))!;
    expect([m.status, m.resolution]).toEqual(["unknown", "left_unknown"]);
    expect(await r.store.unresolvedCount()).toBe(0);
    r.world.advance(120);
    await reconcileUnknown(r.deps, { minAgeMinutes: 0 });
    await dispatchDue(r.deps);
    expect(r.transport.sends).toHaveLength(3);
    // pemeriksaan manual yang tidak menemukan pesan tidak mengantrekannya lagi
    expect(await checkMessageStatus(r.deps, m.id)).toBe("unknown");
  });

  it("recover tetap menolak pesan yang masih sedang dikirim; yang ditinggal lama boleh ditandai", async () => {
    const r = rig();
    seedContacts(r.world, 1);
    await launch(r);
    const id = (await r.store.listMessages({})).items[0]!.id;
    await r.store.withDestination((await r.store.getMessage(id))!.destKey, (d) => d.claimSending(id, r.world.now()));
    await emergencyStop(r.deps, r.owner, { reason: "Uji" });
    const go = () => recover(r.deps, r.owner, { reason: "aman", confirm_payments: true, confirm_optouts: true, accept_unknown: true });
    expect(await code(go())).toBe("STILL_SENDING");
    expect(await code(resolveMessage(r.deps, r.owner, id, resolveSchema.parse({ outcome: "not_sent", ...answer })))).toBe("NOT_UNCERTAIN");
    r.world.advance(11);
    await expect(go()).resolves.toMatchObject({ left_unknown: 1 });
  });
});
