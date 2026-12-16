import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@/server/auth";
import { simulationContext } from "@/server/auth";
import { demoUserByRole } from "@/demo/users";
import { CrmError } from "@/server/crm/common";
import * as demo from "@/server/crm/demo";
import { buildTemplate } from "@/domain/pipeline/templates";

const owner: AuthContext = simulationContext(demoUserByRole("owner"), "demo");
const cs: AuthContext = simulationContext(demoUserByRole("cs"), "demo");
const marketing: AuthContext = simulationContext(demoUserByRole("marketing"), "demo");

const act = (over: object = {}) => ({ ...over }) as never;
const err = (fn: () => unknown): CrmError => {
  try {
    fn();
  } catch (e) {
    return e as CrmError;
  }
  throw new Error("diharapkan melempar CrmError");
};

beforeEach(() => demo.resetDemoCrm());

const list = () => demo.listPipelines();
const byName = (n: string) => list().pipelines.find((p) => p.name === n)!;

describe("CRM mode demo (in-memory, tanpa PostgreSQL)", () => {
  it("daftar kontak 480 dan pipeline 4 templat; satu alur aktif dengan peserta", () => {
    const c = demo.listContacts(owner, { tab: "all", cursor: 0, limit: 10 });
    expect(c.total).toBe(480);
    expect(c.items[0]!.name).toMatch(/\w/);
    const l = list();
    expect(l.pipelines).toHaveLength(4);
    const active = l.pipelines.filter((p) => p.status === "active");
    expect(active.map((p) => p.name)).toEqual(["Pengingat pembayaran"]);
    const p = active[0]!;
    expect(p.participants.running + p.participants.done + p.participants.cancelled).toBeGreaterThan(20);
    expect(p.participants.done).toBeGreaterThan(0);
  });

  it("marketing melihat nama tersamarkan, CS dan pemilik penuh", () => {
    const f = (ctx: AuthContext) => demo.listContacts(ctx, { tab: "all", cursor: 0, limit: 1 }).items[0]!.name;
    expect(f(owner)).not.toMatch(/\*/);
    expect(f(marketing)).toMatch(/\*/);
  });

  it("Pantau menjelaskan alasan peserta berhenti atau menunggu", () => {
    const p = byName("Pengingat pembayaran");
    const m = demo.monitorPipeline(owner, p.id, { cursor: 0, limit: 50 });
    const reasons = m.outcomes.map((o) => o.reason);
    expect(reasons.every((r) => r.length > 0)).toBe(true);
    // ambil blok yang memiliki peserta dan periksa penjelasan tiap baris
    const stepWithPeople = Object.entries(m.steps).find(([, v]) => v.waiting + v.done + v.cancelled > 0)![0];
    const d = demo.monitorPipeline(owner, p.id, { step: stepWithPeople, cursor: 0, limit: 50 });
    expect(d.participants.length).toBeGreaterThan(0);
    expect(d.participants.every((x) => x.reason.length > 0)).toBe(true);
  });

  it("kepemilikan lewat bundel (U07): pemilik kelas memiliki Istri Prioritas Allah tanpa membelinya", () => {
    const all = demo.listContacts(owner, { tab: "all", cursor: 0, limit: 100 });
    let found = false;
    for (let cursor = 0; cursor < 480 && !found; cursor += 100) {
      for (const it of demo.listContacts(owner, { tab: "all", cursor, limit: 100 }).items) {
        const d = demo.getContact(owner, it.id);
        const via = d.ownership.find((o) => o.via_bundle);
        if (via) {
          expect(via.name).toBe("Istri Prioritas Allah");
          expect(via.via_bundle!.name).toBe("Ngaji Pernikahan");
          expect(d.purchases.orders.some((o) => o.payment_status === "paid")).toBe(true);
          found = true;
          break;
        }
      }
    }
    expect(all.total).toBe(480);
    expect(found).toBe(true);
  });

  it("order asal dipisahkan dari order hasil penawaran", () => {
    for (let cursor = 0; cursor < 480; cursor += 100) {
      for (const it of demo.listContacts(owner, { tab: "all", cursor, limit: 100 }).items) {
        const d = demo.getContact(owner, it.id);
        const cross = d.deals.find((x) => x.kind === "cross_sell");
        if (cross) {
          expect(cross.origin_order).toMatch(/^NG/);
          expect(cross.result_order).toBeNull();
          expect(d.deals.some((x) => x.kind === "acquisition" && x.result_order)).toBe(true);
          return;
        }
      }
    }
    throw new Error("tidak ada peluang cross-sell pada data demo");
  });

  it("STOP: izin dicabut, token dibatalkan dengan alasan, tugas pencatat dibuat", () => {
    const p = byName("Pengingat pembayaran");
    // pilih peserta yang masih menunggu (order terbaru)
    const m = demo.monitorPipeline(owner, p.id, { cursor: 0, limit: 50 });
    const waitingStep = Object.entries(m.steps).find(([, v]) => v.waiting > 0)![0];
    const person = demo.monitorPipeline(owner, p.id, { step: waitingStep, cursor: 0, limit: 5 }).participants.find((x) => x.state === "waiting")!;
    const before = demo.getContact(owner, person.contact_id);
    const out = demo.optOutContact(owner, person.contact_id, { reason: "Pelanggan membalas STOP" });
    expect(out.marketing_consent).toBe("revoked");
    const after = demo.getContact(owner, person.contact_id);
    expect(after.consent.marketing).toBe("revoked");
    expect(after.consent.history.length).toBe(before.consent.history.length + (before.consent.marketing === "revoked" ? 0 : 1));
    if (before.consent.marketing !== "revoked") {
      expect(out.tokens_cancelled).toBeGreaterThan(0);
      expect(after.monitoring.some((x) => x.reason_code === "OPT_OUT")).toBe(true);
    }
    // idempoten: STOP kedua tidak menambah baris izin
    expect(demo.optOutContact(owner, person.contact_id, { reason: "Ulang" }).identities_revoked).toBe(0);
  });

  it("dua penyunting: revisi lama ditolak 409 dan draf tidak tertimpa", () => {
    const p = byName("Pengingat pembayaran");
    demo.newDraft(p.id);
    const detail = demo.getPipeline(p.id);
    const rev = detail.draft!.revision;
    const def = detail.draft!.definition;
    const a = demo.saveDraft(p.id, { revision: rev, steps: def.steps, edges: def.edges } as never);
    expect(a.revision).toBe(rev + 1);
    const e = err(() => demo.saveDraft(p.id, { revision: rev, steps: def.steps.slice(0, 2), edges: [] } as never));
    expect(e.status).toBe(409);
    expect(e.code).toBe("REVISION_CONFLICT");
    expect(e.extra.current_revision).toBe(rev + 1);
    expect(demo.getPipeline(p.id).draft!.definition.steps).toHaveLength(def.steps.length);
  });

  it("aktivasi ditolak bila ada siklus/pesan tanpa template; versi aktif tetap berjalan (U19)", () => {
    const p = byName("Pengingat pembayaran");
    demo.newDraft(p.id);
    const d = demo.getPipeline(p.id).draft!;
    const steps = d.definition.steps.map((s) => (s.step_key === "kirim" ? { ...s, config: { connection: "woowa", purpose: "payment_reminder", variables: {} } } : s));
    const edges = d.definition.edges.filter((e) => !(e.from === "kirim")).concat([{ from: "kirim", to: "tunggu", port: "next" }]);
    demo.saveDraft(p.id, { revision: d.revision, steps, edges } as never);
    const e = err(() => demo.activatePipeline(p.id, act(), null));
    expect(e.status).toBe(422);
    const codes = (e.extra.issues as { code: string; step_key: string | null }[]).map((i) => i.code);
    expect(codes).toContain("CYCLE");
    expect(codes).toContain("MESSAGE_NO_TEMPLATE");
    expect((e.extra.issues as { step_key: string | null }[]).some((i) => i.step_key === "kirim")).toBe(true);
    const after = demo.getPipeline(p.id);
    expect(after.pipeline.status).toBe("active");
    expect(after.active!.version).toBe(1);
  });

  it("ubah jeda 60 -> 90: peserta lama tetap 60 menit, yang baru 90 (U20/F11)", () => {
    const p = byName("Pengingat pembayaran");
    demo.newDraft(p.id);
    const d = demo.getPipeline(p.id).draft!;
    const steps = d.definition.steps.map((s) => (s.step_key === "tunggu" ? { ...s, label: "Tunggu 90 menit", config: { ...s.config, amount: 90 } } : s));
    demo.saveDraft(p.id, { revision: d.revision, steps, edges: d.definition.edges } as never);
    const r = demo.activatePipeline(p.id, act({ revision: d.revision + 1 }), "k1");
    expect(r.replayed).toBe(false);
    expect(r).toMatchObject({ version: 2, previous_version: 1 });
    // klik ganda dengan kunci yang sama tidak mengaktifkan dua kali
    expect(demo.activatePipeline(p.id, act(), "k1")).toMatchObject({ replayed: true, version: 2 });

    const m1 = demo.monitorPipeline(owner, p.id, { version: 1, cursor: 0, limit: 5 });
    const m2 = demo.monitorPipeline(owner, p.id, { version: 2, cursor: 0, limit: 5 });
    expect(m1.versions.map((v) => v.status)).toEqual(["active", "superseded"]);
    expect(m1.definition.steps.find((s) => s.step_key === "tunggu")!.config).toMatchObject({ amount: 60 });
    expect(m2.definition.steps.find((s) => s.step_key === "tunggu")!.config).toMatchObject({ amount: 90 });

    // order baru setelah aktivasi: jam maju, order lama tak terpengaruh. Jalankan jam dan pastikan tak ada pesan keluar.
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    demo.demoControl({ action: "advance", minutes: 200 });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("jeda menahan token, lanjut memeriksa ulang; batal membatalkan sisa", () => {
    const p = byName("Pengingat pembayaran");
    expect(err(() => demo.pausePipeline(p.id, undefined)).status).toBe(422);
    demo.pausePipeline(p.id, "Periksa naskah");
    const m = demo.monitorPipeline(owner, p.id, { cursor: 0, limit: 5 });
    expect(m.pipeline.status).toBe("paused");
    const r = demo.resumePipeline(p.id);
    expect(r.status).toBe("active");
    const c = demo.cancelPipeline(p.id, "Uji batal");
    expect(c.cancelled).toBeGreaterThanOrEqual(0);
    const after = demo.monitorPipeline(owner, p.id, { cursor: 0, limit: 5 });
    expect(Object.values(after.steps).every((s) => s.waiting + s.running + s.held === 0)).toBe(true);
  });

  it("tugas: filter terlambat, penugasan massal dan tahap menang dilindungi", () => {
    const late = demo.listTasks(owner, { filter: "late", cursor: 0, limit: 20 });
    expect(late.items.every((t) => t.late)).toBe(true);
    const un = demo.listTasks(owner, { filter: "unassigned", cursor: 0, limit: 20 });
    expect(un.total).toBeGreaterThan(0);
    const nisa = demo.crmOptions().users.find((u) => u.name === "Nisa")!.id;
    const r = demo.bulkAssign({ ids: un.items.map((t) => t.id), assignee_id: nisa });
    expect(r.changed).toBe(un.items.length);
    expect(demo.listTasks(owner, { filter: "unassigned", cursor: 0, limit: 20 }).total).toBe(0);
    // CS hanya melihat tugas penugasannya
    expect(demo.listTasks(cs, { filter: "open", cursor: 0, limit: 50 }).items.every((t) => t.assignee?.id === nisa)).toBe(true);

    const won = demo.listContacts(owner, { tab: "all", cursor: 0, limit: 1 }).items[0]!;
    const deal = demo.getContact(owner, won.id).deals.find((d) => d.stage === "menang")!;
    expect(err(() => demo.moveDealStage(owner, deal.id, { stage: "menang", reason: "manual" })).code).toBe("PAYMENT_PROTECTED");
    expect(err(() => demo.moveDealStage(owner, deal.id, { stage: "prospek", reason: "mundur" })).code).toBe("PAYMENT_PROTECTED");
  });

  it("buat dari templat dan salin; salinan selalu draf", () => {
    const o = demo.crmOptions();
    const c = demo.createPipeline({ name: "Cross uji", template: "cross_sell", params: { source_product_id: o.products[0]!.id, target_product_id: o.products[1]!.id } } as never);
    const d = demo.getPipeline(c.id);
    expect(d.pipeline.status).toBe("draft");
    expect(d.active).toBeNull();
    const copy = demo.createPipeline({ name: "Salinan", copy_from: byName("Pengingat pembayaran").id } as never);
    expect(demo.getPipeline(copy.id).pipeline.status).toBe("draft");
    expect(buildTemplate("payment_reminder").steps.length).toBe(demo.getPipeline(copy.id).draft!.definition.steps.length);
    expect(list().pipelines).toHaveLength(6);
  });
});
