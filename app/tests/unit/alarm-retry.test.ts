import { describe, expect, it } from "vitest";
import { PROPOSED_ALERT_CONFIG, type AlertCandidate } from "../../src/domain/alerts";
import type { AlertNotifier } from "../../src/server/alerts/notifier";
import { runCycle } from "../../src/server/alerts/service";
import { memoryAlertStore, resetMemoryAlerts } from "../../src/server/alerts/store";

describe("alarm gagal kirim dicoba lagi", () => {
  const cand: AlertCandidate = { key: "meta:x", area: "meta", severity: "critical", title: "t", detail: "d" };
  it("dicoba lagi 15 menit kemudian, bukan tiap putaran atau menunggu jeda ulang", async () => {
    resetMemoryAlerts();
    const store = memoryAlertStore();
    let up = false;
    const notifier: AlertNotifier = { name: "email", external: true, ready: () => up, send: async () => { if (!up) throw new Error("kanal mati"); } };
    const run = (min: number) => runCycle({ store, notifier, cfg: PROPOSED_ALERT_CONFIG, candidates: [cand], now: new Date(Date.UTC(2026, 11, 23, 3, min)) });
    expect((await run(0)).actions.map((a) => a.delivery)).toEqual(["failed"]);
    expect((await store.loadStates())[0]).toMatchObject({ notifyCount: 0 });
    up = true;
    expect((await run(5)).actions).toEqual([]);
    expect((await run(15)).actions.map((a) => a.delivery)).toEqual(["sent"]);
    expect((await store.loadStates())[0]).toMatchObject({ notifyCount: 1 });
    expect((await run(35)).actions).toEqual([]);
  });
});
