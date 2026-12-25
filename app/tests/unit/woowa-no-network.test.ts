import { readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadEnv } from "@/server/env";
import { approve, createDraft, previewAudience, schedule } from "@/server/woowa/broadcasts";
import { dispatchDue } from "@/server/woowa/controller";
import { selectTransport } from "@/server/woowa";
import { LockedWoowaTransport, woowaSendUnlocked } from "@/server/woowa/locked";
import { RecordingTransport } from "@/server/woowa/recording";
import { WoowaLockedError } from "@/server/woowa/transport";
import { promoInput, rig, seedContacts } from "./woowa-world";
import { LIVE_IDENTITY_KEY, LIVE_MFA_KEY, LIVE_SESSION_SECRET } from "../kunci-uji-live";

afterEach(() => vi.restoreAllMocks());

describe("tidak ada permintaan jaringan ke WooWa atau penyedia WhatsApp", () => {
  it("alur broadcast penuh (draf sampai kirim, STOP, timeout) tidak memanggil fetch, http, https maupun socket", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("jaringan dilarang"));
    const httpSpy = vi.spyOn(http, "request").mockImplementation(() => {
      throw new Error("jaringan dilarang");
    });
    const httpsSpy = vi.spyOn(https, "request").mockImplementation(() => {
      throw new Error("jaringan dilarang");
    });
    const connectSpy = vi.spyOn(net, "connect").mockImplementation(() => {
      throw new Error("jaringan dilarang");
    });
    const r = rig();
    seedContacts(r.world, 8);
    const b = await createDraft(r.deps, r.owner, promoInput());
    await previewAudience(r.deps, r.owner, b.id);
    const ap = await approve(r.deps, r.owner, b.id, { revision: b.revision, version: b.version });
    await schedule(r.deps, r.owner, b.id, { revision: ap.revision, scheduled_at: null });
    r.transport.setScript((_, n) => (n === 3 ? "timeout_lost" : "accept"));
    await dispatchDue(r.deps);
    await r.store.stopDestination("+628121000039", "stop_reply", "e1", r.store.now(), null);
    expect(r.transport.sends.length).toBeGreaterThan(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(httpSpy).not.toHaveBeenCalled();
    expect(httpsSpy).not.toHaveBeenCalled();
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it("hanya notifapi.ts yang boleh memuat pemanggil jaringan", () => {
    const dir = new URL("../../src/server/woowa/", import.meta.url);
    for (const f of readdirSync(dir).filter((n) => n !== "notifapi.ts")) {
      const src = readFileSync(new URL(f, dir), "utf8");
      expect(src, f).not.toMatch(/\bfetch\s*\(/);
      expect(src, f).not.toMatch(/node:https?|node:net|node:tls|\baxios\b|\bundici\b|XMLHttpRequest|WebSocket/);
    }
  });
});

describe("pemilihan transport dan gerbang pengiriman", () => {
  it("adaptor nyata hanya dibuat oleh selectTransport: tidak ada jalur kirim lain", () => {
    const root = new URL("../../", import.meta.url);
    const pembuat = ["src", "workers", "scripts"].flatMap((d) =>
      readdirSync(new URL(d, root), { recursive: true, encoding: "utf8" })
        .filter((f) => /\.tsx?$/.test(f) && /new\s+NotifapiTransport\b/.test(readFileSync(new URL(`${d}/${f}`, root), "utf8")))
        .map((f) => `${d}/${f}`),
    );
    expect(pembuat).toEqual(["src/server/woowa/index.ts"]);
  });
  it("fase 4a baca saja: konektor lain menyala dan kunci terisi pun tetap perekam", () => {
    const env = loadEnv({ APP_MODE: "live", SESSION_SECRET: LIVE_SESSION_SECRET, DATABASE_URL: "postgres://x", MFA_ENCRYPTION_KEY: LIVE_MFA_KEY, IDENTITY_KEY: LIVE_IDENTITY_KEY, CONNECTORS_ENABLED: "true", WOOWA_SEND_ENABLED: "false" });
    expect(woowaSendUnlocked(env)).toBe(false);
    expect(selectTransport(env, { WOOWA_API_KEY: "kunci-uji-bukan-asli-123" })).toBeInstanceOf(RecordingTransport);
  });
  const base = { SESSION_SECRET: "x".repeat(40) };
  it("demo dan test selalu perekam walau flag keliru menyala (env.ts memaksa mati, selectTransport memeriksa lagi)", () => {
    for (const mode of ["demo", "test"] as const) {
      const env = loadEnv({ ...base, APP_MODE: mode, WOOWA_SEND_ENABLED: "true", CONNECTORS_ENABLED: "true" });
      expect(env.woowaSendEnabled).toBe(false);
      expect(env.connectorsEnabled).toBe(false);
      expect(selectTransport(env)).toBeInstanceOf(RecordingTransport);
      // walau objek env dimanipulasi menjadi true, mode non-live tetap perekam
      expect(selectTransport({ ...env, woowaSendEnabled: true, connectorsEnabled: true })).toBeInstanceOf(RecordingTransport);
      expect(woowaSendUnlocked({ ...env, woowaSendEnabled: true, connectorsEnabled: true })).toBe(false);
    }
  });
  it("live butuh kedua flag; dengan keduanya hanya adaptor terkunci yang tidak siap", async () => {
    const live = { SESSION_SECRET: LIVE_SESSION_SECRET, APP_MODE: "live", DATABASE_URL: "postgres://x", MFA_ENCRYPTION_KEY: LIVE_MFA_KEY, IDENTITY_KEY: LIVE_IDENTITY_KEY };
    expect(selectTransport(loadEnv(live))).toBeInstanceOf(RecordingTransport);
    expect(selectTransport(loadEnv({ ...live, WOOWA_SEND_ENABLED: "true" }))).toBeInstanceOf(RecordingTransport);
    const t = selectTransport(loadEnv({ ...live, WOOWA_SEND_ENABLED: "true", CONNECTORS_ENABLED: "true" }));
    expect(t).toBeInstanceOf(LockedWoowaTransport);
    expect(t.ready()).toBe(false);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(t.send({ idempotencyKey: "k", to: "+628123456789", text: "x", template: { key: "a", version: 1 } })).rejects.toBeInstanceOf(WoowaLockedError);
    await expect(t.lookup("k")).rejects.toBeInstanceOf(WoowaLockedError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("adaptor terkunci membuat semua pesan ditahan (TRANSPORT_DOWN) tanpa percobaan kirim", async () => {
    const r = rig({ transport: new LockedWoowaTransport(), sendEnabled: true });
    seedContacts(r.world, 3);
    const b = await createDraft(r.deps, r.owner, promoInput());
    const ap = await approve(r.deps, r.owner, b.id, { revision: b.revision, version: b.version });
    await schedule(r.deps, r.owner, b.id, { revision: ap.revision, scheduled_at: null });
    const sum = await dispatchDue(r.deps);
    expect(sum.sent).toBe(0);
    expect(sum.held).toBe(3);
    expect((await r.store.listMessages({})).items.every((m) => m.holdCode === "TRANSPORT_DOWN" && m.attempts === 0)).toBe(true);
  });
});
