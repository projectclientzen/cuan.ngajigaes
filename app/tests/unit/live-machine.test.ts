import { describe, expect, it } from "vitest";
import type { ChangeData } from "@/domain/live";
import { DEFAULT_CONFIG, initialState, reduce, silenceLimitMs, type Effect, type MachineEvent, type MachineState } from "@/features/live/machine";

const hello = (at: number, revision: number, store = "demo"): MachineEvent => ({ type: "hello", at, data: { store_id: store, revision, heartbeat_ms: 15000, server_time: "" } });
const change = (at: number, from: number, rev: number, kinds: ChangeData["kinds"] = ["order"]): MachineEvent => ({
  type: "change",
  at,
  data: { store_id: "demo", from_revision: from, revision: rev, kinds, at: "" },
});

/** Jalankan urutan peristiwa; kembalikan keadaan akhir dan semua efek. */
function run(events: MachineEvent[], from: MachineState = initialState()) {
  let s = from;
  const effects: Effect[] = [];
  for (const e of events) {
    const r = reduce(s, e);
    s = r.state;
    effects.push(...r.effects);
  }
  return { s, effects };
}

describe("status koneksi", () => {
  it("mulai Menyambung, hello membuat Langsung dan mencatat revisi dasar tanpa memuat ulang", () => {
    expect(initialState().status).toBe("connecting");
    const { s, effects } = run([hello(1000, 128)]);
    expect(s).toMatchObject({ status: "live", revision: 128, storeId: "demo" });
    expect(effects).toEqual([]);
  });

  it("dua heartbeat terlewat: Tertunda, polling dijadwalkan dan sambung ulang dari revisi terakhir", () => {
    const limit = silenceLimitMs(DEFAULT_CONFIG);
    expect(limit).toBe(32_000);
    const base = run([hello(0, 10), { type: "heartbeat", at: 15_000 }]).s;
    // 31 dtk sejak sinyal terakhir: belum tertunda
    expect(reduce(base, { type: "tick", at: 15_000 + 31_000 }).state.status).toBe("live");
    const r = reduce(base, { type: "tick", at: 15_000 + 33_000 });
    expect(r.state.status).toBe("delayed");
    expect(r.effects).toEqual([{ type: "reconnect", after: 10 }]);
    expect(r.state.pollAt).toBe(15_000 + 33_000 + 30_000);
  });

  it("polling berjalan tiap 30 detik selama tertunda dan berhenti setelah pulih", () => {
    let s = run([hello(0, 10)]).s;
    s = reduce(s, { type: "error", at: 1000, closed: false }).state;
    expect(s.status).toBe("delayed");
    const early = reduce(s, { type: "tick", at: 20_000 });
    expect(early.effects.some((e) => e.type === "poll")).toBe(false);
    const due = reduce(s, { type: "tick", at: 31_000 });
    expect(due.effects.filter((e) => e.type === "poll")).toHaveLength(1);
    // pulih: hello baru → Langsung, jadwal polling dibersihkan
    const back = reduce(due.state, hello(35_000, 12)).state;
    expect(back).toMatchObject({ status: "live", pollAt: null, reconnectAt: null, interruptedAt: null });
    expect(reduce(back, { type: "tick", at: 90_000 }).effects.filter((e) => e.type === "poll")).toEqual([]);
  });

  it("gangguan berkepanjangan menjadi Terputus; aliran ditutup server langsung Terputus dan dicoba lagi", () => {
    let s = run([hello(0, 3)]).s;
    s = reduce(s, { type: "error", at: 1000, closed: false }).state;
    expect(reduce(s, { type: "error", at: 1000 + 119_000, closed: false }).state.status).toBe("delayed");
    expect(reduce(s, { type: "error", at: 1000 + 121_000, closed: false }).state.status).toBe("disconnected");
    const closed = reduce(s, { type: "error", at: 2000, closed: true });
    expect(closed.state.status).toBe("disconnected");
    const retry = reduce(closed.state, { type: "tick", at: 2000 + DEFAULT_CONFIG.closedRetryMs });
    expect(retry.effects).toContainEqual({ type: "reconnect", after: 3 });
  });

  it("pollOk saat belum pulih: ambil ulang semua dan sambung ulang; saat sehat: tidak melakukan apa-apa", () => {
    const down = run([hello(0, 3), { type: "error", at: 10, closed: true }]).s;
    expect(reduce(down, { type: "pollOk", at: 30_000 }).effects).toEqual([{ type: "revalidate", kinds: "all" }, { type: "reconnect", after: 3 }]);
    const ok = run([hello(0, 3)]).s;
    expect(reduce(ok, { type: "pollOk", at: 30_000 }).effects).toEqual([]);
  });
});

