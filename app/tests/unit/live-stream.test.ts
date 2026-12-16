import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSse, type ParsedFrame } from "@/domain/live";
import { permissionsOf, type Role } from "@/domain/permissions";
import { DemoSource } from "@/server/live/demo-source";
import { LiveRegistry, coalesceChanges, openLiveStream, type Recheck, type StreamOptions } from "@/server/live/stream";

/** Pembaca aliran: mengumpulkan bingkai SSE yang sudah lengkap. */
function reader(body: ReadableStream<Uint8Array>) {
  const frames: ParsedFrame[] = [];
  let buf = "";
  let ended = false;
  const r = body.getReader();
  const dec = new TextDecoder();
  void (async () => {
    for (;;) {
      const { value, done } = await r.read();
      if (done) {
        ended = true;
        return;
      }
      buf += dec.decode(value, { stream: true });
      const p = parseSse(buf);
      buf = p.rest;
      frames.push(...p.frames);
    }
  })();
  return {
    frames,
    get ended() {
      return ended;
    },
    of: (ev: string) => frames.filter((f) => f.event === ev),
    data: (ev: string) => frames.filter((f) => f.event === ev).map((f) => JSON.parse(f.data) as Record<string, unknown>),
  };
}

const flush = () => vi.advanceTimersByTimeAsync(40);

