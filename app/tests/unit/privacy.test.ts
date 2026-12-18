// Retensi dan permintaan data pelanggan (A3): domain murni, izin, dan API mode demo (in-memory).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { actAs, currentTestSession, get, send } from "./api-helpers";

vi.mock("@/server/session", () => ({ getSession: async () => currentTestSession() }));

import { GET as getRetention, PUT as putRetention } from "@/app/api/v1/privacy/retention/route";
import { POST as postRun } from "@/app/api/v1/privacy/retention/run/route";
import { GET as getRequests, POST as postRequest } from "@/app/api/v1/privacy/requests/route";
import { demoUserByRole } from "@/demo/users";
import { can, ROLES, SENSITIVE_PERMISSIONS } from "@/domain/permissions";
import { AWAITING_OWNER, cutoffFor, erasureRequestSchema, PROPOSED_RETENTION, RETENTION_KINDS, RETENTION_SPECS, retentionPolicySchema, scheduleSlot } from "@/domain/retention";
import { simulationContext } from "@/server/auth";
import * as demo from "@/server/crm/demo";
import { resetMemorySettings } from "@/server/ops/settings";
import type { DataRequestResult, DataRequestsResponse, RetentionResponse } from "@/types/ops";

describe("domain retensi", () => {
  it("setiap jenis punya usulan di atas batas bawah dan label menunggu keputusan pemilik", () => {
    expect(AWAITING_OWNER).toBe("menunggu keputusan pemilik");
    for (const k of RETENTION_KINDS) {
      const s = RETENTION_SPECS[k];
      expect(s.proposed_days).toBeGreaterThanOrEqual(s.min_days);
      expect(s.label.length).toBeGreaterThan(3);
    }
    expect(retentionPolicySchema.safeParse(PROPOSED_RETENTION).success).toBe(true);
  });
  it("jenis wajib dari tugas ada: webhook, inbox, live, pesan, telepon tidak aktif, audit, ekspor", () => {
    for (const k of ["webhook_payload", "inbox_rows", "live_payload", "message_history", "inactive_phone", "audit_log", "export_files"]) expect(RETENTION_KINDS).toContain(k);
  });
  it("nilai di bawah batas bawah ditolak, kunci asing ditolak", () => {
    expect(retentionPolicySchema.safeParse({ ...PROPOSED_RETENTION, live_payload: 1 }).success).toBe(false);
    expect(retentionPolicySchema.safeParse({ ...PROPOSED_RETENTION, audit_log: 30 }).success).toBe(false);
    expect(retentionPolicySchema.safeParse({ ...PROPOSED_RETENTION, lain: 5 }).success).toBe(false);
    expect(retentionPolicySchema.safeParse({ ...PROPOSED_RETENTION, audit_log: 400.5 }).success).toBe(false);
  });
  it("batas waktu dan slot harian 20.00 UTC (03.00 WIB)", () => {
    expect(cutoffFor(new Date("2026-12-18T00:00:00Z"), 30).toISOString()).toBe("2026-11-18T00:00:00.000Z");
    const s = scheduleSlot(new Date("2026-12-18T05:10:00Z"));
    expect(s.key).toBe("2026-12-18");
    expect(s.runAt.toISOString()).toBe("2026-12-18T20:00:00.000Z");
  });
  it("permintaan data: alasan minimal 10 karakter; koreksi butuh nama; hapus tanpa nama", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    expect(erasureRequestSchema.safeParse({ contact_id: id, kind: "erase", reason: "singkat" }).success).toBe(false);
    expect(erasureRequestSchema.safeParse({ contact_id: id, kind: "erase", reason: "permintaan pelanggan via email" }).success).toBe(true);
    expect(erasureRequestSchema.safeParse({ contact_id: id, kind: "correct", reason: "salah ketik nama" }).success).toBe(false);
    expect(erasureRequestSchema.safeParse({ contact_id: id, kind: "correct", reason: "salah ketik nama", display_name: "Budi" }).success).toBe(true);
    expect(erasureRequestSchema.safeParse({ contact_id: id, kind: "erase", reason: "permintaan pelanggan via email", display_name: "Budi" }).success).toBe(false);
  });
});

describe("izin privacy.manage", () => {
  it("hanya pemilik, dan sensitif (MFA segar 10 menit)", () => {
    for (const r of ROLES) expect(can(r, "privacy.manage")).toBe(r === "owner");
    expect(SENSITIVE_PERMISSIONS["privacy.manage"]?.maxAgeSec).toBe(600);
  });
});

