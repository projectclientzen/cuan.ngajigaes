// Audit jalur kirim WooWa (KEAMANAN.md 3m, R-67 dst): bagian tanpa database.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { firstName } from "@/domain/woowa/templates";
import { loadEnv } from "@/server/env";
import { selectTransport } from "@/server/woowa";
import { approve, createDraft, emergencyStop, previewAudience, schedule } from "@/server/woowa/broadcasts";
import { dispatchDue } from "@/server/woowa/controller";
import { linkAllowed } from "@/server/woowa/locked";
import { NotifapiTransport } from "@/server/woowa/notifapi";
import type { RecordingTransport } from "@/server/woowa/recording";
import type { SendRequest } from "@/server/woowa/transport";
import { LIVE_IDENTITY_KEY, LIVE_MFA_KEY, LIVE_SESSION_SECRET } from "../kunci-uji-live";
import { promoInput, rig, seedContacts } from "./woowa-world";

const live = { SESSION_SECRET: LIVE_SESSION_SECRET, APP_MODE: "live", DATABASE_URL: "postgres://x", MFA_ENCRYPTION_KEY: LIVE_MFA_KEY, IDENTITY_KEY: LIVE_IDENTITY_KEY };
const request = (over: Partial<SendRequest> = {}): SendRequest => ({ idempotencyKey: "k", to: "+6281299900001", text: "uji", template: { key: "x", version: 1 }, ...over });

describe("R-67 dan R-77: perekam live dengan kirim mati", () => {
  it("tidak otoritatif, tidak bisa mencari, dan tidak menyimpan nomor atau isi", async () => {
    const t = selectTransport(loadEnv(live), {}) as RecordingTransport;
    expect(t.authoritativeLookup).toBe(false);
    expect((await t.send(request())).kind).toBe("accepted");
    expect(t.sends).toHaveLength(0);
    expect(t.provider.size).toBe(0);
    expect(await t.lookup("k")).toEqual({ kind: "error" });
  });
});

describe("R-69: keadaan dicek lagi tepat sebelum POST kirim", () => {
  it("adaptor nyata tidak mengirim bila jawabannya sudah tidak boleh", async () => {
    const calls: string[] = [];
    const server = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        calls.push(req.url!.slice(1));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ msg_id: "WW" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    delete (globalThis as { __ngWoowaGate?: unknown }).__ngWoowaGate;
    const t = new NotifapiTransport({ key: "KUNCI-TIRUAN", mode: "test", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
    await expect(t.send(request({ stillAllowed: async () => false }))).rejects.toThrow(/aturan kirim berubah/);
    expect(calls).not.toContain("async_send_message");
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("pengendali menjawab tidak boleh sesudah henti darurat, boleh bila tidak ada perubahan", async () => {
    const r = rig();
    seedContacts(r.world, 2);
    const b = await createDraft(r.deps, r.owner, promoInput());
    await previewAudience(r.deps, r.owner, b.id);
    const ap = await approve(r.deps, r.owner, b.id, { revision: b.revision, version: b.version });
    await schedule(r.deps, r.owner, b.id, { revision: ap.revision, scheduled_at: null });
    const answers: boolean[] = [];
    const send = r.transport.send.bind(r.transport);
    r.transport.send = async (req) => {
      answers.push(await req.stillAllowed!());
      if (answers.length === 1) {
        await emergencyStop(r.deps, r.owner, { reason: "uji henti di tengah kirim" });
        answers.push(await req.stillAllowed!());
      }
      return send(req);
    };
    await dispatchDue(r.deps);
    expect(answers).toEqual([true, false]);
  });
});

describe("R-71: nama dari checkout tidak bisa menyisipkan tautan", () => {
  it("hanya kata berbentuk nama yang dipakai", () => {
    for (const bad of ["bit.ly/xyz", "www.jahat.com", "https://x.id", "wa.me/62812", "+628123", "_Budi_", "~x~", "`x`", "a@b.com", "x".repeat(31), "", "  "]) expect(firstName(bad)).toBe("Kak");
    for (const [name, want] of [["Siti Aminah", "Siti"], ["*Budi*", "Budi"], ["Nur'aini", "Nur'aini"], ["Ma’ruf", "Ma’ruf"], ["M. Iqbal", "M."], ["Abdul-Rahman", "Abdul-Rahman"], ["Dewi, S.Pd", "Dewi"]] as const) expect(firstName(name)).toBe(want);
  });
});

describe("R-72: daftar host tautan", () => {
  const env = { WOOWA_LINK_HOSTS: "ngajigaes.id, toko.scalev.id" };
  it("host persis atau subdomain lewat https; kosong = tidak ada", () => {
    for (const ok of ["https://ngajigaes.id/a", "https://lp.ngajigaes.id/b?x=1", "https://toko.scalev.id/p"]) expect(linkAllowed(ok, env)).toBe(true);
    for (const bad of ["http://ngajigaes.id", "https://ngajigaes.id.jahat.com", "https://jahatngajigaes.id", "https://lain.scalev.id", "https://jahat.com@ngajigaes.id/", "https://ngajigaes.id\\@jahat.com", "https://ngajigaes.id/ https://jahat.com", "javascript:alert(1)", "bukan url"]) expect(linkAllowed(bad, env)).toBe(false);
    expect(linkAllowed("https://ngajigaes.id/a", {})).toBe(false);
  });
});

describe("R-72: persetujuan broadcast nyata menolak host asing", () => {
  it("LINK_DOMAIN bila adaptor nyata; broadcast simulasi tetap boleh", async () => {
    const r = rig({ sendEnabled: true });
    seedContacts(r.world, 1);
    Object.assign(r.transport, { real: true });
    const sim = await createDraft(r.deps, r.owner, promoInput());
    await expect(approve(r.deps, r.owner, sim.id, { revision: sim.revision, version: sim.version })).resolves.toMatchObject({ status: "approved" });
    const nyata = await createDraft(r.deps, r.owner, promoInput({ mode: "production" }));
    await expect(approve(r.deps, r.owner, nyata.id, { revision: nyata.revision, version: nyata.version })).rejects.toMatchObject({ code: "LINK_DOMAIN" });
  });
});

describe("R-79: worker utama tidak pernah mengirim lewat adaptor nyata", () => {
  it("pekerjaan broadcast.dispatch berhenti bila transport nyata, jalan bila perekam", async () => {
    for (const real of [true, false]) {
      vi.resetModules();
      const tick = vi.fn();
      vi.doMock("@/server/woowa", () => ({ selectTransport: () => ({ real }) }));
      vi.doMock("@/server/woowa/tick", () => ({ woowaTick: tick, depsFor: vi.fn() }));
      vi.doMock("@/server/crm/common", () => ({ crmNow: async () => new Date() }));
      await import("../../workers/woowa");
      const { getHandler } = await import("../../workers/registry");
      await getHandler("outbox", "broadcast.dispatch")!({ store_id: "toko" } as never);
      expect(tick).toHaveBeenCalledTimes(real ? 0 : 1);
    }
    vi.doUnmock("@/server/woowa");
    vi.doUnmock("@/server/woowa/tick");
    vi.doUnmock("@/server/crm/common");
  });
});