describe("revisi dan kejar-ketinggalan", () => {
  it("change memuat ulang jenis terkait sekali dan menaikkan revisi", () => {
    const { s, effects } = run([hello(0, 5), change(100, 6, 6, ["order", "payment"])]);
    expect(s.revision).toBe(6);
    expect(effects).toEqual([{ type: "revalidate", kinds: ["order", "payment"] }]);
  });

  it("kiriman ganda (revisi sudah diproses) tidak memuat ulang lagi", () => {
    const { effects } = run([hello(0, 5), change(100, 6, 7), change(200, 6, 7), change(300, 7, 7)]);
    expect(effects).toHaveLength(1);
  });

  it("putus lalu tersambung kembali: hello tidak menimpa revisi, catch-up change dimuat tepat sekali", () => {
    // revisi 10 → putus → server mengirim hello (revisi server 14) lalu catch-up 11..14
    const { s, effects } = run([
      hello(0, 10),
      { type: "error", at: 1000, closed: false },
      hello(4000, 14),
      change(4001, 11, 14, ["order", "payment", "order"].filter((k, i, a) => a.indexOf(k) === i) as ChangeData["kinds"]),
    ]);
    expect(s).toMatchObject({ status: "live", revision: 14 });
    expect(effects).toEqual([{ type: "revalidate", kinds: ["order", "payment"] }]);
    // hello yang dikirim ulang oleh sambungan lain tidak memicu apa pun
    expect(reduce(s, hello(5000, 14)).effects).toEqual([]);
  });

  it("change hanya berisi jenis yang disaring (kinds kosong): revisi naik, tanpa muat ulang", () => {
    const { s, effects } = run([hello(0, 5), change(10, 6, 9, [])]);
    expect(s.revision).toBe(9);
    expect(effects).toEqual([]);
  });

  it("celah revisi (from > revisi+1) memuat ulang semua panel", () => {
    expect(run([hello(0, 5), change(10, 9, 9, ["ad"])]).effects).toEqual([{ type: "revalidate", kinds: "all" }]);
  });

  it("resync memuat ulang semua dan menetapkan revisi baru", () => {
    const { s, effects } = run([hello(0, 5), { type: "resync", at: 10, data: { store_id: "demo", reason: "retention", revision: 99 } }]);
    expect(s.revision).toBe(99);
    expect(effects).toEqual([{ type: "revalidate", kinds: "all" }]);
  });

  it("ganti toko (hello dengan store_id lain): revisi dasar baru dan semua panel dimuat ulang", () => {
    const { s, effects } = run([hello(0, 5, "store-demo"), hello(10, 2, "store-b")]);
    expect(s).toMatchObject({ revision: 2, storeId: "store-b" });
    expect(effects).toEqual([{ type: "revalidate", kinds: "all" }]);
  });

  it("online saat belum sehat memicu sambung ulang dari revisi terakhir", () => {
    const down = run([hello(0, 8), { type: "error", at: 10, closed: false }]).s;
    expect(reduce(down, { type: "online", at: 20 }).effects).toEqual([{ type: "reconnect", after: 8 }]);
  });
});