function open(src: DemoSource, over: Partial<StreamOptions> & { role?: Role } = {}) {
  const ctl = new AbortController();
  const { role = "owner", ...rest } = over;
  const s = openLiveStream({
    source: src,
    storeCode: "demo",
    store: "demo",
    permissions: permissionsOf(role),
    after: null,
    signal: ctl.signal,
    recheck: async () => "ok" as Recheck,
    ...rest,
  });
  return { ...s, ctl, rd: reader(s.body) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("openLiveStream", () => {
  it("sambungan baru: retry + hello dengan revisi terbaru tanpa mengirim riwayat", async () => {
    const src = new DemoSource();
    src.publish("demo", "order");
    src.publish("demo", "payment");
    const { rd, ctl } = open(src);
    await flush();
    expect(rd.frames).toHaveLength(1);
    expect(rd.frames[0]).toMatchObject({ event: "hello", id: "2", retry: 3000 });
    expect(rd.data("hello")[0]).toMatchObject({ store_id: "demo", revision: 2, heartbeat_ms: 15000 });
    ctl.abort();
  });

  it("perubahan baru: beberapa revisi digabung dalam satu change dengan id revisi tertinggi", async () => {
    const src = new DemoSource();
    const { rd, ctl } = open(src);
    await flush();
    src.publish("demo", "order");
    src.publish("demo", "payment");
    src.publish("demo", "order");
    await flush();
    const ch = rd.of("change");
    expect(ch).toHaveLength(1);
    expect(ch[0]!.id).toBe("3");
    expect(rd.data("change")[0]).toMatchObject({ store_id: "demo", from_revision: 1, revision: 3, kinds: ["order", "payment"] });
    // tanpa PII: hanya kunci yang dijanjikan
    expect(Object.keys(rd.data("change")[0]!).sort()).toEqual(["at", "from_revision", "kinds", "revision", "store_id"]);
    ctl.abort();
  });

  it("jenis yang tidak boleh dilihat peran disaring tetapi revisi tetap berurutan", async () => {
    const src = new DemoSource();
    const { rd, ctl } = open(src, { role: "viewer" });
    await flush();
    src.publish("demo", "ad");
    src.publish("demo", "decision");
    await flush();
    expect(rd.data("change")[0]).toMatchObject({ from_revision: 1, revision: 2, kinds: [] });
    src.publish("demo", "order");
    await flush();
    expect(rd.data("change")[1]).toMatchObject({ from_revision: 3, revision: 3, kinds: ["order"] });
    ctl.abort();
  });

  it("toko lain tidak menerima apa pun (isolasi)", async () => {
    const src = new DemoSource();
    const a = open(src);
    const b = open(src, { storeCode: "store-b", store: "store-b" });
    await flush();
    src.publish("store-b", "order");
    await flush();
    expect(a.rd.of("change")).toHaveLength(0);
    expect(b.rd.of("change")).toHaveLength(1);
    a.ctl.abort();
    b.ctl.abort();
  });

  it("Last-Event-ID: mengejar tepat sekali; hello memakai id klaim klien", async () => {
    const src = new DemoSource();
    for (const k of ["order", "payment", "order", "refund"] as const) src.publish("demo", k);
    const { rd, ctl } = open(src, { after: 2 });
    await flush();
    expect(rd.of("hello")[0]!.id).toBe("2");
    expect(rd.data("hello")[0]!.revision).toBe(4);
    expect(rd.data("change")).toHaveLength(1);
    expect(rd.data("change")[0]).toMatchObject({ from_revision: 3, revision: 4, kinds: ["order", "refund"] });
    await vi.advanceTimersByTimeAsync(2000);
    expect(rd.of("change")).toHaveLength(1); // tidak terkirim dua kali
    ctl.abort();
  });

  it("sudah mutakhir: tidak ada change; tertinggal melewati retensi: resync", async () => {
    const src = new DemoSource();
    for (let i = 0; i < 1500; i++) src.publish("demo", "order"); // sumber demo hanya menyimpan 1000 terakhir
    const ok = open(src, { after: 1500 });
    const old = open(src, { after: 100 });
    await flush();
    expect(ok.rd.of("change")).toHaveLength(0);
    expect(old.rd.data("resync")[0]).toMatchObject({ reason: "retention", revision: 1500 });
    expect(old.rd.of("change")).toHaveLength(0);
    ok.ctl.abort();
    old.ctl.abort();
  });

  it("klien lebih maju dari server (server dimulai ulang): resync gap", async () => {
    const src = new DemoSource();
    src.publish("demo", "order");
    const { rd, ctl } = open(src, { after: 40 });
    await flush();
    expect(rd.data("resync")[0]).toMatchObject({ reason: "gap", revision: 1 });
    ctl.abort();
  });

  it("selisih terlalu besar: resync gap, bukan ribuan perubahan", async () => {
    const src = new DemoSource();
    for (let i = 0; i < 50; i++) src.publish("demo", "order");
    const { rd, ctl } = open(src, { after: 5, maxCatchup: 20 });
    await flush();
    expect(rd.data("resync")[0]).toMatchObject({ reason: "gap", revision: 50 });
    ctl.abort();
  });

  it("heartbeat tiap 15 detik membawa revisi terakhir; berhenti bila sumber gagal", async () => {
    const src = new DemoSource();
    src.publish("demo", "order");
    const { rd, ctl } = open(src);
    await vi.advanceTimersByTimeAsync(15_100);
    expect(rd.data("heartbeat")).toEqual([expect.objectContaining({ revision: 1 })]);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(rd.of("heartbeat")).toHaveLength(2);
    vi.spyOn(src, "since").mockRejectedValue(new Error("db mati"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(rd.of("heartbeat")).toHaveLength(2); // tidak ada heartbeat palsu
    ctl.abort();
  });

  it("heartbeat menyapu perubahan yang terlewat (wake hilang)", async () => {
    const src = new DemoSource();
    const { rd, ctl } = open(src);
    await flush();
    // sumber menambah revisi tanpa membangunkan pelanggan (NOTIFY hilang)
    const rows = (src as unknown as { stores: Map<string, { rows: unknown[]; last: number }> }).stores.get("demo")!;
    rows.last = 1;
    rows.rows.push({ revision: 1, kind: "order" });
    await vi.advanceTimersByTimeAsync(15_100);
    expect(rd.data("change")[0]).toMatchObject({ revision: 1 });
    expect(rd.of("heartbeat")).toHaveLength(1);
    ctl.abort();
  });

  it("pemeriksaan ulang tiap 5 menit: ok tetap terbuka; dicabut menutup; scope mengirim resync lalu menutup", async () => {
    const src = new DemoSource();
    const results: Recheck[] = ["ok", "scope"];
    const { rd } = open(src, { recheck: async () => results.shift() ?? "revoked" });
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 10);
    expect(rd.ended).toBe(false);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(rd.data("resync")[0]).toMatchObject({ reason: "forbidden_scope" });
    expect(rd.ended).toBe(true);

    const b = open(src, { recheck: async () => "revoked" });
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 10);
    expect(b.rd.ended).toBe(true);

    const c = open(src, {
      recheck: async () => {
        throw new Error("konteks permintaan hilang");
      },
    });
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 10);
    expect(c.rd.ended).toBe(true); // gagal periksa = tutup; klien menyambung ulang dan diautentikasi penuh
  });

  it("abort membersihkan: tidak ada pelanggan, timer atau pembacaan tersisa", async () => {
    const src = new DemoSource();
    const onClose = vi.fn();
    const { rd, ctl } = open(src, { onClose });
    await flush();
    ctl.abort();
    await flush();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(rd.ended).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    const before = rd.frames.length;
    src.publish("demo", "order");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(rd.frames.length).toBe(before);
    // pelanggan sudah dilepas dari sumber
    expect((src as unknown as { stores: Map<string, { wakers: Set<unknown> }> }).stores.get("demo")!.wakers.size).toBe(0);
  });

  it("sinyal sudah abort sebelum buka: langsung tertutup", async () => {
    const src = new DemoSource();
    const ctl = new AbortController();
    ctl.abort();
    const onClose = vi.fn();
    const s = openLiveStream({ source: src, storeCode: "demo", store: "demo", permissions: permissionsOf("owner"), after: null, signal: ctl.signal, recheck: async () => "ok", onClose });
    const rd = reader(s.body);
    await flush();
    expect(rd.ended).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("coalesceChanges", () => {
  it("kosong → null", () => expect(coalesceChanges([], permissionsOf("owner"), "demo", new Date())).toBeNull());
  it("waktu dalam WIB", () => {
    const c = coalesceChanges([{ revision: 5, kind: "order" }], permissionsOf("owner"), "demo", new Date("2026-12-15T16:59:00Z"));
    expect(c!.at).toBe("2026-12-15T23:59:00+07:00");
  });
});

describe("LiveRegistry", () => {
  it("batas total dan per toko menolak; batas per pengguna mengeluarkan yang tertua", () => {
    const r = new LiveRegistry({ total: 3, perStore: 2, perUser: 2 });
    const closed: string[] = [];
    const add = (store: string, user: string, tag: string) => {
      const a = r.admit(store, user);
      return a ? a(() => void closed.push(tag)) : null;
    };
    const d1 = add("s1", "u1", "a");
    add("s1", "u1", "b");
    expect(add("s1", "u2", "x")).toBeNull(); // toko penuh (2)
    add("s2", "u1", "c"); // u1 sudah 2: yang tertua (a) dikeluarkan
    expect(closed).toEqual(["a"]);
    d1!(); // pelepas dipanggil saat aliran yang dikeluarkan selesai
    expect(r.size).toBe(2);
    expect(add("s3", "u9", "z")).not.toBeNull();
    expect(add("s4", "u8", "y")).toBeNull(); // total penuh (3)
  });
});
