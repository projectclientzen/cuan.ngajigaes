import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveClient, type ClientDeps, type EventSourceLike } from "@/features/live/client";

class FakeES implements EventSourceLike {
  readyState = 1;
  onerror: ((ev: unknown) => void) | null = null;
  closed = false;
  private h = new Map<string, ((ev: { data: string }) => void)[]>();
  constructor(public url: string) {}
  addEventListener(t: string, cb: (ev: { data: string }) => void) {
    this.h.set(t, [...(this.h.get(t) ?? []), cb]);
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  emit(type: string, data: unknown) {
    for (const cb of this.h.get(type) ?? []) cb({ data: JSON.stringify(data) });
  }
  fail(closed: boolean) {
    this.readyState = closed ? 2 : 0;
    this.onerror?.({});
  }
}

let sources: FakeES[] = [];
let polls = 0;
let pollOk = true;
let hidden = false;
let shell = 0;

function make(over: Partial<ClientDeps> = {}) {
  const deps: ClientDeps = {
    open: (url) => {
      const es = new FakeES(url);
      sources.push(es);
      return es;
    },
    poll: async () => {
      polls++;
      if (!pollOk) throw new Error("down");
    },
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (h) => clearInterval(h as NodeJS.Timeout),
    hidden: () => hidden,
    refreshShell: () => void shell++,
    ...over,
  };
  return new LiveClient(deps);
}
const last = () => sources[sources.length - 1]!;
const hello = (rev: number) => ({ store_id: "demo", revision: rev, heartbeat_ms: 15000, server_time: "" });
const chg = (from: number, rev: number, kinds: string[]) => ({ store_id: "demo", from_revision: from, revision: rev, kinds, at: "" });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-15T10:00:00Z"));
  sources = [];
  polls = 0;
  pollOk = true;
  hidden = false;
  shell = 0;
});
afterEach(() => vi.useRealTimers());

describe("LiveClient", () => {
  it("hello membuat Langsung; change memuat ulang hanya pelanggan jenis terkait, digabung dan dibatasi lajunya", async () => {
    const c = make();
    c.start();
    const orders = vi.fn();
    const ads = vi.fn();
    c.subscribe(["order", "payment"], orders);
    c.subscribe(["ad"], ads);
    last().emit("hello", hello(10));
    expect(c.snapshot).toEqual({ status: "live", revision: 10 });
    // 100 perubahan beruntun dalam 1 detik → satu muat ulang
    for (let i = 1; i <= 100; i++) last().emit("change", chg(10 + i, 10 + i, ["order"]));
    await vi.advanceTimersByTimeAsync(200);
    expect(orders).toHaveBeenCalledTimes(1);
    expect(ads).not.toHaveBeenCalled();
    expect(c.snapshot.revision).toBe(110);
    // perubahan berikutnya segera setelahnya menunggu jeda minimum 1 detik, bukan langsung
    last().emit("change", chg(111, 111, ["payment"]));
    await vi.advanceTimersByTimeAsync(300);
    expect(orders).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(800);
    expect(orders).toHaveBeenCalledTimes(2);
    c.stop();
  });

  it("jenis source juga menyegarkan data server-render; resync memuat semua", async () => {
    const c = make();
    c.start();
    const any = vi.fn();
    c.subscribe("all", any);
    last().emit("hello", hello(1));
    last().emit("change", chg(2, 2, ["source"]));
    await vi.advanceTimersByTimeAsync(200);
    expect(shell).toBe(1);
    const ads = vi.fn();
    c.subscribe(["ad"], ads);
    last().emit("resync", { store_id: "demo", reason: "retention", revision: 50 });
    await vi.advanceTimersByTimeAsync(1200);
    expect(ads).toHaveBeenCalledTimes(1);
    c.stop();
  });

  it("tab tersembunyi menahan muat ulang sampai terlihat lagi", async () => {
    const c = make();
    c.start();
    const run = vi.fn();
    c.subscribe(["order"], run);
    last().emit("hello", hello(1));
    hidden = true;
    last().emit("change", chg(2, 2, ["order"]));
    await vi.advanceTimersByTimeAsync(2000);
    expect(run).not.toHaveBeenCalled();
    hidden = false;
    c.visible();
    await vi.advanceTimersByTimeAsync(200);
    expect(run).toHaveBeenCalledTimes(1);
    c.stop();
  });

  it("F14/U16: putus → Tertunda → sambung ulang dengan ?after= → kejar sekali → Langsung", async () => {
    const c = make();
    c.start();
    const run = vi.fn();
    c.subscribe(["order"], run);
    const first = last();
    first.emit("hello", hello(10));
    first.fail(false); // jaringan putus, peramban mencoba sendiri
    expect(c.snapshot.status).toBe("delayed");
    // sambungan baru (peramban/manual) mengirim hello + catch-up
    first.emit("hello", hello(13));
    first.emit("change", chg(11, 13, ["order"]));
    first.emit("change", chg(11, 13, ["order"])); // kiriman ganda
    await vi.advanceTimersByTimeAsync(300);
    expect(c.snapshot).toEqual({ status: "live", revision: 13 });
    expect(run).toHaveBeenCalledTimes(1);
    c.stop();
  });

  it("diam dua heartbeat: Tertunda, EventSource baru dibuka dengan ?after=revisi, polling 30 dtk", async () => {
    const c = make();
    c.start();
    last().emit("hello", hello(7));
    await vi.advanceTimersByTimeAsync(14_000);
    last().emit("heartbeat", { revision: 7, server_time: "" });
    await vi.advanceTimersByTimeAsync(31_000);
    expect(c.snapshot.status).toBe("live");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(c.snapshot.status).toBe("delayed");
    expect(sources).toHaveLength(2);
    expect(sources[0]!.closed).toBe(true);
    expect(last().url).toBe("/api/v1/events?after=7");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(polls).toBe(1);
    last().emit("hello", hello(7));
    expect(c.snapshot.status).toBe("live");
    await vi.advanceTimersByTimeAsync(25_000);
    expect(polls).toBe(1); // tidak polling lagi setelah pulih
    c.stop();
  });

  it("aliran ditutup server (401/503): Terputus, dicoba lagi tiap beberapa detik, polling memulihkan data", async () => {
    pollOk = true;
    const c = make();
    c.start();
    last().emit("hello", hello(4));
    last().fail(true);
    expect(c.snapshot.status).toBe("disconnected");
    await vi.advanceTimersByTimeAsync(5_100);
    expect(sources).toHaveLength(2);
    expect(last().url).toBe("/api/v1/events?after=4");
    last().fail(true);
    const run = vi.fn();
    c.subscribe("all", run);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(polls).toBeGreaterThanOrEqual(1);
    expect(run).toHaveBeenCalled(); // pollOk → muat ulang semua
    c.stop();
  });

  it("pesan rusak atau dari sambungan lama diabaikan", async () => {
    const c = make();
    c.start();
    const old = last();
    old.emit("hello", hello(1));
    old.fail(false);
    c.online(); // jaringan kembali: sambungan baru menggantikan yang lama
    expect(last()).not.toBe(old);
    last().emit("hello", hello(1));
    const run = vi.fn();
    c.subscribe("all", run);
    old.emit("change", chg(2, 2, ["order"]));
    (last() as FakeES).emit("change", { revision: "x" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(run).not.toHaveBeenCalled();
    c.stop();
  });
});
