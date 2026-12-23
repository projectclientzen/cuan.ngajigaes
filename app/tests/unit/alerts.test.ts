// Alarm aktif ke pemilik (A2): domain murni, perencana, kanal tanpa jaringan, dan API mode demo.
import { readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { actAs, currentTestSession, get, send } from "./api-helpers";

vi.mock("@/server/session", () => ({ getSession: async () => currentTestSession() }));

import { GET as getAlerts } from "@/app/api/v1/alerts/route";
import { PUT as putConfig } from "@/app/api/v1/alerts/config/route";
import { POST as postEvaluate } from "@/app/api/v1/alerts/evaluate/route";
import { POST as postStale } from "@/app/api/v1/demo/meta-stale/route";
import { alertConfigSchema, alertText, planAlerts, PROPOSED_ALERT_CONFIG, toCandidates, type AlertCandidate, type AlertConfig, type AlertStateRow } from "@/domain/alerts";
import { runCycle } from "@/server/alerts/service";
import { alertsUnlocked, LockedEmailNotifier, RecordingNotifier, recordingNotifier, selectNotifier } from "@/server/alerts/notifier";
import { memoryAlertStore, resetMemoryAlerts } from "@/server/alerts/store";
import { TelegramNotifier } from "@/server/alerts/telegram";
import { resetDemoState } from "@/server/demo-state";
import { loadEnv } from "@/server/env";
import { resetMemorySettings } from "@/server/ops/settings";
import type { AlertsResponse } from "@/types/ops";
import { LIVE_MFA_KEY, LIVE_SESSION_SECRET } from "../kunci-uji-live";

const T0 = new Date("2026-12-18T03:00:00Z");
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const cfg = (o: Partial<AlertConfig> = {}): AlertConfig => ({ ...PROPOSED_ALERT_CONFIG, ...o });
const cand = (o: Partial<AlertCandidate> = {}): AlertCandidate => ({ key: "meta:ad_accounts.1234", area: "meta", severity: "critical", title: "Meta terlambat", detail: "laporan terakhir 95 mnt lalu", ...o });

/** Jalankan perencana berulang dan terapkan barisnya, seperti penyimpanan. */
function simulate(steps: { min: number; cands: AlertCandidate[] }[], c: AlertConfig = cfg()) {
  let states: AlertStateRow[] = [];
  const log: { min: number; kind: string; suppressed: boolean; key: string }[] = [];
  for (const s of steps) {
    const { actions, rows } = planAlerts(s.cands, states, at(s.min), c);
    for (const a of actions) log.push({ min: s.min, kind: a.kind, suppressed: a.suppressed, key: a.key });
    const m = new Map(states.map((x) => [x.key, x]));
    for (const r of rows) m.set(r.key, r);
    states = [...m.values()];
  }
  return { log, states };
}

describe("toCandidates", () => {
  it("hanya hasil bukan-ok; alarm = kritis, peringatan = peringatan, henti darurat = kritis", () => {
    const out = toCandidates([
      { area: "scalev", name: "jobs.inbox", level: "alarm", detail: "siap 3, tertua 12 mnt" },
      { area: "scalev", name: "jobs.outbox", level: "ok", detail: "ok" },
      { area: "crm", name: "flow_tokens", level: "peringatan", detail: "ditahan 2" },
      { area: "woowa", name: "henti darurat", level: "peringatan", detail: "1 toko dalam henti darurat" },
    ]);
    expect(out.map((c) => [c.key, c.severity])).toEqual([
      ["crm:flow_tokens", "warning"],
      ["scalev:jobs.inbox", "critical"],
      ["woowa:henti darurat", "critical"],
    ]);
    expect(out.find((c) => c.key === "scalev:jobs.inbox")!.title).toBe("Antrean inbox Scalev");
  });
  it("sumber simulasi yang hanya menunggu validasi bukan alarm", () => {
    expect(toCandidates([{ area: "scalev", name: "koneksi.scalev", level: "peringatan", detail: "mode simulation, status pending_validation (simulasi, bukan sumber nyata)" }])).toEqual([]);
  });
});

describe("planAlerts: deduplikasi, jeda ulang, pulih", () => {
  it("masalah yang sama tidak berulang tiap menit: satu fire lalu diam sampai jeda ulang", () => {
    const steps = Array.from({ length: 6 * 60 }, (_, i) => ({ min: i, cands: [cand()] }));
    const { log } = simulate(steps);
    // 360 evaluasi (satu per menit) selama 6 jam kurang satu menit: hanya satu pesan
    expect(log).toEqual([{ min: 0, kind: "fire", suppressed: false, key: "meta:ad_accounts.1234" }]);
    const more = simulate([...steps, { min: 360, cands: [cand()] }, { min: 361, cands: [cand()] }, { min: 719, cands: [cand()] }, { min: 720, cands: [cand()] }]).log;
    expect(more.map((l) => [l.min, l.kind])).toEqual([[0, "fire"], [360, "repeat"], [720, "repeat"]]);
  });
  it("pulih dikirim sekali, lalu muncul lagi setelah jeda pantulan dikirim sebagai alarm baru", () => {
    const { log } = simulate([{ min: 0, cands: [cand()] }, { min: 5, cands: [] }, { min: 10, cands: [] }, { min: 60, cands: [cand()] }]);
    expect(log.map((l) => [l.min, l.kind, l.suppressed])).toEqual([[0, "fire", false], [5, "resolve", false], [60, "fire", false]]);
  });
  it("pantulan cepat (pulih lalu muncul lagi dalam flap_minutes) dicatat tetapi tidak dikirim", () => {
    const { log, states } = simulate([{ min: 0, cands: [cand()] }, { min: 5, cands: [] }, { min: 10, cands: [cand()] }]);
    expect(log.map((l) => [l.min, l.kind, l.suppressed])).toEqual([[0, "fire", false], [5, "resolve", false], [10, "fire", true]]);
    expect(states[0]!.state).toBe("firing");
    expect(states[0]!.notifyCount).toBe(1);
  });
  it("send_recovery=false: pulih tercatat sebagai ditekan", () => {
    const { log } = simulate([{ min: 0, cands: [cand()] }, { min: 5, cands: [] }], cfg({ send_recovery: false }));
    expect(log[1]).toMatchObject({ kind: "resolve", suppressed: true });
  });
  it("naik dari peringatan ke kritis dikirim lagi; di bawah min_severity bukan alarm", () => {
    const w = cand({ severity: "warning" });
    expect(simulate([{ min: 0, cands: [w] }, { min: 1, cands: [cand()] }], cfg({ min_severity: "warning" })).log.map((l) => l.kind)).toEqual(["fire", "fire"]);
    expect(simulate([{ min: 0, cands: [w] }]).log).toEqual([]);
    // turun dari kritis ke peringatan dengan min_severity kritis = pulih
    expect(simulate([{ min: 0, cands: [cand()] }, { min: 1, cands: [w] }]).log.map((l) => l.kind)).toEqual(["fire", "resolve"]);
  });
  it("beberapa kunci berjalan terpisah", () => {
    const { log } = simulate([{ min: 0, cands: [cand(), cand({ key: "scalev:jobs.inbox", area: "scalev" })] }, { min: 1, cands: [cand()] }]);
    expect(log.map((l) => [l.kind, l.key])).toEqual([["fire", "meta:ad_accounts.1234"], ["fire", "scalev:jobs.inbox"], ["resolve", "scalev:jobs.inbox"]]);
  });
  it("teks alarm memuat tingkat, area dan hitungan; tanpa data pelanggan", () => {
    const t = alertText({ kind: "fire", severity: "critical", area: "woowa", title: "Henti darurat WooWa aktif", detail: "1 toko dalam henti darurat" });
    expect(t.subject).toBe("[NgajiGaes KRITIS] WooWa: Henti darurat WooWa aktif");
    expect(alertText({ kind: "resolve", severity: "critical", area: "meta", title: "x", detail: "" }).subject).toMatch(/PULIH/);
  });
});

describe("konfigurasi alarm", () => {
  it("usulan valid dan berkanal perekam", () => {
    expect(alertConfigSchema.safeParse(PROPOSED_ALERT_CONFIG).success).toBe(true);
    expect(PROPOSED_ALERT_CONFIG.channel).toBe("recorder");
  });
  it("kredensial hanya lewat secret_ref: token atau alamat mentah ditolak", () => {
    const base = { ...PROPOSED_ALERT_CONFIG, channel: "telegram" as const };
    expect(alertConfigSchema.safeParse({ ...base, recipient_ref: "env:ALERT_TG_CHAT", token_ref: "env:ALERT_TG_TOKEN" }).success).toBe(true);
    expect(alertConfigSchema.safeParse({ ...base, recipient_ref: "12345678", token_ref: "env:ALERT_TG_TOKEN" }).success).toBe(false);
    expect(alertConfigSchema.safeParse({ ...base, recipient_ref: "env:ALERT_TG_CHAT", token_ref: "123456:ABC-DEF1234ghIkl" }).success).toBe(false);
    expect(alertConfigSchema.safeParse({ ...base, recipient_ref: "env:ALERT_TG_CHAT", token_ref: null }).success).toBe(false);
    expect(alertConfigSchema.safeParse({ ...PROPOSED_ALERT_CONFIG, channel: "email", recipient_ref: "pemilik@contoh.test" }).success).toBe(false);
    expect(alertConfigSchema.safeParse({ ...PROPOSED_ALERT_CONFIG, channel: "email", recipient_ref: null }).success).toBe(false);
    expect(alertConfigSchema.safeParse({ ...PROPOSED_ALERT_CONFIG, recipient_ref: "env:ALERT_TO" }).success).toBe(false);
    expect(alertConfigSchema.safeParse({ ...PROPOSED_ALERT_CONFIG, repeat_minutes: 1 }).success).toBe(false);
    expect(alertConfigSchema.safeParse({ ...PROPOSED_ALERT_CONFIG, ekstra: 1 }).success).toBe(false);
  });
});

describe("kanal: perekam aktif, email terkunci, Telegram di balik gerbang; tanpa jaringan", () => {
  afterEach(() => vi.restoreAllMocks());
  const base = { SESSION_SECRET: "x".repeat(40) };
  const live = { SESSION_SECRET: LIVE_SESSION_SECRET, APP_MODE: "live", DATABASE_URL: "postgres://x", MFA_ENCRYPTION_KEY: LIVE_MFA_KEY };

  it("demo dan test memaksa ALERTS_ENABLED mati dan selalu memilih perekam walau konfigurasi meminta email atau Telegram", () => {
    for (const mode of ["demo", "test"] as const) {
      const env = loadEnv({ ...base, APP_MODE: mode, ALERTS_ENABLED: "true", CONNECTORS_ENABLED: "true" });
      expect(env.alertsEnabled).toBe(false);
      expect(alertsUnlocked(env)).toBe(false);
      for (const channel of ["recorder", "email", "telegram"] as const) expect(selectNotifier({ channel }, env)).toBeInstanceOf(RecordingNotifier);
      // objek env dimanipulasi menjadi true: mode non-live tetap perekam
      expect(selectNotifier({ channel: "email" }, { ...env, alertsEnabled: true, connectorsEnabled: true })).toBeInstanceOf(RecordingNotifier);
    }
  });
  it("live: perekam kecuali ALERTS_ENABLED dan CONNECTORS_ENABLED keduanya menyala; email tetap terkunci, Telegram tidak siap tanpa rahasia", () => {
    expect(selectNotifier({ channel: "email" }, loadEnv(live))).toBeInstanceOf(RecordingNotifier);
    expect(selectNotifier({ channel: "email" }, loadEnv({ ...live, ALERTS_ENABLED: "true" }))).toBeInstanceOf(RecordingNotifier);
    const open = loadEnv({ ...live, ALERTS_ENABLED: "true", CONNECTORS_ENABLED: "true" });
    expect(selectNotifier({ channel: "email" }, open)).toBeInstanceOf(LockedEmailNotifier);
    expect(selectNotifier({ channel: "telegram" }, open)).toBeInstanceOf(TelegramNotifier);
    expect(selectNotifier({ channel: "recorder" }, open)).toBeInstanceOf(RecordingNotifier);
    expect(selectNotifier({ channel: "email" }, open).ready()).toBe(false);
  });
  it("putaran penuh lewat kanal perekam, email terkunci dan Telegram tanpa rahasia tidak memanggil fetch, http, https, net maupun tls", async () => {
    const spies = [
      vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("jaringan dilarang")),
      vi.spyOn(http, "request").mockImplementation(() => { throw new Error("jaringan dilarang"); }),
      vi.spyOn(https, "request").mockImplementation(() => { throw new Error("jaringan dilarang"); }),
      vi.spyOn(net, "connect").mockImplementation(() => { throw new Error("jaringan dilarang"); }),
      vi.spyOn(tls, "connect").mockImplementation(() => { throw new Error("jaringan dilarang"); }),
    ];
    for (const n of [new RecordingNotifier(), new LockedEmailNotifier(), new TelegramNotifier({ token_ref: null, recipient_ref: null })]) {
      resetMemoryAlerts();
      const store = memoryAlertStore();
      const res = await runCycle({ store, notifier: n, cfg: cfg(), candidates: [cand()], now: T0 });
      expect(res.actions).toHaveLength(1);
      // kanal terkunci: kegagalan dicatat sebagai failed, putaran tidak gagal
      expect(res.actions[0]!.delivery).toBe(n.name === "recorder" ? "recorded" : "failed");
      expect((await store.recent(5))[0]!.channel).toBe(n.name);
    }
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
  it("selain telegram.ts, kode alarm tidak memuat pemanggil jaringan dan tidak membaca rahasia", () => {
    const dir = new URL("../../src/server/alerts/", import.meta.url);
    for (const f of readdirSync(dir).filter((x) => x !== "telegram.ts")) {
      const src = readFileSync(new URL(f, dir), "utf8");
      expect(src, f).not.toMatch(/\bfetch\s*\(/);
      expect(src, f).not.toMatch(/node:https?|node:net|node:tls|\baxios\b|\bundici\b|XMLHttpRequest|WebSocket|nodemailer|api\.telegram/);
      expect(src, f).not.toMatch(/resolveSecret|process\.env\.[A-Z_]*(TOKEN|SMTP|TELEGRAM)/);
    }
  });
});

describe("API alarm (mode demo)", () => {
  beforeEach(() => {
    resetDemoState();
    resetMemoryAlerts();
    resetMemorySettings();
    recordingNotifier().reset();
    actAs("owner");
  });
  const view = async () => (await (await getAlerts(get("/alerts"))).json()) as AlertsResponse;

  it("Meta tertunda memicu satu alarm; dibuka berulang tidak menggandakan; pulih tercatat", async () => {
    let v = await view();
    expect(v.active).toEqual([]);
    expect(v.decision).toBe("proposed");
    expect(v.channel).toMatchObject({ name: "recorder", external: false });
    await postStale(send("POST", "/demo/meta-stale", { stale: true }));
    v = await view();
    expect(v.active.map((a) => [a.area, a.severity])).toEqual([["meta", "critical"]]);
    await view();
    await view();
    v = await view();
    expect(v.history.filter((h) => h.kind === "fire")).toHaveLength(1);
    expect(v.history[0]).toMatchObject({ delivery: "recorded", channel: "recorder" });
    await postStale(send("POST", "/demo/meta-stale", { stale: false }));
    v = await view();
    expect(v.active).toEqual([]);
    expect(v.history.map((h) => h.kind)).toEqual(["resolve", "fire"]);
    expect(recordingNotifier().sent.map((s) => s.kind)).toEqual(["fire", "resolve"]);
  });
  it("hanya pemilik (settings.read) yang boleh membaca; marketing, CS dan keuangan ditolak", async () => {
    for (const role of ["marketing", "cs", "finance", "viewer"] as const) {
      actAs(role);
      expect((await getAlerts(get("/alerts"))).status).toBe(403);
      expect((await postEvaluate(send("POST", "/alerts/evaluate", {}))).status).toBe(403);
    }
  });
  it("konfigurasi: token mentah ditolak 422; konfigurasi valid menjadikan keputusan 'decided'", async () => {
    const bad = await putConfig(send("PUT", "/alerts/config", { config: { ...PROPOSED_ALERT_CONFIG, channel: "telegram", recipient_ref: "env:TG_CHAT", token_ref: "123456:ABCDEFGH" } }));
    expect(bad.status).toBe(422);
    const ok = await putConfig(send("PUT", "/alerts/config", { config: { ...PROPOSED_ALERT_CONFIG, repeat_minutes: 120 } }));
    expect(ok.status).toBe(200);
    const v = (await ok.json()) as AlertsResponse;
    expect(v.decision).toBe("decided");
    expect(v.config.repeat_minutes).toBe(120);
    expect(v.revision).toBe(1);
    // demo: walau kanal Telegram dipilih, yang aktif tetap perekam
    const tg = await putConfig(send("PUT", "/alerts/config", { config: { ...PROPOSED_ALERT_CONFIG, channel: "telegram", recipient_ref: "env:TG_CHAT", token_ref: "env:TG_TOKEN" } }));
    expect(((await tg.json()) as AlertsResponse).channel).toMatchObject({ name: "recorder", external: false });
  });
  it("respons tidak memuat alamat, token atau data pelanggan", async () => {
    await postStale(send("POST", "/demo/meta-stale", { stale: true }));
    expect(JSON.stringify(await view())).not.toMatch(/\+?62\d{8,}|Bearer|@[a-z]+\./);
  });
});
