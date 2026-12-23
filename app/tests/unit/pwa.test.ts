// PWA (ralat B5.1): manifest, ikon, service worker yang tidak menyimpan data, dan isi pita alarm.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";
import manifest from "../../src/app/manifest";
import { alarmStrip } from "../../src/domain/alarm-strip";

const file = (p: string) => readFileSync(new URL(`../../public${p}`, import.meta.url));

describe("manifest", () => {
  it("bisa dipasang: nama, standalone, mulai di ringkasan, ikon 192/512 dan maskable berukuran benar", () => {
    const m = manifest();
    expect(m).toMatchObject({ name: "NgajiGaes", short_name: "NgajiGaes", display: "standalone", start_url: "/ringkasan", scope: "/", theme_color: "#066552" });
    const got = m.icons!.map((i) => `${i.sizes} ${i.purpose}`).sort();
    expect(got).toEqual(["192x192 any", "512x512 any", "512x512 maskable"]);
    for (const i of m.icons!) {
      const png = file(i.src);
      expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, i.src).toBe(i.sizes);
    }
  });
});

describe("service worker", () => {
  function load() {
    const handlers: Record<string, (e: unknown) => void> = {};
    const stored: string[] = [];
    const cache = { addAll: async (u: string[]) => void stored.push(...u), put: vi.fn() };
    const caches = { open: async () => cache, keys: async () => [], delete: vi.fn(), match: async (u: string) => `cache:${u}` };
    let online = true;
    const fetch = vi.fn(async () => (online ? "jaringan" : Promise.reject(new TypeError("offline"))));
    vm.runInNewContext(file("/sw.js").toString(), {
      self: { addEventListener: (n: string, h: (e: unknown) => void) => (handlers[n] = h), skipWaiting: async () => {}, clients: { claim: async () => {} }, location: { origin: "https://x.test" } },
      caches, fetch, URL,
    });
    const request = async (path: string, mode: string) => {
      let answered: Promise<unknown> | undefined;
      handlers.fetch!({ request: { url: `https://x.test${path}`, mode }, respondWith: (p: Promise<unknown>) => (answered = p) });
      return answered ? await answered : "dilewatkan";
    };
    return { handlers, stored, cache, request, offline: () => (online = false) };
  }
  it("hanya menyimpan halaman offline dan ikon", async () => {
    const sw = load();
    let wait: Promise<unknown> | undefined;
    sw.handlers.install!({ waitUntil: (p: Promise<unknown>) => (wait = p) });
    await wait;
    expect(sw.stored).toEqual(["/offline.html", "/icons/icon-192.png"]);
  });
  it("API dan aset tidak disentuh; halaman dari jaringan tanpa disimpan; offline memakai halaman offline", async () => {
    const sw = load();
    for (const [path, mode] of [["/api/v1/orders", "cors"], ["/api/v1/exports/1/file", "navigate"], ["/_next/static/a.js", "no-cors"], ["/kontak", "cors"]]) {
      expect(await sw.request(path!, mode!), path).toBe("dilewatkan");
    }
    expect(await sw.request("/kontak", "navigate")).toBe("jaringan");
    sw.offline();
    expect(await sw.request("/kontak", "navigate")).toBe("cache:/offline.html");
    expect(sw.cache.put).not.toHaveBeenCalled();
  });
});

describe("pita alarm", () => {
  const base = { active: [], evaluator: "worker" as const, simulation: false, as_of: "2026-12-23T03:00:00.000Z", last_evaluated_at: "2026-12-23T02:58:00.000Z", config: { eval_every_minutes: 5 } };
  const a = (severity: "warning" | "critical", title: string) => ({ severity, title, area: "meta" as const });
  it("diam tanpa alarm kritis; menyebut alarm kritis pertama dan jumlah sisanya", () => {
    expect(alarmStrip(base)).toBeNull();
    expect(alarmStrip({ ...base, active: [a("warning", "p")] })).toBeNull();
    expect(alarmStrip({ ...base, active: [a("critical", "Backup terakhir")] })).toBe("Alarm kritis: Backup terakhir.");
    expect(alarmStrip({ ...base, active: [a("critical", "A"), a("warning", "B"), a("critical", "C")] })).toBe("2 alarm kritis: A dan 1 lainnya.");
  });
  it("memberi tahu bila pemeriksaan alarm berhenti (worker mati), karena tanpa itu pita selalu diam", () => {
    expect(alarmStrip({ ...base, last_evaluated_at: "2026-12-23T02:00:00.000Z" })).toMatch(/Pemeriksaan alarm berhenti/);
    expect(alarmStrip({ ...base, last_evaluated_at: null })).toMatch(/Pemeriksaan alarm belum pernah berjalan/);
    // di luar live tanpa worker sama sekali (staging baru, e2e) tidak dianggap masalah
    expect(alarmStrip({ ...base, last_evaluated_at: null, simulation: true })).toBeNull();
    expect(alarmStrip({ ...base, evaluator: "demo", last_evaluated_at: null })).toBeNull();
  });
});