describe("API retensi dan permintaan data (mode demo)", () => {
  beforeEach(() => {
    demo.resetDemoCrm();
    resetMemorySettings();
    actAs("owner");
  });
  const ownerCtx = simulationContext(demoUserByRole("owner"), "demo");
  const firstContact = () => demo.listContacts(ownerCtx, { tab: "all", cursor: 0, limit: 5 }).items[0]!.id;
  const view = async () => (await (await getRetention(get("/privacy/retention"))).json()) as RetentionResponse;
  const reason = "permintaan pelanggan lewat email";

  it("tanpa keputusan: semua nilai usulan dan keputusan 'proposed'", async () => {
    const v = await view();
    expect(v.decision).toBe("proposed");
    expect(v.items.map((i) => i.kind)).toEqual([...RETENTION_KINDS]);
    for (const i of v.items) expect(i.days).toBe(i.proposed_days);
    expect(v.runner).toBe("demo");
  });
  it("menyimpan nilai valid = decided; nilai di bawah batas bawah 422", async () => {
    const bad = await putRetention(send("PUT", "/privacy/retention", { policy: { ...PROPOSED_RETENTION, live_payload: 1 } }));
    expect(bad.status).toBe(422);
    const ok = await putRetention(send("PUT", "/privacy/retention", { policy: { ...PROPOSED_RETENTION, message_history: 400 } }));
    expect(ok.status).toBe(200);
    const v = (await ok.json()) as RetentionResponse;
    expect(v.decision).toBe("decided");
    expect(v.items.find((i) => i.kind === "message_history")!.days).toBe(400);
  });
  it("run di demo hanya pratinjau (tanpa data jangka panjang)", async () => {
    const r = await postRun(send("POST", "/privacy/retention/run", {}));
    expect(r.status).toBe(200);
    const v = (await r.json()) as RetentionResponse;
    expect(Object.values(v.preview!).every((n) => n === 0)).toBe(true);
  });
  it("peran selain pemilik ditolak di semua rute privasi", async () => {
    const id = firstContact();
    for (const role of ["marketing", "cs", "finance", "viewer"] as const) {
      actAs(role);
      expect((await getRetention(get("/privacy/retention"))).status).toBe(403);
      expect((await putRetention(send("PUT", "/privacy/retention", { policy: PROPOSED_RETENTION }))).status).toBe(403);
      expect((await postRun(send("POST", "/privacy/retention/run", {}))).status).toBe(403);
      expect((await getRequests(get("/privacy/requests"))).status).toBe(403);
      expect((await postRequest(send("POST", "/privacy/requests", { contact_id: id, kind: "erase", reason }))).status).toBe(403);
    }
  });
  it("alasan wajib: kurang dari 10 karakter 422 dan data tidak berubah", async () => {
    const id = firstContact();
    const before = demo.getContact(ownerCtx, id).contact.name;
    expect((await postRequest(send("POST", "/privacy/requests", { contact_id: id, kind: "erase", reason: "singkat" }))).status).toBe(422);
    expect(demo.getContact(ownerCtx, id).contact.name).toBe(before);
  });
  it("hapus: nama diganti, izin dicabut, tercatat; ulang tidak mengubah apa pun; koreksi sesudahnya ditolak", async () => {
    const id = firstContact();
    const r = await postRequest(send("POST", "/privacy/requests", { contact_id: id, kind: "erase", reason }));
    expect(r.status).toBe(200);
    const res = (await r.json()) as DataRequestResult;
    expect(res).toMatchObject({ ok: true, kind: "erase", already: false });
    const detail = demo.getContact(ownerCtx, id);
    expect(detail.contact.name).toBe("Pelanggan dihapus");
    expect(detail.consent.marketing).toBe("revoked");
    const again = (await (await postRequest(send("POST", "/privacy/requests", { contact_id: id, kind: "erase", reason }))).json()) as DataRequestResult;
    expect(again.already).toBe(true);
    const list = (await (await getRequests(get("/privacy/requests"))).json()) as DataRequestsResponse;
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ kind: "erase", contact_id: id, reason });
    expect(JSON.stringify(list)).not.toMatch(/\+?62\d{8,}/);
    const fix = await postRequest(send("POST", "/privacy/requests", { contact_id: id, kind: "correct", reason, display_name: "Budi" }));
    expect(fix.status).toBe(409);
  });
  it("angka keuangan kontak tetap setelah dihapus", async () => {
    const buyer = demo.listContacts(ownerCtx, { tab: "all", cursor: 0, limit: 480 }).items.find((c) => demo.getContact(ownerCtx, c.id).purchases.paid_orders > 0)!;
    const before = demo.getContact(ownerCtx, buyer.id).purchases;
    await postRequest(send("POST", "/privacy/requests", { contact_id: buyer.id, kind: "erase", reason }));
    const after = demo.getContact(ownerCtx, buyer.id).purchases;
    expect(after.total_spent).toBe(before.total_spent);
    expect(after.paid_orders).toBe(before.paid_orders);
  });
  it("koreksi mengganti nama dan tercatat", async () => {
    const id = firstContact();
    const r = await postRequest(send("POST", "/privacy/requests", { contact_id: id, kind: "correct", reason: "nama salah ketik saat checkout", display_name: "Budi Santoso" }));
    expect(r.status).toBe(200);
    expect(demo.getContact(ownerCtx, id).contact.name).toBe("Budi Santoso");
  });
  it("kontak tidak ada: 404", async () => {
    expect((await postRequest(send("POST", "/privacy/requests", { contact_id: "00000000-0000-4000-8000-0000000000ff", kind: "erase", reason }))).status).toBe(404);
  });
});
